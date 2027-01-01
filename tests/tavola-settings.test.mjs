import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_TAVOLA_SETTINGS } from "../src/core/settings.ts";
import { validateCampaignCreateInput } from "../src/core/campaign.ts";
import {
  TAVOLA_ROLE_SETTING_FIELD,
  TAVOLA_SETTING_ROLES,
  buildSaveAsDefaultSettingsBody,
  buildSetupCreateInput,
  buildSetupPatchInput,
  campaignDraftFillUntouchedFromDefaults,
  campaignDraftFromDefaults,
  campaignToDraft,
  emptyCampaignDraft,
  emptyCampaignFields,
  parseStoredCampaignDraft,
  parseStoredRoute,
  saveAsDefaultChoices,
  saveAsDefaultVisible,
  saveAsDefaultWriteNeeded,
  setDraftSaveAsDefault,
  serializeCampaignDraft,
  serializeStoredRoute,
  setDraftDebugValue,
  setDraftRoleValue,
  tavaRoleDefault,
  tavaSettingsDirty,
  tavaSettingsEditBegin,
  tavaSettingsEditDiscard,
  tavaSettingsEditSaveConflict,
  tavaSettingsEditSaveFailure,
  tavaSettingsEditSaveStart,
  tavaSettingsEditSaveSuccess,
  tavaSettingsEditSetDebug,
  tavaSettingsEditSetPortraits,
  tavaSettingsEditSetRole,
  tavaSettingsSaveBody,
} from "../src/client/pure.ts";
import { artRequestCostCopy } from "../src/core/art-generation.ts";
import { ART_REQUEST_COST_COPY, ART_REQUEST_COST_COPY_TWO } from "../src/core/art.ts";

function settings(overrides = {}) {
  return {
    ...DEFAULT_TAVOLA_SETTINGS,
    narratorConnectionId: "conn-narrator",
    planConnectionId: null,
    recordsConnectionId: "conn-records",
    speakerConnectionId: "conn-speaker",
    imageConnectionId: "conn-image",
    storeRawModelOutput: false,
    paintAutomatically: true,
    portraits: "two",
    ...overrides,
  };
}

test("role mapping covers the five model defaults", () => {
  assert.deepEqual([...TAVOLA_SETTING_ROLES], ["narrator", "planning", "records", "speaker", "image"]);
  assert.deepEqual(TAVOLA_ROLE_SETTING_FIELD, {
    narrator: "narratorConnectionId",
    planning: "planConnectionId",
    records: "recordsConnectionId",
    speaker: "speakerConnectionId",
    image: "imageConnectionId",
  });
});

test("a genuinely new draft copies all five model defaults and Debug once", () => {
  const defaults = settings();
  const draft = campaignDraftFromDefaults(emptyCampaignFields(), defaults);
  assert.equal(draft.narratorConnectionId, "conn-narrator");
  assert.equal(draft.planConnectionId, null);
  assert.equal(draft.recordsConnectionId, "conn-records");
  assert.equal(draft.speakerConnectionId, "conn-speaker");
  assert.equal(draft.storeRawModelOutput, false);
  assert.deepEqual(draft.defaultSources, {
    narrator: true,
    planning: true,
    records: true,
    speaker: true,
    debug: true,
  });
  // Null defaults keep their meanings: Same as Narrator and Off.
  assert.equal(tavaRoleDefault(defaults, "planning"), null);
  assert.equal(tavaRoleDefault(defaults, "speaker"), "conn-speaker");
});

test("built-in defaults give a new draft no connections and Debug on", () => {
  const draft = campaignDraftFromDefaults(emptyCampaignFields(), DEFAULT_TAVOLA_SETTINGS);
  assert.equal(draft.narratorConnectionId, null);
  assert.equal(draft.planConnectionId, null);
  assert.equal(draft.recordsConnectionId, null);
  assert.equal(draft.speakerConnectionId, null);
  assert.equal(draft.storeRawModelOutput, true);
  assert.equal(draft.defaultSources.narrator, true);
  assert.equal(draft.defaultSources.debug, true);
});

