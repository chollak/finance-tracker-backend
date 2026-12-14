"""
Synthetic statements for tests/statementParse.test.ts (#624): every card number, shop, name and amount here is made up.
Real statements never go into the repository.

The layout — the names of the columns, the form of the values, the `x:` namespace prefix of the TBC file, its five
rows of bank header — is that of the real files as the coordinator read it off them (PR #631, «Прогон на настоящих
файлах»); only the layout, never a value.

Written with Python's own zipfile rather than by the server's reader's counterpart, so the reader is checked against
another writer. Run from the repository root when the data below changes:

    python3 -I tests/fixtures/statements/make-fixtures.py

The files are rewritten byte for byte (fixed zip dates), so an unchanged run leaves git clean.
"""

import os
import zipfile
from xml.sax.saxutils import escape

HERE = os.path.dirname(os.path.abspath(__file__))
FIXED_DATE = (2026, 12, 1, 0, 0, 0)
MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"

CONTENT_TYPES = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
</Types>"""

ROOT_RELS = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"""

WORKBOOK_RELS = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId8" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>"""


def ns(prefix):
    """The main namespace: the default one, or bound to a prefix (`x:`) as the bank's writer binds it."""
    return (f'xmlns:{prefix}="{MAIN_NS}"', f"{prefix}:") if prefix else (f'xmlns="{MAIN_NS}"', "")


def workbook(sheet_name, prefix):
    declaration, p = ns(prefix)
    return f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<{p}workbook {declaration} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<{p}sheets><{p}sheet name="{escape(sheet_name)}" sheetId="1" r:id="rId7"/></{p}sheets>
