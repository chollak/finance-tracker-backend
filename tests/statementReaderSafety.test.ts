import { ParseStatementUseCase } from '../src/modules/statementImport/application/parseStatement';
import { XlsxWorkbookReader } from '../src/modules/statementImport/infrastructure/xlsxWorkbookReader';
import { readSharedStrings, readSheetRows, SheetLimits, TooManyCellsError } from '../src/modules/statementImport/infrastructure/spreadsheetXml';
import { timedInWorker } from './helpers/timedInWorker';
import { buildXlsx, worksheet } from './helpers/xlsxBuilder';

/**
 * #624 review: a statement is the user's file, and the live process reads it. A few kilobytes must not hold the event
 * loop, fill the memory or quietly shift the data: a zip bomb, a cell past the last column, tags left open, an empty
 * shared string.
 */

const limits = (): SheetLimits => ({ cellsRead: { count: 0 }, maxCells: 500_000 });

/** The reason a file is refused with, or 'parsed'. */
function outcome(bytes: Buffer, reader = new XlsxWorkbookReader()): string {
  const result = new ParseStatementUseCase(reader).execute({ bytes });
  if (result.success) return 'parsed';
  return (result.error.context as { reason: string }).reason;
}

function timed<T>(run: () => T): { value: T; ms: number } {
  const started = performance.now();
  const value = run();
  return { value, ms: performance.now() - started };
}

describe('a zip bomb (#624 review)', () => {
  it('thirty sheets pointing at one part of 20 MB: the part is read once and refused for its cells, quickly', () => {
    const big = worksheet('<row><c><v>1</v></c></row>'.repeat(800_000));
    const file = buildXlsx({
      sheets: Array.from({ length: 30 }, (_, index) => ({ name: `Лист${index + 1}`, target: 'worksheets/big.xml' })),
      parts: { 'worksheets/big.xml': big },
    });
    expect(file.length).toBeLessThan(200_000);
    const { value, ms } = timed(() => outcome(file));
    expect(value).toBe('too_large');
    expect(ms).toBeLessThan(5000);
  });

  it('every part together within one budget: two parts of 30 MB are refused, though each fits', () => {
    const blank = worksheet(' '.repeat(30 * 1024 * 1024));
    const file = buildXlsx({
      sheets: [{ name: 'Лист1', target: 'worksheets/a.xml' }, { name: 'Лист2', target: 'worksheets/b.xml' }],
      parts: { 'worksheets/a.xml': blank, 'worksheets/b.xml': `${blank} ` },
    });
    expect(outcome(file)).toBe('too_large');
  });

  it('a header that lies about the size does not let more out: what inflates is limited, not what is claimed', () => {
    const file = buildXlsx({
      sheets: [{ name: 'Card Statement' }],
      parts: { 'worksheets/sheet1.xml': worksheet('<row><c><v>1</v></c></row>'.repeat(40_000)) },
      claimedSizes: { 'worksheets/sheet1.xml': 100 },
    });
    expect(outcome(file, new XlsxWorkbookReader({ maxTotalBytes: 64 * 1024 }))).toBe('too_large');
  });

  it('a recognised sheet is the only one read: another sheet past the budget does not matter', () => {
    const header = '<row r="6"><c r="A6" t="inlineStr"><is><t>Фактическая сумма</t></is></c></row>';
    const file = buildXlsx({
      sheets: [{ name: 'Card Statement', target: 'worksheets/ok.xml' }, { name: 'Другое', target: 'worksheets/big.xml' }],
      parts: { 'worksheets/ok.xml': worksheet(header), 'worksheets/big.xml': worksheet(' '.repeat(200_000)) },
    });
    expect(outcome(file, new XlsxWorkbookReader({ maxTotalBytes: 100_000 }))).toBe('parsed');
  });
});

describe('a cell past the last column (#624 review)', () => {
  const sheetWith = (cells: string) =>
    buildXlsx({ sheets: [{ name: 'Card Statement' }], parts: { 'worksheets/sheet1.xml': worksheet(`<row r="1">${cells}</row>`) } });

  it('is refused at once, not grown into gigabytes of empty cells', () => {
    for (const reference of ['ZZZZZZ1', 'EAAAAA1', 'XFE1']) {
      const { value, ms } = timed(() => outcome(sheetWith(`<c r="${reference}"><v>1</v></c>`)));
      expect(value).toBe('not_xlsx');
      expect(ms).toBeLessThan(200);
    }
  });

  it('XFD, the last column, is still a column', () => {
    const rows = readSheetRows(worksheet('<row r="1"><c r="XFD1"><v>7</v></c></row>'), [], limits());
    expect(rows[0].cells).toHaveLength(16384);
    expect(rows[0].cells[16383]).toBe(7);
  });
});

