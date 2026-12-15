// Resolves the published M1 0.1.0 release artifact for the platform proof.
// The artifact is downloaded into the platform work directory and checked
// against a pinned SHA-256 and byte count before any use. This module never
// reads repository release files.

import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { buildCatalogEntry } from "../lib/catalog.mjs";
import { validateManifestShape } from "../lib/schema.mjs";

export const M1_ARTIFACT_URL =
  "https://github.com/jambrink/marinara-tavola/releases/download/v0.1.0/tavola-0.1.0.zip";
export const M1_ARTIFACT_SHA256 = "aef3eb3e7043765c05e8dc22bb8a0ab2fca7fb158c9787a971821d7efd58ddab";
export const M1_ARTIFACT_BYTES = 36545;
export const M1_ARTIFACT_NAME = "tavola-0.1.0.zip";
export const M1_VERSION = "0.1.0";

const END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50;
const CENTRAL_DIRECTORY_SIGNATURE = 0x02014b50;
const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;

function findEndOfCentralDirectory(bytes) {
  const minimum = Math.max(0, bytes.length - 65557);
  for (let offset = bytes.length - 22; offset >= minimum; offset -= 1) {
    if (bytes.readUInt32LE(offset) === END_OF_CENTRAL_DIRECTORY_SIGNATURE) return offset;
  }
  throw new Error("The M1 0.1.0 ZIP archive has no central directory.");
}

export function extractManifestFromZip(bytes) {
  if (!Buffer.isBuffer(bytes)) bytes = Buffer.from(bytes);
  const endOffset = findEndOfCentralDirectory(bytes);
  const entryCount = bytes.readUInt16LE(endOffset + 10);
  const centralSize = bytes.readUInt32LE(endOffset + 12);
  const centralOffset = bytes.readUInt32LE(endOffset + 16);
  if (centralOffset + centralSize > bytes.length) {
    throw new Error("The M1 0.1.0 ZIP central directory is outside the archive.");
  }
  let cursor = centralOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (bytes.readUInt32LE(cursor) !== CENTRAL_DIRECTORY_SIGNATURE) {
      throw new Error("The M1 0.1.0 ZIP central directory entry is not valid.");
    }
    const method = bytes.readUInt16LE(cursor + 10);
    const compressedSize = bytes.readUInt32LE(cursor + 20);
    const uncompressedSize = bytes.readUInt32LE(cursor + 24);
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const extraLength = bytes.readUInt16LE(cursor + 30);
    const commentLength = bytes.readUInt16LE(cursor + 32);
    const localOffset = bytes.readUInt32LE(cursor + 42);
    const name = bytes.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    cursor += 46 + nameLength + extraLength + commentLength;
    if (name !== "manifest.json") continue;
    if (localOffset + 30 > bytes.length) {
      throw new Error("The M1 0.1.0 manifest local header is outside the archive.");
    }
    if (bytes.readUInt32LE(localOffset) !== LOCAL_FILE_HEADER_SIGNATURE) {
      throw new Error("The M1 0.1.0 manifest local header is not valid.");
    }
    const localNameLength = bytes.readUInt16LE(localOffset + 26);
    const localExtraLength = bytes.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    if (dataStart + compressedSize > bytes.length) {
      throw new Error("The M1 0.1.0 manifest data is outside the archive.");
    }
    const compressed = bytes.subarray(dataStart, dataStart + compressedSize);
    let raw;
    if (method === 0) raw = compressed;
    else if (method === 8) raw = inflateRawSync(compressed);
    else throw new Error(`The M1 0.1.0 manifest uses unsupported ZIP method ${method}.`);
    if (raw.length !== uncompressedSize) {
      throw new Error("The M1 0.1.0 manifest entry size is not valid.");
    }
    let parsed;
    try {
      parsed = JSON.parse(raw.toString("utf8"));
    } catch {
      throw new Error("The M1 0.1.0 manifest is not valid JSON.");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("The M1 0.1.0 manifest is not a JSON object.");
    }
    return parsed;
  }
  throw new Error("The M1 0.1.0 ZIP archive has no manifest.json.");
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

export async function resolveM1Fixture(options = {}) {
  const {
    workDir,
    fetchImpl = fetch,
    fileSystem = { mkdir, writeFile },
    url = M1_ARTIFACT_URL,
    expectedSha256 = M1_ARTIFACT_SHA256,
    expectedBytes = M1_ARTIFACT_BYTES,
  } = options;
  if (typeof workDir !== "string" || workDir.trim().length === 0) {
    throw new Error("The M1 fixture work directory is required.");
  }

  let bytes;
  try {
    const response = await fetchImpl(url, {
      redirect: "follow",
      headers: { Accept: "application/zip, application/octet-stream" },
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    bytes = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    throw new Error(`Could not download the M1 0.1.0 artifact: ${errorMessage(error)}.`);
  }

  if (bytes.length !== expectedBytes) {
    throw new Error(
      `The M1 0.1.0 artifact byte count does not match: expected ${expectedBytes}, got ${bytes.length}.`,
    );
  }
  const actualSha256 = createHash("sha256").update(bytes).digest("hex");
  if (actualSha256 !== expectedSha256) {
    throw new Error(
      `The M1 0.1.0 artifact sha256 does not match: expected ${expectedSha256}, got ${actualSha256}.`,
    );
  }

  const manifest = extractManifestFromZip(bytes);
  const manifestErrors = validateManifestShape(manifest);
  if (manifestErrors.length > 0) {
    throw new Error(`The M1 0.1.0 manifest is not valid: ${manifestErrors.join("; ")}`);
  }
  if (manifest.id !== "tavola" || manifest.version !== M1_VERSION) {
    throw new Error(
      `The M1 0.1.0 artifact manifest must be tavola ${M1_VERSION}, got ${manifest.id} ${manifest.version}.`,
    );
  }

  const targetDir = path.join(workDir, "m1-fixture");
  const artifactPath = path.join(targetDir, M1_ARTIFACT_NAME);
  await fileSystem.mkdir(targetDir, { recursive: true });
  await fileSystem.writeFile(artifactPath, bytes);

  return {
    version: manifest.version,
    artifactName: M1_ARTIFACT_NAME,
    artifactPath,
    artifactUrl: url,
    bytes: bytes.length,
    sha256: actualSha256,
    manifest,
    entry: buildCatalogEntry({
      manifest,
      artifactUrl: url,
      artifactSha256: actualSha256,
      artifactBytes: bytes.length,
    }),
  };
}
