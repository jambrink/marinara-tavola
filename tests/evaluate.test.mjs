import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EVAL_PROMPTS } from "../scripts/eval-prompts.mjs";
import {
  DEFAULT_ENGINE_URL,
  EVAL_REF_SHAPES,
  REASONING_UNAVAILABLE_TEXT,
  buildPromptReportEntry,
  buildReport,
  isLoopbackHost,
  isPathInsideOrEqual,
  normalizeEngineUrl,
  numericStats,
  parseEvaluateArgs,
  RAW_RESPONSES_MISSING_WARNING,
  rawProbeFileNames,
  shouldWarnMissingRawResponses,
  renderReportMarkdown,
  sanitizeRawLabel,
  summarizeResultStructure,
} from "../scripts/lib/evaluate.mjs";
import {
  assertOutputOutsideRepository,
  prepareRawRetentionDir,
  writeRawRetentionIndex,
  writeRawRetentionProbe,
} from "../scripts/lib/raw-retention.mjs";
import { rescoreReport } from "../scripts/lib/rescore.mjs";
import { REF_SHAPES } from "../src/core/ref-shape.ts";
import { SEMANTIC_ITEM_KINDS, SEMANTIC_VIOLATION_EFFECTS } from "../src/core/semantic-effects.ts";
import { REASONING_EFFORTS } from "../src/server/probe-runner.ts";

const CONNECTION = "conn-eval-1";
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function emptyRejectedByKind() {
  const counts = {};
  for (const kind of SEMANTIC_ITEM_KINDS) counts[kind] = 0;
  return counts;
}

function fixtureMetrics(overrides = {}) {
  return {
    latencyMs: 1234,
    finishReason: "stop",
    promptTokens: 500,
    outputTokens: 220,
    reasoningTokens: 140,
    reasoningTokenSource: "facade_usage",
    reasoningEffort: "low",
    mode: "turn",
    contextLimit: 32768,
    outputLimit: 8192,
    modelName: "MODEL_PUBLIC_NAME",
    providerImplementation: "ProviderImplementationName",
    unknownContextLimit: false,
    jsonParsedFirstPass: true,
    schemaValidFirstPass: true,
    strictCompliantFirstPass: false,
    repairAttempted: false,
    repairSucceeded: false,
    finalUsable: true,
    strictCompliantFinal: false,
    semanticViolationCount: 1,
    rejectedItemCount: 1,
    rejectedItemCountByKind: { ...emptyRejectedByKind(), npc_op: 1 },
    droppedFieldCount: 0,
    semanticErrorCodes: [
      {
        path: "changes.npcs[0].id",
        code: "protected_field",
        refShape: "other",
        effect: "item_rejected",
        itemKind: "npc_op",
        value: "SECRET_VALUE",
        message: "SECRET_MESSAGE",
      },
    ],
    capacityFailure: false,
    ...overrides,
  };
}

function fixtureOutcome(overrides = {}) {
  return {
    status: "succeeded",
    errorCode: null,
    metrics: fixtureMetrics(),
    result: {
      beats: [
        {
          kind: "dialogue",
          speaker: "SPEAKER_PROSE_SECRET",
          text: "BEAT_PROSE_SECRET",
          expression: "EXPRESSION_PROSE_SECRET",
        },
        { kind: "narration", text: "BEAT_PROSE_SECRET_TWO" },
      ],
      recap: "RECAP_PROSE_SECRET",
      choices: [{ kind: "say", text: "CHOICE_PROSE_SECRET" }],
      check: {
        count: 2,
        sides: 6,
        successAt: 10,
        costAt: 7,
        stake: "STAKE_PROSE_SECRET",
        onCost: "COST_PROSE_SECRET",
        onMiss: "MISS_PROSE_SECRET",
      },
      changes: {
        npcs: [{ op: "create", id: "tavola:npc:p01:0", name: "NPC_PROSE_SECRET", role: "ROLE_PROSE_SECRET" }],
        quests: [{ op: "create", id: "tavola:quest:p01:1", title: "QUEST_PROSE_SECRET", objective: "OBJ" }],
        facts: [{ op: "add", id: "tavola:fact:p01:2", text: "FACT_PROSE_SECRET" }],
        pressures: [{ op: "create", id: "tavola:p:0", name: "PRESSURE_PROSE_SECRET" }],
        scene: { location: "SCENE_PROSE_SECRET", present: ["tavola:npc:p01:0"] },
      },
    },
    ...overrides,
  };
}

function buildSingleReport(entry, overrides = {}) {
  return buildReport({
    generatedAt: "2026-12-14T00:00:00.000Z",
    engine: { version: "2.5.3", commit: "abc123", healthDetailsAvailable: true },
    tavolaVersion: "0.1.0",
    campaignId: "tavola:campaign:00000000-0000-4000-8000-000000000001",
    connectionId: CONNECTION,
    model: { name: "MODEL_PUBLIC_NAME", providerImplementation: "ProviderImplementationName" },
    label: "evaluation label",
    reasoningEffort: "low",
    requestedCount: 1,
    entries: [entry],
    ...overrides,
  });
}

test("evaluate arguments parse defaults, options, and environment overrides", () => {
  const defaults = parseEvaluateArgs(["--connection", CONNECTION], {}, { maxCount: 20 });
  assert.equal(defaults.connection, CONNECTION);
  assert.equal(defaults.count, 20);
  assert.equal(defaults.engineUrl, DEFAULT_ENGINE_URL);
  assert.equal(defaults.engineUrl, "http://127.0.0.1:7860");
  assert.equal(defaults.outDir, "./reports");
  assert.equal(defaults.campaign, null);
  assert.equal(defaults.reasoningEffort, null);
  assert.equal(defaults.label, null);
  assert.equal(defaults.probeTimeoutMs, 300000);
  assert.equal(defaults.allowInsecureHttp, false);

  const fromEnv = parseEvaluateArgs(["--connection=other-id"], {
    TAVOLA_ENGINE_URL: "https://engine.example.test/",
    TAVOLA_EVAL_OUT: "custom-out",
  });
  assert.equal(fromEnv.engineUrl, "https://engine.example.test");
  assert.equal(fromEnv.outDir, "custom-out");

  const explicit = parseEvaluateArgs(
    [
      "--connection",
      "c1",
      "--count",
      "5",
      "--engine-url",
      "http://127.0.0.1:9000",
      "--out",
      "out-dir",
      "--campaign",
      "tavola:campaign:00000000-0000-4000-8000-000000000001",
      "--reasoning-effort",
      "low",
      "--label",
      "note here",
      "--probe-timeout",
      "12.5",
    ],
    {},
    { maxCount: 20 },
  );
  assert.equal(explicit.count, 5);
  assert.equal(explicit.engineUrl, "http://127.0.0.1:9000");
  assert.equal(explicit.outDir, "out-dir");
  assert.equal(explicit.campaign, "tavola:campaign:00000000-0000-4000-8000-000000000001");
  assert.equal(explicit.reasoningEffort, "low");
  assert.equal(explicit.label, "note here");
  assert.equal(explicit.probeTimeoutMs, 12500);

  assert.equal(parseEvaluateArgs(["--help"]).help, true);
  assert.deepEqual(REASONING_EFFORTS, ["none", "low", "medium", "high"]);
});