test("manual picks clear the default-source flag and keep the value", () => {
  const defaults = settings();
  let draft = campaignDraftFromDefaults(emptyCampaignFields(), defaults);
  draft = setDraftRoleValue(draft, "narrator", "conn-manual");
  assert.equal(draft.narratorConnectionId, "conn-manual");
  assert.equal(draft.defaultSources.narrator, false);
  assert.equal(draft.defaultSources.records, true);
  draft = setDraftRoleValue(draft, "speaker", null);
  assert.equal(draft.speakerConnectionId, null);
  assert.equal(draft.defaultSources.speaker, false);
  draft = setDraftDebugValue(draft, true);
  assert.equal(draft.storeRawModelOutput, true);
  assert.equal(draft.defaultSources.debug, false);
  // Untouched rows keep their flags.
  assert.equal(draft.defaultSources.planning, true);
  assert.equal(draft.defaultSources.records, true);
});

test("draft serialization round-trips speaker and default sources", () => {
  const draft = campaignDraftFromDefaults(emptyCampaignFields(), settings());
  const parsed = parseStoredCampaignDraft(serializeCampaignDraft(draft));
  assert.ok(parsed);
  assert.equal(parsed.speakerConnectionId, "conn-speaker");
  assert.equal(parsed.storeRawModelOutput, false);
  assert.deepEqual(parsed.defaultSources, draft.defaultSources);
});

test("drafts saved before speaker defaults parse without the new keys", () => {
  const old = JSON.stringify({
    fields: { title: "Old draft" },
    narratorConnectionId: "conn-1",
    recordsConnectionId: null,
    planConnectionId: null,
    storeRawModelOutput: true,
  });
  const parsed = parseStoredCampaignDraft(old);
  assert.ok(parsed);
  assert.equal(parsed.speakerConnectionId, null);
  assert.deepEqual(parsed.defaultSources, {
    narrator: false,
    planning: false,
    records: false,
    speaker: false,
    debug: false,
  });
});

test("changing defaults never changes an existing campaign or stored draft", () => {
  const campaign = {
    ...emptyCampaignFields(),
    narratorConnectionId: "conn-old",
    recordsConnectionId: "conn-old-records",
    planConnectionId: null,
    speakerConnectionId: "conn-old-speaker",
    storeRawModelOutput: true,
  };
  const before = campaignToDraft(campaign);
  // Defaults change completely afterwards.
  const laterDefaults = settings({
    narratorConnectionId: "conn-new",
    recordsConnectionId: "conn-new-records",
    speakerConnectionId: null,
    storeRawModelOutput: false,
  });
  const after = campaignToDraft(campaign);
  assert.deepEqual(after, before);
  assert.equal(after.narratorConnectionId, "conn-old");
  assert.equal(after.speakerConnectionId, "conn-old-speaker");
  assert.deepEqual(after.defaultSources, {
    narrator: false,
    planning: false,
    records: false,
    speaker: false,
    debug: false,
  });
  // A stored draft keeps its own values against later defaults too.
  const stored = parseStoredCampaignDraft(serializeCampaignDraft(before));
  assert.equal(stored?.narratorConnectionId, "conn-old");
  assert.equal(stored?.speakerConnectionId, "conn-old-speaker");
  assert.equal(tavaRoleDefault(laterDefaults, "narrator"), "conn-new");
});

test("setup create and patch carry the speaker connection", () => {
  const draft = { ...emptyCampaignDraft(), speakerConnectionId: "conn-speaker" };
  const create = buildSetupCreateInput(draft, "pitch");
  assert.equal(create.speakerConnectionId, "conn-speaker");
  const base = {
    ...emptyCampaignFields(),
    narratorConnectionId: "conn-1",
    speakerConnectionId: null,
    openingPlan: "",
  };
  const { patch, changeCount } = buildSetupPatchInput(base, draft, 7, "pitch");
  assert.equal(patch.speakerConnectionId, "conn-speaker");
  assert.equal(patch.expectedRevision, 7);
  assert.ok(changeCount >= 1);
  // No speaker change means no speaker key in the patch.
  const same = buildSetupPatchInput(base, { ...draft, speakerConnectionId: null }, 7, "pitch");
  assert.equal(same.patch.speakerConnectionId, undefined);
});

