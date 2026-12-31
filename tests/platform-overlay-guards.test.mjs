import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Static guards for the rank-4 overlay handling rules. These prevent the
// anti-patterns the binding review flagged from returning:
// - networkidle waits before banner dismissal (wall-clock, ignores timeout)
// - swallowed detach waits (`.catch(() => undefined)` on waitFor detached)
// - silent Escape fallbacks that report success while the overlay stays
// - fixed delay() settle waits between dismissal attempts

async function readBrowserProof() {
  return readFile(path.join(ROOT, "scripts", "platform", "browser-proof.mjs"), "utf8");
}

test("overlay guards: dismissAppBanners has no networkidle wait", async () => {
  const src = await readBrowserProof();
  const fnStart = src.indexOf("export async function dismissAppBanners");
  const fnEnd = src.indexOf("export async function", fnStart + 1);
  const fn = src.slice(fnStart, fnEnd);
  assert.equal(fn.includes("networkidle"), false, "dismissAppBanners must not wait for networkidle");
});

test("overlay guards: no swallowed detach waits in dismissal functions", async () => {
  const src = await readBrowserProof();
  // The old pattern: waitFor({ state: "detached" }).catch(() => undefined)
  // swallowed a failed dismissal and reported success while the overlay stayed.
  const swallowedDetach = /waitFor\(\{[^}]*state:\s*"detached"[^}]*\}\)\s*\.catch/u;
  assert.equal(
    swallowedDetach.test(src),
    false,
    "no dismissal may swallow a detach wait with .catch(() => undefined)",
  );
});

test("overlay guards: waitForDetachedOrFail exists and throws on timeout", async () => {
  const src = await readBrowserProof();
  assert.ok(src.includes("async function waitForDetachedOrFail"), "waitForDetachedOrFail helper exists");
  const fnStart = src.indexOf("async function waitForDetachedOrFail");
  const fnEnd = src.indexOf("\n}", fnStart);
  const fn = src.slice(fnStart, fnEnd);
  assert.ok(fn.includes("throw new Error"), "waitForDetachedOrFail throws on timeout");
  assert.ok(fn.includes("cause"), "waitForDetachedOrFail preserves the original error as cause");
});

test("overlay guards: dismissOnboarding has no silent Escape fallback", async () => {
  const src = await readBrowserProof();
  const fnStart = src.indexOf("export async function dismissOnboarding");
  const fnEnd = src.indexOf("export async function", fnStart + 1);
  const fn = src.slice(fnStart, fnEnd);
  assert.equal(
    fn.includes('keyboard.press("Escape")'),
    false,
    "dismissOnboarding must not press Escape as a silent fallback",
  );
});

test("overlay guards: dismissToasts has no silent Escape fallback", async () => {
  const src = await readBrowserProof();
  const fnStart = src.indexOf("export async function dismissToasts");
  const fnEnd = src.indexOf("export async function", fnStart + 1);
  const fn = src.slice(fnStart, fnEnd);
  assert.equal(
    fn.includes('keyboard.press("Escape")'),
    false,
    "dismissToasts must not press Escape as a silent fallback",
  );
});

test("overlay guards: closeMobileSidebar has no silent Escape fallback", async () => {
  const src = await readBrowserProof();
  const fnStart = src.indexOf("export async function closeMobileSidebar");
  const fnEnd = src.indexOf("export async function", fnStart + 1);
  const fn = src.slice(fnStart, fnEnd);
  assert.equal(
    fn.includes('keyboard.press("Escape")'),
    false,
    "closeMobileSidebar must not press Escape as a silent fallback",
  );
});

test("overlay guards: dismissal functions use waitForDetachedOrFail", async () => {
  const src = await readBrowserProof();
  for (const fnName of [
    "dismissAppBanners",
    "dismissSeasonalGreeting",
    "dismissOnboarding",
    "dismissToasts",
    "closeMobileSidebar",
  ]) {
    const fnStart = src.indexOf(`export async function ${fnName}`);
    assert.ok(fnStart >= 0, `${fnName} exists`);
    const fnEnd = src.indexOf("export async function", fnStart + 1);
    const fn = src.slice(fnStart, fnEnd > 0 ? fnEnd : src.length);
    assert.ok(fn.includes("waitForDetachedOrFail"), `${fnName} confirms dismissal via waitForDetachedOrFail`);
  }
});

test("overlay guards: scrollTavolaElement uses rAF-stable condition, not fixed delay", async () => {
  const src = await readBrowserProof();
  const fnStart = src.indexOf("export async function scrollTavolaElement");
  const fnEnd = src.indexOf("export async function", fnStart + 1);
  const fn = src.slice(fnStart, fnEnd);
  assert.ok(fn.includes("requestAnimationFrame"), "scrollTavolaElement waits for stable frames");
  assert.equal(/await delay\(/u.test(fn), false, "scrollTavolaElement must not use a fixed delay settle");
});

test("overlay guards: captureTavolaScreenshot uses rAF, not fixed delay", async () => {
  const src = await readBrowserProof();
  const fnStart = src.indexOf("export async function captureTavolaScreenshot");
  const fnEnd = src.indexOf("export async function", fnStart + 1);
  const fn = src.slice(fnStart, fnEnd);
  assert.ok(fn.includes("requestAnimationFrame"), "captureTavolaScreenshot waits for stable frames");
  assert.equal(/await delay\(/u.test(fn), false, "captureTavolaScreenshot must not use a fixed delay settle");
});

test("overlay guards: dismissReleaseAnnouncement is strict and centralized", async () => {
  const src = await readBrowserProof();
  const fnStart = src.indexOf("export async function dismissReleaseAnnouncement");
  assert.ok(fnStart >= 0, "dismissReleaseAnnouncement exists in browser-proof.mjs");
  const fnEnd = src.indexOf("export async function", fnStart + 1);
  const fn = src.slice(fnStart, fnEnd > 0 ? fnEnd : src.length);
  assert.equal(
    fn.includes('keyboard.press("Escape")'),
    false,
    "dismissReleaseAnnouncement must not press Escape as a silent fallback",
  );
  assert.ok(fn.includes("waitForDetachedOrFail"), "dismissReleaseAnnouncement confirms detach or fails");
  assert.equal(
    /waitFor\(\{[^}]*state:\s*"detached"[^}]*\}\)\s*\.catch/u.test(fn),
    false,
    "dismissReleaseAnnouncement must not swallow a detach wait",
  );
});

test("overlay guards: no flow keeps a local release-announcement copy", async () => {
  // Every flow must use the one strict centralized helper
  // (browserProof.dismissReleaseAnnouncement) instead of a local copy that
  // can drift back to an Escape fallback or a swallowed detach.
  const flowsDir = path.join(ROOT, "scripts", "platform", "flows");
  const { readdir } = await import("node:fs/promises");
  const names = (await readdir(flowsDir)).filter((name) => name.endsWith(".mjs"));
  for (const name of names) {
    const src = await readFile(path.join(flowsDir, name), "utf8");
    assert.equal(
      /function closeReleaseAnnouncement/u.test(src),
      false,
      `${name} must not define a local closeReleaseAnnouncement copy`,
    );
    assert.equal(
      /aria-label="What\?'s New\?"/u.test(src),
      false,
      `${name} must not locate the release dialog itself; use browserProof.dismissReleaseAnnouncement`,
    );
  }
});
