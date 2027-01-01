function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

// Every call to list documents of kind "turn" is recorded so tests can assert
// that only the Remove route lists turns.
export const turnListCalls = [];
let turnListAllowed = false;

export function createFakeDocuments() {
  const records = new Map();
  const calls = {
    list: 0,
    getById: 0,
    create: 0,
    update: 0,
    remove: 0,
    callLog: [],
    listKinds: [],
  };
  const keyFor = (packageId, id) => `${packageId}\u0000${id}`;

  const hooks = {
    beforeGetById: null,
    beforeCreate: null,
    beforeUpdate: null,
    beforeRemove: null,
  };

  const faultEntries = [];
  const faults = {
    add(fault) {
      const entry = { times: fault.times ?? 1, ...fault };
      faultEntries.push(entry);
      return entry;
    },
    clear() {
      faultEntries.length = 0;
    },
  };

  function matchFault(op, input, current) {
    for (let index = 0; index < faultEntries.length; index += 1) {
      const fault = faultEntries[index];
      if (fault.op !== op) continue;
      if (fault.when && !fault.when(input, current)) continue;
      fault.times -= 1;
      if (fault.times <= 0) faultEntries.splice(index, 1);
      return fault;
    }
    return null;
  }

  function applyFault(fault) {
    if (!fault) return undefined;
    if (fault.mode === "error" || fault.mode === "error_after_write") {
      const error = new Error(fault.message ?? "Injected document failure");
      if (fault.errorName) error.name = fault.errorName;
      throw error;
    }
    if (fault.mode === "null") return null;
    if (fault.mode === "false") return false;
    if (fault.mode === "hide") return null;
    return undefined;
  }

  function resetCalls() {
    calls.list = 0;
    calls.getById = 0;
    calls.create = 0;
    calls.update = 0;
    calls.remove = 0;
    calls.callLog.length = 0;
    calls.listKinds.length = 0;
  }

  function peek(id, packageId = "tavola") {
    const record = records.get(keyFor(packageId, id));
    return record ? clone(record) : null;
  }

  const store = {
    async list(packageId, kind) {
      calls.list += 1;
      calls.listKinds.push(kind);
      calls.callLog.push({ op: "list", packageId, kind });
      if (kind === "turn") {
        turnListCalls.push({ packageId, kind, allowed: turnListAllowed });
        if (!turnListAllowed) throw new Error("Turn list is allowed only in the Remove route.");
      }
      return [...records.values()]
        .filter((record) => record.packageId === packageId && record.kind === kind)
        .map(clone)
        .sort((left, right) => {
          if (left.updatedAt === right.updatedAt) return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
          return left.updatedAt < right.updatedAt ? 1 : -1;
        });
    },
    async getById(packageId, id) {
      calls.getById += 1;
      calls.callLog.push({ op: "getById", packageId, id });
      const current = records.get(keyFor(packageId, id)) ?? null;
      if (hooks.beforeGetById) await hooks.beforeGetById({ packageId, id }, current ? clone(current) : null);
      const fault = matchFault("getById", { packageId, id }, current ? clone(current) : null);
      if (fault) {
        if (fault.mode === "error") return applyFault(fault);
        if (fault.mode === "hide") return null;
      }
      return current ? clone(current) : null;
    },
    async create(input) {
      calls.create += 1;
      calls.callLog.push({
        op: "create",
        packageId: input.packageId,
        id: input.id,
        kind: input.kind,
        createdAt: input.createdAt,
        updatedAt: input.updatedAt,
      });
      if (hooks.beforeCreate) await hooks.beforeCreate(input, null);
      const fault = matchFault("create", input, null);
      if (fault && fault.mode !== "error_after_write") return applyFault(fault);
      const key = keyFor(input.packageId, input.id);
      if (records.has(key)) throw new Error("UNIQUE constraint failed: capability_documents.id");
      const record = {
        id: input.id,
        packageId: input.packageId,
        kind: input.kind,
        name: input.name,
        description: input.description,
        data: clone(input.data),
        revision: 1,
        createdAt: input.createdAt,
        updatedAt: input.updatedAt,
      };
      records.set(key, record);
      if (fault) return applyFault(fault);
      return clone(record);
    },
    async update(input) {
      calls.update += 1;
      calls.callLog.push({
        op: "update",
        packageId: input.packageId,
        id: input.id,
        expectedRevision: input.expectedRevision,
        updatedAt: input.updatedAt,
      });
      const key = keyFor(input.packageId, input.id);
      const current = records.get(key) ?? null;
      if (hooks.beforeUpdate) {
        await hooks.beforeUpdate(input, current ? clone(current) : null);
      }
      const fault = matchFault("update", input, current ? clone(current) : null);
      if (fault && fault.mode !== "error_after_write") return applyFault(fault);
      if (!current || current.revision !== input.expectedRevision) return null;
      const next = {
        ...current,
        name: input.name,
        description: input.description,
        data: clone(input.data),
        revision: current.revision + 1,
        updatedAt: input.updatedAt,
      };
      records.set(key, next);
      if (fault) return applyFault(fault);
      return clone(next);
    },
    async remove(packageId, id, expectedRevision) {
      calls.remove += 1;
      calls.callLog.push({ op: "remove", packageId, id, expectedRevision });
      const key = keyFor(packageId, id);
      const current = records.get(key) ?? null;
      if (hooks.beforeRemove) {
        await hooks.beforeRemove({ packageId, id, expectedRevision }, current ? clone(current) : null);
      }
      const fault = matchFault(
        "remove",
        { packageId, id, expectedRevision },
        current ? clone(current) : null,
      );
      if (fault) {
        if (fault.mode === "error") return applyFault(fault);
        if (fault.mode === "false") return false;
      }
      if (!current || current.revision !== expectedRevision) return false;
      records.delete(key);
      if (fault && fault.mode === "error_after_write") applyFault(fault);
      return true;
    },
  };

  return {
    calls,
    records,
    store,
    faults,
    hooks,
    resetCalls,
    peek,
  };
}

