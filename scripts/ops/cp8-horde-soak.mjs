// Non-CI Stable Horde soak for CP8. Requires explicit environment paths; the
// key file is read only here and passed directly to the isolated Engine's
// connection API. It is never printed, logged, or written into evidence.

import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  apiFetch,
  apiInstallPackage,
  apiInstalledPackage,
  buildEngineEnv,
  CATALOG_BASE_URL,
  CATALOG_URL,
  createEngineProcess,
  findFreePort,
  generateCertificates,
  PINNED_ENGINE_COMMIT,
  platformBuildDir,
  precheckIsolatedEngine,
  randomCredential,
  restartEngine,
  runCommand,
  startCatalogServer,
  stopEngine,
  waitForHealth,
} from "../platform/support.mjs";
import * as browserProof from "../platform/browser-proof.mjs";
import { hasGenerationFallbackHeader } from "../../src/client/art/engine-image.ts";
import {
  ensureScriptedProviderAndConnection,
  openActiveCampaign,
  readCampaignDetail,
  waitForCondition,
} from "../platform/flows/shared.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const HORDE_BASE_URL = "https://stablehorde.net/api/v2";
const HORDE_MODEL_WAIT_MS = 90_000;
const IMAGE_ENGINE_TIMEOUT_MS = 480_000;
const IMAGE_BROWSER_WAIT_MS = 510_000;
const RESERVATION_EXPIRY_WAIT_MS = 91_000;

function requireEnvironment() {
  const engineDir = process.env.TAVOLA_ENGINE_DIR ? path.resolve(process.env.TAVOLA_ENGINE_DIR) : null;
  const keyFile = process.env.STABLE_HORDE_KEY_FILE ? path.resolve(process.env.STABLE_HORDE_KEY_FILE) : null;
  const evidenceDir = process.env.TAVOLA_HORDE_EVIDENCE_DIR
    ? path.resolve(process.env.TAVOLA_HORDE_EVIDENCE_DIR)
    : null;
  if (!engineDir) throw new Error(`Set TAVOLA_ENGINE_DIR to a built Engine at ${PINNED_ENGINE_COMMIT}.`);
  if (!keyFile)
    throw new Error("Set STABLE_HORDE_KEY_FILE to the private key file. Do not pass the key as an argument.");
  if (!evidenceDir) throw new Error("Set TAVOLA_HORDE_EVIDENCE_DIR to the CP8 Horde evidence directory.");
  return { engineDir, keyFile, evidenceDir };
}

function boundedError(error, secrets) {
  let text = error instanceof Error ? error.message : String(error);
  for (const secret of secrets) {
    if (secret) text = text.split(secret).join("[redacted]");
  }
  return text.replace(/\s+/gu, " ").trim().slice(0, 500) || "Unknown error";
}

async function scanEvidenceForSecret(directory, key) {
  if (!key) return { status: "failed", reason: "empty key" };
  const files = [];
  const walk = async (current) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) files.push(full);
    }
  };
  await walk(directory);
  for (const file of files) {
    const bytes = await readFile(file);
    if (bytes.includes(Buffer.from(key, "utf8"))) {
      return { status: "failed", file: path.basename(file), keyPresent: true };
    }
  }
  return { status: "passed", files: files.length, keyPresent: false };
}

async function closeModalIfOpen(element, testId, closeTestId) {
  const modal = element.locator(`[data-testid="${testId}"]`);
  if (
    (await modal.count()) > 0 &&
    (await modal
      .first()
      .isVisible()
      .catch(() => false))
  ) {
    await element.locator(`[data-testid="${closeTestId}"]`).click();
    await modal.first().waitFor({ state: "detached", timeout: 10_000 });
  }
}

