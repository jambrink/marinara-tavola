// Deterministic project-original RGBA PNG encoder for tests and platform proofs.
// Uses Node's built-in zlib only; produces real decodable PNG files of any small
// dimensions so browsers can load them in <img> and report naturalWidth/Height.

import { deflateSync } from "node:zlib";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) {
    c = CRC_TABLE[(c ^ bytes[index]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBytes = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBytes, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

export function makeTestPng(width = 24, height = 24, rgb = [70, 130, 180]) {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = w * 4 + 1;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter none
    for (let x = 0; x < w; x += 1) {
      const offset = rowStart + 1 + x * 4;
      // Two-tone diagonal block gives distinct visual texture while staying tiny.
      const alt = (x + y) % 11 === 0;
      raw[offset] = alt ? Math.min(255, rgb[0] + 35) : rgb[0];
      raw[offset + 1] = alt ? Math.min(255, rgb[1] + 35) : rgb[1];
      raw[offset + 2] = alt ? Math.min(255, rgb[2] + 35) : rgb[2];
      raw[offset + 3] = 255;
    }
  }
  const idat = deflateSync(raw, { level: 9 });
  return new Uint8Array(
    Buffer.concat([PNG_SIGNATURE, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]),
  );
}

export function makeTestPngDataUrl(width = 24, height = 24, rgb = [70, 130, 180]) {
  const bytes = makeTestPng(width, height, rgb);
  return `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;
}
