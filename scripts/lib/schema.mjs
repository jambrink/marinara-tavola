// Local checks that mirror the relevant rules of the Engine manifest and catalog schemas.
// Source baseline: Marinara Engine 2.5.3, commit c5a55b0e430a8a80b68fce284edc54a90cfdc7ac,
// packages/shared/src/schemas/capability-package.schema.ts.

const MANIFEST_KEYS = new Set([
  "id",
  "name",
  "version",
  "description",
  "localizations",
  "engine",
  "kind",
  "entrypoints",
  "contributions",
  "files",
  "permissions",
  "restartRequired",
  "schemaVersion",
  "capabilityApi",
  "builtAgainst",
]);

const CATALOG_KEYS = new Set(["schemaVersion", "generatedAt", "packages", "provenance"]);
const ENTRY_KEYS = new Set(["manifest", "category", "artifact", "iconUrl", "documentationUrl", "locales"]);
const KINDS = new Set(["agent", "maps", "conversation-calls", "turn-game", "ruleset", "experience"]);
const PERMISSIONS = new Set([
  "achievements",
  "agent-runtime",
  "character-write",
  "chat-read",
  "chat-write",
  "conversation-actions",
  "mari-actions",
  "network",
  "prompt-context",
  "routes",
  "scenes",
  "storage",
  "tools",
  "ui",
]);
const SLOTS = new Set([
  "conversation-surface",
  "conversation-toolbar",
  "chat-settings",
  "spatial-workspace",
  "chat-runtime",
  "game-world-map",
  "home-browser-tab",
  "home-widget",
  "game-surface",
  "roleplay-tracker",
  "tracker-panel",
  "chat-activity",
]);
const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const COMMIT_PATTERN = /^[a-f0-9]{40}$/u;
const ICON_PATTERN = /\.(?:gif|jpe?g|png|webp)$/iu;

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkKeys(value, allowed, path, errors) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) errors.push(`${path}.${key}: unknown key`);
  }
}

function isUrl(value) {
  try {
    const parsed = new URL(value);
    return Boolean(parsed.protocol);
  } catch {
    return false;
  }
}

