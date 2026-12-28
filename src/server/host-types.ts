// Structural copies of public capability runtime types from Marinara Engine 2.5.4
// (commit 1d64edd2b2a1d78143671fb9532148bdf0076de1).
// Sources: packages/shared/src/types/capability-runtime.ts,
// packages/server/src/services/capability-packages/capability-route-registration.service.ts,
// packages/server/src/services/capability-packages/capability-package-files.ts, and
// packages/server/src/platform/folder-file-store.ts.
// This package does not import Engine modules at runtime.

export interface CapabilityDocumentRecord {
  id: string;
  packageId: string;
  kind: string;
  name: string;
  description: string;
  data: unknown;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface CapabilityDocumentWrite {
  id: string;
  packageId: string;
  kind: string;
  name: string;
  description: string;
  data: unknown;
  createdAt: string;
  updatedAt: string;
}

export interface CapabilityDocumentUpdate {
  id: string;
  packageId: string;
  expectedRevision: number;
  name: string;
  description: string;
  data: unknown;
  updatedAt: string;
}

export interface CapabilityDocumentStore {
  list(packageId: string, kind: string): Promise<CapabilityDocumentRecord[]>;
  getById(packageId: string, id: string): Promise<CapabilityDocumentRecord | null>;
  create(input: CapabilityDocumentWrite): Promise<CapabilityDocumentRecord>;
  update(input: CapabilityDocumentUpdate): Promise<CapabilityDocumentRecord | null>;
  remove(packageId: string, id: string, expectedRevision: number): Promise<boolean>;
}

export interface CapabilityLanguageModelMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  cacheBreakpoint?: boolean;
}

export interface CapabilityLanguageModelCompletionOptions {
  temperature?: number;
  maxTokens?: number;
  debugMode?: boolean;
  // Capability API 1.6 added the optional reasoningEffort and verbosity fields and
  // the completion usage fields below. The Engine service forwards reasoningEffort
  // when the host supports it. Older Engine services ignored the extra option.
  reasoningEffort?: "none" | "low" | "medium" | "high" | "xhigh" | "max";
  verbosity?: "low" | "medium" | "high";
  signal?: AbortSignal;
  responseFormat?: Readonly<{ type: string; [key: string]: unknown }>;
  cacheTtl?: "5m" | "1h";
}

export interface CapabilityLanguageModelUsage {
  promptTokens?: number;
  completionTokens?: number;
  completionReasoningTokens?: number;
  totalTokens?: number;
  cachedPromptTokens?: number;
  cacheWritePromptTokens?: number;
}

export interface CapabilityLanguageModelCompletion {
  content: string | null;
  finishReason: string;
  usage?: CapabilityLanguageModelUsage;
}

export interface CapabilityLanguageModelContextFit {
  messages: CapabilityLanguageModelMessage[];
  maxTokens?: number;
  estimatedTokensBefore: number;
  estimatedTokensAfter: number;
  trimmed: boolean;
}

export interface CapabilityResolvedLanguageModel {
  name: string;
  connectionId: string;
  model: string;
  maxContext: number | null;
  maxOutputTokens: number | null;
  chatComplete(
    messages: CapabilityLanguageModelMessage[],
    options?: CapabilityLanguageModelCompletionOptions,
  ): Promise<CapabilityLanguageModelCompletion>;
  fitContext(
    messages: CapabilityLanguageModelMessage[],
    options?: Pick<CapabilityLanguageModelCompletionOptions, "maxTokens">,
  ): CapabilityLanguageModelContextFit;
}

export interface CapabilityLanguageModelRequest {
  connectionId?: string | null;
  chatConnectionId?: string | null;
  model?: string;
}

export interface CapabilityLanguageModelHost {
  resolve(connectionId?: string | null): Promise<CapabilityResolvedLanguageModel>;
  resolveForRequest(request: CapabilityLanguageModelRequest): Promise<CapabilityResolvedLanguageModel>;
}

export interface CapabilityRuntimeLogger {
  debug(message: string, ...args: unknown[]): void;
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(error: unknown, message: string, ...args: unknown[]): void;
}

// Capability API 1.866 added api.files and api.registerRoutes. The shapes below are
// structural copies of the Engine's public contract; this package does not import
// Engine modules.

/** One file entry as api.files.list and api.files.stat return it. */
export interface CapabilityFileInfo {
  path: string;
  kind: string;
  size: number;
  lastModified: number;
}

