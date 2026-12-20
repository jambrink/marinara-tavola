import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { crc32 } from "./lib/zip.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WIDTH = 64;
const HEIGHT = 64;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function encodeChunk(typeName, payload) {
  const chunk = Buffer.alloc(12 + payload.length);
  chunk.writeUInt32BE(payload.length, 0);
  chunk.write(typeName, 4, 4, "ascii");
  payload.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + payload.length)), 8 + payload.length);
  return chunk;
}

function encodeHeader(width, height) {
  const fields = [
    [4, width],
    [4, height],
    [1, 8], // bit depth
    [1, 6], // color type: truecolor with alpha
    [1, 0], // compression method
    [1, 0], // filter method
    [1, 0], // interlace method
  ];
  return Buffer.concat(
    fields.map(([widthInBytes, value]) => {
      const bytes = Buffer.alloc(widthInBytes);
      bytes.writeUIntBE(value, 0, widthInBytes);
      return bytes;
    }),
  );
}

function createIconPng() {
  const pixels = Buffer.alloc(WIDTH * HEIGHT * 4);
  const setPixel = (x, y, r, g, b, a = 255) => {
    if (x < 0 || y < 0 || x >= WIDTH || y >= HEIGHT) return;
    const index = (y * WIDTH + x) * 4;
    pixels[index] = r;
    pixels[index + 1] = g;
    pixels[index + 2] = b;
    pixels[index + 3] = a;
  };
  const fillRect = (x0, y0, x1, y1, color) => {
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) setPixel(x, y, ...color);
    }
  };
  const background = [31, 41, 55];
  const table = [243, 234, 216];
  const accent = [212, 163, 115];
  fillRect(0, 0, WIDTH - 1, HEIGHT - 1, background);
  // A simple survey table: top plank, two legs, and one stage mark above it.
  fillRect(9, 21, 54, 27, table);
  fillRect(13, 27, 18, 49, table);
  fillRect(45, 27, 50, 49, table);
  fillRect(29, 12, 34, 17, accent);
  fillRect(27, 14, 36, 15, accent);
  const raw = Buffer.alloc((WIDTH * 4 + 1) * HEIGHT);
  for (let y = 0; y < HEIGHT; y += 1) {
    const rowStart = y * (WIDTH * 4 + 1);
    raw[rowStart] = 0;
    pixels.copy(raw, rowStart + 1, y * WIDTH * 4, (y + 1) * WIDTH * 4);
  }
  const chunks = [
    encodeChunk("IHDR", encodeHeader(WIDTH, HEIGHT)),
    encodeChunk("IDAT", deflateSync(raw, { level: 9 })),
    encodeChunk("IEND", Buffer.alloc(0)),
  ];
  return Buffer.concat([PNG_SIGNATURE, ...chunks]);
}

const outputDir = path.join(ROOT, "assets");
await mkdir(outputDir, { recursive: true });
const png = createIconPng();
await writeFile(path.join(outputDir, "tavola-tab.png"), png);
console.log(`Wrote assets/tavola-tab.png (${png.length} bytes)`);
