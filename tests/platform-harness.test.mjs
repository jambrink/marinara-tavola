import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  checkRequiredAssertions,
  createAssertionRecorder,
  formatRequired,
  loadRequiredAssertions,
} from "../scripts/platform/harness/assertions.mjs";
import {
  buildArtifactManifest,
  discoverEvidenceFiles,
  ensureFreshEvidenceDir,
  writeArtifactManifest,
  writeJsonAtomic,
} from "../scripts/platform/harness/evidence.mjs";
import { createBrowserRegistry, createPageTails } from "../scripts/platform/harness/failure.mjs";
import {
  buildLaneChildEnv,
  DEFAULT_LANE_COUNT,
  lanePortRange,
  mergeLaneResults,
  parseLaneCredentials,
  partitionStepsIntoLanes,
  REGISTERED_PORT_MAX,
  REGISTERED_PORT_MIN,
} from "../scripts/platform/harness/lanes.mjs";
import { boundedJoin, createProgress, createStepWatchdog } from "../scripts/platform/harness/progress.mjs";
import {
  parsePlatformTier,
  parseRequestedStepIds,
  resolveStepSelection,
  resolveTierSteps,
} from "../scripts/platform/harness/steps.mjs";
import {
  phoneBarGeometryProblems,
  restoreTavolaSettings,
  snapshotTavolaSettings,
  waitingBlockAboveFade,
} from "../scripts/platform/flows/shared.mjs";
import { summaryMarkdown } from "../scripts/platform/harness/summary.mjs";

// --- Assertion recorder ---

test("recorder records pass, fail, and justified not_applicable", () => {
  const recorder = createAssertionRecorder();
  recorder.record("a.pass", "pass");
  recorder.record("a.fail", "fail", "expected 1 got 2");
  recorder.record("a.na", "not_applicable", "feature flag off in this run");
  const results = recorder.results();
  assert.equal(results.length, 3);
  assert.deepEqual(results[0], { id: "a.pass", outcome: "pass" });
  assert.deepEqual(results[1], { id: "a.fail", outcome: "fail", detail: "expected 1 got 2" });
  assert.deepEqual(results[2], {
    id: "a.na",
    outcome: "not_applicable",
    detail: "feature flag off in this run",
  });
});

test("recorder rejects unknown outcomes and unjustified not_applicable", () => {
  const recorder = createAssertionRecorder();
  assert.throws(() => recorder.record("a", "maybe"), /Unknown assertion outcome/u);
  assert.throws(() => recorder.record("a", "not_applicable"), /needs a written justification/u);
  assert.throws(() => recorder.record("a", "not_applicable", "  "), /needs a written justification/u);
  assert.throws(() => recorder.record("", "pass"), /non-empty string/u);
});

test("recorder results are copies, not live references", () => {
  const recorder = createAssertionRecorder();
  recorder.record("a", "pass");
  const first = recorder.results();
  recorder.record("b", "pass");
  assert.equal(first.length, 1);
  assert.equal(recorder.results().length, 2);
});

// --- Manifest loading ---

test("loadRequiredAssertions returns null for a flow with no manifest", async () => {
  const manifest = await loadRequiredAssertions("no_such_flow_xyz");
  assert.equal(manifest, null);
});

test("loadRequiredAssertions loads all checked-in manifests", async () => {
  const flows = [
    "catalog",
    "install",
    "setup",
    "story",
    "history",
    "backup",
    "beta9",
    "finite_story",
    "reader_return",
    "responsive",
    "fast_smoke",
    "fast_layout",
    "fast_reader",
  ];
  for (const flow of flows) {
    const manifest = await loadRequiredAssertions(flow);
    assert.ok(manifest, `manifest for ${flow}`);
    assert.equal(manifest.flow, flow);
    assert.ok(manifest.required.length > 0, `${flow} has required IDs`);
  }
});

// --- Required-assertion checking ---

const MANIFEST = {
  flow: "test",
  required: ["a", "b", "c"],
  allowNotApplicable: new Set(["c"]),
};

test("checkRequiredAssertions passes when every required ID recorded pass", () => {
  const check = checkRequiredAssertions(MANIFEST, [
    { id: "a", outcome: "pass" },
    { id: "b", outcome: "pass" },
    { id: "c", outcome: "pass" },
  ]);
  assert.equal(check.ok, true);
  assert.equal(check.required, 3);
  assert.equal(check.passed, 3);
  assert.deepEqual(check.missing, []);
  assert.deepEqual(check.failed, []);
});

test("checkRequiredAssertions fails when a required ID is missing", () => {
  const check = checkRequiredAssertions(MANIFEST, [
    { id: "a", outcome: "pass" },
    { id: "b", outcome: "pass" },
  ]);
  assert.equal(check.ok, false);
  assert.deepEqual(check.missing, ["c"]);
  assert.equal(check.passed, 2);
});

test("checkRequiredAssertions fails when a required assertion recorded fail", () => {
  const check = checkRequiredAssertions(MANIFEST, [
    { id: "a", outcome: "pass" },
    { id: "b", outcome: "fail", detail: "boom" },
    { id: "c", outcome: "pass" },
  ]);
  assert.equal(check.ok, false);
  assert.deepEqual(check.failed, ["b"]);
});

test("checkRequiredAssertions fails on disallowed not_applicable", () => {
  const check = checkRequiredAssertions(MANIFEST, [
    { id: "a", outcome: "not_applicable", detail: "skip" },
    { id: "b", outcome: "pass" },
    { id: "c", outcome: "pass" },
  ]);
  assert.equal(check.ok, false);
  assert.deepEqual(check.disallowedNotApplicable, ["a"]);
  assert.deepEqual(check.notApplicable, ["a"]);
});

test("checkRequiredAssertions allows not_applicable when the manifest allows it", () => {
  const check = checkRequiredAssertions(MANIFEST, [
    { id: "a", outcome: "pass" },
    { id: "b", outcome: "pass" },
    { id: "c", outcome: "not_applicable", detail: "justified" },
  ]);
  assert.equal(check.ok, true);
  assert.deepEqual(check.notApplicable, ["c"]);
  assert.deepEqual(check.disallowedNotApplicable, []);
  assert.equal(check.passed, 2);
});

test("checkRequiredAssertions reports extra recorded IDs without failing", () => {
  const check = checkRequiredAssertions(MANIFEST, [
    { id: "a", outcome: "pass" },
    { id: "b", outcome: "pass" },
    { id: "c", outcome: "pass" },
    { id: "extra", outcome: "pass" },
  ]);
  assert.equal(check.ok, true);
  assert.deepEqual(check.extra, ["extra"]);
});

test("formatRequired renders N/N for declared and 'not declared' otherwise", () => {
  assert.equal(formatRequired({ declared: true, passed: 3, required: 3 }), "3/3");
  assert.equal(formatRequired({ declared: true, passed: 2, required: 3 }), "2/3");
  assert.equal(formatRequired({ declared: false }), "not declared");
  assert.equal(formatRequired(null), "not declared");
});

// --- Stack-safe progress ---

test("progress prints START, PASS with duration and required, and FAIL", () => {
  const lines = [];
  const progress = createProgress({ log: (line) => lines.push(line), sanitize: (s) => String(s) });
  progress.start("step catalog");
  progress.setWait("waiting for catalog");
  progress.pass("step catalog", { durationMs: 1500, required: "10/10" });
  progress.start("step install");
  progress.fail("step install", new Error("boom\nstack line"), { durationMs: 250 });
  progress.stop();
  assert.deepEqual(lines, [
    "START step catalog",
    "PASS step catalog (1.5s) required: 10/10",
    "START step install",
    "FAIL step install (0.3s) : boom",
  ]);
});

