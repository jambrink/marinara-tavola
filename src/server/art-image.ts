import { ART_IMAGE_MAX_BYTES, ART_LIMITS, isArtMime, type ArtMime } from "../core/art.ts";

export const ART_COMMIT_BODY_MAX_BYTES = 32 * 1024 * 1024;
export { ART_IMAGE_MAX_BYTES };

export interface DecodedArtImage {
  mime: ArtMime;
  bytes: Uint8Array;
  width: number;
  height: number;
}

export type ArtImageReadResult =
  | { ok: true; value: DecodedArtImage }
  | {
      ok: false;
      code: "image_data_url" | "image_mime" | "image_size" | "image_signature" | "image_dimensions";
    };

function validDimensions(width: number, height: number): boolean {
  return (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width > 0 &&
    height > 0 &&
    width <= ART_LIMITS.dimensionMax &&
    height <= ART_LIMITS.dimensionMax
  );
}

function pngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 24 || !signature.every((value, index) => bytes[index] === value)) return null;
  if (bytes[12] !== 73 || bytes[13] !== 72 || bytes[14] !== 68 || bytes[15] !== 82) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  return validDimensions(width, height) ? { width, height } : null;
}

function jpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const frameMarkers = new Set([
    0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
  ]);
  let offset = 2;
  while (offset + 3 < bytes.length) {
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.length) break;
    const marker = bytes[offset]!;
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 1 >= bytes.length) return null;
    const length = view.getUint16(offset, false);
    if (length < 2 || offset + length > bytes.length) return null;
    if (frameMarkers.has(marker)) {
      if (length < 7) return null;
      const height = view.getUint16(offset + 3, false);
      const width = view.getUint16(offset + 5, false);
      return validDimensions(width, height) ? { width, height } : null;
    }
    offset += length;
  }
  return null;
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let out = "";
  for (let index = offset; index < offset + length && index < bytes.length; index += 1) {
    out += String.fromCharCode(bytes[index]!);
  }
  return out;
}

function webpDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 20 || ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WEBP") return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const declaredSize = view.getUint32(4, true);
  if (declaredSize < 4 || declaredSize + 8 > bytes.length) return null;
  const chunk = ascii(bytes, 12, 4);
  if (chunk === "VP8X") {
    if (bytes.length < 30) return null;
    const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
    const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
    return validDimensions(width, height) ? { width, height } : null;
  }
  if (chunk === "VP8 ") {
    if (bytes.length < 30 || bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) {
      return null;
    }
    const width = view.getUint16(26, true) & 0x3fff;
    const height = view.getUint16(28, true) & 0x3fff;
    return validDimensions(width, height) ? { width, height } : null;
  }
  if (chunk === "VP8L") {
    if (bytes.length < 25 || bytes[20] !== 0x2f) return null;
    const width = 1 + (bytes[21]! | ((bytes[22]! & 0x3f) << 8));
    const height = 1 + ((bytes[22]! >> 6) | (bytes[23]! << 2) | ((bytes[24]! & 0x0f) << 10));
    return validDimensions(width, height) ? { width, height } : null;
  }
  return null;
}

export function readArtImageDimensions(
  mime: ArtMime,
  bytes: Uint8Array,
): { width: number; height: number } | null {
  if (mime === "image/png") return pngDimensions(bytes);
  if (mime === "image/jpeg") return jpegDimensions(bytes);
  return webpDimensions(bytes);
}

// Accepts a base64 PNG/JPEG/WebP data URL only. GIF, AVIF, SVG, remote URLs and
// malformed base64 are refused before any file or Campaign write. The explicit
// route bodyLimit is the outer bound; decoded bytes have their own 24 MiB cap.
export function decodeArtImageDataUrl(value: unknown): ArtImageReadResult {
  if (typeof value !== "string") return { ok: false, code: "image_data_url" };
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/]*={0,2})$/u.exec(value);
  if (!match) return { ok: false, code: "image_data_url" };
  const rawMime = match[1]!.toLowerCase();
  if (!isArtMime(rawMime)) return { ok: false, code: "image_mime" };
  const base64 = match[2]!;
  if (base64.length % 4 !== 0) return { ok: false, code: "image_data_url" };
  if (base64.length > Math.ceil(ART_IMAGE_MAX_BYTES / 3) * 4 + 4) return { ok: false, code: "image_size" };
  let buffer: Buffer;
  try {
    buffer = Buffer.from(base64, "base64");
  } catch {
    return { ok: false, code: "image_data_url" };
  }
  if (buffer.length === 0 || buffer.length > ART_IMAGE_MAX_BYTES) return { ok: false, code: "image_size" };
  if (buffer.toString("base64") !== base64) return { ok: false, code: "image_data_url" };
  const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const dimensions = readArtImageDimensions(rawMime, bytes);
  if (!dimensions) {
    return { ok: false, code: rawMime === "image/png" ? "image_signature" : "image_dimensions" };
  }
  return { ok: true, value: { mime: rawMime, bytes, ...dimensions } };
}
