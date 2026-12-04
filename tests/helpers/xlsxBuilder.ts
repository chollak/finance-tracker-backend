import zlib from 'zlib';

/**
 * Hand-made xlsx files for the reader's safety tests (#624 review): a part that inflates far past its size, sheets
 * that all point at one part, a header that lies about a size. The fixtures of real layouts are written by Python
 * (`tests/fixtures/statements/make-fixtures.py`), so the reader is not checked only against its own counterpart.
 */

export interface ZipEntryInput {
  name: string;
  data: Buffer | string;
  /** Written into both headers instead of the real inflated size. */
  claimedSize?: number;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** A zip of deflated entries, the layout of APPNOTE without extras. */
export function buildZip(entries: ZipEntryInput[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const compressed = zlib.deflateRawSync(data);
    const name = Buffer.from(entry.name, 'utf8');
    const size = entry.claimedSize ?? data.length;
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + compressed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const MAIN = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

export interface XlsxInput {
  /** Sheet names, each pointing at the worksheet part named in `targets` (by default its own `sheetN.xml`). */
  sheets: Array<{ name: string; target?: string }>;
  /** Worksheet parts by path under `xl/`: their whole XML. */
  parts: Record<string, string>;
  sharedStrings?: string;
  claimedSizes?: Record<string, number>;
}

/** An xlsx: the workbook, its relationships and the given parts. */
export function buildXlsx(input: XlsxInput): Buffer {
  const sheets = input.sheets.map((sheet, index) => ({ ...sheet, id: `rId${index + 1}`, target: sheet.target ?? `worksheets/sheet${index + 1}.xml` }));
  const workbook = `<workbook ${MAIN} xmlns:r="${REL}"><sheets>${sheets
    .map((sheet, index) => `<sheet name="${sheet.name}" sheetId="${index + 1}" r:id="${sheet.id}"/>`)
    .join('')}</sheets></workbook>`;
  const rels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
    .map(sheet => `<Relationship Id="${sheet.id}" Type="${REL}/worksheet" Target="${sheet.target}"/>`)
    .join('')}<Relationship Id="rIdS" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`;
  const root = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const entries: ZipEntryInput[] = [
    { name: '_rels/.rels', data: root },
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/_rels/workbook.xml.rels', data: rels },
    { name: 'xl/sharedStrings.xml', data: input.sharedStrings ?? `<sst ${MAIN}></sst>` },
    ...Object.entries(input.parts).map(([name, data]) => ({ name: `xl/${name}`, data, claimedSize: input.claimedSizes?.[name] })),
  ];
  return buildZip(entries);
}

/** A worksheet part around its rows' XML. */
export const worksheet = (rows: string) => `<worksheet ${MAIN}><sheetData>${rows}</sheetData></worksheet>`;