test("progress fail prints only the first line of a multi-line error", () => {
  const lines = [];
  const progress = createProgress({ log: (line) => lines.push(line) });
  progress.start("step x");
  progress.fail("step x", new Error("first line\nsecond line\nthird line"));
  assert.equal(lines.at(-1), "FAIL step x : first line");
});

test("progress sanitizes labels through the provided sanitize function", () => {
  const lines = [];
  const progress = createProgress({
    log: (line) => lines.push(line),
    sanitize: (s) => String(s).replaceAll("C:/secret", "<path>"),
  });
  progress.start("step C:/secret/run");
  progress.pass("step C:/secret/run");
  assert.deepEqual(lines, ["START step <path>/run", "PASS step <path>/run"]);
});

test("progress is stack-safe: nested phase restores parent label and wait", () => {
  const lines = [];
  const progress = createProgress({ log: (line) => lines.push(line), sanitize: (s) => String(s) });
  progress.start("step outer");
  progress.setWait("outer wait");
  assert.equal(progress.currentLabel(), "step outer");
  assert.equal(progress.currentWait(), "outer wait");

  progress.start("phase outer/inner");
  progress.setWait("inner wait");
  assert.equal(progress.currentLabel(), "phase outer/inner");
  assert.equal(progress.currentWait(), "inner wait");

  // Phase passes: parent scope is restored.
  progress.pass("phase outer/inner", { durationMs: 100 });
  assert.equal(progress.currentLabel(), "step outer");
  assert.equal(progress.currentWait(), "outer wait");

  // Step passes: no active scope remains.
  progress.pass("step outer", { durationMs: 200 });
  assert.equal(progress.currentLabel(), null);
  assert.equal(progress.currentWait(), null);

  assert.deepEqual(lines, [
    "START step outer",
    "START phase outer/inner",
    "PASS phase outer/inner (0.1s)",
    "PASS step outer (0.2s)",
  ]);
});

test("progress is stack-safe: phase failure restores parent for subsequent work", () => {
  const progress = createProgress({ log: () => undefined, sanitize: (s) => String(s) });
  progress.start("step outer");
  progress.setWait("outer wait");
  progress.start("phase outer/inner");
  progress.setWait("inner wait");
  progress.fail("phase outer/inner", new Error("phase boom"));
  // After phase failure, the parent step scope is still active.
  assert.equal(progress.currentLabel(), "step outer");
  assert.equal(progress.currentWait(), "outer wait");
  // The step can continue and eventually pass or fail on its own.
  progress.pass("step outer", { durationMs: 500 });
  assert.equal(progress.currentLabel(), null);
});

test("progress activeScopes returns the full stack with waits and elapsed", () => {
  const progress = createProgress({ log: () => undefined, sanitize: (s) => String(s) });
  progress.start("step outer");
  progress.setWait("outer wait");
  progress.start("phase outer/inner");
  progress.setWait("inner wait");
  const scopes = progress.activeScopes();
  assert.equal(scopes.length, 2);
  assert.equal(scopes[0].label, "step outer");
  assert.equal(scopes[0].waitLabel, "outer wait");
  assert.equal(scopes[1].label, "phase outer/inner");
  assert.equal(scopes[1].waitLabel, "inner wait");
  assert.ok(scopes[0].elapsedMs >= 0);
  assert.ok(scopes[1].elapsedMs >= 0);
});

test("progress stop clears all scopes", () => {
  const progress = createProgress({ log: () => undefined, sanitize: (s) => String(s) });
  progress.start("step a");
  progress.start("phase a/b");
  progress.stop();
  assert.equal(progress.currentLabel(), null);
  assert.equal(progress.activeScopes().length, 0);
});

// --- Watchdog with cooperative settlement ---

test("createStepWatchdog rejects when the budget expires and calls onTimeout", async () => {
  let timeoutCalled = false;
  const watchdog = createStepWatchdog({
    timeoutMs: 50,
    label: "step slow",
    onTimeout: () => {
      timeoutCalled = true;
    },
  });
  assert.ok(watchdog.promise);
  await assert.rejects(watchdog.promise, /Watchdog/u);
  assert.equal(watchdog.fired, true);
  assert.equal(timeoutCalled, true);
});

test("createStepWatchdog cancel prevents the timeout", async () => {
  const watchdog = createStepWatchdog({ timeoutMs: 5000, label: "step fast" });
  watchdog.cancel();
  assert.equal(watchdog.fired, false);
  // The promise never settles; that is expected after cancel.
});

test("createStepWatchdog with non-positive timeout returns null promise", () => {
  const watchdog = createStepWatchdog({ timeoutMs: 0, label: "step x" });
  assert.equal(watchdog.promise, null);
  assert.equal(watchdog.fired, false);
});

test("boundedJoin returns settled when the promise resolves in time", async () => {
  const result = await boundedJoin(Promise.resolve("ok"), 1000);
  assert.equal(result, "settled");
});

test("boundedJoin returns settled when the promise rejects in time", async () => {
  const result = await boundedJoin(Promise.reject(new Error("boom")), 1000);
  assert.equal(result, "settled");
});

test("boundedJoin returns timeout when the promise is still pending", async () => {
  const neverSettles = new Promise(() => {});
  const result = await boundedJoin(neverSettles, 50);
  assert.equal(result, "timeout");
});

// --- Fresh evidence directory (always refuses non-empty) ---