/** The package's own folder, DATA_DIR/package-data/<package id> (Capability API 1.866). */
export interface CapabilityPackageFiles {
  read(path: string): Promise<Uint8Array | null>;
  readText(path: string): Promise<string | null>;
  write(path: string, data: Uint8Array | string, options?: { private?: boolean }): Promise<void>;
  append(path: string, data: Uint8Array | string, options?: { private?: boolean }): Promise<void>;
  move(from: string, to: string): Promise<void>;
  remove(path: string): Promise<boolean>;
  list(prefix?: string): Promise<CapabilityFileInfo[]>;
  stat(path: string): Promise<CapabilityFileInfo | null>;
  serve(
    path: string,
    request: Request,
    options?: { contentType?: string; cacheControl?: string },
  ): Promise<Response>;
}

/** The second argument a web-route handler receives (Capability API 1.866, query and body since 1.868). */
export interface CapabilityWebRouteContext {
  params: Record<string, string>;
  query: Record<string, string | string[]>;
  body: unknown;
}

export type CapabilityWebRouteMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * A package route on standard Request and Response (Capability API 1.866).
 * `path` takes `:name` parameters below the registered prefix.
 */
export interface CapabilityWebRoute {
  method: CapabilityWebRouteMethod;
  path: string;
  /** The largest request body in bytes; the Engine's own limit when left out. */
  bodyLimit?: number;
  /**
   * Capability API 1.869. A GET route that sends a file a page loads with
   * `<video>`, `<audio>` or `<img>`: it takes the access the Engine's own media
   * file routes take instead of the package routes' admin check.
   */
  media?: boolean;
  /**
   * Returns a Response, or since 1.868 any other value, which the Engine sends
   * as JSON (`undefined` as an empty 200).
   */
  handler(request: Request, context: CapabilityWebRouteContext): unknown;
}

// Capability API 1.819 (characters), 1.834 (sprites), and 1.838 (persona card
// records). Structural copies of public Capability host contracts; this
// package never imports Engine modules or calls private card REST routes.

export interface CapabilityCharacterRowLike {
  id: string;
  data?: unknown;
  avatarPath?: string | null;
}

export interface CapabilityPersonaRecordLike {
  id: string;
  data?: unknown;
  avatarPath?: string | null;
}

export interface CapabilityCharacterPageLike {
  items: CapabilityCharacterRowLike[];
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface CapabilityResourceHostLike {
  listCharacters?(characterIds?: string[]): Promise<CapabilityCharacterRowLike[]>;
  getCharacters?(characterIds?: string[]): Promise<CapabilityCharacterRowLike[]>;
  listPersonas?(personaIds?: string[]): Promise<CapabilityPersonaRecordLike[]>;
  listCharactersPage?(options: {
    limit: number;
    offset: number;
    search?: string;
    sort?: string;
    favoriteFilter?: string;
    includeBuiltIn?: boolean;
  }): Promise<CapabilityCharacterPageLike>;
}

export interface CapabilitySpriteDisplayLike {
  handle?: string;
  url?: string;
  mimeType?: string;
}

export type CapabilitySpriteResolutionLike =
  | { source: "selected"; sprite: CapabilitySpriteDisplayLike }
  | { source: "library"; sprite: CapabilitySpriteDisplayLike; match?: string }
  | { source: "reference"; references?: unknown[] }
  | { source: "none" };

export interface CapabilitySpriteHostLike {
  resolve(
    ownerId: string,
    request: { kind: "expression" | "full-body"; expression?: string | null; maxReferences?: number },
  ): Promise<CapabilitySpriteResolutionLike>;
  read?(
    ownerId: string,
    handle: string,
  ): Promise<{ base64: string; mimeType: string; transparent: boolean } | null>;
}

/** Capability API 1.867. Read-only Engine media used only for painting references. */
export interface CapabilityMediaHostLike {
  stat(url: string): Promise<{ mimeType: string; size: number; lastModified: number } | null>;
  read(
    url: string,
  ): Promise<{ bytes: Uint8Array; mimeType: string; size: number; lastModified: number } | null>;
}

export interface CapabilityActivationContext {
  package?: { id: string; version: string };
  dataDir?: string;
  api: {
    runtime: {
      persistence: { documents: CapabilityDocumentStore };
      languageModels: CapabilityLanguageModelHost;
      logger: CapabilityRuntimeLogger;
      resources?: CapabilityResourceHostLike;
      sprites?: CapabilitySpriteHostLike;
    };
    /** Capability API 1.866. Routes on standard Request and Response. */
    registerRoutes(
      routes: readonly CapabilityWebRoute[],
      options: { prefix: string },
    ): Promise<() => void | Promise<void>>;
    /** Capability API 1.866. The package's own folder below the data directory. */
    files: CapabilityPackageFiles;
    /** Capability API 1.867. Optional Engine media reads for painting references. */
    media?: CapabilityMediaHostLike;
  };
}
