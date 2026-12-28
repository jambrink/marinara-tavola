import { Unzip, UnzipInflate, zipSync, type Zippable, type ZipOptions } from "fflate";
import { BACKUP_MAX_BYTES, BACKUP_ZIP_TOTAL_MAX_BYTES, type BackupEnvelope } from "../core/backup.ts";
import { ART_IMAGE_MAX_BYTES, artMimeExtension } from "../core/art.ts";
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

/**
 * Reads and structurally validates a backup ZIP without writing anything.
 * Decompression only starts for entries that pass name, collision, and
 * declared-size checks, and actual decompressed bytes are counted per entry
 * and in total, so corrupt archives and decompression bombs fail before any
 * campaign write. Unrelated safe entries are drained and ignored.
 */
export function readBackupZip(bytes: Uint8Array): Promise<BackupZipReadResult> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: BackupZipReadResult) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };
    const fail = (code: string, message: string) => finish({ ok: false, code, message });

    if (bytes.byteLength < 4 || !ZIP_SIGNATURES.has(readUint32LE(bytes, 0))) {
      fail("backup.zip_corrupt", "The backup file is not a readable ZIP archive.");
      return;
    }
    // The end-of-central-directory record must be present in the last
    // 22 + 65535 bytes (the record plus a maximum-length comment), so a
    // truncated archive fails clearly instead of importing partial data.
    const EOCD_SIGNATURE = 0x06054b50;
    let hasEndRecord = false;
    for (let index = bytes.byteLength - 22; index >= Math.max(0, bytes.byteLength - 22 - 65535); index -= 1) {
      if (readUint32LE(bytes, index) === EOCD_SIGNATURE) {
        hasEndRecord = true;
        break;
      }
    }
    if (!hasEndRecord) {
      fail("backup.zip_corrupt", "The backup ZIP is corrupt or truncated.");
      return;
    }

    const seenNames = new Set<string>();
    const artEntries = new Map<string, Uint8Array>();
    let campaignJson: Uint8Array | null = null;
    let totalBytes = 0;
    let declaredTotalBytes = 0;

    const unzip = new Unzip((file) => {
      if (settled) return;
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

      const perEntryCap =
        classification.kind === "campaign_json"
          ? BACKUP_MAX_BYTES
          : classification.kind === "art"
            ? ART_IMAGE_MAX_BYTES
            : null;
      const declared = file.originalSize;
      if (declared !== undefined && perEntryCap !== null && declared > perEntryCap) {
        fail("backup.zip_entry_too_large", `The backup ZIP entry ${JSON.stringify(file.name)} is too large.`);
        return;
      }
      if (declared !== undefined) {
        // Fast path for honest headers; actual byte counting below is the
        // backstop for entries whose declared size lies.
        declaredTotalBytes += declared;
        if (declaredTotalBytes > BACKUP_ZIP_TOTAL_MAX_BYTES) {
          fail("backup.zip_total_too_large", "The backup ZIP expands beyond the size limit.");
          return;
        }
      }

      const keep = classification.kind !== "ignore";
      const chunks: Uint8Array[] = [];
      let entryBytes = 0;
      file.ondata = (error, data, final) => {
        if (settled) return;
        if (error) {
          fail("backup.zip_corrupt", `The backup ZIP entry ${JSON.stringify(file.name)} could not be read.`);
          try {
            file.terminate();
          } catch {
            // The decoder is already stopped.
          }
          return;
        }
        if (data && data.byteLength > 0) {
          entryBytes += data.byteLength;
          totalBytes += data.byteLength;
          if (perEntryCap !== null && entryBytes > perEntryCap) {
            fail(
              "backup.zip_entry_too_large",
              `The backup ZIP entry ${JSON.stringify(file.name)} is too large.`,
            );
            try {
              file.terminate();
            } catch {
              // The decoder is already stopped.
            }
            return;
          }
          if (totalBytes > BACKUP_ZIP_TOTAL_MAX_BYTES) {
            fail("backup.zip_total_too_large", "The backup ZIP expands beyond the size limit.");
            try {
              file.terminate();
            } catch {
              // The decoder is already stopped.
            }
            return;
          }
          if (keep) chunks.push(data);
        }
        if (final && keep && !settled) {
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

    try {
      unzip.push(bytes, true);
    } catch {
      fail("backup.zip_corrupt", "The backup ZIP is corrupt or truncated.");
      return;
    }
    if (settled) return;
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
