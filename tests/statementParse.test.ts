import fs from 'fs';
import path from 'path';
import { parseStatementWorkbook } from '../src/modules/statementImport/domain/parseStatementWorkbook';
import { StatementOperation } from '../src/modules/statementImport/domain/statementOperation';
import { SheetRow, Workbook } from '../src/modules/statementImport/domain/workbook';
import { parseAmount, parseLocalDateTime } from '../src/modules/statementImport/domain/statementCells';
import { XlsxWorkbookReader } from '../src/modules/statementImport/infrastructure/xlsxWorkbookReader';
import { StatementUnreadableError } from '../src/modules/statementImport/domain/statementErrors';

/**
 * #624: the server reads a TBC card statement and a Payme export into one list of operations. The fixtures are made up
 * (`tests/fixtures/statements/make-fixtures.py`); the formats are those of #449, «Что известно о форматах».
 */

const FIXTURES = path.join(__dirname, 'fixtures', 'statements');
const fixture = (name: string) => fs.readFileSync(path.join(FIXTURES, name));
const reader = new XlsxWorkbookReader();

function parseFile(name: string) {
  const result = parseStatementWorkbook(reader.read(fixture(name)));
  if (!('operations' in result)) throw new Error(`not parsed: ${result.reason}`);
  return result;
}

const byMerchant = (operations: StatementOperation[], merchant: string) => operations.filter(op => op.merchant === merchant);

describe('the xlsx reader (#624)', () => {
  it('reads the sheet names, shared strings (rich text too), inline strings and numbers', () => {
    const workbook = reader.read(fixture('tbc-statement.xlsx'));
    expect(workbook.sheets.map(sheet => sheet.name)).toEqual(['Card Statement']);
    const rows = workbook.sheets[0].rows;
    expect(rows.find(row => row.number === 1)?.cells[0]).toBe('Выписка по карте');
    const header = rows.find(row => row.number === 6)!;
    expect(header.cells).toEqual([
      'Дата транзакции', 'Дата обработки', 'Описание', 'Тип транзакции', 'Сумма транзакции', 'Валюта', 'Фактическая сумма', 'Статус',
    ]);
    expect(rows.find(row => row.number === 10)?.cells[6]).toBe(-125000.5);
  });

  it('keeps an empty cell in its column', () => {
    const rows = reader.read(fixture('tbc-statement.xlsx')).sheets[0].rows;
    const pending = rows.find(row => row.number === 11)!;
    expect(pending.cells[1]).toBeNull();
    expect(pending.cells[7]).toBe('Ожидается');
  });

  it('refuses what is not a zip, and a zip without a workbook, with STATEMENT_UNREADABLE', () => {
    expect(() => reader.read(Buffer.from('Дата;Сумма\n01.11.2026;100\n'))).toThrow(StatementUnreadableError);
    expect(() => reader.read(Buffer.alloc(0))).toThrow(StatementUnreadableError);
    const notAWorkbook = fixture('tbc-statement.xlsx');
    // The first entry's name, «[Content_Types].xml», is kept; the workbook's own entry is renamed away
    const broken = Buffer.from(notAWorkbook.toString('latin1').split('xl/workbook.xml').join('xl/workbook.xmX'), 'latin1');
    expect(() => reader.read(broken)).toThrow(StatementUnreadableError);
  });

  it('does not inflate an entry past its limit (a zip bomb is refused, not read)', () => {
    const small = new XlsxWorkbookReader({ maxEntryBytes: 1024 });
    expect(() => small.read(fixture('tbc-statement.xlsx'))).toThrow(StatementUnreadableError);
  });
});