describe('XML read in linear time (#624 review, as #269 for the log)', () => {
  // Loading TypeScript in each worker takes a few seconds on a busy machine
  jest.setTimeout(60_000);
  // In a worker: a quadratic regression would hold Jest's own thread, and the test would hang, not fail (#632)
  const SPREADSHEET_XML = 'src/modules/statementImport/infrastructure/spreadsheetXml.ts';
  const rowsTime = (xml: string) => timedInWorker(SPREADSHEET_XML, 'readSheetRows', [xml, [], limits()], 10_000);

  it('a tag with a long run of name characters and no «=»', async () => {
    expect(await rowsTime(worksheet(`<row ${'a'.repeat(2_000_000)}/>`))).toBeLessThan(500);
  });

  it('rows, cells and shared strings left open', async () => {
    for (const xml of [worksheet('<row>'.repeat(200_000)), worksheet(`<row>${'<c>'.repeat(200_000)}</row>`)]) {
      expect(await rowsTime(xml)).toBeLessThan(500);
    }
    const ms = await timedInWorker(SPREADSHEET_XML, 'readSharedStrings', [`<sst>${'<si>'.repeat(200_000)}</sst>`], 10_000);
    expect(ms).toBeLessThan(500);
  });

  it('a tag without its «>»', async () => {
    expect(await rowsTime(worksheet(`<row r="1">${'<c r="A1" '.repeat(200_000)}`))).toBeLessThan(500);
  });

  it('a call past its deadline is a red test with the reason, not a hung run', async () => {
    // A row of a million cells under no budget takes far longer than a millisecond
    const huge = worksheet(`<row r="1">${'<c><v>1</v></c>'.repeat(1_000_000)}</row>`);
    const noBudget = { cellsRead: { count: 0 }, maxCells: Number.MAX_SAFE_INTEGER };
    await expect(timedInWorker(SPREADSHEET_XML, 'readSheetRows', [huge, [], noBudget], 1)).rejects.toThrow('did not finish in 1 ms');
  });
});

describe('the cell budget counts as it reads (#632)', () => {
  it('a row of a million empty cells stops at the budget, not after the row is built', () => {
    const xml = worksheet(`<row r="1">${'<c/>'.repeat(1_000_000)}</row>`);
    const budget = { cellsRead: { count: 0 }, maxCells: 1000 };
    expect(() => readSheetRows(xml, [], budget)).toThrow(TooManyCellsError);
    expect(budget.cellsRead.count).toBe(1001);
  });

  it('the empty cells before a far column count too', () => {
    const budget = { cellsRead: { count: 0 }, maxCells: 1000 };
    expect(() => readSheetRows(worksheet('<row r="1"><c r="ZZ1"><v>1</v></c></row>'), [], budget)).not.toThrow();
    expect(budget.cellsRead.count).toBe(702);
    expect(() => readSheetRows(worksheet('<row r="2"><c r="AAA2"><v>1</v></c></row>'), [], budget)).toThrow(TooManyCellsError);
  });

  it('shared strings are in the same budget', () => {
    const budget = { cellsRead: { count: 0 }, maxCells: 1000 };
    expect(() => readSharedStrings(`<sst>${'<si/>'.repeat(5000)}</sst>`, budget)).toThrow(TooManyCellsError);
    expect(budget.cellsRead.count).toBe(1001);
  });

  it('a file of tiny shared strings is refused as too large, quickly', () => {
    const file = buildXlsx({
      sheets: [{ name: 'Card Statement' }],
      parts: { 'worksheets/sheet1.xml': worksheet('<row r="1"><c r="A1" t="s"><v>0</v></c></row>') },
      sharedStrings: `<sst>${'<si/>'.repeat(600_000)}</sst>`,
    });
    const { value, ms } = timed(() => outcome(file));
    expect(value).toBe('too_large');
    expect(ms).toBeLessThan(5000);
  });
});

describe('shared strings keep their places (#624 review)', () => {
  it('an empty <si/> is an empty string, not a skip that shifts the rest', () => {
    expect(readSharedStrings('<sst><si/><si><t>a</t></si><si><t>b</t></si></sst>')).toEqual(['', 'a', 'b']);
    expect(readSharedStrings('<x:sst><x:si/><x:si><x:t>a</x:t></x:si></x:sst>')).toEqual(['', 'a']);
  });

  it('an empty <t/> inside rich text is nothing', () => {
    expect(readSharedStrings('<sst><si><r><t xml:space="preserve"/></r><r><t>b</t></r></si><si><t>c</t></si></sst>')).toEqual(['b', 'c']);
  });

  it('a phonetic run is not part of the text', () => {
    expect(readSharedStrings('<sst><si><t>東京</t><rPh sb="0" eb="2"><t>トウキョウ</t></rPh></si></sst>')).toEqual(['東京']);
  });
});
