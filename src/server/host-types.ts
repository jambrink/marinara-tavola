// Structural copies of public capability runtime types from Marinara Engine 2.5.3
// (commit c5a55b0e430a8a80b68fce284edc54a90cfdc7ac).
// Sources: packages/shared/src/types/capability-runtime.ts and
// packages/server/src/services/capability-packages/capability-module-runtime.service.ts.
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

export interface CapabilityRouteRequest {
  body?: unknown;
  params?: Record<string, string | undefined>;
  query?: Record<string, string | undefined>;
  headers?: Record<string, unknown>;
}

export interface CapabilityRouteReply {
  code(status: number): CapabilityRouteReply;
  send(payload: unknown): unknown;
}

export type CapabilityRouteHandler = (
  request: CapabilityRouteRequest,
  reply: CapabilityRouteReply,
) => Promise<unknown> | unknown;

export interface CapabilityRouteOptions {
  bodyLimit?: number;
}

export interface CapabilityRouteApp {
  get(path: string, handler: CapabilityRouteHandler): unknown;
  get(path: string, options: CapabilityRouteOptions, handler: CapabilityRouteHandler): unknown;
  post(path: string, handler: CapabilityRouteHandler): unknown;
  post(path: string, options: CapabilityRouteOptions, handler: CapabilityRouteHandler): unknown;
  patch(path: string, handler: CapabilityRouteHandler): unknown;
  patch(path: string, options: CapabilityRouteOptions, handler: CapabilityRouteHandler): unknown;
}

export type CapabilityRoutePlugin = (
  app: CapabilityRouteApp,
  options: Record<string, unknown>,
) => Promise<void> | void;

export interface CapabilityActivationContext {
  package?: { id: string; version: string };
  dataDir?: string;
  api: {
    runtime: {
      persistence: { documents: CapabilityDocumentStore };
      languageModels: CapabilityLanguageModelHost;
      logger: CapabilityRuntimeLogger;
    };
    registerPrivilegedRoutes(
      routes: CapabilityRoutePlugin,
      options: { prefix: string },
    ): Promise<() => void | Promise<void>>;
  };
}