async function openHere(page, element) {
  await closeModalIfOpen(element, "art-lightbox", "art-lightbox-close");
  await closeModalIfOpen(element, "play-drawer", "drawer-close");

  // Reveal a staged instant before opening a panel or painting. It is a real
  // stored result, so this makes no model call and does not retry a paid image.
  const stagedRoll = element.locator('[data-testid="instant-check-roll"]:visible');
  if ((await stagedRoll.count()) > 0) {
    await stagedRoll.click();
    await element
      .locator('[data-testid="instant-check-card"]')
      .waitFor({ state: "detached", timeout: 10_000 });
  }

  // On a compact phone, expand the dock deliberately. Close the host's mobile
  // sidebar as the existing platform flow does. The gradual phone bar exposes
  // data-p (0..1); compact ("tucked") means p < 0.5, as in flows/shared.mjs.
  const dock = element.locator(".play-ui .dock").first();
  const dockP = parseFloat((await dock.getAttribute("data-p")) ?? "1");
  if (dockP < 0.5) {
    const writeStrip = element.locator('[data-testid="dock-strip-write"]');
    if (
      (await writeStrip.count()) > 0 &&
      (await writeStrip
        .first()
        .isVisible()
        .catch(() => false))
    ) {
      await writeStrip.first().click();
    }
  }
  await browserProof.closeMobileSidebar(page).catch(() => undefined);
  await browserProof.dismissAppBanners(page);

  // Reach the live tail so Here & Now has a readable scene Turn.
  await element.evaluate((host) => {
    const scroller = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
    if (scroller) {
      scroller.scrollTop = scroller.scrollHeight;
      scroller.dispatchEvent(new Event("scroll"));
    }
  });
  await waitForCondition(
    async () =>
      element.evaluate((host) => {
        const root = host.shadowRoot;
        const mast = root?.querySelector('[data-testid="masthead-here-button"]');
        const bar = root?.querySelector('[data-testid="here-now-bar"]');
        return Boolean(
          (mast && mast.getClientRects().length > 0) ||
          (bar && bar.getAttribute("aria-label") !== "Here and Now. Open"),
        );
      }),
    10_000,
    "Here & Now has a readable scene Turn",
  );

  const mast = element.locator('[data-testid="masthead-here-button"]');
  if (
    (await mast.count()) > 0 &&
    (await mast
      .first()
      .isVisible()
      .catch(() => false))
  ) {
    await mast.first().click();
  } else {
    await element.locator('[data-testid="here-now-bar"]').first().click();
  }
  await element.locator('[data-testid="here-now-panel"]').waitFor({ state: "visible", timeout: 15_000 });
}

async function closeDrawer(element) {
  if (await element.locator('[data-testid="play-drawer"]').count()) {
    await element.locator('[data-testid="drawer-close"]').click();
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
  }
}

async function setReviewBeforeSend(page, enabled) {
  await page.evaluate((value) => {
    const state = window.__MARINARA_HOST__?.stores?.ui?.getState?.();
    state?.setReviewImagePromptsBeforeSend?.(value);
  }, enabled);
}