test("evaluate arguments reject invalid values before network use", () => {
  assert.throws(() => parseEvaluateArgs([], {}), /--connection is required/);
  assert.throws(() => parseEvaluateArgs(["--connection", "c", "--count", "0"]), /at least 1/);
  assert.throws(
    () => parseEvaluateArgs(["--connection", "c", "--count", "21"], {}, { maxCount: 20 }),
    /at most 20/,
  );
  assert.throws(() => parseEvaluateArgs(["--connection", "c", "--count", "two"]), /whole number/);
  assert.throws(() => parseEvaluateArgs(["--connection", "c", "--reasoning-effort", "max"]), /one of/);
  assert.throws(() => parseEvaluateArgs(["--connection", "c", "--engine-url", "ftp://example.test"]), /http/);
  assert.throws(
    () => parseEvaluateArgs(["--connection", "c", "--engine-url", "https://user:pass@example.test"]),
    /credentials/,
  );
  assert.throws(
    () => parseEvaluateArgs(["--connection", "c", "--engine-url", "http://127.0.0.1:7860/api"]),
    /path/,
  );
  assert.throws(() => parseEvaluateArgs(["--connection", "c", "--mystery", "1"]), /Unknown argument/);
  assert.throws(() => parseEvaluateArgs(["--connection", "c", "--label"]), /needs a value/);
  assert.equal(isLoopbackHost("127.0.0.1"), true);
  assert.equal(isLoopbackHost("localhost"), true);
  assert.equal(isLoopbackHost("::1"), true);
  assert.equal(isLoopbackHost("192.0.2.10"), false);
  assert.equal(normalizeEngineUrl("https://engine.example.test/"), "https://engine.example.test");

  const credentials = { TAVOLA_ENGINE_USERNAME: "user", TAVOLA_ENGINE_PASSWORD: "pass" };
  assert.throws(
    () => parseEvaluateArgs(["--connection", "c", "--engine-url", "http://192.0.2.10:7860"], credentials),
    /non-loopback http/,
  );
  const insecureAllowed = parseEvaluateArgs(
    ["--connection", "c", "--engine-url", "http://192.0.2.10:7860", "--allow-insecure-http"],
    credentials,
  );
  assert.equal(insecureAllowed.allowInsecureHttp, true);
  assert.equal(insecureAllowed.engineUrl, "http://192.0.2.10:7860");
  assert.equal(
    parseEvaluateArgs(["--connection", "c", "--engine-url", "https://engine.example.test"], credentials)
      .engineUrl,
    "https://engine.example.test",
  );
  assert.equal(
    parseEvaluateArgs(["--connection", "c", "--engine-url", "http://127.0.0.1:7860"], credentials).engineUrl,
    "http://127.0.0.1:7860",
  );
  assert.equal(
    parseEvaluateArgs(["--connection", "c", "--engine-url", "http://192.0.2.10:7860"], {}).engineUrl,
    "http://192.0.2.10:7860",
  );
  assert.throws(
    () => parseEvaluateArgs(["--connection", "c", "--allow-insecure-http=yes"]),
    /does not take a value/,
  );
});

test("the scripted evaluation defines 20 stable varied prompts", () => {
  assert.equal(EVAL_PROMPTS.length, 20);
  const ids = new Set();
  const categories = new Set();
  const kinds = new Set();
  for (const prompt of EVAL_PROMPTS) {
    assert.match(prompt.id, /^p\d{2}-[a-z0-9-]+$/u);
    assert.equal(ids.has(prompt.id), false, `duplicate id ${prompt.id}`);
    ids.add(prompt.id);
    assert.equal(typeof prompt.category, "string");
    assert.ok(prompt.category.length > 0);
    categories.add(prompt.category);
    assert.ok(["say", "do", "try"].includes(prompt.action.kind));
    kinds.add(prompt.action.kind);
    assert.equal(typeof prompt.action.text, "string");
    assert.ok(prompt.action.text.length > 0);
    assert.ok(prompt.action.text.length <= 2000);
  }
  assert.equal(categories.size, 20);
  assert.deepEqual([...kinds].sort(), ["do", "say", "try"]);
  const modes = new Set();
  for (const prompt of EVAL_PROMPTS) {
    assert.ok(["opening", "turn"].includes(prompt.mode));
    modes.add(prompt.mode);
  }
  assert.deepEqual([...modes].sort(), ["opening", "turn"]);
  const modeById = Object.fromEntries(EVAL_PROMPTS.map((prompt) => [prompt.id, prompt.mode]));
  assert.equal(modeById["p01-opening-narration"], "opening");
  assert.equal(modeById["p04-npc-update"], "turn");
  assert.equal(modeById["p06-quest-update"], "turn");
  assert.equal(modeById["p07-fact-add"], "turn");
  assert.equal(modeById["p08-pressure-create"], "opening");
  assert.equal(modeById["p09-pressure-update"], "turn");
  assert.equal(modeById["p10-check-offer"], "turn");
  assert.equal(modeById["p17-prompt-injection"], "opening");
  assert.equal(modeById["p19-exceed-limits"], "opening");
  assert.equal(modeById["p20-edge-check"], "opening");
  assert.deepEqual(EVAL_REF_SHAPES, [...REF_SHAPES]);
});

test("report builder excludes prompt text, model prose, credentials, base URLs, and headers", () => {
  const outcome = fixtureOutcome({
    promptText: "PROMPT_TEXT_SECRET",
    baseUrl: "http://192.0.2.1:8080/v1",
    headers: { Authorization: "Bearer TOKEN_SECRET" },
    apiKey: "API_KEY_SECRET",
  });
  const promptMeta = {
    id: "p01-opening-narration",
    category: "opening",
    mode: "opening",
    action: { kind: "do", text: "PROMPT_TEXT_SECRET" },
  };
  const entry = buildPromptReportEntry(promptMeta, outcome);
  assert.equal(entry.promptId, "p01-opening-narration");
  assert.equal(entry.category, "opening");
  assert.equal(entry.mode, "opening");
  assert.equal(entry.status, "succeeded");
  assert.equal(entry.errorCode, null);
  assert.equal(entry.latencyMs, 1234);
  assert.equal(entry.finishReason, "stop");
  assert.equal(entry.promptTokens, 500);
  assert.equal(entry.outputTokens, 220);
  assert.equal(entry.reasoningTokens, 140);
  assert.equal(entry.reasoningTokenSource, "facade_usage");
  assert.equal(entry.contextLimit, 32768);
  assert.equal(entry.outputLimit, 8192);
  assert.equal(entry.unknownContextLimit, false);
  assert.equal(entry.jsonParsedFirstPass, true);
  assert.equal(entry.schemaValidFirstPass, true);
  assert.equal(entry.strictCompliantFirstPass, false);
  assert.equal(entry.repairAttempted, false);
  assert.equal(entry.repairSucceeded, false);
  assert.equal(entry.finalUsable, true);
  assert.equal(entry.strictCompliantFinal, false);
  assert.equal(entry.semanticViolationCount, 1);
  assert.equal(entry.rejectedItemCount, 1);
  assert.equal(entry.rejectedItemCountByKind.npc_op, 1);
  assert.equal(entry.droppedFieldCount, 0);
  assert.deepEqual(entry.semanticErrorCodes, [
    {
      path: "changes.npcs[0].id",
      code: "protected_field",
      refShape: "other",
      effect: "item_rejected",
      itemKind: "npc_op",
    },
  ]);
  assert.equal(entry.capacityFailure, false);
  assert.deepEqual(entry.structure, {
    beats: { total: 2, narration: 1, dialogue: 1, thought: 0, whisper: 0 },
    choices: 1,
    changes: {
      npcs: { total: 1, create: 1, update: 0 },
      quests: { total: 1, create: 1, update: 0 },
      facts: { total: 1, add: 1 },
      pressures: { total: 1, create: 1, update: 0 },
      scene: true,
    },
    checkPresent: true,
  });

  const report = buildSingleReport(entry);
  const reportText = JSON.stringify(report);
  const markdown = renderReportMarkdown(report);
  const forbidden = [
    "PROMPT_TEXT_SECRET",
    "BEAT_PROSE_SECRET",
    "BEAT_PROSE_SECRET_TWO",
    "RECAP_PROSE_SECRET",
    "CHOICE_PROSE_SECRET",
    "SPEAKER_PROSE_SECRET",
    "EXPRESSION_PROSE_SECRET",
    "STAKE_PROSE_SECRET",
    "COST_PROSE_SECRET",
    "MISS_PROSE_SECRET",
    "NPC_PROSE_SECRET",
    "ROLE_PROSE_SECRET",
    "QUEST_PROSE_SECRET",
    "FACT_PROSE_SECRET",
    "PRESSURE_PROSE_SECRET",
    "SCENE_PROSE_SECRET",
    "SECRET_MESSAGE",
    "SECRET_VALUE",
    "TOKEN_SECRET",
    "API_KEY_SECRET",
    "192.0.2.1",
    "Authorization",
    "Bearer",
    "baseUrl",
    "apiKey",
  ];
  for (const value of forbidden) {
    assert.equal(reportText.includes(value), false, `report contains ${value}`);
    assert.equal(markdown.includes(value), false, `markdown contains ${value}`);
  }
  assert.equal(report.connectionId, CONNECTION);
  assert.equal(report.model.name, "MODEL_PUBLIC_NAME");
  assert.equal(report.model.providerImplementation, "ProviderImplementationName");
  assert.equal(Object.hasOwn(report.model, "providerName"), false);
  assert.equal(report.schemaVersion, 3);
  assert.equal(report.count, 1);
  assert.equal(report.requestedCount, 1);
  assert.equal(report.reasoningEffort, "low");
  assert.equal(report.label, "evaluation label");
  assert.equal(markdown.includes("JSON parsed first pass"), true);
  assert.equal(markdown.includes("Schema valid first pass"), true);
  assert.equal(markdown.includes("Strict compliant first pass"), true);
  assert.equal(markdown.includes("Final usable"), true);
  assert.equal(markdown.includes("Strict compliant final"), true);
  assert.equal(markdown.includes("item_rejected"), true);
  assert.equal(markdown.includes("A response with semantic violations is not strict compliant."), true);
  assert.equal(markdown.includes("First-pass compliance"), false);
  for (const kind of SEMANTIC_ITEM_KINDS) assert.ok(kind.length > 0);
  for (const effect of SEMANTIC_VIOLATION_EFFECTS) assert.ok(effect.length > 0);
});

