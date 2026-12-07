import fs from 'fs';
import path from 'path';
import { parseStatementWorkbook } from '../src/modules/statementImport/domain/parseStatementWorkbook';
import { StatementOperation } from '../src/modules/statementImport/domain/statementOperation';
import { SheetRow, Workbook } from '../src/modules/statementImport/domain/workbook';
import { parseAmount, parseLocalDateTime, parseTimeOfDay } from '../src/modules/statementImport/domain/statementCells';
import { XlsxWorkbookReader } from '../src/modules/statementImport/infrastructure/xlsxWorkbookReader';
import { StatementUnreadableError } from '../src/modules/statementImport/domain/statementErrors';

/**
 * #624: the server reads a TBC card statement and a Payme export into one list of operations. The fixtures are made up
 * (`tests/fixtures/statements/make-fixtures.py`) in the layout of the real files: the column names and the form of the
 * values the coordinator read off them (PR #631, «Прогон на настоящих файлах»).
 */

const FIXTURES = path.join(__dirname, 'fixtures', 'statements');
const fixture = (name: string) => fs.readFileSync(path.join(FIXTURES, name));
const reader = new XlsxWorkbookReader();

function parsed(result: ReturnType<typeof parseStatementWorkbook>) {
  if (!('operations' in result)) throw new Error(`not parsed: ${result.reason}`);
  return result;
}

const parseFile = (name: string) => parsed(parseStatementWorkbook(reader.read(fixture(name))));
const byMerchant = (operations: StatementOperation[], merchant: string) => operations.filter(op => op.merchant === merchant);

describe('the xlsx reader (#624)', () => {
  it('reads elements with the `x:` prefix, shared strings (rich text too) and numbers', () => {
    const workbook = reader.read(fixture('tbc-statement.xlsx'));
    expect(workbook.sheets.map(sheet => sheet.name)).toEqual(['Card Statement']);
    const rows = workbook.sheets[0].rows();
    expect(rows.find(row => row.number === 2)?.cells[0]).toBe('История транзакций по карте **** **** **** 0042');
    expect(rows.find(row => row.number === 6)?.cells).toEqual([
      'ID транзакции', 'Тип операции', 'TransactionType', 'Сумма транзакции', 'Фактическая сумма', 'Дата/время транзакции',
      'Дата обработки', 'Имя получателя', 'Имя отправителя', 'Компания', 'Статус',
    ]);
    expect(rows.find(row => row.number === 10)?.cells[4]).toBe('125000.50 UZS');
    expect(reader.read(fixture('payme-cheques.xlsx')).sheets[0].rows()[2].cells[5]).toBe(99000.5);
  });

  it('keeps an empty cell in its column', () => {
    const rows = reader.read(fixture('tbc-statement.xlsx')).sheets[0].rows();
    const total = rows[rows.length - 1];
    expect(total.cells.slice(0, 5)).toEqual([null, null, null, null, '2 000 000.00 UZS']);
  });

  it('refuses what is not a zip, and a zip without a workbook, with STATEMENT_UNREADABLE', () => {
    expect(() => reader.read(Buffer.from('Дата;Сумма\n01.11.2026;100\n'))).toThrow(StatementUnreadableError);
    expect(() => reader.read(Buffer.alloc(0))).toThrow(StatementUnreadableError);
    const workbook = fixture('tbc-statement.xlsx');
    // The workbook's own entry is renamed away; the relationship pointing to it is compressed and keeps the old name
    const broken = Buffer.from(workbook.toString('latin1').split('xl/workbook.xml').join('xl/workbook.xmX'), 'latin1');
    expect(() => reader.read(broken)).toThrow(StatementUnreadableError);
  });

  it('does not inflate an entry past its limit (a zip bomb is refused, not read)', () => {
    const small = new XlsxWorkbookReader({ maxTotalBytes: 1024 });
    expect(() => small.read(fixture('tbc-statement.xlsx')).sheets[0].rows()).toThrow(StatementUnreadableError);
  });
});

