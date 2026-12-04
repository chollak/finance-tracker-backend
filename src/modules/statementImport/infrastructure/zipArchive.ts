import zlib from 'zlib';

/**
 * The few bytes of the zip format an xlsx needs (#624): the central directory, stored and deflated entries. No
 * dependency: Node's zlib inflates, the rest is the fixed layout of PKWARE's APPNOTE. ZIP64 and encrypted entries are
 * refused — a statement of a few hundred rows is neither.
 */

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_FILE_HEADER = 0x04034b50;
const END_RECORD_LENGTH = 22;
const MAX_COMMENT_LENGTH = 0xffff;
const ZIP64_MARKER = 0xffffffff;
const STORED = 0;
const DEFLATED = 8;
const ENCRYPTED_FLAG = 0x1;

export class NotAZipError extends Error {
  constructor(reason: string) {
    super(`Not a readable zip archive: ${reason}`);
    this.name = 'NotAZipError';
  }
}

/** The archive holds more than the budget lets out: a zip bomb, or simply no statement. */
export class ZipTooLargeError extends NotAZipError {
  constructor() {
    super('more to inflate than the budget');
    this.name = 'ZipTooLargeError';
  }
}

interface Entry {
  method: number;
  flags: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

export interface ZipLimits {
  /**
   * All the entries of one file together are not inflated past this: a small file that inflates to gigabytes — in one
   * entry or in many — is refused, not read. Each entry is inflated once.
   */
  maxTotalBytes: number;
  maxEntries: number;
}

function findEndRecord(bytes: Buffer): number {
  const lowest = Math.max(0, bytes.length - END_RECORD_LENGTH - MAX_COMMENT_LENGTH);
  for (let offset = bytes.length - END_RECORD_LENGTH; offset >= lowest; offset--) {
    if (bytes.readUInt32LE(offset) === END_OF_CENTRAL_DIRECTORY) return offset;
  }
  throw new NotAZipError('no end of central directory');
}

function readDirectory(bytes: Buffer, limits: ZipLimits): Map<string, Entry> {
  if (bytes.length < END_RECORD_LENGTH) throw new NotAZipError('too short');
  const end = findEndRecord(bytes);
  const count = bytes.readUInt16LE(end + 10);
  let offset = bytes.readUInt32LE(end + 16);
  if (count > limits.maxEntries) throw new NotAZipError('too many entries');
  if (offset === ZIP64_MARKER) throw new NotAZipError('zip64');

  const entries = new Map<string, Entry>();
  for (let index = 0; index < count; index++) {
    if (offset + 46 > bytes.length || bytes.readUInt32LE(offset) !== CENTRAL_DIRECTORY_ENTRY) {
      throw new NotAZipError('broken central directory');
    }
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const commentLength = bytes.readUInt16LE(offset + 32);
    const name = bytes.toString('utf8', offset + 46, offset + 46 + nameLength);
    entries.set(name, {
      flags: bytes.readUInt16LE(offset + 8),
      method: bytes.readUInt16LE(offset + 10),
      compressedSize: bytes.readUInt32LE(offset + 20),
      uncompressedSize: bytes.readUInt32LE(offset + 24),
      localHeaderOffset: bytes.readUInt32LE(offset + 42),
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** Inflates an entry within `budget` bytes, whatever its header says it holds. */
function inflate(bytes: Buffer, entry: Entry, budget: number): Buffer {
  if (entry.flags & ENCRYPTED_FLAG) throw new NotAZipError('encrypted entry');
  if ([entry.compressedSize, entry.uncompressedSize, entry.localHeaderOffset].includes(ZIP64_MARKER)) throw new NotAZipError('zip64');
  if (entry.uncompressedSize > budget) throw new ZipTooLargeError();

  const header = entry.localHeaderOffset;
  if (header + 30 > bytes.length || bytes.readUInt32LE(header) !== LOCAL_FILE_HEADER) throw new NotAZipError('broken local header');
  const start = header + 30 + bytes.readUInt16LE(header + 26) + bytes.readUInt16LE(header + 28);
  const data = bytes.subarray(start, start + entry.compressedSize);
  if (data.length !== entry.compressedSize) throw new NotAZipError('truncated entry');

  if (entry.method === STORED) {
    if (data.length > budget) throw new ZipTooLargeError();
    return data;
  }
  if (entry.method !== DEFLATED) throw new NotAZipError('unsupported compression');
  try {
    // The header's size is the sender's word: the limit is on what actually comes out
    return zlib.inflateRawSync(data, { maxOutputLength: Math.max(budget, 1) });
  } catch (error) {
    // Node's RangeError when the output passes the limit, told by its code (not `instanceof`: Jest's realm has its
    // own RangeError); anything else is a broken stream
    if ((error as { code?: unknown }).code === 'ERR_BUFFER_TOO_LARGE') throw new ZipTooLargeError();
    throw new NotAZipError('entry does not inflate');
  }
}

/**
 * The entries of a zip archive by name, inflated on demand, each once, all of them within one budget. Throws
 * NotAZipError on anything it cannot read.
 */
export class ZipArchive {
  private readonly entries: Map<string, Entry>;
  private readonly texts = new Map<string, string>();
  private inflatedBytes = 0;

  constructor(private readonly bytes: Buffer, private readonly limits: ZipLimits) {
    this.entries = readDirectory(bytes, limits);
  }

  /** The entry as UTF-8 text, or null when the archive has no such entry. */
  text(name: string): string | null {
    const known = this.texts.get(name);
    if (known !== undefined) return known;
    const entry = this.entries.get(name);
    if (!entry) return null;
    const data = inflate(this.bytes, entry, this.limits.maxTotalBytes - this.inflatedBytes);
    this.inflatedBytes += data.length;
    const text = data.toString('utf8');
    this.texts.set(name, text);
    return text;
  }
}
