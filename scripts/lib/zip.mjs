import { deflateRawSync } from "node:zlib";

// Deterministic ZIP writer. Each entry uses DEFLATE at a fixed level (9) when the
// compressed bytes are smaller than the raw bytes, and STORED (no compression) otherwise.
// Entries are sorted by their UTF-8 path bytes and use a fixed timestamp, so the same files
// always produce byte-identical archives regardless of the order the caller passes them in.

const CRC32_POLYNOMIAL = 0xedb88320;

function crcTableEntry(byte) {
  let remainder = byte;
  for (let round = 0; round < 8; round += 1) {
    remainder = (remainder >>> 1) ^ (remainder & 1 ? CRC32_POLYNOMIAL : 0);
  }
  return remainder >>> 0;
}

const CRC32_TABLE = Uint32Array.from({ length: 256 }, (_, byte) => crcTableEntry(byte));

export function crc32(buffer) {
  let state = 0xffffffff;
  for (const byte of buffer) {
    state = (CRC32_TABLE[(state ^ byte) & 0xff] ^ (state >>> 8)) >>> 0;
  }
  return (state ^ 0xffffffff) >>> 0;
}

const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const END_RECORD_SIGNATURE = 0x06054b50;

const VERSION_MADE_BY = 20;
const VERSION_NEEDED = 20;
const UTF8_FLAG = 0x0800;
const STORED_METHOD = 0;
const DEFLATE_METHOD = 8;
const COMPRESSION_LEVEL = 9;
const DOS_TIME = 0;
const DOS_DATE = 0x0021; // 1980-01-01 00:00:00
const FILE_ATTRIBUTES = (0o100644 << 16) >>> 0;

const MAX_ENTRIES = 0xffff;
const MAX_UINT32 = 0xffffffff;
const SLASH_CODE = 0x2f;

const FORBIDDEN_PATH_PATTERN = /^\/|[\\\u0000]/u;

function unsafePathError(entryPath) {
  return new Error(`Unsafe zip entry path: ${String(entryPath)}`);
}

function isValidSegment(segment) {
  return segment.length > 0 && segment !== "." && segment !== ".." && !segment.includes(":");
}

function validateEntryPath(entryPath) {
  if (typeof entryPath !== "string" || entryPath.length === 0 || FORBIDDEN_PATH_PATTERN.test(entryPath)) {
    throw unsafePathError(entryPath);
  }
  const segments = [];
  let segmentStart = 0;
  for (let index = 0; index <= entryPath.length; index += 1) {
    if (index < entryPath.length && entryPath.charCodeAt(index) !== SLASH_CODE) continue;
    const segment = entryPath.slice(segmentStart, index);
    if (!isValidSegment(segment)) throw unsafePathError(entryPath);
    segments.push(segment);
    segmentStart = index + 1;
  }
  return segments.join("/");
}

function writeFields(fields) {
  return Buffer.concat(
    fields.map(([width, value]) => {
      const bytes = Buffer.alloc(width);
      bytes.writeUIntLE(value, 0, width);
      return bytes;
    }),
  );
}

function localHeader(entry) {
  return writeFields([
    [4, LOCAL_HEADER_SIGNATURE],
    [2, VERSION_NEEDED],
    [2, UTF8_FLAG],
    [2, entry.method],
    [2, DOS_TIME],
    [2, DOS_DATE],
    [4, entry.crc],
    [4, entry.payload.length],
    [4, entry.size],
    [2, entry.name.length],
    [2, 0],
  ]);
}

function centralHeader(entry, localOffset) {
  return writeFields([
    [4, CENTRAL_HEADER_SIGNATURE],
    [2, VERSION_MADE_BY],
    [2, VERSION_NEEDED],
    [2, UTF8_FLAG],
    [2, entry.method],
    [2, DOS_TIME],
    [2, DOS_DATE],
    [4, entry.crc],
    [4, entry.payload.length],
    [4, entry.size],
    [2, entry.name.length],
    [2, 0], // extra field length
    [2, 0], // comment length
    [2, 0], // start disk number
    [2, 0], // internal attributes
    [4, FILE_ATTRIBUTES],
    [4, localOffset],
  ]);
}

function endRecord(entryCount, directorySize, directoryOffset) {
  return writeFields([
    [4, END_RECORD_SIGNATURE],
    [2, 0], // this disk number
    [2, 0], // central directory start disk
    [2, entryCount],
    [2, entryCount],
    [4, directorySize],
    [4, directoryOffset],
    [2, 0], // comment length
  ]);
}

function prepareEntry(entry) {
  const path = validateEntryPath(entry.path);
  const name = Buffer.from(path, "utf8");
  if (name.length > 0xffff) throw new Error(`Zip entry path is too long: ${path}`);
  const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
  if (data.length > MAX_UINT32) throw new Error("Zip entry or archive is too large");
  const deflated = deflateRawSync(data, { level: COMPRESSION_LEVEL });
  const useDeflate = deflated.length < data.length;
  const method = useDeflate ? DEFLATE_METHOD : STORED_METHOD;
  const payload = useDeflate ? deflated : data;
  return { path, name, payload, method, size: data.length, crc: crc32(data) };
}

/**
 * Writes a deterministic ZIP archive with entries sorted by UTF-8 path, using DEFLATE when
 * that is smaller than the raw bytes and STORED otherwise.
 */
export function createDeterministicZip(entries) {
  const prepared = entries.map(prepareEntry);
  prepared.sort((left, right) => Buffer.compare(left.name, right.name));
  if (prepared.length > MAX_ENTRIES) throw new Error("Too many zip entries");
  for (let index = 1; index < prepared.length; index += 1) {
    if (Buffer.compare(prepared[index - 1].name, prepared[index].name) === 0) {
      throw new Error(`Duplicate zip entry path: ${prepared[index].path}`);
    }
  }

  const fileParts = [];
  const directoryParts = [];
  let directorySize = 0;
  let writeOffset = 0;
  for (const entry of prepared) {
    if (writeOffset > MAX_UINT32) throw new Error("Zip entry or archive is too large");
    const header = localHeader(entry);
    const directoryEntry = centralHeader(entry, writeOffset);
    fileParts.push(header, entry.name, entry.payload);
    directoryParts.push(directoryEntry, entry.name);
    writeOffset += header.length + entry.name.length + entry.payload.length;
    directorySize += directoryEntry.length + entry.name.length;
  }
  if (writeOffset > MAX_UINT32 || directorySize > MAX_UINT32) {
    throw new Error("Zip archive is too large");
  }
  const trailer = endRecord(prepared.length, directorySize, writeOffset);
  return Buffer.concat([...fileParts, ...directoryParts, trailer]);
}
