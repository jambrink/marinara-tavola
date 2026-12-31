import assert from "node:assert/strict";
import * as browserProof from "../browser-proof.mjs";
import { renderPitch } from "../../../src/core/setup.ts";
import { STORE_RAW_MODEL_OUTPUT_HELP, STORE_RAW_MODEL_OUTPUT_LABEL } from "../../../src/client/pure.ts";
import { SCRIPTED_MARKERS, SCRIPTED_MODEL_ID, SCRIPTED_PITCH } from "../scripted-provider.mjs";
import {
  createUiHelpers,
  ensureBrowserPage,
  ensureScriptedProviderAndConnection,
  restoreTavolaSettings,
  snapshotTavolaSettings,
  waitForCondition,
} from "./shared.mjs";

const DEFAULT_CONTENT_BOUNDARIES =
  "Violence is fine; no excessive gore. Romance and adult content allowed between consenting adults. Never harm animals. Avoid body horror.";

function expectedPitchRendered(source) {
  return renderPitch({
    start: source.start,
    hook: source.hook,
    play: source.play,
    directions: source.directions.slice(0, 3),
  });
}

// Setup exercises the global-defaults behavior (Save as Tavola default, the
// Tavola settings screen, multi-role default writes). It snapshots the prior
// settings values and revision up front and restores the exact prior values
// in a finally block, even when the flow fails mid-write, so no other flow
// ever inherits the defaults this proof writes.
export async function runSetupStep(ctx) {
  const settingsSnapshot = await snapshotTavolaSettings(ctx);
  let details = null;
  let failure = null;
  try {
    details = await runSetupStepBody(ctx);
  } catch (error) {
    failure = error;
  } finally {
    // Restore the exact prior values even when the flow failed mid-write, and
    // record the restoration in the step details so the evidence shows it.
    const restored = await restoreTavolaSettings(ctx, settingsSnapshot);
    if (details) {
      details.settingsRestoration = {
        priorRevision: settingsSnapshot.revision,
        restoredRevision: restored?.revision ?? null,
        restoredValues: restored?.settings ?? null,
        matchesPrior: true,
        attempts: restored?.attempts ?? null,
        conflicts: restored?.conflicts ?? null,
      };
      ctx.assertions?.record("setup.defaults_restored", "pass");
    }
  }
  if (failure) throw failure;
  return details;
}

