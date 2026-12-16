import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EVAL_PROMPTS } from "./eval-prompts.mjs";
import {
  buildPromptReportEntry,
  buildReport,
  isLoopbackHost,
  parseEvaluateArgs,
  RAW_RESPONSES_MISSING_WARNING,
  rawProbeFileNames,
  renderReportMarkdown,
  shouldWarnMissingRawResponses,
  USAGE,
} from "./lib/evaluate.mjs";
import {
  prepareRawRetentionDir,
  writeRawRetentionIndex,
  writeRawRetentionProbe,
} from "./lib/raw-retention.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CSRF_HEADER = { "x-marinara-csrf": "1" };
const PROBE_POLL_INTERVAL_MS = 1000;
const HEALTH_TIMEOUT_MS = 15_000;
const REQUEST_TIMEOUT_MS = 30_000;

class SetupError extends Error {
  constructor(message) {
    super(message);
    this.name = "SetupError";
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readPackageVersion() {
  return readFile(path.join(ROOT, "package.json"), "utf8")
    .then((raw) => JSON.parse(raw).version ?? null)
    .catch(() => null);
}

function buildAuthHeaders(engineUrl, env, allowInsecureHttp) {
  const url = new URL(engineUrl);
  if (isLoopbackHost(url.hostname)) return {};
  const username = env.TAVOLA_ENGINE_USERNAME ?? "";
  const password = env.TAVOLA_ENGINE_PASSWORD ?? "";
  if ((username && !password) || (!username && password)) {
    throw new SetupError(
      "Set both TAVOLA_ENGINE_USERNAME and TAVOLA_ENGINE_PASSWORD for a non-loopback Engine.",
    );
  }
  if (!username) return {};
  if (url.protocol === "http:" && !allowInsecureHttp) {
    throw new SetupError(
      "The CLI will not send Basic credentials to a non-loopback http:// Engine URL. Use https:// or pass --allow-insecure-http.",
    );
  }
  return { Authorization: `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}` };
}

function createEngineClient(engineUrl, env, allowInsecureHttp = false) {
  const authHeaders = buildAuthHeaders(engineUrl, env, allowInsecureHttp);
  return {
    async request(method, apiPath, body, timeoutMs = REQUEST_TIMEOUT_MS) {
      const headers = {
        Accept: "application/json",
        ...CSRF_HEADER,
        ...authHeaders,
      };
      const init = {
        method,
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      };
      if (body !== undefined) {
        headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(body);
      }
      let response;
      try {
        response = await fetch(`${engineUrl}${apiPath}`, init);
      } catch {
        throw new SetupError("Could not reach Marinara Engine. Check --engine-url and the Engine process.");
      }
      const text = await response.text().catch(() => "");
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      return { status: response.status, json, ok: response.ok };
    },
  };
}

function authError(status) {
  if (status === 401 || status === 403) {
    return new SetupError(
      "Marinara Engine refused the request. Check Engine access and the Basic Auth environment variables.",
    );
  }
  return null;
}

async function readEngineHealth(client) {
  const health = await client.request("GET", "/api/health", undefined, HEALTH_TIMEOUT_MS);
  const auth = authError(health.status);
  if (auth) throw auth;
  if (!health.ok) {
    throw new SetupError(`Marinara Engine health check failed with HTTP ${health.status}.`);
  }
  if (health.json?.status !== "ok") {
    throw new SetupError("Marinara Engine is not ready. Try again after it finishes starting.");
  }
  const body = health.json;
  return {
    version: typeof body.version === "string" ? body.version : null,
    commit: typeof body.commit === "string" ? body.commit : null,
    healthDetailsAvailable: typeof body.version === "string" || typeof body.commit === "string",
  };
}

const EVAL_CAMPAIGN_TEMPLATE = {
  premise:
    "A river city wakes under rising water while the Lock Guild holds the gates. The player looks for a missing ferryman and the key to the lock.",
  tone: "hopeful mystery",
  playerName: "Mira",
  playerDescription: "A ferry pilot with a broken compass.",
};

async function prepareCampaign(client, args, timestamp) {
  if (args.campaign) {
    const existing = await client.request(
      "GET",
      `/api/tavola/campaigns/${encodeURIComponent(args.campaign)}`,
    );
    const auth = authError(existing.status);
    if (auth) throw auth;
    if (existing.status === 404) throw new SetupError("The campaign from --campaign was not found.");
    if (existing.status !== 200 || !existing.json?.campaign) {
      throw new SetupError(`Could not read the campaign from --campaign (HTTP ${existing.status}).`);
    }
    if (existing.json.campaign.narratorConnectionId !== args.connection) {
      const patched = await client.request(
        "PATCH",
        `/api/tavola/campaigns/${encodeURIComponent(args.campaign)}`,
        { expectedRevision: existing.json.revision, narratorConnectionId: args.connection },
      );
      const patchAuth = authError(patched.status);
      if (patchAuth) throw patchAuth;
      if (patched.status !== 200) {
        throw new SetupError(
          `Could not set the Narrator connection on the campaign (HTTP ${patched.status}).`,
        );
      }
    }
    return { campaignId: args.campaign };
  }
  const created = await client.request("POST", "/api/tavola/campaigns", {
    title: `Tavola evaluation ${timestamp}`,
    ...EVAL_CAMPAIGN_TEMPLATE,
    narratorConnectionId: args.connection,
  });
  const auth = authError(created.status);
  if (auth) throw auth;
  if (created.status !== 201 || !created.json?.campaign?.id) {
    throw new SetupError(`Could not create the evaluation campaign (HTTP ${created.status}).`);
  }
  return { campaignId: created.json.campaign.id };
}

function classifyStartFailure(response) {
  const auth = authError(response.status);
  if (auth) return auth;
  const code = typeof response.json?.error === "string" ? response.json.error : "";
  if (code === "connection_missing" || code === "connection_unavailable") {
    return new SetupError(
      "The selected Narrator connection is missing or unavailable. Check --connection on the Engine.",
    );
  }
  if (code === "invalid_input") {
    return new SetupError("The probe request was rejected as invalid input.");
  }
  return new SetupError(`Could not start the probe job (HTTP ${response.status}).`);
}

function statusFromView(view) {
  if (view?.status === "succeeded" || view?.status === "failed" || view?.status === "cancelled") {
    return view.status;
  }
  return null;
}

function makeOutcome(status, errorCode, view) {
  return {
    status,
    errorCode,
    metrics: view?.metrics ?? null,
    result: status === "succeeded" ? (view?.result ?? null) : null,
    rawResponses: view?.rawResponses ?? null,
    rawResponsesMissing: view != null && typeof view === "object" && !Object.hasOwn(view, "rawResponses"),
  };
}

async function cancelJob(client, jobId) {
  if (!client || !jobId) return null;
  const response = await client.request(
    "POST",
    `/api/tavola/probes/${encodeURIComponent(jobId)}/cancel`,
    undefined,
    REQUEST_TIMEOUT_MS,
  );
  const auth = authError(response.status);
  if (auth) throw auth;
  if (response.status !== 200) return null;
  return response.json;
}

async function runOneProbe(client, options) {
  const { campaignId, prompt, args, state, interrupted } = options;
  const body = { action: prompt.action, mode: prompt.mode };
  if (args.reasoningEffort) body.reasoningEffort = args.reasoningEffort;
  const startedAt = Date.now();
  const started = await client.request(
    "POST",
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/probes`,
    body,
    REQUEST_TIMEOUT_MS,
  );
  if (started.status !== 202 || typeof started.json?.jobId !== "string") {
    throw classifyStartFailure(started);
  }
  const jobId = started.json.jobId;
  state.activeJobId = jobId;
  const deadline = startedAt + args.probeTimeoutMs;
  let lastView = null;

  while (true) {
    if (interrupted.value) {
      const cancelled = await cancelJob(client, jobId).catch(() => null);
      if (cancelled) lastView = cancelled;
      return makeOutcome("cancelled", "cancelled", lastView);
    }
    const polled = await client.request("GET", `/api/tavola/probes/${encodeURIComponent(jobId)}`);
    const auth = authError(polled.status);
    if (auth) throw auth;
    if (polled.status === 404) {
      throw new SetupError("The probe job was not found on the Engine (HTTP 404).");
    }
    if (polled.status !== 200) {
      throw new SetupError(`Could not read the probe job status (HTTP ${polled.status}).`);
    }
    lastView = polled.json;
    const terminal = statusFromView(lastView);
    if (terminal) {
      const errorCode =
        terminal === "succeeded"
          ? null
          : typeof lastView?.error?.code === "string"
            ? lastView.error.code
            : null;
      return makeOutcome(terminal, errorCode, lastView);
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      const cancelled = await cancelJob(client, jobId).catch(() => null);
      if (cancelled) lastView = cancelled;
      const afterCancel = statusFromView(lastView);
      if (afterCancel === "succeeded") {
        return makeOutcome("succeeded", null, lastView);
      }
      const cancelCode =
        typeof lastView?.error?.code === "string" && lastView.error.code !== "cancelled"
          ? lastView.error.code
          : null;
      if (afterCancel === "failed" && cancelCode) {
        return makeOutcome("failed", cancelCode, lastView);
      }
      return makeOutcome("timeout", "timeout", lastView);
    }
    const wait = Math.min(PROBE_POLL_INTERVAL_MS, remaining);
    const slices = Math.max(1, Math.ceil(wait / 100));
    const slice = Math.ceil(wait / slices);
    for (let index = 0; index < slices && !interrupted.value; index += 1) {
      await sleep(Math.min(slice, Math.max(1, deadline - Date.now())));
    }
  }
}

function outcomeModelInfo(outcome) {
  const metrics = outcome?.metrics;
  if (!metrics || typeof metrics !== "object") return null;
  return {
    name: typeof metrics.modelName === "string" ? metrics.modelName : null,
    providerImplementation:
      typeof metrics.providerImplementation === "string" ? metrics.providerImplementation : null,
  };
}

function formatProbeLine(entry) {
  const reasoning =
    typeof entry.reasoningTokens === "number"
      ? String(entry.reasoningTokens)
      : entry.reasoningTokenSource === "unavailable"
        ? "unavail."
        : "-";
  const tokens = `${entry.promptTokens ?? "-"}/${entry.outputTokens ?? "-"}/${reasoning}`;
  const errors =
    entry.semanticErrorCodes.length > 0
      ? ` sem=[${entry.semanticErrorCodes.map((item) => `${item.code}:${item.effect}`).join(",")}]`
      : "";
  const cell = (value) => (value === null ? "unavail" : value ? "yes" : "no");
  return `${entry.promptId} ${entry.status} ${entry.latencyMs ?? "-"}ms finish=${entry.finishReason ?? "-"} tokens=${tokens} schemaValid=${cell(entry.schemaValidFirstPass)} strictFirst=${cell(entry.strictCompliantFirstPass)}${errors}`;
}

async function main(argv) {
  const prompts = EVAL_PROMPTS;
  let args;
  try {
    args = parseEvaluateArgs(argv, process.env, { maxCount: prompts.length, cwd: process.cwd() });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error("");
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  if (args.help) {
    console.log(USAGE);
    return;
  }

  const interrupted = { value: false };
  const state = { activeJobId: null };
  process.on("SIGINT", () => {
    if (interrupted.value) return;
    interrupted.value = true;
    if (state.activeJobId) {
      void cancelJob(state.client ?? null, state.activeJobId).catch(() => undefined);
    }
  });

  const generatedAt = new Date().toISOString();
  let client;
  try {
    client = createEngineClient(args.engineUrl, process.env, args.allowInsecureHttp);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return;
  }
  state.client = client;
  const selected = prompts.slice(0, args.count);
  const entries = [];
  let modelInfo = { name: null, providerImplementation: null };
  let rawDir = null;
  let rawWarningPrinted = false;
  const rawIndexEntries = [];

  try {
    if (args.retainRaw) {
      const targetFileNames = [];
      for (let index = 1; index <= selected.length; index += 1) {
        const names = rawProbeFileNames(index);
        targetFileNames.push(names.first, names.repair);
      }
      rawDir = await prepareRawRetentionDir(args.retainRaw, targetFileNames, {
        repoRoot: ROOT,
        outDir: path.resolve(process.cwd(), args.outDir),
      });
    }
    const engine = await readEngineHealth(client);
    const tavolaVersion = await readPackageVersion();
    const { campaignId } = await prepareCampaign(client, args, generatedAt);
    for (const [position, prompt] of selected.entries()) {
      if (interrupted.value) break;
      const outcome = await runOneProbe(client, {
        campaignId,
        prompt,
        args,
        state,
        interrupted,
      });
      state.activeJobId = null;
      const info = outcomeModelInfo(outcome);
      if (info?.name && !modelInfo.name) modelInfo.name = info.name;
      if (info?.providerImplementation && !modelInfo.providerImplementation) {
        modelInfo.providerImplementation = info.providerImplementation;
      }
      if (rawDir) {
        if (!rawWarningPrinted && shouldWarnMissingRawResponses(true, outcome)) {
          rawWarningPrinted = true;
          console.warn(RAW_RESPONSES_MISSING_WARNING);
        }
        rawIndexEntries.push(
          await writeRawRetentionProbe(rawDir, {
            index: position + 1,
            promptId: prompt.id,
            mode: prompt.mode,
            raw: outcome.rawResponses,
          }),
        );
        await writeRawRetentionIndex(rawDir, rawIndexEntries);
      }
      const entry = buildPromptReportEntry(
        { id: prompt.id, category: prompt.category, mode: prompt.mode },
        outcome,
      );
      entries.push(entry);
      console.log(formatProbeLine(entry));
    }
    if (interrupted.value) {
      console.error("Evaluation cancelled.");
      process.exitCode = 130;
      return;
    }
    const outDir = path.resolve(process.cwd(), args.outDir);
    const reportPath = path.join(outDir, "evaluation-report.json");
    const summaryPath = path.join(outDir, "evaluation-summary.md");
    let previous = null;
    try {
      previous = JSON.parse(await readFile(reportPath, "utf8"));
    } catch {
      previous = null;
    }
    const report = buildReport({
      generatedAt,
      engine,
      tavolaVersion,
      campaignId,
      connectionId: args.connection,
      model: modelInfo,
      label: args.label,
      reasoningEffort: args.reasoningEffort,
      rawRetentionEnabled: args.retainRaw !== null,
      requestedCount: args.count,
      previous,
      entries,
    });
    await mkdir(outDir, { recursive: true });
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    await writeFile(summaryPath, renderReportMarkdown(report), "utf8");
    const summary = report.summary;
    console.log(
      `Evaluation complete: ${summary.count} probes; schema valid first pass ${summary.booleanMetrics.schemaValidFirstPass.yes}/${summary.count}; strict compliant first pass ${summary.booleanMetrics.strictCompliantFirstPass.yes}/${summary.count}; strict compliant final ${summary.booleanMetrics.strictCompliantFinal.yes}/${summary.count}; repair ${summary.repairSuccesses}/${summary.repairAttempts}; responses with semantic violations ${summary.responsesWithSemanticViolations}; capacity failures ${summary.capacityFailures}; timeouts ${summary.timeouts}.`,
    );
    console.log(`Report: ${reportPath}`);
    console.log(`Summary: ${summaryPath}`);
    if (rawDir) console.log(`Raw responses: ${rawDir}`);
  } catch (error) {
    if (state.activeJobId) {
      await cancelJob(client, state.activeJobId).catch(() => null);
    }
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

await main(process.argv.slice(2));