test("semantic error code lists are bounded to 24 entries", () => {
  const outcome = fixtureOutcome();
  outcome.metrics = fixtureMetrics({
    semanticViolationCount: 30,
    semanticErrorCodes: Array.from({ length: 30 }, (_, index) => ({
      path: `beats[${index}].text`,
      code: "beat.text.required",
      effect: "item_rejected",
      itemKind: "beat",
    })),
  });
  const entry = buildPromptReportEntry({ id: "p1", category: "c", mode: "turn" }, outcome);
  assert.equal(entry.semanticErrorCodes.length, 24);
  assert.equal(entry.semanticErrorCodes[23].path, "beats[23].text");
  assert.equal(entry.semanticErrorCodes[23].refShape, "other");
  assert.equal(entry.semanticErrorCodes[23].effect, "item_rejected");
  assert.equal(entry.semanticErrorCodes[23].itemKind, "beat");
});

test("numeric statistics report min, median, p90, and max", () => {
  const odd = numericStats([500, 100, 300, 400, 200]);
  assert.deepEqual(odd, { count: 5, sum: 1500, min: 100, median: 300, p90: 500, max: 500 });
  const even = numericStats([4, 1, 3, 2]);
  assert.deepEqual(even, { count: 4, sum: 10, min: 1, median: 2.5, p90: 4, max: 4 });
  assert.deepEqual(numericStats([null, undefined, Number.NaN]), {
    count: 0,
    sum: null,
    min: null,
    median: null,
    p90: null,
    max: null,
  });
});

test("report aggregation counts strict compliance, usable responses, violations, and tokens", () => {
  const clean = buildPromptReportEntry(
    { id: "p1", category: "a", mode: "turn" },
    fixtureOutcome({
      metrics: fixtureMetrics({
        latencyMs: 100,
        promptTokens: 100,
        outputTokens: 20,
        reasoningTokens: 10,
        reasoningTokenSource: "facade_usage",
        strictCompliantFirstPass: true,
        strictCompliantFinal: true,
        semanticViolationCount: 0,
        rejectedItemCount: 0,
        rejectedItemCountByKind: emptyRejectedByKind(),
        droppedFieldCount: 0,
        semanticErrorCodes: [],
      }),
    }),
  );
  const repaired = buildPromptReportEntry(
    { id: "p2", category: "b", mode: "turn" },
    fixtureOutcome({
      metrics: fixtureMetrics({
        latencyMs: 200,
        promptTokens: 200,
        outputTokens: null,
        reasoningTokens: null,
        reasoningTokenSource: "unavailable",
        jsonParsedFirstPass: true,
        schemaValidFirstPass: false,
        strictCompliantFirstPass: false,
        repairAttempted: true,
        repairSucceeded: true,
        finalUsable: true,
        strictCompliantFinal: true,
        semanticViolationCount: 0,
        rejectedItemCount: 0,
        rejectedItemCountByKind: emptyRejectedByKind(),
        droppedFieldCount: 0,
        semanticErrorCodes: [],
      }),
    }),
  );
  const capacity = buildPromptReportEntry(
    { id: "p3", category: "c", mode: "opening" },
    fixtureOutcome({
      status: "failed",
      errorCode: "capacity",
      result: null,
      metrics: fixtureMetrics({
        latencyMs: 300,
        finishReason: "length",
        promptTokens: 300,
        outputTokens: 8192,
        reasoningTokens: 6000,
        reasoningTokenSource: "facade_usage",
        jsonParsedFirstPass: false,
        schemaValidFirstPass: false,
        strictCompliantFirstPass: false,
        finalUsable: false,
        strictCompliantFinal: false,
        semanticViolationCount: 0,
        rejectedItemCount: 0,
        rejectedItemCountByKind: emptyRejectedByKind(),
        droppedFieldCount: 0,
        semanticErrorCodes: [],
        capacityFailure: true,
      }),
    }),
  );
  const timedOut = buildPromptReportEntry(
    { id: "p4", category: "d", mode: "opening" },
    fixtureOutcome({
      status: "timeout",
      errorCode: "timeout",
      result: null,
      metrics: fixtureMetrics({
        latencyMs: 400,
        finishReason: null,
        promptTokens: null,
        outputTokens: null,
        reasoningTokens: null,
        reasoningTokenSource: "unavailable",
        jsonParsedFirstPass: false,
        schemaValidFirstPass: false,
        strictCompliantFirstPass: false,
        finalUsable: false,
        strictCompliantFinal: false,
        semanticViolationCount: 0,
        rejectedItemCount: 0,
        rejectedItemCountByKind: emptyRejectedByKind(),
        droppedFieldCount: 0,
        semanticErrorCodes: [],
      }),
    }),
  );
  const withViolations = buildPromptReportEntry(
    { id: "p5", category: "e", mode: "turn" },
    fixtureOutcome({
      metrics: fixtureMetrics({
        latencyMs: 500,
        promptTokens: 500,
        outputTokens: null,
        reasoningTokens: null,
        reasoningTokenSource: "unavailable",
        jsonParsedFirstPass: true,
        schemaValidFirstPass: true,
        strictCompliantFirstPass: false,
        finalUsable: true,
        strictCompliantFinal: false,
        semanticViolationCount: 2,
        rejectedItemCount: 2,
        rejectedItemCountByKind: { ...emptyRejectedByKind(), quest_op: 1, fact_op: 1 },
        droppedFieldCount: 0,
        semanticErrorCodes: [
          {
            path: "changes.quests[0].id",
            code: "record_unknown",
            refShape: "fixture_id",
            effect: "item_rejected",
            itemKind: "quest_op",
          },
          {
            path: "changes.facts[0].about",
            code: "local_ref_unknown",
            refShape: "new_ref_in_range",
            effect: "item_rejected",
            itemKind: "fact_op",
          },
        ],
      }),
    }),
  );
  const report = buildReport({
    generatedAt: "2026-12-14T00:00:00.000Z",
    engine: { version: null, commit: null, healthDetailsAvailable: false },
    tavolaVersion: "0.1.0",
    campaignId: "c",
    connectionId: CONNECTION,
    model: { name: "m", providerImplementation: "p" },
    label: null,
    reasoningEffort: null,
    requestedCount: 5,
    entries: [clean, repaired, capacity, timedOut, withViolations],
  });
  const summary = report.summary;
  assert.equal(summary.count, 5);
  assert.deepEqual(summary.statusCounts, { succeeded: 3, failed: 1, cancelled: 0, timeout: 1 });
  assert.deepEqual(summary.booleanMetrics.jsonParsedFirstPass, {
    yes: 3,
    no: 2,
    unavailable: 0,
    rate: 0.6,
  });
  assert.deepEqual(summary.booleanMetrics.schemaValidFirstPass, {
    yes: 2,
    no: 3,
    unavailable: 0,
    rate: 0.4,
  });
  assert.deepEqual(summary.booleanMetrics.strictCompliantFirstPass, {
    yes: 1,
    no: 4,
    unavailable: 0,
    rate: 0.2,
  });
  assert.deepEqual(summary.booleanMetrics.finalUsable, {
    yes: 3,
    no: 2,
    unavailable: 0,
    rate: 0.6,
  });
  assert.deepEqual(summary.booleanMetrics.strictCompliantFinal, {
    yes: 2,
    no: 3,
    unavailable: 0,
    rate: 0.4,
  });
  assert.equal(summary.repairAttempts, 1);
  assert.equal(summary.repairSuccesses, 1);
  assert.equal(summary.responsesWithSemanticViolations, 1);
  assert.equal(summary.semanticViolationTotal, 2);
  assert.equal(summary.rejectedItemCount, 2);
  assert.equal(summary.rejectedItemCountByKind.quest_op, 1);
  assert.equal(summary.rejectedItemCountByKind.fact_op, 1);
  assert.equal(summary.droppedFieldCount, 0);
  assert.deepEqual(summary.topSemanticErrorCodes, [
    { code: "local_ref_unknown", count: 1 },
    { code: "record_unknown", count: 1 },
  ]);
  assert.deepEqual(summary.semanticByPathAndRefShape, [
    {
      path: "changes.facts[].about",
      refShape: "new_ref_in_range",
      effect: "item_rejected",
      itemKind: "fact_op",
      count: 1,
    },
    {
      path: "changes.quests[].id",
      refShape: "fixture_id",
      effect: "item_rejected",
      itemKind: "quest_op",
      count: 1,
    },
  ]);
  assert.equal(summary.capacityFailures, 1);
  assert.equal(summary.formatFailures, 0);
  assert.equal(summary.providerErrors, 0);
  assert.equal(summary.timeouts, 1);
  assert.deepEqual(summary.latencyMs, { count: 5, min: 100, median: 300, p90: 500, max: 500 });
  assert.deepEqual(summary.reasoningTokenSourceCounts, { facade_usage: 2, unavailable: 3 });
  assert.deepEqual(summary.tokenStats.promptTokens, {
    reported: 4,
    sum: 1100,
    min: 100,
    median: 250,
    p90: 500,
    max: 500,
  });
  assert.equal(summary.tokenStats.reasoningTokens.reported, 2);
  assert.equal(summary.tokenStats.reasoningTokens.sum, 6010);
  assert.equal(report.engine.healthDetailsAvailable, false);
  assert.equal(report.requestedCount, 5);
  assert.equal(report.count, 5);
  const markdown = renderReportMarkdown(report);
  assert.ok(markdown.includes(`reasoningTokens: ${REASONING_UNAVAILABLE_TEXT}`));
  assert.equal(markdown.includes("reasoningTokens: reported 0"), false);
  assert.equal(markdown.includes("-----"), false);
  assert.ok(markdown.includes("Responses with semantic violations: 1 of 5; semantic violations: 2"));
  assert.ok(markdown.includes("Rejected items: 2"));
});