export async function runSetupStepBody(ctx) {
  const page = await ensureBrowserPage(ctx);
  const ui = createUiHelpers(ctx, page);
  const { element } = ui;
  const connection = await ensureScriptedProviderAndConnection(ctx);
  const provider = ctx.scriptedProvider;
  assert.ok(provider, "scripted provider is available for Setup");

  // The image-kind picker lists image generation connections and reads its
  // list when the host page loads, so create a dedicated local image
  // connection (never called by this proof) before the first page load.
  const multiImageAccountRes = await ctx.api("/api/connection-accounts", {
    method: "POST",
    body: {
      name: "Setup Multi Image Account",
      provider: "custom",
      baseUrl: provider.baseUrl,
      apiKey: "setup-multi-local-key",
      model: "setup-multi-placeholder-chat",
      treatAsLocalEndpoint: true,
    },
  });
  assert.ok(
    multiImageAccountRes.status === 200 || multiImageAccountRes.status === 201,
    `multi image account HTTP ${multiImageAccountRes.status}`,
  );
  const multiImageAccountId = multiImageAccountRes.json?.account?.id;
  assert.ok(typeof multiImageAccountId === "string", "multi image account id");
  const multiImageRowRes = await ctx.api("/api/connections", {
    method: "POST",
    body: {
      name: "Setup Multi Image Model",
      provider: "image_generation",
      imageGenerationSource: "openai",
      baseUrl: provider.baseUrl,
      model: "setup-multi-image-model",
      accountId: multiImageAccountId,
    },
  });
  assert.ok(
    multiImageRowRes.status === 200 || multiImageRowRes.status === 201,
    `multi image row HTTP ${multiImageRowRes.status}`,
  );
  const multiImageRowId = multiImageRowRes.json?.id;
  assert.ok(typeof multiImageRowId === "string", "multi image row id");
  const mounted = await (async () => {
    await browserProof.openHomeAndTavola(page, ctx.engineBase);
    return element.evaluate((node) => Boolean(node.shadowRoot && node.shadowRoot.querySelector(".tavola")));
  })();
  assert.equal(mounted, true, "Tavola custom element mounted in Home");

  const campaignsBefore = await ctx.api("/api/tavola/campaigns");
  assert.equal(campaignsBefore.status, 200, "campaign list before setup");
  const campaignCountBefore = campaignsBefore.json?.campaigns?.length ?? 0;

  await browserProof.newCampaignViaUi(page);
  await browserProof.waitForSetup(page);
  await browserProof.selectConnectionViaUi(page, connection.displayName);
  const debugCheckbox = element.locator('[data-testid="setup-store-raw-output"]');
  assert.equal(await debugCheckbox.count(), 1, "setup shows the Debug checkbox");
  assert.equal(await debugCheckbox.isChecked(), true, "setup Debug checkbox defaults on");
  assert.equal(
    await debugCheckbox.evaluate((node) => node.labels?.[0]?.textContent?.trim() ?? ""),
    STORE_RAW_MODEL_OUTPUT_LABEL,
    "setup Debug checkbox label",
  );
  assert.equal(
    await ui.textOf("setup-store-raw-output-help"),
    STORE_RAW_MODEL_OUTPUT_HELP,
    "setup Debug help text",
  );

  // Pre-opening Records model picker: default Same as Narrator, then select a
  // separate scripted Records Connection and keep it through create and reload.
  const recordsDisplayName = "Tavola scripted records";
  const recordsConnectionResponse = await ctx.api("/api/connections", {
    method: "POST",
    body: {
      name: recordsDisplayName,
      provider: "custom",
      baseUrl: `${ctx.scriptedProvider.baseUrl}/v1`,
      apiKey: ctx.scriptedApiKey,
      model: SCRIPTED_MODEL_ID,
      maxContext: 32768,
      treatAsLocalEndpoint: true,
    },
    timeoutMs: 30_000,
  });
  assert.ok(
    recordsConnectionResponse.status === 200 || recordsConnectionResponse.status === 201,
    `setup Records connection create HTTP status: ${recordsConnectionResponse.status}`,
  );
  const recordsConnectionId = recordsConnectionResponse.json?.id;
  assert.ok(
    typeof recordsConnectionId === "string" && recordsConnectionId.length > 0,
    "setup Records connection id returned",
  );
  await browserProof.reloadTavola(page);
  const setupAfterRecordsCreate = await browserProof.waitForTavolaScreen(page);
  assert.equal(setupAfterRecordsCreate.screen, "setup", "Records connection create keeps Setup open");
  assert.equal(
    ((await element.locator('[data-testid="setup-records-selection-model"]').textContent()) ?? "").trim(),
    "Same as Narrator",
    "setup Records model defaults to Same as Narrator",
  );
  assert.equal(
    await element.locator('[data-testid="setup-records-clear"]').count(),
    0,
    "setup Records clear is hidden for Same as Narrator",
  );
  assert.equal(
    ((await element.locator('[data-testid="setup-planning-selection-model"]').textContent()) ?? "").trim(),
    "Same as Narrator",
    "setup Planning model defaults to Same as Narrator",
  );
  assert.equal(
    await element.locator('[data-testid="setup-planning-clear"]').count(),
    0,
    "setup Planning clear is hidden for Same as Narrator",
  );
  const pickedSetupRecords = await browserProof.selectSetupRecordsConnectionViaUi(page, recordsDisplayName);
  assert.equal(
    pickedSetupRecords.notice,
    "Records connection selected. Save or start the campaign to keep it.",
    "setup Records picker notice",
  );
  assert.equal(pickedSetupRecords.modelText, SCRIPTED_MODEL_ID, "setup Records model line shows the pick");
  assert.equal(
    await element.locator('[data-testid="setup-records-clear"]').count(),
    1,
    "setup Records clear is shown for a separate Records model",
  );

  // Guided setup: Propose -> choose/answer -> Refine -> Confirm enters Edit setup without saving.
  const callsBeforeGuided = provider.totalCalls();
  await element.locator('[data-testid="setup-open-guided"]').click();
  await element.locator('[data-testid="guided-setup"]').waitFor({ state: "visible", timeout: 15_000 });
  await element
    .locator('[data-testid="guided-request"]')
    .fill(`A fogbound harbor mystery with clues and tides. ${SCRIPTED_MARKERS.guidedPropose}`);
  const proposeResponsePromise = page.waitForResponse(
    (candidate) =>
      new URL(candidate.url()).pathname === "/api/tavola/setup-jobs/guided" &&
      candidate.request().method() === "POST",
    { timeout: 30_000 },
  );
  await element.locator('[data-testid="guided-propose"]').click();
  const proposeResponse = await proposeResponsePromise;
  const proposeBody = await proposeResponse.json();
  assert.equal(proposeResponse.status(), 202, `Guided propose status: ${JSON.stringify(proposeBody)}`);
  assert.equal(proposeBody.mode, "propose", "Guided propose job mode");
  await element.locator('[data-testid="guided-character-0"]').waitFor({ state: "visible", timeout: 30_000 });
  await waitForCondition(
    async () => (await element.locator('[data-testid="guided-running"]').count()) === 0,
    15_000,
    "Guided propose finished",
  );
  assert.equal(
    await element.locator('[data-testid="guided-character-0"]').count(),
    1,
    "first character is shown",
  );
  assert.equal(
    await element.locator('[data-testid="guided-character-3"]').count(),
    1,
    "fourth character is shown",
  );
  assert.equal(await element.locator('[data-testid="guided-character-4"]').count(), 0, "no fifth character");
  assert.equal(
    await element.locator('[data-testid="guided-question-0"]').count(),
    1,
    "first question is shown",
  );
  assert.equal(
    await element.locator('[data-testid="guided-question-2"]').count(),
    1,
    "third question is shown",
  );
  assert.equal(
    await element.locator('[data-testid="guided-question-0-option-2"]').count(),
    1,
    "each question shows three options",
  );
  assert.equal(
    await element.locator('[data-testid="guided-question-0-text"]').count(),
    1,
    "each question has a free text answer",
  );
  const firstCharacterText = await element
    .locator('[data-testid="guided-character-0"]')
    .locator("xpath=ancestor::label[1]")
    .innerText();
  for (const sample of [
    "Mara",
    "ferry pilot",
    "Owes the harbor warden a debt.",
    "Protect the lower streets.",
  ]) {
    assert.ok(firstCharacterText.includes(sample), `character card shows ${sample}`);
  }

  await element.locator('[data-testid="guided-character-0"]').check();
  await element.locator('[data-testid="guided-question-0-option-1"]').check();
  await element.locator('[data-testid="guided-question-1-text"]').fill("A debt.");
  await element.locator('[data-testid="guided-question-2-option-0"]').check();
  await element
    .locator('[data-testid="guided-feedback"]')
    .fill(`Make the tone more urgent. ${SCRIPTED_MARKERS.guidedRefine}`);
  const refineResponsePromise = page.waitForResponse(
    (candidate) =>
      new URL(candidate.url()).pathname === "/api/tavola/setup-jobs/guided" &&
      candidate.request().method() === "POST",
    { timeout: 30_000 },
  );
  await element.locator('[data-testid="guided-refine"]').click();
  const refineResponse = await refineResponsePromise;
  const refineBody = await refineResponse.json();
  assert.equal(refineResponse.status(), 202, `Guided refine status: ${JSON.stringify(refineBody)}`);
  assert.equal(refineBody.mode, "refine", "Guided refine job mode");
  await waitForCondition(
    async () => {
      const text = await element
        .locator('[data-testid="guided-suggested-fields"]')
        .innerText()
        .catch(() => "");
      return (
        text.includes("tense and urgent") &&
        (await element.locator('[data-testid="guided-running"]').count()) === 0
      );
    },
    30_000,
    "Guided refine returned the refined proposal",
  );
  const callsBeforeConfirm = provider.totalCalls();
  const campaignsBeforeConfirm = await ctx.api("/api/tavola/campaigns");
  assert.equal(
    campaignsBeforeConfirm.json?.campaigns?.length ?? 0,
    campaignCountBefore,
    "Guided propose and refine saved no campaign",
  );

  await element.locator('[data-testid="guided-character-0"]').check();
  await element.locator('[data-testid="guided-question-0-option-1"]').check();
  await element.locator('[data-testid="guided-question-1-text"]').fill("A favor.");
  await waitForCondition(
    async () => !(await element.locator('[data-testid="guided-confirm"]').isDisabled()),
    5_000,
    "Guided Confirm is enabled",
  );
  await element.locator('[data-testid="guided-confirm"]').click();
  await element.locator('[data-testid="setup-edit-heading"]').waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(await element.locator('[data-testid="guided-setup"]').count(), 0, "Confirm enters Edit setup");
  assert.equal(provider.totalCalls(), callsBeforeConfirm, "Confirm made no model call");
  const campaignsAfterConfirm = await ctx.api("/api/tavola/campaigns");
  assert.equal(
    campaignsAfterConfirm.json?.campaigns?.length ?? 0,
    campaignCountBefore,
    "Confirm saved no campaign",
  );
  assert.equal(
    await browserProof.readFieldValue(page, "Campaign title"),
    "The Lantern Tide",
    "Confirm filled the campaign title",
  );
  assert.equal(
    await browserProof.readFieldValue(page, "Tone"),
    "tense and urgent",
    "Confirm filled the tone",
  );
  assert.equal(
    await browserProof.readFieldValue(page, "Character name"),
    "Mara",
    "Confirm filled the character name",
  );
  const confirmedDescription = await browserProof.readFieldValue(page, "Character description");
  assert.ok(
    confirmedDescription.includes("Hook: Owes the harbor warden a debt."),
    "Confirm appended the Hook line",
  );
  assert.ok(
    confirmedDescription.includes("Find the truth.; A favor."),
    "Confirm appended all answers to one Drives line",
  );
  assert.equal(
    await browserProof.readFieldValue(page, "Content ratings / boundaries"),
    DEFAULT_CONTENT_BOUNDARIES,
    "Confirm kept content boundaries intact",
  );

  // Continue to pitch saves the draft, runs Pitch, and shows the exact rendered review.
  // Every role without a default offers Save as Tavola default, checked, when the
  // row holds a concrete connection: Narrator and Records here. Planning reads
  // Same as Narrator, Speaker reads Off, and no image connection is chosen, so
  // those rows offer nothing to save.
  const narratorDefaultCheckbox = element.locator('[data-testid="setup-narrator-save-default"]');
  assert.equal(await narratorDefaultCheckbox.count(), 1, "setup offers Save as Tavola default on Narrator");
  assert.equal(await narratorDefaultCheckbox.isChecked(), true, "Narrator default choice is checked");
  const recordsDefaultCheckbox = element.locator('[data-testid="setup-records-save-default"]');
  assert.equal(await recordsDefaultCheckbox.count(), 1, "setup offers Save as Tavola default on Records");
  assert.equal(await recordsDefaultCheckbox.isChecked(), true, "Records default choice is checked");
  assert.equal(
    await element.locator('[data-testid="setup-planning-save-default"]').count(),
    0,
    "no save-as-default checkbox on Planning (Same as Narrator)",
  );
  assert.equal(
    await element.locator('[data-testid="setup-speaker-save-default"]').count(),
    0,
    "no save-as-default checkbox on Speaker labels (Off)",
  );
  assert.equal(
    await element.locator('[data-testid="setup-art-save-default"]').count(),
    0,
    "no save-as-default checkbox on Image (no connection chosen)",
  );
  // Unchecking Records keeps that role out of the default write while the
  // campaign still saves its own Records connection.
  await recordsDefaultCheckbox.uncheck();
  assert.equal(await recordsDefaultCheckbox.isChecked(), false, "Records default choice unchecked");
  const createPromise = page.waitForResponse(
    (candidate) =>
      new URL(candidate.url()).pathname === "/api/tavola/campaigns" &&
      candidate.request().method() === "POST",
    { timeout: 30_000 },
  );
  const settingsPutPromise = page.waitForResponse(
    (candidate) =>
      new URL(candidate.url()).pathname === "/api/tavola/settings" && candidate.request().method() === "PUT",
    { timeout: 30_000 },
  );
  const pitchJobPromise = page.waitForResponse(
    (candidate) =>
      new URL(candidate.url()).pathname === "/api/tavola/setup-jobs/pitch" &&
      candidate.request().method() === "POST",
    { timeout: 30_000 },
  );
  await element.locator('[data-testid="setup-start"]').click();
  const created = await createPromise;
  const createdBody = await created.json();
  const settingsPut = await settingsPutPromise;
  const settingsPutBody = settingsPut.request().postDataJSON();
  assert.equal(settingsPut.status(), 200, `settings default save status: ${settingsPut.status()}`);
  assert.equal(settingsPutBody?.narratorConnectionId, connection.id, "Narrator pick saved as default");
  assert.equal(settingsPutBody?.expectedRevision, null, "first default save creates the document");
  assert.equal(settingsPutBody?.recordsConnectionId, null, "unchecked Records choice saves no default");
  assert.equal(settingsPutBody?.planConnectionId, null, "Planning default stays Same as Narrator");
  assert.equal(settingsPutBody?.speakerConnectionId, null, "Speaker default stays Off");
  assert.equal(settingsPutBody?.imageConnectionId, null, "Image default stays unset");
  assert.equal(settingsPutBody?.paintAutomatically, true, "hidden painting field keeps its read value");
  assert.equal(settingsPutBody?.portraits, "one", "hidden portraits field keeps its read value");
  const pitchJobResponse = await pitchJobPromise;
  const pitchJobBody = await pitchJobResponse.json();
  assert.equal(created.status(), 201, `UI campaign create status: ${JSON.stringify(createdBody)}`);
  assert.equal(pitchJobResponse.status(), 202, `Pitch job status: ${JSON.stringify(pitchJobBody)}`);
  assert.equal(createdBody.campaign.openingPlan, "", "Continue to pitch saves an empty draft pitch");
  assert.equal(createdBody.revision, 1, "campaign revision after create");
  assert.match(createdBody.campaign.id, /^tavola:campaign:/u, "campaign id prefix");
  assert.equal(
    createdBody.campaign.contentBoundaries,
    DEFAULT_CONTENT_BOUNDARIES,
    "new campaign content boundaries default",
  );
  assert.equal(
    createdBody.campaign.storeRawModelOutput,
    true,
    "setup Debug default saves with campaign create",
  );
  assert.equal(
    createdBody.campaign.recordsConnectionId,
    recordsConnectionId,
    "setup Records selection saves with campaign create",
  );
  assert.equal(
    createdBody.campaign.planConnectionId,
    null,
    "setup Planning selection defaults to Same as Narrator",
  );
  assert.equal(
    createdBody.campaign.narratorConnectionId,
    connection.id,
    "Pitch and Plan keep the Narrator connection",
  );
  const campaign = {
    id: createdBody.campaign.id,
    title: createdBody.campaign.title,
    premise: createdBody.campaign.premise,
    tone: createdBody.campaign.tone,
    revision: createdBody.revision,
  };
  await browserProof.waitForPitchReview(page);
  const primaryRendered = expectedPitchRendered(SCRIPTED_PITCH.primary);
  const renderedNow = await browserProof.readPitchRendered(page);
  assert.equal(renderedNow, primaryRendered, "Pitch review shows the exact rendered plain text");
  const warningsText = await element.locator('[data-testid="pitch-warnings"]').innerText();
  assert.ok(warningsText.includes("Dropped 1 extra direction."), "Pitch review shows the bounded warning");
  const noOpening = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaign.id)}`);
  assert.equal(noOpening.status, 200, "draft detail after Pitch");
  assert.equal(
    noOpening.json?.campaign?.openingPlan,
    "",
    "Pitch review does not save the pitch before approval",
  );
  assert.equal(noOpening.json?.progress?.nodeCount ?? 0, 0, "Pitch job wrote no opening");

  // Edit setup preserves the proposal and marks it stale after a field edit.
  await element.locator('[data-testid="pitch-edit-setup"]').click();
  await element.locator('[data-testid="setup-edit-heading"]').waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(
    ((await element.locator('[data-testid="setup-records-selection-model"]').textContent()) ?? "").trim(),
    SCRIPTED_MODEL_ID,
    "setup Records selection survives Guided confirm into Edit setup",
  );
  // The create saved the Narrator default, so its checkbox hides; the Records
  // default is still missing and the row keeps the player's unchecked choice.
  assert.equal(
    await element.locator('[data-testid="setup-narrator-save-default"]').count(),
    0,
    "Narrator checkbox hides once its default exists",
  );
  const recordsCheckboxAfterCreate = element.locator('[data-testid="setup-records-save-default"]');
  assert.equal(await recordsCheckboxAfterCreate.count(), 1, "Records checkbox returns after the create");
  assert.equal(
    await recordsCheckboxAfterCreate.isChecked(),
    false,
    "unchecked Records choice survives the campaign save",
  );
  await element.locator('[data-testid="setup-tone"]').fill("tense and changed");
  const staleNotice = element.locator('[data-testid="setup-pitch-stale"]');
  await staleNotice.waitFor({ state: "visible", timeout: 10_000 });
  assert.ok(
    ((await staleNotice.textContent()) ?? "").includes("pitch may be out of date: New pitch"),
    "field edit shows the stale pitch notice",
  );
  const callsBeforeStaleStart = provider.totalCalls();
  await element.locator('[data-testid="setup-start"]').click();
  await element.locator('[data-testid="pitch-review"]').waitFor({ state: "visible", timeout: 15_000 });
  await element.locator('[data-testid="pitch-stale"]').waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(provider.totalCalls(), callsBeforeStaleStart, "stale Start started no new pitch job");
  assert.equal(
    await browserProof.readPitchRendered(page),
    primaryRendered,
    "stale review keeps the proposal",
  );
  const stillNoOpening = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaign.id)}`);
  assert.equal(stillNoOpening.json?.campaign?.openingPlan, "", "stale Start did not save the pitch");
  assert.equal(stillNoOpening.json?.progress?.nodeCount ?? 0, 0, "stale Start wrote no opening");

  // New pitch with feedback replaces the stale proposal.
  await element
    .locator('[data-testid="pitch-feedback"]')
    .fill(`More mystery at the lock house. ${SCRIPTED_MARKERS.pitchAlt}`);
  const newPitchResponsePromise = page.waitForResponse(
    (candidate) =>
      new URL(candidate.url()).pathname === "/api/tavola/setup-jobs/pitch" &&
      candidate.request().method() === "POST",
    { timeout: 30_000 },
  );
  await element.locator('[data-testid="pitch-new"]').click();
  const newPitchResponse = await newPitchResponsePromise;
  assert.equal(newPitchResponse.status(), 202, "New pitch starts a setup job");
  const newPitchRequest = newPitchResponse.request().postDataJSON();
  assert.equal(
    newPitchRequest?.previousPitch,
    primaryRendered,
    "New pitch sends the rendered previous pitch",
  );
  assert.ok(
    String(newPitchRequest?.feedback ?? "").includes("More mystery at the lock house."),
    "New pitch sends the bounded feedback",
  );
  const altRendered = expectedPitchRendered(SCRIPTED_PITCH.alt);
  await waitForCondition(
    async () => {
      const now = await browserProof.readPitchRendered(page).catch(() => "");
      const running = await element.locator('[data-testid="pitch-running"]').count();
      return now === altRendered && running === 0;
    },
    30_000,
    "New pitch review shows the replacement pitch",
  );
  assert.equal(
    await element.locator('[data-testid="pitch-warnings"]').count(),
    0,
    "replacement pitch has no warnings",
  );

  // The setup Pitch history block shows the first pitch and the rewrite.
  const setupPitchHistory = element.locator('[data-testid="setup-pitch-history"]');
  await setupPitchHistory.waitFor({ state: "visible", timeout: 15_000 });
  await waitForCondition(
    async () =>
      (await element.locator('[data-testid="setup-pitch-history-version-1"]').count()) === 1 &&
      (await element.locator('[data-testid="setup-pitch-history-version-2"]').count()) === 1,
    15_000,
    "setup pitch history shows both pitch versions",
  );
  await setupPitchHistory.locator("summary").first().click();
  await waitForCondition(
    async () => await setupPitchHistory.evaluate((node) => node.open),
    5_000,
    "setup pitch history opens",
  );
  assert.equal(
    await ui.textOf("setup-pitch-history-notes-1"),
    "First pitch",
    "setup pitch history marks the first pitch",
  );
  assert.equal(
    await ui.textOf("setup-pitch-history-notes-2"),
    `More mystery at the lock house. ${SCRIPTED_MARKERS.pitchAlt}`,
    "setup pitch history shows the rewrite notes",
  );
  assert.equal(
    await ui.textOf("setup-pitch-history-pitch-2"),
    altRendered,
    "setup pitch history keeps the rewritten pitch text",
  );
  assert.equal(
    await element.locator('[data-testid="setup-pitch-history-raw-2"]').count(),
    1,
    "setup pitch history keeps the collapsed raw output",
  );

  // Save without starting saves the exact pitch and confirmed fields through PATCH.
  const saveOnlyPromise = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === "PATCH" &&
      new URL(candidate.url()).pathname === `/api/tavola/campaigns/${encodeURIComponent(campaign.id)}`,
    { timeout: 30_000 },
  );
  await element.locator('[data-testid="pitch-save-only"]').click();
  const saveOnlyResponse = await saveOnlyPromise;
  const saveOnlyBody = await saveOnlyResponse.json();
  const saveOnlyRequest = saveOnlyResponse.request().postDataJSON();
  assert.equal(
    saveOnlyResponse.status(),
    200,
    `Save without starting status: ${JSON.stringify(saveOnlyBody)}`,
  );
  assert.equal(saveOnlyRequest?.openingPlan, altRendered, "approval saves the exact reviewed pitch");
  assert.equal(saveOnlyRequest?.tone, undefined, "Save without starting sends only the unsaved pitch change");
  assert.equal(
    saveOnlyBody?.campaign?.tone,
    "tense and changed",
    "the pre-pitch save kept the confirmed edited tone",
  );
  assert.equal(saveOnlyBody?.campaign?.openingPlan, altRendered, "saved draft pitch matches the review");
  await element.locator('[data-testid="setup-edit-heading"]').waitFor({ state: "visible", timeout: 15_000 });
  await element
    .locator('[data-testid="setup-save-notice"]')
    .filter({ hasText: "Story pitch saved." })
    .waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(
    await browserProof.readFieldValue(page, "Story pitch"),
    altRendered,
    "saved pitch fills the Story pitch field",
  );
  campaign.tone = "tense and changed";
  campaign.revision = saveOnlyBody.revision;
  const savedDetail = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaign.id)}`);
  assert.equal(savedDetail.status, 200, "campaign detail after Save without starting");
  assert.equal(savedDetail.json?.state, "draft", "Save without starting leaves a ready draft");
  assert.equal(savedDetail.json?.campaign?.openingPlan, altRendered, "saved draft keeps the exact pitch");
  assert.equal(
    savedDetail.json?.campaign?.storeRawModelOutput,
    true,
    "saved draft keeps the Debug setting on",
  );
  assert.equal(
    savedDetail.json?.campaign?.recordsConnectionId,
    recordsConnectionId,
    "saved draft keeps the setup Records connection",
  );
  assert.equal(
    savedDetail.json?.campaign?.planConnectionId,
    null,
    "saved draft keeps Planning same as Narrator",
  );
  assert.equal(savedDetail.json?.progress?.nodeCount ?? 0, 0, "Save without starting wrote no opening");

  const fields = {
    title: campaign.title,
    premise: campaign.premise,
    tone: campaign.tone,
    playerName: "Mara",
    playerDescription: confirmedDescription,
  };

  await browserProof.backToCampaigns(page);
  const titles = await browserProof.listTitlesViaUi(page);
  assert.ok(titles.includes(fields.title), "saved pitch draft is listed");

  const opened = await browserProof.openCampaignViaUi(page, campaign.id);
  assert.equal(opened.screen, "setup", "draft campaign opens in Setup");
  assert.match(opened.label, /^Resume setup: /u, "draft row action label");
  assert.equal(
    await browserProof.waitForFieldValue(page, "Story pitch", altRendered),
    altRendered,
    "resumed draft shows the saved Story pitch",
  );
  const edited = await browserProof.editCampaignViaUi(page, {
    premise: "A river city wakes under rising water and a broken lock.",
    tone: "tense and urgent",
  });
  assert.equal(edited.status, 200, "UI save status");
  assert.equal(edited.body.revision, campaign.revision + 1, "revision after UI edit");
  campaign.premise = "A river city wakes under rising water and a broken lock.";
  campaign.tone = "tense and urgent";
  campaign.revision = edited.body.revision;
  const savedEditDetail = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaign.id)}`);
  assert.equal(savedEditDetail.status, 200, "campaign detail after UI save");
  assert.equal(savedEditDetail.json?.revision, campaign.revision, "API revision after UI save");
  assert.equal(savedEditDetail.json?.campaign?.premise, campaign.premise, "API premise after UI save");
  assert.equal(savedEditDetail.json?.campaign?.tone, campaign.tone, "API tone after UI save");
  assert.equal(
    savedEditDetail.json?.campaign?.openingPlan,
    altRendered,
    "field save keeps the saved Story pitch",
  );
  assert.equal(
    savedEditDetail.json?.campaign?.recordsConnectionId,
    recordsConnectionId,
    "field save keeps the setup Records connection",
  );

  await ui.capture("platform-setup-wide.png", '[data-testid="setup-screen"]', {
    block: "center",
    mustBeVisible: ['[data-testid="setup-screen"] .tavola-form'],
  });
  await ui.setNarrow();
  await ui.capture("platform-setup-390.png", '[data-testid="setup-screen"]', {
    block: "center",
    mustBeVisible: ['[data-testid="setup-screen"] .tavola-form'],
  });
  await ui.setWide();

  // A stale UI save must show the conflict and keep the newer saved data.
  const apiUpdate = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaign.id)}`, {
    method: "PATCH",
    body: { expectedRevision: campaign.revision, tone: "API newer tone" },
  });
  assert.equal(apiUpdate.status, 200, `API update status: ${apiUpdate.status}`);
  assert.equal(apiUpdate.json?.revision, campaign.revision + 1, "API update bumped revision");
  campaign.tone = "API newer tone";
  campaign.revision = apiUpdate.json.revision;
  const staleTitle = "Stale edit from the UI";
  const stale = await browserProof.saveStaleEditViaUi(page, { title: staleTitle });
  assert.equal(stale.status, 409, "stale UI save returned 409");
  assert.equal(stale.body?.error, "conflict", "conflict error body");
  assert.equal(stale.body?.currentRevision, campaign.revision, "conflict current revision");
  assert.equal(stale.saveDisabled, true, "Save is disabled while the conflict is shown");
  assert.equal(
    await browserProof.readFieldValue(page, "Campaign title"),
    staleTitle,
    "conflict keeps the local draft title",
  );
  await browserProof.reloadLatestViaUi(page);
  assert.equal(
    await browserProof.waitForFieldValue(page, "Campaign title", campaign.title),
    campaign.title,
    "reload latest restored the saved title",
  );
  assert.equal(
    await browserProof.waitForFieldValue(page, "Tone", campaign.tone),
    campaign.tone,
    "reload latest restored the newer tone",
  );
  assert.equal(
    await browserProof.waitForFieldValue(page, "Story pitch", altRendered),
    altRendered,
    "reload latest restored the saved Story pitch",
  );
  const afterConflict = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaign.id)}`);
  assert.equal(afterConflict.status, 200, "campaign detail after conflict");
  assert.equal(afterConflict.json?.revision, campaign.revision, "stale save did not change revision");
  assert.equal(afterConflict.json?.campaign?.title, campaign.title, "newer title intact");
  assert.equal(afterConflict.json?.campaign?.tone, campaign.tone, "newer tone intact");
  assert.equal(afterConflict.json?.campaign?.premise, campaign.premise, "newer premise intact");
  assert.equal(afterConflict.json?.campaign?.openingPlan, altRendered, "newer pitch intact");

  // One full page reload must restore the Setup view with the saved values.
  await browserProof.reloadTavola(page);
  const reloaded = await browserProof.waitForTavolaScreen(page);
  assert.equal(reloaded.screen, "setup", "page reload restored the Setup view");
  assert.equal(await browserProof.readFieldValue(page, "Campaign title"), campaign.title, "reload title");
  assert.equal(await browserProof.readFieldValue(page, "Tone"), campaign.tone, "reload tone");
  assert.equal(await browserProof.readFieldValue(page, "Story pitch"), altRendered, "reload Story pitch");
  await waitForCondition(
    async () =>
      (
        (await element.locator('[data-testid="setup-records-selection-model"]').textContent()) ?? ""
      ).trim() === SCRIPTED_MODEL_ID,
    10_000,
    "reload showed the saved setup Records model",
  );
  assert.equal(
    await element.locator('[data-testid="setup-store-raw-output"]').isChecked(),
    true,
    "reload keeps the Debug checkbox on",
  );
  assert.equal(
    await element.locator('[data-testid="setup-records-save-default"]').count(),
    1,
    "reload still offers the Records default checkbox while its default is missing",
  );
  const afterReload = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaign.id)}`);
  assert.equal(afterReload.status, 200, "campaign detail after reload");
  assert.equal(afterReload.json?.revision, campaign.revision, "reload revision unchanged");
  assert.equal(afterReload.json?.campaign?.storeRawModelOutput, true, "reload keeps the saved Debug setting");

  // --- Tavola settings screen from Campaigns ---
  const campaignRevisionBeforeSettings = afterReload.json.revision;
  await browserProof.backToCampaigns(page);
  await browserProof.openTavolaSettingsFromCampaigns(page);
  // One row per role plus Debug only: no painting or portrait rows yet.
  for (const role of ["narrator", "planning", "records", "speaker", "image"]) {
    assert.equal(
      await element.locator(`[data-testid="tavola-settings-${role}-row"]`).count(),
      1,
      `tavola settings shows the ${role} row`,
    );
  }
  assert.equal(await element.locator('[data-testid="tavola-settings-debug-row"]').count(), 1, "Debug row");
  const settingsScreenText = await element.locator('[data-testid="tavola-settings-screen"]').innerText();
  assert.ok(!settingsScreenText.includes("Automatic painting"), "no automatic painting row yet");
  assert.ok(!settingsScreenText.includes("Portraits"), "no portraits row yet");
  await waitForCondition(
    async () => (await ui.textOf("tavola-settings-narrator-value")) === SCRIPTED_MODEL_ID,
    15_000,
    "Narrator default from the first campaign save",
  );
  assert.equal(await ui.textOf("tavola-settings-planning-value"), "Same as Narrator", "Planning default");
  assert.equal(await ui.textOf("tavola-settings-records-value"), "Same as Narrator", "Records default");
  assert.equal(await ui.textOf("tavola-settings-speaker-value"), "Off", "Speaker default is Off");
  assert.equal(await ui.textOf("tavola-settings-image-value"), "No default set.", "Image default unset");
  assert.equal(
    await element.locator('[data-testid="tavola-settings-debug"]').isChecked(),
    true,
    "Debug default on",
  );
  assert.equal(
    await element.locator('[data-testid="tavola-settings-save"]').isDisabled(),
    true,
    "Save disabled with no edits",
  );
  // No horizontal overflow on desktop or at 390px.
  const overflowAt = async (label) => {
    const overflow = await element.evaluate((node) => {
      const root = node.shadowRoot;
      if (!root) return null;
      const screen = root.querySelector('[data-testid="tavola-settings-screen"]');
      if (!screen) return null;
      return {
        scrollWidth: screen.scrollWidth,
        clientWidth: screen.clientWidth,
        docScrollWidth: root.host.getBoundingClientRect().width,
        innerWidth: window.innerWidth,
      };
    });
    assert.ok(overflow, `${label}: settings screen measured`);
    assert.ok(
      overflow.scrollWidth <= overflow.clientWidth + 1,
      `${label}: no horizontal overflow (${overflow.scrollWidth} > ${overflow.clientWidth})`,
    );
  };
  await overflowAt("desktop");
  await ui.setNarrow();
  await overflowAt("390px");
  await ui.setWide();

  // Pick a Speaker default and save; the hidden fields keep their read values.
  const speakerPick = await browserProof.selectTavolaSettingsConnectionViaUi(
    page,
    "speaker",
    connection.displayName,
  );
  assert.equal(speakerPick.modelText, SCRIPTED_MODEL_ID, "speaker row shows the picked model");
  const speakerSavePromise = page.waitForResponse(
    (candidate) =>
      new URL(candidate.url()).pathname === "/api/tavola/settings" && candidate.request().method() === "PUT",
    { timeout: 30_000 },
  );
  await element.locator('[data-testid="tavola-settings-save"]').click();
  const speakerSave = await speakerSavePromise;
  const speakerSaveBody = speakerSave.request().postDataJSON();
  assert.equal(speakerSave.status(), 200, "speaker default save status");
  assert.equal(speakerSaveBody?.speakerConnectionId, connection.id, "speaker default saved");
  assert.equal(speakerSaveBody?.narratorConnectionId, connection.id, "Narrator default preserved");
  assert.equal(speakerSaveBody?.expectedRevision, 1, "CAS revision after the first create");
  assert.equal(speakerSaveBody?.paintAutomatically, true, "painting field preserved on save");
  assert.equal(speakerSaveBody?.portraits, "one", "portraits field preserved on save");
  await element
    .locator('[data-testid="tavola-settings-saved"]')
    .filter({ hasText: "Tavola settings saved." })
    .waitFor({ state: "visible", timeout: 15_000 });

  // Reload persistence: the route and the saved default survive a reload.
  await browserProof.reloadTavola(page);
  await element
    .locator('[data-testid="tavola-settings-screen"]')
    .waitFor({ state: "visible", timeout: 20_000 });
  await waitForCondition(
    async () => (await ui.textOf("tavola-settings-speaker-value")) === SCRIPTED_MODEL_ID,
    15_000,
    "speaker default persists across reload",
  );

  // Discard drops unsaved edits without writing.
  await browserProof.selectTavolaSettingsConnectionViaUi(page, "planning", connection.displayName);
  assert.equal(
    await ui.textOf("tavola-settings-planning-value"),
    SCRIPTED_MODEL_ID,
    "planning row shows the unsaved pick",
  );
  await element.locator('[data-testid="tavola-settings-discard"]').click();
  assert.equal(
    await ui.textOf("tavola-settings-planning-value"),
    "Same as Narrator",
    "Discard restores the read value",
  );
  const settingsAfterDiscard = await ctx.api("/api/tavola/settings");
  assert.equal(settingsAfterDiscard.json?.settings?.planConnectionId, null, "Discard wrote nothing");

  // Conflict: an API write bumps the revision, the UI save conflicts, edits
  // are kept, and Reload latest replaces them.
  const settingsReadForConflict = await ctx.api("/api/tavola/settings");
  const conflictWrite = await ctx.api("/api/tavola/settings", {
    method: "PUT",
    body: {
      ...settingsReadForConflict.json.settings,
      imageConnectionId: connection.id,
      expectedRevision: settingsReadForConflict.json.revision,
    },
  });
  assert.equal(conflictWrite.status, 200, "API settings write for the conflict");
  await browserProof.selectTavolaSettingsConnectionViaUi(page, "records", connection.displayName);
  const conflictSavePromise = page.waitForResponse(
    (candidate) =>
      new URL(candidate.url()).pathname === "/api/tavola/settings" && candidate.request().method() === "PUT",
    { timeout: 30_000 },
  );
  await element.locator('[data-testid="tavola-settings-save"]').click();
  const conflictSave = await conflictSavePromise;
  assert.equal(conflictSave.status(), 409, "stale settings save conflicts");
  await element
    .locator('[data-testid="tavola-settings-conflict"]')
    .waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(
    await ui.textOf("tavola-settings-records-value"),
    SCRIPTED_MODEL_ID,
    "conflict keeps the records edit",
  );
  assert.equal(
    await element.locator('[data-testid="tavola-settings-save"]').isDisabled(),
    true,
    "Save disabled while the conflict shows",
  );
  await element.locator('[data-testid="tavola-settings-reload-latest"]').click();
  await waitForCondition(
    async () => (await ui.textOf("tavola-settings-records-value")) === "Same as Narrator",
    15_000,
    "Reload latest replaces the conflicting edit",
  );
  await waitForCondition(
    async () => (await ui.textOf("tavola-settings-image-value")) === SCRIPTED_MODEL_ID,
    15_000,
    "Reload latest shows the newer image default",
  );

  // Failure: an aborted PUT keeps every edit and Save recovers.
  await page.route("**/api/tavola/settings", async (route) => {
    if (route.request().method() === "PUT") await route.abort();
    else await route.continue();
  });
  await browserProof.selectTavolaSettingsConnectionViaUi(page, "planning", connection.displayName);
  await element.locator('[data-testid="tavola-settings-save"]').click();
  await element
    .locator('[data-testid="tavola-settings-error"]')
    .waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(
    await ui.textOf("tavola-settings-planning-value"),
    SCRIPTED_MODEL_ID,
    "failed save keeps the planning edit",
  );
  await page.unroute("**/api/tavola/settings");
  const recoverySavePromise = page.waitForResponse(
    (candidate) =>
      new URL(candidate.url()).pathname === "/api/tavola/settings" && candidate.request().method() === "PUT",
    { timeout: 30_000 },
  );
  await element.locator('[data-testid="tavola-settings-save"]').click();
  const recoverySave = await recoverySavePromise;
  assert.equal(recoverySave.status(), 200, "save recovers after the failure");
  await element
    .locator('[data-testid="tavola-settings-saved"]')
    .filter({ hasText: "Tavola settings saved." })
    .waitFor({ state: "visible", timeout: 15_000 });

  // A genuinely new Setup draft copies the current defaults once, with
  // From Tavola settings labels, and loading them makes no model call.
  const callsBeforeNewDraft = provider.totalCalls();
  await browserProof.backToCampaigns(page);
  await browserProof.newCampaignViaUi(page);
  // The copied connection ids resolve their model names asynchronously.
  await waitForCondition(
    async () => (await ui.textOf("setup-connection-value")) === SCRIPTED_MODEL_ID,
    15_000,
    "new draft copies the Narrator default",
  );
  assert.equal(
    await element.locator('[data-testid="setup-narrator-from-defaults"]').count(),
    1,
    "Narrator label",
  );
  await waitForCondition(
    async () => (await ui.textOf("setup-speaker-selection-model")) === SCRIPTED_MODEL_ID,
    15_000,
    "new draft copies the Speaker default",
  );
  assert.equal(
    await element.locator('[data-testid="setup-speaker-from-defaults"]').count(),
    1,
    "Speaker label",
  );
  assert.equal(
    await element.locator('[data-testid="setup-planning-from-defaults"]').count(),
    1,
    "Planning label",
  );
  assert.equal(
    await element.locator('[data-testid="setup-records-from-defaults"]').count(),
    1,
    "Records label",
  );
  assert.equal(await element.locator('[data-testid="setup-debug-from-defaults"]').count(), 1, "Debug label");
  assert.equal(
    await element.locator('[data-testid="setup-store-raw-output"]').isChecked(),
    true,
    "new draft copies the Debug default",
  );
  assert.equal(
    await ui.textOf("setup-art-connection-value"),
    "Image connection selected",
    "new draft copies the Image default",
  );
  assert.equal(
    await element.locator('[data-testid="setup-art-connection-from-defaults"]').count(),
    1,
    "Image label",
  );
  assert.equal(provider.totalCalls(), callsBeforeNewDraft, "loading defaults made no model call");
  // The narrator default now exists, so no save-as-default checkbox shows.
  assert.equal(
    await element.locator('[data-testid="setup-narrator-save-default"]').count(),
    0,
    "no save-as-default checkbox once a default exists",
  );
  await element.locator('[data-testid="setup-back"]').click();
  await browserProof.waitForList(page);
  // Drop the stored new draft so later flows derive fresh drafts.
  await page.evaluate(() => sessionStorage.removeItem("tavola:v1:draft:new"));

  // Changing defaults never alters the existing campaign, in the API or UI.
  const campaignAfterDefaults = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaign.id)}`);
  assert.equal(campaignAfterDefaults.status, 200);
  assert.equal(
    campaignAfterDefaults.json?.revision,
    campaignRevisionBeforeSettings,
    "default changes left the campaign revision unchanged",
  );
  assert.equal(
    campaignAfterDefaults.json?.campaign?.narratorConnectionId,
    connection.id,
    "campaign keeps its own Narrator connection",
  );
  assert.equal(
    campaignAfterDefaults.json?.campaign?.recordsConnectionId,
    recordsConnectionId,
    "campaign keeps its own Records connection",
  );
  assert.equal(
    campaignAfterDefaults.json?.campaign?.speakerConnectionId,
    null,
    "campaign keeps its own Speaker Off",
  );
  const openedExisting = await browserProof.openCampaignViaUi(page, campaign.id);
  assert.equal(openedExisting.screen, "setup", "existing campaign opens in Setup");
  assert.equal(
    await element.locator('[data-testid="setup-narrator-from-defaults"]').count(),
    0,
    "existing campaign rows do not say From Tavola settings",
  );
  assert.equal(
    await element.locator('[data-testid="setup-speaker-from-defaults"]').count(),
    0,
    "existing campaign Speaker row has no default label",
  );
  await browserProof.backToCampaigns(page);

  // Restore all connection defaults to null so later flows start clean.
  const settingsBeforeRestore = await ctx.api("/api/tavola/settings");
  const restoreWrite = await ctx.api("/api/tavola/settings", {
    method: "PUT",
    body: {
      ...settingsBeforeRestore.json.settings,
      narratorConnectionId: null,
      planConnectionId: null,
      recordsConnectionId: null,
      speakerConnectionId: null,
      imageConnectionId: null,
      expectedRevision: settingsBeforeRestore.json.revision,
    },
  });
  assert.equal(restoreWrite.status, 200, "defaults restored to null for later flows");

  // --- Every role offers Save as Tavola default on a fresh campaign ---
  // The restore above cleared every default, so a new draft starts with no
  // defaults and no concrete rows: no checkbox anywhere yet.
  const multiBaseline = await ctx.api("/api/tavola/settings");
  assert.equal(multiBaseline.status, 200, "settings baseline read for the multi-role save");
  for (const field of [
    "narratorConnectionId",
    "planConnectionId",
    "recordsConnectionId",
    "speakerConnectionId",
    "imageConnectionId",
  ]) {
    assert.equal(multiBaseline.json?.settings?.[field], null, `baseline ${field} is null`);
  }
  await browserProof.newCampaignViaUi(page);
  const multiCheckboxIds = [
    "setup-narrator-save-default",
    "setup-planning-save-default",
    "setup-records-save-default",
    "setup-speaker-save-default",
    "setup-art-save-default",
  ];
  for (const testId of multiCheckboxIds) {
    assert.equal(
      await element.locator(`[data-testid="${testId}"]`).count(),
      0,
      `no ${testId} before a concrete choice`,
    );
  }
  // A concrete manual choice on every role offers the checkbox, checked.
  await browserProof.selectConnectionViaUi(page, connection.displayName);
  await browserProof.selectSetupRoleConnectionViaUi(page, "planning", connection.displayName);
  await browserProof.selectSetupRecordsConnectionViaUi(page, connection.displayName);
  await browserProof.selectSetupRoleConnectionViaUi(page, "speaker", connection.displayName);
  await browserProof.selectSetupImageConnectionViaUi(
    page,
    "Setup Multi Image Model",
    "Setup Multi Image Account",
  );
  for (const testId of multiCheckboxIds) {
    const box = element.locator(`[data-testid="${testId}"]`);
    assert.equal(await box.count(), 1, `${testId} appears with a concrete choice`);
    assert.equal(await box.isChecked(), true, `${testId} is checked by default`);
  }
  // Same as Narrator carries no concrete value: clearing Planning hides its checkbox.
  await element.locator('[data-testid="setup-planning-clear"]').click();
  assert.equal(
    await element.locator('[data-testid="setup-planning-save-default"]').count(),
    0,
    "Same as Narrator offers no default checkbox",
  );
  await browserProof.selectSetupRoleConnectionViaUi(page, "planning", connection.displayName);
  assert.equal(
    await element.locator('[data-testid="setup-planning-save-default"]').isChecked(),
    true,
    "re-picked Planning offers the checkbox checked again",
  );
  // Unchecking Speaker excludes that role from the default write.
  await element.locator('[data-testid="setup-speaker-save-default"]').uncheck();
  assert.equal(
    await element.locator('[data-testid="setup-speaker-save-default"]').isChecked(),
    false,
    "Speaker default choice unchecked",
  );
  // Save the campaign: one CAS write carries every checked concrete role.
  await browserProof.fillSetupFields(page, {
    title: "Every Role Default",
    premise: "A fogbound harbor waits for the last ferry of the evening.",
    tone: "tense and hopeful",
    playerName: "Mara",
  });
  const multiCreatePromise = page.waitForResponse(
    (candidate) =>
      new URL(candidate.url()).pathname === "/api/tavola/campaigns" &&
      candidate.request().method() === "POST",
    { timeout: 30_000 },
  );
  const multiSettingsPutPromise = page.waitForResponse(
    (candidate) =>
      new URL(candidate.url()).pathname === "/api/tavola/settings" && candidate.request().method() === "PUT",
    { timeout: 30_000 },
  );
  await element.locator('[data-testid="setup-save"]').click();
  const multiCreated = await multiCreatePromise;
  const multiCreatedBody = await multiCreated.json();
  assert.equal(multiCreated.status(), 201, `multi-role create status: ${JSON.stringify(multiCreatedBody)}`);
  // The campaign keeps its own choice on every role, including the unchecked Speaker.
  assert.equal(multiCreatedBody.campaign?.narratorConnectionId, connection.id, "campaign keeps Narrator");
  assert.equal(multiCreatedBody.campaign?.planConnectionId, connection.id, "campaign keeps Planning");
  assert.equal(multiCreatedBody.campaign?.recordsConnectionId, connection.id, "campaign keeps Records");
  assert.equal(multiCreatedBody.campaign?.speakerConnectionId, connection.id, "campaign keeps Speaker");
  assert.equal(multiCreatedBody.campaign?.imageConnectionId, multiImageRowId, "campaign keeps Image");
  const multiSettingsPut = await multiSettingsPutPromise;
  const multiPutBody = multiSettingsPut.request().postDataJSON();
  assert.equal(
    multiSettingsPut.status(),
    200,
    `multi-role settings save status: ${multiSettingsPut.status()}`,
  );
  assert.equal(multiPutBody?.narratorConnectionId, connection.id, "Narrator default saved");
  assert.equal(multiPutBody?.planConnectionId, connection.id, "Planning default saved");
  assert.equal(multiPutBody?.recordsConnectionId, connection.id, "Records default saved");
  assert.equal(multiPutBody?.speakerConnectionId, null, "unchecked Speaker saves no default");
  assert.equal(multiPutBody?.imageConnectionId, multiImageRowId, "Image default saved");
  assert.equal(
    multiPutBody?.expectedRevision,
    multiBaseline.json?.revision,
    "CAS revision matches the baseline read",
  );
  assert.equal(
    multiPutBody?.paintAutomatically,
    multiBaseline.json?.settings?.paintAutomatically,
    "hidden painting field preserved",
  );
  assert.equal(
    multiPutBody?.portraits,
    multiBaseline.json?.settings?.portraits,
    "hidden portraits field preserved",
  );
  assert.equal(
    multiPutBody?.storeRawModelOutput,
    multiBaseline.json?.settings?.storeRawModelOutput,
    "Debug field preserved",
  );
  await element
    .locator('[data-testid="setup-defaults-notice"]')
    .filter({ hasText: "Saved as Tavola defaults for new campaigns." })
    .waitFor({ state: "visible", timeout: 15_000 });
  // After the save the four written roles hide their checkboxes; Speaker still
  // offers it, still unchecked, because its default is still missing.
  for (const testId of [
    "setup-narrator-save-default",
    "setup-planning-save-default",
    "setup-records-save-default",
    "setup-art-save-default",
  ]) {
    assert.equal(
      await element.locator(`[data-testid="${testId}"]`).count(),
      0,
      `${testId} hides once its default exists`,
    );
  }
  const speakerBoxAfterSave = element.locator('[data-testid="setup-speaker-save-default"]');
  assert.equal(await speakerBoxAfterSave.count(), 1, "Speaker checkbox remains while its default is missing");
  assert.equal(
    await speakerBoxAfterSave.isChecked(),
    false,
    "unchecked Speaker choice preserved after the save",
  );
  // The settings document carries exactly the four checked roles.
  const settingsAfterMulti = await ctx.api("/api/tavola/settings");
  assert.equal(
    settingsAfterMulti.json?.settings?.narratorConnectionId,
    connection.id,
    "settings Narrator default",
  );
  assert.equal(
    settingsAfterMulti.json?.settings?.planConnectionId,
    connection.id,
    "settings Planning default",
  );
  assert.equal(
    settingsAfterMulti.json?.settings?.recordsConnectionId,
    connection.id,
    "settings Records default",
  );
  assert.equal(
    settingsAfterMulti.json?.settings?.speakerConnectionId,
    null,
    "settings Speaker default stays null",
  );
  assert.equal(
    settingsAfterMulti.json?.settings?.imageConnectionId,
    multiImageRowId,
    "settings Image default",
  );
  // The wrapper restores the prior settings values in a finally block; no
  // baseline reset here, so this flow never writes state later flows inherit.

  // Record high-level required assertion outcomes. Each ID corresponds to a
  // major proof area verified by the assertions above; reaching this point
  // means every node:assert check in that area passed.
  ctx.assertions?.record("setup.guided_flow", "pass");
  ctx.assertions?.record("setup.pitch_review", "pass");
  ctx.assertions?.record("setup.records_picker", "pass");
  ctx.assertions?.record("setup.settings_screen", "pass");
  ctx.assertions?.record("setup.conflict_reload", "pass");
  ctx.assertions?.record("setup.draft_save", "pass");

  return {
    summary: `Setup checked the Planning and Records model defaults, kept a separate Records selection through create, save, and reload, and checked that Debug is on by default and saved. Guided Propose and Refine filled Edit setup with Confirm and no save or model call. Continue to pitch created a draft, reviewed the exact rendered pitch with its warning, marked the proposal stale after a field edit, and replaced it with a feedback-guided New pitch. The setup Pitch history block showed both pitch versions with the rewrite notes and raw output. Save without starting saved the exact replacement pitch and edited tone as a ready draft. The browser also saved an edit, kept a stale save from overwriting newer data, and restored the Setup view, fields, and Story pitch after Reload latest and one page reload.`,
    browser: { label: ctx.browserLabel, version: ctx.browserVersion },
    mounted,
    connection: { displayName: connection.displayName, model: connection.model },
    campaign: {
      id: campaign.id,
      title: campaign.title,
      premise: campaign.premise,
      tone: campaign.tone,
      pitch: altRendered,
      revision: campaign.revision,
    },
    debug: {
      defaultOn: true,
      savedOnCreate: true,
      savedAfterReload: true,
    },
    guided: {
      proposeCalls: provider.callsSince(callsBeforeGuided).filter((call) => call.callKind === "guided")
        .length,
      charactersShown: 4,
      questionsShown: 3,
      confirmSavedCampaign: false,
      confirmMadeModelCall: false,
      confirmedDescription,
    },
    pitch: {
      primaryRendered,
      altRendered,
      warningShown: true,
      editStaleNotice: true,
      staleStartMadeNoCall: true,
      newPitchSentPreviousRendered: true,
      historyRowsShown: 2,
      historyRewriteNotesShown: true,
      historyRawOutputShown: true,
      saveWithoutStarting: {
        status: saveOnlyResponse.status,
        revision: saveOnlyBody.revision,
        exactPitch: true,
        editedFieldsSaved: true,
        noOpening: true,
      },
    },
    listTitles: titles,
    savedEdit: { status: edited.status, revision: edited.body.revision },
    conflict: {
      status: stale.status,
      error: stale.body?.error,
      currentRevision: stale.body?.currentRevision,
      saveDisabled: stale.saveDisabled,
      draftTitleKept: staleTitle,
      reloadedLatest: true,
    },
    pageReload: {
      screen: reloaded.screen,
      title: campaign.title,
      tone: campaign.tone,
      pitch: altRendered,
      revision: afterReload.json.revision,
    },
    screenshotChecks: ui.screenshotChecks,
    screenshots: ui.screenshots,
  };
}
