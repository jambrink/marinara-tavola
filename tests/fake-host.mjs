function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

export function createFakeDocuments() {
  const records = new Map();
  const calls = { list: 0, getById: 0, create: 0, update: 0, remove: 0 };
  const keyFor = (packageId, id) => `${packageId}\u0000${id}`;

  return {
    calls,
    records,
    store: {
      async list(packageId, kind) {
        calls.list += 1;
        return [...records.values()]
          .filter((record) => record.packageId === packageId && record.kind === kind)
          .map(clone)
          .sort((left, right) => {
            if (left.updatedAt === right.updatedAt)
              return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
            return left.updatedAt < right.updatedAt ? 1 : -1;
          });
      },
      async getById(packageId, id) {
        calls.getById += 1;
        const record = records.get(keyFor(packageId, id));
        return record ? clone(record) : null;
      },
      async create(input) {
        calls.create += 1;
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
        return clone(record);
      },
      async update(input) {
        calls.update += 1;
        const key = keyFor(input.packageId, input.id);
        const current = records.get(key);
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
        return clone(next);
      },
      async remove(packageId, id, expectedRevision) {
        calls.remove += 1;
        const key = keyFor(packageId, id);
        const current = records.get(key);
        if (!current || current.revision !== expectedRevision) return false;
        records.delete(key);
        return true;
      },
    },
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

export function defaultProbeResponse() {
  return JSON.stringify({
    beats: [{ kind: "narration", text: "Rain falls on the river city." }],
    recap: "Rain falls on the river city.",
    choices: [{ kind: "say", text: "Ask the ferryman." }],
    changes: {
      npcs: [{ op: "create", ref: "new:npc:0", name: "Ferryman", role: "Guide" }],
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
      facts: [{ op: "add", text: "The ferryman fears the Lock Guild." }],
      pressures: [
        {
          op: "create",
          ref: "new:pressure:0",
          name: "Lock Guild",
          goal: "Control the locks",
          nextMove: "Close the gates",
          sign: "Chains rattle",
          consequence: "The river is sealed.",
          actor: "new:npc:0",
        },
      ],
      scene: { location: "River dock", present: ["new:npc:0"] },
    },
  });
}

function defaultCompletion() {
  return {
    content: defaultProbeResponse(),
    finishReason: "stop",
    usage: { promptTokens: 10, completionTokens: 20 },
  };
}

export function createFakeLanguageModels(definitions = {}) {
  const calls = {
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
          messages: clone(messages),
          maxTokens: options.maxTokens,
          reasoningEffort: options.reasoningEffort,
          optionKeys: Object.keys(options).sort(),
          signal: options.signal,
        });
        if (definition.chat) return definition.chat(messages, options, calls.chatComplete);
        return defaultCompletion();
      },
    };
    return model;
  }

  return {
    calls,
    host: {
      async resolve() {
        throw new Error("resolve is not used by Tavola.");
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

export function createFakeApp() {
  const routes = [];
  const add = (method) => (routePath, handler) => {
    const segments = routePath.split("/").filter(Boolean);
    routes.push({ method, path: routePath, segments, handler });
  };
  const app = { get: add("GET"), post: add("POST"), patch: add("PATCH") };

  async function invoke(method, url, body, options = {}) {
    const pathOnly = url.split("?")[0];
    const parts = pathOnly.split("/").filter(Boolean);
    let matched = null;
    let params = {};
    for (const route of routes) {
      if (route.method !== method) continue;
      if (route.segments.length !== parts.length) continue;
      const candidate = {};
      let ok = true;
      for (let index = 0; index < route.segments.length; index += 1) {
        const segment = route.segments[index];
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
    const reply = {
      statusCode: 200,
      body: undefined,
      code(status) {
        this.statusCode = status;
        return this;
      },
      send(payload) {
        this.body = payload;
        return this;
      },
    };
    await matched.handler({ body, params, headers: options.headers ?? {} }, reply);
    return { status: reply.statusCode, body: reply.body };
  }

  return { app, routes, invoke };
}

export function createFakeActivation({ documents, languageModels, logger }) {
  const fakeApp = createFakeApp();
  let registeredPrefix = null;
  let cleanupRoutes = null;
  const context = {
    package: { id: "tavola", version: "0.1.0" },
    dataDir: ".scratch",
    api: {
      runtime: {
        persistence: { documents },
        languageModels,
        logger,
      },
      async registerPrivilegedRoutes(plugin, options) {
        registeredPrefix = options.prefix;
        await plugin(fakeApp.app, {});
        cleanupRoutes = () => {};
        return cleanupRoutes;
      },
    },
  };
  return {
    context,
    fakeApp,
    prefix: () => registeredPrefix,
    routes: () => fakeApp.routes,
  };
}

export function campaignBody(overrides = {}) {
  return {
    title: "Flooded City",
    premise: "A river city floods while the locks stay closed.",
    tone: "hopeful mystery",
    playerName: "Mira",
    playerDescription: "A ferry pilot with a broken compass.",
    narratorConnectionId: "conn-1",
    ...overrides,
  };
}

export async function waitForJob(invoke, jobId, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await invoke("GET", `/probes/${jobId}`);
    if (response.status === 200 && response.body && response.body.status !== "running") return response;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Job ${jobId} did not settle in time.`);
}
