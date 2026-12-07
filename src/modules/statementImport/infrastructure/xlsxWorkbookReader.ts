import path from 'path';
import { StatementUnreadableError } from '../domain/statementErrors';
import { SheetRow, Workbook, WorkbookReader, WorkbookSheet } from '../domain/workbook';
import { ColumnOutOfRangeError, elementsOf, readSharedStrings, readSheetRows, SheetLimits, TooManyCellsError } from './spreadsheetXml';
import { NotAZipError, ZipArchive, ZipLimits, ZipTooLargeError } from './zipArchive';

/**
 * An xlsx file as a Workbook (#624), with no dependency: an xlsx is a zip of XML parts (ECMA-376), and a statement
 * needs only the sheet names, the shared strings and the cells' values. The parts are found the way Excel links them —
 * `_rels/.rels` → the workbook → its relationships → the sheets — with the usual paths as the fallback.
 */

export interface XlsxLimits extends ZipLimits {
  /** Cells read in the whole file; a statement of a year is a few tens of thousands. */
  maxCells: number;
}

const DEFAULT_LIMITS: XlsxLimits = {
  // A statement of a year is a few megabytes of XML; ten times the request's 5 MB, for every part together, still stops
  // a zip bomb — one part of gigabytes or thirty sheets pointing at one part of 48 MB (#624 review)
  maxTotalBytes: 50 * 1024 * 1024,
  maxEntries: 1000,
  maxCells: 500_000,
};

/** The reader's own errors as the refusal the user gets; anything else is a bug and goes on as is. */
function refusalOf(error: unknown): unknown {
  if (error instanceof StatementUnreadableError) return error;
  if (error instanceof ZipTooLargeError || error instanceof TooManyCellsError) return new StatementUnreadableError('too_large');
  if (error instanceof NotAZipError || error instanceof ColumnOutOfRangeError || (error as Error)?.name === 'RangeError') {
    return new StatementUnreadableError('not_xlsx');
  }
  return error;
}

/** A function read once and remembered; its failure is the refusal of the file. */
function once<T>(read: () => T): () => T {
  let value: { result: T } | null = null;
  return () => {
    if (value === null) {
      try {
        value = { result: read() };
      } catch (error) {
        throw refusalOf(error);
      }
    }
    return value.result;
  };
}

const OFFICE_DOCUMENT = /\/officeDocument$/;
const SHARED_STRINGS = /\/sharedStrings$/;

interface Relationship {
  type: string;
  target: string;
}

/** A relationship's target as an archive path, relative to the part that names it. */
function resolveTarget(fromPart: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  return path.posix.normalize(path.posix.join(path.posix.dirname(fromPart), target));
}

/** The relationships of a part: `xl/workbook.xml` → `xl/_rels/workbook.xml.rels`. */
function relationshipsOf(archive: ZipArchive, part: string): Map<string, Relationship> {
  const relsPath = path.posix.join(path.posix.dirname(part), '_rels', `${path.posix.basename(part)}.rels`);
  const xml = archive.text(relsPath) ?? '';
  return new Map(
    elementsOf(xml, 'Relationship').map(attributes => [
      attributes.Id ?? '',
      { type: attributes.Type ?? '', target: resolveTarget(part, attributes.Target ?? '') },
    ]),
  );
}

function workbookPath(archive: ZipArchive): string {
  const root = [...relationshipsOf(archive, '').values()].find(rel => OFFICE_DOCUMENT.test(rel.type));
  return root?.target ?? 'xl/workbook.xml';
}

function readWorkbook(archive: ZipArchive, maxCells: number): Workbook {
  const workbookPart = workbookPath(archive);
  const workbookXml = archive.text(workbookPart);
  if (workbookXml === null) throw new StatementUnreadableError('not_xlsx');

  const relationships = relationshipsOf(archive, workbookPart);
  const sharedStringsPart = [...relationships.values()].find(rel => SHARED_STRINGS.test(rel.type))?.target ?? 'xl/sharedStrings.xml';
  // One budget for the shared strings and every sheet's cells (#632)
  const limits: SheetLimits = { cellsRead: { count: 0 }, maxCells };
  const sharedStrings = readSharedStrings(archive.text(sharedStringsPart) ?? '', limits);

  const properties = elementsOf(workbookXml, 'workbookPr')[0] ?? {};
  const date1904 = properties.date1904 === '1' || properties.date1904 === 'true';

  // A sheet's rows are read only when asked, and a part several sheets point at is read once
  const rowsOfPart = new Map<string, () => SheetRow[]>();
  const rowsOf = (target: string) => {
    const known = rowsOfPart.get(target);
    if (known) return known;
    const read = once(() => {
      const xml = archive.text(target);
      return xml === null ? [] : readSheetRows(xml, sharedStrings, limits);
    });
    rowsOfPart.set(target, read);
    return read;
  };
  const sheets: WorkbookSheet[] = elementsOf(workbookXml, 'sheet').map((attributes, index) => {
    const target = relationships.get(attributes.id ?? '')?.target ?? `xl/worksheets/sheet${index + 1}.xml`;
    return { name: attributes.name ?? '', rows: rowsOf(target) };
  });
  if (sheets.length === 0) throw new StatementUnreadableError('not_xlsx');
  return { date1904, sheets };
}

export class XlsxWorkbookReader implements WorkbookReader {
  private readonly limits: XlsxLimits;

  constructor(limits: Partial<XlsxLimits> = {}) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
  }

  /**
   * Throws StatementUnreadableError: `not_xlsx` for anything that is not an xlsx workbook, `too_large` for one that
   * holds more than a statement. A sheet's `rows()` throws the same when it is read.
   */
  read(bytes: Buffer): Workbook {
    try {
      return readWorkbook(new ZipArchive(bytes, this.limits), this.limits.maxCells);
    } catch (error) {
      throw refusalOf(error);
    }
  }
}