describe('a TBC statement (#624)', () => {
  const { source, operations, warnings } = parseFile('tbc-statement.xlsx');

  it('is told by its content', () => {
    expect(source).toBe('tbc');
    expect(operations).toHaveLength(9);
  });

  it('turns UTC into Tashkent time, the day too', () => {
    const [metro] = byMerchant(operations, 'DEMO METRO');
    expect(metro.occurredAt).toBe('2026-11-08T08:02:00+05:00');
    const cafes = byMerchant(operations, 'SAMPLE CAFE');
    expect(cafes.map(op => op.occurredAt)).toEqual(['2026-11-09T01:30:00+05:00', '2026-11-09T01:30:00+05:00']);
  });

  it('writes «Фактическая сумма» in sums as minor units, the purchase currency apart', () => {
    const [metro] = byMerchant(operations, 'DEMO METRO');
    expect(metro).toMatchObject({ amountMinor: 170000, currency: 'UZS', direction: 'debit', kind: 'purchase', pending: false, cardLast4: '0042' });
    expect(metro.originalAmount).toBeUndefined();
    expect(metro.originalCurrency).toBeUndefined();

    const [almaty] = byMerchant(operations, 'EXAMPLE SHOP ALMATY');
    expect(almaty).toMatchObject({ amountMinor: 12500050, currency: 'UZS', originalAmount: 5000, originalCurrency: 'KZT' });
  });

  it('marks «Ожидается»; without «Фактическая сумма» a purchase in sums keeps its own amount', () => {
    const [taxi] = byMerchant(operations, 'TAXI PLACEHOLDER');
    expect(taxi).toMatchObject({ pending: true, amountMinor: 2300000, direction: 'debit', occurredAt: '2026-11-12T14:15:00+05:00' });
    expect(operations.filter(op => op.pending)).toHaveLength(1);
  });

  it('names the kind of every row', () => {
    expect(operations.map(op => [op.kind, op.direction, op.amountMinor])).toEqual([
      ['purchase', 'debit', 170000],
      ['purchase', 'debit', 4500000],
      ['purchase', 'debit', 4500000],
      ['purchase', 'debit', 12500050],
      ['purchase', 'debit', 2300000],
      ['own_transfer', 'debit', 50000000],
      ['deposit_transfer', 'credit', 100000000],
      ['card_transfer', 'debit', 20000000],
      ['interest', 'credit', 123456],
    ]);
  });

  it('warns about a row it cannot read, by its number and a code, without the row', () => {
    expect(warnings).toEqual([{ row: 16, code: 'no_date' }]);
  });

  it('gives a row the same id when the file is loaded again, and two equal rows two ids', () => {
    const again = parseFile('tbc-statement.xlsx');
    expect(again.operations.map(op => op.externalId)).toEqual(operations.map(op => op.externalId));
    const ids = new Set(operations.map(op => op.externalId));
    expect(ids.size).toBe(operations.length);
    const cafes = byMerchant(operations, 'SAMPLE CAFE');
    expect(cafes[0].externalId).toMatch(/^tbc:[0-9a-f]{20}:1$/);
    expect(cafes[1].externalId).toBe(cafes[0].externalId.replace(/:1$/, ':2'));
  });
});

describe('a Payme export (#624)', () => {
  const { source, operations, warnings } = parseFile('payme-cheques.xlsx');

  it('keeps local time, «Списание» and «Поступление», and only the last four digits of the card', () => {
    expect(source).toBe('payme');
    expect(warnings).toEqual([]);
    expect(operations.map(op => ({ ...op, externalId: undefined }))).toEqual([
      {
        source: 'payme', externalId: undefined, cardLast4: '7001', occurredAt: '2026-11-18T09:30:00+05:00', amountMinor: 30000000,
        currency: 'UZS', direction: 'credit', kind: 'card_transfer', merchant: 'Демо Банк', pending: false,
      },
      {
        source: 'payme', externalId: undefined, cardLast4: '7001', occurredAt: '2026-11-18T21:05:30+05:00', amountMinor: 9900000,
        currency: 'UZS', direction: 'debit', kind: 'purchase', merchant: 'DEMO STREAMING', pending: false,
      },
      {
        source: 'payme', externalId: undefined, cardLast4: '7002', occurredAt: '2026-11-19T00:10:00+05:00', amountMinor: 15000000,
        currency: 'UZS', direction: 'debit', kind: 'card_transfer', merchant: 'Тестов Т.', pending: false,
      },
    ]);
    expect(JSON.stringify(operations)).not.toMatch(/8600|9860/);
  });

  it('gives the same ids to the same file', () => {
    expect(parseFile('payme-cheques.xlsx').operations.map(op => op.externalId)).toEqual(operations.map(op => op.externalId));
    expect(operations[0].externalId).toMatch(/^payme:[0-9a-f]{20}:1$/);
  });
});

