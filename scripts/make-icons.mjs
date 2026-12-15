import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { crc32 } from "./lib/zip.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WIDTH = 64;
const HEIGHT = 64;

function chunk(type, data) {
  const typeBytes = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([length, typeBytes, data, crc]);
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
  const header = Buffer.alloc(13);
  header.writeUInt32BE(WIDTH, 0);
  header.writeUInt32BE(HEIGHT, 4);
  header[8] = 8;
  header[9] = 6;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const outputDir = path.join(ROOT, "assets");
await mkdir(outputDir, { recursive: true });
const png = createIconPng();
await writeFile(path.join(outputDir, "tavola-tab.png"), png);
console.log(`Wrote assets/tavola-tab.png (${png.length} bytes)`);
