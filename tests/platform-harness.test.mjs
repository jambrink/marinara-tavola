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
import { createProgress, withWatchdog } from "../scripts/platform/harness/progress.mjs";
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

test("loadRequiredAssertions loads the checked-in catalog manifest", async () => {
  const manifest = await loadRequiredAssertions("catalog");
  assert.ok(manifest);
  assert.equal(manifest.flow, "catalog");
  assert.ok(manifest.required.includes("catalog.http_200"));
  assert.ok(manifest.required.includes("catalog.fetched_through_https"));
  assert.equal(manifest.allowNotApplicable.size, 0);
});

test("loadRequiredAssertions loads the checked-in install manifest", async () => {
  const manifest = await loadRequiredAssertions("install");
  assert.ok(manifest);
  assert.equal(manifest.flow, "install");
  assert.ok(manifest.required.includes("install.http_200"));
  assert.ok(manifest.required.includes("install.campaign_restored"));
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

// --- Progress reporting ---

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

test("withWatchdog rejects when the promise exceeds the budget", async () => {
  const slow = new Promise((resolve) => setTimeout(() => resolve("done"), 5000));
  await assert.rejects(withWatchdog(slow, 50, "step slow"), /Watchdog/u);
});

test("withWatchdog resolves when the promise finishes in time", async () => {
  const fast = Promise.resolve("ok");
  const result = await withWatchdog(fast, 5000, "step fast");
  assert.equal(result, "ok");
});

test("withWatchdog passes through when timeoutMs is not positive", async () => {
  const result = await withWatchdog(Promise.resolve("ok"), 0, "step x");
  assert.equal(result, "ok");
});

// --- Fresh evidence directory ---

test("ensureFreshEvidenceDir creates a missing directory", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "tavola-harness-test-"));
  try {
    const target = path.join(base, "evidence");
    const result = await ensureFreshEvidenceDir(target, { explicit: true });
    assert.equal(result.created, true);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("ensureFreshEvidenceDir refuses a non-empty explicitly supplied directory", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "tavola-harness-test-"));
  try {
    const target = path.join(base, "evidence");
    await mkdir(target, { recursive: true });
    await writeFile(path.join(target, "stale.png"), "stale");
    await assert.rejects(ensureFreshEvidenceDir(target, { explicit: true }), /is not empty/u);
    // The stale file is untouched; the runner never deletes existing evidence.
    const { readFile } = await import("node:fs/promises");
    assert.equal(await readFile(path.join(target, "stale.png"), "utf8"), "stale");
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("ensureFreshEvidenceDir accepts an empty explicitly supplied directory", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "tavola-harness-test-"));
  try {
    const target = path.join(base, "evidence");
    await mkdir(target, { recursive: true });
    const result = await ensureFreshEvidenceDir(target, { explicit: true });
    assert.equal(result.created, false);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("ensureFreshEvidenceDir accepts a non-empty default (non-explicit) directory", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "tavola-harness-test-"));
  try {
    const target = path.join(base, "evidence");
    await mkdir(target, { recursive: true });
    await writeFile(path.join(target, "old.txt"), "old");
    const result = await ensureFreshEvidenceDir(target, { explicit: false });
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
    // The outside file content must not appear under the evidence root.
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

test("summary reports 'not declared' for flows without a manifest", () => {
  const results = baseResults();
  results.steps.push({
    id: "responsive",
    title: "Responsive step",
    status: "passed",
    durationMs: 999,
    assertions: { declared: false },
    phases: [],
  });
  const md = summaryMarkdown(results);
  assert.match(md, /Required assertions: not declared/u);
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

test("summary renders nested phase records with timings", () => {
  const results = baseResults();
  results.steps.push({
    id: "responsive",
    title: "Responsive step",
    status: "failed",
    durationMs: 5000,
    error: "phase cp7 failed",
    assertions: { declared: false },
    phases: [
      { id: "bands", title: "Roll bands", status: "passed", durationMs: 1000, phases: [] },
      {
        id: "cp7",
        title: "Art proof",
        status: "failed",
        durationMs: 4000,
        error: "click intercepted",
        phases: [{ id: "cp7.setup", title: "Setup", status: "passed", durationMs: 500, phases: [] }],
      },
    ],
  });
  const md = summaryMarkdown(results);
  assert.match(md, /Phase bands: passed \(1000 ms\)/u);
  assert.match(md, /Phase cp7: failed \(4000 ms\)/u);
  assert.match(md, /Phase cp7\.setup: passed \(500 ms\)/u);
  assert.match(md, /Error: click intercepted/u);
});

test("summary does not repeat hand-written flow summary prose", () => {
  const results = baseResults();
  results.steps.push({
    id: "catalog",
    title: "Catalog step",
    status: "passed",
    durationMs: 100,
    details: { summary: "HAND-WRITTEN CLAIM that everything passed perfectly." },
    assertions: { declared: false },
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
