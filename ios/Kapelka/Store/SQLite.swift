import Foundation
import SQLite3

/// Why the local copy could not be read or written (#481).
enum StoreError: Error, Equatable {
    /// The file cannot be opened yet: before the first unlock after a restart, as the queue's file.
    case unavailable
    /// SQLite refused the statement: its code and its message, never the values bound to it.
    case sqlite(code: Int32, message: String)
    /// The page is of another account than the copy's (`meta.owner`): nothing of it is written.
    case otherOwner
}

/// A value bound to a statement or read from a row.
enum SQLValue: Equatable, Sendable {
    case null
    case int(Int)
    case real(Double)
    case text(String)
}

/// SQLite's own destructor constant: the text is copied before `sqlite3_bind_text` returns.
private let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

/// One connection to the system's SQLite (`libsqlite3`, no dependencies). Not `Sendable`: only `LocalStore`, an actor,
/// holds it, so every statement runs on one executor.
final class SQLiteConnection {
    private var handle: OpaquePointer?
    /// Each statement is prepared once and used again (#659): a page of 500 records is 500 runs of one `INSERT`, and
    /// parsing it each time cost more than the write. The texts are the store's own, a few dozen at most; a statement is
    /// reset after every run, so none keeps a read open between them.
    private var statements: [String: OpaquePointer] = [:]

    /// Opens or creates the file. `completeUntilFirstUserAuthentication`, as the folder: the background refresh writes
    /// the copy while the phone is locked (`ios-offline-sync.md`, «Защита файла»).
    static let openFlags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX
        | SQLITE_OPEN_FILEPROTECTION_COMPLETEUNTILFIRSTUSERAUTHENTICATION

    init(fileURL: URL) throws(StoreError) {
        var opened: OpaquePointer?
        let code = sqlite3_open_v2(fileURL.path(percentEncoded: false), &opened, Self.openFlags, nil)
        guard code == SQLITE_OK, let opened else {
            sqlite3_close(opened)
            throw code == SQLITE_CANTOPEN || code == SQLITE_IOERR || code == SQLITE_AUTH ? .unavailable
                : .sqlite(code: code, message: "open")
        }
        handle = opened
        sqlite3_busy_timeout(opened, 3000)
    }

    deinit {
        for statement in statements.values {
            sqlite3_finalize(statement)
        }
        sqlite3_close_v2(handle)
    }

    func execute(_ sql: String) throws(StoreError) {
        let code = sqlite3_exec(handle, sql, nil, nil, nil)
        guard code == SQLITE_OK else { throw failure(code) }
    }

    /// Runs `sql` with `values` bound in order; nothing is read.
    func run(_ sql: String, _ values: [SQLValue] = []) throws(StoreError) {
        _ = try query(sql, values)
    }

    /// Runs an `UPDATE` or a `DELETE` with `values` bound in order: how many rows it changed.
    func update(_ sql: String, _ values: [SQLValue] = []) throws(StoreError) -> Int {
        _ = try query(sql, values)
        return Int(sqlite3_changes(handle))
    }

    /// Every row of `sql`, each as its columns in order.
    func query(_ sql: String, _ values: [SQLValue] = []) throws(StoreError) -> [[SQLValue]] {
        let statement = try prepared(sql)
        defer {
            sqlite3_reset(statement)
            sqlite3_clear_bindings(statement)
        }
        for (index, value) in values.enumerated() {
            let position = Int32(index + 1)
            let bound: Int32 = switch value {
            case .null: sqlite3_bind_null(statement, position)
            case let .int(number): sqlite3_bind_int64(statement, position, Int64(number))
            case let .real(number): sqlite3_bind_double(statement, position, number)
            case let .text(text): sqlite3_bind_text(statement, position, text, -1, transient)
            }
            guard bound == SQLITE_OK else { throw failure(bound) }
        }
        var rows: [[SQLValue]] = []
        while true {
            let step = sqlite3_step(statement)
            if step == SQLITE_DONE { return rows }
            guard step == SQLITE_ROW else { throw failure(step) }
            rows.append((0..<sqlite3_column_count(statement)).map { Self.column(statement, $0) })
        }
    }

    /// `body` inside one transaction: all of it is written, or none — a page with its cursor and `epoch` (#481).
    func transaction<T>(_ body: () throws(StoreError) -> T) throws(StoreError) -> T {
        try execute("BEGIN IMMEDIATE")
        do {
            let result = try body()
            try execute("COMMIT")
            return result
        } catch {
            try? execute("ROLLBACK")
            throw error
        }
    }

    /// How many statements are kept prepared: one per text.
    var preparedCount: Int { statements.count }

    private func prepared(_ sql: String) throws(StoreError) -> OpaquePointer {
        if let statement = statements[sql] { return statement }
        var statement: OpaquePointer?
        let code = sqlite3_prepare_v3(handle, sql, -1, UInt32(SQLITE_PREPARE_PERSISTENT), &statement, nil)
        guard code == SQLITE_OK, let statement else {
            sqlite3_finalize(statement)
            throw failure(code)
        }
        statements[sql] = statement
        return statement
    }

    private static func column(_ statement: OpaquePointer, _ index: Int32) -> SQLValue {
        switch sqlite3_column_type(statement, index) {
        case SQLITE_NULL: .null
        case SQLITE_INTEGER: .int(Int(sqlite3_column_int64(statement, index)))
        case SQLITE_FLOAT: .real(sqlite3_column_double(statement, index))
        default: .text(sqlite3_column_text(statement, index).map { String(cString: $0) } ?? "")
        }
    }

    private func failure(_ code: Int32) -> StoreError {
        .sqlite(code: code, message: String(cString: sqlite3_errmsg(handle)))
    }
}

extension SQLValue {
    var int: Int? {
        if case let .int(number) = self { return number }
        return nil
    }

    var text: String? {
        if case let .text(text) = self { return text }
        return nil
    }

    var bool: Bool { int.map { $0 != 0 } ?? false }

    static func optional(_ text: String?) -> SQLValue {
        text.map(SQLValue.text) ?? .null
    }

    static func optional(_ number: Int?) -> SQLValue {
        number.map(SQLValue.int) ?? .null
    }

    static func flag(_ value: Bool) -> SQLValue {
        .int(value ? 1 : 0)
    }
}