describe('a TBC statement (#624)', () => {
  const { source, operations, warnings } = parseFile('tbc-statement.xlsx');

  it('is told by its content; the bank header, the empty row and the total are no operations', () => {
    expect(source).toBe('tbc');
    expect(operations).toHaveLength(13);
  });

  it('takes the time from «Дата/время транзакции» and turns UTC into Tashkent time, the day too', () => {
    const [metro] = byMerchant(operations, 'DEMO METRO');
    expect(metro.occurredAt).toBe('2026-11-08T08:02:00+05:00');
    const cafes = byMerchant(operations, 'SAMPLE CAFE');
    expect(cafes.map(op => op.occurredAt)).toEqual(['2026-11-09T01:30:00+05:00', '2026-11-09T01:30:00+05:00']);
  });

  it('writes «Фактическая сумма» in sums as minor units, the purchase amount and currency apart', () => {
    const [metro] = byMerchant(operations, 'DEMO METRO');
    expect(metro).toMatchObject({ amountMinor: 170000, currency: 'UZS', direction: 'debit', kind: 'purchase', pending: false, cardLast4: '0042' });
    expect(metro.originalAmount).toBeUndefined();
    expect(metro.originalCurrency).toBeUndefined();

    expect(byMerchant(operations, 'EXAMPLE SHOP ALMATY')[0]).toMatchObject({ amountMinor: 12500050, originalAmount: 5000, originalCurrency: 'KZT' });
    expect(byMerchant(operations, 'DEMO SOFTWARE')[0]).toMatchObject({ amountMinor: 12600000, originalAmount: 10, originalCurrency: 'USD' });
  });

  it('marks «Ожидается»; without «Фактическая сумма» a purchase in sums keeps its own amount', () => {
    const [taxi] = byMerchant(operations, 'TAXI PLACEHOLDER');
    expect(taxi).toMatchObject({ pending: true, amountMinor: 2300000, direction: 'debit', occurredAt: '2026-11-12T14:15:00+05:00' });
    expect(operations.filter(op => op.pending)).toHaveLength(1);
  });

  it('takes the direction from «Тип операции», the kind from «TransactionType», the other side from «Компания» or the names', () => {
    expect(operations.map(op => [op.kind, op.direction, op.amountMinor, op.merchant])).toEqual([
      ['purchase', 'debit', 170000, 'DEMO METRO'],
      ['purchase', 'debit', 4500000, 'SAMPLE CAFE'],
      ['purchase', 'debit', 4500000, 'SAMPLE CAFE'],
      ['purchase', 'debit', 12500050, 'EXAMPLE SHOP ALMATY'],
      ['purchase', 'debit', 2300000, 'TAXI PLACEHOLDER'],
      ['own_transfer', 'debit', 50000000, 'ДЕМО Д.'],
      ['deposit_transfer', 'credit', 100000000, ''],
      ['deposit_transfer', 'debit', 20000000, ''],
      ['card_transfer', 'debit', 20000000, 'ТЕСТОВ Т.'],
      ['cash_withdrawal', 'debit', 30000000, 'DEMO ATM'],
      ['cashback', 'credit', 150000, ''],
      ['interest', 'credit', 123456, ''],
      ['purchase', 'debit', 12600000, 'DEMO SOFTWARE'],
    ]);
  });

  it('warns about a row it cannot read, by its number and a code, without the row', () => {
    expect(warnings).toEqual([{ row: 19, code: 'no_date' }]);
  });

  it('takes the id from «ID транзакции»: the same in the next file, two equal coffees two ids', () => {
    expect(operations.map(op => op.externalId).slice(0, 3)).toEqual(['tbc:4000000001', 'tbc:4000000002', 'tbc:4000000003']);
    expect(parseFile('tbc-statement.xlsx').operations.map(op => op.externalId)).toEqual(operations.map(op => op.externalId));
  });
});

describe('a Payme export (#624)', () => {
  const { source, operations, warnings } = parseFile('payme-cheques.xlsx');

  it('joins «Дата платежа» and «Время платежа» as local time; the card by its last four digits only', () => {
    expect(source).toBe('payme');
    expect(warnings).toEqual([]);
    expect(operations.map(op => ({ ...op, externalId: undefined }))).toEqual([
      {
        source: 'payme', externalId: undefined, cardLast4: '7001', occurredAt: '2026-11-18T09:30:00+05:00', amountMinor: 30000000,
        currency: 'UZS', direction: 'credit', kind: 'card_transfer', merchant: 'ДЕМО Д. карта ****0042', pending: false, status: 'completed', statusLabel: 'Оплачен',
      },
      {
        source: 'payme', externalId: undefined, cardLast4: '7001', occurredAt: '2026-11-18T21:05:30+05:00', amountMinor: 9900050,
        currency: 'UZS', direction: 'debit', kind: 'purchase', merchant: 'DEMO STREAMING', pending: false, status: 'completed', statusLabel: 'Оплачен',
      },
      {
        source: 'payme', externalId: undefined, cardLast4: '7002', occurredAt: '2026-11-19T00:10:00+05:00', amountMinor: 15000000,
        currency: 'UZS', direction: 'debit', kind: 'card_transfer', merchant: 'ТЕСТОВ Т.', pending: false, status: 'completed', statusLabel: 'Оплачен',
      },
      {
        source: 'payme', externalId: undefined, cardLast4: '7002', occurredAt: '2026-11-20T12:00:00+05:00', amountMinor: 20000000,
        currency: 'UZS', direction: 'debit', kind: 'cash_withdrawal', merchant: 'DEMO ATM', pending: false, status: 'completed', statusLabel: 'Оплачен',
      },
      {
        source: 'payme', externalId: undefined, cardLast4: '7002', occurredAt: '2026-11-21T08:00:00+05:00', amountMinor: 5000000,
        currency: 'UZS', direction: 'credit', kind: 'other', merchant: 'АКБ ДЕМО', pending: false, status: 'completed', statusLabel: 'Оплачен',
      },
    ]);
    expect(JSON.stringify(operations)).not.toMatch(/860012|986034/);
  });

  it('has no id of its own: a hash, the same for the same file', () => {
    expect(parseFile('payme-cheques.xlsx').operations.map(op => op.externalId)).toEqual(operations.map(op => op.externalId));
    expect(operations[0].externalId).toMatch(/^payme:[0-9a-f]{20}:1$/);
  });
});

