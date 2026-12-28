// CRC-32 (IEEE 802.3, reflected polynomial 0xEDB88320) used to verify the
// integrity of backup ZIP entries against their central-directory records.

const CRC32_POLYNOMIAL = 0xedb88320;

const CRC32_TABLE = new Uint32Array(256);
for (let byte = 0; byte < 256; byte += 1) {
  let remainder = byte;
  for (let round = 0; round < 8; round += 1) {
    remainder = (remainder >>> 1) ^ (remainder & 1 ? CRC32_POLYNOMIAL : 0);
  }
  CRC32_TABLE[byte] = remainder >>> 0;
}

export interface Crc32 {
  update(chunk: Uint8Array): void;
  digest(): number;
}

export function createCrc32(): Crc32 {
  let state = 0xffffffff;
  return {
    update(chunk: Uint8Array): void {
      let local = state;
      for (let index = 0; index < chunk.byteLength; index += 1) {
        local = (CRC32_TABLE[(local ^ chunk[index]!) & 0xff]! ^ (local >>> 8)) >>> 0;
      }
      state = local;
    },
    digest(): number {
      return (state ^ 0xffffffff) >>> 0;
    },
  };
}

export function crc32(bytes: Uint8Array): number {
  const crc = createCrc32();
  crc.update(bytes);
  return crc.digest();
}
