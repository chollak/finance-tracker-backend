import Testing
@testable import Kapelka

/// The confirmation of «Стереть записи с телефона» (#508): the system's dialog over the settings since #654, the same
/// words as the sheet had.
@Suite("Стереть записи: подтверждение (#508, #654)")
struct EraseCopyDialogTests {
    @Test("говорит, что сотрётся и что останется; «Стереть» и «Отмена»")
    func copy() {
        #expect(EraseCopyDialog.title == "Стереть записи с телефона?")
        #expect(EraseCopyDialog.erased.contains("правки, которые ждут входа"))
        #expect(EraseCopyDialog.erased.contains("На сервере записи останутся"))
        #expect(EraseCopyDialog.kept.contains("Фразы и оплаты Apple\u{00A0}Pay"))
        #expect(EraseCopyDialog.kept.contains("токен"))
        #expect(EraseCopyDialog.message == "\(EraseCopyDialog.erased)\n\(EraseCopyDialog.kept)")
        #expect(EraseCopyDialog.confirm == "Стереть")
        #expect(EraseCopyDialog.dismiss == "Отмена")
    }
}