describe('a workbook the server does not know (#624)', () => {
  it('is refused with a reason', () => {
    expect(parseStatementWorkbook(reader.read(fixture('unknown-workbook.xlsx')))).toEqual({ reason: 'unknown_format' });
  });

  it('a TBC sheet without its header is refused too', () => {
    const workbook: Workbook = { date1904: false, sheets: [{ name: 'Card Statement', rows: () => [{ number: 1, cells: ['Выписка'] }] }] };
    expect(parseStatementWorkbook(workbook)).toEqual({ reason: 'no_header' });
  });
});

describe('ids (#624)', () => {
  const statement = (header: string[], rows: SheetRow[]): Workbook => ({
    date1904: false,
    sheets: [{ name: 'Card Statement', rows: () => [{ number: 6, cells: header }, ...rows] }],
  });
  const ids = (workbook: Workbook) => parsed(parseStatementWorkbook(workbook)).operations.map(op => op.externalId);

  it('without the bank id, a row keeps its hash id when other rows come before it in the next file', () => {
    const header = ['Тип операции', 'TransactionType', 'Сумма транзакции', 'Фактическая сумма', 'Дата/время транзакции', 'Компания'];
    const row = (number: number, date: string, merchant: string): SheetRow => ({
      number, cells: ['Расходы', 'Транзакция по карте', '1000.00 UZS', '1000.00 UZS', date, merchant],
    });
    const first = ids(statement(header, [row(7, '10.11.2026 10:00:00', 'A'), row(8, '11.11.2026 10:00:00', 'B')]));
    const longer = ids(statement(header, [row(7, '09.11.2026 10:00:00', 'Z'), row(8, '10.11.2026 10:00:00', 'A'), row(9, '11.11.2026 10:00:00', 'B')]));
    expect(longer.slice(1)).toEqual(first);
    expect(first[0]).toMatch(/^tbc:[0-9a-f]{20}:1$/);
  });

  it('a bank id met twice in one file gets a repeat number on the second', () => {
    const header = ['ID транзакции', 'Тип операции', 'TransactionType', 'Фактическая сумма', 'Дата/время транзакции'];
    const row = (number: number): SheetRow => ({ number, cells: ['42', 'Расходы', 'Транзакция по карте', '1.00 UZS', '10.11.2026 10:00:00'] });
    expect(ids(statement(header, [row(7), row(8)]))).toEqual(['tbc:42', 'tbc:42:2']);
  });
});

