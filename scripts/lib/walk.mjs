import { readdir } from "node:fs/promises";
import path from "node:path";

export async function walkFiles(directory, { skipNames = new Set(), prefix = "" } = {}) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (skipNames.has(entry.name)) continue;
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkFiles(full, { skipNames, prefix: relative })));
    } else if (entry.isFile()) {
      files.push(relative);
    }
  }
  return files;
}