test("campaign create validation accepts a speaker connection id", () => {
  const body = {
    title: "T",
    premise: "P",
    tone: "tone",
    playerName: "Mara",
    playerDescription: "A ferry pilot.",
    narratorConnectionId: "conn-1",
    speakerConnectionId: "conn-speaker",
  };
  const ok = validateCampaignCreateInput(body);
  assert.equal(ok.ok, true, JSON.stringify(ok.ok ? null : ok.errors));
  assert.equal(ok.ok && ok.value.speakerConnectionId, "conn-speaker");
  const bad = validateCampaignCreateInput({ ...body, speakerConnectionId: "random" });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.ok ? [] : bad.errors.map((entry) => entry.code), ["speakerConnectionId.reserved"]);
});

test("the settings edit state keeps every edit through failure and conflict", () => {
  const read = settings();
  let state = tavaSettingsEditBegin(read, 4);
  assert.equal(tavaSettingsDirty(state), false);
  state = tavaSettingsEditSetRole(state, "narrator", "conn-edited");
  state = tavaSettingsEditSetDebug(state, true);
  assert.equal(tavaSettingsDirty(state), true);

  // The save body carries the whole edit under the read revision, so the
  // painting and portrait fields keep their read values.
  const body = tavaSettingsSaveBody(state);
  assert.equal(body.expectedRevision, 4);
  assert.equal(body.narratorConnectionId, "conn-edited");
  assert.equal(body.storeRawModelOutput, true);
  assert.equal(body.paintAutomatically, true);
  assert.equal(body.portraits, "two");

  // A failed save keeps every edit.
  const saving = tavaSettingsEditSaveStart(state);
  assert.equal(saving.status, "saving");
  const failed = tavaSettingsEditSaveFailure(saving, "network down");
  assert.equal(failed.status, "error");
  assert.equal(failed.message, "network down");
  assert.equal(failed.edit.narratorConnectionId, "conn-edited");
  assert.equal(failed.edit.storeRawModelOutput, true);
  assert.equal(tavaSettingsDirty(failed), true);

  // A conflict also keeps every edit and names the current revision.
  const conflicted = tavaSettingsEditSaveConflict(saving, 9);
  assert.equal(conflicted.status, "conflict");
  assert.equal(conflicted.currentRevision, 9);
  assert.equal(conflicted.edit.narratorConnectionId, "conn-edited");
  assert.equal(tavaSettingsDirty(conflicted), true);

  // Discard returns to the read values; reload replaces the edit copy.
  const discarded = tavaSettingsEditDiscard(conflicted);
  assert.equal(discarded.edit.narratorConnectionId, "conn-narrator");
  assert.equal(tavaSettingsDirty(discarded), false);
  const reloaded = tavaSettingsEditBegin(settings({ narratorConnectionId: "conn-latest" }), 9);
  assert.equal(reloaded.edit.narratorConnectionId, "conn-latest");
  assert.equal(reloaded.revision, 9);
  assert.equal(reloaded.status, "idle");

  // Success adopts the saved values and revision.
  const saved = tavaSettingsEditSaveSuccess(saving, { ...read, narratorConnectionId: "conn-edited" }, 5);
  assert.equal(saved.status, "saved");
  assert.equal(saved.revision, 5);
  assert.equal(tavaSettingsDirty(saved), false);
});

test("the tava-settings route round-trips through storage", () => {
  const serialized = serializeStoredRoute({ screen: "tavola-settings" });
  assert.deepEqual(parseStoredRoute(serialized), { screen: "tavola-settings" });
  assert.deepEqual(parseStoredRoute(JSON.stringify({ screen: "tavola-settings", extra: 1 })), {
    screen: "tavola-settings",
  });
  assert.equal(parseStoredRoute(JSON.stringify({ screen: "unknown" })), null);
});