describe('the cells of a statement (#624)', () => {
  it('reads amounts written as text: «число ВАЛЮТА», spaces, a decimal comma, a minus sign', () => {
    expect(parseAmount('1234.56 KZT')).toEqual({ value: 1234.56, currency: 'KZT' });
    expect(parseAmount('-15 000,00 KZT')).toEqual({ value: -15000, currency: 'KZT' });
    expect(parseAmount('1 234 567.89')).toEqual({ value: 1234567.89, currency: null });
    expect(parseAmount('−200,5')).toEqual({ value: -200.5, currency: null });
    expect(parseAmount('1,234,000')).toEqual({ value: 1234000, currency: null });
    expect(parseAmount(-3.5)).toEqual({ value: -3.5, currency: null });
    expect(parseAmount('сумма')).toBeNull();
    expect(parseAmount('')).toBeNull();
    expect(parseAmount(null)).toBeNull();
  });

  it('reads a time written as text or as an Excel date number', () => {
    expect(parseLocalDateTime('16.11.2026 03:02:15', false)).toEqual({ year: 2026, month: 11, day: 16, hour: 3, minute: 2, second: 15 });
    expect(parseLocalDateTime('16-11-2026', false)).toEqual({ year: 2026, month: 11, day: 16, hour: 0, minute: 0, second: 0 });
    expect(parseLocalDateTime('2026-11-16 03:02', false)).toEqual({ year: 2026, month: 11, day: 16, hour: 3, minute: 2, second: 0 });
    // 46342.5 is 2026-11-16 12:00 in the 1900 system
    expect(parseLocalDateTime(46342.5, false)).toEqual({ year: 2026, month: 11, day: 16, hour: 12, minute: 0, second: 0 });
    expect(parseLocalDateTime(46342.5 - 1462, true)).toEqual({ year: 2026, month: 11, day: 16, hour: 12, minute: 0, second: 0 });
    expect(parseLocalDateTime('31.02.2026 10:00', false)).toBeNull();
    expect(parseLocalDateTime('не дата', false)).toBeNull();
  });

  it('reads a time of day written as text or as an Excel fraction of a day', () => {
    expect(parseTimeOfDay('21:05:30')).toEqual({ hour: 21, minute: 5, second: 30 });
    expect(parseTimeOfDay('9:30')).toEqual({ hour: 9, minute: 30, second: 0 });
    expect(parseTimeOfDay(0.5)).toEqual({ hour: 12, minute: 0, second: 0 });
    expect(parseTimeOfDay('25:00')).toBeNull();
    expect(parseTimeOfDay('')).toBeNull();
  });
});

describe('the state of a row (#624 review)', () => {
  const tbc = (statuses: string[]): Workbook => ({
    date1904: false,
    sheets: [{
      name: 'Card Statement',
      rows: () => [
        { number: 6, cells: ['Тип операции', 'TransactionType', 'Фактическая сумма', 'Дата/время транзакции', 'Компания', 'Статус'] },
        ...statuses.map((status, index) => ({
          number: 7 + index,
          cells: ['Расходы', 'Транзакция по карте', '1000.00 UZS', '10.11.2026 10:00:00', 'DEMO SHOP', status],
        })),
      ],
    }],
  });
  const operationsOf = (workbook: Workbook) => parsed(parseStatementWorkbook(workbook)).operations;

  it('«Завершено» is completed, «Ожидается» pending, any other word other — with the word kept', () => {
    expect(operationsOf(tbc(['Завершено', 'Ожидается', 'Отклонено', 'Возврат'])).map(op => [op.status, op.statusLabel, op.pending])).toEqual([
      ['completed', 'Завершено', false],
      ['pending', 'Ожидается', true],
      ['other', 'Отклонено', false],
      ['other', 'Возврат', false],
    ]);
  });

  it('the fixtures: TBC «Завершено» and Payme «Оплачен» are completed', () => {
    expect(new Set(parseFile('tbc-statement.xlsx').operations.map(op => op.status))).toEqual(new Set(['completed', 'pending']));
    expect(parseFile('payme-cheques.xlsx').operations.every(op => op.status === 'completed' && op.statusLabel === 'Оплачен')).toBe(true);
  });

  it('is no part of the id: a row keeps its id once posted', () => {
    expect(operationsOf(tbc(['Ожидается']))[0].externalId).toBe(operationsOf(tbc(['Завершено']))[0].externalId);
  });
});

