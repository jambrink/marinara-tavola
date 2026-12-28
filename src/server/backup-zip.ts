import {
  Unzip,
  UnzipInflate,
  strFromU8,
  zipSync,
  type UnzipFile,
  type Zippable,
  type ZipOptions,
} from "fflate";
import { BACKUP_MAX_BYTES, BACKUP_ZIP_TOTAL_MAX_BYTES, type BackupEnvelope } from "../core/backup.ts";
import { ART_IMAGE_MAX_BYTES, artMimeExtension } from "../core/art.ts";
import { createCrc32 } from "../core/crc32.ts";
import { readArtImageDimensions } from "./art-image.ts";

// Fixed local-time mtime (1980-01-01 00:00:00 local). fflate writes the DOS
// date/time fields from local date components, so a Date built from local
// components round-trips to the same fields on every machine and every run,
// which keeps the export bytes deterministic.
const ZIP_FIXED_MTIME = new Date(1980, 0, 1, 0, 0, 0);

export interface BackupZipEntryInput {
  name: string;
  data: Uint8Array;
  /** Deflate level; 0 stores the entry. Images are already compressed, so art entries store. */
  level: ZipOptions["level"];
}

/**
 * Builds the story + art backup ZIP. Entry order and per-entry options are
 * fixed by the caller, so the same inputs produce byte-identical output.
 */
export function buildBackupZip(entries: readonly BackupZipEntryInput[]): Uint8Array {
  const zippable: Zippable = {};
  for (const entry of entries) {
    zippable[entry.name] = [entry.data, { mtime: ZIP_FIXED_MTIME, level: entry.level }];
  }
  return zipSync(zippable);
}

export type ZipEntryKind =
  | { kind: "campaign_json" }
  | { kind: "art"; assetId: string; extension: string }
  | { kind: "ignore" }
  | { kind: "reject" };

const ART_ENTRY_PATTERN =
  /^art\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(png|jpg|webp)$/u;

/**
 * Classifies one ZIP entry name. Path tricks (absolute paths, drive letters,
 * backslashes, colons, dot or empty segments, control characters) reject the
 * whole import; safe names that are not part of the backup format are ignored.
 * Entry names are never used to build file paths: art files are written to
 * paths derived from the validated manifest, so a name can only select bytes.
 */
export function classifyZipEntryName(rawName: string): ZipEntryKind {
  if (typeof rawName !== "string" || rawName.length === 0) return { kind: "reject" };
  if (/[\\\u0000-\u001f\u007f:]/u.test(rawName)) return { kind: "reject" };
  if (rawName.startsWith("/")) return { kind: "reject" };
  const name = rawName.endsWith("/") ? rawName.slice(0, -1) : rawName;
  if (name.length === 0) return { kind: "ignore" };
  for (const segment of name.split("/")) {
    if (segment === "" || segment === "." || segment === "..") return { kind: "reject" };
  }
  if (name === "campaign.json") return { kind: "campaign_json" };
  const art = ART_ENTRY_PATTERN.exec(name);
  if (art) return { kind: "art", assetId: art[1]!, extension: art[2]! };
  return { kind: "ignore" };
}

export interface BackupZipContents {
  campaignJson: Uint8Array;
  /** Accepted art entries keyed by their exact entry name ("art/<assetId>.<ext>"). */
  artEntries: ReadonlyMap<string, Uint8Array>;
}

export type BackupZipReadResult =
  { ok: true; value: BackupZipContents } | { ok: false; code: string; message: string };

const ZIP_SIGNATURES = new Set([0x04034b50, 0x06054b50, 0x08074b50]);
const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_SENTINEL_16 = 0xffff;
const ZIP64_SENTINEL_32 = 0xffffffff;
const UTF8_FLAG = 0x0800;
const DATA_DESCRIPTOR_FLAG = 0x0008;

// Compressed input is pushed to the inflater in bounded slices. fflate's
// synchronous Inflate expands a whole pushed chunk before its ondata handler
// runs, so the slice size bounds the expansion that can happen before the
// running byte cap is checked: one slice can never expand beyond the deflate
// maximum ratio, and no further slice is pushed once the read has failed.
export const ZIP_READ_SLICE_BYTES = 16 * 1024;

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8);
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16) | (bytes[offset + 3]! << 24)) >>>
    0
  );
}

