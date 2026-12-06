import Foundation

/// The tables of the copy (`ios-offline-sync.md`, раздел 1). `user_version` names the schema: a file of an older
/// schema is emptied and loaded again — it is only a copy of the server.
enum StoreSchema {
    /// 2: `categories.parent_id` (subcategories): the copy is loaded again once.
    static let version = 2

    /// The tables whose rows are the user's: emptied by «Выйти», another account and a full load.
    static let dataTables = ["records", "accounts", "moves", "categories", "settings", "usd_rate"]

    static let create = """
        CREATE TABLE IF NOT EXISTS records (
          id TEXT PRIMARY KEY,
          amount_minor INTEGER NOT NULL,
          type TEXT NOT NULL,
          semantic_type TEXT NOT NULL,
          needs_review INTEGER NOT NULL DEFAULT 0,
          description TEXT NOT NULL DEFAULT '',
          date TEXT NOT NULL,
          merchant TEXT,
          category_id TEXT,
          account_id TEXT,
          currency TEXT NOT NULL DEFAULT 'UZS',
          source TEXT,
          client_id TEXT,
          is_archived INTEGER NOT NULL DEFAULT 0,
          created_at TEXT,
          updated_at TEXT,
          deleted_at TEXT,
          seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS records_by_day ON records (date DESC, created_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS records_by_account ON records (account_id);
        CREATE TABLE IF NOT EXISTS accounts (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          kind TEXT NOT NULL,
          currency TEXT NOT NULL,
          opening_balance_minor INTEGER NOT NULL,
          opening_date TEXT NOT NULL,
          opening_at TEXT,
          is_hidden INTEGER NOT NULL DEFAULT 0,
          sort_order INTEGER NOT NULL DEFAULT 0,
          seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS moves (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          from_account_id TEXT,
          to_account_id TEXT NOT NULL,
          from_amount_minor INTEGER,
          to_amount_minor INTEGER NOT NULL,
          deal_rate_minor INTEGER,
          cbu_rate_minor INTEGER,
          date TEXT NOT NULL,
          note TEXT,
          created_at TEXT,
          deleted_at TEXT,
          seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS categories (
          id TEXT PRIMARY KEY,
          type TEXT NOT NULL,
          name TEXT NOT NULL,
          color TEXT NOT NULL,
          is_hidden INTEGER NOT NULL DEFAULT 0,
          is_other INTEGER NOT NULL DEFAULT 0,
          sort_order INTEGER NOT NULL DEFAULT 0,
          preset_key TEXT,
          parent_id TEXT,
          seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS usd_rate (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS meta (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          cursor INTEGER NOT NULL DEFAULT 0,
          epoch TEXT,
          owner TEXT,
          synced_at REAL,
          checks TEXT
        );
        INSERT OR IGNORE INTO meta (id) VALUES (1);
        """

    static let drop = """
        DROP TABLE IF EXISTS records;
        DROP TABLE IF EXISTS accounts;
        DROP TABLE IF EXISTS moves;
        DROP TABLE IF EXISTS categories;
        DROP TABLE IF EXISTS settings;
        DROP TABLE IF EXISTS usd_rate;
        DROP TABLE IF EXISTS meta;
        """
}