test("ensureFreshEvidenceDir creates a missing directory", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "tavola-harness-test-"));
  try {
    const target = path.join(base, "evidence");
    const result = await ensureFreshEvidenceDir(target);
    assert.equal(result.created, true);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("ensureFreshEvidenceDir refuses any non-empty directory", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "tavola-harness-test-"));
  try {
    const target = path.join(base, "evidence");
    await mkdir(target, { recursive: true });
    await writeFile(path.join(target, "stale.png"), "stale");
    await assert.rejects(ensureFreshEvidenceDir(target), /is not empty/u);
    // The stale file is untouched; the runner never deletes existing evidence.
    const { readFile } = await import("node:fs/promises");
    assert.equal(await readFile(path.join(target, "stale.png"), "utf8"), "stale");
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("ensureFreshEvidenceDir accepts an empty directory", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "tavola-harness-test-"));
  try {
    const target = path.join(base, "evidence");
    await mkdir(target, { recursive: true });
    const result = await ensureFreshEvidenceDir(target);
    assert.equal(result.created, false);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

// --- Evidence discovery and atomic manifest ---

test("discoverEvidenceFiles finds nested files with sizes and hashes", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "tavola-harness-test-"));
  try {
    await mkdir(path.join(base, "nested", "deep"), { recursive: true });
    await writeFile(path.join(base, "a.json"), "{}");
    await writeFile(path.join(base, "nested", "b.png"), "png-bytes");
    await writeFile(path.join(base, "nested", "deep", "c.txt"), "deep");
    const files = await discoverEvidenceFiles(base);
    assert.deepEqual(
      files.map((entry) => entry.path),
      ["a.json", "nested/b.png", "nested/deep/c.txt"],
    );
    for (const entry of files) {
      assert.equal(entry.kind, "file");
      assert.ok(entry.size > 0);
      assert.match(entry.sha256, /^[0-9a-f]{64}$/u);
    }
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("discoverEvidenceFiles records symlinks without following them", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "tavola-harness-test-"));
  const outside = await mkdtemp(path.join(os.tmpdir(), "tavola-harness-outside-"));
  try {
    await writeFile(path.join(outside, "secret.txt"), "outside");
    await writeFile(path.join(base, "real.txt"), "real");
    await symlink(path.join(outside, "secret.txt"), path.join(base, "link.txt"));
    const files = await discoverEvidenceFiles(base);
    const link = files.find((entry) => entry.path === "link.txt");
    assert.ok(link);
    assert.equal(link.kind, "symlink");
    assert.equal(link.sha256, null);
    assert.ok(!files.some((entry) => entry.path.includes("secret.txt")));
  } finally {
    await rm(base, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("writeJsonAtomic writes via temp-then-rename leaving no temp file", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "tavola-harness-test-"));
  try {
    const target = path.join(base, "results.json");
    await writeJsonAtomic(target, { hello: "world" });
    const { readFile, readdir } = await import("node:fs/promises");
    const content = JSON.parse(await readFile(target, "utf8"));
    assert.deepEqual(content, { hello: "world" });
    const entries = await readdir(base);
    assert.deepEqual(entries, ["results.json"]);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("buildArtifactManifest excludes itself and sums sizes", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "tavola-harness-test-"));
  try {
    await writeFile(path.join(base, "platform-results.json"), "{}");
    await writeFile(path.join(base, "platform-artifacts.json"), "{}");
    await mkdir(path.join(base, "shots"));
    await writeFile(path.join(base, "shots", "a.png"), "1234");
    const manifest = await buildArtifactManifest(base, {
      generatedAt: "2026-01-01T00:00:00.000Z",
      status: "passed",
    });
    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.status, "passed");
    assert.equal(manifest.fileCount, 2);
    assert.ok(!manifest.files.some((entry) => entry.path === "platform-artifacts.json"));
    assert.ok(manifest.files.some((entry) => entry.path === "shots/a.png" && entry.size === 4));
    assert.equal(
      manifest.totalBytes,
      manifest.files.reduce((sum, entry) => sum + entry.size, 0),
    );
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("writeArtifactManifest writes platform-artifacts.json atomically", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "tavola-harness-test-"));
  try {
    await writeFile(path.join(base, "x.txt"), "x");
    const manifest = await buildArtifactManifest(base, {
      generatedAt: "2026-01-01T00:00:00.000Z",
      status: "failed",
    });
    const target = await writeArtifactManifest(base, manifest);
    assert.equal(path.basename(target), "platform-artifacts.json");
    const { readFile, readdir } = await import("node:fs/promises");
    const written = JSON.parse(await readFile(target, "utf8"));
    assert.equal(written.status, "failed");
    const entries = await readdir(base);
    assert.ok(!entries.some((name) => name.endsWith(".tmp")));
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("manifest written last matches the final state of every other file", async () => {
  // The runner writes the artifact manifest after all other evidence files are
  // final. This test proves that ordering produces a manifest whose sizes and
  // hashes match the files on disk, and that rebuilding after a later mutation
  // picks up the new state (the property the runner relies on when it writes
  // the manifest last).
  const base = await mkdtemp(path.join(os.tmpdir(), "tavola-harness-test-"));
  const { readFile } = await import("node:fs/promises");
  const { createHash } = await import("node:crypto");
  try {
    await writeFile(path.join(base, "platform-results.json"), '{"status":"passed"}');
    await writeFile(path.join(base, "platform-summary.md"), "# summary\n");
    await writeFile(path.join(base, "shot.png"), "png-bytes");

    // Write the manifest last, after every other file is final.
    const manifest = await buildArtifactManifest(base, {
      generatedAt: "2026-01-01T00:00:00.000Z",
      status: "passed",
      tier: "fast",
    });
    await writeArtifactManifest(base, manifest);

    // Every recorded hash matches the actual file on disk.
    const written = JSON.parse(await readFile(path.join(base, "platform-artifacts.json"), "utf8"));
    for (const entry of written.files) {
      const data = await readFile(path.join(base, entry.path));
      assert.equal(entry.size, data.length, `size for ${entry.path}`);
      assert.equal(entry.sha256, createHash("sha256").update(data).digest("hex"), `sha256 for ${entry.path}`);
    }

    // If a later mutation changes a file, rebuilding the manifest picks up the
    // new hash. The runner avoids stale hashes by writing the manifest last.
    await writeFile(path.join(base, "platform-results.json"), '{"status":"failed"}');
    const rebuilt = await buildArtifactManifest(base, {
      generatedAt: "2026-01-01T00:00:01.000Z",
      status: "failed",
      tier: "fast",
    });
    const resultsEntry = rebuilt.files.find((entry) => entry.path === "platform-results.json");
    const mutated = await readFile(path.join(base, "platform-results.json"));
    assert.equal(
      resultsEntry.sha256,
      createHash("sha256").update(mutated).digest("hex"),
      "rebuilt manifest picks up the mutated results hash",
    );
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

// --- Browser registry ---

test("browser registry registers entries with tails", () => {
  const registry = createBrowserRegistry();
  const fakePage = { on: () => {} };
  const fakeContext = { tracing: { start: async () => {}, stop: async () => {} }, close: async () => {} };
  const entry = registry.register(fakeContext, fakePage, "test-context");
  assert.equal(entry.label, "test-context");
  assert.ok(entry.tails);
  assert.deepEqual(entry.tails.console, []);
  assert.deepEqual(entry.tails.requests, []);
  assert.equal(entry.tracingStarted, false);
  assert.equal(registry.entries().length, 1);
});

test("browser registry startTracing is idempotent", async () => {
  const registry = createBrowserRegistry();
  let startCount = 0;
  const fakeContext = {
    tracing: {
      start: async () => {
        startCount += 1;
      },
      stop: async () => {},
    },
    close: async () => {},
  };
  const entry = registry.register(fakeContext, null, "ctx");
  await registry.startTracing(entry);
  await registry.startTracing(entry);
  assert.equal(startCount, 1);
  assert.equal(entry.tracingStarted, true);
});

test("browser registry saveTraces uses unique counter-based names", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "tavola-harness-test-"));
  try {
    const registry = createBrowserRegistry();
    const savedPaths = [];
    const makeContext = () => ({
      tracing: {
        start: async () => {},
        stop: async ({ path: savePath }) => {
          savedPaths.push(savePath);
        },
      },
      close: async () => {},
    });
    const e1 = registry.register(makeContext(), null, "a");
    const e2 = registry.register(makeContext(), null, "b");
    await registry.startTracing(e1);
    await registry.startTracing(e2);
    const saved = await registry.saveTraces(base, "step test");
    assert.equal(saved.length, 2);
    assert.notEqual(saved[0], saved[1]);
    assert.ok(saved[0].includes("trace-step-test-1"));
    assert.ok(saved[1].includes("trace-step-test-2"));
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("browser registry discardTraces stops without saving", async () => {
  const registry = createBrowserRegistry();
  let stopCount = 0;
  let savedPath = null;
  const fakeContext = {
    tracing: {
      start: async () => {},
      stop: async (options) => {
        stopCount += 1;
        savedPath = options?.path ?? null;
      },
    },
    close: async () => {},
  };
  const entry = registry.register(fakeContext, null, "ctx");
  await registry.startTracing(entry);
  await registry.discardTraces();
  assert.equal(stopCount, 1);
  assert.equal(savedPath, null);
  assert.equal(entry.tracingStarted, false);
});

test("createPageTails returns empty bounded arrays", () => {
  const tails = createPageTails();
  assert.deepEqual(tails.console, []);
  assert.deepEqual(tails.requests, []);
});

// --- Summary generation ---

function baseResults() {
  return {
    schemaVersion: 1,
    generatedAt: "2026-01-01T00:00:00.000Z",
    status: "passed",
    engine: { commit: "abc123", version: "2.5.4", capabilityApi: { major: 1, minor: 869 } },
    tavola: { version: "0.4.1", artifactSha256: "deadbeef", artifactBytes: 12345 },
    preparation: { durationMs: 5000, engineStartupMs: 3000 },
    steps: [],
    cleanup: { engineStopped: true, healthUnreachable: true },
    evidenceFiles: ["platform-results.json", "platform-summary.md"],
  };
}

test("summary reports required N/N from assertion records", () => {
  const results = baseResults();
  results.steps.push({
    id: "catalog",
    title: "Catalog step",
    status: "passed",
    durationMs: 120,
    assertions: {
      declared: true,
      ok: true,
      required: 10,
      passed: 10,
      missing: [],
      failed: [],
      notApplicable: [],
      disallowedNotApplicable: [],
      extra: [],
    },
    phases: [],
  });
  const md = summaryMarkdown(results);
  assert.match(md, /Required assertions: 10\/10/u);
  assert.match(md, /Status: passed/u);
  assert.match(md, /Engine commit: abc123/u);
  assert.match(md, /Capability API: 1\.869/u);
});

test("summary reports missing manifest as a failure, not 'not declared'", () => {
  const results = baseResults();
  results.status = "failed";
  results.steps.push({
    id: "setup",
    title: "Setup step",
    status: "failed",
    durationMs: 50,
    error: "Required assertion check failed",
    assertions: {
      declared: false,
      ok: false,
      required: 0,
      passed: 0,
      missing: [],
      failed: [],
      notApplicable: [],
      disallowedNotApplicable: [],
      extra: [],
      error: 'No required-assertion manifest for flow "setup".',
    },
    phases: [],
  });
  const md = summaryMarkdown(results);
  assert.match(md, /MISSING MANIFEST \(run fails\)/u);
  assert.match(md, /Manifest error: No required-assertion manifest/u);
  assert.ok(!md.includes("not declared (no checked-in manifest)"));
});

test("summary surfaces missing required IDs and disallowed not_applicable", () => {
  const results = baseResults();
  results.status = "failed";
  results.steps.push({
    id: "install",
    title: "Install step",
    status: "failed",
    durationMs: 50,
    error: "Required assertion check failed",
    assertions: {
      declared: true,
      ok: false,
      required: 3,
      passed: 1,
      missing: ["install.campaign_restored"],
      failed: [],
      notApplicable: ["install.health_ok"],
      disallowedNotApplicable: ["install.health_ok"],
      extra: [],
    },
    phases: [],
  });
  const md = summaryMarkdown(results);
  assert.match(md, /Required assertions: 1\/3/u);
  assert.match(md, /Missing required IDs: install\.campaign_restored/u);
  assert.match(md, /Disallowed not_applicable: install\.health_ok/u);
  assert.match(md, /Error: Required assertion check failed/u);
});

test("summary renders nested phase records with timings and failure evidence", () => {
  const results = baseResults();
  results.steps.push({
    id: "responsive",
    title: "Responsive step",
    status: "failed",
    durationMs: 5000,
    error: "phase cp7 failed",
    assertions: {
      declared: true,
      ok: true,
      required: 1,
      passed: 1,
      missing: [],
      failed: [],
      notApplicable: [],
      disallowedNotApplicable: [],
      extra: [],
    },
    phases: [
      { id: "bands", title: "Roll bands", status: "passed", durationMs: 1000, phases: [] },
      {
        id: "cp7",
        title: "Art proof",
        status: "failed",
        durationMs: 4000,
        error: "click intercepted",
        failureEvidence: {
          label: "phase responsive/cp7",
          activeWait: "waiting for art load",
          activeScopes: [
            { label: "step responsive", waitLabel: "Responsive step", elapsedMs: 5000 },
            { label: "phase responsive/cp7", waitLabel: "waiting for art load", elapsedMs: 4000 },
          ],
          traceFiles: ["trace-phase-responsive-cp7-1.zip"],
        },
        phases: [{ id: "cp7.setup", title: "Setup", status: "passed", durationMs: 500, phases: [] }],
      },
    ],
  });
  const md = summaryMarkdown(results);
  assert.match(md, /Phase bands: passed \(1000 ms\)/u);
  assert.match(md, /Phase cp7: failed \(4000 ms\)/u);
  assert.match(md, /Phase cp7\.setup: passed \(500 ms\)/u);
  assert.match(md, /Error: click intercepted/u);
  assert.match(md, /Active wait: waiting for art load/u);
  assert.match(md, /Scope path: step responsive > phase responsive\/cp7/u);
  assert.match(md, /trace-phase-responsive-cp7-1\.zip/u);
});

test("summary does not repeat hand-written flow summary prose", () => {
  const results = baseResults();
  results.steps.push({
    id: "catalog",
    title: "Catalog step",
    status: "passed",
    durationMs: 100,
    details: { summary: "HAND-WRITTEN CLAIM that everything passed perfectly." },
    assertions: {
      declared: true,
      ok: true,
      required: 1,
      passed: 1,
      missing: [],
      failed: [],
      notApplicable: [],
      disallowedNotApplicable: [],
      extra: [],
    },
    phases: [],
  });
  const md = summaryMarkdown(results);
  assert.ok(!md.includes("HAND-WRITTEN CLAIM"));
});

test("summary keeps environment and cleanup facts", () => {
  const results = baseResults();
  const md = summaryMarkdown(results);
  assert.match(md, /## Environment/u);
  assert.match(md, /## Cleanup/u);
  assert.match(md, /engineStopped: true/u);
  assert.match(md, /## Evidence files/u);
  assert.match(md, /platform-artifacts\.json/u);
});

// --- Step selection with prerequisite resolution ---

test("parseRequestedStepIds trims, drops empties, and keeps order", () => {
  assert.deepEqual(parseRequestedStepIds(" backup , ,history,,"), ["backup", "history"]);
  assert.deepEqual(parseRequestedStepIds(""), []);
  assert.deepEqual(parseRequestedStepIds(undefined), []);
  assert.deepEqual(parseRequestedStepIds(null), []);
});

const SELECTION_STEPS = [
  { id: "catalog", requires: [] },
  { id: "install", requires: ["catalog"] },
  { id: "setup", requires: ["catalog", "install"] },
  { id: "backup", requires: ["catalog", "install"] },
  { id: "responsive", requires: ["catalog", "install"] },
];

test("resolveStepSelection expands prerequisites exactly once in canonical order", () => {
  const resolved = resolveStepSelection(["backup"], SELECTION_STEPS);
  assert.deepEqual(
    resolved.map((step) => step.id),
    ["catalog", "install", "backup"],
  );
});

test("resolveStepSelection does not duplicate an explicitly listed prerequisite", () => {
  const resolved = resolveStepSelection(["install", "backup", "catalog"], SELECTION_STEPS);
  assert.deepEqual(
    resolved.map((step) => step.id),
    ["catalog", "install", "backup"],
  );
});

test("resolveStepSelection resolves transitive prerequisites", () => {
  const steps = [
    { id: "a", requires: [] },
    { id: "b", requires: ["a"] },
    { id: "c", requires: ["b"] },
  ];
  assert.deepEqual(
    resolveStepSelection(["c"], steps).map((step) => step.id),
    ["a", "b", "c"],
  );
});

test("resolveStepSelection keeps canonical order regardless of request order", () => {
  const resolved = resolveStepSelection(["responsive", "setup"], SELECTION_STEPS);
  assert.deepEqual(
    resolved.map((step) => step.id),
    ["catalog", "install", "setup", "responsive"],
  );
});

test("resolveStepSelection fails clearly on unknown ids", () => {
  assert.throws(
    () => resolveStepSelection(["backup", "nope"], SELECTION_STEPS),
    /Unknown platform steps: nope/u,
  );
  assert.throws(
    () => resolveStepSelection(["nope", "alsonope"], SELECTION_STEPS),
    /Unknown platform steps: nope, alsonope/u,
  );
});

// --- Tier selection ---

const TIER_STEPS = [
  { id: "catalog", requires: [], fastBase: true },
  { id: "install", requires: ["catalog"], fastBase: true },
  { id: "setup", requires: ["catalog", "install"] },
  { id: "story", requires: ["catalog", "install"] },
  { id: "fast_smoke", requires: ["catalog", "install"], fastBase: true, fastOnly: true },
  { id: "fast_layout", requires: ["catalog", "install"], fastBase: true, fastOnly: true },
  { id: "cp6_look", requires: ["catalog", "install"] },
];

test("parsePlatformTier defaults to full and accepts both tiers case-insensitively", () => {
  assert.equal(parsePlatformTier(undefined), "full");
  assert.equal(parsePlatformTier(""), "full");
  assert.equal(parsePlatformTier("  "), "full");
  assert.equal(parsePlatformTier("full"), "full");
  assert.equal(parsePlatformTier("fast"), "fast");
  assert.equal(parsePlatformTier(" FAST "), "fast");
  assert.throws(() => parsePlatformTier("turbo"), /Unknown platform tier/u);
});

test("resolveTierSteps full tier without a selection runs every non-fastOnly step", () => {
  const resolved = resolveTierSteps({ tier: "full", requestedIds: [], steps: TIER_STEPS });
  assert.deepEqual(
    resolved.map((step) => step.id),
    ["catalog", "install", "setup", "story", "cp6_look"],
  );
});

test("resolveTierSteps full tier with a selection keeps the filtering meaning", () => {
  const resolved = resolveTierSteps({ tier: "full", requestedIds: ["story"], steps: TIER_STEPS });
  assert.deepEqual(
    resolved.map((step) => step.id),
    ["catalog", "install", "story"],
  );
});

test("resolveTierSteps full tier can select a fastOnly step explicitly", () => {
  const resolved = resolveTierSteps({ tier: "full", requestedIds: ["fast_smoke"], steps: TIER_STEPS });
  assert.deepEqual(
    resolved.map((step) => step.id),
    ["catalog", "install", "fast_smoke"],
  );
});

test("resolveTierSteps fast tier without a selection runs the base fast scope", () => {
  const resolved = resolveTierSteps({ tier: "fast", requestedIds: [], steps: TIER_STEPS });
  assert.deepEqual(
    resolved.map((step) => step.id),
    ["catalog", "install", "fast_smoke", "fast_layout"],
  );
});

test("resolveTierSteps fast tier adds optional modules to the base scope", () => {
  const resolved = resolveTierSteps({ tier: "fast", requestedIds: ["cp6_look"], steps: TIER_STEPS });
  assert.deepEqual(
    resolved.map((step) => step.id),
    ["catalog", "install", "fast_smoke", "fast_layout", "cp6_look"],
  );
});

test("resolveTierSteps fast tier deduplicates a base step named in the selection", () => {
  const resolved = resolveTierSteps({
    tier: "fast",
    requestedIds: ["fast_smoke", "install"],
    steps: TIER_STEPS,
  });
  assert.deepEqual(
    resolved.map((step) => step.id),
    ["catalog", "install", "fast_smoke", "fast_layout"],
  );
});

test("resolveTierSteps fast tier fails clearly on unknown ids", () => {
  assert.throws(
    () => resolveTierSteps({ tier: "fast", requestedIds: ["nope"], steps: TIER_STEPS }),
    /Unknown platform steps: nope/u,
  );
});

test("resolveTierSteps rejects an unknown tier", () => {
  assert.throws(
    () => resolveTierSteps({ tier: "turbo", requestedIds: [], steps: TIER_STEPS }),
    /Unknown platform tier/u,
  );
});

// --- Settings snapshot and restoration ---

function fakeSettingsCtx(initial) {
  const state = {
    settings: { ...initial.settings },
    revision: initial.revision,
    writes: 0,
    conflicts: 0,
  };
  const ctx = {
    api: async (apiPath, options) => {
      assert.equal(apiPath, "/api/tavola/settings");
      if (!options || options.method === undefined) {
        return { status: 200, json: { settings: { ...state.settings }, revision: state.revision } };
      }
      assert.equal(options.method, "PUT");
      const body = options.body;
      if (body.expectedRevision !== state.revision) {
        state.conflicts += 1;
        return { status: 409, json: { revision: state.revision } };
      }
      const { expectedRevision: _omit, ...settings } = body;
      state.settings = settings;
      state.revision = (state.revision ?? 0) + 1;
      state.writes += 1;
      return { status: 200, json: { settings: { ...state.settings }, revision: state.revision } };
    },
  };
  return { ctx, state };
}

const NULL_DEFAULTS = {
  narratorConnectionId: null,
  planConnectionId: null,
  recordsConnectionId: null,
  speakerConnectionId: null,
  imageConnectionId: null,
  storeRawModelOutput: true,
  paintAutomatically: true,
  portraits: "one",
};

test("snapshotTavolaSettings captures values and revision", async () => {
  const { ctx } = fakeSettingsCtx({ settings: NULL_DEFAULTS, revision: null });
  const snapshot = await snapshotTavolaSettings(ctx);
  assert.deepEqual(snapshot.settings, NULL_DEFAULTS);
  assert.equal(snapshot.revision, null);
});

test("restoreTavolaSettings returns the exact prior values after the flow wrote defaults", async () => {
  const { ctx, state } = fakeSettingsCtx({ settings: NULL_DEFAULTS, revision: null });
  const snapshot = await snapshotTavolaSettings(ctx);
  // The flow under test writes global defaults (revision moves forward).
  await ctx.api("/api/tavola/settings", {
    method: "PUT",
    body: { ...NULL_DEFAULTS, narratorConnectionId: "conn-1", expectedRevision: state.revision },
  });
  assert.equal(state.settings.narratorConnectionId, "conn-1");
  // The finally-block restore returns the exact prior values.
  const restored = await restoreTavolaSettings(ctx, snapshot);
  assert.deepEqual(state.settings, NULL_DEFAULTS);
  // A clean first-try restore records its attempt and conflict counts.
  assert.equal(restored.attempts, 1);
  assert.equal(restored.conflicts, 0);
  assert.deepEqual(restored.settings, NULL_DEFAULTS);
});

test("restoreTavolaSettings retries the CAS write when another writer conflicts", async () => {
  const { ctx, state } = fakeSettingsCtx({ settings: NULL_DEFAULTS, revision: 3 });
  const snapshot = await snapshotTavolaSettings(ctx);
  // A conflicting writer moves the revision between the restore read and write.
  const originalApi = ctx.api;
  let reads = 0;
  ctx.api = async (apiPath, options) => {
    if (options?.method === "PUT" && reads === 0) {
      reads += 1;
      state.revision += 1;
    }
    return originalApi(apiPath, options);
  };
  const restored = await restoreTavolaSettings(ctx, snapshot);
  assert.deepEqual(state.settings, snapshot.settings);
  assert.ok(state.conflicts >= 1, "a conflict occurred and was retried");
  // The retry is visible in the returned counts.
  assert.equal(restored.attempts, 2);
  assert.equal(restored.conflicts, 1);
});

test("restoreTavolaSettings fails clearly after repeated conflicts", async () => {
  const { ctx, state } = fakeSettingsCtx({ settings: NULL_DEFAULTS, revision: 1 });
  const snapshot = await snapshotTavolaSettings(ctx);
  const originalApi = ctx.api;
  ctx.api = async (apiPath, options) => {
    if (options?.method === "PUT") state.revision += 1;
    return originalApi(apiPath, options);
  };
  await assert.rejects(
    () => restoreTavolaSettings(ctx, snapshot),
    (error) => {
      assert.match(error.message, /kept conflicting/u);
      // The failure records the attempt and conflict counts too.
      assert.equal(error.attempts, 3);
      assert.equal(error.conflicts, 3);
      return true;
    },
  );
});

// --- Required-geometry predicates (non-vacuous proof gates) ---

function goodWaitingGeometry(overrides = {}) {
  return {
    blockPresent: true,
    blockVisible: true,
    blockWidth: 320,
    blockHeight: 24,
    blockTop: 10,
    blockBottom: 34,
    fadeTop: 100,
    ...overrides,
  };
}

test("waitingBlockAboveFade accepts a visible, positively sized block above the fade", () => {
  assert.equal(waitingBlockAboveFade(goodWaitingGeometry()), true);
});

test("waitingBlockAboveFade rejects a hidden block that keeps its layout rectangle", () => {
  // visibility:hidden keeps the rectangle; the old position-only check passed it.
  assert.equal(waitingBlockAboveFade(goodWaitingGeometry({ blockVisible: false })), false);
});

test("waitingBlockAboveFade rejects zero-sized geometry at the scroller origin", () => {
  assert.equal(
    waitingBlockAboveFade(
      goodWaitingGeometry({ blockWidth: 0, blockHeight: 0, blockTop: 0, blockBottom: 0 }),
    ),
    false,
  );
  assert.equal(waitingBlockAboveFade(goodWaitingGeometry({ blockHeight: 0 })), false);
});

test("waitingBlockAboveFade rejects a block below the fade or absent", () => {
  assert.equal(waitingBlockAboveFade(goodWaitingGeometry({ blockBottom: 102 })), false);
  assert.equal(waitingBlockAboveFade(goodWaitingGeometry({ blockPresent: false })), false);
  assert.equal(waitingBlockAboveFade(null), false);
});

function goodPhoneBarState(overrides = {}) {
  return {
    scrollerHeight: 162,
    proseVisiblePx: 20,
    sendReachable: true,
    dockTop: 425,
    dockPAtProse: 1,
    ...overrides,
  };
}

test("phoneBarGeometryProblems accepts the accepted normal and keyboard states", () => {
  assert.deepEqual(phoneBarGeometryProblems(goodPhoneBarState()), []);
  assert.deepEqual(
    phoneBarGeometryProblems(goodPhoneBarState({ scrollerHeight: 48, dockTop: 311 }), {
      width: 390,
      height: 450,
    }),
    [],
  );
});

test("phoneBarGeometryProblems fails a collapsed scroller instead of skipping", () => {
  const problems = phoneBarGeometryProblems(goodPhoneBarState({ scrollerHeight: 0, proseVisiblePx: 0 }));
  assert.ok(
    problems.some((p) => p.includes("scroller")),
    JSON.stringify(problems),
  );
  assert.ok(
    problems.some((p) => p.includes("prose")),
    JSON.stringify(problems),
  );
});

test("phoneBarGeometryProblems fails an unreachable dock and Send at keyboard height", () => {
  const keyboardVp = { width: 390, height: 450 };
  const dockBelow = phoneBarGeometryProblems(goodPhoneBarState({ dockTop: 460 }), keyboardVp);
  assert.ok(
    dockBelow.some((p) => p.includes("dock top")),
    JSON.stringify(dockBelow),
  );
  const sendUnreachable = phoneBarGeometryProblems(goodPhoneBarState({ sendReachable: false }), keyboardVp);
  assert.ok(
    sendUnreachable.some((p) => p.includes("Send")),
    JSON.stringify(sendUnreachable),
  );
  const barCollapsed = phoneBarGeometryProblems(goodPhoneBarState({ dockPAtProse: 0.2 }), keyboardVp);
  assert.ok(
    barCollapsed.some((p) => p.includes("pinned")),
    JSON.stringify(barCollapsed),
  );
  // The normal-height case does not require the keyboard-only checks.
  assert.deepEqual(phoneBarGeometryProblems(goodPhoneBarState({ dockTop: 460, sendReachable: false })), []);
});

test("phoneBarGeometryProblems fails a missing state", () => {
  assert.ok(phoneBarGeometryProblems(null).length > 0);
});

// --- Lane port ranges ---

test("lanePortRange divides the registered range into disjoint sub-ranges", () => {
  const ranges = [0, 1, 2].map((i) => lanePortRange(i, 3));
  // Ranges are disjoint.
  for (let i = 0; i < ranges.length; i += 1) {
    for (let j = i + 1; j < ranges.length; j += 1) {
      assert.ok(
        ranges[i].max < ranges[j].min || ranges[j].max < ranges[i].min,
        `ranges ${i} and ${j} overlap`,
      );
    }
  }
  // Together they cover the full registered range.
  assert.equal(ranges[0].min, REGISTERED_PORT_MIN);
  assert.equal(ranges[2].max, REGISTERED_PORT_MAX);
  // Each range is non-empty.
  for (const range of ranges) {
    assert.ok(range.max >= range.min, "range is non-empty");
  }
});

test("lanePortRange with one lane covers the full range", () => {
  const range = lanePortRange(0, 1);
  assert.equal(range.min, REGISTERED_PORT_MIN);
  assert.equal(range.max, REGISTERED_PORT_MAX);
});

test("lanePortRange rejects out-of-range indices and invalid counts", () => {
  assert.throws(() => lanePortRange(3, 3), /out of range/u);
  assert.throws(() => lanePortRange(-1, 3), /out of range/u);
  assert.throws(() => lanePortRange(0, 0), /at least 1/u);
  assert.throws(() => lanePortRange(0, -1), /at least 1/u);
});

// --- Lane step partition ---

const PARTITION_STEPS = [
  "catalog",
  "install",
  "setup",
  "story",
  "history",
  "backup",
  "beta9",
  "finite_story",
  "reader_return",
  "roll_bands",
  "responsive",
  "look_follow",
  "touch_focus",
  "cp4_lines",
  "cp6_look",
  "cp6_motion",
  "cp6_hints",
  "cp6_integrations",
  "cp7_art",
  "cp8_art",
];

test("partitionStepsIntoLanes assigns every step to exactly one lane", () => {
  const partitions = partitionStepsIntoLanes(PARTITION_STEPS, 3);
  const allAssigned = partitions.flatMap((lane) => lane.stepIds);
  // Every non-prerequisite step appears exactly once.
  const nonPrereq = PARTITION_STEPS.filter((id) => id !== "catalog" && id !== "install");
  for (const id of nonPrereq) {
    assert.equal(allAssigned.filter((assigned) => assigned === id).length, 1, `${id} assigned exactly once`);
  }
  // Prerequisites appear in every non-empty lane.
  for (const lane of partitions) {
    if (lane.stepIds.length === 0) continue;
    assert.ok(lane.stepIds.includes("catalog"), `lane ${lane.laneIndex} has catalog`);
    assert.ok(lane.stepIds.includes("install"), `lane ${lane.laneIndex} has install`);
  }
});

test("partitionStepsIntoLanes keeps serialized-together steps in one lane", () => {
  const partitions = partitionStepsIntoLanes(PARTITION_STEPS, 3, {
    serializedTogether: [["cp7_art", "cp8_art"]],
  });
  const laneIndices = ["cp7_art", "cp8_art"].map((id) =>
    partitions.findIndex((lane) => lane.stepIds.includes(id)),
  );
  assert.ok(
    laneIndices.every((index) => index === laneIndices[0]),
    "cp7_art and cp8_art stay in one lane when serialized together",
  );
});

test("partitionStepsIntoLanes assigns every step exactly once with default options", () => {
  assert.equal(DEFAULT_LANE_COUNT, 3);
  const partitions = partitionStepsIntoLanes(PARTITION_STEPS, 3);
  const allAssigned = partitions.flatMap((lane) => lane.stepIds);
  const nonPrereq = PARTITION_STEPS.filter((id) => id !== "catalog" && id !== "install");
  for (const id of nonPrereq) {
    assert.equal(allAssigned.filter((assigned) => assigned === id).length, 1, `${id} assigned exactly once`);
  }
});

test("partitionStepsIntoLanes balances by estimated seconds", () => {
  const estimated = Object.fromEntries(PARTITION_STEPS.map((id) => [id, 10]));
  estimated.story = 100;
  estimated.cp7_art = 90;
  estimated.cp8_art = 80;
  const partitions = partitionStepsIntoLanes(PARTITION_STEPS, 3, {
    estimatedSeconds: estimated,
  });
  const weights = partitions.map((lane) => lane.stepIds.reduce((sum, id) => sum + (estimated[id] ?? 0), 0));
  const maxWeight = Math.max(...weights);
  const minWeight = Math.min(...weights.filter((w) => w > 0));
  // The heaviest lane should not be more than ~2x the lightest non-empty lane.
  assert.ok(maxWeight <= minWeight * 2.5, `balanced: ${weights.join(", ")}`);
});

test("partitionStepsIntoLanes rejects unknown serialized steps", () => {
  assert.throws(
    () =>
      partitionStepsIntoLanes(PARTITION_STEPS, 2, {
        serializedTogether: [["cp7_art", "nonexistent"]],
      }),
    /not in the step list/u,
  );
});

test("partitionStepsIntoLanes rejects a step in two serialized groups", () => {
  assert.throws(
    () =>
      partitionStepsIntoLanes(PARTITION_STEPS, 2, {
        serializedTogether: [
          ["cp7_art", "cp8_art"],
          ["cp7_art", "story"],
        ],
      }),
    /two serialized groups/u,
  );
});

test("partitionStepsIntoLanes can exclude prerequisites", () => {
  const partitions = partitionStepsIntoLanes(PARTITION_STEPS, 2, {
    includePrerequisites: false,
  });
  for (const lane of partitions) {
    assert.ok(!lane.stepIds.includes("catalog"), "no catalog without prerequisites");
    assert.ok(!lane.stepIds.includes("install"), "no install without prerequisites");
  }
});

// --- Lane result merge ---

function fakeLaneResult(laneId, stepIds, overrides = {}) {
  return {
    laneId,
    durationMs: 60_000,
    exitCode: 0,
    results: {
      status: "passed",
      runState: "completed",
      steps: stepIds.map((id) => ({
        id,
        title: `Step ${id}`,
        status: "passed",
        durationMs: 1000,
        assertions: {
          declared: true,
          ok: true,
          required: 1,
          passed: 1,
          missing: [],
          failed: [],
          notApplicable: [],
          disallowedNotApplicable: [],
          extra: [],
        },
        phases: [],
      })),
      ...overrides,
    },
  };
}

test("mergeLaneResults merges steps in canonical order", () => {
  const laneResults = [
    fakeLaneResult("lane-0", ["catalog", "install", "story", "history"]),
    fakeLaneResult("lane-1", ["catalog", "install", "setup", "backup"]),
  ];
  const merge = mergeLaneResults(laneResults, ["catalog", "install", "setup", "story", "history", "backup"], {
    deduplicateIds: ["catalog", "install"],
  });
  assert.equal(merge.ok, true);
  assert.deepEqual(
    merge.steps.map((step) => step.id),
    ["catalog", "install", "setup", "story", "history", "backup"],
  );
  // Each step records its lane.
  assert.equal(merge.steps.find((s) => s.id === "story").laneId, "lane-0");
  assert.equal(merge.steps.find((s) => s.id === "setup").laneId, "lane-1");
});

test("mergeLaneResults deduplicates prerequisite steps across lanes", () => {
  const laneResults = [
    fakeLaneResult("lane-0", ["catalog", "install", "story"]),
    fakeLaneResult("lane-1", ["catalog", "install", "setup"]),
    fakeLaneResult("lane-2", ["catalog", "install", "backup"]),
  ];
  const merge = mergeLaneResults(laneResults, ["catalog", "install", "setup", "story", "backup"], {
    deduplicateIds: ["catalog", "install"],
  });
  assert.equal(merge.ok, true);
  // catalog and install appear once each (first occurrence wins).
  assert.equal(merge.steps.filter((s) => s.id === "catalog").length, 1);
  assert.equal(merge.steps.filter((s) => s.id === "install").length, 1);
});

test("mergeLaneResults fails when a non-deduplicated step appears in two lanes", () => {
  const laneResults = [
    fakeLaneResult("lane-0", ["catalog", "install", "story"]),
    fakeLaneResult("lane-1", ["catalog", "install", "story", "setup"]),
  ];
  const merge = mergeLaneResults(laneResults, ["catalog", "install", "setup", "story"], {
    deduplicateIds: ["catalog", "install"],
  });
  assert.equal(merge.ok, false);
  assert.ok(merge.errors.some((e) => e.includes("story") && e.includes("more than one lane")));
});

test("mergeLaneResults fails when a required step is missing", () => {
  const laneResults = [
    fakeLaneResult("lane-0", ["catalog", "install", "story"]),
    fakeLaneResult("lane-1", ["catalog", "install", "setup"]),
  ];
  const merge = mergeLaneResults(laneResults, ["catalog", "install", "setup", "story", "backup"], {
    deduplicateIds: ["catalog", "install"],
  });
  assert.equal(merge.ok, false);
  assert.ok(merge.errors.some((e) => e.includes("backup") && e.includes("missing")));
});

test("mergeLaneResults fails when a lane did not complete", () => {
  const laneResults = [
    fakeLaneResult("lane-0", ["catalog", "install", "story"]),
    fakeLaneResult("lane-1", ["catalog", "install", "setup"], { runState: "failed", status: "failed" }),
  ];
  const merge = mergeLaneResults(laneResults, ["catalog", "install", "setup", "story"], {
    deduplicateIds: ["catalog", "install"],
  });
  assert.equal(merge.ok, false);
  assert.ok(merge.errors.some((e) => e.includes("lane-1") && e.includes("did not complete")));
  assert.ok(merge.errors.some((e) => e.includes("lane-1") && e.includes("status failed")));
});

test("mergeLaneResults fails when a lane results file is unreadable", () => {
  const laneResults = [
    fakeLaneResult("lane-0", ["catalog", "install", "story"]),
    { laneId: "lane-1", durationMs: 1000, exitCode: 1, results: null, readError: "ENOENT" },
  ];
  const merge = mergeLaneResults(laneResults, ["catalog", "install", "setup", "story"], {
    deduplicateIds: ["catalog", "install"],
  });
  assert.equal(merge.ok, false);
  assert.ok(merge.errors.some((e) => e.includes("setup") && e.includes("missing")));
});

test("mergeLaneResults fails when a lane child exits nonzero with passing/completed JSON", () => {
  // Regression: a lane that writes passing/completed results and then exits
  // nonzero (crash after the last write) must fail the merge, with the lane
  // id and exit code in the errors.
  const laneResults = [
    fakeLaneResult("lane-0", ["catalog", "install", "story"]),
    { ...fakeLaneResult("lane-1", ["catalog", "install", "setup"]), exitCode: 1 },
  ];
  const merge = mergeLaneResults(laneResults, ["catalog", "install", "setup", "story"], {
    deduplicateIds: ["catalog", "install"],
  });
  assert.equal(merge.ok, false);
  assert.ok(
    merge.errors.some((e) => e.includes("lane-1") && e.includes("exit code 1")),
    `errors name the lane and exit code: ${JSON.stringify(merge.errors)}`,
  );
  // The lane metadata records the exit code too.
  assert.equal(merge.lanes.find((lane) => lane.laneId === "lane-1").exitCode, 1);
});

test("mergeLaneResults fails when a lane child exit code is null with passing/completed JSON", () => {
  const laneResults = [
    fakeLaneResult("lane-0", ["catalog", "install", "story"]),
    { ...fakeLaneResult("lane-1", ["catalog", "install", "setup"]), exitCode: null },
  ];
  const merge = mergeLaneResults(laneResults, ["catalog", "install", "setup", "story"], {
    deduplicateIds: ["catalog", "install"],
  });
  assert.equal(merge.ok, false);
  assert.ok(
    merge.errors.some((e) => e.includes("lane-1") && e.includes("null")),
    `errors name the lane and the null exit code: ${JSON.stringify(merge.errors)}`,
  );
});

test("mergeLaneResults records lane metadata", () => {
  const laneResults = [
    fakeLaneResult("lane-0", ["catalog", "install", "story"]),
    fakeLaneResult("lane-1", ["catalog", "install", "setup"]),
  ];
  const merge = mergeLaneResults(laneResults, ["catalog", "install", "setup", "story"], {
    deduplicateIds: ["catalog", "install"],
  });
  assert.equal(merge.lanes.length, 2);
  assert.equal(merge.lanes[0].laneId, "lane-0");
  assert.equal(merge.lanes[0].status, "passed");
  assert.deepEqual(merge.lanes[0].stepIds, ["catalog", "install", "story"]);
});

test("mergeLaneResults excludes steps into excludedSteps keyed by lane", () => {
  const laneResults = [
    fakeLaneResult("lane-0", ["catalog", "install", "story", "secrets_scan"]),
    fakeLaneResult("lane-1", ["catalog", "install", "setup", "secrets_scan"]),
  ];
  const merge = mergeLaneResults(laneResults, ["catalog", "install", "setup", "story"], {
    deduplicateIds: ["catalog", "install"],
    excludeStepIds: ["secrets_scan"],
  });
  assert.equal(merge.ok, true);
  // secrets_scan is not in the merged steps.
  assert.ok(!merge.steps.some((s) => s.id === "secrets_scan"));
  // Each lane's secrets_scan is collected under excludedSteps.
  assert.equal(merge.excludedSteps["lane-0"].length, 1);
  assert.equal(merge.excludedSteps["lane-0"][0].id, "secrets_scan");
  assert.equal(merge.excludedSteps["lane-0"][0].laneId, "lane-0");
  assert.equal(merge.excludedSteps["lane-1"].length, 1);
  assert.equal(merge.excludedSteps["lane-1"][0].id, "secrets_scan");
  // The merged steps are exactly the canonical flow steps.
  assert.deepEqual(
    merge.steps.map((s) => s.id),
    ["catalog", "install", "setup", "story"],
  );
});

test("mergeLaneResults without excludeStepIds merges all steps including secrets_scan", () => {
  const laneResults = [
    fakeLaneResult("lane-0", ["catalog", "install", "story", "secrets_scan"]),
    fakeLaneResult("lane-1", ["catalog", "install", "setup"]),
  ];
  const merge = mergeLaneResults(laneResults, ["catalog", "install", "setup", "story"], {
    deduplicateIds: ["catalog", "install", "secrets_scan"],
  });
  assert.equal(merge.ok, true);
  // Without excludeStepIds, secrets_scan is deduplicated into the steps list.
  assert.equal(merge.steps.filter((s) => s.id === "secrets_scan").length, 1);
});

// --- Lane child env building ---

test("buildLaneChildEnv sets all lane variables", () => {
  const env = buildLaneChildEnv({
    laneId: "lane-0",
    laneIndex: 0,
    laneCount: 3,
    stepIds: ["catalog", "install", "story"],
    parentWorkDir: "C:/work",
    parentEvidenceDir: "C:/evidence",
    credentials: { username: "u", password: "p", scriptedApiKey: "k" },
    baseEnv: { PATH: "/bin" },
  });
  assert.equal(env.TAVOLA_PLATFORM_LANE_ID, "lane-0");
  assert.equal(env.TAVOLA_PLATFORM_LANE_INDEX, "0");
  assert.equal(env.TAVOLA_PLATFORM_LANE_COUNT, "3");
  assert.equal(env.TAVOLA_PLATFORM_LANE_STEPS, "catalog,install,story");
  assert.equal(env.TAVOLA_PLATFORM_WORK_DIR, "C:/work/lane-0");
  assert.equal(env.TAVOLA_PLATFORM_EVIDENCE_DIR, "C:/evidence/lane-0");
  assert.ok(env.TAVOLA_PLATFORM_PORT_MIN);
  assert.ok(env.TAVOLA_PLATFORM_PORT_MAX);
  assert.equal(env.PATH, "/bin");
  const creds = JSON.parse(env.TAVOLA_PLATFORM_LANE_CREDENTIALS_JSON);
  assert.equal(creds.username, "u");
  assert.equal(creds.password, "p");
  assert.equal(creds.scriptedApiKey, "k");
});

test("buildLaneChildEnv assigns disjoint port ranges to different lanes", () => {
  const env0 = buildLaneChildEnv({
    laneId: "lane-0",
    laneIndex: 0,
    laneCount: 2,
    stepIds: ["catalog"],
    parentWorkDir: "W",
    parentEvidenceDir: "E",
    credentials: { username: "u", password: "p", scriptedApiKey: "k" },
  });
  const env1 = buildLaneChildEnv({
    laneId: "lane-1",
    laneIndex: 1,
    laneCount: 2,
    stepIds: ["catalog"],
    parentWorkDir: "W",
    parentEvidenceDir: "E",
    credentials: { username: "u", password: "p", scriptedApiKey: "k" },
  });
  const min0 = Number(env0.TAVOLA_PLATFORM_PORT_MIN);
  const max0 = Number(env0.TAVOLA_PLATFORM_PORT_MAX);
  const min1 = Number(env1.TAVOLA_PLATFORM_PORT_MIN);
  const max1 = Number(env1.TAVOLA_PLATFORM_PORT_MAX);
  assert.ok(max0 < min1 || max1 < min0, "port ranges are disjoint");
});

// --- Lane credentials parsing ---

test("parseLaneCredentials returns null when unset", () => {
  assert.equal(parseLaneCredentials(undefined), null);
  assert.equal(parseLaneCredentials(""), null);
});

test("parseLaneCredentials parses valid JSON", () => {
  const creds = parseLaneCredentials(JSON.stringify({ username: "u", password: "p", scriptedApiKey: "k" }));
  assert.equal(creds.username, "u");
  assert.equal(creds.password, "p");
  assert.equal(creds.scriptedApiKey, "k");
});

test("parseLaneCredentials rejects invalid JSON and missing fields", () => {
  assert.throws(() => parseLaneCredentials("not json"), /not valid/u);
  assert.throws(() => parseLaneCredentials(JSON.stringify({ username: "u" })), /not valid/u);
  assert.throws(
    () => parseLaneCredentials(JSON.stringify({ username: 1, password: "p", scriptedApiKey: "k" })),
    /not valid/u,
  );
});