export function validateManifestShape(manifest) {
  const errors = [];
  if (!isObject(manifest)) return ["manifest: expected an object"];
  checkKeys(manifest, MANIFEST_KEYS, "manifest", errors);
  if (manifest.schemaVersion !== 1 && manifest.schemaVersion !== 2) {
    errors.push("manifest.schemaVersion: expected 1 or 2");
  }
  if (manifest.schemaVersion === 2) {
    if (!isObject(manifest.capabilityApi)) {
      errors.push("manifest.capabilityApi: expected an object");
    } else {
      checkKeys(manifest.capabilityApi, new Set(["major", "minor"]), "manifest.capabilityApi", errors);
      if (!Number.isInteger(manifest.capabilityApi.major) || manifest.capabilityApi.major < 1) {
        errors.push("manifest.capabilityApi.major: expected a positive integer");
      }
      if (!Number.isInteger(manifest.capabilityApi.minor) || manifest.capabilityApi.minor < 0) {
        errors.push("manifest.capabilityApi.minor: expected a non-negative integer");
      }
    }
    if (!isObject(manifest.builtAgainst)) {
      errors.push("manifest.builtAgainst: expected an object");
    } else {
      checkKeys(
        manifest.builtAgainst,
        new Set(["engineVersion", "engineCommit"]),
        "manifest.builtAgainst",
        errors,
      );
      if (
        typeof manifest.builtAgainst.engineVersion !== "string" ||
        !VERSION_PATTERN.test(manifest.builtAgainst.engineVersion)
      ) {
        errors.push("manifest.builtAgainst.engineVersion: expected a version");
      }
      if (
        typeof manifest.builtAgainst.engineCommit !== "string" ||
        !COMMIT_PATTERN.test(manifest.builtAgainst.engineCommit)
      ) {
        errors.push("manifest.builtAgainst.engineCommit: expected a 40 character commit");
      }
    }
  } else if (manifest.schemaVersion === 1) {
    if (manifest.capabilityApi !== undefined) {
      errors.push("manifest.capabilityApi: schemaVersion 1 manifests must not declare capabilityApi");
    }
    if (manifest.builtAgainst !== undefined) {
      errors.push("manifest.builtAgainst: schemaVersion 1 manifests must not declare builtAgainst");
    }
  }
  if (typeof manifest.id !== "string" || !ID_PATTERN.test(manifest.id) || manifest.id.length > 80) {
    errors.push("manifest.id: expected a lowercase id");
  }
  if (typeof manifest.name !== "string" || manifest.name.length < 1 || manifest.name.length > 120) {
    errors.push("manifest.name: expected 1 to 120 characters");
  }
  if (typeof manifest.version !== "string" || !VERSION_PATTERN.test(manifest.version)) {
    errors.push("manifest.version: expected a semantic version");
  }
  if (
    manifest.description !== undefined &&
    (typeof manifest.description !== "string" || manifest.description.length > 2000)
  ) {
    errors.push("manifest.description: expected at most 2000 characters");
  }
  if (!isObject(manifest.engine)) {
    errors.push("manifest.engine: expected an object");
  } else {
    checkKeys(manifest.engine, new Set(["min", "maxExclusive"]), "manifest.engine", errors);
    if (typeof manifest.engine.min !== "string" || !manifest.engine.min)
      errors.push("manifest.engine.min: expected a string");
    if (typeof manifest.engine.maxExclusive !== "string" || !manifest.engine.maxExclusive) {
      errors.push("manifest.engine.maxExclusive: expected a string");
    }
  }
  if (
    !Array.isArray(manifest.kind) ||
    manifest.kind.length < 1 ||
    manifest.kind.some((entry) => !KINDS.has(entry))
  ) {
    errors.push("manifest.kind: expected an array of package kinds");
  }
  if (!isObject(manifest.entrypoints)) {
    errors.push("manifest.entrypoints: expected an object");
  } else {
    checkKeys(
      manifest.entrypoints,
      new Set(["server", "client", "agents", "knowledge"]),
      "manifest.entrypoints",
      errors,
    );
    for (const [key, value] of Object.entries(manifest.entrypoints)) {
      if (typeof value !== "string") errors.push(`manifest.entrypoints.${key}: expected a string`);
    }
  }
  const fileList = Array.isArray(manifest.files) ? manifest.files : [];
  if (!Array.isArray(manifest.files) || manifest.files.length < 1) {
    errors.push("manifest.files: expected a non-empty array");
  }
  const filePaths = new Set();
  const caseFolded = new Set();
  for (const [index, file] of fileList.entries()) {
    const path = `manifest.files[${index}]`;
    if (!isObject(file)) {
      errors.push(`${path}: expected an object`);
      continue;
    }
    checkKeys(file, new Set(["path", "sha256", "bytes"]), path, errors);
    if (typeof file.path !== "string" || file.path.length < 1 || file.path.length > 240) {
      errors.push(`${path}.path: expected a path`);
    } else {
      if (filePaths.has(file.path)) errors.push(`${path}.path: duplicate path`);
      if (caseFolded.has(file.path.toLowerCase()))
        errors.push(`${path}.path: case-insensitive duplicate path`);
      filePaths.add(file.path);
      caseFolded.add(file.path.toLowerCase());
    }
    if (typeof file.sha256 !== "string" || !SHA256_PATTERN.test(file.sha256)) {
      errors.push(`${path}.sha256: expected a lowercase hex digest`);
    }
    if (!Number.isInteger(file.bytes) || file.bytes < 0 || file.bytes > 100 * 1024 * 1024) {
      errors.push(`${path}.bytes: expected a bounded byte count`);
    }
  }
  if (isObject(manifest.entrypoints)) {
    for (const [key, entry] of Object.entries(manifest.entrypoints)) {
      if (typeof entry === "string" && !filePaths.has(entry)) {
        errors.push(`manifest.entrypoints.${key}: ${entry} is not listed in files`);
      }
    }
  }
  if (manifest.contributions !== undefined && !isObject(manifest.contributions)) {
    errors.push("manifest.contributions: expected an object");
  } else if (manifest.contributions !== undefined) {
    checkKeys(
      manifest.contributions,
      new Set([
        "slots",
        "gameSurface",
        "homeBrowserTab",
        "homeWidgets",
        "assets",
        "conversationGame",
        "agentDetail",
      ]),
      "manifest.contributions",
      errors,
    );
    if (
      !Array.isArray(manifest.contributions.slots) ||
      manifest.contributions.slots.some((slot) => !SLOTS.has(slot))
    ) {
      errors.push("manifest.contributions.slots: expected known slots");
    }
    const tab = manifest.contributions.homeBrowserTab;
    if (tab !== undefined) {
      if (!isObject(tab)) {
        errors.push("manifest.contributions.homeBrowserTab: expected an object");
      } else {
        checkKeys(
          tab,
          new Set(["label", "ariaLabel", "iconPaths"]),
          "manifest.contributions.homeBrowserTab",
          errors,
        );
        if (typeof tab.label !== "string" || tab.label.length < 1 || tab.label.length > 40) {
          errors.push("manifest.contributions.homeBrowserTab.label: expected 1 to 40 characters");
        }
        if (
          tab.ariaLabel !== undefined &&
          (typeof tab.ariaLabel !== "string" || tab.ariaLabel.length > 100)
        ) {
          errors.push("manifest.contributions.homeBrowserTab.ariaLabel: expected at most 100 characters");
        }
        if (tab.iconPaths !== undefined) {
          if (!Array.isArray(tab.iconPaths) || tab.iconPaths.length < 1 || tab.iconPaths.length > 2) {
            errors.push("manifest.contributions.homeBrowserTab.iconPaths: expected 1 or 2 paths");
          } else {
            for (const [index, iconPath] of tab.iconPaths.entries()) {
              if (typeof iconPath !== "string" || iconPath.length > 240 || !ICON_PATTERN.test(iconPath)) {
                errors.push(
                  `manifest.contributions.homeBrowserTab.iconPaths[${index}]: expected a raster image path`,
                );
              } else if (!filePaths.has(iconPath)) {
                errors.push(`manifest.contributions.homeBrowserTab.iconPaths[${index}]: not listed in files`);
              }
            }
          }
        }
      }
    }
  }
  if (!Array.isArray(manifest.permissions) || manifest.permissions.some((entry) => !PERMISSIONS.has(entry))) {
    errors.push("manifest.permissions: expected known permissions");
  }
  if (manifest.restartRequired !== undefined && typeof manifest.restartRequired !== "boolean") {
    errors.push("manifest.restartRequired: expected a boolean");
  }
  return errors;
}

