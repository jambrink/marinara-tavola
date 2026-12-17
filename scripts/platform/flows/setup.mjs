import assert from "node:assert/strict";
import * as browserProof from "../browser-proof.mjs";
import { createUiHelpers, ensureBrowserPage } from "./shared.mjs";

const DEFAULT_CONTENT_BOUNDARIES =
  "Violence is fine; no excessive gore. Romance and adult content allowed between consenting adults. Never harm animals. Avoid body horror.";

export async function runSetupStep(ctx) {
  const page = await ensureBrowserPage(ctx);
  const ui = createUiHelpers(ctx, page);
  const { element } = ui;
  const mounted = await (async () => {
    await browserProof.openHomeAndTavola(page, ctx.engineBase);
    return element.evaluate((node) => Boolean(node.shadowRoot && node.shadowRoot.querySelector(".tavola")));
  })();
  assert.equal(mounted, true, "Tavola custom element mounted in Home");

  const fields = {
    title: "The Flooded City",
    premise: "A river city wakes under rising water.",
    tone: "tense and hopeful",
    playerName: "Mara",
    playerDescription: "A ferry pilot with a borrowed lantern.",
  };
  const created = await browserProof.createCampaignViaUi(page, fields);
  assert.equal(created.body.revision, 1, "campaign revision after create");
  assert.match(created.body.campaign.id, /^tavola:campaign:/u, "campaign id prefix");
  assert.equal(
    created.body.campaign.contentBoundaries,
    DEFAULT_CONTENT_BOUNDARIES,
    "new campaign content boundaries default",
  );
  const campaign = {
    id: created.body.campaign.id,
    ...fields,
    revision: created.body.revision,
  };
  await browserProof.backToCampaigns(page);
  const titles = await browserProof.listTitlesViaUi(page);
  assert.ok(titles.includes(fields.title), "created campaign is listed");

  const opened = await browserProof.openCampaignViaUi(page, fields.title);
  assert.equal(opened.screen, "setup", "draft campaign opens in Setup");
  assert.match(opened.label, /^Resume setup: /u, "draft row action label");
  const edited = await browserProof.editCampaignViaUi(page, {
    premise: "A river city wakes under rising water and a broken lock.",
    tone: "tense and urgent",
  });
  assert.equal(edited.status, 200, "UI save status");
  assert.equal(edited.body.revision, 2, "revision after UI edit");
  campaign.premise = "A river city wakes under rising water and a broken lock.";
  campaign.tone = "tense and urgent";
  campaign.revision = edited.body.revision;
  const savedDetail = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaign.id)}`);
  assert.equal(savedDetail.status, 200, "campaign detail after UI save");
  assert.equal(savedDetail.json?.revision, campaign.revision, "API revision after UI save");
  assert.equal(savedDetail.json?.campaign?.premise, campaign.premise, "API premise after UI save");
  assert.equal(savedDetail.json?.campaign?.tone, campaign.tone, "API tone after UI save");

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
  const afterConflict = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaign.id)}`);
  assert.equal(afterConflict.status, 200, "campaign detail after conflict");
  assert.equal(afterConflict.json?.revision, campaign.revision, "stale save did not change revision");
  assert.equal(afterConflict.json?.campaign?.title, campaign.title, "newer title intact");
  assert.equal(afterConflict.json?.campaign?.tone, campaign.tone, "newer tone intact");
  assert.equal(afterConflict.json?.campaign?.premise, campaign.premise, "newer premise intact");

  // One full page reload must restore the Setup view with the saved values.
  await browserProof.reloadTavola(page);
  const reloaded = await browserProof.waitForTavolaScreen(page);
  assert.equal(reloaded.screen, "setup", "page reload restored the Setup view");
  assert.equal(await browserProof.readFieldValue(page, "Campaign title"), campaign.title, "reload title");
  assert.equal(await browserProof.readFieldValue(page, "Tone"), campaign.tone, "reload tone");
  const afterReload = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaign.id)}`);
  assert.equal(afterReload.status, 200, "campaign detail after reload");
  assert.equal(afterReload.json?.revision, campaign.revision, "reload revision unchanged");

  return {
    summary: `The browser created one campaign, saved an edit at revision ${edited.body.revision}, and kept a stale save from overwriting newer data. Reload latest and one page reload restored the Setup view and saved fields.`,
    browser: { label: ctx.browserLabel, version: ctx.browserVersion },
    mounted,
    campaign: {
      id: campaign.id,
      title: campaign.title,
      premise: campaign.premise,
      tone: campaign.tone,
      revision: campaign.revision,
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
      revision: afterReload.json.revision,
    },
    screenshotChecks: ui.screenshotChecks,
    screenshots: ui.screenshots,
  };
}