async function paintOne({
  page,
  element,
  kind,
  personId,
  evidenceDir,
  screenshot,
  secrets,
  generationAttempts,
  previewOnly = false,
}) {
  const result = {
    kind,
    status: "failed",
    generationRouteAttempts: 0,
    automaticRetryAttempts: 0,
    elapsedMs: 0,
    queueWaitMs: 0,
    shown: previewOnly ? null : false,
    workerFailure: null,
    error: null,
    dom: null,
    dimensions: null,
    dimensionEvidenceComplete: null,
  };
  if (kind === "person") {
    await openHere(page, element);
    await element.locator(`[data-testid="paint-person-${personId}"]`).click();
  } else {
    await closeDrawer(element);
    const button = element.locator('[data-testid="paint-place"]').last();
    await button.scrollIntoViewIfNeeded();
    await button.click();
  }
  await element.locator('[data-testid="paint-dialog"]').waitFor({ state: "visible", timeout: 15_000 });
  await setReviewBeforeSend(page, previewOnly);
  const attemptStart = generationAttempts.length;
  const started = Date.now();
  await element.locator('[data-testid="paint-start"]').click();
  if (previewOnly) {
    try {
      await element
        .locator('[data-testid="paint-prompt-review"]')
        .waitFor({ state: "visible", timeout: 30_000 });
      result.status = "passed";
      await page.screenshot({ path: path.join(evidenceDir, `preview-${screenshot}`), fullPage: false });
    } catch (error) {
      result.error = boundedError(error, secrets);
      result.status = "failed";
    }
    result.generationRouteAttempts = generationAttempts.length - attemptStart;
    result.elapsedMs = Date.now() - started;
    result.queueWaitMs = 0;
    await element
      .locator('[data-testid="paint-keep-existing"]')
      .click()
      .catch(() => undefined);
    return result;
  }
  let outcome = "pending";
  try {
    await waitForCondition(
      async () => {
        if ((await element.locator('[data-testid="paint-dialog"]').count()) === 0) {
          outcome = "committed";
          return true;
        }
        if (await element.locator('[data-testid="paint-error"]').count()) {
          outcome = "error";
          return true;
        }
        return false;
      },
      IMAGE_BROWSER_WAIT_MS,
      `${kind} Horde image did not settle within the bounded queue wait`,
    );
  } catch (error) {
    outcome = "error";
    result.error = boundedError(error, secrets);
  }
  result.elapsedMs = Date.now() - started;
  result.queueWaitMs = result.elapsedMs;
  result.generationRouteAttempts = generationAttempts.length - attemptStart;
  if (outcome === "committed") {
    try {
      await waitForCondition(
        async () => {
          const dom = await element.evaluate(
            (host, args) => {
              const root = host.shadowRoot;
              const scope =
                args.kind === "person"
                  ? root?.querySelector(`[data-testid="here-now-panel"] [data-person-id="${args.personId}"]`)
                  : root?.querySelector('[data-testid="scene-art-feature"]');
              const images = [...(scope?.querySelectorAll("img") ?? [])].filter((img) => {
                const src = img.getAttribute("src") ?? "";
                return src.includes("/api/tavola/campaigns/") && src.includes("/art/");
              });
              const img = images.at(-1);
              if (!img) return null;
              const rect = img.getBoundingClientRect();
              const style = getComputedStyle(img);
              const current = new URL(img.currentSrc || img.src, window.location.href);
              return {
                src: img.getAttribute("src") ?? "",
                assetPath: current.pathname,
                assetQuery: current.search,
                complete: img.complete,
                naturalWidth: img.naturalWidth,
                naturalHeight: img.naturalHeight,
                widthAttribute: img.getAttribute("width"),
                heightAttribute: img.getAttribute("height"),
                renderedWidth: rect.width,
                renderedHeight: rect.height,
                objectFit: style.objectFit,
                objectPosition: style.objectPosition,
                imageRendering: style.imageRendering,
              };
            },
            { kind, personId },
          );
          if (dom) result.dom = dom;
          return Boolean(dom?.complete && dom.naturalWidth > 0);
        },
        30_000,
        `${kind} generated painting did not appear as a loaded Tavola asset`,
      );
      result.shown = true;
      result.status = "passed";
      await page.screenshot({ path: path.join(evidenceDir, screenshot), fullPage: false });
    } catch (error) {
      result.error = boundedError(error, secrets);
      result.status = "failed";
    }
  } else {
    result.status = "provider_failure";
    if (!result.error) {
      const text = await element
        .locator('[data-testid="paint-error"]')
        .textContent()
        .catch(() => "");
      result.error = boundedError(text || "The image request failed.", secrets);
    }
    result.workerFailure = result.error;
    if (/compatible Engine/iu.test(result.error ?? "")) result.status = "compatible_engine_required";
    await element
      .locator('[data-testid="paint-keep-existing"]')
      .click()
      .catch(() => undefined);
  }
  return result;
}