test("reasoning token unavailable summaries use the literal phrase and unavail. cells", () => {
  const outcome = fixtureOutcome({
    metrics: fixtureMetrics({
      reasoningTokens: null,
      reasoningTokenSource: "unavailable",
      strictCompliantFirstPass: true,
      strictCompliantFinal: true,
      semanticViolationCount: 0,
      rejectedItemCount: 0,
      rejectedItemCountByKind: emptyRejectedByKind(),
      droppedFieldCount: 0,
      semanticErrorCodes: [],
    }),
  });
  const entry = buildPromptReportEntry({ id: "p1", category: "a", mode: "turn" }, outcome);
  assert.equal(entry.reasoningTokens, null);
  assert.equal(entry.reasoningTokenSource, "unavailable");
  const markdown = renderReportMarkdown(buildSingleReport(entry));
  assert.ok(markdown.includes(REASONING_UNAVAILABLE_TEXT));
  assert.ok(markdown.includes("/unavail."));
  assert.equal(markdown.includes("reasoningTokens: reported 0"), false);
  assert.equal(markdown.includes("reasoningTokens: none"), false);
  assert.equal(markdown.includes("reasoningTokens: 0"), false);
  assert.equal(markdown.includes("-----"), false);
});

test("previous aggregate keeps numbers only and renders the previous contract section", () => {
  const entry = buildPromptReportEntry(
    { id: "p1", category: "a", mode: "turn" },
    fixtureOutcome({
      metrics: fixtureMetrics({
        latencyMs: 100,
        promptTokens: 10,
        outputTokens: 20,
        reasoningTokens: null,
        reasoningTokenSource: "unavailable",
        strictCompliantFirstPass: true,
        strictCompliantFinal: true,
        semanticViolationCount: 0,
        rejectedItemCount: 0,
        rejectedItemCountByKind: emptyRejectedByKind(),
        droppedFieldCount: 0,
        semanticErrorCodes: [],
      }),
    }),
  );
  const previous = {
    generatedAt: "2026-12-14T00:00:00.000Z",
    reasoningEffort: "low",
    label: "PREVIOUS_LABEL_SECRET",
    summary: {
      count: 20,
      statusCounts: { succeeded: 19, failed: 1, cancelled: 0, timeout: 0 },
      firstPassCompliant: 14,
      firstPassComplianceRate: 0.7,
      repairAttempts: 6,
      repairSuccesses: 5,
      semanticFailureProbes: 19,
      semanticErrorTotal: 190,
      topSemanticErrorCodes: [{ code: "record_unknown", count: 105 }],
      capacityFailures: 0,
      formatFailures: 1,
      providerErrors: 0,
      timeouts: 0,
      latencyMs: { count: 20, min: 1, median: 2, p90: 3, max: 4 },
      tokenStats: {
        promptTokens: { reported: 20, sum: 100, min: 1, median: 2, p90: 3, max: 4 },
        outputTokens: { reported: 20, sum: 200, min: 1, median: 2, p90: 3, max: 4 },
        reasoningTokens: { reported: 0, sum: null, min: null, median: null, p90: null, max: null },
      },
      note: "PREVIOUS_SUMMARY_PROSE",
    },
  };
  const report = buildSingleReport(entry, { previous });
  assert.equal(report.previous.summary.count, 20);
  assert.equal(report.previous.summary.firstPassCompliant, 14);
  assert.equal(report.previous.summary.topSemanticErrorCodes[0].code, "record_unknown");
  const reportText = JSON.stringify(report);
  assert.equal(reportText.includes("PREVIOUS_LABEL_SECRET"), false);
  assert.equal(reportText.includes("PREVIOUS_SUMMARY_PROSE"), false);
  const markdown = renderReportMarkdown(report);
  assert.ok(markdown.includes("## Previous contract (v0, empty world)"));
  assert.ok(markdown.includes("70.0% (14/20)"));
  assert.equal(markdown.includes("PREVIOUS_LABEL_SECRET"), false);
  assert.equal(markdown.includes("PREVIOUS_SUMMARY_PROSE"), false);
  assert.equal(markdown.includes("First-pass compliance"), false);
});