describe('a workbook the server does not know (#624)', () => {
  it('is refused with a reason', () => {
    expect(parseStatementWorkbook(reader.read(fixture('unknown-workbook.xlsx')))).toEqual({ reason: 'unknown_format' });
  });

  it('a TBC sheet without its header is refused too', () => {
    const workbook: Workbook = { date1904: false, sheets: [{ name: 'Card Statement', rows: [{ number: 1, cells: ['Выписка'] }] }] };
    expect(parseStatementWorkbook(workbook)).toEqual({ reason: 'no_header' });
  });
});

describe('ids that survive a longer file (#624)', () => {
  const header: SheetRow = { number: 6, cells: ['Дата транзакции', 'Описание', 'Тип транзакции', 'Сумма транзакции', 'Валюта', 'Фактическая сумма'] };
  const row = (number: number, date: string, merchant: string): SheetRow => ({
    number, cells: [date, merchant, 'Покупка', -1000, 'UZS', -1000],
  });
  const statement = (rows: SheetRow[]): Workbook => ({ date1904: false, sheets: [{ name: 'Card Statement', rows: [header, ...rows] }] });
  const ids = (workbook: Workbook) => {
    const result = parseStatementWorkbook(workbook);
    if (!('operations' in result)) throw new Error(result.reason);
    return result.operations.map(op => op.externalId);
  };

  it('a row keeps its id when other rows come before it in the next file', () => {
    const first = ids(statement([row(7, '10.11.2026 10:00', 'A'), row(8, '11.11.2026 10:00', 'B')]));
    const longer = ids(statement([row(7, '09.11.2026 10:00', 'Z'), row(8, '10.11.2026 10:00', 'A'), row(9, '11.11.2026 10:00', 'B')]));
    expect(longer.slice(1)).toEqual(first);
  });
});

describe('the cells of a statement (#624)', () => {
  it('reads amounts written as text: spaces, a decimal comma, a minus sign, a currency code', () => {
    expect(parseAmount('-15 000,00 KZT')).toEqual({ value: -15000, currency: 'KZT' });
    expect(parseAmount('1 234 567.89')).toEqual({ value: 1234567.89, currency: null });
    expect(parseAmount('−200,5')).toEqual({ value: -200.5, currency: null });
    expect(parseAmount('1,234,000')).toEqual({ value: 1234000, currency: null });
    expect(parseAmount(-3.5)).toEqual({ value: -3.5, currency: null });
    expect(parseAmount('сумма')).toBeNull();
    expect(parseAmount(null)).toBeNull();
  });

  it('reads a time written as text or as an Excel date number', () => {
    expect(parseLocalDateTime('16.11.2026 03:02:15', false)).toEqual({ year: 2026, month: 11, day: 16, hour: 3, minute: 2, second: 15 });
    expect(parseLocalDateTime('2026-11-16 03:02', false)).toEqual({ year: 2026, month: 11, day: 16, hour: 3, minute: 2, second: 0 });
    expect(parseLocalDateTime('16.11.2026', false)).toEqual({ year: 2026, month: 11, day: 16, hour: 0, minute: 0, second: 0 });
    // 46342.5 is 2026-11-16 12:00 in the 1900 system
    expect(parseLocalDateTime(46342.5, false)).toEqual({ year: 2026, month: 11, day: 16, hour: 12, minute: 0, second: 0 });
    expect(parseLocalDateTime(46342.5 - 1462, true)).toEqual({ year: 2026, month: 11, day: 16, hour: 12, minute: 0, second: 0 });
    expect(parseLocalDateTime('31.02.2026 10:00', false)).toBeNull();
    expect(parseLocalDateTime('не дата', false)).toBeNull();
  });
});