describe('a TBC row without «ID транзакции» by its own cells (#632)', () => {
  const header = ['Тип операции', 'TransactionType', 'Сумма транзакции', 'Фактическая сумма', 'Дата/время транзакции', 'Компания',
    'Статус', 'Номер карты'];
  const row = (number: number, overrides: Record<number, string> = {}): SheetRow => {
    const cells = ['Расходы', 'Транзакция по карте', '1000.00 UZS', '1000.00 UZS', '10.11.2026 10:00:00', 'DEMO SHOP', 'Завершено',
      '4278 **** **** 0042'];
    return { number, cells: cells.map((cell, index) => overrides[index] ?? cell) };
  };
  const operationsOf = (rows: SheetRow[]) => parsed(parseStatementWorkbook({
    date1904: false,
    sheets: [{ name: 'Card Statement', rows: () => [{ number: 6, cells: header }, ...rows] }],
  })).operations;

  it('a pending row keeps its id once posted: the state and «Фактическая сумма» are not part of it', () => {
    const [posted] = operationsOf([row(7)]);
    const [pending] = operationsOf([row(7, { 3: '', 6: 'Ожидается' })]);
    expect(posted.externalId).toMatch(/^tbc:[0-9a-f]{20}:1$/);
    expect(pending.externalId).toBe(posted.externalId);
  });

  it('what TBC wrote makes it: another shop, time or card is another row; equal rows count in file order', () => {
    const [first, otherShop, otherTime, otherCard, again] = operationsOf([
      row(7), row(8, { 5: 'OTHER SHOP' }), row(9, { 4: '10.11.2026 10:00:01' }), row(10, { 7: '4278 **** **** 0043' }), row(11),
    ]);
    expect(new Set([first, otherShop, otherTime, otherCard].map(op => op.externalId)).size).toBe(4);
    expect(again.externalId).toBe(first.externalId.replace(/:1$/, ':2'));
  });

  it('a row with the bank\'s id keeps it', () => {
    const withId = parsed(parseStatementWorkbook({
      date1904: false,
      sheets: [{ name: 'Card Statement', rows: () => [{ number: 6, cells: [...header, 'ID транзакции'] }, { number: 7, cells: [...row(7).cells, '4000000009'] }] }],
    })).operations;
    expect(withId[0].externalId).toBe('tbc:4000000009');
  });
});

describe('a Payme row by its own cells (#624 review)', () => {
  const header = ['Дата платежа', 'Время платежа', 'Тип операции', 'Имя поставщика', 'Сумма платежа', 'Категория', 'Номер карты',
    'Название карты', 'Комментарий к платежу', 'Состояние чека', 'Терминал'];
  const row = (number: number, overrides: Record<number, string | number> = {}): SheetRow => {
    const cells: (string | number)[] = ['18-11-2026', '21:05:30', 'Списание', 'DEMO SHOP', 99000, 'магазин', '860012******7001', 'Демо',
      'Покупка', 'Оплачен', 'T0001'];
    return { number, cells: cells.map((cell, index) => overrides[index] ?? cell) };
  };
  const payme = (rows: SheetRow[]): Workbook => ({
    date1904: false,
    sheets: [{ name: 'Filtered_Cheques', rows: () => [{ number: 1, cells: header }, ...rows] }],
  });
  const operationsOf = (rows: SheetRow[]) => parsed(parseStatementWorkbook(payme(rows))).operations;

  it('the id is made of what Payme wrote, not of what the parser reads into it: the comment changes the kind, not the id', () => {
    const [purchase, cash] = operationsOf([row(2), row(3, { 8: 'Выдача наличных' })]);
    expect([purchase.kind, cash.kind]).toEqual(['purchase', 'cash_withdrawal']);
    expect(cash.externalId).toBe(purchase.externalId.replace(/:1$/, ':2'));
  });

  it('another terminal is another row; the state is not part of the id', () => {
    const [first, otherTerminal] = operationsOf([row(2), row(3, { 10: 'T0002' })]);
    expect(otherTerminal.externalId).toMatch(/:1$/);
    expect(otherTerminal.externalId).not.toBe(first.externalId);
    expect(operationsOf([row(2, { 9: 'Ожидается' })])[0].externalId).toBe(first.externalId);
  });

  it('«Покупка» in the comment outweighs the category «перевод»', () => {
    expect(operationsOf([row(2, { 5: 'перевод' })])[0].kind).toBe('purchase');
    expect(operationsOf([row(2, { 5: 'перевод', 8: '' })])[0].kind).toBe('card_transfer');
  });

  it('a card-to-card transfer is a transfer, whatever the comment: «Перевод с карты» paid as «Оплата услуг…»', () => {
    // The real Davr → TBC transfer of the second statement: the debit's comment names a payment
    const [debit, credit] = operationsOf([
      row(2, { 3: 'Перевод с карты', 5: 'перевод', 8: 'Оплата услуг на терминалах, интернет' }),
      row(3, { 2: 'Поступление', 3: 'Перевод на карту', 5: 'перевод', 8: 'Перевод средств с карты' }),
    ]);
    expect([debit.kind, credit.kind]).toEqual(['card_transfer', 'card_transfer']);
  });

  it('the internet bank\'s «Списание со счёта» / «Получение платежа на счет» are transfers, not purchases', () => {
    const [out, into] = operationsOf([
      row(2, { 3: 'JSCB TBC Bank', 5: 'прочее', 8: 'Списание со счёта' }),
      row(3, { 2: 'Поступление', 3: 'JSCB TBC Bank', 5: 'прочее', 8: 'Получение платежа на счет' }),
    ]);
    expect([out.kind, into.kind]).toEqual(['card_transfer', 'card_transfer']);
  });
});