export function createFakeLogger() {
  const lines = [];
  const record = (...args) => {
    lines.push(args.map((value) => (value instanceof Error ? value.message : String(value))).join(" "));
  };
  return {
    lines,
    logger: {
      debug: record,
      info: record,
      warn: record,
      error: (error, message, ...args) => record(message, ...args),
    },
  };
}

export function defaultOpeningRecords(overrides = {}) {
  return {
    recap: "Rain falls on the river city.",
    usedComplication: false,
    scene: { location: "River dock", present: ["new:npc:0"] },
    npcs: [
      {
        op: "create",
        ref: "new:npc:0",
        name: "Ferryman",
        knownToPlayer: true,
        role: "Guide",
      },
    ],
    quests: [
      {
        op: "create",
        ref: "new:quest:0",
        title: "Find a boat",
        kind: "main",
        objective: "Get across the river.",
        giver: "new:npc:0",
      },
    ],
    facts: [{ op: "add", text: "The ferryman fears the Lock Guild.", kind: "scene" }],
    pressures: [],
    suggestions: [{ kind: "say", text: "The ferryman looks worried." }],
    ...overrides,
  };
}

export function defaultOpeningResponse() {
  return JSON.stringify(defaultOpeningRecords());
}

export function defaultPlanReply(overrides = {}) {
  return {
    hook: "The Lock Guild holds the only key.",
    opening: "You stand at the river dock while the water rises.",
    threads: [
      {
        title: "Open the river",
        objective: "Find who closed the locks.",
        lead: "The lock keeper's ledger",
        contact: "The ferryman",
        secret: "The guild chair holds the only key.",
        turn: "The ledger names the guild chair.",
        conclusion: "The guild chair offers a bargain for the key.",
      },
    ],
    pressures: [
      {
        name: "Lock Guild",
        goal: "Keep the locks closed",
        sign: "Chains rattle",
        consequence: "The lower district floods.",
        moves: ["Close one gate.", "Close two gates.", "Close three gates.", "Close all gates."],
      },
    ],
    ...overrides,
  };
}

function defaultReplanReply(messages) {
  const lastUser = lastMessageContent(messages, "user");
  const threads = [];
  for (const line of lastUser.split("\n")) {
    const match =
      /^- (thread:\d+): (.*?) \| objective: (.*?) \| lead: (.*?)(?: \| contact: .*)?(?: \| secret: .*)?$/u.exec(
        line,
      );
    if (!match) continue;
    threads.push({
      id: match[1],
      title: match[2],
      objective: match[3],
      lead: match[4],
    });
  }
  if (threads.length > 0) return { threads: threads.slice(0, 3) };
  return {
    threads: [
      {
        title: "A new lead",
        objective: "Follow the fresh rumor.",
        lead: "A torn notice on the dock post",
        secret: "The notice names the guild chair.",
        turn: "The notice points at the harbor ledger.",
        conclusion: "The harbor clerk offers the ledger for a price.",
      },
    ],
  };
}