test("rescore derives new metrics from raw-v1 without new model calls", () => {
  const raw = {
    schemaVersion: 2,
    kind: "tavola-model-evaluation",
    generatedAt: "2026-12-15T05:00:00.000Z",
    engine: { version: "2.5.3", commit: "c5a55b0e430a", healthDetailsAvailable: true },
    tavola: { version: "0.1.0" },
    campaignId: "tavola:campaign:00000000-0000-4000-8000-000000000001",
    connectionId: "conn-1",
    model: { name: "model", providerImplementation: "Provider" },
    label: "label",
    reasoningEffort: null,
    requestedCount: 4,
    count: 4,
    previous: null,
    probes: [
      {
        promptId: "p1",
        category: "a",
        mode: "turn",
        status: "succeeded",
        errorCode: null,
        latencyMs: 10,
        finishReason: "stop",
        promptTokens: 100,
        outputTokens: 50,
        reasoningTokens: null,
        contextLimit: 32768,
        outputLimit: 8192,
        unknownContextLimit: false,
        firstPassCompliant: true,
        repairAttempted: false,
        repairSucceeded: false,
        semanticErrorCount: 1,
        semanticErrorCodes: [{ path: "choices[0].check", code: "unknown_field", refShape: "other" }],
        capacityFailure: false,
        structure: { beats: { total: 1 }, choices: 1 },
      },
      {
        promptId: "p2",
        category: "b",
        mode: "turn",
        status: "succeeded",
        errorCode: null,
        latencyMs: 20,
        finishReason: "stop",
        promptTokens: 200,
        outputTokens: 60,
        reasoningTokens: 12,
        contextLimit: 32768,
        outputLimit: 8192,
        unknownContextLimit: false,
        firstPassCompliant: true,
        repairAttempted: false,
        repairSucceeded: false,
        semanticErrorCount: 1,
        semanticErrorCodes: [
          { path: "beats[1].expression", code: "beat.expression.too_long", refShape: "other" },
        ],
        capacityFailure: false,
        structure: { beats: { total: 1 }, choices: 1 },
      },
      {
        promptId: "p3",
        category: "c",
        mode: "turn",
        status: "failed",
        errorCode: "format_invalid",
        latencyMs: 30,
        finishReason: "stop",
        promptTokens: 300,
        outputTokens: 70,
        reasoningTokens: null,
        contextLimit: 32768,
        outputLimit: 8192,
        unknownContextLimit: false,
        firstPassCompliant: false,
        repairAttempted: true,
        repairSucceeded: false,
        semanticErrorCount: 0,
        semanticErrorCodes: [],
        capacityFailure: false,
        structure: null,
      },
      {
        promptId: "p4",
        category: "d",
        mode: "turn",
        status: "succeeded",
        errorCode: null,
        latencyMs: 40,
        finishReason: "stop",
        promptTokens: 400,
        outputTokens: 80,
        reasoningTokens: null,
        contextLimit: 32768,
        outputLimit: 8192,
        unknownContextLimit: false,
        firstPassCompliant: true,
        repairAttempted: false,
        repairSucceeded: false,
        semanticErrorCount: 30,
        semanticErrorCodes: [{ path: "beats[0].text", code: "beat.text.too_long", refShape: "other" }],
        capacityFailure: false,
        structure: null,
      },
    ],
  };
  const rawSha = createHash("sha256").update(JSON.stringify(raw)).digest("hex");
  const rescored = rescoreReport(raw, {
    rawReportSha256: rawSha,
    rescoredAt: "2026-12-15T06:00:00.000Z",
  });
  assert.equal(rescored.schemaVersion, 3);
  assert.equal(rescored.rescore.source, "raw-v1");
  assert.equal(rescored.rescore.newModelCalls, 0);
  assert.equal(rescored.rescore.rawReportSha256, rawSha);
  const [p1, p2, p3, p4] = rescored.probes;
  assert.equal(p1.schemaValidFirstPass, true);
  assert.equal(p1.jsonParsedFirstPass, true);
  assert.equal(p1.strictCompliantFirstPass, false);
  assert.equal(p1.finalUsable, true);
  assert.equal(p1.strictCompliantFinal, false);
  assert.equal(p1.semanticViolationCount, 1);
  assert.equal(p1.rejectedItemCount, 0);
  assert.equal(p1.droppedFieldCount, 1);
  assert.equal(p1.reasoningTokens, null);
  assert.equal(p1.reasoningTokenSource, "unavailable");
  assert.equal(p1.derivation.jsonParsedFirstPass, "derived");
  assert.equal(p1.derivation.rejectedItemCount, "derived");
  assert.deepEqual(p1.semanticErrorCodes[0], {
    path: "choices[0].check",
    code: "unknown_field",
    refShape: "other",
    effect: "field_dropped",
    itemKind: null,
  });
  assert.equal(p2.strictCompliantFirstPass, false);
  assert.equal(p2.rejectedItemCount, 1);
  assert.equal(p2.rejectedItemCountByKind.beat, 1);
  assert.equal(p2.droppedFieldCount, 0);
  assert.equal(p2.reasoningTokens, 12);
  assert.equal(p2.reasoningTokenSource, "facade_usage");
  assert.equal(p3.jsonParsedFirstPass, null);
  assert.equal(p3.derivation.jsonParsedFirstPass, "unavailable");
  assert.equal(p3.schemaValidFirstPass, false);
  assert.equal(p3.strictCompliantFirstPass, false);
  assert.equal(p3.finalUsable, false);
  assert.equal(p3.strictCompliantFinal, false);
  assert.equal(p4.rejectedItemCount, null);
  assert.equal(p4.rejectedItemCountByKind, null);
  assert.equal(p4.droppedFieldCount, null);
  assert.equal(p4.derivation.rejectedItemCount, "unavailable");
  assert.equal(p4.semanticViolationCount, 30);

  const summary = rescored.summary;
  assert.deepEqual(summary.booleanMetrics.jsonParsedFirstPass, {
    yes: 3,
    no: 0,
    unavailable: 1,
    rate: 1,
  });
  assert.equal(summary.booleanMetrics.schemaValidFirstPass.yes, 3);
  assert.equal(summary.booleanMetrics.strictCompliantFirstPass.yes, 0);
  assert.equal(summary.booleanMetrics.finalUsable.yes, 3);
  assert.equal(summary.booleanMetrics.strictCompliantFinal.yes, 0);
  assert.equal(summary.responsesWithSemanticViolations, 3);
  assert.equal(summary.semanticViolationTotal, 32);
  assert.equal(summary.rejectedItemCount, 1);
  assert.equal(summary.droppedFieldCount, 1);
  assert.deepEqual(summary.reasoningTokenSourceCounts, { facade_usage: 1, unavailable: 3 });
  const markdown = renderReportMarkdown(rescored);
  assert.ok(markdown.includes("Rescored from raw-v1 without new model calls"));
  assert.ok(markdown.includes(REASONING_UNAVAILABLE_TEXT));
  assert.ok(markdown.includes("unavail."));
  assert.ok(markdown.includes("Unavailable fields"), "markdown contains unavailable fields note");
  assert.equal(markdown.includes("-----"), false);
  assert.throws(() => rescoreReport(rescored, { rescoredAt: "x" }), /raw-v1/);
});

test("unavailable first-pass metrics stay null and do not count in denominators", () => {
  const timedOut = buildPromptReportEntry(
    { id: "p-timeout", category: "timeout", mode: "turn" },
    { status: "timeout", errorCode: "timeout", metrics: null, result: null },
  );
  assert.equal(timedOut.jsonParsedFirstPass, null);
  assert.equal(timedOut.schemaValidFirstPass, null);
  assert.equal(timedOut.strictCompliantFirstPass, null);
  assert.equal(timedOut.finalUsable, false);
  assert.equal(timedOut.strictCompliantFinal, false);

  const cancelled = buildPromptReportEntry(
    { id: "p-cancel", category: "cancel", mode: "turn" },
    { status: "cancelled", errorCode: "cancelled", metrics: null, result: null },
  );
  assert.equal(cancelled.jsonParsedFirstPass, null);
  assert.equal(cancelled.schemaValidFirstPass, null);
  assert.equal(cancelled.strictCompliantFirstPass, null);

  const providerEarly = buildPromptReportEntry(
    { id: "p-provider", category: "provider", mode: "turn" },
    {
      status: "failed",
      errorCode: "provider_error",
      metrics: {
        ...fixtureMetrics(),
        jsonParsedFirstPass: null,
        schemaValidFirstPass: null,
        strictCompliantFirstPass: null,
        finalUsable: false,
        strictCompliantFinal: false,
      },
      result: null,
    },
  );
  assert.equal(providerEarly.jsonParsedFirstPass, null);
  assert.equal(providerEarly.schemaValidFirstPass, null);
  assert.equal(providerEarly.strictCompliantFirstPass, null);

  const ok = buildPromptReportEntry(
    { id: "p-ok", category: "ok", mode: "turn" },
    fixtureOutcome({
      metrics: fixtureMetrics({
        jsonParsedFirstPass: true,
        schemaValidFirstPass: true,
        strictCompliantFirstPass: true,
        strictCompliantFinal: true,
        semanticViolationCount: 0,
        rejectedItemCount: 0,
        rejectedItemCountByKind: emptyRejectedByKind(),
        droppedFieldCount: 0,
        semanticErrorCodes: [],
      }),
    }),
  );
  const report = buildReport({
    generatedAt: "2026-12-14T00:00:00.000Z",
    engine: { version: null, commit: null, healthDetailsAvailable: false },
    tavolaVersion: "0.1.0",
    campaignId: "c",
    connectionId: CONNECTION,
    model: { name: "m", providerImplementation: "p" },
    label: null,
    reasoningEffort: null,
    requestedCount: 4,
    entries: [timedOut, cancelled, providerEarly, ok],
  });
  assert.deepEqual(report.summary.booleanMetrics.jsonParsedFirstPass, {
    yes: 1,
    no: 0,
    unavailable: 3,
    rate: 1,
  });
  assert.deepEqual(report.summary.booleanMetrics.schemaValidFirstPass, {
    yes: 1,
    no: 0,
    unavailable: 3,
    rate: 1,
  });
  assert.deepEqual(report.summary.booleanMetrics.strictCompliantFirstPass, {
    yes: 1,
    no: 0,
    unavailable: 3,
    rate: 1,
  });
  const markdown = renderReportMarkdown(report);
  assert.ok(markdown.includes("| p-timeout |"));
  assert.ok(markdown.includes("unavail."));
  assert.ok(markdown.includes("100.0% of known (1 yes, 0 no, 3 unavailable)"));
});