test("a genuinely new draft starts every role but Image checked; existing reads keep all checked", () => {
  const initial = { narrator: true, planning: true, records: true, speaker: true, image: false };
  assert.deepEqual(emptyCampaignDraft().saveAsDefault, initial);
  assert.deepEqual(
    campaignDraftFromDefaults(emptyCampaignFields(), DEFAULT_TAVOLA_SETTINGS).saveAsDefault,
    initial,
  );
  // Existing campaigns and stored drafts that predate the checkboxes keep the
  // historical all-checked read and never re-derive from the new-draft default.
  const allChecked = { narrator: true, planning: true, records: true, speaker: true, image: true };
  assert.deepEqual(
    campaignToDraft({ ...emptyCampaignFields(), narratorConnectionId: null }).saveAsDefault,
    allChecked,
  );
  const legacy = JSON.parse(serializeCampaignDraft(emptyCampaignDraft()));
  delete legacy.saveAsDefault;
  const legacyRestored = parseStoredCampaignDraft(JSON.stringify(legacy));
  assert.ok(legacyRestored);
  assert.deepEqual(legacyRestored.saveAsDefault, allChecked);
});

test("save-as-default offers every role with a missing default and a concrete value", () => {
  const missing = settings({
    narratorConnectionId: null,
    planConnectionId: null,
    recordsConnectionId: null,
    speakerConnectionId: null,
    imageConnectionId: null,
  });
  for (const role of TAVOLA_SETTING_ROLES) {
    assert.equal(saveAsDefaultVisible(missing, role, "conn-x"), true, `${role} offers the checkbox`);
    assert.equal(saveAsDefaultVisible(missing, role, null), false, `${role} hides it without a value`);
  }
  const withDefaults = settings({ planConnectionId: "conn-plan" });
  for (const role of TAVOLA_SETTING_ROLES) {
    assert.equal(
      saveAsDefaultVisible(withDefaults, role, "conn-x"),
      false,
      `${role} hides it while a default exists`,
    );
  }
  assert.equal(saveAsDefaultVisible(null, "image", "conn-x"), false);
});

test("one CAS body carries all five checked roles, preserves hidden fields, and answers null when nothing changes", () => {
  const missing = settings({
    narratorConnectionId: null,
    planConnectionId: null,
    recordsConnectionId: null,
    speakerConnectionId: null,
    imageConnectionId: null,
  });
  // The Image row starts unchecked on a genuinely new draft, so the player
  // opts in explicitly before its default joins the one CAS body.
  const draft = setDraftSaveAsDefault(
    {
      ...emptyCampaignDraft(),
      narratorConnectionId: "conn-n",
      planConnectionId: "conn-p",
      recordsConnectionId: "conn-r",
      speakerConnectionId: "conn-s",
    },
    "image",
    true,
  );
  const choices = saveAsDefaultChoices(draft, "conn-i", missing);
  assert.deepEqual(choices, [
    { role: "narrator", value: "conn-n" },
    { role: "planning", value: "conn-p" },
    { role: "records", value: "conn-r" },
    { role: "speaker", value: "conn-s" },
    { role: "image", value: "conn-i" },
  ]);
  const body = buildSaveAsDefaultSettingsBody(missing, 4, choices);
  assert.ok(body);
  assert.equal(body.expectedRevision, 4);
  assert.equal(body.narratorConnectionId, "conn-n");
  assert.equal(body.planConnectionId, "conn-p");
  assert.equal(body.recordsConnectionId, "conn-r");
  assert.equal(body.speakerConnectionId, "conn-s");
  assert.equal(body.imageConnectionId, "conn-i");
  // The fields the Setup screen never renders keep their read values.
  assert.equal(body.paintAutomatically, true);
  assert.equal(body.portraits, "two");
  assert.equal(body.storeRawModelOutput, false);

  // A partial update changes only the named roles; null choices and
  // unchanged values keep the read values.
  const read = settings();
  const partial = buildSaveAsDefaultSettingsBody(read, 3, [
    { role: "narrator", value: "conn-new-narrator" },
    { role: "speaker", value: "conn-new-speaker" },
    { role: "planning", value: null },
  ]);
  assert.ok(partial);
  assert.equal(partial.expectedRevision, 3);
  assert.equal(partial.narratorConnectionId, "conn-new-narrator");
  assert.equal(partial.speakerConnectionId, "conn-new-speaker");
  assert.equal(partial.planConnectionId, null);
  assert.equal(partial.recordsConnectionId, "conn-records");
  assert.equal(partial.imageConnectionId, "conn-image");

  // Nothing to change answers null so no write runs.
  assert.equal(buildSaveAsDefaultSettingsBody(read, 3, [{ role: "narrator", value: "conn-narrator" }]), null);
  assert.equal(buildSaveAsDefaultSettingsBody(read, 3, []), null);
});