function defaultPitchReply() {
  const candidate = {
    start: "A flooded river dock.",
    hook: "The locks stay shut while the tide rises.",
    play: "Find who holds the key before the lower district floods.",
    directions: ["Follow the lock keeper's ledger.", "Confront the guild chair."],
  };
  return { pitches: [candidate, candidate, candidate, candidate] };
}

function defaultGuidedReply() {
  const character = (name, drive) => ({
    name,
    description: "A careful river pilot.",
    hook: "Owes the guild a debt.",
    drive,
  });
  const question = (text) => ({ text, options: ["Protect others.", "Seek the truth.", "Keep a secret."] });
  return {
    fields: {
      title: "Flooded City",
      premise: "A river city floods while the locks stay closed.",
      tone: "hopeful mystery",
    },
    characters: [
      character("Mira", "Protect the lower district."),
      character("Tomas", "Find the missing keel."),
      character("Sela", "Pay off the family debt."),
    ],
    questions: [question("What matters most?"), question("What do you hide?")],
  };
}

function defaultActRecords(sceneLocation = "River dock") {
  return {
    recap: "The ferryman answers.",
    usedComplication: false,
    scene: { location: sceneLocation },
    npcs: [],
    quests: [],
    facts: [],
    pressures: [],
    suggestions: [{ kind: "say", text: "Ask about the locks." }],
  };
}

function defaultRecordsForMessages(messages) {
  const lastUser = lastMessageContent(messages, "user");
  if (/Turn type:\s*opening/u.test(lastUser)) return JSON.stringify(defaultOpeningRecords());
  const match = /Scene:\s*([^.;\n]+)/u.exec(lastUser);
  return JSON.stringify(defaultActRecords(match ? match[1].trim() : "River dock"));
}

function lastMessageContent(messages, role) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message && message.role === role && typeof message.content === "string") return message.content;
  }
  return "";
}

export function callKindOf(messages) {
  const system = messages.find((message) => message.role === "system")?.content ?? "";
  if (system.startsWith("You decide one thing only")) return "decision";
  if (system.startsWith("You create a hidden story plan")) return "plan";
  if (system.startsWith("You revise the hidden live thread set")) return "replan";
  if (system.startsWith("You begin the next chapter")) return "replan";
  if (system.startsWith("You write player-safe Story pitch candidates")) return "pitch";
  if (system.startsWith("You help the player prepare")) return "guided";
  if (system.startsWith("You are the narrator and game master")) return "narrator";
  if (system.startsWith("You read one finished turn")) return "records";
  if (system.startsWith("You attribute quoted dialogue to speakers.")) return "speaker";
  return "other";
}

function defaultCompletion(messages) {
  const kind = callKindOf(messages);
  if (kind === "decision") {
    return { content: JSON.stringify({ check: null }), finishReason: "stop" };
  }
  if (kind === "plan") {
    return { content: JSON.stringify(defaultPlanReply()), finishReason: "stop" };
  }
  if (kind === "replan") {
    return { content: JSON.stringify(defaultReplanReply(messages)), finishReason: "stop" };
  }
  if (kind === "pitch") {
    return { content: JSON.stringify(defaultPitchReply()), finishReason: "stop" };
  }
  if (kind === "guided") {
    return { content: JSON.stringify(defaultGuidedReply()), finishReason: "stop" };
  }
  if (kind === "narrator") {
    const opening = /^# Your job\n\nOPENING$/mu.test(lastMessageContent(messages, "user"));
    return {
      content: opening ? "Rain falls on the river city." : "The ferryman looks up.",
      finishReason: "stop",
      usage: { promptTokens: 10, completionTokens: 20 },
    };
  }
  if (kind === "records") {
    return { content: defaultRecordsForMessages(messages), finishReason: "stop" };
  }
  if (kind === "speaker") {
    // Default speaker reply: one valid strict-parser line per quote marker in
    // the user message, all unknown, so default-enabled smoke tests succeed
    // without a custom chat function.
    const user = lastMessageContent(messages, "user");
    const lines = [];
    for (const match of user.matchAll(/\u27E6q(\d+)\u27E7/gu)) {
      lines.push(`q${match[1]}: unknown, neutral`);
    }
    return { content: lines.join("\n"), finishReason: "stop" };
  }
  return { content: defaultOpeningResponse(), finishReason: "stop" };
}