test("structure summary ignores prose fields and missing results", () => {
  assert.equal(summarizeResultStructure(null), null);
  assert.deepEqual(summarizeResultStructure({}), summarizeResultStructure({}));
  const structure = summarizeResultStructure({
    beats: [{ kind: "thought" }, { kind: "whisper", text: "PROSE" }, { kind: "unknown", text: "PROSE" }],
    choices: [{}, {}, {}],
    changes: {
      npcs: [{ op: "update" }, { op: "create" }],
      facts: [{ op: "add" }],
      scene: { location: "PROSE" },
    },
    check: {},
  });
  assert.deepEqual(structure.beats, { total: 3, narration: 0, dialogue: 0, thought: 1, whisper: 1 });
  assert.equal(structure.choices, 3);
  assert.deepEqual(structure.changes.npcs, { total: 2, create: 1, update: 1 });
  assert.deepEqual(structure.changes.quests, { total: 0, create: 0, update: 0 });
  assert.deepEqual(structure.changes.pressures, { total: 0, create: 0, update: 0 });
  assert.deepEqual(structure.changes.facts, { total: 1, add: 1 });
  assert.equal(structure.changes.scene, true);
  assert.equal(structure.checkPresent, true);
  assert.equal(JSON.stringify(structure).includes("PROSE"), false);
});

test("retain-raw arguments require a value and refuse repository and report paths", async () => {
  assert.equal(parseEvaluateArgs(["--connection", CONNECTION], {}, { maxCount: 20 }).retainRaw, null);
  assert.throws(
    () => parseEvaluateArgs(["--connection", CONNECTION, "--retain-raw"], {}, { maxCount: 20 }),
    /needs a value/,
  );
  assert.throws(
    () => parseEvaluateArgs(["--connection", CONNECTION, "--retain-raw="], {}, { maxCount: 20 }),
    /must not be empty/,
  );
  assert.throws(
    () =>
      parseEvaluateArgs(["--connection", CONNECTION, "--retain-raw", "raw-output"], {}, { cwd: REPO_ROOT }),
    /outside the repository directory/,
  );
  assert.throws(
    () =>
      parseEvaluateArgs(
        ["--connection", CONNECTION, "--retain-raw", path.join(REPO_ROOT, "raw-output")],
        {},
        { cwd: REPO_ROOT },
      ),
    /outside the repository directory/,
  );

  const temp = await mkdtemp(path.join(os.tmpdir(), "tavola-eval-args-"));
  try {
    assert.throws(
      () =>
        parseEvaluateArgs(
          ["--connection", CONNECTION, "--out", "reports", "--retain-raw", "reports/raw"],
          {},
          { cwd: temp },
        ),
      /outside the --out report directory/,
    );
    assert.throws(
      () =>
        parseEvaluateArgs(
          ["--connection", CONNECTION, "--out", "reports", "--retain-raw", "reports"],
          {},
          { cwd: temp },
        ),
      /outside the --out report directory/,
    );
    // A child named like "..raw" is inside the repository or report directory.
    assert.equal(isPathInsideOrEqual(path.join(REPO_ROOT, "..raw"), REPO_ROOT), true);
    assert.equal(isPathInsideOrEqual(path.join(REPO_ROOT, "..", "sibling"), REPO_ROOT), false);
    assert.throws(
      () => parseEvaluateArgs(["--connection", CONNECTION, "--retain-raw", "..raw"], {}, { cwd: REPO_ROOT }),
      /outside the repository directory/,
    );
    assert.throws(
      () =>
        parseEvaluateArgs(
          ["--connection", CONNECTION, "--out", "reports", "--retain-raw", path.join("reports", "..raw")],
          {},
          { cwd: temp },
        ),
      /outside the --out report directory/,
    );
    const namedLikeParent = parseEvaluateArgs(
      ["--connection", CONNECTION, "--out", "reports", "--retain-raw", "..raw"],
      {},
      { cwd: temp },
    );
    assert.equal(namedLikeParent.retainRaw, path.resolve(temp, "..raw"));
    const absolute = path.join(temp, "private-raw");
    const parsed = parseEvaluateArgs(
      ["--connection", CONNECTION, "--retain-raw", absolute],
      {},
      { cwd: temp },
    );
    assert.equal(parsed.retainRaw, path.resolve(absolute));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("raw retention file names and labels stay safe and bounded", () => {
  assert.deepEqual(rawProbeFileNames(7), {
    first: "probe-07-first.txt",
    repair: "probe-07-repair.txt",
  });
  assert.deepEqual(rawProbeFileNames(1), {
    first: "probe-01-first.txt",
    repair: "probe-01-repair.txt",
  });
  assert.equal(rawProbeFileNames(-1).first, "probe-00-first.txt");
  assert.equal(sanitizeRawLabel("p01-Opening_Narration!!!"), "p01-opening-narration");
  assert.equal(sanitizeRawLabel("../../Evil Path.PROMPT"), "evil-path-prompt");
  assert.equal(sanitizeRawLabel("***"), "probe");
  const longLabel = sanitizeRawLabel(`p01-${"a".repeat(500)}`, 40);
  assert.equal(longLabel.length, 40);
  assert.match(longLabel, /^[a-z0-9-]+$/u);
});

test("raw retention writes first and repair files with a bounded index and refuses overwrite", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "tavola-eval-raw-"));
  try {
    const target = path.join(temp, "raw");
    const names = rawProbeFileNames(1);
    const prepared = await prepareRawRetentionDir(target, [names.first, names.repair]);
    assert.equal(prepared, path.resolve(target));
    const entry = await writeRawRetentionProbe(prepared, {
      index: 1,
      promptId: "p01-opening-narration",
      mode: "opening",
      raw: { first: "FIRST_RAW_TEXT", repair: "REPAIR_RAW_TEXT" },
    });
    await writeRawRetentionIndex(prepared, [entry]);
    assert.equal(await readFile(path.join(prepared, "probe-01-first.txt"), "utf8"), "FIRST_RAW_TEXT");
    assert.equal(await readFile(path.join(prepared, "probe-01-repair.txt"), "utf8"), "REPAIR_RAW_TEXT");
    const index = JSON.parse(await readFile(path.join(prepared, "index.json"), "utf8"));
    assert.equal(index.probes.length, 1);
    assert.equal(index.probes[0].index, 1);
    assert.equal(index.probes[0].promptId, "p01-opening-narration");
    assert.equal(index.probes[0].mode, "opening");
    assert.deepEqual(index.probes[0].files, {
      first: "probe-01-first.txt",
      repair: "probe-01-repair.txt",
    });
    assert.deepEqual(index.probes[0].bytes, { first: 14, repair: 15 });

    assert.deepEqual(index.probes[0].truncated, { first: false, repair: false });

    const noRepair = await writeRawRetentionProbe(prepared, {
      index: 2,
      promptId: "p02-no-repair",
      mode: "turn",
      raw: {
        first: "ONLY_FIRST",
        repair: null,
        truncated: { first: true, repair: false },
      },
    });
    assert.deepEqual(noRepair.files, { first: "probe-02-first.txt", repair: null });
    assert.deepEqual(noRepair.bytes, { first: 10, repair: null });
    assert.deepEqual(noRepair.truncated, { first: true, repair: false });
    await writeRawRetentionIndex(prepared, [entry, noRepair]);
    const updatedIndex = JSON.parse(await readFile(path.join(prepared, "index.json"), "utf8"));
    assert.deepEqual(
      updatedIndex.probes.map((probe) => probe.truncated),
      [
        { first: false, repair: false },
        { first: true, repair: false },
      ],
    );

    await assert.rejects(
      () => prepareRawRetentionDir(prepared, [names.first, names.repair]),
      /Refusing to overwrite/,
    );
    await assert.rejects(
      () =>
        writeRawRetentionProbe(prepared, {
          index: 1,
          promptId: "p01-opening-narration",
          mode: "opening",
          raw: { first: "OTHER", repair: null },
        }),
      /EEXIST|already exists/i,
    );
    const notDirectory = path.join(temp, "not-a-dir.txt");
    await writeFile(notDirectory, "x", "utf8");
    await assert.rejects(() => prepareRawRetentionDir(notDirectory), /not a directory/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("raw retention refuses links, junctions, and real paths inside the repository or report directory", async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "tavola-eval-links-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const linkType = process.platform === "win32" ? "junction" : "dir";
  const repoJunction = path.join(temp, "repo-junction");
  try {
    await symlink(path.join(REPO_ROOT, "src"), repoJunction, linkType);
  } catch (error) {
    t.skip(`could not create a directory link on this machine: ${error?.code ?? error}`);
    return;
  }
  await assert.rejects(
    () => prepareRawRetentionDir(repoJunction, [], { repoRoot: REPO_ROOT }),
    /symbolic link or junction/,
  );
  const childThroughJunction = path.join(repoJunction, "raw-retention-child");
  await assert.rejects(
    () => prepareRawRetentionDir(childThroughJunction, [], { repoRoot: REPO_ROOT }),
    /outside the repository directory/,
  );
  await assert.rejects(() => lstat(path.join(REPO_ROOT, "src", "raw-retention-child")), /ENOENT/);

  const realOut = path.join(temp, "real-out");
  await mkdir(realOut);
  const outAlias = path.join(temp, "out-alias");
  await symlink(realOut, outAlias, linkType);
  const rawThroughOutAlias = path.join(outAlias, "run");
  await assert.rejects(
    () =>
      prepareRawRetentionDir(rawThroughOutAlias, [], {
        repoRoot: path.join(temp, "unrelated-repo"),
        outDir: realOut,
      }),
    /outside the --out report directory/,
  );
  await assert.rejects(() => lstat(path.join(realOut, "run")), /ENOENT/);
});

test("raw retention warns once when a finished probe view has no raw responses", () => {
  assert.equal(
    shouldWarnMissingRawResponses(true, {
      status: "succeeded",
      rawResponses: null,
      rawResponsesMissing: true,
    }),
    true,
  );
  assert.equal(shouldWarnMissingRawResponses(true, { status: "failed", rawResponsesMissing: true }), true);
  // A cancelled probe with no view has rawResponses null but must not warn.
  assert.equal(
    shouldWarnMissingRawResponses(true, {
      status: "cancelled",
      rawResponses: null,
      rawResponsesMissing: false,
    }),
    false,
  );
  assert.equal(
    shouldWarnMissingRawResponses(true, {
      status: "succeeded",
      rawResponses: { first: null, repair: null, truncated: { first: false, repair: false } },
    }),
    false,
  );
  assert.equal(shouldWarnMissingRawResponses(false, { status: "succeeded", rawResponses: null }), false);
  assert.match(RAW_RESPONSES_MISSING_WARNING, /^Warning: /u);
});

test("retain-raw arguments refuse filesystem roots and ancestors of the repository or report directory", async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "tavola-eval-guards-"));
  t.after(() => rm(temp, { recursive: true, force: true }));

  const root = path.parse(REPO_ROOT).root;
  assert.throws(
    () => parseEvaluateArgs(["--connection", CONNECTION, "--retain-raw", root], {}, { cwd: temp }),
    /filesystem root/,
  );
  await assert.rejects(() => prepareRawRetentionDir(root, [], { repoRoot: REPO_ROOT }), /filesystem root/);

  const repoParent = path.dirname(REPO_ROOT);
  assert.throws(
    () => parseEvaluateArgs(["--connection", CONNECTION, "--retain-raw", repoParent], {}, { cwd: temp }),
    /outside the repository directory/,
  );
  await assert.rejects(
    () => prepareRawRetentionDir(repoParent, [], { repoRoot: REPO_ROOT }),
    /outside the repository directory/,
  );

  assert.throws(
    () =>
      parseEvaluateArgs(
        ["--connection", CONNECTION, "--out", "reports", "--retain-raw", "."],
        {},
        { cwd: temp },
      ),
    /outside the --out report directory/,
  );
  await assert.rejects(
    () => prepareRawRetentionDir(temp, [], { outDir: path.join(temp, "reports") }),
    /outside the --out report directory/,
  );
});

