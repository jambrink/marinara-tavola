import { isDeepStrictEqual } from "node:util";

export const DEFAULT_CATALOG_BASE_URL = "https://example.invalid/tavola";

export function normalizeCatalogBaseUrl(input) {
  if (typeof input !== "string" || input.trim().length === 0) {
    throw new Error("Catalog base URL must not be empty.");
  }
  const trimmed = input.trim();
  if (/^http:\/\//iu.test(trimmed)) {
    throw new Error("Catalog base URL must use https://.");
  }
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("Catalog base URL is not a valid URL.");
  }
  if (url.protocol !== "https:") {
    throw new Error("Catalog base URL must use https://.");
  }
  if (url.username || url.password) {
    throw new Error("Catalog base URL must not include credentials.");
  }
  if (url.search || url.hash) {
    throw new Error("Catalog base URL must not include a query string or fragment.");
  }
  return trimmed.replace(/\/+$/u, "");
}

export function normalizeCatalogUrl(input) {
  if (typeof input !== "string" || input.trim().length === 0) {
    throw new Error("Catalog URL must not be empty.");
  }
  const trimmed = input.trim();
  if (/^http:\/\//iu.test(trimmed)) {
    throw new Error("Catalog URL must use https://.");
  }
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("Catalog URL is not a valid URL.");
  }
  if (url.protocol !== "https:") {
    throw new Error("Catalog URL must use https://.");
  }
  if (url.username || url.password) {
    throw new Error("Catalog URL must not include credentials.");
  }
  return trimmed;
}

export function catalogUrlFor(baseUrl) {
  return `${normalizeCatalogBaseUrl(baseUrl)}/catalog.json`;
}

export function buildCatalogEntry({ manifest, artifactUrl, artifactSha256, artifactBytes }) {
  return {
    manifest,
    category: "misc",
    artifact: {
      url: artifactUrl,
      sha256: artifactSha256,
      bytes: artifactBytes,
    },
  };
}

export function validateMirrorDocument(document) {
  if (!document || typeof document !== "object" || Array.isArray(document)) {
    throw new Error("The mirror catalog must be a JSON object.");
  }
  if (document.schemaVersion !== 1) {
    throw new Error("The mirror catalog must use schemaVersion 1.");
  }
  if (!Array.isArray(document.packages)) {
    throw new Error("The mirror catalog must list a packages array.");
  }
  return document;
}

export function buildCatalog({
  meta,
  manifest,
  archiveBytes,
  archiveSha256,
  baseUrl,
  catalogUrl,
  mirrorCatalog,
}) {
  const normalizedBaseUrl = normalizeCatalogBaseUrl(baseUrl);
  const provenanceUrl = catalogUrl ? normalizeCatalogUrl(catalogUrl) : catalogUrlFor(normalizedBaseUrl);
  const artifactUrl = `${normalizedBaseUrl}/${meta.id}-${manifest.version}.zip`;
  const tavolaEntry = buildCatalogEntry({
    manifest,
    artifactUrl,
    artifactSha256: archiveSha256,
    artifactBytes: archiveBytes,
  });
  let packages;
  if (mirrorCatalog) {
    const source = validateMirrorDocument(mirrorCatalog);
    const copied = structuredClone(source.packages);
    const existingIndex = copied.findIndex(
      (entry) => entry && typeof entry === "object" && entry.manifest && entry.manifest.id === meta.id,
    );
    if (existingIndex >= 0) {
      copied[existingIndex] = tavolaEntry;
    } else {
      copied.push(tavolaEntry);
    }
    packages = copied;
  } else {
    packages = [tavolaEntry];
  }
  return {
    schemaVersion: 1,
    generatedAt: meta.catalogGeneratedAt,
    packages,
    provenance: {
      kind: "custom",
      url: provenanceUrl,
    },
  };
}

export function mirrorPreservesEntries(mirrorCatalog, builtCatalog, meta) {
  const sourcePackages = validateMirrorDocument(mirrorCatalog).packages.filter(
    (entry) => !(entry && typeof entry === "object" && entry.manifest && entry.manifest.id === meta.id),
  );
  const builtWithoutTavola = builtCatalog.packages.filter(
    (entry) => !(entry && typeof entry === "object" && entry.manifest && entry.manifest.id === meta.id),
  );
  return isDeepStrictEqual(sourcePackages, builtWithoutTavola);
}
