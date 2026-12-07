import Foundation

/// «Магазин → категория» (roadmap №4): the user's rule of `GET /api/merchant-rules` — a card payment or a statement row
/// at this merchant goes to this category, before anything the server learned or guessed.
struct MerchantRule: Codable, Equatable, Identifiable, Sendable {
    let merchant: String
    /// How the server knows the merchant (`merchantKey`): «ZZQX 77» and «ZZQX 78» are one.
    let merchantKey: String
    let categoryId: String

    var id: String { merchantKey }
}

/// The rules on the server, for the record card and «Правила магазинов».
struct MerchantRules: Sendable {
    let list: @Sendable () async -> Result<[MerchantRule], RecordsFailure>
    let put: @Sendable (_ merchant: String, _ categoryId: String) async -> Result<MerchantRule, RecordsFailure>
    let delete: @Sendable (_ merchantKey: String) async -> RecordsFailure?
}

extension MerchantRules {
    static func live(_ client: RecordsClient) -> MerchantRules {
        MerchantRules(
            list: {
                do throws(RecordsFailure) { return .success(try await client.merchantRules()) } catch { return .failure(error) }
            },
            put: { merchant, categoryId in
                do throws(RecordsFailure) {
                    return .success(try await client.putMerchantRule(merchant: merchant, categoryId: categoryId))
                } catch {
                    return .failure(error)
                }
            },
            delete: { key in
                do throws(RecordsFailure) {
                    try await client.deleteMerchantRule(key)
                    return nil
                } catch {
                    return error
                }
            }
        )
    }
}