export function scriptedChat(handlers = {}) {
  const chat = (messages, options, callNumber) => {
    const kind = callKindOf(messages);
    const handler = handlers[kind];
    if (typeof handler === "function") return handler(messages, options, callNumber);
    if (handler !== undefined) return handler;
    return defaultCompletion(messages);
  };
  chat.__tavolaScripted = true;
  return chat;
}

export function narratorCalls(host) {
  return host.models.calls.chatInputs.filter((call) => callKindOf(call.messages) === "narrator");
}

export function decisionCalls(host) {
  return host.models.calls.chatInputs.filter((call) => callKindOf(call.messages) === "decision");
}

function waitDelay(ms, signal, ignoreAbort) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted && !ignoreAbort) {
      reject(new Error("aborted"));
      return;
    }
    let timer = null;
    const onAbort = () => {
      if (ignoreAbort) return;
      if (timer !== null) clearTimeout(timer);
      reject(new Error("aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
  });
}

export function createFakeLanguageModels(definitions = {}) {
  const calls = {
    resolve: 0,
    resolveForRequest: 0,
    chatComplete: 0,
    fitContext: 0,
    resolveRequests: [],
    chatInputs: [],
  };

  function buildModel(connectionId, definition) {
    const model = {
      name: definition.providerName ?? "FakeProvider",
      connectionId,
      model: definition.model ?? "fake-model",
      maxContext: Object.prototype.hasOwnProperty.call(definition, "maxContext")
        ? definition.maxContext
        : 8192,
      maxOutputTokens: Object.prototype.hasOwnProperty.call(definition, "maxOutputTokens")
        ? definition.maxOutputTokens
        : 1200,
      fitContext(messages, options = {}) {
        calls.fitContext += 1;
        if (definition.fit) return definition.fit(messages, options);
        return {
          messages,
          maxTokens: options.maxTokens,
          estimatedTokensBefore: 120,
          estimatedTokensAfter: 120,
          trimmed: false,
        };
      },
      async chatComplete(messages, options = {}) {
        calls.chatComplete += 1;
        calls.chatInputs.push({
          connectionId,
          messages: clone(messages),
          maxTokens: options.maxTokens,
          reasoningEffort: options.reasoningEffort,
          optionKeys: Object.keys(options).sort(),
          signal: options.signal,
        });
        if (typeof definition.delayMs === "number" && definition.delayMs > 0) {
          await waitDelay(definition.delayMs, options.signal, definition.ignoreAbort === true);
        }
        if (definition.chat) {
          return definition.chat(messages, options, calls.chatComplete);
        }
        return defaultCompletion(messages);
      },
    };
    return model;
  }

  return {
    calls,
    host: {
      async resolve(connectionId) {
        calls.resolve += 1;
        if (typeof connectionId !== "string" || connectionId.length === 0) {
          throw new Error("A connection id is required.");
        }
        const definition = definitions[connectionId];
        if (!definition) throw new Error(`Language model connection not found: ${connectionId}`);
        if (definition.resolveError) throw new Error(definition.resolveError);
        return buildModel(connectionId, definition);
      },
      async resolveForRequest(request) {
        calls.resolveForRequest += 1;
        calls.resolveRequests.push(clone(request));
        const connectionId = request.connectionId;
        const definition = definitions[connectionId];
        if (!definition) throw new Error(`Language model connection not found: ${connectionId}`);
        if (definition.resolveError) throw new Error(definition.resolveError);
        return buildModel(connectionId, definition);
      },
    },
  };
}

