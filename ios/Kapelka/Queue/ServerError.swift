import Foundation

/// The error in a Kapelka answer, for the queue and the records client. It comes nested from a handler
/// (`handleControllerError`: `{ success: false, error: { code, message, context? } }`) and flat from middleware
/// (`{ success: false, error, code }`) — `docs/QUICK_CAPTURE_API.md`, «Errors».
struct ServerError: Equatable, Sendable {
    let code: String?
    let message: String
    /// What a nested 404 did not find — `context.resource`: `transaction`, `category`… (#359). `nil` from a server
    /// before #359, from a route the server lacks and from any other error.
    let resource: String?

    init(code: String?, message: String, resource: String? = nil) {
        self.code = code
        self.message = message
        self.resource = resource
    }
}

extension ServerError {
    /// `nil` when the body is not one of the two shapes: a proxy's page, an empty body.
    init?(body: Data) {
        let decoder = JSONDecoder()
        if let nested = try? decoder.decode(Nested.self, from: body) {
            self.init(code: nested.error.code, message: nested.error.message, resource: nested.error.resource)
        } else if let flat = try? decoder.decode(Flat.self, from: body) {
            self.init(code: flat.code, message: flat.error)
        } else {
            return nil
        }
    }
}

private struct Nested: Decodable {
    struct Detail: Decodable {
        let code: String?
        let message: String
        let resource: String?

        private enum CodingKeys: String, CodingKey {
            case code
            case message
            case context
        }

        // Only the message decides that this is the handler's error; a code or a context of another kind is just not read
        init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            message = try container.decode(String.self, forKey: .message)
            code = try? container.decodeIfPresent(String.self, forKey: .code)
            resource = (try? container.decodeIfPresent(Context.self, forKey: .context))?.resource
        }
    }

    /// `context` holds other keys too (`field` of a validation error); only `resource` is read, and only a string.
    struct Context: Decodable {
        let resource: String?

        private enum CodingKeys: String, CodingKey {
            case resource
        }

        init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            resource = try? container.decodeIfPresent(String.self, forKey: .resource)
        }
    }

    let error: Detail
}

private struct Flat: Decodable {
    let error: String
    let code: String?

    private enum CodingKeys: String, CodingKey {
        case error
        case code
    }

    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        error = try container.decode(String.self, forKey: .error)
        code = try? container.decodeIfPresent(String.self, forKey: .code)
    }
}
