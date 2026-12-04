import path from 'path';
import { StatementUnreadableError } from '../domain/statementErrors';
import { Workbook, WorkbookReader, WorkbookSheet } from '../domain/workbook';
import { elementsOf, readSharedStrings, readSheetRows } from './spreadsheetXml';
import { NotAZipError, ZipArchive, ZipLimits } from './zipArchive';

/**
 * An xlsx file as a Workbook (#624), with no dependency: an xlsx is a zip of XML parts (ECMA-376), and a statement
 * needs only the sheet names, the shared strings and the cells' values. The parts are found the way Excel links them —
 * `_rels/.rels` → the workbook → its relationships → the sheets — with the usual paths as the fallback.
 */

const DEFAULT_LIMITS: ZipLimits = {
  // A statement of a year is a few megabytes of XML; ten times the request's 5 MB still stops a zip bomb
  maxEntryBytes: 50 * 1024 * 1024,
  maxEntries: 1000,
};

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

function readWorkbook(archive: ZipArchive): Workbook {
  const workbookPart = workbookPath(archive);
  const workbookXml = archive.text(workbookPart);
  if (workbookXml === null) throw new StatementUnreadableError('not_xlsx');

  const relationships = relationshipsOf(archive, workbookPart);
  const sharedStringsPart = [...relationships.values()].find(rel => SHARED_STRINGS.test(rel.type))?.target ?? 'xl/sharedStrings.xml';
  const sharedStrings = readSharedStrings(archive.text(sharedStringsPart) ?? '');

  const properties = elementsOf(workbookXml, 'workbookPr')[0] ?? {};
  const date1904 = properties.date1904 === '1' || properties.date1904 === 'true';

  const sheets: WorkbookSheet[] = elementsOf(workbookXml, 'sheet').map((attributes, index) => {
    const target = relationships.get(attributes.id ?? '')?.target ?? `xl/worksheets/sheet${index + 1}.xml`;
    const xml = archive.text(target);
    return { name: attributes.name ?? '', rows: xml === null ? [] : readSheetRows(xml, sharedStrings) };
  });
  if (sheets.length === 0) throw new StatementUnreadableError('not_xlsx');
  return { date1904, sheets };
}

export class XlsxWorkbookReader implements WorkbookReader {
  private readonly limits: ZipLimits;

  constructor(limits: Partial<ZipLimits> = {}) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
  }

  /** Throws StatementUnreadableError('not_xlsx') for anything that is not an xlsx workbook. */
  read(bytes: Buffer): Workbook {
    try {
      return readWorkbook(new ZipArchive(bytes, this.limits));
    } catch (error) {
      if (error instanceof StatementUnreadableError) throw error;
      if (error instanceof NotAZipError || error instanceof RangeError) throw new StatementUnreadableError('not_xlsx');
      throw error;
    }
  }
}