export function createFakeFiles() {
  const store = new Map();
  // Mirrors the Engine package file facade path rules: relative "/" paths whose
  // segments are non-empty, not "." or "..", and contain no ":" or "\".
  const normalize = (path, { allowEmpty = false, keepTrailingSlash = false } = {}) => {
    const raw = String(path);
    if (raw.startsWith("/") || raw.includes("\\") || raw.includes("\0")) {
      throw new Error(`Package file path ${JSON.stringify(raw)} is not valid`);
    }
    const hasTrailingSlash = raw.endsWith("/");
    const body = hasTrailingSlash ? raw.slice(0, -1) : raw;
    if (!body) {
      if (allowEmpty) return "";
      throw new Error(`Package file path ${JSON.stringify(raw)} is not valid`);
    }
    const parts = body.split("/");
    for (const part of parts) {
      if (!part || part === "." || part === ".." || part.includes(":") || part.includes("\\")) {
        throw new Error(`Package file path ${JSON.stringify(raw)} is not valid`);
      }
    }
    if (parts[0].toLowerCase() === ".marinara") {
      throw new Error(`Package file path ${JSON.stringify(raw)} is not valid`);
    }
    return keepTrailingSlash && hasTrailingSlash ? `${body}/` : body;
  };
  return {
    store,
    async read(path) {
      const data = store.get(normalize(path));
      return data === undefined ? null : data;
    },
    async readText(path) {
      const data = store.get(normalize(path));
      return data === undefined ? null : new TextDecoder().decode(data);
    },
    async write(path, data) {
      const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
      store.set(normalize(path), bytes);
    },
    async append(path, data) {
      const key = normalize(path);
      const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
      const existing = store.get(key);
      if (existing === undefined) {
        store.set(key, bytes);
      } else {
        const combined = new Uint8Array(existing.length + bytes.length);
        combined.set(existing, 0);
        combined.set(bytes, existing.length);
        store.set(key, combined);
      }
    },
    async move(from, to) {
      const data = store.get(normalize(from));
      if (data === undefined) throw new Error(`No file at ${from}`);
      store.delete(normalize(from));
      store.set(normalize(to), data);
    },
    async remove(path) {
      const key = normalize(path);
      const prefix = `${key}/`;
      let removed = false;
      for (const existing of [...store.keys()]) {
        if (existing === key || existing.startsWith(prefix)) {
          store.delete(existing);
          removed = true;
        }
      }
      return removed;
    },
    async list(prefix) {
      const p = prefix === undefined ? "" : normalize(prefix, { allowEmpty: true, keepTrailingSlash: true });
      return [...store.entries()]
        .filter(([path]) => path.startsWith(p))
        .map(([path, data]) => ({
          path,
          kind: "file",
          size: data.length,
          lastModified: 0,
        }))
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    },
    async stat(path) {
      const data = store.get(normalize(path));
      if (data === undefined) return null;
      return { path: normalize(path), kind: "file", size: data.length, lastModified: 0 };
    },
    async serve(path, request, options = {}) {
      const data = store.get(normalize(path));
      if (data === undefined) {
        return new Response("Not found", { status: 404 });
      }
      return new Response(data, {
        status: 200,
        headers: { "content-type": options.contentType ?? "application/octet-stream" },
      });
    },
  };
}