test("unchecked roles and non-concrete choices save no default", () => {
  const missing = settings({
    narratorConnectionId: null,
    planConnectionId: null,
    recordsConnectionId: null,
    speakerConnectionId: null,
    imageConnectionId: null,
  });

  // An unchecked role is excluded even with a concrete value.
  let draft = {
    ...emptyCampaignDraft(),
    narratorConnectionId: "conn-n",
    speakerConnectionId: "conn-s",
  };
  draft = setDraftSaveAsDefault(draft, "speaker", false);
  assert.deepEqual(saveAsDefaultChoices(draft, null, missing), [{ role: "narrator", value: "conn-n" }]);

  // Same as Narrator (Planning and Records null), Off (Speaker null), and no
  // image connection carry no concrete value and save nothing.
  draft = { ...emptyCampaignDraft(), narratorConnectionId: "conn-n" };
  assert.deepEqual(saveAsDefaultChoices(draft, null, missing), [{ role: "narrator", value: "conn-n" }]);

  // A default that already exists is never overwritten from Setup, even when
  // the row is checked and holds a different concrete connection.
  const existing = settings({
    narratorConnectionId: null,
    planConnectionId: "conn-existing-plan",
    recordsConnectionId: null,
    speakerConnectionId: null,
    imageConnectionId: null,
  });
  draft = { ...emptyCampaignDraft(), narratorConnectionId: "conn-n", planConnectionId: "conn-p" };
  assert.deepEqual(saveAsDefaultChoices(draft, null, existing), [{ role: "narrator", value: "conn-n" }]);
});

test("save-as-default choices survive draft writes, legacy drafts, and rebuilds", () => {
  // The player's checked/unchecked choice round-trips through draft storage.
  let draft = {
    ...emptyCampaignDraft(),
    narratorConnectionId: "conn-n",
    recordsConnectionId: "conn-r",
  };
  draft = setDraftSaveAsDefault(draft, "records", false);
  // The Image row starts unchecked on a new draft; an explicit check is the
  // opt-in and must survive the draft write and reload.
  draft = setDraftSaveAsDefault(draft, "image", true);
  const restored = parseStoredCampaignDraft(serializeCampaignDraft(draft));
  assert.ok(restored);
  assert.deepEqual(restored.saveAsDefault, {
    narrator: true,
    planning: true,
    records: false,
    speaker: true,
    image: true,
  });

  // A stored draft from before the checkboxes existed parses as all checked.
  const legacy = JSON.parse(serializeCampaignDraft(draft));
  delete legacy.saveAsDefault;
  const legacyRestored = parseStoredCampaignDraft(JSON.stringify(legacy));
  assert.ok(legacyRestored);
  assert.deepEqual(legacyRestored.saveAsDefault, {
    narrator: true,
    planning: true,
    records: true,
    speaker: true,
    image: true,
  });

  // A successful save rebuilds the draft from the campaign but keeps the choices.
  const rebuilt = campaignToDraft(
    { ...emptyCampaignFields(), narratorConnectionId: "conn-n" },
    draft.saveAsDefault,
  );
  assert.deepEqual(rebuilt.saveAsDefault, draft.saveAsDefault);

  // Toggling one role leaves the others untouched.
  const toggled = setDraftSaveAsDefault(rebuilt, "planning", false);
  assert.equal(toggled.saveAsDefault.planning, false);
  assert.equal(toggled.saveAsDefault.narrator, true);
  assert.equal(rebuilt.saveAsDefault.planning, true);
});