function concatChunks(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

interface CentralRecord {
  name: string;
  nameBytes: Uint8Array;
  method: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

type CentralDirectoryResult =
  { ok: true; records: ReadonlyMap<string, CentralRecord>; totalEntries: number } | { ok: false };

/**
 * Parses and validates the end-of-central-directory record and the central
 * directory. The end record must be the last record (its comment length must
 * reach exactly the end of the file), the archive must be single-disk, and the
 * central directory must sit immediately before the end record with exactly
 * the declared entry count. Multi-disk and ZIP64 archives are refused.
 */
function parseCentralDirectory(bytes: Uint8Array): CentralDirectoryResult {
  const minPosition = Math.max(0, bytes.byteLength - 22 - 65535);
  let eocdPosition = -1;
  for (let position = bytes.byteLength - 22; position >= minPosition; position -= 1) {
    if (readUint32LE(bytes, position) !== EOCD_SIGNATURE) continue;
    const commentLength = readUint16LE(bytes, position + 20);
    if (position + 22 + commentLength === bytes.byteLength) {
      eocdPosition = position;
      break;
    }
  }
  if (eocdPosition < 0) return { ok: false };

  const diskNumber = readUint16LE(bytes, eocdPosition + 4);
  const centralDisk = readUint16LE(bytes, eocdPosition + 6);
  const diskEntries = readUint16LE(bytes, eocdPosition + 8);
  const totalEntries = readUint16LE(bytes, eocdPosition + 10);
  const centralSize = readUint32LE(bytes, eocdPosition + 12);
  const centralOffset = readUint32LE(bytes, eocdPosition + 16);
  if (diskNumber !== 0 || centralDisk !== 0 || diskEntries !== totalEntries) return { ok: false };
  if (
    totalEntries === ZIP64_SENTINEL_16 ||
    centralSize === ZIP64_SENTINEL_32 ||
    centralOffset === ZIP64_SENTINEL_32
  ) {
    return { ok: false };
  }
  if (centralOffset + centralSize !== eocdPosition) return { ok: false };

  const records = new Map<string, CentralRecord>();
  let position = centralOffset;
  let count = 0;
  while (position < eocdPosition) {
    if (position + 46 > eocdPosition) return { ok: false };
    if (readUint32LE(bytes, position) !== CENTRAL_SIGNATURE) return { ok: false };
    const flags = readUint16LE(bytes, position + 8);
    const method = readUint16LE(bytes, position + 10);
    const crc = readUint32LE(bytes, position + 16);
    const compressedSize = readUint32LE(bytes, position + 20);
    const uncompressedSize = readUint32LE(bytes, position + 24);
    const nameLength = readUint16LE(bytes, position + 28);
    const extraLength = readUint16LE(bytes, position + 30);
    const commentLength = readUint16LE(bytes, position + 32);
    const localOffset = readUint32LE(bytes, position + 42);
    if (
      compressedSize === ZIP64_SENTINEL_32 ||
      uncompressedSize === ZIP64_SENTINEL_32 ||
      localOffset === ZIP64_SENTINEL_32
    ) {
      return { ok: false };
    }
    const nameStart = position + 46;
    const next = nameStart + nameLength + extraLength + commentLength;
    if (next > eocdPosition) return { ok: false };
    const nameBytes = bytes.subarray(nameStart, nameStart + nameLength);
    // Same name decoding fflate uses for local headers, so central and local
    // names compare equal.
    const name = strFromU8(nameBytes, (flags & UTF8_FLAG) === 0);
    records.set(name, { name, nameBytes, method, crc, compressedSize, uncompressedSize, localOffset });
    count += 1;
    position = next;
  }
  if (count !== totalEntries) return { ok: false };
  return { ok: true, records, totalEntries };
}

/**
 * Cross-checks one entry's local header against its central-directory record:
 * the local header must sit at the recorded offset with the same name and
 * method, and when the local header carries sizes (no data descriptor) they
 * must match the central record.
 */
function crossCheckLocalHeader(bytes: Uint8Array, record: CentralRecord, file: UnzipFile): boolean {
  const offset = record.localOffset;
  if (offset + 30 > bytes.byteLength) return false;
  if (readUint32LE(bytes, offset) !== LOCAL_SIGNATURE) return false;
  const flags = readUint16LE(bytes, offset + 6);
  const method = readUint16LE(bytes, offset + 8);
  if (method !== record.method || method !== file.compression) return false;
  const nameLength = readUint16LE(bytes, offset + 26);
  const extraLength = readUint16LE(bytes, offset + 28);
  if (offset + 30 + nameLength + extraLength > bytes.byteLength) return false;
  if (nameLength !== record.nameBytes.byteLength) return false;
  for (let index = 0; index < nameLength; index += 1) {
    if (bytes[offset + 30 + index] !== record.nameBytes[index]) return false;
  }
  if ((flags & DATA_DESCRIPTOR_FLAG) === 0) {
    if (readUint32LE(bytes, offset + 18) !== record.compressedSize) return false;
    if (readUint32LE(bytes, offset + 22) !== record.uncompressedSize) return false;
  }
  return true;
}

export interface BackupZipReadOptions {
  /** Cap for the campaign.json entry; defaults to BACKUP_MAX_BYTES. */
  campaignJsonMaxBytes?: number;
  /** Cap for the summed actual decompressed bytes; defaults to BACKUP_ZIP_TOTAL_MAX_BYTES. */
  totalMaxBytes?: number;
  /** Observes actual inflated bytes per entry, after each inflated chunk. */
  onEntryInflated?: (entryName: string, entryBytes: number, totalBytes: number) => void;
}

/**
 * Reads and structurally validates a backup ZIP without writing anything.
 * The end record and central directory are validated first, every entry is
 * cross-checked against its central record, and kept entries must match their
 * recorded uncompressed length and CRC-32. Compressed input is pushed in
 * bounded slices and actual decompressed bytes are counted per entry and in
 * total, so corrupt archives and decompression bombs fail after bounded work,
 * before any campaign write. Unrelated safe entries are drained and ignored.
 */
export function readBackupZip(
  bytes: Uint8Array,
  options: BackupZipReadOptions = {},
): Promise<BackupZipReadResult> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: BackupZipReadResult) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };
    const fail = (code: string, message: string) => finish({ ok: false, code, message });

    const campaignJsonMaxBytes = options.campaignJsonMaxBytes ?? BACKUP_MAX_BYTES;
    const totalMaxBytes = options.totalMaxBytes ?? BACKUP_ZIP_TOTAL_MAX_BYTES;

    if (bytes.byteLength < 4 || !ZIP_SIGNATURES.has(readUint32LE(bytes, 0))) {
      fail("backup.zip_corrupt", "The backup file is not a readable ZIP archive.");
      return;
    }
    const central = parseCentralDirectory(bytes);
    if (!central.ok) {
      fail("backup.zip_corrupt", "The backup ZIP is corrupt or truncated.");
      return;
    }

    const seenNames = new Set<string>();
    const artEntries = new Map<string, Uint8Array>();
    let campaignJson: Uint8Array | null = null;
    let totalBytes = 0;
    let declaredTotalBytes = 0;
    let seenEntries = 0;

    const unzip = new Unzip((file) => {
      if (settled) return;
      seenEntries += 1;
      const classification = classifyZipEntryName(file.name);
      if (classification.kind === "reject") {
        fail(
          "backup.zip_entry_path",
          `The backup ZIP entry ${JSON.stringify(file.name)} has an unsafe path.`,
        );
        return;
      }
      const lower = file.name.toLowerCase();
      if (seenNames.has(lower)) {
        fail(
          "backup.zip_entry_collision",
          `The backup ZIP contains more than one entry named ${JSON.stringify(file.name)} (entry names are case-insensitive).`,
        );
        return;
      }
      seenNames.add(lower);

      const record = central.records.get(file.name);
      if (record === undefined || !crossCheckLocalHeader(bytes, record, file)) {
        fail(
          "backup.zip_corrupt",
          `The backup ZIP entry ${JSON.stringify(file.name)} has inconsistent archive metadata.`,
        );
        return;
      }

      const perEntryCap =
        classification.kind === "campaign_json"
          ? campaignJsonMaxBytes
          : classification.kind === "art"
            ? ART_IMAGE_MAX_BYTES
            : null;
      const declared = record.uncompressedSize;
      if (perEntryCap !== null && declared > perEntryCap) {
        fail("backup.zip_entry_too_large", `The backup ZIP entry ${JSON.stringify(file.name)} is too large.`);
        return;
      }
      // Fast path for honest headers; actual byte counting below is the
      // backstop for entries whose declared size lies.
      declaredTotalBytes += declared;
      if (declaredTotalBytes > totalMaxBytes) {
        fail("backup.zip_total_too_large", "The backup ZIP expands beyond the size limit.");
        return;
      }

      const keep = classification.kind !== "ignore";
      const chunks: Uint8Array[] = [];
      const crc = keep ? createCrc32() : null;
      let entryBytes = 0;
      file.ondata = (error, data, final) => {
        if (settled) return;
        if (error) {
          fail("backup.zip_corrupt", `The backup ZIP entry ${JSON.stringify(file.name)} could not be read.`);
          return;
        }
        if (data && data.byteLength > 0) {
          entryBytes += data.byteLength;
          totalBytes += data.byteLength;
          if (crc !== null) crc.update(data);
          options.onEntryInflated?.(file.name, entryBytes, totalBytes);
          if (perEntryCap !== null && entryBytes > perEntryCap) {
            fail(
              "backup.zip_entry_too_large",
              `The backup ZIP entry ${JSON.stringify(file.name)} is too large.`,
            );
            return;
          }
          if (totalBytes > totalMaxBytes) {
            fail("backup.zip_total_too_large", "The backup ZIP expands beyond the size limit.");
            return;
          }
          if (keep) chunks.push(data);
        }
        if (final && keep && !settled) {
          if (entryBytes !== record.uncompressedSize || crc!.digest() !== record.crc) {
            fail(
              "backup.zip_integrity",
              `The backup ZIP entry ${JSON.stringify(file.name)} failed its integrity check.`,
            );
            return;
          }
          const assembled = concatChunks(chunks, entryBytes);
          if (classification.kind === "campaign_json") campaignJson = assembled;
          else if (classification.kind === "art") artEntries.set(file.name, assembled);
        }
      };
      try {
        file.start();
      } catch {
        fail("backup.zip_corrupt", `The backup ZIP entry ${JSON.stringify(file.name)} could not be read.`);
      }
    });
    unzip.register(UnzipInflate);

    // Bounded slices: each push inflates at most one slice of compressed input
    // before the running caps are checked, and no further slice is pushed once
    // the read has failed.
    for (let offset = 0; offset < bytes.byteLength && !settled; offset += ZIP_READ_SLICE_BYTES) {
      const end = Math.min(offset + ZIP_READ_SLICE_BYTES, bytes.byteLength);
      try {
        unzip.push(bytes.subarray(offset, end), end === bytes.byteLength);
      } catch {
        fail("backup.zip_corrupt", "The backup ZIP is corrupt or truncated.");
        return;
      }
    }
    if (settled) return;
    if (seenEntries !== central.totalEntries) {
      fail("backup.zip_corrupt", "The backup ZIP central directory does not match its entries.");
      return;
    }
    if (campaignJson === null) {
      fail("backup.zip_missing_campaign_json", "The backup ZIP does not contain campaign.json.");
      return;
    }
    finish({ ok: true, value: { campaignJson, artEntries } });
  });
}