async function main() {
  const { engineDir, keyFile, evidenceDir } = requireEnvironment();
  const workDir = path.resolve(
    process.env.TAVOLA_HORDE_WORK_DIR || path.join(os.tmpdir(), `tavola-cp8-horde-${Date.now()}`),
  );
  await mkdir(workDir, { recursive: true });
  await mkdir(evidenceDir, { recursive: true });
  const key = (await readFile(keyFile, "utf8")).trim();
  if (!key) throw new Error("The Stable Horde key file is empty.");
  const credentials = { username: randomCredential(6, "tavola-"), password: randomCredential(24) };
  const scriptedApiKey = randomCredential(12, "tavola-scripted-key-");
  const secrets = [key, credentials.username, credentials.password, scriptedApiKey];
  const previewOnly = process.env.TAVOLA_CP8_PREVIEW_ONLY === "1";
  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    mode: previewOnly ? "free-preview-only" : "bounded-generation",
    status: "failed",
    engine: { commit: null, version: null },
    provider: "Stable Horde",
    model: null,
    fallbackConnectionConfigured: false,
    previewEvidence: [],
    generationEvidence: [],
    commitEvidence: [],
    dimensionEvidenceComplete: null,
    originalPortrait: null,
    peopleFreePlace: null,
    reservationExpiryWaitMs: 0,
    secretsScan: { status: "pending" },
    cleanup: {},
    error: null,
  };
  const previewTasks = [];
  const generationAttempts = [];
  let engineProcess = null;
  let engineBase = null;
  let catalogServer = null;
  let scriptedProvider = null;
  let browser = null;
  let browserContext = null;
  const ctx = {
    root: ROOT,
    engineDir,
    workDir,
    evidenceDir,
    engineBase: null,
    engineProcess: null,
    browser: null,
    browserContext: null,
    credentials,
    scriptedApiKey,
    scriptedProvider: null,
    scriptedConnection: null,
    storedDocumentsDir: path.join(workDir, "data", "storage", "tables", "capability_documents"),
    api(apiPath, options) {
      return apiFetch(ctx.engineBase, apiPath, options);
    },
  };

  try {
    const { commit } = precheckIsolatedEngine(engineDir);
    report.engine.commit = commit;
    const distDir = platformBuildDir(workDir, "horde");
    const build = await runCommand(
      process.execPath,
      ["scripts/build.mjs", "--base-url", CATALOG_BASE_URL, "--out", distDir],
      {
        cwd: ROOT,
        timeoutMs: 120_000,
      },
    );
    if (build.code !== 0) throw new Error("Tavola build for the Horde soak failed.");
    const manifest = JSON.parse(await readFile(path.join(distDir, "package", "manifest.json"), "utf8"));
    const artifactName = `${manifest.id}-${manifest.version}.zip`;
    const certs = await generateCertificates(path.join(workDir, "certs"));
    catalogServer = await startCatalogServer({ distDir, certs, artifactName });
    const port = await findFreePort();
    engineBase = `http://127.0.0.1:${port}`;
    ctx.engineBase = engineBase;
    const env = buildEngineEnv({
      workDir,
      port,
      proxyPort: catalogServer.proxyPort,
      caCert: certs.caCert,
      catalogUrl: CATALOG_URL,
      lanIp: null,
      modelHost: null,
      credentials,
      providerLocalUrlsEnabled: false,
    });
    env.IMAGE_GEN_TIMEOUT_MS = String(IMAGE_ENGINE_TIMEOUT_MS);
    engineProcess = await createEngineProcess({
      engineDir,
      workDir,
      env,
      secrets,
      logName: "horde-engine.log",
    });
    ctx.engineProcess = engineProcess;
    await waitForHealth(engineBase, 180_000, { engineProcess, logPath: engineProcess.logPath });
    const initialHealth = await apiFetch(engineBase, "/api/health");
    report.engine.version = initialHealth.json?.version ?? null;
    const catalog = await apiFetch(engineBase, "/api/capability-packages/catalog");
    const entry = catalog.json?.packages?.find((candidate) => candidate?.manifest?.id === manifest.id);
    if (!entry) throw new Error("The isolated Engine catalog has no Tavola entry.");
    const install = await apiInstallPackage(engineBase, manifest.id, {
      expectedVersion: manifest.version,
      expectedArtifactSha256: entry.artifact.sha256,
      timeoutMs: 90_000,
    });
    if (install.status !== 200) throw new Error(`Tavola install returned HTTP ${install.status}.`);
    await restartEngine(engineBase, engineProcess);
    const { installed } = await apiInstalledPackage(engineBase, manifest.id);
    if (!installed || installed.status !== "active" || installed.readiness !== "ready") {
      throw new Error("Tavola did not become ready in the isolated Engine.");
    }

    await ensureScriptedProviderAndConnection(ctx);
    scriptedProvider = ctx.scriptedProvider;

    // The key travels only from the private file into this account-create call.
    const account = await apiFetch(engineBase, "/api/connection-accounts", {
      method: "POST",
      body: {
        name: "CP8 Stable Horde",
        provider: "image_generation",
        baseUrl: HORDE_BASE_URL,
        apiKey: key,
        model: "stable-diffusion",
      },
      timeoutMs: 30_000,
    });
    if (account.status !== 201 || !account.json?.connectionId) {
      throw new Error(`Stable Horde account creation returned HTTP ${account.status}.`);
    }
    const imageConnectionId = account.json.connectionId;
    const discovered = await apiFetch(
      engineBase,
      `/api/connections/${encodeURIComponent(imageConnectionId)}/models?refresh=true`,
      {
        timeoutMs: HORDE_MODEL_WAIT_MS,
      },
    );
    if (
      discovered.status !== 200 ||
      !Array.isArray(discovered.json?.models) ||
      discovered.json.models.length === 0
    ) {
      throw new Error(
        `Stable Horde model discovery returned HTTP ${discovered.status} with no usable models.`,
      );
    }
    const preferredIds = [
      "Flux.1-Schnell fp8 (Compact)",
      "Z-Image-Turbo",
      "Qwen-Image_fp8",
      "MOSS-Image-SFT",
      "Moss-Image-Base",
    ];
    const selected =
      preferredIds.map((id) => discovered.json.models.find((row) => row?.id === id)).find(Boolean) ??
      discovered.json.models.find((row) => typeof row?.id === "string" && row.id.trim());
    if (!selected) throw new Error("Stable Horde returned no usable image model id.");
    report.model = selected.id;
    const updated = await apiFetch(engineBase, `/api/connections/${encodeURIComponent(imageConnectionId)}`, {
      method: "PATCH",
      body: { name: "CP8 Stable Horde", model: selected.id, imageGenerationSource: "horde" },
    });
    if (updated.status !== 200)
      throw new Error(`Stable Horde model selection returned HTTP ${updated.status}.`);

    // Create a story with the scripted narrator. No owner links are set, so the
    // known NPC exercises an original text-only portrait.
    const created = await apiFetch(engineBase, "/api/tavola/campaigns", {
      method: "POST",
      body: {
        title: "CP8 Horde isolated art",
        premise: "A harbor of stone locks and covered markets.",
        tone: "hopeful mystery",
        writingDirections: "Use concrete places and restrained detail.",
        playerName: "Rowan",
        playerDescription: "A traveler in a plain blue coat.",
        contentBoundaries: "",
        openingPlan: "Reach the old customs hall.",
        narratorConnectionId: ctx.scriptedConnection.id,
        imageConnectionId,
        artDirection: "Ink and watercolour with clear shapes.",
      },
    });
    if (created.status !== 201) throw new Error(`Campaign create returned HTTP ${created.status}.`);
    const campaignId = created.json.campaign.id;
    const opening = await apiFetch(
      engineBase,
      `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/opening`,
      {
        method: "POST",
        body: { requestId: "req-cp8-horde-opening", expectedHeadRequestId: null },
      },
    );
    if (opening.status !== 202) throw new Error(`Campaign opening returned HTTP ${opening.status}.`);
    let openingView = null;
    await waitForCondition(
      async () => {
        const job = await apiFetch(engineBase, `/api/tavola/jobs/${encodeURIComponent(opening.json.jobId)}`);
        openingView = job.json;
        return job.status === 200 && openingView?.status === "committed";
      },
      90_000,
      "scripted campaign opening did not commit",
    );
    const detail = await readCampaignDetail(ctx, campaignId);
    const personId = detail.headTurn.stateAfter.npcs.find((npc) => npc.knownToPlayer === true)?.id;
    if (!personId) throw new Error("The scripted opening has no known original NPC.");

    const launched = await browserProof.launchBrowser(process.env.TAVOLA_PLATFORM_BROWSER_CHANNEL);
    browser = launched.browser;
    ctx.browser = browser;
    browserContext = await ctx.browser.newContext({
      viewport: { width: 1440, height: 900 },
      serviceWorkers: "block",
    });
    ctx.browserContext = browserContext;
    const page = await browserContext.newPage();
    const element = page.locator("marinara-capability-tavola").first();
    page.on("request", (request) => {
      if (request.method() !== "POST") return;
      if (new URL(request.url()).pathname !== "/api/characters/avatar-generation") return;
      const body = request.postDataJSON();
      generationAttempts.push({
        purpose: body?.purpose ?? null,
        width: body?.width ?? null,
        height: body?.height ?? null,
        atMs: Date.now(),
      });
    });
    page.on("response", (response) => {
      if (new URL(response.url()).pathname !== "/api/characters/avatar-generation") return;
      const task = (async () => {
        const request = response.request().postDataJSON();
        const expected = request?.promptOverrides?.[0]?.prompt ?? request?.appearance ?? "";
        const payload = await response.json().catch(() => null);
        report.generationEvidence.push({
          purpose: request?.purpose ?? null,
          httpStatus: response.status(),
          reportedPromptPresent: typeof payload?.prompt === "string" && payload.prompt.trim().length > 0,
          promptMatches: typeof payload?.prompt === "string" ? payload.prompt === expected : null,
          fallbackUsed: hasGenerationFallbackHeader(response.headers()["x-marinara-fallback-used"]),
          requestedWidth: request?.width ?? null,
          requestedHeight: request?.height ?? null,
          returnedWidth: payload?.width ?? null,
          returnedHeight: payload?.height ?? null,
        });
      })().catch(() => undefined);
      previewTasks.push(task);
    });
    page.on("response", (response) => {
      const pathname = new URL(response.url()).pathname;
      if (!/\/api\/tavola\/campaigns\/[^/]+\/art\/jobs\/[^/]+\/commit$/u.test(pathname)) return;
      const task = (async () => {
        const payload = await response.json().catch(() => null);
        report.commitEvidence.push({
          httpStatus: response.status(),
          assetId: payload?.asset?.id ?? null,
          kind: payload?.asset?.kind ?? null,
          mime: payload?.asset?.mime ?? null,
          width: payload?.asset?.width ?? null,
          height: payload?.asset?.height ?? null,
          url: payload?.asset?.url ?? null,
          revision: payload?.revision ?? null,
          replay: payload?.replay ?? null,
        });
      })().catch(() => undefined);
      previewTasks.push(task);
    });
    page.on("response", (response) => {
      if (new URL(response.url()).pathname !== "/api/characters/avatar-generation/preview") return;
      const task = (async () => {
        const request = response.request().postDataJSON();
        const expected = request?.promptOverrides?.[0] ?? {};
        const payload = await response.json().catch(() => null);
        const first = payload?.items?.[0] ?? {};
        report.previewEvidence.push({
          purpose: request?.purpose ?? null,
          httpStatus: response.status(),
          promptMatches: first?.prompt === expected.prompt,
          negativePromptMatches: (first?.negativePrompt ?? "") === (expected.negativePrompt ?? ""),
        });
      })().catch(() => undefined);
      previewTasks.push(task);
    });
    await page.goto(engineBase + "/", { waitUntil: "domcontentloaded", timeout: 60_000 });
    await browserProof.dismissOnboarding(page);
    await browserProof.ensureTavolaOpen(page);
    await browserProof.waitForTavolaScreen(page);
    await openActiveCampaign(page, campaignId);

    // The saved image connection and model were selected through the Engine
    // connection API above. No UI picker is needed for this soak.
    report.originalPortrait = await paintOne({
      page,
      element,
      kind: "person",
      personId,
      evidenceDir,
      screenshot: "horde-original-portrait.png",
      secrets,
      generationAttempts,
      previewOnly,
    });
    if (previewOnly) {
      // Closing review stops heartbeat; restart clears that abandoned reservation
      // without waiting or making any generation request.
      await restartEngine(engineBase, engineProcess);
      await browserProof.reloadTavola(page);
      await openActiveCampaign(page, campaignId);
    } else if (report.originalPortrait.status !== "passed") {
      // No abandon route exists. Waiting for the known reservation deadline is
      // required before the independent place reservation can replace it.
      await new Promise((resolve) => setTimeout(resolve, RESERVATION_EXPIRY_WAIT_MS));
      report.reservationExpiryWaitMs = RESERVATION_EXPIRY_WAIT_MS;
    }
    report.peopleFreePlace = await paintOne({
      page,
      element,
      kind: "place",
      evidenceDir,
      screenshot: "horde-people-free-place.png",
      secrets,
      generationAttempts,
      previewOnly,
    });
    await Promise.allSettled(previewTasks);
    const dimensionResults = [report.originalPortrait, report.peopleFreePlace];
    if (!previewOnly) {
      const positive = (value) => Number.isInteger(value) && value > 0;
      const visible = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;
      for (const result of dimensionResults) {
        const purpose = result.kind === "person" ? "avatar" : "background";
        const assetKind = result.kind === "person" ? "portrait" : "place";
        const generation = [...report.generationEvidence]
          .reverse()
          .find((entry) => entry.purpose === purpose && entry.httpStatus === 200);
        const commit = [...report.commitEvidence]
          .reverse()
          .find((entry) => entry.kind === assetKind && entry.httpStatus === 200);
        const dom = result.dom;
        let commitPath = null;
        let commitQuery = null;
        if (typeof commit?.url === "string") {
          const url = new URL(commit.url, "http://tavola.internal");
          commitPath = url.pathname;
          commitQuery = url.search;
        }
        const domMatchesCommit = Boolean(
          dom && commitPath && dom.assetPath === commitPath && dom.assetQuery === commitQuery,
        );
        const domMatchesCommittedDimensions = Boolean(
          dom && commit && dom.naturalWidth === commit.width && dom.naturalHeight === commit.height,
        );
        const dimensionsAgree = Boolean(
          generation &&
          domMatchesCommittedDimensions &&
          generation.returnedWidth === commit.width &&
          generation.returnedHeight === commit.height,
        );
        const cssEvidenceComplete = Boolean(
          dom &&
          visible(dom.renderedWidth) &&
          visible(dom.renderedHeight) &&
          typeof dom.objectFit === "string" &&
          dom.objectFit &&
          typeof dom.objectPosition === "string" &&
          dom.objectPosition &&
          typeof dom.imageRendering === "string" &&
          dom.imageRendering,
        );
        result.dimensions = {
          requested: {
            width: generation?.requestedWidth ?? null,
            height: generation?.requestedHeight ?? null,
          },
          returned: {
            width: generation?.returnedWidth ?? null,
            height: generation?.returnedHeight ?? null,
          },
          committed: commit
            ? {
                assetId: commit.assetId,
                width: commit.width,
                height: commit.height,
                mime: commit.mime,
                url: commit.url,
              }
            : null,
          dom,
          domMatchesCommit,
          domMatchesCommittedDimensions,
          dimensionsAgree,
        };
        result.dimensionEvidenceComplete = Boolean(
          generation &&
          commit &&
          dom &&
          positive(generation.requestedWidth) &&
          positive(generation.requestedHeight) &&
          positive(generation.returnedWidth) &&
          positive(generation.returnedHeight) &&
          positive(commit.width) &&
          positive(commit.height) &&
          positive(dom.naturalWidth) &&
          positive(dom.naturalHeight) &&
          dom.complete &&
          domMatchesCommit &&
          domMatchesCommittedDimensions &&
          cssEvidenceComplete,
        );
      }
      report.dimensionEvidenceComplete = dimensionResults.every(
        (result) => result.dimensionEvidenceComplete === true,
      );
    }
    const outcomes = [report.originalPortrait.status, report.peopleFreePlace.status];
    if (previewOnly) {
      report.status =
        outcomes.every((status) => status === "passed") &&
        generationAttempts.length === 0 &&
        report.previewEvidence.length === 2 &&
        report.previewEvidence.every((entry) => entry.httpStatus === 200)
          ? "passed"
          : "failed";
    } else {
      const generationsPassed = outcomes.every((status) => status === "passed");
      if (generationsPassed && report.dimensionEvidenceComplete) {
        report.status = "passed";
      } else if (generationsPassed) {
        report.status = "failed";
        report.error = "Dimension evidence was incomplete. No automatic paid retry was made.";
      } else {
        report.status = outcomes.includes("compatible_engine_required")
          ? "compatible_engine_required"
          : "provider_failure";
      }
      if (report.generationEvidence.some((entry) => entry.promptMatches === false)) {
        report.status = "compatible_engine_required";
      }
    }
  } catch (error) {
    report.error = boundedError(error, secrets);
    report.status = "failed";
  } finally {
    if (browserContext) await browserContext.close().catch(() => undefined);
    if (browser) await browser.close().catch(() => undefined);
    report.cleanup.browser = true;
    const stopped = await stopEngine(engineProcess, engineBase).catch(() => ({
      stopped: false,
      healthReachable: true,
    }));
    report.cleanup.engineStopped = stopped.stopped;
    report.cleanup.engineHealthReachable = stopped.healthReachable;
    if (catalogServer) report.cleanup.catalogClosed = await catalogServer.close().catch(() => false);
    if (scriptedProvider)
      report.cleanup.scriptedProviderClosed = await scriptedProvider.close().catch(() => false);
    await Promise.allSettled(previewTasks);
    await writeFile(
      path.join(evidenceDir, "horde-results.json"),
      JSON.stringify(report, null, 2) + "\n",
      "utf8",
    );
    report.secretsScan = await scanEvidenceForSecret(evidenceDir, key);
    if (report.secretsScan.status !== "passed" && report.status === "passed") report.status = "failed";
    await writeFile(
      path.join(evidenceDir, "horde-results.json"),
      JSON.stringify(report, null, 2) + "\n",
      "utf8",
    );
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    console.log(`CP8 Horde soak: ${report.status}; secrets scan: ${report.secretsScan.status}.`);
    if (report.status !== "passed") process.exitCode = 1;
  }
}

await main();