</{p}workbook>"""


def column_letter(index):
    letters = ""
    index += 1
    while index:
        index, rest = divmod(index - 1, 26)
        letters = chr(65 + rest) + letters
    return letters


class Strings:
    """Shared strings; every fifth one as rich text (runs), as Excel writes a cell with mixed formatting."""

    def __init__(self):
        self.items = []

    def index(self, text):
        if text not in self.items:
            self.items.append(text)
        return self.items.index(text)

    def xml(self, prefix):
        declaration, p = ns(prefix)
        parts = []
        for number, text in enumerate(self.items):
            if number % 5 == 4 and len(text) > 1:
                half = len(text) // 2
                parts.append(f'<{p}si><{p}r><{p}rPr><{p}b/></{p}rPr><{p}t xml:space="preserve">{escape(text[:half])}</{p}t></{p}r>'
                             f'<{p}r><{p}t xml:space="preserve">{escape(text[half:])}</{p}t></{p}r></{p}si>')
            else:
                parts.append(f'<{p}si><{p}t xml:space="preserve">{escape(text)}</{p}t></{p}si>')
        return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
                f'<{p}sst {declaration} count="{len(self.items)}" uniqueCount="{len(self.items)}">'
                + "".join(parts) + f"</{p}sst>")


def sheet(rows, strings, prefix):
    """rows: {row number: [cell, ...]}; a cell is None, a number, a str (shared) or ('inline', str)."""
    declaration, p = ns(prefix)
    out = []
    for number in sorted(rows):
        cells = []
        for col, value in enumerate(rows[number]):
            ref = f"{column_letter(col)}{number}"
            if value is None:
                continue
            if isinstance(value, tuple) and value[0] == "inline":
                cells.append(f'<{p}c r="{ref}" t="inlineStr"><{p}is><{p}t>{escape(value[1])}</{p}t></{p}is></{p}c>')
            elif isinstance(value, str):
                cells.append(f'<{p}c r="{ref}" t="s"><{p}v>{strings.index(value)}</{p}v></{p}c>')
            else:
                cells.append(f'<{p}c r="{ref}" s="1"><{p}v>{value}</{p}v></{p}c>')
        out.append(f'<{p}row r="{number}">' + "".join(cells) + f"</{p}row>")
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            f'<{p}worksheet {declaration}><{p}sheetData>'
            + "".join(out) + f"</{p}sheetData></{p}worksheet>")


def write(name, sheet_name, rows, prefix=""):
    strings = Strings()
    sheet_xml = sheet(rows, strings, prefix)
    path = os.path.join(HERE, name)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        for entry, text in [
            ("[Content_Types].xml", CONTENT_TYPES),
            ("_rels/.rels", ROOT_RELS),
            ("xl/workbook.xml", workbook(sheet_name, prefix)),
            ("xl/_rels/workbook.xml.rels", WORKBOOK_RELS),
            ("xl/worksheets/sheet1.xml", sheet_xml),
            ("xl/sharedStrings.xml", strings.xml(prefix)),
        ]:
            info = zipfile.ZipInfo(entry, FIXED_DATE)
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, text.encode("utf-8"))


TBC_HEADER = ["ID транзакции", "Тип операции", "TransactionType", "Сумма транзакции", "Фактическая сумма",
              "Дата/время транзакции", "Дата обработки", "Имя получателя", "Имя отправителя", "Компания", "Статус"]


def tbc_row(bank_id, side, kind, amount, actual, when, company="", recipient="", sender="", status="Завершено"):
    # «Дата обработки» stays empty, as it often is in the real file
    return [bank_id, side, kind, amount, actual, when, "", recipient, sender, company, status]


# Times in UTC, as the bank writes them; the comments give the Tashkent time (UTC+5). Every cell is a shared string.
TBC_ROWS = [
    # 08:02 local
    tbc_row("4000000001", "Расходы", "Транзакция по карте", "1700.00 UZS", "1700.00 UZS", "08.11.2026 03:02:00", "DEMO METRO"),
    # 01:30 local on the 9th: the UTC day is the 8th
    tbc_row("4000000002", "Расходы", "Онлайн-транзакция", "45000.00 UZS", "45000.00 UZS", "08.11.2026 20:30:00", "SAMPLE CAFE"),
    # The same coffee twice at the same minute: the bank's ids tell them apart
    tbc_row("4000000003", "Расходы", "Онлайн-транзакция", "45000.00 UZS", "45000.00 UZS", "08.11.2026 20:30:00", "SAMPLE CAFE"),
    # Bought in tenge, written in sums
    tbc_row("4000000004", "Расходы", "Транзакция по карте", "5000.00 KZT", "125000.50 UZS", "10.11.2026 10:00:00",
            "EXAMPLE SHOP ALMATY"),
    # Not posted yet, no sum taken yet
    tbc_row("4000000005", "Расходы", "Транзакция по карте", "23000.00 UZS", "", "12.11.2026 09:15:00", "TAXI PLACEHOLDER",
            status="Ожидается"),
    tbc_row("4000000006", "Расходы", "Перевод между своими картами", "500000.00 UZS", "500000.00 UZS", "13.11.2026 07:00:00",
            recipient="ДЕМО Д."),
    tbc_row("4000000007", "Доходы", "Перевод средств с депозита", "1000000.00 UZS", "1000000.00 UZS", "14.11.2026 06:00:00"),
    tbc_row("4000000008", "Расходы", "Перевод средств на депозит", "200000.00 UZS", "200000.00 UZS", "14.11.2026 06:30:00"),
    tbc_row("4000000009", "Расходы", "Перевод с номером карты", "200000.00 UZS", "200000.00 UZS", "15.11.2026 12:00:00",
            recipient="ТЕСТОВ Т."),
    tbc_row("4000000010", "Расходы", "Снятие наличных", "300000.00 UZS", "300000.00 UZS", "15.11.2026 13:00:00", "DEMO ATM"),
    tbc_row("4000000011", "Доходы", "Кэшбэк за покупки", "1500.00 UZS", "1500.00 UZS", "15.11.2026 19:00:00"),
    tbc_row("4000000012", "Доходы", "Вознаграждение на остаток", "1234.56 UZS", "1234.56 UZS", "16.11.2026 00:00:00"),
    # A row the server cannot read: no date
    tbc_row("4000000013", "Расходы", "Транзакция по карте", "100.00 UZS", "100.00 UZS", "не дата", "BROKEN ROW"),
    tbc_row("4000000014", "Расходы", "Онлайн-транзакция", "10.00 USD", "126000.00 UZS", "17.11.2026 15:00:00", "DEMO SOFTWARE"),
]


def tbc():
    rows = {
        1: ["АКБ «Демо Банк», г. Ташкент, ул. Примерная, 1"],
        2: ["История транзакций по карте **** **** **** 0042"],
        3: ["Демо Демович Демов"],
        4: ["За период с 2026-11-01 до 2026-11-30"],
        5: ["Примечание: выписка сформирована автоматически"],
        6: TBC_HEADER,
    }
    for offset, row in enumerate(TBC_ROWS):
        rows[7 + offset] = row
    # The sheet ends with a total under an empty row
    rows[7 + len(TBC_ROWS) + 1] = [None, None, None, None, "2 000 000.00 UZS"]
    write("tbc-statement.xlsx", "Card Statement", rows, prefix="x")


PAYME_HEADER = ["Дата платежа", "Время платежа", "Тип операции", "Имя поставщика", "Название организации поставщика",
                "Сумма платежа", "Категория", "Получатель / Отправитель", "Реквизиты платежа", "Номер карты",
                "Название карты", "Комментарий к платежу", "Тип чека", "Состояние чека", "Пункт обслуживания", "Терминал"]


def payme_row(date, time, side, supplier, amount, category, other_side, card, card_name, comment, organisation=""):
    return [date, time, side, supplier, organisation, amount, category, other_side, "", card, card_name, comment,
            "Payme", "Оплачен", "", "T0001\t"]


# Times are local already
PAYME_ROWS = [
    payme_row("18-11-2026", "09:30:00", "Поступление", "", 300000, "перевод", "ДЕМО Д.\nкарта ****0042",
              "860012******7001", "Копилка демо", "Перевод средств на карту"),
    # A trailing tab, kopecks
    payme_row("18-11-2026", "21:05:30", "Списание", "DEMO STREAMING\t", 99000.5, "услуги", "",
              "860012******7001", "Копилка демо", "Оплата через интернет", "DEMO STREAMING LLC"),
    payme_row("19-11-2026", "00:10:00", "Списание", "", 150000, "перевод", "ТЕСТОВ Т.",
              "986034******7002", "Зарплатная демо", "Перевод средств с карты"),
    payme_row("20-11-2026", "12:00:00", "Списание", "DEMO ATM", 200000, "прочее", "",
              "986034******7002", "Зарплатная демо", "Выдача наличных"),
    payme_row("21-11-2026", "08:00:00", "Поступление", "", 50000, "прочее", "",
              "986034******7002", "Зарплатная демо", "Зачисление средств банком", "АКБ ДЕМО"),
]


def payme():
    rows = {1: PAYME_HEADER}
    for offset, row in enumerate(PAYME_ROWS):
        rows[2 + offset] = row
    write("payme-cheques.xlsx", "Filtered_Cheques", rows)


# A Payme export of three cards with every case a real one of December 2026 showed (#972), each value made up: the
# savings card «Копилка» (7101), a Visa card of the bank (7103) and the salary card (7102). The rows are not in order of
# time, as Payme writes them: a Visa purchase is dated by its posting, just after midnight one to five days later.
SAVINGS = ("860012******7101", "Копилка демо")
VISA = ("446613******7103", "Demo Bank")
SALARY = ("986034******7102", "Зарплатная демо")
SERVICES = "Оплата услуг на терминалах, инфокиосках и банкоматах"

PAYME_THREE_CARDS_ROWS = [
    # 1. A payment into the deposit from the salary card: Payme calls it a payment for services
    payme_row("14-12-2026", "14:11:41", "Списание", "DEMO DEPOSITS", 1500000, "вклады", "", *SALARY, SERVICES,
              "DEMO DEPOSITS"),
    # 2. A purchase by the Visa card, paid with Apple Pay that minute
    payme_row("14-12-2026", "14:20:07", "Списание", "OOO DEMO CAFE", 58000, "общепит", "", *VISA, "Покупка"),
    # 3. Salary → Visa: the debit says «Перевод с карты» with the comment of a payment, the credit is the bank's
    payme_row("14-12-2026", "14:04:58", "Списание", "Перевод с карты", 700000, "перевод", "", *SALARY, SERVICES),
    payme_row("14-12-2026", "14:04:50", "Поступление", "JSCB DEMO Bank", 700000, "прочее", "", *VISA,
              "Получение платежа на счет"),
    # 4. Visa → savings through the bank's own app
    payme_row("14-12-2026", "11:01:15", "Поступление", "Перевод на карту", 30000, "перевод", "", *SAVINGS,
              "Перевод средств с карты"),
    payme_row("14-12-2026", "11:01:07", "Списание", "JSCB DEMO Bank", 30000, "прочее", "", *VISA,
              "Списание со счёта"),
    # 5. A transfer to a person by card number from the savings card: a spending or a move — asked
    payme_row("14-12-2026", "10:15:00", "Списание", "Перевод с карты", 8000, "перевод", "", *SAVINGS,
              "Перевод средств на карту"),
    # 6. A purchase of a supplier with no name: no category to guess
    payme_row("14-12-2026", "14:09:03", "Списание", "Внешний поставщик", 54321, "услуги", "", *VISA, "Покупка"),
    # 7. The posting of the metro ride of the 11th, at 00:27 of the 13th; the ride of the 13th is posted later
    payme_row("13-12-2026", "00:27:15", "Списание", "OOO DEMO TRANSIT", 2500, "транспорт", "", *VISA, "Покупка"),
    # 8. Visa → savings, of which the move was written once, by the savings card's row only
    payme_row("09-12-2026", "12:23:43", "Поступление", "Перевод на карту", 400000, "перевод", "", *SAVINGS,
              "Перевод средств с карты"),
    payme_row("09-12-2026", "12:23:35", "Списание", "JSCB DEMO Bank", 400000, "прочее", "", *VISA,
              "Списание со счёта"),
    # 9. A Saturday purchase, posted on Wednesday
    payme_row("09-12-2026", "00:20:20", "Списание", "DEMO RETAIL", 20300, "магазин", "", *VISA, "Покупка"),
    # 10. A payment abroad: Payme gives it in dollars and names no money
    payme_row("08-12-2026", "00:10:02", "Списание", "demohosting", 155.76, "интернет", "", *VISA, "Покупка"),
    # 11. A bill in сум with тийины: in сум, whatever the тийины
    payme_row("09-12-2026", "12:23:56", "Списание", "DEMO MUNIS", 803617.02, "магазин", "", *SAVINGS, SERVICES),
    # 12. Savings → Visa between own cards in Payme: two rows of the same second
    payme_row("04-12-2026", "11:16:42", "Поступление", "Demo D.", 2000, "перевод", "Отправитель:\nDemo D.\t", *VISA,
              ""),
    payme_row("04-12-2026", "11:16:42", "Списание", "Demo D.", 2000, "перевод", "Получатель:\nDemo D.\t", *SAVINGS,
              ""),
    # 13. Salary → Visa, the two banks a тийин apart (#643)
    payme_row("01-12-2026", "12:49:50", "Списание", "Перевод с карты", 1234567.07, "перевод", "", *SALARY, SERVICES),
    payme_row("01-12-2026", "12:49:43", "Поступление", "JSCB DEMO Bank", 1234567.06, "прочее", "", *VISA,
              "Получение платежа на счет"),
]


def payme_three_cards():
    rows = {1: PAYME_HEADER}
    for offset, row in enumerate(PAYME_THREE_CARDS_ROWS):
        rows[2 + offset] = row
    write("payme-three-cards.xlsx", "Filtered_Cheques", rows)


def unknown():
    write("unknown-workbook.xlsx", "Лист1", {1: ["Что-то", "Совсем", "Другое"], 2: [1, 2, 3]})


if __name__ == "__main__":
    tbc()
    payme()
    payme_three_cards()
    unknown()