test("save-as-default write stays needed after a failed write and clears after success", () => {
  // A checked role with a concrete connection and a missing default needs a
  // write, so a zero-campaign-change Save still runs it (checkbox-only save
  // or retry after a failed defaults PUT).
  const missing = settings({
    narratorConnectionId: null,
    planConnectionId: null,
    recordsConnectionId: null,
    speakerConnectionId: null,
    imageConnectionId: null,
  });
  const draft = {
    ...emptyCampaignDraft(),
    narratorConnectionId: "conn-n",
    saveAsDefault: { narrator: true, planning: true, records: true, speaker: true, image: true },
  };
  assert.equal(saveAsDefaultWriteNeeded(draft, null, missing), true);

  // After a successful write the default exists; no write is needed.
  const afterSuccess = settings({ narratorConnectionId: "conn-n" });
  assert.equal(saveAsDefaultWriteNeeded(draft, null, afterSuccess), false);

  // Unchecking the only concrete role clears the pending write.
  const unchecked = setDraftSaveAsDefault(draft, "narrator", false);
  assert.equal(saveAsDefaultWriteNeeded(unchecked, null, missing), false);

  // A null settings read (still loading or failed) never triggers a write.
  assert.equal(saveAsDefaultWriteNeeded(draft, null, null), false);

  // A checked role with no concrete value saves nothing.
  const noValue = { ...emptyCampaignDraft() };
  assert.equal(saveAsDefaultWriteNeeded(noValue, null, missing), false);

  // The image role reads from the art draft, not the campaign draft. A new
  // draft starts with Image unchecked, so an image connection alone needs no
  // write; the explicit opt-in makes the write pending and keeps it retryable
  // until the default exists.
  const freshImage = { ...emptyCampaignDraft() };
  assert.equal(saveAsDefaultWriteNeeded(freshImage, "conn-img", missing), false);
  const optedIn = setDraftSaveAsDefault(freshImage, "image", true);
  assert.equal(saveAsDefaultWriteNeeded(optedIn, "conn-img", missing), true);
  assert.equal(
    saveAsDefaultWriteNeeded(optedIn, "conn-img", settings({ imageConnectionId: "conn-img" })),
    false,
  );
  const imageOnly = {
    ...emptyCampaignDraft(),
    saveAsDefault: { narrator: false, planning: false, records: false, speaker: false, image: true },
  };
  assert.equal(saveAsDefaultWriteNeeded(imageOnly, "conn-img", missing), true);
  assert.equal(saveAsDefaultWriteNeeded(imageOnly, null, missing), false);
});

test("defaults fill on Retry preserves manual edits made during the outage", () => {
  const defaults = settings({
    narratorConnectionId: "conn-default-n",
    planConnectionId: "conn-default-p",
    recordsConnectionId: "conn-default-r",
    speakerConnectionId: "conn-default-s",
    imageConnectionId: "conn-default-i",
    storeRawModelOutput: false,
  });

  // Untouched new draft: every row receives the default.
  const untouched = campaignDraftFillUntouchedFromDefaults(emptyCampaignDraft(), defaults);
  assert.equal(untouched.narratorConnectionId, "conn-default-n");
  assert.equal(untouched.planConnectionId, "conn-default-p");
  assert.equal(untouched.recordsConnectionId, "conn-default-r");
  assert.equal(untouched.speakerConnectionId, "conn-default-s");
  assert.equal(untouched.storeRawModelOutput, false);
  assert.deepEqual(untouched.defaultSources, {
    narrator: true,
    planning: true,
    records: true,
    speaker: true,
    debug: true,
  });

  // Manual edits during the outage are preserved; only untouched rows fill.
  let manual = emptyCampaignDraft();
  manual = setDraftRoleValue(manual, "narrator", "conn-manual");
  manual = setDraftDebugValue(manual, false);
  const filled = campaignDraftFillUntouchedFromDefaults(manual, defaults);
  assert.equal(filled.narratorConnectionId, "conn-manual");
  assert.equal(filled.defaultSources.narrator, false);
  assert.equal(filled.storeRawModelOutput, false);
  assert.equal(filled.defaultSources.debug, false);
  assert.equal(filled.planConnectionId, "conn-default-p");
  assert.equal(filled.recordsConnectionId, "conn-default-r");
  assert.equal(filled.speakerConnectionId, "conn-default-s");
  assert.equal(filled.defaultSources.planning, true);

  // Fields the player typed are never touched by the defaults fill.
  const withFields = {
    ...emptyCampaignDraft(),
    fields: { ...emptyCampaignFields(), title: "My campaign" },
  };
  const filledFields = campaignDraftFillUntouchedFromDefaults(withFields, defaults);
  assert.equal(filledFields.fields.title, "My campaign");
});