// Simulates the Engine's api.registerRoutes: routes are an array of
// { method, path, bodyLimit?, media?, handler } objects whose handlers take
// (request: Request, context: { params, query, body }) and return a Response.
// The `authorized` option simulates the Engine's requirePrivilegedAccess onRequest
// gate: when false, every non-media route is refused with 403 before its handler runs.
export function createFakeWebHost(options = {}) {
  const routes = [];
  let registeredPrefix = null;
  const gateAuthorized = options.authorized !== false;
  let handlerCallCount = 0;

  async function registerRoutes(routeList, options) {
    registeredPrefix = options.prefix;
    routes.push(...routeList);
    return () => {};
  }

  // `options.rawBody` (Uint8Array) sends an unparsed binary body the way the
  // Engine streams application/zip to a web route: the Request carries the
  // bytes and context.body stays undefined (Capability API 1.868).
  async function invoke(method, url, body, options = {}) {
    const [pathOnly, rawQuery = ""] = url.split("?");
    const query = {};
    for (const pair of rawQuery.split("&")) {
      if (!pair) continue;
      const [rawKey, ...rest] = pair.split("=");
      const key = decodeURIComponent(rawKey);
      const value = decodeURIComponent(rest.join("="));
      if (query[key] !== undefined) {
        query[key] = Array.isArray(query[key]) ? [...query[key], value] : [query[key], value];
      } else {
        query[key] = value;
      }
    }
    const parts = pathOnly.split("/").filter(Boolean);
    let matched = null;
    let params = {};
    for (const route of routes) {
      if (route.method !== method) continue;
      const segments = route.path.split("/").filter(Boolean);
      if (segments.length !== parts.length) continue;
      const candidate = {};
      let ok = true;
      for (let index = 0; index < segments.length; index += 1) {
        const segment = segments[index];
        const part = parts[index];
        if (segment.startsWith(":")) candidate[segment.slice(1)] = decodeURIComponent(part);
        else if (segment !== part) {
          ok = false;
          break;
        }
      }
      if (ok) {
        matched = route;
        params = candidate;
        break;
      }
    }
    if (!matched) return { status: 404, body: { error: "route_not_found" } };

    // Simulate the Engine's requirePrivilegedAccess onRequest gate: a request
    // without privileged authorization is refused with 403 before the handler
    // runs. Media routes (media: true) skip this gate, as the Engine's do.
    const requestAuthorized = options.authorized ?? gateAuthorized;
    if (!requestAuthorized && matched.media !== true) {
      return {
        status: 403,
        body: { error: "Invalid or missing X-Admin-Secret header" },
      };
    }

    const allowTurnList = matched.path === "/campaigns/:id/remove";
    const previousTurnListAllowed = turnListAllowed;
    if (allowTurnList) turnListAllowed = true;
    try {
      const headers = new Headers({
        "content-type":
          options.rawBody !== undefined ? (options.rawContentType ?? "application/zip") : "application/json",
        ...(options.headers ?? {}),
      });
      const init = { method, headers };
      if (options.rawBody !== undefined && method !== "GET" && method !== "HEAD") {
        init.body = options.rawBody;
        init.duplex = "half";
        body = undefined;
      } else if (body !== undefined && method !== "GET" && method !== "HEAD") {
        init.body = JSON.stringify(body);
        init.duplex = "half";
      }
      const request = new Request(`http://localhost${url}`, init);
      handlerCallCount += 1;
      const answer = await matched.handler(request, { params, query, body });
      if (answer instanceof Response) {
        if (options.rawResponse) {
          return { status: answer.status, headers: answer.headers, body: answer, response: answer };
        }
        const text = await answer.text();
        let responseBody;
        try {
          responseBody = JSON.parse(text);
        } catch {
          responseBody = text;
        }
        return { status: answer.status, body: responseBody };
      }
      return { status: 200, body: answer };
    } finally {
      turnListAllowed = previousTurnListAllowed;
    }
  }

  return {
    registerRoutes,
    invoke,
    routes: () => routes,
    prefix: () => registeredPrefix,
    handlerCalls: () => handlerCallCount,
  };
}

export function createFakeActivation({
  documents,
  languageModels,
  logger,
  resources,
  sprites,
  files: customFiles,
}) {
  const fakeHost = createFakeWebHost();
  const files = customFiles ?? createFakeFiles();
  const context = {
    package: { id: "tavola", version: "0.1.0" },
    dataDir: ".scratch",
    api: {
      runtime: {
        persistence: { documents },
        languageModels,
        logger,
        ...(resources ? { resources } : {}),
        ...(sprites ? { sprites } : {}),
      },
      registerRoutes: fakeHost.registerRoutes,
      files,
    },
  };
  return {
    context,
    fakeApp: { invoke: fakeHost.invoke },
    files,
    prefix: fakeHost.prefix,
    routes: fakeHost.routes,
  };
}

export function campaignBody(overrides = {}) {
  return {
    title: "Flooded City",
    premise: "A river city floods while the locks stay closed.",
    tone: "hopeful mystery",
    playerName: "Mira",
    playerDescription: "A ferry pilot with a broken compass.",
    openingPlan: "A flooded river city where the locks stay closed while the tide rises.",
    narratorConnectionId: "conn-1",
    ...overrides,
  };
}

export function progressIdFor(campaignId) {
  return campaignId.replace("tavola:campaign:", "tavola:progress:");
}

export function writeCounts(documents) {
  return {
    create: documents.calls.create,
    update: documents.calls.update,
    remove: documents.calls.remove,
  };
}

export function responseOk(parsed) {
  return { content: JSON.stringify(parsed), finishReason: "stop" };
}

export function finishHost(t, host) {
  t.after(() => host.cleanup());
  return host;
}

export async function waitForCondition(predicate, label, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error(`Timeout waiting for ${label}`);
}

export async function waitForJob(invoke, jobId, timeoutMs = 1500, basePath = "/jobs") {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await invoke("GET", `${basePath}/${jobId}`);
    if (
      response.status === 200 &&
      response.body &&
      response.body.status !== "running" &&
      response.body.status !== "committing"
    ) {
      return response;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Job ${jobId} did not settle in time.`);
}

export function waitForOpeningJob(invoke, jobId, timeoutMs = 1500) {
  return waitForJob(invoke, jobId, timeoutMs, "/jobs");
}