export type BackupZipManifestResult =
  { ok: true; artFiles: ReadonlyMap<string, Uint8Array> } | { ok: false; code: string; message: string };

/**
 * Cross-checks the validated envelope's art manifest against the ZIP entries:
 * every declared asset needs its exact entry, and the entry bytes must carry
 * the declared MIME signature and dimensions. Runs before any campaign write,
 * so a missing or mismatched declared art file fails with no partial import.
 */
export function checkBackupZipManifest(
  envelope: BackupEnvelope,
  artEntries: ReadonlyMap<string, Uint8Array>,
): BackupZipManifestResult {
  const artFiles = new Map<string, Uint8Array>();
  for (const asset of envelope.campaign.art.assets) {
    const expectedName = `art/${asset.id}.${artMimeExtension(asset.mime)}`;
    const data = artEntries.get(expectedName);
    if (data === undefined) {
      return {
        ok: false,
        code: "backup.zip_missing_art",
        message: `The backup ZIP is missing the declared art file ${expectedName}.`,
      };
    }
    const dimensions = readArtImageDimensions(asset.mime, data);
    if (dimensions === null) {
      return {
        ok: false,
        code: "backup.zip_art_mismatch",
        message: `The art file ${expectedName} does not match its declared image format.`,
      };
    }
    if (dimensions.width !== asset.width || dimensions.height !== asset.height) {
      return {
        ok: false,
        code: "backup.zip_art_mismatch",
        message: `The art file ${expectedName} dimensions do not match the backup manifest.`,
      };
    }
    artFiles.set(asset.id, data);
  }
  return { ok: true, artFiles };
}