export function validateCatalogShape(catalog, options = {}) {
  const errors = [];
  if (!isObject(catalog)) return ["catalog: expected an object"];
  checkKeys(catalog, CATALOG_KEYS, "catalog", errors);
  if (catalog.schemaVersion !== 1) errors.push("catalog.schemaVersion: expected 1");
  if (typeof catalog.generatedAt !== "string" || Number.isNaN(Date.parse(catalog.generatedAt))) {
    errors.push("catalog.generatedAt: expected an ISO timestamp");
  }
  if (!Array.isArray(catalog.packages)) {
    errors.push("catalog.packages: expected an array");
    return errors;
  }
  const requireHttps = options.requireHttps !== false;
  const strictPackageId = options.strictPackageId;
  if (strictPackageId !== undefined && (typeof strictPackageId !== "string" || !strictPackageId)) {
    errors.push("catalog.strictPackageId: expected a package id");
  }
  const ids = new Set();
  let strictPackageFound = false;
  for (const [index, entry] of catalog.packages.entries()) {
    const path = `catalog.packages[${index}]`;
    if (!isObject(entry)) {
      errors.push(`${path}: expected an object`);
      continue;
    }
    const isStrictEntry =
      typeof strictPackageId !== "string" ||
      (isObject(entry.manifest) && entry.manifest.id === strictPackageId);
    if (isStrictEntry) {
      if (isObject(entry.manifest) && entry.manifest.id === strictPackageId) strictPackageFound = true;
      checkKeys(entry, ENTRY_KEYS, path, errors);
      const manifestErrors = validateManifestShape(entry.manifest);
      for (const message of manifestErrors) errors.push(`${path}.${message}`);
      if (entry.category !== undefined && !["writer", "tracker", "misc"].includes(entry.category)) {
        errors.push(`${path}.category: expected writer, tracker or misc`);
      }
      if (!isObject(entry.artifact)) {
        errors.push(`${path}.artifact: expected an object`);
      } else {
        checkKeys(entry.artifact, new Set(["url", "sha256", "bytes"]), `${path}.artifact`, errors);
        if (typeof entry.artifact.url !== "string" || !isUrl(entry.artifact.url)) {
          errors.push(`${path}.artifact.url: expected a URL`);
        } else if (requireHttps && !entry.artifact.url.startsWith("https://")) {
          errors.push(`${path}.artifact.url: expected an https URL`);
        }
        if (typeof entry.artifact.sha256 !== "string" || !SHA256_PATTERN.test(entry.artifact.sha256)) {
          errors.push(`${path}.artifact.sha256: expected a lowercase hex digest`);
        }
        if (
          !Number.isInteger(entry.artifact.bytes) ||
          entry.artifact.bytes < 1 ||
          entry.artifact.bytes > 100 * 1024 * 1024
        ) {
          errors.push(`${path}.artifact.bytes: expected a bounded positive byte count`);
        }
      }
      for (const key of ["iconUrl", "documentationUrl"]) {
        if (entry[key] !== undefined && (typeof entry[key] !== "string" || !isUrl(entry[key]))) {
          errors.push(`${path}.${key}: expected a URL`);
        }
      }
    } else if (!isObject(entry.manifest)) {
      errors.push(`${path}.manifest: expected an object`);
    } else if (typeof entry.manifest.id !== "string" || !entry.manifest.id) {
      errors.push(`${path}.manifest.id: expected a package id`);
    }
    if (isObject(entry.manifest)) {
      if (ids.has(entry.manifest.id)) errors.push(`${path}.manifest.id: duplicate package id`);
      ids.add(entry.manifest.id);
    }
  }
  if (typeof strictPackageId === "string" && strictPackageId && !strictPackageFound) {
    errors.push(`catalog.packages: missing package ${strictPackageId}`);
  }
  if (catalog.provenance !== undefined) {
    if (!isObject(catalog.provenance)) {
      errors.push("catalog.provenance: expected an object");
    } else {
      checkKeys(catalog.provenance, new Set(["kind", "url"]), "catalog.provenance", errors);
      if (!["official", "custom"].includes(catalog.provenance.kind)) {
        errors.push("catalog.provenance.kind: expected official or custom");
      }
      if (typeof catalog.provenance.url !== "string" || !isUrl(catalog.provenance.url)) {
        errors.push("catalog.provenance.url: expected a URL");
      }
    }
  }
  return errors;
}