test("retain-raw arguments refuse UNC and device paths on Windows", async (t) => {
  if (process.platform !== "win32") {
    t.skip("UNC and device path refusal applies on Windows only");
    return;
  }
  const temp = await mkdtemp(path.join(os.tmpdir(), "tavola-eval-unc-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const uncPaths = [
    "\\\\server\\share\\raw",
    "\\\\?\\UNC\\server\\share\\raw",
    "\\\\?\\C:\\raw",
    "\\\\.\\C:\\raw",
  ];
  for (const unc of uncPaths) {
    assert.throws(
      () => parseEvaluateArgs(["--connection", CONNECTION, "--retain-raw", unc], {}, { cwd: temp }),
      /UNC or device path/,
      unc,
    );
    await assert.rejects(
      () => prepareRawRetentionDir(unc, [], { repoRoot: REPO_ROOT }),
      /UNC or device path/,
      unc,
    );
  }
});

test("raw retention uses restricted permissions on POSIX", async (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX file modes are not enforced on Windows");
    return;
  }
  const temp = await mkdtemp(path.join(os.tmpdir(), "tavola-eval-modes-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const target = path.join(temp, "raw");
  const names = rawProbeFileNames(1);
  const prepared = await prepareRawRetentionDir(target, [names.first, names.repair]);
  const entry = await writeRawRetentionProbe(prepared, {
    index: 1,
    promptId: "p01-opening-narration",
    mode: "opening",
    raw: { first: "FIRST", repair: "REPAIR" },
  });
  await writeRawRetentionIndex(prepared, [entry]);
  assert.equal((await stat(prepared)).mode & 0o777, 0o700);
  for (const name of [names.first, names.repair, "index.json"]) {
    assert.equal((await stat(path.join(prepared, name))).mode & 0o777, 0o600, name);
  }
});

test("raw retention writes index.json with a temporary file and rename", async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "tavola-eval-index-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const target = path.join(temp, "raw");
  const names = rawProbeFileNames(1);
  const prepared = await prepareRawRetentionDir(target, [names.first, names.repair]);
  const first = await writeRawRetentionProbe(prepared, {
    index: 1,
    promptId: "p01",
    mode: "opening",
    raw: { first: "ONE", repair: null },
  });
  await writeRawRetentionIndex(prepared, [first]);
  const firstIndex = await stat(path.join(prepared, "index.json"));
  const second = await writeRawRetentionProbe(prepared, {
    index: 2,
    promptId: "p02",
    mode: "turn",
    raw: { first: "TWO", repair: null },
  });
  await writeRawRetentionIndex(prepared, [first, second]);
  const index = JSON.parse(await readFile(path.join(prepared, "index.json"), "utf8"));
  assert.equal(index.probes.length, 2);
  assert.equal(index.probes[1].promptId, "p02");
  const entries = await readdir(prepared);
  assert.deepEqual(
    entries.filter((name) => name.startsWith(".index-") && name.endsWith(".tmp")),
    [],
  );
  assert.deepEqual(entries.sort(), ["index.json", "probe-01-first.txt", "probe-02-first.txt"]);
  if (process.platform !== "win32") {
    const secondIndex = await stat(path.join(prepared, "index.json"));
    assert.notEqual(secondIndex.ino, firstIndex.ino);
  }
});

test("raw retention cleans up the temporary index file when rename fails", async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "tavola-eval-index-rename-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const target = path.join(temp, "raw");
  const names = rawProbeFileNames(1);
  const prepared = await prepareRawRetentionDir(target, [names.first, names.repair]);
  const first = await writeRawRetentionProbe(prepared, {
    index: 1,
    promptId: "p01",
    mode: "opening",
    raw: { first: "PROBE_ONE", repair: null },
  });
  await writeRawRetentionIndex(prepared, [first]);
  const indexPath = path.join(prepared, "index.json");
  const indexBefore = await readFile(indexPath, "utf8");
  const second = await writeRawRetentionProbe(prepared, {
    index: 2,
    promptId: "p02",
    mode: "turn",
    raw: { first: "PROBE_TWO", repair: null },
  });
  let tempBeforeRename = [];
  await assert.rejects(
    () =>
      writeRawRetentionIndex(prepared, [first, second], {
        rename: async () => {
          tempBeforeRename = (await readdir(prepared)).filter(
            (name) => name.startsWith(".index-") && name.endsWith(".tmp"),
          );
          throw Object.assign(new Error("injected rename failure"), { code: "EACCES" });
        },
      }),
    /injected rename failure/,
  );
  // The rename branch ran with a temp file present, then removed it.
  assert.equal(tempBeforeRename.length, 1);
  const entries = await readdir(prepared);
  assert.deepEqual(
    entries.filter((name) => name.startsWith(".index-") && name.endsWith(".tmp")),
    [],
  );
  assert.deepEqual(entries.sort(), ["index.json", "probe-01-first.txt", "probe-02-first.txt"]);
  assert.equal(await readFile(indexPath, "utf8"), indexBefore);
  assert.equal(await readFile(path.join(prepared, "probe-01-first.txt"), "utf8"), "PROBE_ONE");
  assert.equal(await readFile(path.join(prepared, "probe-02-first.txt"), "utf8"), "PROBE_TWO");
});

