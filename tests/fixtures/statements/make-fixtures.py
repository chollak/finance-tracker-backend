"""
Synthetic statements for tests/statementParse.test.ts (#624): every card number, shop and amount here is made up.
Real statements never go into the repository.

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


def workbook(sheet_name):
    return f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="{escape(sheet_name)}" sheetId="1" r:id="rId7"/></sheets>
</workbook>"""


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

    def xml(self):
        parts = []
        for number, text in enumerate(self.items):
            if number % 5 == 4 and len(text) > 1:
                half = len(text) // 2
                parts.append(f'<si><r><rPr><b/></rPr><t xml:space="preserve">{escape(text[:half])}</t></r><r><t xml:space="preserve">{escape(text[half:])}</t></r></si>')
            else:
                parts.append(f'<si><t xml:space="preserve">{escape(text)}</t></si>')
        return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
                f'<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="{len(self.items)}" uniqueCount="{len(self.items)}">'
                + "".join(parts) + "</sst>")


def sheet(rows, strings):
    """rows: {row number: [cell, ...]}; a cell is None, a number, a str (shared) or ('inline', str)."""
    out = []
    for number in sorted(rows):
        cells = []
        for col, value in enumerate(rows[number]):
            ref = f"{column_letter(col)}{number}"
            if value is None:
                continue
            if isinstance(value, tuple) and value[0] == "inline":
                cells.append(f'<c r="{ref}" t="inlineStr"><is><t>{escape(value[1])}</t></is></c>')
            elif isinstance(value, str):
                cells.append(f'<c r="{ref}" t="s"><v>{strings.index(value)}</v></c>')
            else:
                cells.append(f'<c r="{ref}" s="1"><v>{value}</v></c>')
        out.append(f'<row r="{number}">' + "".join(cells) + "</row>")
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
            + "".join(out) + "</sheetData></worksheet>")


def write(name, sheet_name, rows):
    strings = Strings()
    sheet_xml = sheet(rows, strings)
    path = os.path.join(HERE, name)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        for entry, text in [
            ("[Content_Types].xml", CONTENT_TYPES),
            ("_rels/.rels", ROOT_RELS),
            ("xl/workbook.xml", workbook(sheet_name)),
            ("xl/_rels/workbook.xml.rels", WORKBOOK_RELS),
            ("xl/worksheets/sheet1.xml", sheet_xml),
            ("xl/sharedStrings.xml", strings.xml()),
        ]:
            info = zipfile.ZipInfo(entry, FIXED_DATE)
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, text.encode("utf-8"))


def excel_serial(year, month, day, hour, minute, second=0):
    """The 1900 date system: days since 1899-12-30, the time as the fraction of a day."""
    from datetime import datetime
    delta = datetime(year, month, day, hour, minute, second) - datetime(1899, 12, 30)
    return delta.days + delta.seconds / 86400


TBC_HEADER = ["Дата транзакции", "Дата обработки", "Описание", "Тип транзакции", "Сумма транзакции", "Валюта",
              "Фактическая сумма", "Статус"]

# Times in UTC, as the bank writes them; the comments give the Tashkent time (UTC+5)
TBC_ROWS = [
    # 08:02 local
    ["08.11.2026 03:02:00", "08.11.2026 03:02:00", "DEMO METRO", "Покупка", -1700, "UZS", -1700, "Проведена"],
    # 01:30 local on the 9th: the UTC day is the 8th
    ["08.11.2026 20:30:00", "09.11.2026 05:00:00", "SAMPLE CAFE", "Покупка", -45000, "UZS", -45000, "Проведена"],
    # The same coffee twice at the same minute: two operations, two ids
    ["08.11.2026 20:30:00", "09.11.2026 05:00:00", "SAMPLE CAFE", "Покупка", -45000, "UZS", -45000, "Проведена"],
    # Bought in tenge, written in sums
    ["10.11.2026 10:00:00", "11.11.2026 10:00:00", "EXAMPLE SHOP ALMATY", "Покупка", -5000, "KZT", -125000.5, "Проведена"],
    # Not posted yet, no sum taken yet
    ["12.11.2026 09:15:00", None, "TAXI PLACEHOLDER", "Покупка", -23000, "UZS", None, "Ожидается"],
    ["13.11.2026 07:00:00", "13.11.2026 07:00:00", "Перевод между своими картами", "Перевод между своими картами",
     -500000, "UZS", -500000, "Проведена"],
    ["14.11.2026 06:00:00", "14.11.2026 06:00:00", "Перевод средств с депозита", "Перевод средств с депозита",
     1000000, "UZS", 1000000, "Проведена"],
    ["15.11.2026 12:00:00", "15.11.2026 12:00:00", "9860 **** **** 1111", "Перевод с номером карты",
     -200000, "UZS", -200000, "Проведена"],
    ["16.11.2026 00:00:00", "16.11.2026 00:00:00", "Вознаграждение на остаток", "Вознаграждение на остаток",
     1234.56, "UZS", 1234.56, "Проведена"],
    # A row the server cannot read: no date
    ["не дата", None, "BROKEN ROW", "Покупка", -100, "UZS", -100, "Проведена"],
]


def tbc():
    rows = {
        1: [("inline", "Выписка по карте")],
        2: ["Карта", "4400 00** **** 0042"],
        3: ["Период", "01.11.2026 - 30.11.2026"],
        4: ["Валюта счёта", "UZS"],
        6: TBC_HEADER,
    }
    for offset, row in enumerate(TBC_ROWS):
        rows[7 + offset] = row
    write("tbc-statement.xlsx", "Card Statement", rows)


PAYME_HEADER = ["Дата", "Название карты", "Номер карты", "Тип", "Получатель", "Описание", "Сумма"]

# Times are local already
PAYME_ROWS = [
    [excel_serial(2026, 11, 18, 9, 30), "Копилка демо", "8600 12** **** 7001", "Поступление", "Демо Банк",
     "Перевод на карту", 300000],
    [excel_serial(2026, 11, 18, 21, 5, 30), "Копилка демо", "8600 12** **** 7001", "Списание", "DEMO STREAMING",
     "Оплата услуг", 99000],
    [excel_serial(2026, 11, 19, 0, 10), "Зарплатная демо", "9860 34** **** 7002", "Списание", "Тестов Т.",
     "Перевод с карты", 150000],
]


def payme():
    rows = {1: PAYME_HEADER}
    for offset, row in enumerate(PAYME_ROWS):
        rows[2 + offset] = row
    write("payme-cheques.xlsx", "Filtered_Cheques", rows)


def unknown():
    write("unknown-workbook.xlsx", "Лист1", {1: ["Что-то", "Совсем", "Другое"], 2: [1, 2, 3]})


if __name__ == "__main__":
    tbc()
    payme()
    unknown()