test("defaults Retry preserves explicit manual nulls and built-in values during the outage", () => {
  const defaults = settings({
    narratorConnectionId: "conn-default-n",
    planConnectionId: "conn-default-p",
    recordsConnectionId: "conn-default-r",
    speakerConnectionId: "conn-default-s",
    imageConnectionId: "conn-default-i",
    storeRawModelOutput: false,
  });

  // Explicit Speaker Off (null) during the outage: the default must NOT
  // overwrite it on Retry. The old value===empty check could not distinguish
  // this from an untouched row.
  let speakerOff = emptyCampaignDraft();
  speakerOff = setDraftRoleValue(speakerOff, "speaker", null);
  const filledSpeakerOff = campaignDraftFillUntouchedFromDefaults(speakerOff, defaults);
  assert.equal(filledSpeakerOff.speakerConnectionId, null);
  assert.equal(filledSpeakerOff.defaultSources.speaker, false);
  // Untouched rows still fill.
  assert.equal(filledSpeakerOff.narratorConnectionId, "conn-default-n");
  assert.equal(filledSpeakerOff.planConnectionId, "conn-default-p");

  // Explicit Same as Narrator (null) for Planning and Records.
  let sameAsNarrator = emptyCampaignDraft();
  sameAsNarrator = setDraftRoleValue(sameAsNarrator, "planning", null);
  sameAsNarrator = setDraftRoleValue(sameAsNarrator, "records", null);
  const filledSame = campaignDraftFillUntouchedFromDefaults(sameAsNarrator, defaults);
  assert.equal(filledSame.planConnectionId, null);
  assert.equal(filledSame.recordsConnectionId, null);
  assert.equal(filledSame.defaultSources.planning, false);
  assert.equal(filledSame.defaultSources.records, false);
  assert.equal(filledSame.narratorConnectionId, "conn-default-n");
  assert.equal(filledSame.speakerConnectionId, "conn-default-s");

  // Debug restored to its built-in value (true) during the outage: the
  // default (false) must NOT overwrite the manual touch.
  let debugBuiltin = emptyCampaignDraft();
  debugBuiltin = setDraftDebugValue(debugBuiltin, false);
  debugBuiltin = setDraftDebugValue(debugBuiltin, true);
  const filledDebug = campaignDraftFillUntouchedFromDefaults(debugBuiltin, defaults);
  assert.equal(filledDebug.storeRawModelOutput, true);
  assert.equal(filledDebug.defaultSources.debug, false);

  // Contrast: a genuinely untouched draft still fills every row.
  const untouched = campaignDraftFillUntouchedFromDefaults(emptyCampaignDraft(), defaults);
  assert.equal(untouched.speakerConnectionId, "conn-default-s");
  assert.equal(untouched.planConnectionId, "conn-default-p");
  assert.equal(untouched.recordsConnectionId, "conn-default-r");
  assert.equal(untouched.storeRawModelOutput, false);
  assert.deepEqual(untouched.defaultSources, {
    narrator: true,
    planning: true,
    records: true,
    speaker: true,
    debug: true,
  });

  // manualTouches is never serialized; a stored draft round-trip drops it.
  const serialized = serializeCampaignDraft(speakerOff);
  const parsed = parseStoredCampaignDraft(serialized);
  assert.ok(parsed);
  assert.equal(parsed.manualTouches, undefined);
  assert.equal(parsed.speakerConnectionId, null);
});