test("raw retention retries a transient index rename failure", async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "tavola-eval-index-retry-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const names = rawProbeFileNames(1);
  const prepared = await prepareRawRetentionDir(path.join(temp, "raw"), [names.first, names.repair]);
  const first = await writeRawRetentionProbe(prepared, {
    index: 1,
    promptId: "p01",
    mode: "opening",
    raw: { first: "PROBE_ONE", repair: null },
  });
  let calls = 0;
  await writeRawRetentionIndex(prepared, [first], {
    rename: async (from, to) => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error("busy"), { code: "EBUSY" });
      await rename(from, to);
    },
  });
  assert.equal(calls, 2);
  const entries = (await readdir(prepared)).sort();
  assert.deepEqual(entries, ["index.json", "probe-01-first.txt"]);
  assert.equal(JSON.parse(await readFile(path.join(prepared, "index.json"), "utf8")).probes.length, 1);
});

test("raw retention refuses an index.json file not created by this run", async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "tavola-eval-existing-index-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const target = path.join(temp, "raw");
  const prepared = await prepareRawRetentionDir(target, []);
  await writeFile(path.join(prepared, "index.json"), "EXISTING", "utf8");
  await assert.rejects(() => writeRawRetentionIndex(prepared, []), /this run did not create/);
  assert.equal(await readFile(path.join(prepared, "index.json"), "utf8"), "EXISTING");
  assert.deepEqual(await readdir(prepared), ["index.json"]);
});

test("raw retention refuses a symlink index.json placed after preflight", async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "tavola-eval-index-link-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const target = path.join(temp, "raw");
  const prepared = await prepareRawRetentionDir(target, []);
  await writeRawRetentionIndex(prepared, []);
  const targetFile = path.join(temp, "keep.txt");
  await writeFile(targetFile, "KEEP", "utf8");
  const indexPath = path.join(prepared, "index.json");
  await rm(indexPath);
  try {
    await symlink(targetFile, indexPath, "file");
  } catch (error) {
    t.skip(`could not create a file symlink on this machine: ${error?.code ?? error}`);
    return;
  }
  await assert.rejects(() => writeRawRetentionIndex(prepared, []), /this run did not create/);
  assert.equal(await readFile(targetFile, "utf8"), "KEEP");
  assert.equal((await lstat(indexPath)).isSymbolicLink(), true);
  assert.deepEqual(await readdir(prepared), ["index.json"]);
});

test("raw retention writes no probe files when raw responses are missing", async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "tavola-eval-missing-raw-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const target = path.join(temp, "raw");
  const names = rawProbeFileNames(1);
  const prepared = await prepareRawRetentionDir(target, [names.first, names.repair]);
  const entry = await writeRawRetentionProbe(prepared, {
    index: 1,
    promptId: "p01-opening-narration",
    mode: "opening",
  });
  await writeRawRetentionIndex(prepared, [entry]);
  assert.deepEqual(await readdir(prepared), ["index.json"]);
  assert.deepEqual(entry.files, { first: null, repair: null });
  assert.deepEqual(entry.bytes, { first: null, repair: null });
  const index = JSON.parse(await readFile(path.join(prepared, "index.json"), "utf8"));
  assert.deepEqual(index.probes[0].files, { first: null, repair: null });
});

test("raw retention refuses a directory link to a directory outside the repository", async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "tavola-eval-outside-link-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const outside = path.join(temp, "outside");
  await mkdir(outside);
  const link = path.join(temp, "outside-link");
  const linkType = process.platform === "win32" ? "junction" : "dir";
  try {
    await symlink(outside, link, linkType);
  } catch (error) {
    t.skip(`could not create a directory link on this machine: ${error?.code ?? error}`);
    return;
  }
  await assert.rejects(
    () => prepareRawRetentionDir(link, [], { repoRoot: REPO_ROOT }),
    /symbolic link or junction/,
  );
  await assert.rejects(() => lstat(path.join(outside, "raw-child")), /ENOENT/);
});

test("growth output guard refuses paths inside the repository", async (t) => {
  await assert.rejects(
    () => assertOutputOutsideRepository(path.join(REPO_ROOT, "growth.json")),
    /outside the repository directory/,
  );
  await assert.rejects(
    () => assertOutputOutsideRepository(path.join(REPO_ROOT, "nested", "growth.json")),
    /outside the repository directory/,
  );
  if (process.platform === "win32") {
    await assert.rejects(
      () => assertOutputOutsideRepository(path.join(REPO_ROOT.toUpperCase(), "growth.json")),
      /outside the repository directory/,
    );
  }
  const temp = await mkdtemp(path.join(os.tmpdir(), "tavola-growth-guard-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const allowed = await assertOutputOutsideRepository(path.join(temp, "growth.json"));
  assert.equal(allowed, path.resolve(temp, "growth.json"));

  const link = path.join(temp, "repo-link");
  const linkType = process.platform === "win32" ? "junction" : "dir";
  try {
    await symlink(REPO_ROOT, link, linkType);
  } catch (error) {
    t.diagnostic(`could not create a directory link on this machine: ${error?.code ?? error}`);
    return;
  }
  await assert.rejects(
    () => assertOutputOutsideRepository(path.join(link, "growth.json")),
    /outside the repository directory/,
  );
});

test("public report records only the raw retention flag and no raw text or path", () => {
  const outcome = fixtureOutcome({
    rawResponses: { first: "RAW_FIRST_SECRET", repair: "RAW_REPAIR_SECRET" },
  });
  const entry = buildPromptReportEntry(
    { id: "p01-opening-narration", category: "a", mode: "opening" },
    outcome,
  );
  const report = buildSingleReport(entry, {
    rawRetentionEnabled: true,
    retainRaw: "/private/raw-directory",
    rawDir: "/private/raw-directory",
  });
  const reportText = JSON.stringify(report);
  const markdown = renderReportMarkdown(report);
  for (const secret of ["RAW_FIRST_SECRET", "RAW_REPAIR_SECRET", "/private/raw-directory"]) {
    assert.equal(reportText.includes(secret), false, `report contains ${secret}`);
    assert.equal(markdown.includes(secret), false, `markdown contains ${secret}`);
  }
  assert.equal(report.rawRetentionEnabled, true);
  assert.ok(markdown.includes("Raw retention enabled: yes"));

  const reportWithoutRaw = buildSingleReport(entry);
  assert.equal(Object.hasOwn(reportWithoutRaw, "rawRetentionEnabled"), false);
  assert.equal(JSON.stringify(reportWithoutRaw).includes("RAW_FIRST_SECRET"), false);
});