test("explicit Speaker Off in a stored draft is distinct from a legacy draft with no speaker key", () => {
  // A current draft always serializes the speaker key, so an explicit null
  // (Speaker Off) round-trips as null with legacySpeakerKeyAbsent false.
  const offDraft = {
    ...emptyCampaignDraft(),
    speakerConnectionId: null,
  };
  const serializedOff = serializeCampaignDraft(offDraft);
  const parsedOff = parseStoredCampaignDraft(serializedOff);
  assert.ok(parsedOff);
  assert.equal(parsedOff.speakerConnectionId, null);
  assert.equal(parsedOff.legacySpeakerKeyAbsent, false);

  // A draft with a concrete speaker connection also round-trips.
  const onDraft = { ...emptyCampaignDraft(), speakerConnectionId: "conn-spk" };
  const parsedOn = parseStoredCampaignDraft(serializeCampaignDraft(onDraft));
  assert.ok(parsedOn);
  assert.equal(parsedOn.speakerConnectionId, "conn-spk");
  assert.equal(parsedOn.legacySpeakerKeyAbsent, false);

  // A legacy stored draft from before Speaker labels existed has no speaker
  // key at all; only that shape inherits the campaign's Speaker value.
  const legacyRaw = JSON.parse(serializeCampaignDraft(onDraft));
  delete legacyRaw.speakerConnectionId;
  const parsedLegacy = parseStoredCampaignDraft(JSON.stringify(legacyRaw));
  assert.ok(parsedLegacy);
  assert.equal(parsedLegacy.legacySpeakerKeyAbsent, true);
});

test("the Portraits setting edits, saves, conflicts, and discards without touching other fields", () => {
  const read = settings({ portraits: "one", paintAutomatically: true });
  let state = tavaSettingsEditBegin(read, 3);
  assert.equal(tavaSettingsDirty(state), false);

  // Editing Portraits marks the state dirty and leaves paintAutomatically and
  // every connection row untouched.
  state = tavaSettingsEditSetPortraits(state, "two");
  assert.equal(tavaSettingsDirty(state), true);
  assert.equal(state.edit.portraits, "two");
  assert.equal(state.edit.paintAutomatically, true);
  assert.equal(state.edit.narratorConnectionId, read.narratorConnectionId);

  // The save body carries the whole edit under the read revision.
  const body = tavaSettingsSaveBody(state);
  assert.equal(body.expectedRevision, 3);
  assert.equal(body.portraits, "two");
  assert.equal(body.paintAutomatically, true);

  // A conflict keeps the portraits edit; Save stays blocked until reload.
  const saving = tavaSettingsEditSaveStart(state);
  const conflicted = tavaSettingsEditSaveConflict(saving, 7);
  assert.equal(conflicted.status, "conflict");
  assert.equal(conflicted.edit.portraits, "two");
  assert.equal(tavaSettingsDirty(conflicted), true);

  // Discard restores the read value.
  const discarded = tavaSettingsEditDiscard(conflicted);
  assert.equal(discarded.edit.portraits, "one");
  assert.equal(tavaSettingsDirty(discarded), false);

  // Success adopts the saved value; editing again after save re-dirties.
  const saved = tavaSettingsEditSaveSuccess(saving, { ...read, portraits: "two" }, 4);
  assert.equal(saved.status, "saved");
  assert.equal(saved.edit.portraits, "two");
  assert.equal(tavaSettingsDirty(saved), false);
  const editedAgain = tavaSettingsEditSetPortraits(saved, "one");
  assert.equal(editedAgain.status, "idle");
  assert.equal(tavaSettingsDirty(editedAgain), true);

  // A failed save keeps the portraits edit too.
  const failed = tavaSettingsEditSaveFailure(tavaSettingsEditSaveStart(editedAgain), "network down");
  assert.equal(failed.edit.portraits, "one");
  assert.equal(tavaSettingsDirty(failed), true);
});

test("portrait cost copy matches the merged design disclosures exactly", () => {
  assert.equal(
    ART_REQUEST_COST_COPY,
    "one requested image; the configured fallback connection may be tried once",
  );
  assert.equal(
    ART_REQUEST_COST_COPY_TWO,
    "two requested images; the configured fallback connection may be tried once for each",
  );
  assert.equal(artRequestCostCopy("one"), ART_REQUEST_COST_COPY);
  assert.equal(artRequestCostCopy("two"), ART_REQUEST_COST_COPY_TWO);
});
