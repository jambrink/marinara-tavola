import { BACKUP_MAX_BYTES, BACKUP_ZIP_BODY_MAX_BYTES } from "../core/backup.ts";
import type { FeedbackRating, SpeakerFailureCode, TurnFeedback } from "../core/annotations.ts";
import { FAILURE_CODES, NOTICE_CODES, ROUTE_ERROR_CODES } from "../core/codes.ts";
import { CAMPAIGN_LIMITS, isValidCampaignId } from "../core/campaign.ts";
import { codePointLength, codePointsAtMost, truncateCodePoints } from "../core/canonical.ts";
import {
  CHECK_ID_PATTERN,
  CHECK_NATURAL_NOTE,
  CHECK_TIER_LABELS,
  CHECK_TIER_TABLE,
  checkBandLabel,
  checkTierLabel,
  shiftedTier,
  type CheckBand,
  type CheckEdge,
  type CheckTier,
} from "../core/check.ts";
import { rollBonusMath, storedRollLine } from "../core/roll-format.ts";
import type { CorrectionEdit } from "../core/correction.ts";
import { isValidLineId, isValidTurnId } from "../core/ids.ts";
import { traitsLineText, type CampaignTraits } from "../core/traits.ts";
import {
  FACT_KINDS,
  NPC_TEXT_LIMITS,
  PROBE_LIMITS,
  QUEST_TEXT_LIMITS,
  RAW_OUTPUT_LIMITS,
  SAFE_REQUEST_ID_PATTERN,
  TURN_ANNOTATION_LIMITS,
  playerQuestStatusLabel,
  type ActActionKind,
} from "../core/limits.ts";
import { PRESSURE_STATUS_TRANSITIONS, QUEST_STATUS_TRANSITIONS } from "../core/transitions.ts";
import type { TavolaPortraitMode, TavolaSettings } from "../core/settings.ts";
import {
  TIME_PARTS,
  carryingItems,
  formatWorldTime,
  openDueRecords,
  type CarryingFactLike,
  type DueFactLike,
  type DueQuestLike,
  type WorldTime,
} from "../core/world.ts";
import {
  GUIDED_LIMITS,
  PITCH_LIMITS,
  parseGuidedProposal,
  parsePitchResponse,
  type GuidedCharacter,
  type GuidedProposal,
  type GuidedSelection,
  type PitchParts,
} from "../core/setup.ts";
import {
  buildSpeakerCandidates,
  publicSpeakerLabelText,
  scanQuoteSpans,
  type QuoteSpan,
  type SpeakerCandidateSnapshotInput,
} from "../core/speaker-labels.ts";

export const POLL_INTERVAL_MS = 1000;
export const POLL_BACKOFF_MS = Object.freeze([1000, 2000, 5000]);
export const DISPLAY_ERROR_MAX = 300;
export const SESSION_KEY_PREFIX = "tavola:v1:";
export { BACKUP_MAX_BYTES, BACKUP_ZIP_BODY_MAX_BYTES };
export const BACKUP_ISSUE_DISPLAY_LIMIT = 3;
export const BACKUP_SLUG_MAX = 60;

export const CAMPAIGN_TEXT_FIELDS = [
  "title",
  "premise",
  "tone",
  "writingDirections",
  "playerName",
  "playerDescription",
  "contentBoundaries",
] as const;

export type CampaignTextField = (typeof CAMPAIGN_TEXT_FIELDS)[number];

export interface CampaignFieldsShape {
  title: string;
  premise: string;
  tone: string;
  writingDirections: string;
  playerName: string;
  playerDescription: string;
  contentBoundaries: string;
}

export interface CampaignDraftState {
  fields: CampaignFieldsShape;
  narratorConnectionId: string | null;
  recordsConnectionId: string | null;
  planConnectionId: string | null;
  speakerConnectionId: string | null;
  storeRawModelOutput: boolean;
  // Which rows still hold the value copied from the Tavola settings defaults
  // at draft creation and were never edited by hand. Untouched rows say
  // "From Tavola settings"; any manual pick clears its flag. Existing stored
  // drafts and saved campaigns always read all false.
  defaultSources: DraftDefaultSources;
  // Save as Tavola default checkbox state per role. Every role but Image
  // starts checked on a genuinely new draft; Image starts unchecked and is an
  // explicit opt-in. Preserved through draft writes and failed saves.
  saveAsDefault: DraftSaveAsDefaultChoices;
  // Set by parseStoredCampaignDraft when the stored JSON had no speaker key
  // (a legacy draft from before Speaker labels existed). Only such a legacy
  // draft inherits the campaign's Speaker value on load; a current draft that
  // stores an explicit null (Speaker Off) never inherits. Never serialized.
  readonly legacySpeakerKeyAbsent?: boolean;
  // Roles the player manually edited while a genuinely new draft awaited its
  // first successful Tavola settings read. Set by setDraftRoleValue and
  // setDraftDebugValue; read by campaignDraftFillUntouchedFromDefaults so an
  // explicit null (Speaker Off, Same as Narrator) or a restored built-in
  // Debug value is preserved on Retry instead of being overwritten by the
  // default. Never serialized; irrelevant after the first successful fill.
  readonly manualTouches?: Readonly<Record<string, true>>;
}

export interface DraftDefaultSources {
  narrator: boolean;
  planning: boolean;
  records: boolean;
  speaker: boolean;
  debug: boolean;
}

export function emptyDraftDefaultSources(): DraftDefaultSources {
  return { narrator: false, planning: false, records: false, speaker: false, debug: false };
}

// Which Setup rows the player left checked for Save as Tavola default. On a
// genuinely new draft every role but Image starts checked, so a concrete
// manual choice offers the default unless the player explicitly unchecked
// it. The Image row starts unchecked: saving an Image default is an explicit
// opt-in, because the automatic-painting default would otherwise commit every
// later campaign to paid painting from one pre-checked box. The choices ride
// along in the campaign draft, so draft writes and failed saves keep them.
export interface DraftSaveAsDefaultChoices {
  narrator: boolean;
  planning: boolean;
  records: boolean;
  speaker: boolean;
  image: boolean;
}

// The initial Save-as-default choices for a genuinely new draft.
export function emptyDraftSaveAsDefaultChoices(): DraftSaveAsDefaultChoices {
  return { narrator: true, planning: true, records: true, speaker: true, image: false };
}

// Missing checkbox state on a stored or existing-campaign draft uses the same
// safe default: other roles stay checked, Image requires explicit opt-in.
export function storedDraftSaveAsDefaultChoices(): DraftSaveAsDefaultChoices {
  return { narrator: true, planning: true, records: true, speaker: true, image: false };
}

export interface CampaignDraftSource extends CampaignFieldsShape {
  narratorConnectionId: string | null;
  recordsConnectionId?: string | null;
  planConnectionId?: string | null;
  speakerConnectionId?: string | null;
  storeRawModelOutput?: boolean;
}

export const CAMPAIGN_FIELD_LIMITS: Readonly<Record<CampaignTextField, number>> = Object.freeze({
  title: CAMPAIGN_LIMITS.titleMax,
  premise: CAMPAIGN_LIMITS.premiseMax,
  tone: CAMPAIGN_LIMITS.toneMax,
  writingDirections: CAMPAIGN_LIMITS.writingDirectionsMax,
  playerName: CAMPAIGN_LIMITS.playerNameMax,
  playerDescription: CAMPAIGN_LIMITS.playerDescriptionMax,
  contentBoundaries: CAMPAIGN_LIMITS.contentBoundariesMax,
});

export const CAMPAIGN_FIELD_LABELS: Readonly<Record<CampaignTextField, string>> = Object.freeze({
  title: "Campaign title",
  premise: "Premise",
  tone: "Tone",
  writingDirections: "Writing directions (optional)",
  playerName: "Character name",
  playerDescription: "Character description",
  contentBoundaries: "Content ratings / boundaries",
});

export const CAMPAIGN_FIELD_HELP: Readonly<Record<CampaignTextField, string>> = Object.freeze({
  title: "The name in your Campaigns list.",
  premise: "The world and where the story starts; the kind of game you want is enough.",
  tone: "How the story should feel.",
  writingDirections:
    "Tense, pacing, things to avoid. Default is second person, present tense. Tavola still adds a fixed second-person reminder before the action, even if directions ask for another point of view.",
  playerName: "The name the narrator uses for your character.",
  playerDescription: "Look, skills, personality, and pronouns.",
  contentBoundaries:
    "How intense the story may get, and what must never or always happen. The world setting goes in Premise.",
});

export const DEFAULT_CAMPAIGN_CONTENT_BOUNDARIES =
  "Violence is fine; no excessive gore. Romance and adult content allowed between consenting adults. Never harm animals. Avoid body horror.";

export const CAMPAIGN_FIELD_EXAMPLES: Readonly<Record<CampaignTextField, string>> = Object.freeze({
  title: "The Lily of Vantryl",
  premise: "Aethelgard, a century after the demon war. My character arrives in a port city; choose why.",
  tone: "Hopeful high fantasy with anime energy; banter, real danger, no grimdark.",
  writingDirections: "Keep turns short. One new character per scene.",
  playerName: 'Lillia "Lily" Moonwhisper',
  playerDescription: 'A mischievous elf rogue… goes by "Lily".',
  contentBoundaries: DEFAULT_CAMPAIGN_CONTENT_BOUNDARIES,
});

export const CAMPAIGN_FIELD_COUNTER_THRESHOLD = 0.8;

export interface CampaignFieldLayoutEntry {
  field: CampaignTextField;
  multiline: boolean;
  rows?: number;
  required: boolean;
}

export const CAMPAIGN_FIELD_LAYOUT: readonly CampaignFieldLayoutEntry[] = Object.freeze([
  { field: "title", multiline: false, required: true },
  { field: "premise", multiline: true, rows: 5, required: true },
  { field: "tone", multiline: false, required: true },
  { field: "writingDirections", multiline: true, rows: 4, required: false },
  { field: "playerName", multiline: false, required: true },
  { field: "playerDescription", multiline: true, rows: 3, required: false },
  { field: "contentBoundaries", multiline: true, rows: 3, required: false },
]);

export function emptyCampaignFields(): CampaignFieldsShape {
  return {
    title: "",
    premise: "",
    tone: "",
    writingDirections: "",
    playerName: "",
    playerDescription: "",
    contentBoundaries: "",
  };
}

export function emptyCampaignDraft(): CampaignDraftState {
  return {
    fields: { ...emptyCampaignFields(), contentBoundaries: DEFAULT_CAMPAIGN_CONTENT_BOUNDARIES },
    narratorConnectionId: null,
    recordsConnectionId: null,
    planConnectionId: null,
    speakerConnectionId: null,
    storeRawModelOutput: true,
    defaultSources: emptyDraftDefaultSources(),
    saveAsDefault: emptyDraftSaveAsDefaultChoices(),
  };
}

export function campaignFieldsEqual(left: CampaignFieldsShape, right: CampaignFieldsShape): boolean {
  return CAMPAIGN_TEXT_FIELDS.every((field) => (left[field] ?? "") === (right[field] ?? ""));
}

export function changedCampaignFields(
  base: CampaignFieldsShape,
  next: CampaignFieldsShape,
): Partial<CampaignFieldsShape> {
  const changes: Partial<CampaignFieldsShape> = {};
  for (const field of CAMPAIGN_TEXT_FIELDS) {
    if ((base[field] ?? "") !== (next[field] ?? "")) changes[field] = next[field] ?? "";
  }
  return changes;
}

export interface CampaignFieldLimitState {
  field: CampaignTextField;
  length: number;
  max: number;
  showCounter: boolean;
  over: boolean;
  error: string | null;
}

// Field text is never truncated. The UI shows a counter near the limit and an
// error over it, and Save and Start are blocked until the text is in range.
export function campaignFieldLimitState(field: CampaignTextField, value: string): CampaignFieldLimitState {
  const max = CAMPAIGN_FIELD_LIMITS[field];
  const length = codePointLength(value);
  const showCounter = length > max * CAMPAIGN_FIELD_COUNTER_THRESHOLD;
  const over = length > max;
  return {
    field,
    length,
    max,
    showCounter,
    over,
    error: over ? `${CAMPAIGN_FIELD_LABELS[field]} can have at most ${max} characters.` : null,
  };
}

export function campaignFieldsOverLimit(fields: CampaignFieldsShape): CampaignTextField[] {
  const result: CampaignTextField[] = [];
  for (const field of CAMPAIGN_TEXT_FIELDS) {
    if (campaignFieldLimitState(field, fields[field] ?? "").over) result.push(field);
  }
  return result;
}

export function normalizeCampaignConnectionId(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= CAMPAIGN_LIMITS.connectionIdMax
    ? value
    : null;
}

export function campaignToDraft(
  source: CampaignDraftSource,
  saveAsDefault: DraftSaveAsDefaultChoices = storedDraftSaveAsDefaultChoices(),
): CampaignDraftState {
  const fields = emptyCampaignFields();
  for (const field of CAMPAIGN_TEXT_FIELDS) {
    fields[field] = typeof source[field] === "string" ? source[field] : "";
  }
  return {
    fields,
    narratorConnectionId: normalizeCampaignConnectionId(source.narratorConnectionId),
    recordsConnectionId: normalizeCampaignConnectionId(source.recordsConnectionId ?? null),
    planConnectionId: normalizeCampaignConnectionId(source.planConnectionId ?? null),
    speakerConnectionId: normalizeCampaignConnectionId(source.speakerConnectionId ?? null),
    storeRawModelOutput: campaignStoreRawOutput(source),
    defaultSources: emptyDraftDefaultSources(),
    saveAsDefault: { ...saveAsDefault },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function serializeCampaignDraft(draft: CampaignDraftState): string {
  const fields = emptyCampaignFields();
  for (const field of CAMPAIGN_TEXT_FIELDS) fields[field] = draft.fields[field] ?? "";
  const connection = normalizeCampaignConnectionId(draft.narratorConnectionId);
  const recordsConnection = normalizeCampaignConnectionId(draft.recordsConnectionId);
  const planConnection = normalizeCampaignConnectionId(draft.planConnectionId);
  const speakerConnection = normalizeCampaignConnectionId(draft.speakerConnectionId);
  const sources = draft.defaultSources ?? emptyDraftDefaultSources();
  const saveAsDefault = draft.saveAsDefault ?? storedDraftSaveAsDefaultChoices();
  return JSON.stringify({
    fields,
    narratorConnectionId: connection,
    recordsConnectionId: recordsConnection,
    planConnectionId: planConnection,
    speakerConnectionId: speakerConnection,
    storeRawModelOutput: draft.storeRawModelOutput !== false,
    defaultSources: {
      narrator: sources.narrator === true,
      planning: sources.planning === true,
      records: sources.records === true,
      speaker: sources.speaker === true,
      debug: sources.debug === true,
    },
    saveAsDefault: {
      narrator: saveAsDefault.narrator === true,
      planning: saveAsDefault.planning === true,
      records: saveAsDefault.records === true,
      speaker: saveAsDefault.speaker === true,
      image: saveAsDefault.image === true,
    },
  });
}

export function parseStoredCampaignDraft(raw: string | null): CampaignDraftState | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !isRecord(parsed.fields)) return null;
  const fields = emptyCampaignFields();
  for (const field of CAMPAIGN_TEXT_FIELDS) {
    const value = parsed.fields[field];
    if (value === undefined) continue;
    if (typeof value !== "string") return null;
    fields[field] = value;
  }
  const rawSources = isRecord(parsed.defaultSources) ? parsed.defaultSources : {};
  const rawSaveAsDefault = isRecord(parsed.saveAsDefault) ? parsed.saveAsDefault : {};
  const defaultSaveAsDefault = storedDraftSaveAsDefaultChoices();
  // A stored draft from before Speaker labels existed has no speaker key at
  // all. Only that legacy shape inherits the campaign's Speaker value on
  // load; a current draft always carries the key, so an explicit null
  // (Speaker Off) survives reload and a failed save.
  const legacySpeakerKeyAbsent = !Object.prototype.hasOwnProperty.call(parsed, "speakerConnectionId");
  return {
    fields,
    narratorConnectionId: normalizeCampaignConnectionId(parsed.narratorConnectionId),
    recordsConnectionId: normalizeCampaignConnectionId(parsed.recordsConnectionId),
    planConnectionId: normalizeCampaignConnectionId(parsed.planConnectionId),
    speakerConnectionId: normalizeCampaignConnectionId(parsed.speakerConnectionId),
    storeRawModelOutput: parsed.storeRawModelOutput !== false,
    legacySpeakerKeyAbsent,
    defaultSources: {
      narrator: rawSources.narrator === true,
      planning: rawSources.planning === true,
      records: rawSources.records === true,
      speaker: rawSources.speaker === true,
      debug: rawSources.debug === true,
    },
    saveAsDefault: {
      narrator:
        rawSaveAsDefault.narrator === undefined
          ? defaultSaveAsDefault.narrator
          : rawSaveAsDefault.narrator === true,
      planning:
        rawSaveAsDefault.planning === undefined
          ? defaultSaveAsDefault.planning
          : rawSaveAsDefault.planning === true,
      records:
        rawSaveAsDefault.records === undefined
          ? defaultSaveAsDefault.records
          : rawSaveAsDefault.records === true,
      speaker:
        rawSaveAsDefault.speaker === undefined
          ? defaultSaveAsDefault.speaker
          : rawSaveAsDefault.speaker === true,
      image:
        rawSaveAsDefault.image === undefined ? defaultSaveAsDefault.image : rawSaveAsDefault.image === true,
    },
  };
}

// --- Tavola settings defaults and the Tavola settings screen state ---

// The five model roles a Tavola default can fill, mapped to their settings
// document field and their campaign draft field.
export const TAVOLA_SETTING_ROLES = ["narrator", "planning", "records", "speaker", "image"] as const;
export type TavolaSettingsRole = (typeof TAVOLA_SETTING_ROLES)[number];

export const TAVOLA_ROLE_SETTING_FIELD: Readonly<Record<TavolaSettingsRole, keyof TavolaSettings>> =
  Object.freeze({
    narrator: "narratorConnectionId",
    planning: "planConnectionId",
    records: "recordsConnectionId",
    speaker: "speakerConnectionId",
    image: "imageConnectionId",
  });

export function tavaRoleDefault(settings: TavolaSettings, role: TavolaSettingsRole): string | null {
  const value = settings[TAVOLA_ROLE_SETTING_FIELD[role]];
  return normalizeCampaignConnectionId(value);
}

// A genuinely new Setup draft copies the current defaults once, at creation.
// Every row starts marked as default-sourced so untouched rows can say
// "From Tavola settings"; the Debug default copies too. Existing drafts and
// campaigns never re-derive from later default changes.
export function campaignDraftFromDefaults(
  fields: CampaignFieldsShape,
  settings: TavolaSettings,
): CampaignDraftState {
  return {
    fields: { ...fields },
    narratorConnectionId: tavaRoleDefault(settings, "narrator"),
    recordsConnectionId: tavaRoleDefault(settings, "records"),
    planConnectionId: tavaRoleDefault(settings, "planning"),
    speakerConnectionId: tavaRoleDefault(settings, "speaker"),
    storeRawModelOutput: settings.storeRawModelOutput === true,
    defaultSources: { narrator: true, planning: true, records: true, speaker: true, debug: true },
    saveAsDefault: emptyDraftSaveAsDefaultChoices(),
  };
}

// Fill Tavola defaults into every row the player has not manually edited,
// preserving manual choices made while the settings read was down. A row
// counts as untouched when the player never picked it during the outage —
// tracked in manualTouches, not by comparing values, so an explicit null
// (Speaker Off, Same as Narrator) or a restored built-in Debug value is
// preserved. Untouched rows receive the default and gain the "From Tavola
// settings" flag; manually edited rows keep their value and flag. Existing
// drafts and saved campaigns never call this; only a genuinely new draft
// awaiting its first successful read does.
export function campaignDraftFillUntouchedFromDefaults(
  draft: CampaignDraftState,
  settings: TavolaSettings,
): CampaignDraftState {
  const touched = draft.manualTouches ?? {};
  const next: CampaignDraftState = { ...draft, defaultSources: { ...draft.defaultSources } };
  if (touched.narrator !== true) {
    next.narratorConnectionId = tavaRoleDefault(settings, "narrator");
    next.defaultSources.narrator = true;
  }
  if (touched.planning !== true) {
    next.planConnectionId = tavaRoleDefault(settings, "planning");
    next.defaultSources.planning = true;
  }
  if (touched.records !== true) {
    next.recordsConnectionId = tavaRoleDefault(settings, "records");
    next.defaultSources.records = true;
  }
  if (touched.speaker !== true) {
    next.speakerConnectionId = tavaRoleDefault(settings, "speaker");
    next.defaultSources.speaker = true;
  }
  if (touched.debug !== true) {
    next.storeRawModelOutput = settings.storeRawModelOutput === true;
    next.defaultSources.debug = true;
  }
  return next;
}

// A manual pick replaces the draft value and clears the default-source flag
// for that role, so the row stops saying "From Tavola settings". The pick is
// also recorded in manualTouches so a defaults Retry never overwrites an
// explicit null (Speaker Off, Same as Narrator) with the default.
export function setDraftRoleValue(
  draft: CampaignDraftState,
  role: "narrator" | "planning" | "records" | "speaker",
  value: string | null,
): CampaignDraftState {
  const next = { ...draft, defaultSources: { ...draft.defaultSources } };
  if (role === "narrator") next.narratorConnectionId = normalizeCampaignConnectionId(value);
  else if (role === "planning") next.planConnectionId = normalizeCampaignConnectionId(value);
  else if (role === "records") next.recordsConnectionId = normalizeCampaignConnectionId(value);
  else next.speakerConnectionId = normalizeCampaignConnectionId(value);
  next.defaultSources[role] = false;
  next.manualTouches = { ...draft.manualTouches, [role]: true };
  return next;
}

export function setDraftDebugValue(draft: CampaignDraftState, value: boolean): CampaignDraftState {
  return {
    ...draft,
    storeRawModelOutput: value,
    defaultSources: { ...draft.defaultSources, debug: false },
    manualTouches: { ...draft.manualTouches, debug: true },
  };
}

// The player toggles one role's Save as Tavola default checkbox. The choice
// stays in the draft, so draft writes and failed saves keep it.
export function setDraftSaveAsDefault(
  draft: CampaignDraftState,
  role: TavolaSettingsRole,
  checked: boolean,
): CampaignDraftState {
  return { ...draft, saveAsDefault: { ...draft.saveAsDefault, [role]: checked } };
}

// The Save as Tavola default checkbox shows on a Setup role row only while
// that role has no default yet (null default id) and the row holds a concrete
// connection the player could save. Planning and Records null defaults already
// mean Same as Narrator and Speaker null means Off, so an empty row offers
// nothing to save.
export function saveAsDefaultVisible(
  settings: TavolaSettings | null,
  role: TavolaSettingsRole,
  value: string | null,
): boolean {
  if (!settings) return false;
  if (value === null) return false;
  return tavaRoleDefault(settings, role) === null;
}

// The roles a successful campaign save may write as Tavola defaults: every
// role the player left checked that holds a concrete connection and whose
// default is still missing in the last read settings. Same as Narrator, Off,
// and empty rows carry no concrete value and save nothing; a default that
// already exists is never overwritten from Setup. The image connection lives
// in the art draft, so it is passed separately.
export function saveAsDefaultChoices(
  draft: CampaignDraftState,
  imageConnectionId: string | null,
  settings: TavolaSettings,
): Array<{ role: TavolaSettingsRole; value: string }> {
  const values: Record<TavolaSettingsRole, string | null> = {
    narrator: draft.narratorConnectionId,
    planning: draft.planConnectionId,
    records: draft.recordsConnectionId,
    speaker: draft.speakerConnectionId,
    image: imageConnectionId,
  };
  const choices: Array<{ role: TavolaSettingsRole; value: string }> = [];
  for (const role of TAVOLA_SETTING_ROLES) {
    if (draft.saveAsDefault[role] !== true) continue;
    const value = normalizeCampaignConnectionId(values[role]);
    if (value === null) continue;
    if (tavaRoleDefault(settings, role) !== null) continue;
    choices.push({ role, value });
  }
  return choices;
}

// One CAS write carries every checked role: the body starts from the values
// last read (so the painting and portrait fields the screen does not show are
// preserved exactly) and replaces only the checked role fields.
export function buildSaveAsDefaultSettingsBody(
  readSettings: TavolaSettings,
  expectedRevision: number | null,
  choices: ReadonlyArray<{ role: TavolaSettingsRole; value: string | null }>,
): (TavolaSettings & { expectedRevision: number | null }) | null {
  const body = { ...readSettings, expectedRevision };
  let changed = false;
  for (const choice of choices) {
    if (choice.value === null) continue;
    const field = TAVOLA_ROLE_SETTING_FIELD[choice.role];
    if (body[field] === choice.value) continue;
    (body as Record<string, unknown>)[field] = choice.value;
    changed = true;
  }
  return changed ? body : null;
}

// True when a Save press must run the Save-as-Tavola-default settings write
// even when the campaign patch is empty: at least one checked role holds a
// concrete connection whose default is still missing, so the CAS body would
// change something. After a failed defaults write the checkbox stays checked
// and the default stays missing, so the next Save retries the write. After a
// successful write the default exists and this returns false.
export function saveAsDefaultWriteNeeded(
  draft: CampaignDraftState,
  imageConnectionId: string | null,
  settings: TavolaSettings | null,
): boolean {
  if (!settings) return false;
  const choices = saveAsDefaultChoices(draft, imageConnectionId, settings);
  if (choices.length === 0) return false;
  return buildSaveAsDefaultSettingsBody(settings, null, choices) !== null;
}

// State machine for the Tavola settings screen. The edit copy always keeps
// every field of the last read, including the painting and portrait fields
// the screen does not render, so Save preserves them untouched. A failed or
// conflicting save keeps every edit; only Discard or Reload latest replaces
// the edit copy.
export interface TavolaSettingsEditState {
  read: TavolaSettings;
  revision: number | null;
  edit: TavolaSettings;
  status: "idle" | "saving" | "saved" | "error" | "conflict";
  message: string | null;
  currentRevision: number | null;
}

export function tavaSettingsEditBegin(
  settings: TavolaSettings,
  revision: number | null,
): TavolaSettingsEditState {
  return {
    read: { ...settings },
    revision,
    edit: { ...settings },
    status: "idle",
    message: null,
    currentRevision: null,
  };
}

export function tavaSettingsEditSetRole(
  state: TavolaSettingsEditState,
  role: TavolaSettingsRole,
  value: string | null,
): TavolaSettingsEditState {
  const field = TAVOLA_ROLE_SETTING_FIELD[role];
  return {
    ...state,
    edit: { ...state.edit, [field]: normalizeCampaignConnectionId(value) },
    status: state.status === "saved" ? "idle" : state.status,
    message: state.status === "saved" ? null : state.message,
  };
}

export function tavaSettingsEditSetDebug(
  state: TavolaSettingsEditState,
  value: boolean,
): TavolaSettingsEditState {
  return {
    ...state,
    edit: { ...state.edit, storeRawModelOutput: value },
    status: state.status === "saved" ? "idle" : state.status,
    message: state.status === "saved" ? null : state.message,
  };
}

export function tavaSettingsEditSetPortraits(
  state: TavolaSettingsEditState,
  value: TavolaPortraitMode,
): TavolaSettingsEditState {
  return {
    ...state,
    edit: { ...state.edit, portraits: value },
    status: state.status === "saved" ? "idle" : state.status,
    message: state.status === "saved" ? null : state.message,
  };
}

export function tavaSettingsEditSetPaintAutomatically(
  state: TavolaSettingsEditState,
  value: boolean,
): TavolaSettingsEditState {
  return {
    ...state,
    edit: { ...state.edit, paintAutomatically: value },
    status: state.status === "saved" ? "idle" : state.status,
    message: state.status === "saved" ? null : state.message,
  };
}

export function tavaSettingsDirty(state: TavolaSettingsEditState): boolean {
  return (Object.keys(state.edit) as (keyof TavolaSettings)[]).some(
    (key) => state.edit[key] !== state.read[key],
  );
}

export function tavaSettingsEditDiscard(state: TavolaSettingsEditState): TavolaSettingsEditState {
  return { ...state, edit: { ...state.read }, status: "idle", message: null, currentRevision: null };
}

export function tavaSettingsEditSaveStart(state: TavolaSettingsEditState): TavolaSettingsEditState {
  return { ...state, status: "saving", message: null };
}

export function tavaSettingsEditSaveSuccess(
  _state: TavolaSettingsEditState,
  settings: TavolaSettings,
  revision: number | null,
): TavolaSettingsEditState {
  return {
    read: { ...settings },
    revision,
    edit: { ...settings },
    status: "saved",
    message: "Tavola settings saved.",
    currentRevision: null,
  };
}

// A failed save keeps every edit: only the status and message change.
export function tavaSettingsEditSaveFailure(
  state: TavolaSettingsEditState,
  message: string,
): TavolaSettingsEditState {
  return { ...state, status: "error", message, currentRevision: null };
}

// A conflict also keeps every edit and names the current revision; Save stays
// blocked until the player reloads the latest values or discards.
export function tavaSettingsEditSaveConflict(
  state: TavolaSettingsEditState,
  currentRevision: number | null,
): TavolaSettingsEditState {
  return { ...state, status: "conflict", currentRevision, message: null };
}

// The PUT body carries the whole edit copy under the read revision, so the
// fields the screen does not render keep their read values.
export function tavaSettingsSaveBody(
  state: TavolaSettingsEditState,
): TavolaSettings & { expectedRevision: number | null } {
  return { ...state.edit, expectedRevision: state.revision };
}

// Pending Settings edits for one campaign. Field edits are sparse so untouched
// fields follow the latest saved campaign after a refresh or conflict. Each
// connection picker keeps a pending clear (null) distinct from no edit.
export interface PendingSettings {
  campaignId: string;
  fieldEdits: Partial<CampaignFieldsShape>;
  connection: { connectionId: string | null } | null;
  recordsConnection: { connectionId: string | null } | null;
  planConnection: { connectionId: string | null } | null;
  speakerConnection: { connectionId: string | null } | null;
  storeRawModelOutput: { value: boolean } | null;
}

function pendingSettingsBase(pending: PendingSettings | null, campaignId: string): PendingSettings {
  return pending !== null && pending.campaignId === campaignId
    ? pending
    : {
        campaignId,
        fieldEdits: {},
        connection: null,
        recordsConnection: null,
        planConnection: null,
        speakerConnection: null,
        storeRawModelOutput: null,
      };
}

export function applyPendingFieldChange(
  pending: PendingSettings | null,
  campaignId: string,
  field: CampaignTextField,
  value: string,
): PendingSettings {
  const base = pendingSettingsBase(pending, campaignId);
  return {
    ...base,
    fieldEdits: { ...base.fieldEdits, [field]: value },
  };
}

export function applyPendingConnectionChange(
  pending: PendingSettings | null,
  campaignId: string,
  connectionId: string | null,
): PendingSettings {
  const base = pendingSettingsBase(pending, campaignId);
  return {
    ...base,
    connection: { connectionId: normalizeCampaignConnectionId(connectionId) },
  };
}

export function applyPendingRecordsConnectionChange(
  pending: PendingSettings | null,
  campaignId: string,
  connectionId: string | null,
): PendingSettings {
  const base = pendingSettingsBase(pending, campaignId);
  return {
    ...base,
    recordsConnection: { connectionId: normalizeCampaignConnectionId(connectionId) },
  };
}

export function applyPendingPlanConnectionChange(
  pending: PendingSettings | null,
  campaignId: string,
  connectionId: string | null,
): PendingSettings {
  const base = pendingSettingsBase(pending, campaignId);
  return {
    ...base,
    planConnection: { connectionId: normalizeCampaignConnectionId(connectionId) },
  };
}

// A null speaker connection means Off, never Same as Narrator.
export function applyPendingSpeakerConnectionChange(
  pending: PendingSettings | null,
  campaignId: string,
  connectionId: string | null,
): PendingSettings {
  const base = pendingSettingsBase(pending, campaignId);
  return {
    ...base,
    speakerConnection: { connectionId: normalizeCampaignConnectionId(connectionId) },
  };
}

export function applyPendingStoreRawOutputChange(
  pending: PendingSettings | null,
  campaignId: string,
  value: boolean,
): PendingSettings {
  const base = pendingSettingsBase(pending, campaignId);
  return {
    ...base,
    storeRawModelOutput: { value: value === true },
  };
}

export const STORE_RAW_MODEL_OUTPUT_LABEL = "Store raw model output";
export const STORE_RAW_MODEL_OUTPUT_HELP =
  "Store raw model text from each call for History GM notes, and every Story pitch with your rewrite notes. Tavola never stores prompt text. Each stored output is at most 8000 Unicode code points, including the truncation marker.";

export function campaignStoreRawOutput(stored: { storeRawModelOutput?: unknown }): boolean {
  return stored.storeRawModelOutput !== false;
}

export interface SetupCampaignCreateInput extends CampaignFieldsShape {
  narratorConnectionId: string | null;
  recordsConnectionId: string | null;
  planConnectionId: string | null;
  speakerConnectionId: string | null;
  openingPlan: string;
  storeRawModelOutput: boolean;
}

// Create body for a setup draft. The Debug choice is part of the draft.
export function buildSetupCreateInput(
  draft: CampaignDraftState,
  openingPlan: string,
): SetupCampaignCreateInput {
  return {
    ...draft.fields,
    narratorConnectionId: draft.narratorConnectionId,
    recordsConnectionId: draft.recordsConnectionId,
    planConnectionId: draft.planConnectionId,
    speakerConnectionId: draft.speakerConnectionId,
    openingPlan,
    storeRawModelOutput: draft.storeRawModelOutput !== false,
  };
}

export interface SetupCampaignPatch extends Partial<CampaignFieldsShape> {
  expectedRevision: number;
  narratorConnectionId?: string | null;
  recordsConnectionId?: string | null;
  planConnectionId?: string | null;
  speakerConnectionId?: string | null;
  openingPlan?: string;
  storeRawModelOutput?: boolean;
}

// Setup draft PATCH change detection, including the Debug choice.
export function buildSetupPatchInput(
  campaign: CampaignDraftSource & { openingPlan?: string },
  draft: CampaignDraftState,
  revision: number,
  openingPlan: string,
): { patch: SetupCampaignPatch; changeCount: number } {
  const base = campaignToDraft(campaign);
  const changes = changedCampaignFields(base.fields, draft.fields);
  const patch: SetupCampaignPatch = { expectedRevision: revision, ...changes };
  let changeCount = Object.keys(changes).length;
  if (draft.narratorConnectionId !== base.narratorConnectionId) {
    patch.narratorConnectionId = draft.narratorConnectionId;
    changeCount += 1;
  }
  if ((draft.recordsConnectionId ?? null) !== base.recordsConnectionId) {
    patch.recordsConnectionId = draft.recordsConnectionId;
    changeCount += 1;
  }
  if ((draft.planConnectionId ?? null) !== base.planConnectionId) {
    patch.planConnectionId = draft.planConnectionId;
    changeCount += 1;
  }
  if ((draft.speakerConnectionId ?? null) !== base.speakerConnectionId) {
    patch.speakerConnectionId = draft.speakerConnectionId;
    changeCount += 1;
  }
  if (openingPlan !== (campaign.openingPlan ?? "")) {
    patch.openingPlan = openingPlan;
    changeCount += 1;
  }
  if ((draft.storeRawModelOutput !== false) !== base.storeRawModelOutput) {
    patch.storeRawModelOutput = draft.storeRawModelOutput !== false;
    changeCount += 1;
  }
  return { patch, changeCount };
}

export interface SettingsDisplayValues {
  fields: CampaignFieldsShape;
  narratorConnectionId: string | null;
  recordsConnectionId: string | null;
  planConnectionId: string | null;
  speakerConnectionId: string | null;
  storeRawModelOutput: boolean;
}

// Values shown in Settings: local field text and pending connections where set,
// and the latest saved values for untouched fields.
export function settingsDisplayValues(
  stored: CampaignDraftSource,
  pending: PendingSettings | null,
): SettingsDisplayValues {
  const base = campaignToDraft(stored);
  const fields = { ...base.fields };
  if (pending) {
    for (const field of CAMPAIGN_TEXT_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(pending.fieldEdits, field)) continue;
      const value = pending.fieldEdits[field];
      if (typeof value === "string") fields[field] = value;
    }
  }
  const narratorConnectionId = pending?.connection
    ? normalizeCampaignConnectionId(pending.connection.connectionId)
    : base.narratorConnectionId;
  const recordsConnectionId = pending?.recordsConnection
    ? normalizeCampaignConnectionId(pending.recordsConnection.connectionId)
    : normalizeCampaignConnectionId(stored.recordsConnectionId ?? null);
  const planConnectionId = pending?.planConnection
    ? normalizeCampaignConnectionId(pending.planConnection.connectionId)
    : normalizeCampaignConnectionId(stored.planConnectionId ?? null);
  const speakerConnectionId = pending?.speakerConnection
    ? normalizeCampaignConnectionId(pending.speakerConnection.connectionId)
    : normalizeCampaignConnectionId(stored.speakerConnectionId ?? null);
  const storeRawModelOutput = pending?.storeRawModelOutput
    ? pending.storeRawModelOutput.value === true
    : campaignStoreRawOutput(stored);
  return {
    fields,
    narratorConnectionId,
    recordsConnectionId,
    planConnectionId,
    speakerConnectionId,
    storeRawModelOutput,
  };
}

// Field changes are computed from the displayed values against the latest
// stored campaign, so a touched-but-equal entry is not an edit.
export function settingsFieldChanges(
  stored: CampaignDraftSource,
  pending: PendingSettings | null,
): Partial<CampaignFieldsShape> {
  const base = campaignToDraft(stored).fields;
  const next = settingsDisplayValues(stored, pending).fields;
  return changedCampaignFields(base, next);
}

export function settingsHasFieldChanges(
  stored: CampaignDraftSource,
  pending: PendingSettings | null,
): boolean {
  return Object.keys(settingsFieldChanges(stored, pending)).length > 0;
}

export function settingsHasConnectionChange(
  stored: CampaignDraftSource,
  pending: PendingSettings | null,
): boolean {
  const base = campaignToDraft(stored).narratorConnectionId;
  return settingsDisplayValues(stored, pending).narratorConnectionId !== base;
}

export function settingsHasRecordsConnectionChange(
  stored: CampaignDraftSource,
  pending: PendingSettings | null,
): boolean {
  const base = normalizeCampaignConnectionId(stored.recordsConnectionId ?? null);
  return settingsDisplayValues(stored, pending).recordsConnectionId !== base;
}

export function settingsHasPlanConnectionChange(
  stored: CampaignDraftSource,
  pending: PendingSettings | null,
): boolean {
  const base = normalizeCampaignConnectionId(stored.planConnectionId ?? null);
  return settingsDisplayValues(stored, pending).planConnectionId !== base;
}

// A null speaker connection means Off. The dirty check compares against the
// saved value with the same normalization, so a staged Off is distinct from
// no edit.
export function settingsHasSpeakerConnectionChange(
  stored: CampaignDraftSource,
  pending: PendingSettings | null,
): boolean {
  const base = normalizeCampaignConnectionId(stored.speakerConnectionId ?? null);
  return settingsDisplayValues(stored, pending).speakerConnectionId !== base;
}

export function settingsHasStoreRawOutputChange(
  stored: CampaignDraftSource,
  pending: PendingSettings | null,
): boolean {
  return settingsDisplayValues(stored, pending).storeRawModelOutput !== campaignStoreRawOutput(stored);
}

export interface SettingsFieldPatch extends Partial<CampaignFieldsShape> {
  expectedRevision: number;
}

export interface SettingsConnectionPatch {
  expectedRevision: number;
  narratorConnectionId: string | null;
}

export interface SettingsRecordsConnectionPatch {
  expectedRevision: number;
  recordsConnectionId: string | null;
}

export interface SettingsPlanConnectionPatch {
  expectedRevision: number;
  planConnectionId: string | null;
}

export interface SettingsSpeakerConnectionPatch {
  expectedRevision: number;
  speakerConnectionId: string | null;
}

export interface SettingsStoreRawOutputPatch {
  expectedRevision: number;
  storeRawModelOutput: boolean;
}

// Builds a field-only PATCH with the changed fields against the latest saved
// campaign. Returns null when no field changed.
export function buildSettingsFieldPatch(
  stored: CampaignDraftSource,
  pending: PendingSettings | null,
  expectedRevision: number,
): SettingsFieldPatch | null {
  if (!pending) return null;
  const changes = settingsFieldChanges(stored, pending);
  if (Object.keys(changes).length === 0) return null;
  return { expectedRevision, ...changes };
}

// Builds a Narrator connection-only PATCH. Returns null when no pending
// selection differs from the latest saved campaign.
export function buildSettingsConnectionPatch(
  stored: CampaignDraftSource,
  pending: PendingSettings | null,
  expectedRevision: number,
): SettingsConnectionPatch | null {
  if (!pending || !pending.connection) return null;
  const base = campaignToDraft(stored).narratorConnectionId;
  const connectionId = normalizeCampaignConnectionId(pending.connection.connectionId);
  if (connectionId === base) return null;
  return { expectedRevision, narratorConnectionId: connectionId };
}

// Builds a Records connection-only PATCH. A null selection means Same as
// Narrator. Returns null when the pending selection matches the saved campaign.
export function buildSettingsRecordsConnectionPatch(
  stored: CampaignDraftSource,
  pending: PendingSettings | null,
  expectedRevision: number,
): SettingsRecordsConnectionPatch | null {
  if (!pending || !pending.recordsConnection) return null;
  const base = normalizeCampaignConnectionId(stored.recordsConnectionId ?? null);
  const connectionId = normalizeCampaignConnectionId(pending.recordsConnection.connectionId);
  if (connectionId === base) return null;
  return { expectedRevision, recordsConnectionId: connectionId };
}

// Builds a Planning connection-only PATCH. A null selection means Same as
// Narrator. Returns null when the pending selection matches the saved campaign.
export function buildSettingsPlanConnectionPatch(
  stored: CampaignDraftSource,
  pending: PendingSettings | null,
  expectedRevision: number,
): SettingsPlanConnectionPatch | null {
  if (!pending || !pending.planConnection) return null;
  const base = normalizeCampaignConnectionId(stored.planConnectionId ?? null);
  const connectionId = normalizeCampaignConnectionId(pending.planConnection.connectionId);
  if (connectionId === base) return null;
  return { expectedRevision, planConnectionId: connectionId };
}

// Builds a Speaker labels connection-only PATCH. A null selection means Off,
// never Same as Narrator. Returns null when the pending selection matches the
// saved campaign.
export function buildSettingsSpeakerConnectionPatch(
  stored: CampaignDraftSource,
  pending: PendingSettings | null,
  expectedRevision: number,
): SettingsSpeakerConnectionPatch | null {
  if (!pending || !pending.speakerConnection) return null;
  const base = normalizeCampaignConnectionId(stored.speakerConnectionId ?? null);
  const connectionId = normalizeCampaignConnectionId(pending.speakerConnection.connectionId);
  if (connectionId === base) return null;
  return { expectedRevision, speakerConnectionId: connectionId };
}

export function buildSettingsStoreRawOutputPatch(
  stored: CampaignDraftSource,
  pending: PendingSettings | null,
  expectedRevision: number,
): SettingsStoreRawOutputPatch | null {
  if (!pending || !pending.storeRawModelOutput) return null;
  const value = pending.storeRawModelOutput.value === true;
  if (value === campaignStoreRawOutput(stored)) return null;
  return { expectedRevision, storeRawModelOutput: value };
}

export function clearPendingFieldEdits(
  pending: PendingSettings | null,
  campaignId: string,
): PendingSettings | null {
  if (!pending || pending.campaignId !== campaignId) return pending;
  if (
    pending.connection === null &&
    pending.recordsConnection === null &&
    pending.planConnection === null &&
    pending.speakerConnection === null &&
    pending.storeRawModelOutput === null
  )
    return null;
  return {
    campaignId,
    fieldEdits: {},
    connection: pending.connection,
    recordsConnection: pending.recordsConnection,
    planConnection: pending.planConnection,
    speakerConnection: pending.speakerConnection,
    storeRawModelOutput: pending.storeRawModelOutput,
  };
}

export function clearPendingConnectionEdits(
  pending: PendingSettings | null,
  campaignId: string,
): PendingSettings | null {
  if (!pending || pending.campaignId !== campaignId) return pending;
  if (
    Object.keys(pending.fieldEdits).length === 0 &&
    pending.recordsConnection === null &&
    pending.planConnection === null &&
    pending.speakerConnection === null &&
    pending.storeRawModelOutput === null
  )
    return null;
  return {
    campaignId,
    fieldEdits: pending.fieldEdits,
    connection: null,
    recordsConnection: pending.recordsConnection,
    planConnection: pending.planConnection,
    speakerConnection: pending.speakerConnection,
    storeRawModelOutput: pending.storeRawModelOutput,
  };
}

export function clearPendingRecordsConnectionEdits(
  pending: PendingSettings | null,
  campaignId: string,
): PendingSettings | null {
  if (!pending || pending.campaignId !== campaignId) return pending;
  if (
    Object.keys(pending.fieldEdits).length === 0 &&
    pending.connection === null &&
    pending.planConnection === null &&
    pending.speakerConnection === null &&
    pending.storeRawModelOutput === null
  )
    return null;
  return {
    campaignId,
    fieldEdits: pending.fieldEdits,
    connection: pending.connection,
    recordsConnection: null,
    planConnection: pending.planConnection,
    speakerConnection: pending.speakerConnection,
    storeRawModelOutput: pending.storeRawModelOutput,
  };
}

export function clearPendingPlanConnectionEdits(
  pending: PendingSettings | null,
  campaignId: string,
): PendingSettings | null {
  if (!pending || pending.campaignId !== campaignId) return pending;
  if (
    Object.keys(pending.fieldEdits).length === 0 &&
    pending.connection === null &&
    pending.recordsConnection === null &&
    pending.speakerConnection === null &&
    pending.storeRawModelOutput === null
  )
    return null;
  return {
    campaignId,
    fieldEdits: pending.fieldEdits,
    connection: pending.connection,
    recordsConnection: pending.recordsConnection,
    planConnection: null,
    speakerConnection: pending.speakerConnection,
    storeRawModelOutput: pending.storeRawModelOutput,
  };
}

export function clearPendingSpeakerConnectionEdits(
  pending: PendingSettings | null,
  campaignId: string,
): PendingSettings | null {
  if (!pending || pending.campaignId !== campaignId) return pending;
  if (
    Object.keys(pending.fieldEdits).length === 0 &&
    pending.connection === null &&
    pending.recordsConnection === null &&
    pending.planConnection === null &&
    pending.storeRawModelOutput === null
  )
    return null;
  return {
    campaignId,
    fieldEdits: pending.fieldEdits,
    connection: pending.connection,
    recordsConnection: pending.recordsConnection,
    planConnection: pending.planConnection,
    speakerConnection: null,
    storeRawModelOutput: pending.storeRawModelOutput,
  };
}

export function clearPendingStoreRawOutputEdit(
  pending: PendingSettings | null,
  campaignId: string,
): PendingSettings | null {
  if (!pending || pending.campaignId !== campaignId) return pending;
  if (
    Object.keys(pending.fieldEdits).length === 0 &&
    pending.connection === null &&
    pending.recordsConnection === null &&
    pending.planConnection === null &&
    pending.speakerConnection === null
  )
    return null;
  return {
    campaignId,
    fieldEdits: pending.fieldEdits,
    connection: pending.connection,
    recordsConnection: pending.recordsConnection,
    planConnection: pending.planConnection,
    speakerConnection: pending.speakerConnection,
    storeRawModelOutput: null,
  };
}

function hasPendingSettingsEdits(pending: PendingSettings): boolean {
  return (
    Object.keys(pending.fieldEdits).length > 0 ||
    pending.connection !== null ||
    pending.recordsConnection !== null ||
    pending.planConnection !== null ||
    pending.speakerConnection !== null ||
    pending.storeRawModelOutput !== null
  );
}

// Clears only the field edits that were sent and still match the sent value.
// A field changed again while the save was in flight stays pending.
export function clearSavedFieldEdits(
  pending: PendingSettings | null,
  campaignId: string,
  sent: Partial<CampaignFieldsShape>,
): PendingSettings | null {
  if (!pending || pending.campaignId !== campaignId) return pending;
  const fieldEdits: Partial<CampaignFieldsShape> = { ...pending.fieldEdits };
  for (const field of CAMPAIGN_TEXT_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(sent, field)) continue;
    const sentValue = sent[field];
    if (typeof sentValue === "string" && fieldEdits[field] === sentValue) delete fieldEdits[field];
  }
  const next: PendingSettings = {
    campaignId,
    fieldEdits,
    connection: pending.connection,
    recordsConnection: pending.recordsConnection,
    planConnection: pending.planConnection,
    speakerConnection: pending.speakerConnection,
    storeRawModelOutput: pending.storeRawModelOutput,
  };
  return hasPendingSettingsEdits(next) ? next : null;
}

// Clears the connection edit only if it still equals the sent connection id.
// A new selection made while the save was in flight stays pending.
export function clearSavedConnectionEdit(
  pending: PendingSettings | null,
  campaignId: string,
  sentConnectionId: string | null,
): PendingSettings | null {
  if (!pending || pending.campaignId !== campaignId) return pending;
  const sent = normalizeCampaignConnectionId(sentConnectionId);
  const connection =
    pending.connection !== null && normalizeCampaignConnectionId(pending.connection.connectionId) === sent
      ? null
      : pending.connection;
  const next: PendingSettings = {
    campaignId,
    fieldEdits: pending.fieldEdits,
    connection,
    recordsConnection: pending.recordsConnection,
    planConnection: pending.planConnection,
    speakerConnection: pending.speakerConnection,
    storeRawModelOutput: pending.storeRawModelOutput,
  };
  return hasPendingSettingsEdits(next) ? next : null;
}

// Clears the Records connection edit only if it still equals the sent id.
export function clearSavedRecordsConnectionEdit(
  pending: PendingSettings | null,
  campaignId: string,
  sentConnectionId: string | null,
): PendingSettings | null {
  if (!pending || pending.campaignId !== campaignId) return pending;
  const sent = normalizeCampaignConnectionId(sentConnectionId);
  const recordsConnection =
    pending.recordsConnection !== null &&
    normalizeCampaignConnectionId(pending.recordsConnection.connectionId) === sent
      ? null
      : pending.recordsConnection;
  const next: PendingSettings = {
    campaignId,
    fieldEdits: pending.fieldEdits,
    connection: pending.connection,
    recordsConnection,
    planConnection: pending.planConnection,
    speakerConnection: pending.speakerConnection,
    storeRawModelOutput: pending.storeRawModelOutput,
  };
  return hasPendingSettingsEdits(next) ? next : null;
}

// Clears the Planning connection edit only if it still equals the sent id.
export function clearSavedPlanConnectionEdit(
  pending: PendingSettings | null,
  campaignId: string,
  sentConnectionId: string | null,
): PendingSettings | null {
  if (!pending || pending.campaignId !== campaignId) return pending;
  const sent = normalizeCampaignConnectionId(sentConnectionId);
  const planConnection =
    pending.planConnection !== null &&
    normalizeCampaignConnectionId(pending.planConnection.connectionId) === sent
      ? null
      : pending.planConnection;
  const next: PendingSettings = {
    campaignId,
    fieldEdits: pending.fieldEdits,
    connection: pending.connection,
    recordsConnection: pending.recordsConnection,
    planConnection,
    speakerConnection: pending.speakerConnection,
    storeRawModelOutput: pending.storeRawModelOutput,
  };
  return hasPendingSettingsEdits(next) ? next : null;
}

// Clears the Speaker labels connection edit only if it still equals the sent
// id. A null sent id means Off was saved.
export function clearSavedSpeakerConnectionEdit(
  pending: PendingSettings | null,
  campaignId: string,
  sentConnectionId: string | null,
): PendingSettings | null {
  if (!pending || pending.campaignId !== campaignId) return pending;
  const sent = normalizeCampaignConnectionId(sentConnectionId);
  const speakerConnection =
    pending.speakerConnection !== null &&
    normalizeCampaignConnectionId(pending.speakerConnection.connectionId) === sent
      ? null
      : pending.speakerConnection;
  const next: PendingSettings = {
    campaignId,
    fieldEdits: pending.fieldEdits,
    connection: pending.connection,
    recordsConnection: pending.recordsConnection,
    planConnection: pending.planConnection,
    speakerConnection,
    storeRawModelOutput: pending.storeRawModelOutput,
  };
  return hasPendingSettingsEdits(next) ? next : null;
}

// Clears the raw output setting edit only if it still equals the sent value.
export function clearSavedStoreRawOutputEdit(
  pending: PendingSettings | null,
  campaignId: string,
  sentValue: boolean,
): PendingSettings | null {
  if (!pending || pending.campaignId !== campaignId) return pending;
  const matches = pending.storeRawModelOutput !== null && pending.storeRawModelOutput.value === sentValue;
  const next: PendingSettings = {
    campaignId,
    fieldEdits: pending.fieldEdits,
    connection: pending.connection,
    recordsConnection: pending.recordsConnection,
    planConnection: pending.planConnection,
    speakerConnection: pending.speakerConnection,
    storeRawModelOutput: matches ? null : pending.storeRawModelOutput,
  };
  return hasPendingSettingsEdits(next) ? next : null;
}

export function isValidRequestId(value: unknown): value is string {
  return typeof value === "string" && SAFE_REQUEST_ID_PATTERN.test(value);
}

export function parseStoredJobId(raw: string | null): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return SAFE_REQUEST_ID_PATTERN.test(trimmed) ? trimmed : null;
}

export function campaignDraftStorageKey(campaignId: string): string {
  return `${SESSION_KEY_PREFIX}draft:${campaignId}`;
}

export function newCampaignDraftStorageKey(): string {
  return `${SESSION_KEY_PREFIX}draft:new`;
}

export function openingStorageKey(campaignId: string): string {
  return `${SESSION_KEY_PREFIX}opening:${campaignId}`;
}

export function actStorageKey(campaignId: string): string {
  return `${SESSION_KEY_PREFIX}act:${campaignId}`;
}

export function composerStorageKey(campaignId: string): string {
  return `${SESSION_KEY_PREFIX}composer:${campaignId}`;
}

export function correctionDraftsStorageKey(campaignId: string): string {
  return `${SESSION_KEY_PREFIX}corrections:${campaignId}`;
}

export function turnNoteDraftStorageKey(campaignId: string, turnId: string): string {
  return `${SESSION_KEY_PREFIX}turn-note:${campaignId}:${turnId}`;
}

// The desired feedback values a PATCH sends. The note keeps its confirmed
// value across rating toggles, and the rating keeps its confirmed value
// across note saves and deletes.
export interface TurnFeedbackDesired {
  rating: FeedbackRating | null;
  note: string | null;
}

export type TurnNoteTextError = "empty" | "too_long";

// Outer ends are trimmed. Internal whitespace and line breaks are preserved.
// A blank note is not saved; the caller offers Delete for a saved note.
export function validateTurnNoteText(
  raw: string,
): { ok: true; value: string } | { ok: false; error: TurnNoteTextError } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: false, error: "empty" };
  if (!codePointsAtMost(trimmed, TURN_ANNOTATION_LIMITS.noteCodePointsMax)) {
    return { ok: false, error: "too_long" };
  }
  return { ok: true, value: trimmed };
}

// Thumbs are mutually exclusive toggles. Selecting the active thumb clears
// the rating; selecting the other thumb switches it. The note does not change.
export function desiredForRatingToggle(
  current: TurnFeedback | null,
  clicked: FeedbackRating,
): TurnFeedbackDesired {
  const rating = current?.rating ?? null;
  return {
    rating: rating === clicked ? null : clicked,
    note: current?.note ?? null,
  };
}

export function desiredForNoteSave(current: TurnFeedback | null, note: string): TurnFeedbackDesired {
  return { rating: current?.rating ?? null, note };
}

// Deleting a note leaves the rating unchanged.
export function desiredForNoteDelete(current: TurnFeedback | null): TurnFeedbackDesired {
  return { rating: current?.rating ?? null, note: null };
}

export function activeRouteStorageKey(): string {
  return `${SESSION_KEY_PREFIX}route`;
}

export type StoredRoute =
  | { screen: "campaigns" }
  | { screen: "setup"; campaignId: string | null }
  | { screen: "play"; campaignId: string }
  | { screen: "tavola-settings" };

export function serializeStoredRoute(route: StoredRoute): string {
  return JSON.stringify(route);
}

export function parseStoredRoute(raw: string | null): StoredRoute | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (parsed.screen === "campaigns") return { screen: "campaigns" };
  if (parsed.screen === "tavola-settings") return { screen: "tavola-settings" };
  if (parsed.screen === "setup") {
    if (parsed.campaignId === null) return { screen: "setup", campaignId: null };
    if (typeof parsed.campaignId === "string" && isValidCampaignId(parsed.campaignId)) {
      return { screen: "setup", campaignId: parsed.campaignId };
    }
    return null;
  }
  if (
    parsed.screen === "play" &&
    typeof parsed.campaignId === "string" &&
    isValidCampaignId(parsed.campaignId)
  ) {
    return { screen: "play", campaignId: parsed.campaignId };
  }
  return null;
}

export interface OpeningStorageState {
  requestId: string | null;
  jobId: string | null;
}

export const EMPTY_OPENING_STATE: Readonly<OpeningStorageState> = Object.freeze({
  requestId: null,
  jobId: null,
});

export function isEmptyOpeningState(state: OpeningStorageState): boolean {
  return state.requestId === null && state.jobId === null;
}

export function serializeOpeningState(state: OpeningStorageState): string {
  return JSON.stringify({
    requestId: isValidRequestId(state.requestId) ? state.requestId : null,
    jobId: parseStoredJobId(state.jobId),
  });
}

export function parseStoredOpeningState(raw: string | null): OpeningStorageState {
  if (!raw) return { ...EMPTY_OPENING_STATE };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...EMPTY_OPENING_STATE };
  }
  if (!isRecord(parsed)) return { ...EMPTY_OPENING_STATE };
  return {
    requestId: isValidRequestId(parsed.requestId) ? parsed.requestId : null,
    jobId: parseStoredJobId(typeof parsed.jobId === "string" ? parsed.jobId : null),
  };
}

export interface RandomSource {
  randomUUID?: () => string;
  getRandomValues?: (array: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>;
}

function fillUuidV4Bytes(bytes: Uint8Array): void {
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
}

function formatUuidV4(bytes: Uint8Array): string {
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function generateRequestId(source?: RandomSource): string {
  const cryptoSource: RandomSource | undefined =
    source ??
    (typeof globalThis.crypto !== "undefined"
      ? {
          randomUUID:
            typeof globalThis.crypto.randomUUID === "function"
              ? () => globalThis.crypto.randomUUID()
              : undefined,
          getRandomValues:
            typeof globalThis.crypto.getRandomValues === "function"
              ? (bytes: Uint8Array<ArrayBuffer>) => globalThis.crypto.getRandomValues(bytes)
              : undefined,
        }
      : undefined);
  if (cryptoSource && typeof cryptoSource.randomUUID === "function") {
    const value = cryptoSource.randomUUID();
    if (isValidRequestId(value)) return value;
  }
  if (cryptoSource && typeof cryptoSource.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    cryptoSource.getRandomValues(bytes);
    fillUuidV4Bytes(bytes);
    const value = formatUuidV4(bytes);
    if (isValidRequestId(value)) return value;
  }
  throw new Error("A secure random source is not available.");
}

export interface ComposerDraftState {
  kind: ActActionKind;
  text: string;
}

export function emptyComposerDraft(): ComposerDraftState {
  return { kind: "say", text: "" };
}

function parseComposerKind(value: unknown): ActActionKind {
  if (value === "do") return "do";
  return "say";
}

export function serializeComposerDraft(state: ComposerDraftState): string {
  const kind = parseComposerKind(state.kind);
  const text = typeof state.text === "string" ? state.text.slice(0, PROBE_LIMITS.actionTextMax) : "";
  return JSON.stringify({ kind, text });
}

export function parseStoredComposer(raw: string | null): ComposerDraftState | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const kind = parseComposerKind(parsed.kind);
  const text = typeof parsed.text === "string" ? parsed.text.slice(0, PROBE_LIMITS.actionTextMax) : "";
  return { kind, text };
}

export interface ComposerFill {
  kind: ActActionKind;
  text: string;
}

// Choice buttons fill the composer for review. They never send a request.
export function applyChoiceToComposer(choice: { kind: ActActionKind | string; text: string }): ComposerFill {
  const text = (typeof choice.text === "string" ? choice.text : "").slice(0, PROBE_LIMITS.actionTextMax);
  if (choice.kind === "do") return { kind: "do", text };
  return { kind: "say", text };
}

export function choiceKindLabel(kind: string): string {
  if (kind === "say") return "Say";
  if (kind === "do") return "Do";
  return kind;
}

export function actActionVerb(kind: string): string {
  if (kind === "say") return "say";
  if (kind === "do") return "do";
  return kind;
}

const SAY_HIDE_WINDOW_SHARE = 0.8;
const SAY_HIDE_WINDOW_SLACK = 2;
const SAY_HIDE_EXACT_RUN_MIN = 7;
const SAY_HIDE_MIN_SAY_TOKENS = 4;
const SAY_HIDE_MIN_CONTENT_TOKENS = 2;

const SAY_HIDE_MAX_INPUT_CHARACTERS = 100000;
const SAY_HIDE_MAX_SAY_TOKENS = 120;
const SAY_HIDE_MAX_PROSE_TOKENS = 12000;

// Closed English function words and apostrophe fragments. Matches of these
// words alone never hide the player's Say line.
const SAY_STOPWORDS: ReadonlySet<string> = new Set(
  (
    "a about after again all also am an and any are as at be because been before being " +
    "below between both but by can cannot could d did do does doing down during each else " +
    "even few for from further had has have having he her here hers herself him himself " +
    "his how i if in into is it its itself just ll m me more most my myself no nor not " +
    "now o of off on once only or other ought our ours ourselves out over own re s same " +
    "she should so some such t than that the their theirs them themselves then there " +
    "these they this those through to too under until up us ve very was we were what when " +
    "where which while who whom why will with would you your yours yourself yourselves"
  ).split(" "),
);

function isSayStopword(token: string): boolean {
  return SAY_STOPWORDS.has(token);
}

function tokenizeSayText(text: string): string[] {
  if (text.length === 0) return [];
  return (
    text
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

function boundedSayTokens(text: string, maxTokens: number): string[] {
  const slice =
    text.length > SAY_HIDE_MAX_INPUT_CHARACTERS ? text.slice(0, SAY_HIDE_MAX_INPUT_CHARACTERS) : text;
  const tokens = tokenizeSayText(slice);
  return tokens.length > maxTokens ? tokens.slice(0, maxTokens) : tokens;
}

// Longest common subsequence length. Order-preserving and position-disjoint,
// so a repeated token never counts twice. Uses two rolling rows.
function sayLcsLength(a: readonly string[], b: readonly string[]): number {
  const width = b.length;
  let prev = new Array<number>(width + 1).fill(0);
  let curr = new Array<number>(width + 1).fill(0);
  for (let i = 1; i <= a.length; i += 1) {
    const left = a[i - 1] ?? "";
    for (let j = 1; j <= width; j += 1) {
      const right = b[j - 1] ?? "";
      const diagonal = prev[j - 1] ?? 0;
      const above = prev[j] ?? 0;
      const behind = curr[j - 1] ?? 0;
      curr[j] = left === right ? diagonal + 1 : Math.max(above, behind);
    }
    const swap = prev;
    prev = curr;
    curr = swap;
  }
  return prev[width] ?? 0;
}

function sayWindowPasses(
  sayTokens: readonly string[],
  proseTokens: readonly string[],
  sayContentTokens: readonly string[],
): boolean {
  const windowSize = sayTokens.length + SAY_HIDE_WINDOW_SLACK;
  for (let start = 0; start < proseTokens.length; start += 1) {
    const end = Math.min(proseTokens.length, start + windowSize);
    const windowTokens = proseTokens.slice(start, end);
    const matchedCount = sayLcsLength(sayTokens, windowTokens);
    if (matchedCount / sayTokens.length < SAY_HIDE_WINDOW_SHARE) continue;
    const windowContentTokens = windowTokens.filter((token) => !isSayStopword(token));
    if (sayLcsLength(sayContentTokens, windowContentTokens) >= SAY_HIDE_MIN_CONTENT_TOKENS) {
      return true;
    }
  }
  return false;
}

function sayExactRunPasses(sayTokens: readonly string[], proseTokens: readonly string[]): boolean {
  const sayLength = sayTokens.length;
  const proseLength = proseTokens.length;
  if (proseLength === 0) return false;
  const contentPrefix = new Array<number>(sayLength + 1).fill(0);
  for (let i = 0; i < sayLength; i += 1) {
    const token = sayTokens[i] ?? "";
    contentPrefix[i + 1] = (contentPrefix[i] ?? 0) + (isSayStopword(token) ? 0 : 1);
  }
  // Suffix common-run lengths. nextRow holds row i + 1 while currRow fills row i.
  // Only maximal run starts are checked, once per run.
  let nextRow = new Uint16Array(proseLength + 1);
  let currRow = new Uint16Array(proseLength + 1);
  for (let i = sayLength - 1; i >= 0; i -= 1) {
    const sayToken = sayTokens[i] ?? "";
    for (let j = proseLength - 1; j >= 0; j -= 1) {
      const proseToken = proseTokens[j] ?? "";
      currRow[j] = sayToken === proseToken ? (nextRow[j + 1] ?? 0) + 1 : 0;
    }
    for (let j = 0; j < proseLength; j += 1) {
      const length = currRow[j] ?? 0;
      if (length < SAY_HIDE_EXACT_RUN_MIN) continue;
      if (i > 0 && j > 0 && (sayTokens[i - 1] ?? "") === (proseTokens[j - 1] ?? "")) {
        continue;
      }
      const contentCount = (contentPrefix[i + length] ?? 0) - (contentPrefix[i] ?? 0);
      if (contentCount >= SAY_HIDE_MIN_CONTENT_TOKENS) return true;
    }
    const swap = nextRow;
    nextRow = currRow;
    currRow = swap;
  }
  return false;
}

// True when narration prose delivers enough of the Say tokens in order, or in
// one long exact run, that a separate Say line repeats the prose. Pure and
// bounded. Computed only from the given strings and never stored.
export function sayLineHiddenByProse(sayText: string, narrationProse: string): boolean {
  if (typeof sayText !== "string" || typeof narrationProse !== "string") return false;
  const sayTokens = boundedSayTokens(sayText, SAY_HIDE_MAX_SAY_TOKENS);
  if (sayTokens.length < SAY_HIDE_MIN_SAY_TOKENS) return false;
  const sayContentTokens = sayTokens.filter((token) => !isSayStopword(token));
  if (sayContentTokens.length < SAY_HIDE_MIN_CONTENT_TOKENS) return false;
  const proseTokens = boundedSayTokens(narrationProse, SAY_HIDE_MAX_PROSE_TOKENS);
  if (proseTokens.length === 0) return false;
  return (
    sayWindowPasses(sayTokens, proseTokens, sayContentTokens) || sayExactRunPasses(sayTokens, proseTokens)
  );
}

export interface PlayerSayTurnInput {
  kind?: unknown;
  action?: { kind?: unknown; text?: unknown } | null;
  prose?: unknown;
}

type PlayerSayDecision = { kind: "none" } | { kind: "show"; displayText: string; proseCovers: boolean };

function decidePlayerSay(turn: PlayerSayTurnInput | null | undefined): PlayerSayDecision {
  if (!turn || turn.kind !== "act") return { kind: "none" };
  const action = turn.action;
  if (!action || action.kind !== "say" || typeof action.text !== "string") return { kind: "none" };
  const displayText = action.text.trim();
  if (displayText.length === 0) return { kind: "none" };
  const prose = typeof turn.prose === "string" ? turn.prose : "";
  return { kind: "show", displayText, proseCovers: sayLineHiddenByProse(action.text, prose) };
}

// The action line: on a displayable Say act the player's words always render
// as the quoted line above the prose, a verbatim record of what the player
// did, even when the prose repeats them. A Roll, Back off, opening, correction,
// or Do Turn never shows a Say line. Play and History share this decision.
export function playerSayLine(turn: PlayerSayTurnInput | null | undefined): string | null {
  const decision = decidePlayerSay(turn);
  return decision.kind === "show" ? `"${decision.displayText}"` : null;
}

// The dialogue line: the player's Say words as story dialogue with their
// portrait beside them in Play. Shows only when the prose does not already
// deliver the words; when the prose covers them, no dialogue line appears.
export function playerSayDialogueLine(turn: PlayerSayTurnInput | null | undefined): string | null {
  const decision = decidePlayerSay(turn);
  return decision.kind === "show" && !decision.proseCovers ? `"${decision.displayText}"` : null;
}

export interface StoryInlineSegment {
  text: string;
  italic: boolean;
}

export interface StoryParagraph {
  text: string;
  segments: StoryInlineSegment[];
}

// Plain story paragraphs. Only *italic* is rendered; all other characters stay
// literal text.
export function storyInlineSegments(paragraph: string): StoryInlineSegment[] {
  const source = typeof paragraph === "string" ? paragraph : "";
  const segments: StoryInlineSegment[] = [];
  const push = (text: string, italic: boolean) => {
    if (text.length === 0) return;
    const last = segments[segments.length - 1];
    if (last && last.italic === italic) last.text += text;
    else segments.push({ text, italic });
  };
  let index = 0;
  while (index < source.length) {
    const open = source.indexOf("*", index);
    if (open === -1) {
      push(source.slice(index), false);
      break;
    }
    const close = source.indexOf("*", open + 1);
    if (close === -1) {
      push(source.slice(index), false);
      break;
    }
    if (close === open + 1) {
      push(source.slice(index, open + 1), false);
      index = open + 1;
      continue;
    }
    push(source.slice(index, open), false);
    push(source.slice(open + 1, close), true);
    index = close + 1;
  }
  return segments;
}

export function storyParagraphs(prose: string): StoryParagraph[] {
  if (typeof prose !== "string") return [];
  return prose
    .split(/\n{2,}/u)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0)
    .map((text) => ({ text, segments: storyInlineSegments(text) }));
}

// Speaker labels: public DTO mirror, display mapping, correction choices, the
// raw-offset-to-render mapper, and the bounded poll helpers. The server joins
// labels through the speaker-label routes; turnView never carries them.

export type PublicSpeakerLabelStatus = "off" | "idle" | "pending" | "ready" | "failed";

export interface PublicSpeakerQuoteView {
  q: number;
  speaker: string;
}

export interface PublicSpeakerLabelView {
  status: PublicSpeakerLabelStatus;
  quotes: PublicSpeakerQuoteView[];
  reason: "unsupported_quotes" | "transient" | "annotations_full" | null;
  failureCode: SpeakerFailureCode | null;
  retryAvailable: boolean;
  busy: boolean;
}

export interface SpeakerLabelsResponse {
  turnId: string;
  labels: PublicSpeakerLabelView;
}

export const SPEAKER_LABEL_YOU = "You";
export const SPEAKER_LABEL_NOT_SURE = "Not sure";
export const SPEAKER_LABEL_NOT_SPOKEN = "Not spoken";

// Display text for one public quote label. The server already masks hidden
// NPC attributions to unknown before the client sees them; the client repeats
// the check against the immutable Turn snapshot so a hidden name can never
// render. An npc id the snapshot does not know also degrades to the neutral
// Not sure treatment, and no label ever shows a raw id.
export function speakerLabelText(
  speaker: string,
  npcs: readonly { id: string; name: string; knownToPlayer: boolean }[],
): string {
  return publicSpeakerLabelText(speaker, npcs);
}

export interface SpeakerQuoteDisplay {
  q: number;
  label: string;
}

// Display rows for a ready label view against the immutable Turn snapshot.
export function speakerQuoteDisplays(
  view: PublicSpeakerLabelView | null,
  npcs: readonly { id: string; name: string; knownToPlayer: boolean }[],
): SpeakerQuoteDisplay[] {
  if (view === null || view.status !== "ready") return [];
  return view.quotes.map((quote) => ({ q: quote.q, label: speakerLabelText(quote.speaker, npcs) }));
}

export interface SpeakerCorrectionChoice {
  speaker: string;
  label: string;
}

// --- Book-style speaker prose (UX item 7) ---

// Correction choice copy for the "Who said this?" dialog. The public label
// values (SPEAKER_LABEL_NOT_SURE / SPEAKER_LABEL_NOT_SPOKEN) stay unchanged
// as stored and masked values; only the choice buttons read differently.
export const SPEAKER_CHOICE_LABEL_UNKNOWN = "Someone you don't know yet";
export const SPEAKER_CHOICE_LABEL_NARRATION = "Nobody, it's narration";

// Correction choices for a Turn: You, the candidate NPCs the immutable Turn
// snapshot says the player knows, the unknown choice, and the narration
// choice. Hidden NPCs are never offered. A known NPC that is neither present
// nor named in the prose stays unassignable, matching the server candidate
// list. The unknown and narration choices use the "Who said this?" dialog
// copy, not the stored public label values.
export function speakerCorrectionChoices(
  prose: string,
  snapshot: SpeakerCandidateSnapshotInput,
): SpeakerCorrectionChoice[] {
  const scan = scanQuoteSpans(prose);
  if (!scan.ok || scan.spans.length === 0) return [];
  const candidates = buildSpeakerCandidates(snapshot, prose, scan.spans);
  const knownIds = new Set(snapshot.npcs.filter((npc) => npc.knownToPlayer === true).map((npc) => npc.id));
  const choices: SpeakerCorrectionChoice[] = [{ speaker: "you", label: SPEAKER_LABEL_YOU }];
  for (const candidate of candidates) {
    if (knownIds.has(candidate.id)) choices.push({ speaker: candidate.id, label: candidate.name });
  }
  choices.push({ speaker: "unknown", label: SPEAKER_CHOICE_LABEL_UNKNOWN });
  choices.push({ speaker: "narration", label: SPEAKER_CHOICE_LABEL_NARRATION });
  return choices;
}

export interface LabelledStoryPiece {
  text: string;
  italic: boolean;
  // Quote number whose label renders immediately after this piece.
  labelAfterQ: number | null;
}

export interface LabelledStoryParagraph {
  text: string;
  pieces: LabelledStoryPiece[];
}

export interface OffsetStoryPiece {
  text: string;
  italic: boolean;
  start: number;
  end: number;
}

// Offset-carrying mirror of storyInlineSegments. Split points and italic
// flags match storyInlineSegments exactly; each piece also carries its UTF-16
// offset range within the paragraph text, so raw scanner offsets can be
// mapped onto rendered text without renumbering.
export function storyInlinePiecesWithOffsets(paragraph: string): OffsetStoryPiece[] {
  const pieces: OffsetStoryPiece[] = [];
  const push = (start: number, end: number, italic: boolean) => {
    if (end <= start) return;
    pieces.push({ text: paragraph.slice(start, end), italic, start, end });
  };
  let index = 0;
  while (index < paragraph.length) {
    const open = paragraph.indexOf("*", index);
    if (open === -1) {
      push(index, paragraph.length, false);
      break;
    }
    const close = paragraph.indexOf("*", open + 1);
    if (close === -1) {
      push(index, paragraph.length, false);
      break;
    }
    if (close === open + 1) {
      push(index, open + 1, false);
      index = open + 1;
      continue;
    }
    push(index, open, false);
    push(open + 1, close, true);
    index = close + 1;
  }
  return pieces;
}

function labelledParagraph(
  text: string,
  textStart: number,
  spans: readonly QuoteSpan[],
): LabelledStoryParagraph {
  // Label insertion points are the raw offsets one past each closing quote,
  // translated into paragraph-text offsets.
  const insertions = new Map<number, number>();
  for (const span of spans) insertions.set(span.end - textStart, span.q);
  const pieces: LabelledStoryPiece[] = [];
  for (const piece of storyInlinePiecesWithOffsets(text)) {
    const cuts = [...insertions.keys()]
      .filter((offset) => offset > piece.start && offset <= piece.end)
      .sort((left, right) => left - right);
    let cursor = piece.start;
    for (const cut of cuts) {
      pieces.push({
        text: text.slice(cursor, cut),
        italic: piece.italic,
        labelAfterQ: insertions.get(cut) ?? null,
      });
      cursor = cut;
    }
    if (cursor < piece.end) {
      pieces.push({ text: text.slice(cursor, piece.end), italic: piece.italic, labelAfterQ: null });
    }
  }
  // Merge adjacent same-style pieces when no label boundary separates them,
  // so the unlabelled structure matches storyParagraphs segment for segment.
  const merged: LabelledStoryPiece[] = [];
  for (const piece of pieces) {
    const last = merged[merged.length - 1];
    if (last !== undefined && last.labelAfterQ === null && last.italic === piece.italic) {
      last.text += piece.text;
      last.labelAfterQ = piece.labelAfterQ;
    } else {
      merged.push({ ...piece });
    }
  }
  return { text, pieces: merged };
}

// Maps raw scanner quote spans onto the rendered paragraph structure.
// storyParagraphs splits on blank lines and trims each paragraph, and
// storyInlineSegments strips *italic* delimiters, so raw prose offsets do not
// index segment text directly. This mapper walks the raw prose with the same
// split, trim, and italic rules while carrying source offsets, and splits
// pieces at each labelled quote's closing quote so a label element can render
// immediately after it inside the same paragraph. With an empty label list
// the pieces match storyParagraphs exactly; with labels, the concatenated
// text and italic flags stay identical and only label positions are added.
// A span that cannot be mapped cleanly degrades to no label for that quote.
export function labelledStoryParagraphs(prose: string, labelQs: readonly number[]): LabelledStoryParagraph[] {
  if (typeof prose !== "string") return [];
  const wanted = new Set(labelQs);
  const scan = scanQuoteSpans(prose);
  const spans = scan.ok ? scan.spans.filter((span) => wanted.has(span.q)) : [];
  const paragraphs: LabelledStoryParagraph[] = [];
  const chunkPattern = /\n{2,}/gu;
  let chunkStart = 0;
  for (;;) {
    const match = chunkPattern.exec(prose);
    const chunkEnd = match === null ? prose.length : match.index;
    const rawText = prose.slice(chunkStart, chunkEnd);
    const text = rawText.trim();
    if (text.length > 0) {
      const textStart = chunkStart + (rawText.length - rawText.trimStart().length);
      const textEnd = textStart + text.length;
      const chunkSpans = spans.filter((span) => span.start >= textStart && span.end <= textEnd);
      paragraphs.push(labelledParagraph(text, textStart, chunkSpans));
    }
    if (match === null) break;
    chunkStart = match.index + match[0].length;
  }
  return paragraphs;
}

// --- Book-style speaker prose (UX item 7) ---

// A paragraph piece tagged with the quote it belongs to. Pieces split at
// italic boundaries and at both marks of every labelled quote, so one
// quote's words form one or more consecutive pieces sharing the same quoteQ.
export interface SpeakerProsePiece {
  text: string;
  italic: boolean;
  // Quote number (q) whose span contains this piece's text, or null when the
  // piece is outside every labelled quote.
  quoteQ: number | null;
}

export interface SpeakerProseParagraph {
  text: string;
  pieces: SpeakerProsePiece[];
}

function speakerProseParagraph(
  text: string,
  textStart: number,
  spans: readonly QuoteSpan[],
): SpeakerProseParagraph {
  const italicPieces = storyInlinePiecesWithOffsets(text);
  const localSpans = spans.map((span) => ({
    q: span.q,
    start: span.start - textStart,
    end: span.end - textStart,
  }));
  const pieces: SpeakerProsePiece[] = [];
  // Split within each italic piece at quote boundaries. The italic pieces
  // already exclude * delimiters from their offset ranges, so slicing inside
  // them never renders a stray asterisk.
  for (const italicPiece of italicPieces) {
    const cuts = new Set<number>([italicPiece.start, italicPiece.end]);
    for (const span of localSpans) {
      if (span.start > italicPiece.start && span.start < italicPiece.end) cuts.add(span.start);
      if (span.end > italicPiece.start && span.end < italicPiece.end) cuts.add(span.end);
    }
    const sorted = [...cuts].sort((left, right) => left - right);
    for (let index = 0; index < sorted.length - 1; index += 1) {
      const start = sorted[index]!;
      const end = sorted[index + 1]!;
      if (end <= start) continue;
      const containing = localSpans.find((span) => start >= span.start && end <= span.end);
      pieces.push({
        text: text.slice(start, end),
        italic: italicPiece.italic,
        quoteQ: containing?.q ?? null,
      });
    }
  }
  // Merge adjacent pieces that share italic and quote attribution.
  const merged: SpeakerProsePiece[] = [];
  for (const piece of pieces) {
    const last = merged[merged.length - 1];
    if (last !== undefined && last.italic === piece.italic && last.quoteQ === piece.quoteQ) {
      last.text += piece.text;
    } else {
      merged.push({ ...piece });
    }
  }
  return { text, pieces: merged };
}

// Quote-aware mirror of labelledStoryParagraphs for the book-style speaker
// layout. Each labelled quote's full words (opening mark through closing
// mark) are isolated in consecutive pieces sharing the same quoteQ, so the
// render can wrap them in one correction link. Concatenated text and italic
// flags stay identical to storyParagraphs; with an empty label list the
// pieces match storyParagraphs segment for segment. A span that cannot be
// mapped cleanly degrades to no quote attribution for that quote.
export function speakerProseParagraphs(prose: string, labelQs: readonly number[]): SpeakerProseParagraph[] {
  if (typeof prose !== "string") return [];
  const wanted = new Set(labelQs);
  const scan = scanQuoteSpans(prose);
  const spans = scan.ok ? scan.spans.filter((span) => wanted.has(span.q)) : [];
  const paragraphs: SpeakerProseParagraph[] = [];
  const chunkPattern = /\n{2,}/gu;
  let chunkStart = 0;
  for (;;) {
    const match = chunkPattern.exec(prose);
    const chunkEnd = match === null ? prose.length : match.index;
    const rawText = prose.slice(chunkStart, chunkEnd);
    const text = rawText.trim();
    if (text.length > 0) {
      const textStart = chunkStart + (rawText.length - rawText.trimStart().length);
      const textEnd = textStart + text.length;
      const chunkSpans = spans.filter((span) => span.start >= textStart && span.end <= textEnd);
      paragraphs.push(speakerProseParagraph(text, textStart, chunkSpans));
    }
    if (match === null) break;
    chunkStart = match.index + match[0].length;
  }
  return paragraphs;
}

// Distinct non-null quote numbers in a paragraph's pieces, in piece order.
export function speakerProseParagraphQs(paragraph: SpeakerProseParagraph): number[] {
  const seen = new Set<number>();
  const qs: number[] = [];
  for (const piece of paragraph.pieces) {
    if (piece.quoteQ !== null && !seen.has(piece.quoteQ)) {
      seen.add(piece.quoteQ);
      qs.push(piece.quoteQ);
    }
  }
  return qs;
}

// One known speaker on a paragraph name line. personId is "player" for You
// or the NPC id for a known person; kind drives the click target.
export interface SpeakerNameEntry {
  label: string;
  personId: string;
  kind: "you" | "npc";
}

export interface ParagraphNameLine {
  // Distinct known speakers in quote order. Empty when no quote in the
  // paragraph resolves to a known speaker.
  names: SpeakerNameEntry[];
  // True when this paragraph continues the previous paragraph's single
  // speaker: the visible name repeats, so it renders sr-only instead.
  continuing: boolean;
}

export interface SpeakerNamePerson {
  id: string;
  known: boolean;
  name?: string;
  label: string;
}

// Resolves a display label to a name-line entry. "You" maps to the player; a
// unique known person's name maps to their NPC id; Not sure, Not spoken,
// hidden, unknown, and ambiguous labels resolve to null (they add nothing to
// the name line). Never returns an id from a hidden person.
export function speakerNameEntryForLabel(
  label: string | null | undefined,
  people: readonly SpeakerNamePerson[],
): SpeakerNameEntry | null {
  if (typeof label !== "string" || label.length === 0) return null;
  if (label === SPEAKER_LABEL_NOT_SURE || label === SPEAKER_LABEL_NOT_SPOKEN) return null;
  if (label === SPEAKER_LABEL_YOU) return { label, personId: "player", kind: "you" };
  const matches = people.filter((person) => {
    if (person.known !== true) return false;
    const name = typeof person.name === "string" && person.name.length > 0 ? person.name : person.label;
    return name === label;
  });
  if (matches.length !== 1) return null;
  const person = matches[0]!;
  if (person.id === "player") return null;
  return { label, personId: person.id, kind: "npc" };
}

// Computes the name line for each paragraph in quote order. Input is one row
// of quote display labels per paragraph (q ascending). Unknown and narration
// labels add nothing; a paragraph with only unattributed quotes gets an empty
// name line. A paragraph whose single known speaker continues the previous
// paragraph's single known speaker is marked continuing (sr-only render).
export function speakerNameLinesForParagraphs(
  paragraphQuotes: readonly (readonly { q: number; label: string }[])[],
  people: readonly SpeakerNamePerson[],
): ParagraphNameLine[] {
  const lines: ParagraphNameLine[] = [];
  let previousSinglePersonId: string | null = null;
  for (const quotes of paragraphQuotes) {
    const names: SpeakerNameEntry[] = [];
    const seen = new Set<string>();
    const sorted = [...quotes].sort((left, right) => left.q - right.q);
    for (const quote of sorted) {
      const entry = speakerNameEntryForLabel(quote.label, people);
      if (entry === null || seen.has(entry.personId)) continue;
      seen.add(entry.personId);
      names.push(entry);
    }
    const continuing =
      names.length === 1 && previousSinglePersonId !== null && names[0]!.personId === previousSinglePersonId;
    lines.push({ names, continuing });
    previousSinglePersonId = names.length === 1 ? names[0]!.personId : null;
  }
  return lines;
}

// Hidden instruction referenced by every quote correction link through
// aria-describedby, so the quote words stay the accessible name and the
// instruction is read as a description instead of replacing them.
export const SPEAKER_QUOTE_LINK_INSTRUCTION = "Who said this? Activate to change the speaker.";

// Result of one key event on a quote correction link or inside its "Who said
// this?" dialog. openQ is the next open quote number (null closes). focusTarget
// says where focus should move after the state change; null leaves focus
// untouched. handled false means the key was not consumed.
export interface SpeakerQuoteKeyResult {
  openQ: number | null;
  focusTarget: "quote" | "first-choice" | null;
  handled: boolean;
}

// Keyboard logic for the quote correction link and its dialog. Enter and Space
// on the quote link toggle the dialog and move focus to the first choice when
// opening by keyboard. Escape inside the dialog closes it and returns focus to
// the quote link; Escape on the quote link while its dialog is open closes
// without moving focus. Every other key is left to the browser.
export function speakerQuoteKeyAction(input: {
  key: string;
  q: number;
  openQ: number | null;
  // True when the event originated inside the choices dialog rather than on
  // the quote link itself.
  insideDialog: boolean;
}): SpeakerQuoteKeyResult {
  const { key, q, openQ, insideDialog } = input;
  if (key === "Escape") {
    if (openQ !== q) return { openQ, focusTarget: null, handled: false };
    return {
      openQ: null,
      focusTarget: insideDialog ? "quote" : null,
      handled: true,
    };
  }
  if (!insideDialog && (key === "Enter" || key === " ")) {
    const opening = openQ !== q;
    return {
      openQ: opening ? q : null,
      focusTarget: opening ? "first-choice" : "quote",
      handled: true,
    };
  }
  return { openQ, focusTarget: null, handled: false };
}

// One post-commit attempt for a queued speaker keyboard focus move:
// - "wait" keeps the request for a later commit because its target is not
//   mounted or focusable yet (an earlier commit's effect must not consume it).
// - "clear" drops the request without focusing because focus is already on
//   the target or has moved somewhere else on purpose.
// - "focus" focuses the target now. The caller clears the request only once
//   focus lands on the target, so a blocked focus call stays pending.
export function speakerPendingFocusAction(input: {
  targetReady: boolean;
  activeIsTarget: boolean;
  activeIsOrigin: boolean;
}): "wait" | "focus" | "clear" {
  if (input.activeIsTarget) return "clear";
  if (!input.activeIsOrigin) return "clear";
  if (!input.targetReady) return "wait";
  return "focus";
}

export const SPEAKER_POLL_INTERVAL_MS = 1_000;
export const SPEAKER_POLL_WINDOW_MS = 30_000;

// True when the next status poll is due under the one-second interval.
export function speakerPollTickDue(nowMs: number, lastTickMs: number): boolean {
  return nowMs - lastTickMs >= SPEAKER_POLL_INTERVAL_MS;
}

// True while the bounded 30-second poll window is still open. The bound uses
// elapsed time, so slow ticks never stretch the poll past the window.
export function speakerPollWindowOpen(nowMs: number, startedAtMs: number): boolean {
  return nowMs - startedAtMs < SPEAKER_POLL_WINDOW_MS;
}

// Polling continues only while the view is pending; every other status stops
// it. Poll ticks only read status and never start model work.
export function speakerPollContinues(status: PublicSpeakerLabelStatus): boolean {
  return status === "pending";
}

// Applies a label response only when it names the currently displayed Turn.
// A late reply for an old Turn returns the previous state unchanged, so it can
// never label a newly selected Turn.
export function reduceSpeakerLabelsResponse(
  current: { turnId: string | null; labels: PublicSpeakerLabelView | null },
  response: SpeakerLabelsResponse,
): { turnId: string | null; labels: PublicSpeakerLabelView | null } {
  if (current.turnId === null || response.turnId !== current.turnId) return current;
  return { turnId: current.turnId, labels: response.labels };
}

export interface SpeakerLabelEpochState {
  key: string;
  view: PublicSpeakerLabelView | null;
}

export interface SpeakerLabelEpochCurrent {
  key: string;
  turnId: string | null;
  enabled: boolean;
}

// Applies one label response to the displayed epoch state. The response
// applies only inside the epoch that started the request, while labels stay
// enabled, and only when it names the currently displayed Turn. The first
// response of an epoch applies from the empty initial state, so a pending
// ensure and its later ready status both reach the display. Stale Turn
// responses, responses from an earlier epoch, and disabled inputs leave the
// state untouched.
export function reduceSpeakerEpochResponse(
  previous: SpeakerLabelEpochState,
  current: SpeakerLabelEpochCurrent,
  key: string,
  response: SpeakerLabelsResponse,
): SpeakerLabelEpochState {
  if (current.key !== key || !current.enabled || current.turnId === null) return previous;
  const base = {
    turnId: current.turnId,
    labels: previous.key === current.key ? previous.view : null,
  };
  const next = reduceSpeakerLabelsResponse(base, response);
  if (next.labels === base.labels) return previous;
  return { key: current.key, view: next.labels };
}

// Applies a settled correction response to the displayed label view. Only the
// targeted quote row from the response replaces the displayed row; every other
// row keeps its current display value. Concurrent different-quote corrections
// each return a whole-view response computed at their own write time, so an
// older response that arrives after a newer one must not revert the other
// quote's newer label. Ensure and status responses keep whole-view replacement
// through reduceSpeakerLabelsResponse. Turn identity and Off are guarded by
// the caller before this reducer runs.
export function reduceSpeakerCorrectionResponse(
  view: PublicSpeakerLabelView | null,
  response: SpeakerLabelsResponse,
  q: number,
): PublicSpeakerLabelView | null {
  if (view === null || view.status !== "ready" || response.labels.status !== "ready") return view;
  const row = response.labels.quotes.find((quote) => quote.q === q);
  if (row === undefined) return view;
  const quotes = [...view.quotes];
  const index = quotes.findIndex((quote) => quote.q === q);
  if (index === -1) {
    quotes.push(row);
    quotes.sort((left, right) => left.q - right.q);
  } else {
    quotes[index] = row;
  }
  return { ...view, quotes };
}

// Bounded player-facing note for a label view that needs one, or null when
// the view keeps plain prose (off, idle, pending, ready, or busy on another
// Turn). Every failure note says the story is saved.
export function speakerLabelStatusNote(view: PublicSpeakerLabelView | null): string | null {
  if (view === null) return null;
  if (view.status === "idle" && view.reason === "unsupported_quotes") {
    return "Speaker labels are not available for this Turn's quote layout. The story is saved.";
  }
  if (view.status !== "failed") return null;
  if (view.reason === "annotations_full") {
    return "There is no room for more notes and speaker labels on this campaign. Delete an old note to make space. The story is saved.";
  }
  if (view.reason === "transient") {
    return "Speaker labels did not arrive this time. The story is saved.";
  }
  if (view.failureCode === "invalid_response") {
    return "Speaker labels could not be read from the model reply. The story is saved.";
  }
  if (view.failureCode === "prompt_capacity") {
    return "Speaker labels did not fit the model context. The story is saved.";
  }
  return "Speaker labels are not available for this Turn. The story is saved.";
}

// True when the view offers an explicit Retry speaker labels action. A
// persisted failure offers Retry only when the server says it is available.
// An idle view after Check again offers Retry when no work is running and
// nothing is stored. Unsupported quote layouts never offer Retry.
export function speakerLabelOffersRetry(view: PublicSpeakerLabelView | null): boolean {
  if (view === null) return false;
  if (view.status === "failed") {
    return view.retryAvailable && view.reason !== "unsupported_quotes";
  }
  return view.status === "idle" && !view.busy && view.reason === null && view.retryAvailable;
}

// Per-quote correction state. Different quotes save concurrently, so the
// saving set and the error map are keyed by quote number. Only the targeted
// quote waits while its own correction saves.
export interface SpeakerCorrectionState {
  savingQs: readonly number[];
  errors: Readonly<Record<number, string>>;
}

export const NO_SPEAKER_CORRECTION: SpeakerCorrectionState = { savingQs: [], errors: {} };

function withoutKey(errors: Readonly<Record<number, string>>, q: number): Record<number, string> {
  if (!(q in errors)) return { ...errors };
  const next = { ...errors };
  delete next[q];
  return next;
}

export function speakerCorrectionStarted(state: SpeakerCorrectionState, q: number): SpeakerCorrectionState {
  return {
    savingQs: state.savingQs.includes(q) ? state.savingQs : [...state.savingQs, q],
    errors: withoutKey(state.errors, q),
  };
}

// Only the targeted quote's pending state clears when its own request
// settles; other quotes keep their own saving and error state.
export function speakerCorrectionSucceeded(state: SpeakerCorrectionState, q: number): SpeakerCorrectionState {
  return {
    savingQs: state.savingQs.filter((entry) => entry !== q),
    errors: withoutKey(state.errors, q),
  };
}

// A failed correction keeps the old label and records a bounded local error
// for the targeted quote only.
export function speakerCorrectionFailed(
  state: SpeakerCorrectionState,
  q: number,
  message: string,
): SpeakerCorrectionState {
  return {
    savingQs: state.savingQs.filter((entry) => entry !== q),
    errors: { ...state.errors, [q]: message },
  };
}

export interface IdeaChip {
  kind: "say" | "do";
  text: string;
}

// The Records step can propose 0 to 3 Ideas. A chip only fills the composer.
export function ideaChips(suggestions: readonly { kind: string; text: string }[]): IdeaChip[] {
  if (!Array.isArray(suggestions)) return [];
  const result: IdeaChip[] = [];
  for (const suggestion of suggestions) {
    if (result.length >= 3) break;
    if (!suggestion || typeof suggestion.text !== "string") continue;
    const text = suggestion.text.trim();
    if (text.length === 0) continue;
    result.push({ kind: suggestion.kind === "do" ? "do" : "say", text });
  }
  return result;
}

// Ideas stay behind a collapsed button. An act that offers a check has no Ideas
// because the player must Roll or Back off first. A story-end chapter card
// keeps no Ideas from the finished story.
export function ideasControlVisible(input: {
  turnKind: string;
  pendingCheckPresent: boolean;
  storyEndChapterCard?: boolean;
}): boolean {
  if (input.pendingCheckPresent) return false;
  if (input.storyEndChapterCard === true) return false;
  return input.turnKind !== "correction";
}

export const RECORDS_FAILURE_NOTICE_CODE = NOTICE_CODES.recordsFailed;

export function recordsFailureNotice<T extends { code: string }>(notices: readonly T[]): T | null {
  if (!Array.isArray(notices)) return null;
  return notices.find((notice) => notice.code === NOTICE_CODES.recordsFailed) ?? null;
}

// The Records recovery control regenerates the head Turn through the existing
// regeneration flow. Correction Turns are refused with regenerate_correction,
// so the control stays hidden for them and for a missing Turn. Roll and
// Back off Turns are eligible: the host regeneration contract proves
// Records-failed Roll and Back off targets regenerate successfully
// (tests/turns-host.test.mjs). The server's targetCheckWasRevealed guard
// derives the check id from the target's storyPoint and versionKey, not from
// Turn kind, and honestly refuses any actual revealed-version conflict.
export function recordsRecoveryRegenerateEligible(turnKind: string | null | undefined): boolean {
  if (turnKind === null || turnKind === undefined) return false;
  return turnKind !== "correction";
}

export const PLAN_OUTPUT_EXHAUSTED_NOTICE_CODE = NOTICE_CODES.planOutputExhausted;
export const PLAN_OUTPUT_EXHAUSTED_NOTICE_MESSAGE =
  "The story director could not refresh: the model ran out of output. Try a different Plan model in Settings.";

// Play reads the flag from the current head snapshot so the line stays across
// later acts, reloads, and history moves until a Plan call succeeds.
export function planOutputExhaustedNotice(
  snapshot: { planOutputExhausted?: unknown } | null | undefined,
): { code: string; message: string } | null {
  if (snapshot?.planOutputExhausted !== true) return null;
  return {
    code: NOTICE_CODES.planOutputExhausted,
    message: PLAN_OUTPUT_EXHAUSTED_NOTICE_MESSAGE,
  };
}

export type RecordsCorrectionTab = "people" | "quests" | "facts";

// The Correct action opens a correction surface that has at least one record.
export function recordsCorrectionTarget(
  snapshot:
    | {
        npcs?: readonly unknown[];
        quests?: readonly unknown[];
        facts?: readonly unknown[];
      }
    | null
    | undefined,
): RecordsCorrectionTab {
  if (!snapshot) return "people";
  if (Array.isArray(snapshot.npcs) && snapshot.npcs.length > 0) return "people";
  if (Array.isArray(snapshot.quests) && snapshot.quests.length > 0) return "quests";
  if (Array.isArray(snapshot.facts) && snapshot.facts.length > 0) return "facts";
  return "people";
}

// The correction drawer target the records-failure Correct action opens: the
// first record of the section the failure route intends, so the matching form
// opens directly with no model call. Returns null when the head snapshot has
// no correctable record at all.
export interface RecordsFailureCorrectionTarget {
  kind: "npc" | "quest" | "fact";
  id: string;
  label: string;
}

export function recordsFailureCorrectionTarget(
  snapshot:
    | {
        npcs?: readonly { id: string; name: string; knownToPlayer?: boolean }[];
        quests?: readonly { id: string; title: string }[];
        facts?: readonly { id: string; text: string }[];
      }
    | null
    | undefined,
): RecordsFailureCorrectionTarget | null {
  if (!snapshot) return null;
  const section = recordsCorrectionTarget(snapshot);
  if (section === "people") {
    const npc = snapshot.npcs?.[0];
    if (!npc) return null;
    return { kind: "npc", id: npc.id, label: npcDisplayLabel(npc) };
  }
  if (section === "quests") {
    const quest = snapshot.quests?.[0];
    if (!quest) return null;
    return { kind: "quest", id: quest.id, label: quest.title };
  }
  const fact = snapshot.facts?.[0];
  if (!fact) return null;
  return { kind: "fact", id: fact.id, label: fact.text };
}

// Records sections shown in the Records subview switch.
export type RecordsSection = "people" | "quests" | "world" | "facts";

export const RECORDS_SECTIONS: ReadonlyArray<{ id: RecordsSection; label: string }> = [
  { id: "people", label: "People" },
  { id: "quests", label: "Quests" },
  { id: "world", label: "World" },
  { id: "facts", label: "Facts" },
];

// The play subview: the story itself, or one full-height panel reached from
// the masthead Menu. Records carries its inner section.
export type PlaySubview =
  | { kind: "play" }
  | { kind: "history" }
  | { kind: "records"; section: RecordsSection }
  | { kind: "settings" }
  | { kind: "tavola-settings" };

export const PLAY_SUBVIEW_PLAY: PlaySubview = { kind: "play" };

// Menu drawer destinations, in display order.
export type MenuDestination = "history" | "records" | "settings" | "tavola-settings" | "campaigns";

export const MENU_DESTINATIONS: ReadonlyArray<{ id: MenuDestination; label: string; testId: string }> = [
  { id: "history", label: "History", testId: "menu-history" },
  { id: "records", label: "Records", testId: "menu-records" },
  { id: "settings", label: "Campaign settings", testId: "menu-settings" },
  { id: "tavola-settings", label: "Tavola settings", testId: "menu-tavola-settings" },
  { id: "campaigns", label: "All campaigns", testId: "menu-campaigns" },
];

// Maps a Menu destination to the subview it opens. "campaigns" leaves the
// campaign entirely (the caller runs onBack) and has no subview.
export function subviewForMenuDestination(destination: MenuDestination): PlaySubview | null {
  if (destination === "history") return { kind: "history" };
  if (destination === "records") return { kind: "records", section: "people" };
  if (destination === "settings") return { kind: "settings" };
  if (destination === "tavola-settings") return { kind: "tavola-settings" };
  return null;
}

export function npcPeopleName(npc: { name: string; knownToPlayer?: boolean }): string {
  const name = typeof npc.name === "string" ? npc.name : "";
  return npc.knownToPlayer === true ? name : `${name} (name not known)`;
}

// The People list and the World Present line use the same NPC label. Normal
// player labels show the plain name. GM-only labels add the record id separately.
export function npcDisplayLabel(npc: { id: string; name: string; knownToPlayer?: boolean }): string {
  return npcPeopleName(npc);
}

export function playerPresentLabel(playerName: string | null | undefined): string {
  const name = typeof playerName === "string" ? playerName.trim() : "";
  return name.length > 0 ? name : "You";
}

// The short display label for a stored scene location: the text before the
// first comma that is not inside a quoted span, trimmed. With no such comma,
// or when the head trims to empty, the full text. A quote span opens only at
// a word start (the previous character is not a letter or number), so
// apostrophes inside ordinary words never open one, and a curly apostrophe
// never opens a span at all. Display only: the stored location, art prompts,
// place keys, and detail views keep the full text.
export function shortPlaceLabel(text: string): string {
  const full = text.trim();
  if (full === "") return full;
  let quoteClose: string | null = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? "";
    if (quoteClose !== null) {
      if (char === quoteClose) quoteClose = null;
      continue;
    }
    if (char === "'" || char === '"' || char === "‘" || char === "“") {
      const previous = index > 0 ? (text[index - 1] ?? "") : "";
      if (previous === "" || !/[\p{L}\p{N}]/u.test(previous)) {
        quoteClose = char === "‘" ? "’" : char === "“" ? "”" : char;
      }
      continue;
    }
    if (char === ",") {
      const head = text.slice(0, index).trim();
      return head === "" ? full : head;
    }
  }
  return full;
}

// The action for one introduction/arrival presence chip. A chip listed in
// this Turn's Here & Now keeps the existing person drawer (for known and
// unknown people alike). A chip not listed there is actionable exactly when
// the position's public known flag says the player knows the person: it opens
// the Records People entry, because the person drawer reads its known state
// from Here & Now, which lists present people only, so an absent known person
// would show there as name-not-known. Unknown-name people stay plain.
// Introduced positions are known by construction; arrival positions carry the
// arrival Turn's knownToPlayer state, so every known person's chip is
// actionable and no unknown person's name is ever exposed by the action.
export function presenceChipAction(input: {
  known: boolean;
  listedInHereNow: boolean;
}): "person" | "records" | "static" {
  if (input.listedInHereNow) return "person";
  return input.known ? "records" : "static";
}

export interface ActAction {
  kind: ActActionKind;
  text: string;
}

export interface ResolvingAction {
  kind: "roll" | "back_off";
  checkId: string;
}

export type StoredTurnAction = ActAction | ResolvingAction;

export type TurnJobKind = "act" | "roll" | "back_off";

export function isResolvingAction(action: StoredTurnAction | null | undefined): action is ResolvingAction {
  return action !== null && action !== undefined && (action.kind === "roll" || action.kind === "back_off");
}

export function isOrdinaryActAction(action: StoredTurnAction | null | undefined): action is ActAction {
  return (
    action !== null &&
    action !== undefined &&
    (action.kind === "say" || action.kind === "do") &&
    "text" in action
  );
}

export function turnJobKindForAction(action: StoredTurnAction): TurnJobKind {
  if (action.kind === "roll") return "roll";
  if (action.kind === "back_off") return "back_off";
  return "act";
}

export interface ActDraftSlot {
  activeLineId: string | null;
  headTurnId: string | null;
}

export interface ActStorageState {
  requestId: string | null;
  jobId: string | null;
  expectedHeadRequestId: string | null;
  action: StoredTurnAction | null;
  draftSlot?: ActDraftSlot;
}

export const EMPTY_ACT_STATE: Readonly<ActStorageState> = Object.freeze({
  requestId: null,
  jobId: null,
  expectedHeadRequestId: null,
  action: null,
});

export function isEmptyActState(state: ActStorageState): boolean {
  return (
    state.requestId === null &&
    state.jobId === null &&
    state.expectedHeadRequestId === null &&
    state.action === null
  );
}

function parseActAction(raw: unknown): StoredTurnAction | null {
  if (!isRecord(raw)) return null;
  if (raw.kind === "roll" || raw.kind === "back_off") {
    if (typeof raw.checkId !== "string" || !CHECK_ID_PATTERN.test(raw.checkId)) return null;
    return { kind: raw.kind, checkId: raw.checkId };
  }
  if (raw.kind !== "say" && raw.kind !== "do") return null;
  if (typeof raw.text !== "string") return null;
  const text = raw.text.trim();
  if (text.length === 0 || text.length > PROBE_LIMITS.actionTextMax) return null;
  return { kind: raw.kind, text };
}

function parseActDraftSlot(raw: unknown): ActDraftSlot | undefined {
  if (!isRecord(raw)) return undefined;
  const activeLineId =
    raw.activeLineId === null ? null : isValidLineId(raw.activeLineId) ? raw.activeLineId : undefined;
  const headTurnId =
    raw.headTurnId === null ? null : isValidTurnId(raw.headTurnId) ? raw.headTurnId : undefined;
  if (activeLineId === undefined || headTurnId === undefined) return undefined;
  return { activeLineId, headTurnId };
}

export function serializeActState(state: ActStorageState): string {
  const action = parseActAction(state.action ?? null);
  const draftSlot = parseActDraftSlot(state.draftSlot);
  return JSON.stringify({
    requestId: isValidRequestId(state.requestId) ? state.requestId : null,
    jobId: parseStoredJobId(state.jobId),
    expectedHeadRequestId: isValidRequestId(state.expectedHeadRequestId) ? state.expectedHeadRequestId : null,
    action,
    ...(draftSlot ? { draftSlot } : {}),
  });
}

export function parseStoredActState(raw: string | null): ActStorageState {
  if (!raw) return { ...EMPTY_ACT_STATE };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...EMPTY_ACT_STATE };
  }
  if (!isRecord(parsed)) return { ...EMPTY_ACT_STATE };
  const draftSlot = parseActDraftSlot(parsed.draftSlot);
  return {
    requestId: isValidRequestId(parsed.requestId) ? parsed.requestId : null,
    jobId: parseStoredJobId(typeof parsed.jobId === "string" ? parsed.jobId : null),
    expectedHeadRequestId: isValidRequestId(parsed.expectedHeadRequestId)
      ? parsed.expectedHeadRequestId
      : null,
    action: parseActAction(parsed.action),
    ...(draftSlot ? { draftSlot } : {}),
  };
}

export function regenerateStorageKey(campaignId: string): string {
  return `${SESSION_KEY_PREFIX}regenerate:${campaignId}`;
}

export interface RegenerateStorageState {
  kind: "regenerate";
  targetTurnId: string | null;
  requestId: string | null;
  jobId: string | null;
  expectedHeadRequestId: string | null;
}

export const EMPTY_REGENERATE_STATE: Readonly<RegenerateStorageState> = Object.freeze({
  kind: "regenerate",
  targetTurnId: null,
  requestId: null,
  jobId: null,
  expectedHeadRequestId: null,
});

export function isEmptyRegenerateState(state: RegenerateStorageState): boolean {
  return (
    state.targetTurnId === null &&
    state.requestId === null &&
    state.jobId === null &&
    state.expectedHeadRequestId === null
  );
}

export function serializeRegenerateState(state: RegenerateStorageState): string {
  return JSON.stringify({
    kind: "regenerate",
    targetTurnId: isValidTurnId(state.targetTurnId) ? state.targetTurnId : null,
    requestId: isValidRequestId(state.requestId) ? state.requestId : null,
    jobId: parseStoredJobId(state.jobId),
    expectedHeadRequestId: isValidRequestId(state.expectedHeadRequestId) ? state.expectedHeadRequestId : null,
  });
}

export function parseStoredRegenerateState(raw: string | null): RegenerateStorageState {
  if (!raw) return { ...EMPTY_REGENERATE_STATE };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...EMPTY_REGENERATE_STATE };
  }
  if (!isRecord(parsed) || parsed.kind !== "regenerate") return { ...EMPTY_REGENERATE_STATE };
  return {
    kind: "regenerate",
    targetTurnId: isValidTurnId(parsed.targetTurnId) ? parsed.targetTurnId : null,
    requestId: isValidRequestId(parsed.requestId) ? parsed.requestId : null,
    jobId: parseStoredJobId(typeof parsed.jobId === "string" ? parsed.jobId : null),
    expectedHeadRequestId: isValidRequestId(parsed.expectedHeadRequestId)
      ? parsed.expectedHeadRequestId
      : null,
  };
}

export function createRegenerateState(input: {
  targetTurnId: string;
  expectedHeadRequestId: string;
  createId: () => string;
}): RegenerateStorageState {
  if (!isValidTurnId(input.targetTurnId)) {
    throw new Error("A turn id is required to regenerate.");
  }
  if (!isValidRequestId(input.expectedHeadRequestId)) {
    throw new Error("The campaign head request id is not ready.");
  }
  const requestId = input.createId();
  if (!isValidRequestId(requestId)) {
    throw new Error("A secure random source is not available.");
  }
  return {
    kind: "regenerate",
    targetTurnId: input.targetTurnId,
    requestId,
    jobId: null,
    expectedHeadRequestId: input.expectedHeadRequestId,
  };
}

// Retry after a failed, cancelled, or interrupted regenerate targets the same
// turn with a fresh request id. The expected head is the current rewound head.
export function retryRegenerateState(input: {
  previous: RegenerateStorageState;
  currentHeadRequestId: string;
  createId: () => string;
}): RegenerateStorageState {
  const targetTurnId = input.previous.targetTurnId;
  if (!targetTurnId || !isValidTurnId(targetTurnId)) {
    throw new Error("A regenerate target is required to retry.");
  }
  return createRegenerateState({
    targetTurnId,
    expectedHeadRequestId: input.currentHeadRequestId,
    createId: input.createId,
  });
}

export function regenerateRequestPayload(
  state: RegenerateStorageState,
): { requestId: string; targetTurnId: string; expectedHeadRequestId: string } | null {
  if (!state.requestId || !state.targetTurnId || !state.expectedHeadRequestId) return null;
  return {
    requestId: state.requestId,
    targetTurnId: state.targetTurnId,
    expectedHeadRequestId: state.expectedHeadRequestId,
  };
}

export type RegenerateEntryDecision =
  | { action: "poll"; jobId: string; requestId: string | null }
  | { action: "replay"; requestId: string; targetTurnId: string; expectedHeadRequestId: string }
  | { action: "none" };

export function decideRegenerateEntry(input: {
  inflightJobId: string | null;
  stored: RegenerateStorageState;
}): RegenerateEntryDecision {
  const { stored } = input;
  if (stored.jobId) return { action: "poll", jobId: stored.jobId, requestId: stored.requestId };
  if (stored.requestId && stored.targetTurnId && stored.expectedHeadRequestId) {
    if (input.inflightJobId) {
      return { action: "poll", jobId: input.inflightJobId, requestId: stored.requestId };
    }
    return {
      action: "replay",
      requestId: stored.requestId,
      targetTurnId: stored.targetTurnId,
      expectedHeadRequestId: stored.expectedHeadRequestId,
    };
  }
  return { action: "none" };
}

export type RegenerateJobGoneDecision =
  | { action: "replay"; requestId: string; targetTurnId: string; expectedHeadRequestId: string }
  | { action: "lost" };

export function decideRegenerateJobGone(stored: RegenerateStorageState): RegenerateJobGoneDecision {
  if (stored.requestId && stored.targetTurnId && stored.expectedHeadRequestId) {
    return {
      action: "replay",
      requestId: stored.requestId,
      targetTurnId: stored.targetTurnId,
      expectedHeadRequestId: stored.expectedHeadRequestId,
    };
  }
  return { action: "lost" };
}

export function decideRegenerateStartError(error: MappedError): ActStartDecision {
  if (error.kind === "interrupted") {
    return { action: "interrupted", message: error.message, clearStored: true, freshRequestId: true };
  }
  if (error.kind === "turn_lost" || error.kind === "regenerate_lost") {
    return { action: "turn_lost", message: error.message, clearStored: true, freshRequestId: true };
  }
  if (error.kind === "head_conflict") {
    return {
      action: "head_conflict",
      message: "The story moved. History and Play now show the current head.",
      clearStored: true,
      freshRequestId: true,
    };
  }
  if (error.kind === "job_running") {
    // The busy job may be this tab's own regenerate. Rejoin by its job id and
    // keep the stored request identity so polling can confirm ownership.
    if (error.jobId) return { action: "rejoin", jobId: error.jobId };
    return { action: "error", error, clearStored: true, freshRequestId: true };
  }
  if (error.kind === "network" || error.kind === "conflict" || error.kind === "unverified") {
    return { action: "error", error, clearStored: false, freshRequestId: false };
  }
  // Definite failures clear the stored request and show a plain error. A retry
  // uses a fresh request id.
  return { action: "error", error, clearStored: true, freshRequestId: true };
}

export function regenerateErrorOffersCheckAgain(decision: ActStartDecision): boolean {
  return decision.action === "error" && decision.clearStored === false;
}

export interface PendingLockState {
  pending: boolean;
}

// Synchronous guard for a pending retry/start request. A second click before
// React re-renders sees pending true and is refused.
export function acquirePendingLock(state: PendingLockState): boolean {
  if (state.pending) return false;
  state.pending = true;
  return true;
}

export function releasePendingLock(state: PendingLockState): void {
  state.pending = false;
}

export function regenerateRequestLocked(input: {
  activeJobId: string | null;
  regeneratePending: boolean;
}): boolean {
  return input.regeneratePending === true || input.activeJobId !== null;
}

export function composerLocked(input: {
  turnJobActive: boolean;
  sending: boolean;
  pendingCheck: boolean;
  regeneratePending: boolean;
}): boolean {
  return input.turnJobActive || input.sending || input.pendingCheck || input.regeneratePending === true;
}

export function correctionFormsLocked(input: {
  turnJobActive: boolean;
  regeneratePending: boolean;
}): boolean {
  return input.turnJobActive === true || input.regeneratePending === true;
}

export type OpeningStartPayload =
  | { kind: "job"; jobId: string; requestId: string | null; turnId: string | null }
  | { kind: "committed"; turnId: string }
  | {
      kind: "failed";
      jobId: string | null;
      requestId: string | null;
      message: string;
      code: string | null;
    }
  | {
      kind: "cancelled";
      jobId: string | null;
      requestId: string | null;
      message: string;
      code: string | null;
    };

export const UNVERIFIED_JOB_CODE = FAILURE_CODES.publicationUnverified;
export const STATE_OVER_BUDGET_CODE = FAILURE_CODES.stateOverBudget;

// A job whose publication outcome is unknown. It is not a definite failure.
export function isUnverifiedJobCode(code: string | null | undefined): boolean {
  return code === FAILURE_CODES.publicationUnverified;
}

// "confirm" keeps the stored request id and offers a check with the same id.
// "fail" is a definite failure that clears the stored request.
export function decideTerminalFailure(code: string | null): { action: "confirm" } | { action: "fail" } {
  return isUnverifiedJobCode(code) ? { action: "confirm" } : { action: "fail" };
}

// A short title for failure codes that need a specific explanation. Null means
// the caller uses its generic title.
export function jobFailureTitle(code: string | null | undefined): string | null {
  if (code === FAILURE_CODES.stateOverBudget) return "The campaign state is full";
  if (code === FAILURE_CODES.publicationUnverified) return "The result is not confirmed yet";
  return null;
}

function errorCodeOf(body: Record<string, unknown>): string | null {
  const error = isRecord(body.error) ? body.error : null;
  return error && typeof error.code === "string" ? error.code.slice(0, 80) : null;
}

function openingErrorMessage(body: Record<string, unknown>, fallback: string): string {
  const error = isRecord(body.error) ? body.error : null;
  if (error && typeof error.message === "string" && error.message.trim().length > 0) {
    return clipText(error.message);
  }
  return fallback;
}

function parseTurnStartPayload(body: unknown, noun: "opening" | "turn"): OpeningStartPayload | null {
  if (!isRecord(body)) return null;
  const status = typeof body.status === "string" ? body.status : null;
  if (status === "committed") {
    return isValidTurnId(body.turnId) ? { kind: "committed", turnId: body.turnId } : null;
  }
  if (status === "failed" || status === "cancelled") {
    const jobId = parseStoredJobId(typeof body.jobId === "string" ? body.jobId : null);
    const requestId = isValidRequestId(body.requestId) ? body.requestId : null;
    const message = openingErrorMessage(
      body,
      status === "cancelled" ? `The ${noun} was cancelled.` : `The ${noun} failed.`,
    );
    return { kind: status, jobId, requestId, message, code: errorCodeOf(body) };
  }
  if (status === null) {
    const jobId = parseStoredJobId(typeof body.jobId === "string" ? body.jobId : null);
    if (!jobId) return null;
    return {
      kind: "job",
      jobId,
      requestId: isValidRequestId(body.requestId) ? body.requestId : null,
      turnId: isValidTurnId(body.turnId) ? body.turnId : null,
    };
  }
  return null;
}

export function parseOpeningStartPayload(body: unknown): OpeningStartPayload | null {
  return parseTurnStartPayload(body, "opening");
}

export function parseActStartPayload(body: unknown): OpeningStartPayload | null {
  return parseTurnStartPayload(body, "turn");
}

export type OpeningStartDecision =
  | { action: "poll"; jobId: string; requestId: string | null }
  | { action: "committed"; turnId: string }
  | { action: "terminal"; status: "failed" | "cancelled"; message: string; code: string | null }
  | { action: "interrupted"; message: string }
  | { action: "rejoin"; jobId: string }
  | { action: "not_draft" }
  | { action: "turn_lost"; message: string }
  | { action: "error"; error: MappedError; clearRequestId: boolean };

export function decideOpeningStartPayload(payload: OpeningStartPayload): OpeningStartDecision {
  if (payload.kind === "job") {
    return { action: "poll", jobId: payload.jobId, requestId: payload.requestId };
  }
  if (payload.kind === "committed") return { action: "committed", turnId: payload.turnId };
  return { action: "terminal", status: payload.kind, message: payload.message, code: payload.code };
}

export type MappedErrorKind =
  | "network"
  | "auth"
  | "validation"
  | "conflict"
  | "job_running"
  | "not_found"
  | "busy"
  | "server"
  | "cancel_blocked"
  | "request"
  | "interrupted"
  | "request_mismatch"
  | "head_conflict"
  | "over_budget"
  | "no_opening"
  | "check_pending"
  | "check_not_pending"
  | "back_off_not_allowed"
  | "unsupported_action"
  | "not_draft"
  | "not_ready"
  | "unsupported"
  | "connection_unavailable"
  | "turn_lost"
  | "regenerate_correction"
  | "regenerate_lost"
  | "regenerate_revealed"
  | "not_in_version_group"
  | "save_points_full"
  | "lines_full"
  | "annotations_full"
  | "turn_not_indexed"
  | "save_point_not_found"
  | "unverified"
  | "backup_incomplete"
  | "backup_too_large"
  | "backup_unsupported"
  | "invalid_backup"
  | "import_failed"
  | "pitch_locked"
  | "pitch_required";

export interface ServerIssue {
  path: string;
  code: string;
}

export interface MappedError {
  kind: MappedErrorKind;
  status: number;
  message: string;
  issues: ServerIssue[];
  currentRevision: number | null;
  jobId: string | null;
  code: string | null;
}

export function clipText(value: string, max = DISPLAY_ERROR_MAX): string {
  const collapsed = value.replace(/\s+/gu, " ").trim();
  if (collapsed.length <= max) return collapsed;
  if (max <= 3) return collapsed.slice(0, Math.max(0, max));
  return `${collapsed.slice(0, max - 3)}...`;
}

function parseServerIssues(raw: unknown): ServerIssue[] {
  if (!Array.isArray(raw)) return [];
  const issues: ServerIssue[] = [];
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.path !== "string" || typeof entry.code !== "string") continue;
    issues.push({ path: entry.path.slice(0, 120), code: entry.code.slice(0, 80) });
    if (issues.length >= 20) break;
  }
  return issues;
}

export function clientError(
  message: string,
  kind: MappedErrorKind = "request",
  issues: ServerIssue[] = [],
): MappedError {
  return {
    kind,
    status: 0,
    message: clipText(message),
    issues,
    currentRevision: null,
    jobId: null,
    code: null,
  };
}

export function formatByteLimit(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? Math.floor(bytes) : 0;
  if (safe >= 1024 * 1024) {
    const value = safe / (1024 * 1024);
    return Number.isInteger(value) ? `${value} MiB` : `${value.toFixed(1)} MiB`;
  }
  if (safe >= 1024) return `${Math.round(safe / 1024)} KiB`;
  return `${safe} bytes`;
}

// The import error shows a few issue codes only. Paths and content stay out of
// the message.
export function backupIssueSummary(
  issues: readonly ServerIssue[],
  limit = BACKUP_ISSUE_DISPLAY_LIMIT,
): string {
  const max = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : BACKUP_ISSUE_DISPLAY_LIMIT;
  if (max === 0) return "";
  const codes: string[] = [];
  for (const entry of Array.isArray(issues) ? issues : []) {
    const code = typeof entry.code === "string" ? clipText(entry.code, 60) : "";
    if (!code || codes.includes(code)) continue;
    codes.push(code);
    if (codes.length >= max) break;
  }
  return codes.join(", ");
}

export function validateBackupFileSize(bytes: number, maxBytes = BACKUP_MAX_BYTES): string | null {
  const safeMax = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : BACKUP_MAX_BYTES;
  const size = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (size > safeMax) {
    return `The backup file is too large. The size limit is ${formatByteLimit(safeMax)}.`;
  }
  if (!Number.isFinite(bytes) || bytes < 0) return "Choose a backup file to import.";
  return null;
}

export type BackupTextCheck = { ok: true } | { ok: false; message: string };

// Local JSON check for a friendly message before upload. The server still runs
// the full backup validator.
export function parseBackupFileText(text: string): BackupTextCheck {
  if (typeof text !== "string" || text.trim().length === 0) {
    return { ok: false, message: "The backup file is empty." };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, message: "The backup file is not valid JSON." };
  }
  if (!isRecord(parsed)) {
    return { ok: false, message: "The backup file must contain a backup object." };
  }
  return { ok: true };
}

export function backupFileSlug(title: string): string {
  const raw = typeof title === "string" ? title : "";
  const slug = raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, BACKUP_SLUG_MAX)
    .replace(/-+$/gu, "");
  return slug || "campaign";
}

export function backupFileName(title: string, date: Date | string = new Date()): string {
  const parsed = date instanceof Date ? date : new Date(date);
  const stamp = Number.isNaN(parsed.getTime()) ? "1970-01-01" : parsed.toISOString().slice(0, 10);
  return `tavola-${backupFileSlug(title)}-${stamp}.json`;
}

export function backupZipFileName(title: string, date: Date | string = new Date()): string {
  return `${backupFileName(title, date).slice(0, -".json".length)}.zip`;
}

// A .zip file name or a zip MIME type selects the story + art import path.
export function isZipBackupFile(name: unknown, type: unknown): boolean {
  const fileName = typeof name === "string" ? name.toLowerCase() : "";
  const mime = typeof type === "string" ? type.toLowerCase() : "";
  return fileName.endsWith(".zip") || mime === "application/zip" || mime === "application/x-zip-compressed";
}

// Any 413, including a host body-limit response with a non-Tavola shape, maps
// to a clear too-large message for backup flows. The caller passes the limit
// that applies to the flow (JSON backup cap or ZIP body cap).
export function normalizeBackupError(error: MappedError, maxBytes: number = BACKUP_MAX_BYTES): MappedError {
  if (error.kind === "backup_too_large") return error;
  if (error.status === 413 || error.code === ROUTE_ERROR_CODES.bodyTooLarge) {
    const limit = formatByteLimit(maxBytes);
    const message = error.message.includes("size limit")
      ? error.message
      : `The backup is too large. The size limit is ${limit}.`;
    return { ...error, kind: "backup_too_large", message: clipText(message) };
  }
  return error;
}

export function mapImportBackupError(error: MappedError, maxBytes?: number): MappedError {
  const normalized = normalizeBackupError(error, maxBytes);
  if (normalized.kind === "conflict") {
    return {
      ...normalized,
      message: "A campaign with this id already exists. Refresh the campaign list and try again.",
    };
  }
  return normalized;
}

export function mapApiError(status: number, body: unknown, network = false): MappedError {
  const record = isRecord(body) ? body : {};
  const code = typeof record.error === "string" ? record.error.slice(0, 80) : null;
  const serverMessage = typeof record.message === "string" ? clipText(record.message) : null;
  const issues = parseServerIssues(record.issues);
  const currentRevision =
    typeof record.currentRevision === "number" && Number.isFinite(record.currentRevision)
      ? record.currentRevision
      : null;
  const jobId =
    typeof record.jobId === "string" && SAFE_REQUEST_ID_PATTERN.test(record.jobId) ? record.jobId : null;
  const base = { status, issues, currentRevision, jobId, code };

  if (network) {
    return {
      ...base,
      status: 0,
      kind: "network",
      message: "Could not reach Marinara Engine. Check your connection and try again.",
    };
  }
  if (status === 401 || status === 403) {
    return {
      ...base,
      kind: "auth",
      message: "Sign in to Marinara Engine or use an admin grant to use Tavola.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.conflict) {
    return {
      ...base,
      kind: "conflict",
      message:
        currentRevision !== null
          ? "This campaign changed elsewhere. Your edits were not saved."
          : (serverMessage ?? "This campaign changed elsewhere. Reload the latest version."),
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.backupIncomplete) {
    const count =
      typeof record.count === "number" && Number.isFinite(record.count) && record.count > 0
        ? Math.floor(record.count)
        : null;
    return {
      ...base,
      kind: "backup_incomplete",
      message:
        count !== null
          ? `The backup is incomplete. ${count} stored turn${count === 1 ? " is" : "s are"} missing or invalid.`
          : "The backup is incomplete. Some stored turns are missing or invalid.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.jobRunning) {
    return {
      ...base,
      kind: "job_running",
      message: "A turn is already running for this campaign.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.cancelBlocked) {
    return {
      ...base,
      kind: "cancel_blocked",
      message: serverMessage ?? "The story is written; records are being saved.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.connectionUnavailable) {
    return {
      ...base,
      kind: "connection_unavailable",
      message:
        serverMessage ??
        "The selected Narrator connection is not available. Choose another saved Connection.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.interrupted) {
    return {
      ...base,
      kind: "interrupted",
      message: serverMessage ?? "This request was interrupted before it finished. Start again.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.requestMismatch) {
    return {
      ...base,
      kind: "request_mismatch",
      message: serverMessage ?? "This request id was used for a different request. Start again.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.headConflict) {
    return {
      ...base,
      kind: "head_conflict",
      message: "The story moved. The campaign head changed.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.overBudget) {
    return {
      ...base,
      kind: "over_budget",
      message: serverMessage ?? "The correction would exceed the stored document limit.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.noOpening) {
    return {
      ...base,
      kind: "no_opening",
      message: serverMessage ?? "Start the opening before playing a turn.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.checkPending) {
    return {
      ...base,
      kind: "check_pending",
      message: serverMessage ?? "Resolve the pending check before playing another action.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.checkNotPending) {
    return {
      ...base,
      kind: "check_not_pending",
      message: serverMessage ?? "The requested check is not pending on the current head.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.backOffNotAllowed) {
    return {
      ...base,
      kind: "back_off_not_allowed",
      message: serverMessage ?? "This check cannot be avoided. Roll to resolve it.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.notDraft) {
    return {
      ...base,
      kind: "not_draft",
      message: serverMessage ?? "This campaign already has a committed opening. Continue in Play.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.pitchLocked) {
    return {
      ...base,
      kind: "pitch_locked",
      message: serverMessage ?? "The Story pitch is locked after the opening.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.pitchRequired) {
    return {
      ...base,
      kind: "pitch_required",
      message: serverMessage ?? "An opening needs a saved, non-empty Story pitch.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.notReady) {
    return {
      ...base,
      kind: "not_ready",
      message: serverMessage ?? "This campaign is not ready to start.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.unsupported) {
    return {
      ...base,
      kind: "unsupported",
      message: serverMessage ?? "This campaign is not supported by this version of Tavola.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.turnLost) {
    return {
      ...base,
      kind: "turn_lost",
      message: serverMessage ?? "The stored turn for this request was lost.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.regenerateCorrection) {
    return {
      ...base,
      kind: "regenerate_correction",
      message: "A correction turn cannot be regenerated.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.regenerateLost) {
    return {
      ...base,
      kind: "regenerate_lost",
      message: "This turn was lost and cannot be regenerated.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.regenerateRevealed) {
    return {
      ...base,
      kind: "regenerate_revealed",
      message: "A version of this turn already revealed its check result, so it cannot be regenerated.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.notInVersionGroup) {
    return {
      ...base,
      kind: "not_in_version_group",
      message: "The turn is not another version of the current head.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.savePointsFull) {
    return {
      ...base,
      kind: "save_points_full",
      message: "A campaign can keep at most 100 save points.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.linesFull) {
    return {
      ...base,
      kind: "lines_full",
      message:
        serverMessage ??
        "This campaign already has the maximum of 32 lines. You can still read and switch between your existing lines, but a new line cannot be started.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.annotationsFull) {
    return {
      ...base,
      kind: "annotations_full",
      message:
        serverMessage ??
        "There is no room for more notes and speaker labels on this campaign. Delete an old note to make space.",
    };
  }
  if (status === 409 && code === ROUTE_ERROR_CODES.turnNotIndexed) {
    return {
      ...base,
      kind: "turn_not_indexed",
      message: "The turn is not in campaign history.",
    };
  }
  if (status === 404 && code === ROUTE_ERROR_CODES.savePointNotFound) {
    return {
      ...base,
      kind: "save_point_not_found",
      message: "Save point not found.",
    };
  }
  if (status === 503 && code === ROUTE_ERROR_CODES.publicationUnverified) {
    return {
      ...base,
      kind: "unverified",
      message:
        "The result is not known yet. Save again to check it. The same request is reused, so the correction is not applied twice.",
    };
  }
  if (status === 400 && code === ROUTE_ERROR_CODES.backupUnsupported) {
    return {
      ...base,
      kind: "backup_unsupported",
      message: serverMessage ?? "This backup was made with another version of Tavola and can't be imported.",
    };
  }
  if (status === 400 && code === ROUTE_ERROR_CODES.invalidBackup) {
    const summary = backupIssueSummary(issues);
    return {
      ...base,
      kind: "invalid_backup",
      issues: [],
      message:
        serverMessage ??
        (summary ? `The backup is not valid. Issues: ${summary}.` : "The backup is not valid."),
    };
  }
  if (status === 400 && code === ROUTE_ERROR_CODES.invalidInput) {
    return {
      ...base,
      kind: "validation",
      message: issues.length > 0 ? "Check the form fields." : (serverMessage ?? "Some fields are not valid."),
    };
  }
  if (status === 400 && code === "unsupported_action") {
    return {
      ...base,
      kind: "unsupported_action",
      message: serverMessage ?? "The action is not supported.",
    };
  }
  if (status === 400 && code === ROUTE_ERROR_CODES.connectionMissing) {
    return {
      ...base,
      kind: "request",
      message: serverMessage ?? "Choose a Narrator connection for this campaign.",
    };
  }
  if (status === 400) {
    return {
      ...base,
      kind: issues.length > 0 ? "validation" : "request",
      message: serverMessage ?? (issues.length > 0 ? "Check the form fields." : "The request is not valid."),
    };
  }
  if (status === 404) {
    return { ...base, kind: "not_found", message: serverMessage ?? "The requested item was not found." };
  }
  if (status === 413 && code === ROUTE_ERROR_CODES.backupTooLarge) {
    const maxBytes =
      typeof record.maxBytes === "number" && Number.isFinite(record.maxBytes) && record.maxBytes > 0
        ? Math.floor(record.maxBytes)
        : null;
    return {
      ...base,
      kind: "backup_too_large",
      message: `The backup is too large. The size limit is ${formatByteLimit(maxBytes ?? BACKUP_MAX_BYTES)}.`,
    };
  }
  if (status === 413 || code === ROUTE_ERROR_CODES.bodyTooLarge) {
    return {
      ...base,
      kind: "request",
      message: serverMessage ?? "The request is too large. Shorten the text and try again.",
    };
  }
  if (status === 429) {
    return { ...base, kind: "busy", message: serverMessage ?? "Tavola is busy. Try again shortly." };
  }
  if (status === 500 && code === ROUTE_ERROR_CODES.importFailed) {
    return {
      ...base,
      kind: "import_failed",
      message: "The campaign could not be imported. Try again.",
    };
  }
  if (status >= 500) {
    return {
      ...base,
      kind: "server",
      message: serverMessage ?? "Marinara Engine could not complete the request. Try again.",
    };
  }
  return { ...base, kind: "request", message: serverMessage ?? "The request failed." };
}

// A correction whose outcome is unknown keeps its pending request id, so the
// next Save replays the same request. A network failure does the same.
export function keepsPendingCorrectionRequest(error: MappedError): boolean {
  return error.kind === "unverified" || error.kind === "network";
}

export function decideOpeningStartError(error: MappedError): OpeningStartDecision {
  if (error.kind === "turn_lost") return { action: "turn_lost", message: error.message };
  if (error.kind === "interrupted") return { action: "interrupted", message: error.message };
  if (error.kind === "job_running") {
    return error.jobId
      ? { action: "rejoin", jobId: error.jobId }
      : { action: "error", error, clearRequestId: false };
  }
  if (error.kind === "not_draft") return { action: "not_draft" };
  if (error.kind === "request_mismatch") return { action: "error", error, clearRequestId: true };
  return { action: "error", error, clearRequestId: false };
}

export type ActStartDecision =
  | { action: "poll"; jobId: string; requestId: string | null }
  | { action: "committed"; turnId: string }
  | {
      action: "terminal";
      status: "failed" | "cancelled";
      message: string;
      code: string | null;
      clearStored: boolean;
      freshRequestId: boolean;
    }
  | { action: "interrupted"; message: string; clearStored: true; freshRequestId: true }
  | { action: "turn_lost"; message: string; clearStored: true; freshRequestId: true }
  | { action: "rejoin"; jobId: string }
  | { action: "head_conflict"; message: string; clearStored: true; freshRequestId: true }
  | { action: "error"; error: MappedError; clearStored: boolean; freshRequestId: boolean };

export function decideActStartPayload(payload: OpeningStartPayload): ActStartDecision {
  if (payload.kind === "job") {
    return { action: "poll", jobId: payload.jobId, requestId: payload.requestId };
  }
  if (payload.kind === "committed") return { action: "committed", turnId: payload.turnId };
  // An unverified job keeps the stored request id, so the player can check it again.
  const clear = decideTerminalFailure(payload.code).action === "fail";
  return {
    action: "terminal",
    status: payload.kind,
    message: payload.message,
    code: payload.code,
    clearStored: clear,
    freshRequestId: clear,
  };
}

const ACT_FRESH_ERROR_KINDS: ReadonlySet<MappedErrorKind> = new Set([
  "validation",
  "request_mismatch",
  "no_opening",
  "check_pending",
  "check_not_pending",
  "unsupported_action",
  "over_budget",
  "not_ready",
  "not_found",
]);

export function decideActStartError(error: MappedError): ActStartDecision {
  if (error.kind === "turn_lost") {
    return { action: "turn_lost", message: error.message, clearStored: true, freshRequestId: true };
  }
  if (error.kind === "interrupted") {
    return { action: "interrupted", message: error.message, clearStored: true, freshRequestId: true };
  }
  if (error.kind === "job_running") {
    if (error.jobId) return { action: "rejoin", jobId: error.jobId };
    return { action: "error", error, clearStored: false, freshRequestId: false };
  }
  if (error.kind === "head_conflict") {
    return {
      action: "head_conflict",
      message: "The story moved. Your draft is kept. Review it and send again.",
      clearStored: true,
      freshRequestId: true,
    };
  }
  if (error.kind === "check_not_pending") {
    return {
      action: "head_conflict",
      message: "The pending check changed. Your draft is kept. Review the current head and try again.",
      clearStored: true,
      freshRequestId: true,
    };
  }
  if (error.kind === "back_off_not_allowed") {
    return {
      action: "head_conflict",
      message: error.message,
      clearStored: true,
      freshRequestId: true,
    };
  }
  if (error.kind === "unsupported") {
    return { action: "error", error, clearStored: true, freshRequestId: false };
  }
  const fresh = ACT_FRESH_ERROR_KINDS.has(error.kind);
  return {
    action: "error",
    error,
    clearStored: fresh,
    freshRequestId: fresh,
  };
}

export type ActiveCampaignReadOnlyState = "older" | "newer" | "invalid" | "removing" | "unsupported";

function readOnlyState(state: string): ActiveCampaignReadOnlyState | null {
  return state === "older" ||
    state === "newer" ||
    state === "invalid" ||
    state === "removing" ||
    state === "unsupported"
    ? state
    : null;
}

export type ActEntryDecision =
  | { action: "poll"; jobId: string; requestId: string | null }
  | {
      action: "replay";
      requestId: string;
      expectedHeadRequestId: string;
      actAction: StoredTurnAction;
    }
  | { action: "show_head" }
  | { action: "read_only"; state: ActiveCampaignReadOnlyState };

export function decideActEntry(input: {
  state: string;
  inflightJobId: string | null;
  stored: ActStorageState;
}): ActEntryDecision {
  const readOnly = readOnlyState(input.state);
  if (readOnly !== null) {
    return { action: "read_only", state: readOnly };
  }
  const { stored } = input;
  if (stored.jobId) return { action: "poll", jobId: stored.jobId, requestId: stored.requestId };
  if (stored.requestId && stored.expectedHeadRequestId && stored.action) {
    if (input.inflightJobId) {
      return { action: "poll", jobId: input.inflightJobId, requestId: stored.requestId };
    }
    return {
      action: "replay",
      requestId: stored.requestId,
      expectedHeadRequestId: stored.expectedHeadRequestId,
      actAction: stored.action,
    };
  }
  return { action: "show_head" };
}

export type ActJobGoneDecision =
  | { action: "rejoin"; jobId: string }
  | {
      action: "replay";
      requestId: string;
      expectedHeadRequestId: string;
      actAction: StoredTurnAction;
    }
  | { action: "lost" };

export function decideActJobGone(input: {
  headRequestId: string | null;
  inflightJobId: string | null;
  stored: ActStorageState;
}): ActJobGoneDecision {
  if (input.inflightJobId) return { action: "rejoin", jobId: input.inflightJobId };
  const { stored } = input;
  if (
    stored.requestId &&
    stored.expectedHeadRequestId &&
    stored.action &&
    input.headRequestId !== stored.expectedHeadRequestId
  ) {
    return {
      action: "replay",
      requestId: stored.requestId,
      expectedHeadRequestId: stored.expectedHeadRequestId,
      actAction: stored.action,
    };
  }
  return { action: "lost" };
}

export function actSubmissionAvailable(input: {
  pendingCheckPresent: boolean;
  locked: boolean;
  text: string;
  hasHeadRequestId: boolean;
}): boolean {
  return (
    !input.locked && !input.pendingCheckPresent && input.hasHeadRequestId && input.text.trim().length > 0
  );
}

export function resolutionActionAvailable(input: {
  pendingCheckId: string | null;
  checkId: string;
  hasHeadRequestId: boolean;
  busy: boolean;
}): boolean {
  return (
    !input.busy &&
    input.hasHeadRequestId &&
    input.pendingCheckId !== null &&
    input.pendingCheckId === input.checkId
  );
}

export { CHECK_TIER_LABELS, checkBandLabel, checkTierLabel };

export const CHECK_NATURAL_LINE = CHECK_NATURAL_NOTE;

// Shared display model for a check roll bonus. The bonus is the difference
// between the base tier target and the final (shifted) target. A positive bonus
// is a strength; a negative bonus is a weakness. Zero means no shift.
// face + bonus >= baseTarget is algebraically identical to face >= finalTarget
// for every integer face, so the displayed math never changes the odds.
export interface RollBonusDisplay {
  bonus: number;
  baseTarget: number;
  finalTarget: number;
  baseTier: CheckTier;
  finalTier: CheckTier;
  edge: CheckEdge;
}

export function rollBonusDisplay(input: {
  baseTier?: CheckTier | string | null;
  tier?: CheckTier | string | null;
  edge?: CheckEdge | null;
}): RollBonusDisplay | null {
  const baseLabel = checkTierLabel(input.baseTier ?? null);
  const tierLabel = checkTierLabel(input.tier ?? null);
  if (baseLabel === null || tierLabel === null || !input.edge) return null;
  const math = rollBonusMath(input.baseTier as CheckTier, input.tier as CheckTier);
  if (math === null) return null;
  return { ...math, edge: input.edge };
}

// The screen roll line. This delegates to the shared stored-roll formatter in
// core so the screen, copy, and Markdown all render one canonical line built
// from the stored die, bonus, total, and band values.
export function rollLineText(roll: {
  tier?: CheckTier | string | null;
  baseTier?: CheckTier | string | null;
  edge?: CheckEdge | null;
  dice: readonly number[];
  total: number;
  band: CheckBand | string;
}): string {
  return storedRollLine(roll);
}

export function checkTargetText(
  tier: CheckTier | string | null | undefined,
  baseTier?: CheckTier | string | null | undefined,
  edge?: CheckEdge | null | undefined,
): string | null {
  if (typeof tier !== "string" || checkTierLabel(tier) === null) return null;
  const bonusDisplay = rollBonusDisplay({ baseTier: baseTier ?? null, tier, edge: edge ?? null });
  if (bonusDisplay !== null && bonusDisplay.edge.kind === "strength") {
    return `d20 + ${bonusDisplay.bonus} ${bonusDisplay.edge.label}, needs ${bonusDisplay.baseTarget}+`;
  }
  return `d20, needs ${CHECK_TIER_TABLE[tier as CheckTier].successAt}+`;
}

// Pending panel line that explains a strength or weakness shift.
export function checkEdgeShiftLine(
  baseTier: CheckTier | string | null | undefined,
  edge: CheckEdge | null | undefined,
): string | null {
  const baseLabel = checkTierLabel(baseTier);
  if (baseLabel === null || !edge) return null;
  const base = baseTier as CheckTier;
  if (shiftedTier(base, edge.kind) === base) return null;
  return edge.kind === "weakness"
    ? `From ${baseLabel}, hardened by ${edge.label}`
    : `From ${baseLabel}, eased by ${edge.label}`;
}

export function pendingCheckBackOffAllowed(check: { backOff?: unknown } | null | undefined): boolean {
  return check?.backOff !== "none";
}

export function pendingCheckBackOffNotice(check: { backOff?: unknown; onBackOff?: unknown }): string | null {
  if (check.backOff === "none") return "No backing off: this is already happening.";
  if (typeof check.onBackOff === "string" && check.onBackOff.trim().length > 0) {
    return `Backing off: ${check.onBackOff}`;
  }
  return null;
}

export function formatWholePercent(percent: number): string {
  const safe = Number.isFinite(percent) ? Math.max(0, Math.min(100, Math.round(percent))) : 0;
  return `${safe}%`;
}

export interface PublicCheckRow {
  key: "success" | "miss";
  label: string;
  percent: number;
  percentText: string;
  detail: string;
}

// Normal check panel rows. The labels come from the core band table and each
// percentage is a whole number. The miss row never shows the onMiss text before
// a roll. Decision and Narrator still use onMiss, and the story prose may show
// the miss outcome after the roll.
export function publicCheckRows(check: {
  percent?: { success?: unknown; miss?: unknown };
  onMiss?: unknown;
}): PublicCheckRow[] {
  const percent = check.percent ?? {};
  const numberOrZero = (value: unknown): number => (typeof value === "number" ? value : 0);
  const entries: Array<{
    key: "success" | "miss";
    value: unknown;
  }> = [
    { key: "success", value: percent.success },
    { key: "miss", value: percent.miss },
  ];
  return entries.map((entry) => {
    const safe = Number.isFinite(numberOrZero(entry.value))
      ? Math.max(0, Math.min(100, Math.round(numberOrZero(entry.value))))
      : 0;
    return {
      key: entry.key,
      label: checkBandLabel(entry.key),
      percent: safe,
      percentText: formatWholePercent(safe),
      detail: "",
    };
  });
}

export function publicCheckActionText(
  turn: { checkAction?: unknown; action?: { text?: unknown } | null } | null,
): string | null {
  const checkAction = turn?.checkAction;
  if (typeof checkAction === "string" && checkAction.trim().length > 0) return checkAction;
  const text = turn?.action?.text;
  return typeof text === "string" && text.trim().length > 0 ? text : null;
}

export interface TurnRollDisplay {
  dice: number[];
  diceText: string;
  total: number;
  band: CheckBand;
  bandLabel: string;
  bonus: number;
  bonusText: string | null;
  totalLabel: string;
  displayTotalText: string;
}

export type TurnResolutionDisplay =
  { kind: "roll"; roll: TurnRollDisplay } | { kind: "back_off"; checkId: string } | null;

// A Roll turn exposes its revealed dice, total, and band. A Back off turn shows
// only the withdrawal identity and never exposes die or outcome fields.
export function turnResolutionDisplay(turn: {
  kind: string;
  roll?: { dice?: unknown; total?: unknown; band?: unknown } | null;
  backOff?: { checkId?: unknown } | null;
  check?: {
    baseTier?: unknown;
    tier?: unknown;
    edge?: { label?: unknown; kind?: unknown } | null;
  } | null;
}): TurnResolutionDisplay {
  if (turn.kind === "roll" || (turn.kind === "act" && turn.roll != null)) {
    const roll = turn.roll;
    if (!roll || !Array.isArray(roll.dice) || typeof roll.total !== "number") return null;
    if (typeof roll.band !== "string") return null;
    const dice: number[] = [];
    for (const die of roll.dice) {
      if (typeof die !== "number" || !Number.isFinite(die)) return null;
      dice.push(die);
    }
    const band = roll.band as CheckBand;
    const rawEdge = turn.check?.edge;
    const edge: CheckEdge | null =
      rawEdge &&
      typeof rawEdge.label === "string" &&
      (rawEdge.kind === "strength" || rawEdge.kind === "weakness")
        ? { label: rawEdge.label, kind: rawEdge.kind }
        : null;
    const bonusDisplay = rollBonusDisplay({
      baseTier: typeof turn.check?.baseTier === "string" ? turn.check.baseTier : null,
      tier: typeof turn.check?.tier === "string" ? turn.check.tier : null,
      edge,
    });
    const bonus = bonusDisplay?.bonus ?? 0;
    const bonusText =
      bonusDisplay === null
        ? null
        : bonusDisplay.edge.kind === "strength"
          ? `+${bonusDisplay.bonus} (${bonusDisplay.edge.label})`
          : `−${Math.abs(bonusDisplay.bonus)} (${bonusDisplay.edge.label})`;
    const totalLabel = bonusDisplay === null ? "Total" : "Raw die total";
    const firstDie: number | undefined = dice.length === 1 ? dice[0] : undefined;
    const displayTotalText =
      bonusDisplay === null || typeof firstDie !== "number"
        ? String(roll.total)
        : bonusDisplay.edge.kind === "strength"
          ? `${firstDie} + ${bonusDisplay.bonus} = ${firstDie + bonusDisplay.bonus}`
          : String(roll.total);
    return {
      kind: "roll",
      roll: {
        dice,
        diceText: dice.join(", "),
        total: roll.total,
        band,
        bandLabel: checkBandLabel(band),
        bonus,
        bonusText,
        totalLabel,
        displayTotalText,
      },
    };
  }
  if (turn.kind === "back_off") {
    const backOff = turn.backOff;
    if (!backOff || typeof backOff.checkId !== "string" || backOff.checkId.length === 0) {
      return null;
    }
    return { kind: "back_off", checkId: backOff.checkId };
  }
  return null;
}

export interface OpeningEntryInput {
  state: string;
  headTurnId: string | null;
  hasHeadTurn: boolean;
  turnLost: boolean;
  inflightJobId: string | null;
  stored: OpeningStorageState;
}

export type OpeningEntryDecision =
  | { action: "show_turn"; clearOpening: true }
  | { action: "poll"; jobId: string; requestId: string | null }
  | { action: "replay"; requestId: string }
  | { action: "turn_lost" }
  | { action: "draft" }
  | { action: "read_only"; state: ActiveCampaignReadOnlyState };

export function decideOpeningEntry(input: OpeningEntryInput): OpeningEntryDecision {
  const readOnly = readOnlyState(input.state);
  if (readOnly !== null) {
    return { action: "read_only", state: readOnly };
  }
  if (input.headTurnId !== null && input.hasHeadTurn) return { action: "show_turn", clearOpening: true };
  if (input.stored.jobId) {
    return { action: "poll", jobId: input.stored.jobId, requestId: input.stored.requestId };
  }
  if (input.inflightJobId) {
    return { action: "poll", jobId: input.inflightJobId, requestId: input.stored.requestId };
  }
  if (input.stored.requestId) return { action: "replay", requestId: input.stored.requestId };
  if (input.turnLost || input.state === "active") return { action: "turn_lost" };
  return { action: "draft" };
}

export interface OpeningRejoinDetail {
  headTurnId: string | null;
  hasHeadTurn: boolean;
  inflightJobId: string | null;
}

export type JobGoneDecision =
  { action: "show_turn"; clearOpening: true } | { action: "rejoin"; jobId: string } | { action: "lost" };

// A stored job id that returns 404 never replays the stored request id. Check
// the campaign detail: show a committed head Turn, rejoin a live inflight job,
// or report the opening as lost so the player starts a fresh request id.
export function decideJobGone(detail: OpeningRejoinDetail): JobGoneDecision {
  if (detail.headTurnId !== null && detail.hasHeadTurn) {
    return { action: "show_turn", clearOpening: true };
  }
  if (detail.inflightJobId) return { action: "rejoin", jobId: detail.inflightJobId };
  return { action: "lost" };
}

export function isActiveJobStatus(status: string | null | undefined): boolean {
  return status === "running" || status === "committing";
}

export function isTerminalJobStatus(status: string): boolean {
  return status === "committed" || status === "failed" || status === "cancelled";
}

export function shouldSchedulePoll(visible: boolean, status: string | null): boolean {
  return visible && (status === null || isActiveJobStatus(status));
}

export function pollDelayMs(consecutiveErrors: number): number {
  const index = Math.min(
    Math.max(0, Math.floor(Number.isFinite(consecutiveErrors) ? consecutiveErrors : 0)),
    POLL_BACKOFF_MS.length - 1,
  );
  return POLL_BACKOFF_MS[index] ?? POLL_INTERVAL_MS;
}

export function nextPollDelayMs(
  visible: boolean,
  status: string | null,
  consecutiveErrors: number,
): number | null {
  if (!shouldSchedulePoll(visible, status)) return null;
  return pollDelayMs(consecutiveErrors);
}

export interface ElapsedJobInfo {
  status: string;
  startedAt: string;
  elapsedMs: number;
}

export function elapsedMsForJob(job: ElapsedJobInfo, nowMs: number, syncedAtMs: number | null): number {
  const base = Number.isFinite(job.elapsedMs) ? Math.max(0, Math.floor(job.elapsedMs)) : 0;
  if (!isActiveJobStatus(job.status)) return base;
  if (syncedAtMs !== null && Number.isFinite(syncedAtMs) && Number.isFinite(nowMs)) {
    return Math.max(0, Math.floor(base + Math.max(0, nowMs - syncedAtMs)));
  }
  const startedMs = Date.parse(job.startedAt);
  if (Number.isFinite(startedMs) && Number.isFinite(nowMs)) {
    return Math.max(0, Math.floor(nowMs - startedMs));
  }
  return base;
}

export function formatElapsedTime(ms: number): string {
  const safe = Number.isFinite(ms) && ms > 0 ? Math.floor(ms) : 0;
  const totalSeconds = Math.floor(safe / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  return `${minutes}:${pad(seconds)}`;
}

export const WAITING_PHASE_LABEL = "Writing the story";
export const WAITING_SLOW_AFTER_MS = 20_000;
export const WAITING_STILL_AFTER_MS = 90_000;
export const WAITING_SLOW_HINT = "Slow models can take a minute or two.";
export const WAITING_STILL_HINT = "Still working. You can cancel or keep waiting.";
export const WAITING_STILL_NO_CANCEL_HINT = "Still working. Keep waiting.";

export const TURN_JOB_PHASES = ["planning", "deciding", "writing", "recording", "finishing"] as const;
export type TurnJobPhase = (typeof TURN_JOB_PHASES)[number];

export const TURN_JOB_PHASE_LABELS: Readonly<Record<TurnJobPhase, string>> = Object.freeze({
  planning: "Planning the story",
  deciding: "Deciding…",
  writing: "Writing the story",
  recording: "Updating records",
  finishing: "Finishing",
});

export function jobPhaseLabel(
  phase: string | null | undefined,
  status: string | null | undefined = null,
): string {
  if (
    phase === "planning" ||
    phase === "deciding" ||
    phase === "writing" ||
    phase === "recording" ||
    phase === "finishing"
  ) {
    return TURN_JOB_PHASE_LABELS[phase];
  }
  if (status === "committing") return TURN_JOB_PHASE_LABELS.finishing;
  return TURN_JOB_PHASE_LABELS.writing;
}

// Cancel is available only until the Records call starts. From recording on,
// the server refuses cancellation so the written story can commit.
export function jobCancelAvailable(
  job: { status?: string | null; phase?: string | null } | null | undefined,
): boolean {
  if (!job || job.status !== "running") return false;
  return job.phase !== "recording" && job.phase !== "finishing";
}

export function cancelBlockedError(error: MappedError): boolean {
  return error.kind === "cancel_blocked" || error.code === ROUTE_ERROR_CODES.cancelBlocked;
}

export interface WaitingJobInfo {
  status?: string | null;
  phase?: string | null;
}

export interface WaitingDisplay {
  phaseLabel: string;
  elapsedMs: number;
  elapsedSeconds: number;
  elapsedText: string;
  hint: string | null;
  narratorLabel: string | null;
}

// Play waiting text. The phase label, real elapsed seconds, and Narrator model
// name are always present; the two hints appear at 20 s and 90 s.
export function waitingDisplay(
  elapsedMs: number,
  narratorLabel: string | null = null,
  canCancel = true,
  job: WaitingJobInfo | null = null,
): WaitingDisplay {
  const safe = Number.isFinite(elapsedMs) && elapsedMs > 0 ? Math.floor(elapsedMs) : 0;
  const hint =
    safe >= WAITING_STILL_AFTER_MS
      ? canCancel
        ? WAITING_STILL_HINT
        : WAITING_STILL_NO_CANCEL_HINT
      : safe >= WAITING_SLOW_AFTER_MS
        ? WAITING_SLOW_HINT
        : null;
  return {
    phaseLabel: jobPhaseLabel(job?.phase, job?.status),
    elapsedMs: safe,
    elapsedSeconds: Math.floor(safe / 1000),
    elapsedText: formatElapsedTime(safe),
    hint,
    narratorLabel: typeof narratorLabel === "string" && narratorLabel.length > 0 ? narratorLabel : null,
  };
}

// The host Connection picker returns only an ID. The model name is shown when
// the connections route has it; the ID is the fallback only when the completed
// response has no available model name. A loading lookup shows a neutral
// label; a failed lookup says so and offers revalidation rather than latching
// a false unavailability.
export const CONNECTION_LOADING_LABEL = "Loading model name";
export const CONNECTION_LOOKUP_ERROR_LABEL = "Connection lookup failed";

// The result of a connection lookup. A completed response says whether the
// connection is available; a lookup error is not a confirmed unavailability
// and must offer revalidation instead of blocking start.
export type ConnectionLookup =
  | { status: "loading" }
  | { status: "error" }
  | { status: "resolved"; model: string | null; available: boolean };

// True only when a completed lookup confirmed the connection unavailable. A
// lookup error or a still-loading request never blocks a start.
export function connectionConfirmedUnavailable(lookup: ConnectionLookup): boolean {
  return lookup.status === "resolved" && lookup.available === false;
}

// A durable locator for a story control: the Turn id of the article that
// contains it plus the control's data-testid. Repeated controls such as
// turn-notes-link appear on every earlier Turn, so the testid alone does not
// identify one control; the Turn id scopes the restore to the exact article.
// A null turnId means the control sits outside any Turn article (for example
// the composer), so the restore queries the whole scroller.
export interface StoryFocusLocator {
  turnId: string | null;
  testId: string | null;
}

export function storyFocusLocator(turnId: string | null, testId: string | null): StoryFocusLocator {
  return { turnId: turnId ?? null, testId: testId ?? null };
}

// True when the locator names a specific control inside a Turn article. The
// restore scopes its query to that article so a repeated control on another
// Turn never receives focus.
export function storyFocusLocatorIsScoped(locator: StoryFocusLocator): boolean {
  return locator.turnId !== null && locator.testId !== null;
}

// The resolution strategy for a captured story focus locator. A scoped
// locator (Turn id + control key) resolves ONLY inside its own Turn article;
// when the article or the original control is gone, the scroller itself takes
// focus — never another Turn's repeated control found by a whole-scroller
// query. A whole-scroller query is allowed only for a locator that was
// originally captured outside any Turn article (turnId null, for example the
// composer).
export type StoryFocusResolution =
  | { kind: "article"; turnId: string; testId: string }
  | { kind: "scroller-query"; testId: string }
  | { kind: "scroller" };

export function storyFocusResolution(locator: StoryFocusLocator): StoryFocusResolution {
  if (locator.testId === null) return { kind: "scroller" };
  if (storyFocusLocatorIsScoped(locator)) {
    return { kind: "article", turnId: locator.turnId as string, testId: locator.testId };
  }
  return { kind: "scroller-query", testId: locator.testId };
}

export function connectionModelLabel(lookup: ConnectionLookup, connectionId: string | null): string | null {
  if (typeof connectionId !== "string" || connectionId.length === 0) return null;
  if (lookup.status === "loading") return CONNECTION_LOADING_LABEL;
  if (lookup.status === "error") return CONNECTION_LOOKUP_ERROR_LABEL;
  if (lookup.available && typeof lookup.model === "string" && lookup.model.trim().length > 0) {
    return lookup.model;
  }
  return connectionId;
}

export function connectionValueLabel(lookup: ConnectionLookup, connectionId: string | null): string {
  return connectionModelLabel(lookup, connectionId) ?? "No Narrator connection selected.";
}

export type OptionalModelRole = "planning" | "records";

export const RECORDS_SAME_AS_NARRATOR_LABEL = "Same as Narrator";
export const PLANNING_SAME_AS_NARRATOR_LABEL = "Same as Narrator";
export const PLANNING_MODEL_LABEL = "Planning model (optional)";
export const PLANNING_MODEL_HELP =
  "Writes the story pitch and the hidden story plan, and plans each new chapter. It runs rarely, so a slow, careful model is fine.";
export const PLANNING_MODEL_FIELD_LABEL = "Planning model";
export const RECORDS_MODEL_LABEL = "Records model (optional)";
export const RECORDS_MODEL_HELP =
  "Decides when a roll is needed and updates records and ideas. A fast model is fine.";
export const RECORDS_MODEL_FIELD_LABEL = "Records model";

// Speaker labels use a dedicated connection whose null value means Off. It
// never means Same as Narrator, so it keeps its own label and help text.
export const SPEAKER_MODEL_LABEL = "Speaker labels connection";
export const SPEAKER_MODEL_HELP =
  "Shows who says each quoted line. Off is the default. When you choose a connection, Tavola makes an extra model call after each new or opened Turn with quotes is saved. Automatic calls share one attempt per Turn, and each Retry speaker labels command can start one more call. The story does not wait for these calls. Labels arrive later, and the wait depends on the connection you choose. Provider quota, cost, and local model load also depend on that connection. Low reasoning effort is recommended. The whole Turn prose and candidate NPC names go to the selected provider. Labels are guesses, and you can correct each one. Off hides labels and keeps stored labels and notes.";
export const SPEAKER_OFF_LABEL = "Off";

// Display label for the Speaker labels connection row. Null shows Off, never
// Same as Narrator.
export function speakerConnectionDisplayLabel(
  lookup: ConnectionLookup,
  speakerConnectionId: string | null,
): string {
  return connectionModelLabel(lookup, speakerConnectionId) ?? SPEAKER_OFF_LABEL;
}

export function optionalModelSameAsNarratorLabel(role: OptionalModelRole): string {
  return role === "planning" ? PLANNING_SAME_AS_NARRATOR_LABEL : RECORDS_SAME_AS_NARRATOR_LABEL;
}

export function optionalModelRoleLabel(role: OptionalModelRole): string {
  return role === "planning" ? PLANNING_MODEL_LABEL : RECORDS_MODEL_LABEL;
}

export function optionalModelRoleHelp(role: OptionalModelRole): string {
  return role === "planning" ? PLANNING_MODEL_HELP : RECORDS_MODEL_HELP;
}

export function optionalModelFieldLabel(role: OptionalModelRole): string {
  return role === "planning" ? PLANNING_MODEL_FIELD_LABEL : RECORDS_MODEL_FIELD_LABEL;
}

export function recordsModelDisplayLabel(
  lookup: ConnectionLookup,
  recordsConnectionId: string | null,
  role: OptionalModelRole = "records",
): string {
  return connectionModelLabel(lookup, recordsConnectionId) ?? optionalModelSameAsNarratorLabel(role);
}

export function gmNotesStorageKey(campaignId: string): string {
  return `${SESSION_KEY_PREFIX}gm-notes:${campaignId}`;
}

export function parseGmNotesFlag(raw: string | null): boolean {
  return raw === "1";
}

export function serializeGmNotesFlag(enabled: boolean): string | null {
  return enabled ? "1" : null;
}

export const GM_NOTES_WORLD_HINT = "Turn on GM notes to correct pressures.";

export interface CorrectionGating {
  worldHint: string | null;
}

// Pressure records and the quest pressure link are hidden state. They render
// only while GM notes are on; the World tab shows a hint while they are off.
export function correctionGating(showPlans: boolean): CorrectionGating {
  return { worldHint: showPlans ? null : GM_NOTES_WORLD_HINT };
}

export function pressureCorrectionBaseValues(plan: {
  name?: string;
  sign?: string;
  status?: string;
  goal?: string;
  consequence?: string;
}): Record<string, string> {
  return {
    name: plan.name ?? "",
    sign: plan.sign ?? "",
    status: plan.status ?? "",
    goal: plan.goal ?? "",
    consequence: plan.consequence ?? "",
  };
}

export const CAMPAIGN_STATES = [
  "draft",
  "active",
  "running",
  "older",
  "newer",
  "invalid",
  "removing",
  "unsupported",
] as const;
export type CampaignState = (typeof CAMPAIGN_STATES)[number];

export function campaignStateLabel(state: string): string {
  if (state === "draft") return "Draft";
  if (state === "active") return "Active";
  if (state === "running") return "Turn in progress";
  if (state === "older" || state === "invalid") return "Made with an older Tavola. Not supported.";
  if (state === "newer" || state === "unsupported") return "Made with a newer Tavola.";
  if (state === "removing") return "Removing…";
  return "Unknown";
}

export function campaignRemoveAvailable(state: string): boolean {
  return state === "older" || state === "invalid" || state === "removing";
}

export function isUnsupportedCampaignState(state: string): boolean {
  return (
    state === "older" ||
    state === "newer" ||
    state === "invalid" ||
    state === "removing" ||
    state === "unsupported"
  );
}

export interface HeadTied {
  headTurnId: string | null;
}

export function plansForHead<T extends HeadTied>(plans: T | null, headTurnId: string | null): T | null {
  if (!plans || headTurnId === null) return null;
  return plans.headTurnId === headTurnId ? plans : null;
}

export function formatPressureClock(clock: { filled: number; segments: number }): string {
  const segments = Number.isFinite(clock.segments) ? Math.max(0, Math.floor(clock.segments)) : 0;
  const filled = Number.isFinite(clock.filled)
    ? Math.min(segments, Math.max(0, Math.floor(clock.filled)))
    : 0;
  return `Clock ${filled} of ${segments}`;
}

export const CAUSE_LOG_DISPLAY_LIMIT = 10;

export const CAUSE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  check_miss: "Miss on check",
  move_shown: "Move shown",
  move_offscreen: "Move happened offscreen",
});

export function causeLabel(cause: string): string {
  return Object.prototype.hasOwnProperty.call(CAUSE_LABELS, cause) ? (CAUSE_LABELS[cause] ?? cause) : cause;
}

export function pressureDisplayName(
  pressureId: string,
  pressures: readonly { id: string; name?: string }[],
): string {
  const pressure = pressures.find((entry) => entry.id === pressureId);
  if (pressure && typeof pressure.name === "string" && pressure.name.length > 0) return pressure.name;
  return pressureId;
}

export interface CauseLogDisplayEntry {
  storyPoint: number;
  pressureId: string;
  pressureName: string;
  ref: string;
  cause: string;
  causeLabel: string;
  filled: number;
  segments: number;
  clockText: string;
  text: string;
}

// Newest first and bounded, so the World view stays short even when the stored
// cause log is long.
export function recentCauseEntries(
  causeLog: readonly {
    storyPoint: number;
    pressureId: string;
    ref: string;
    cause: string;
    filled: number;
    segments: number;
  }[],
  pressures: readonly { id: string; name?: string }[],
  limit = CAUSE_LOG_DISPLAY_LIMIT,
): CauseLogDisplayEntry[] {
  if (!Array.isArray(causeLog)) return [];
  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : CAUSE_LOG_DISPLAY_LIMIT;
  if (safeLimit === 0) return [];
  return causeLog
    .slice(-safeLimit)
    .reverse()
    .map((entry) => {
      const pressureName = pressureDisplayName(entry.pressureId, pressures);
      const segments = Number.isFinite(entry.segments) ? Math.max(0, Math.floor(entry.segments)) : 0;
      const filled = Number.isFinite(entry.filled)
        ? Math.min(segments, Math.max(0, Math.floor(entry.filled)))
        : 0;
      const label = causeLabel(entry.cause);
      const clockText = `Clock ${filled} of ${segments}`;
      return {
        storyPoint: entry.storyPoint,
        pressureId: entry.pressureId,
        pressureName,
        ref: entry.ref,
        cause: entry.cause,
        causeLabel: label,
        filled,
        segments,
        clockText,
        text: `Story point ${entry.storyPoint}: ${pressureName} - ${label}. ${clockText}.`,
      };
    });
}

// Play head Turn move line. Only shown and offscreen moves reveal their
// established text. Changed and superseded moves report their outcome with the
// pressure name and never show text. Deferred and missing moves stay pending
// and report only their delivery count.
export function turnMoveLine(
  move:
    | {
        pressureId: string;
        delivery?: number;
        outcome?: string;
        text?: string;
      }
    | null
    | undefined,
  pressures: readonly { id: string; name?: string }[],
): string | null {
  if (!move) return null;
  const pressureName = pressureDisplayName(move.pressureId, pressures);
  const text = typeof move.text === "string" ? move.text.trim() : "";
  if (move.outcome === "shown" || move.outcome === "offscreen") {
    if (text.length > 0) {
      if (move.outcome === "offscreen") return `Offscreen: ${text} (${pressureName})`;
      return `World move (${pressureName}): ${text}`;
    }
    return move.outcome === "offscreen" ? `Offscreen (${pressureName})` : `World move (${pressureName})`;
  }
  if (move.outcome === "superseded") return `World move superseded (${pressureName})`;
  const delivery = move.delivery === 2 ? 2 : 1;
  return `A world move is pending (delivery ${delivery} of 2)`;
}

export const CORRECTION_RECORD_KINDS = ["npc", "quest", "pressure", "fact", "scene"] as const;
export type CorrectionRecordKind = (typeof CORRECTION_RECORD_KINDS)[number];

export type CorrectionControl = "text" | "textarea" | "select" | "list";
export type CorrectionOptionSource =
  | "questStatus"
  | "pressureStatus"
  | "factStatus"
  | "factKind"
  | "giver"
  | "pressureId"
  | "yesNo"
  | "timePart";

export function sceneTimeLabel(time: WorldTime): string {
  return formatWorldTime(time);
}

export function dueTimeLabel(time: WorldTime): string {
  return `day ${time.day}, ${time.part}`;
}

// One public World tab line for up to three open, unshown due records,
// soonest first. Callers pass public snapshot records only.
export function worldDueLine(snapshot: {
  facts: readonly DueFactLike[];
  quests: readonly DueQuestLike[];
}): string | null {
  const items = openDueRecords(snapshot);
  if (items.length === 0) return null;
  const shown = items.slice(0, 3).map((item) => `${item.text} (${dueTimeLabel(item.due)})`);
  return `Due: ${shown.join("; ")}`;
}

// One public World tab story line. An ended story never shows chapter k+1 of k.
export function worldStoryLine(
  snapshot:
    | {
        story?: {
          number?: number;
          chapter?: number;
          chapters?: number;
          ended?: boolean;
        } | null;
      }
    | null
    | undefined,
): string | null {
  const story = snapshot?.story;
  if (!story) return null;
  const number = story.number;
  const chapter = story.chapter;
  const chapters = story.chapters;
  if (
    !Number.isInteger(number) ||
    !Number.isInteger(chapter) ||
    !Number.isInteger(chapters) ||
    (number as number) < 1 ||
    (chapter as number) < 1 ||
    (chapters as number) < 2
  ) {
    return null;
  }
  if (story.ended === true) {
    return `Story ${number} complete. Your next action starts a new story.`;
  }
  return `Story ${number} · Chapter ${Math.min(chapter as number, chapters as number)} of ${chapters}`;
}

const CARRYING_CLOSERS = "\"')]}\u2019\u201d\u00bb";

function stripCarryingSentenceEnd(text: string): string {
  let value = text.trimEnd();
  for (;;) {
    if (value.length === 0) return value;
    const last = value[value.length - 1];
    if (last === "." || last === "!" || last === "?") {
      value = value.slice(0, -1).trimEnd();
      continue;
    }
    let closerStart = value.length;
    while (closerStart > 0 && CARRYING_CLOSERS.includes(value[closerStart - 1] ?? "")) {
      closerStart -= 1;
    }
    if (closerStart === value.length) return value;
    const beforeCloser = value[closerStart - 1];
    if (beforeCloser === "." || beforeCloser === "!" || beforeCloser === "?") {
      value = (value.slice(0, closerStart - 1) + value.slice(closerStart)).trimEnd();
      continue;
    }
    return value;
  }
}

// The World tab joins items with sentence punctuation removed. Prompts keep the
// core carryingLine text unchanged.
export function carryingSummary(facts: readonly CarryingFactLike[]): string {
  const items = carryingItems(facts).map((item) => {
    const stripped = stripCarryingSentenceEnd(item);
    return stripped.length > 0 ? stripped : item.trim();
  });
  return items.length > 0 ? items.join("; ") : "nothing";
}

export interface StoryPlanCastEntryLike {
  name: string;
  reason: string;
  npcId?: string;
}

// The GM Story plan card shows each cast entry as name — reason with the link
// id when the thread has one. Prompts keep their own core cast line.
export function storyPlanCastLine(cast: readonly StoryPlanCastEntryLike[] | undefined): string | null {
  if (!cast || cast.length === 0) return null;
  const entries = cast.map((entry) => {
    const tag = entry.npcId !== undefined ? ` [${entry.npcId}]` : "";
    return `${entry.name} — ${entry.reason}${tag}`;
  });
  return `Cast: ${entries.join("; ")}`;
}

// inPlay marks a thread the story has started with a beat, a push, or
// progress. A fresh main thread is not started yet while Main vacant is no.
export function storyPlanThreadStartedLabel(inPlay: boolean): string {
  return inPlay ? "started" : "not started yet";
}

export function playerCarryingLine(facts: readonly CarryingFactLike[]): string {
  return `Carrying: ${carryingSummary(facts)}`;
}

export function playerTraitsLine(traits: CampaignTraits | null): string {
  return traitsLineText(traits);
}

export interface SettingsTraitsPatch {
  expectedRevision: number;
  traits: CampaignTraits | null;
}

export interface SettingsTraitsFormState {
  strengths: string;
  weakness: string;
  syncedStrengths: string;
  syncedWeakness: string;
}

export function traitsToSettingsInput(traits: CampaignTraits | null): {
  strengths: string;
  weakness: string;
} {
  if (traits === null) return { strengths: "", weakness: "" };
  return { strengths: traits.strengths.join(", "), weakness: traits.weakness ?? "" };
}

export function settingsTraitsFormFromStored(traits: CampaignTraits | null): SettingsTraitsFormState {
  const stored = traitsToSettingsInput(traits);
  return {
    strengths: stored.strengths,
    weakness: stored.weakness,
    syncedStrengths: stored.strengths,
    syncedWeakness: stored.weakness,
  };
}

export function settingsTraitsFormEdit(
  state: SettingsTraitsFormState,
  field: "strengths" | "weakness",
  value: string,
): SettingsTraitsFormState {
  return field === "strengths" ? { ...state, strengths: value } : { ...state, weakness: value };
}

export function settingsTraitsFormSync(
  state: SettingsTraitsFormState,
  traits: CampaignTraits | null,
): SettingsTraitsFormState {
  const stored = traitsToSettingsInput(traits);
  const strengths = state.strengths === state.syncedStrengths ? stored.strengths : state.strengths;
  const weakness = state.weakness === state.syncedWeakness ? stored.weakness : state.weakness;
  if (
    strengths === state.strengths &&
    weakness === state.weakness &&
    stored.strengths === state.syncedStrengths &&
    stored.weakness === state.syncedWeakness
  ) {
    return state;
  }
  return {
    strengths,
    weakness,
    syncedStrengths: stored.strengths,
    syncedWeakness: stored.weakness,
  };
}

export function parseSettingsTraitsInput(strengthsText: string, weaknessText: string): CampaignTraits | null {
  const strengths = strengthsText
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  const weakness = weaknessText.trim();
  if (strengths.length === 0 && weakness.length === 0) return null;
  return { strengths, weakness: weakness.length > 0 ? weakness : null };
}

export function buildSettingsTraitsPatch(
  stored: { traits?: CampaignTraits | null },
  strengthsText: string,
  weaknessText: string,
  expectedRevision: number,
): SettingsTraitsPatch | null {
  const current = stored.traits ?? null;
  const next = parseSettingsTraitsInput(strengthsText, weaknessText);
  const same =
    current === next ||
    (current !== null &&
      next !== null &&
      current.weakness === next.weakness &&
      current.strengths.length === next.strengths.length &&
      current.strengths.every((label, index) => label === next.strengths[index]));
  if (same) return null;
  return { expectedRevision, traits: next };
}

export function correctionTimePartOptions(): Array<{ value: string; label: string }> {
  return TIME_PARTS.map((part) => ({
    value: part,
    label: part.charAt(0).toUpperCase() + part.slice(1),
  }));
}

export interface CorrectionFieldDescriptor {
  field: string;
  label: string;
  control: CorrectionControl;
  optional?: boolean;
  plan?: boolean;
  maxLength?: number;
  rows?: number;
  optionSource?: CorrectionOptionSource;
}

const NPC_CORRECTION_FIELDS: readonly CorrectionFieldDescriptor[] = [
  { field: "name", label: "Name", control: "text", maxLength: NPC_TEXT_LIMITS.name },
  {
    field: "knownToPlayer",
    label: "Player knows the name",
    control: "select",
    optionSource: "yesNo",
  },
  { field: "role", label: "Role", control: "text", optional: true, maxLength: NPC_TEXT_LIMITS.role },
  {
    field: "summary",
    label: "Summary",
    control: "textarea",
    optional: true,
    rows: 3,
    maxLength: NPC_TEXT_LIMITS.summary,
  },
  {
    field: "appearance",
    label: "Appearance",
    control: "textarea",
    optional: true,
    rows: 3,
    maxLength: NPC_TEXT_LIMITS.appearance,
  },
  {
    field: "speech",
    label: "Speech",
    control: "textarea",
    optional: true,
    rows: 2,
    maxLength: NPC_TEXT_LIMITS.speech,
  },
  { field: "status", label: "Status", control: "text", maxLength: NPC_TEXT_LIMITS.status },
  {
    field: "want",
    label: "Want",
    control: "textarea",
    optional: true,
    plan: true,
    rows: 2,
    maxLength: NPC_TEXT_LIMITS.want,
  },
  {
    field: "nextAction",
    label: "Next action",
    control: "textarea",
    optional: true,
    plan: true,
    rows: 2,
    maxLength: NPC_TEXT_LIMITS.nextAction,
  },
  {
    field: "knows",
    label: "Known facts (one per line; at most 8 items, 120 characters each; clear to empty)",
    control: "textarea",
    optional: true,
    plan: true,
    rows: 3,
  },
];

const QUEST_CORRECTION_FIELDS: readonly CorrectionFieldDescriptor[] = [
  { field: "title", label: "Title", control: "text", maxLength: QUEST_TEXT_LIMITS.title },
  {
    field: "objective",
    label: "Objective",
    control: "textarea",
    rows: 3,
    maxLength: QUEST_TEXT_LIMITS.objective,
  },
  {
    field: "stakes",
    label: "Stakes",
    control: "textarea",
    optional: true,
    rows: 2,
    maxLength: QUEST_TEXT_LIMITS.stakes,
  },
  {
    field: "status",
    label: "Status",
    control: "select",
    optionSource: "questStatus",
  },
  { field: "giver", label: "Giver", control: "select", optional: true, optionSource: "giver" },
  { field: "involved", label: "Involved NPC IDs (comma separated)", control: "list" },
  {
    field: "pressureId",
    label: "Linked pressure",
    control: "select",
    optional: true,
    plan: true,
    optionSource: "pressureId",
  },
  { field: "dueDay", label: "Due day (optional)", control: "text", optional: true, maxLength: 4 },
  {
    field: "duePart",
    label: "Due part (choose None to clear)",
    control: "select",
    optional: true,
    optionSource: "timePart",
  },
];

const PRESSURE_CORRECTION_FIELDS: readonly CorrectionFieldDescriptor[] = [
  { field: "name", label: "Name", control: "text", maxLength: PROBE_LIMITS.nameMax },
  { field: "sign", label: "Sign", control: "text", maxLength: PROBE_LIMITS.signMax },
  {
    field: "status",
    label: "Status",
    control: "select",
    optionSource: "pressureStatus",
  },
  {
    field: "goal",
    label: "Goal",
    control: "textarea",
    plan: true,
    rows: 2,
    maxLength: PROBE_LIMITS.goalMax,
  },
  {
    field: "consequence",
    label: "Consequence",
    control: "textarea",
    plan: true,
    rows: 2,
    maxLength: PROBE_LIMITS.consequenceMax,
  },
];

const FACT_CORRECTION_FIELDS: readonly CorrectionFieldDescriptor[] = [
  { field: "text", label: "Text", control: "textarea", rows: 2, maxLength: PROBE_LIMITS.factTextMax },
  {
    field: "kind",
    label: "Kind",
    control: "select",
    optional: true,
    optionSource: "factKind",
  },
  {
    field: "status",
    label: "Status",
    control: "select",
    optionSource: "factStatus",
  },
  { field: "dueDay", label: "Due day (optional)", control: "text", optional: true, maxLength: 4 },
  {
    field: "duePart",
    label: "Due part (choose None to clear)",
    control: "select",
    optional: true,
    optionSource: "timePart",
  },
];

const SCENE_CORRECTION_FIELDS: readonly CorrectionFieldDescriptor[] = [
  {
    field: "location",
    label: "Location",
    control: "text",
    maxLength: PROBE_LIMITS.sceneLocationMax,
  },
  {
    field: "presentIds",
    label: "Present IDs (comma separated, include player for the player)",
    control: "list",
  },
  { field: "day", label: "Day", control: "text", maxLength: 4 },
  {
    field: "part",
    label: "Part",
    control: "select",
    optionSource: "timePart",
  },
];

const CORRECTION_FIELD_TABLE: Readonly<Record<CorrectionRecordKind, readonly CorrectionFieldDescriptor[]>> =
  Object.freeze({
    npc: NPC_CORRECTION_FIELDS,
    quest: QUEST_CORRECTION_FIELDS,
    pressure: PRESSURE_CORRECTION_FIELDS,
    fact: FACT_CORRECTION_FIELDS,
    scene: SCENE_CORRECTION_FIELDS,
  });

export function correctionFields(
  kind: CorrectionRecordKind,
  options: { showPlans?: boolean } = {},
): CorrectionFieldDescriptor[] {
  const showPlans = options.showPlans === true;
  return CORRECTION_FIELD_TABLE[kind]
    .filter((descriptor) => showPlans || descriptor.plan !== true)
    .map((descriptor) => ({ ...descriptor }));
}

export function correctionStatusOptions(kind: CorrectionRecordKind, currentStatus: string): string[] {
  const options: string[] = [];
  const add = (value: string) => {
    if (!options.includes(value)) options.push(value);
  };
  if (kind === "quest") {
    add(currentStatus);
    const allowed = QUEST_STATUS_TRANSITIONS[currentStatus as keyof typeof QUEST_STATUS_TRANSITIONS];
    if (allowed) for (const value of allowed) add(value);
    return options;
  }
  if (kind === "pressure") {
    add(currentStatus);
    const allowed = PRESSURE_STATUS_TRANSITIONS[currentStatus as keyof typeof PRESSURE_STATUS_TRANSITIONS];
    if (allowed) for (const value of allowed) add(value);
    return options;
  }
  if (kind === "fact") {
    if (currentStatus === "active") return ["active", "closed"];
    if (currentStatus === "closed") return ["closed"];
    return [currentStatus];
  }
  return [currentStatus];
}

export function correctionFactKindOptions(): Array<{ value: string; label: string }> {
  return [
    { value: "", label: "None" },
    ...FACT_KINDS.map((kind) => ({ value: kind as string, label: kind })),
  ];
}

export interface CorrectionDraft {
  headTurnId: string;
  headRequestId: string;
  kind: CorrectionRecordKind;
  id: string;
  values: Record<string, string>;
}

export function correctionDraftKey(headTurnId: string, kind: CorrectionRecordKind, id: string): string {
  return `${headTurnId}|${kind}|${id}`;
}

export function getCorrectionDraft(
  drafts: Record<string, CorrectionDraft>,
  headTurnId: string,
  kind: CorrectionRecordKind,
  id: string,
): CorrectionDraft | null {
  const key = correctionDraftKey(headTurnId, kind, id);
  const draft = drafts[key];
  if (!draft) return null;
  if (draft.headTurnId !== headTurnId || draft.kind !== kind || draft.id !== id) return null;
  return draft;
}

export function correctionPlanFields(kind: CorrectionRecordKind): string[] {
  return CORRECTION_FIELD_TABLE[kind]
    .filter((descriptor) => descriptor.plan === true)
    .map((descriptor) => descriptor.field);
}

// Records one field change. A draft stores only the fields that differ from the
// base values, so a value the user never touched is never stored. Returns null
// when no field differs, which removes the draft.
export function applyCorrectionFieldChange(
  previous: CorrectionDraft | null,
  target: { headTurnId: string; headRequestId: string; kind: CorrectionRecordKind; id: string },
  baseValues: Record<string, string>,
  field: string,
  value: string,
): CorrectionDraft | null {
  const values: Record<string, string> = previous ? { ...previous.values } : {};
  if (value === (baseValues[field] ?? "")) {
    delete values[field];
  } else {
    values[field] = value;
  }
  if (Object.keys(values).length === 0) return null;
  return {
    headTurnId: target.headTurnId,
    headRequestId: previous ? previous.headRequestId : target.headRequestId,
    kind: target.kind,
    id: target.id,
    values,
  };
}

// Drops plan fields from a draft. The draft stays, possibly with no values, so a
// stale notice is still shown after its plan edits are gone.
export function withoutPlanFields(draft: CorrectionDraft): CorrectionDraft {
  const plan = new Set(correctionPlanFields(draft.kind));
  const values: Record<string, string> = {};
  for (const [field, value] of Object.entries(draft.values)) {
    if (!plan.has(field)) values[field] = value;
  }
  return { ...draft, values };
}

// Plan edits are kept in the draft but cannot be saved until plans are shown,
// so the user can see what would be dropped.
export function correctionSaveBlockReason(
  kind: CorrectionRecordKind,
  draft: CorrectionDraft | null,
  showPlans: boolean,
): string | null {
  if (showPlans || !draft) return null;
  const plan = correctionPlanFields(kind);
  const hasPlanEdit = Object.keys(draft.values).some((field) => plan.includes(field));
  return hasPlanEdit ? "Turn on GM notes to review plan edits before saving." : null;
}

export interface CorrectionDraftRow {
  field: string;
  label: string;
  value: string;
}

// Rows for a stale draft. Plan rows appear only while plans are visible.
export function staleDraftRows(
  kind: CorrectionRecordKind,
  draft: CorrectionDraft,
  showPlans: boolean,
): CorrectionDraftRow[] {
  return correctionFields(kind, { showPlans })
    .filter((descriptor) => Object.prototype.hasOwnProperty.call(draft.values, descriptor.field))
    .map((descriptor) => {
      const value = draft.values[descriptor.field] ?? "";
      const shown =
        descriptor.optionSource === "yesNo"
          ? value === "true"
            ? "Yes"
            : value === "false"
              ? "No"
              : value
          : value;
      return { field: descriptor.field, label: descriptor.label, value: shown === "" ? "(empty)" : shown };
    });
}

// A job is foreign when it belongs to another request than the one this tab
// stored. Its ids must never be written into this tab's stored request.
export function isForeignJob(storedRequestId: string | null, jobRequestId: string | null): boolean {
  return storedRequestId !== null && jobRequestId !== null && storedRequestId !== jobRequestId;
}

function isCorrectionKind(value: unknown): value is CorrectionRecordKind {
  return typeof value === "string" && (CORRECTION_RECORD_KINDS as readonly string[]).includes(value);
}

export function parseCorrectionDrafts(raw: string | null): Record<string, CorrectionDraft> {
  const result: Record<string, CorrectionDraft> = {};
  if (!raw) return result;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return result;
  }
  if (!isRecord(parsed)) return result;
  for (const entry of Object.values(parsed)) {
    if (!isRecord(entry)) continue;
    if (typeof entry.headTurnId !== "string" || entry.headTurnId.length === 0) continue;
    if (typeof entry.headRequestId !== "string" || entry.headRequestId.length === 0) continue;
    if (!isCorrectionKind(entry.kind)) continue;
    if (typeof entry.id !== "string") continue;
    if (!isRecord(entry.values)) continue;
    const values: Record<string, string> = {};
    let valid = true;
    for (const [field, value] of Object.entries(entry.values)) {
      if (typeof value !== "string") {
        valid = false;
        break;
      }
      values[field] = value;
    }
    if (!valid) continue;
    const kind = entry.kind;
    const id = entry.id;
    const key = correctionDraftKey(entry.headTurnId, kind, id);
    result[key] = {
      headTurnId: entry.headTurnId,
      headRequestId: entry.headRequestId,
      kind,
      id,
      values,
    };
  }
  return result;
}

export function serializeCorrectionDrafts(drafts: Record<string, CorrectionDraft>): string {
  const clean: Record<string, CorrectionDraft> = {};
  for (const draft of Object.values(drafts)) {
    const key = correctionDraftKey(draft.headTurnId, draft.kind, draft.id);
    clean[key] = draft;
  }
  return JSON.stringify(clean);
}

export function parseCorrectionIdList(value: string): string[] {
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export function parseKnowsLines(value: string): string[] {
  return value
    .split(/\r?\n/u)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

// Builds one correction edit from the base snapshot values and the draft text
// values. Unchanged fields are omitted. Clearing an optional field sends null.
// Returns null when no field changed, so the caller sends no request.
export function buildCorrectionEdit(
  kind: CorrectionRecordKind,
  id: string,
  baseValues: Record<string, string>,
  draftValues: Record<string, string>,
  options: { showPlans?: boolean } = {},
): CorrectionEdit | null {
  const fields = correctionFields(kind, { showPlans: options.showPlans === true });
  const changes: Record<string, unknown> = {};
  for (const descriptor of fields) {
    const field = descriptor.field;
    if (kind !== "scene" && (field === "dueDay" || field === "duePart")) continue;
    const base = baseValues[field] ?? "";
    const rawDraft = draftValues[field];
    const draft = rawDraft === undefined ? base : rawDraft;
    if (descriptor.control === "list") {
      const baseList = parseCorrectionIdList(base);
      const draftList = parseCorrectionIdList(draft);
      if (!sameList(baseList, draftList)) changes[field] = draftList;
      continue;
    }
    if (kind === "npc" && field === "knows") {
      const baseList = parseKnowsLines(base);
      const draftList = parseKnowsLines(draft);
      if (!sameList(baseList, draftList)) {
        changes[field] = draftList.length > 0 ? draftList : null;
      }
      continue;
    }
    if (descriptor.control === "select" && descriptor.optional === true) {
      if (draft === base) continue;
      if (draft.trim() === "") {
        if (base !== "") changes[field] = null;
        continue;
      }
      changes[field] = draft;
      continue;
    }
    if (descriptor.control === "select") {
      if (draft !== base) {
        changes[field] = descriptor.optionSource === "yesNo" ? draft === "true" : draft;
      }
      continue;
    }
    if (draft === base) continue;
    if (descriptor.optional === true) {
      if (draft.trim() === "") {
        if (base !== "") changes[field] = null;
        continue;
      }
      changes[field] = draft;
      continue;
    }
    if (kind === "scene" && field === "day") {
      const trimmed = draft.trim();
      changes[field] = /^\d+$/u.test(trimmed) ? Number(trimmed) : draft;
      continue;
    }
    changes[field] = draft;
  }
  if (kind === "fact" || kind === "quest") {
    const baseDay = (baseValues.dueDay ?? "").trim();
    const basePart = baseValues.duePart ?? "";
    const draftDay = (draftValues.dueDay ?? baseDay).trim();
    const draftPart = draftValues.duePart ?? basePart;
    if (draftDay !== baseDay || draftPart !== basePart) {
      if (draftPart === "") {
        if (baseDay !== "" || basePart !== "") changes.due = null;
      } else {
        changes.due = {
          day: /^\d+$/u.test(draftDay) ? Number(draftDay) : draftDay,
          part: draftPart,
        };
      }
    }
  }
  if (Object.keys(changes).length === 0) return null;
  if (kind === "scene") return { kind: "scene", changes } as unknown as CorrectionEdit;
  return { kind, id, changes } as unknown as CorrectionEdit;
}

export interface PendingCorrectionSave {
  requestId: string;
  payloadKey: string;
}

export function nextCorrectionRequestId(
  pending: PendingCorrectionSave | null,
  payloadKey: string,
  createId: () => string,
): { requestId: string; pending: PendingCorrectionSave; reused: boolean } {
  if (pending && pending.payloadKey === payloadKey && isValidRequestId(pending.requestId)) {
    return { requestId: pending.requestId, pending, reused: true };
  }
  const requestId = createId();
  if (!isValidRequestId(requestId)) throw new Error("A secure random source is not available.");
  return { requestId, pending: { requestId, payloadKey }, reused: false };
}

export function correctionRecordKey(kind: CorrectionRecordKind, id: string): string {
  return `${kind}:${id}`;
}

export function correctionRecordTestId(kind: CorrectionRecordKind, id: string): string {
  if (kind === "scene") return "scene";
  return id.replace(/:/gu, "-");
}

export interface CampaignRowAction {
  label: "Resume setup" | "Continue" | "Start the opening again";
  screen: "setup" | "play";
}

export const OPENING_FAILURE_PREFIX = "The opening did not finish: ";

export function openingFailureNotice(failure: { message?: unknown } | null | undefined): string | null {
  if (!failure || typeof failure !== "object") return null;
  const message = typeof failure.message === "string" ? failure.message.trim() : "";
  if (message.length === 0) return null;
  return `${OPENING_FAILURE_PREFIX}${clipText(message, 300)}`;
}

export function campaignRowAction(
  state: string,
  openingFailure?: { message?: unknown } | null,
): CampaignRowAction | null {
  if (state === "draft") {
    return openingFailureNotice(openingFailure) !== null
      ? { label: "Start the opening again", screen: "setup" }
      : { label: "Resume setup", screen: "setup" };
  }
  if (state === "active" || state === "running") return { label: "Continue", screen: "play" };
  return null;
}

const FIELD_LABELS: Record<string, string> = {
  title: "Campaign title",
  premise: "Premise",
  tone: "Tone",
  writingDirections: "Writing directions (optional)",
  playerName: "Character name",
  playerDescription: "Character description",
  contentBoundaries: "Content ratings / boundaries",
  narratorConnectionId: "Narrator connection",
  recordsConnectionId: "Records connection",
  planConnectionId: "Planning connection",
  expectedRevision: "Revision",
  id: "Campaign ID",
  campaignId: "Campaign",
  requestId: "Request",
  expectedHeadRequestId: "Expected head request",
  turnId: "Turn",
  changes: "Changes",
  "": "Request",
};

function fieldLabel(path: string): string {
  if (Object.prototype.hasOwnProperty.call(FIELD_LABELS, path)) return FIELD_LABELS[path] ?? "Value";
  const last = path.split(".").pop() ?? path;
  if (last && Object.prototype.hasOwnProperty.call(FIELD_LABELS, last)) {
    return FIELD_LABELS[last] ?? "Value";
  }
  const cleaned = clipText(path.replace(/\[\d+\]/gu, "").replace(/\./gu, " "), 60);
  return cleaned || "Value";
}

export function formatIssue(issue: ServerIssue): string {
  const label = fieldLabel(issue.path);
  const code = issue.code;
  if (code === "changes.empty") return "Change at least one field before saving.";
  if (code === "invalid_input") return `${label} is not valid.`;
  if (code === "unknown_key") return `Unknown field: ${clipText(issue.path || label, 60)}.`;
  if (code.endsWith(".required") || code === "required") return `${label} is required.`;
  if (code.endsWith(".too_long")) return `${label} is too long.`;
  if (code.endsWith(".type") || code === "type") return `${label} must have the right type.`;
  if (code.endsWith(".invalid") || code === "invalid") return `${label} is not valid.`;
  return `${label} is not valid (${clipText(code, 60)}).`;
}

export function formatUpdatedAt(iso: string, locale = "en"): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown";
  try {
    return new Intl.DateTimeFormat(locale || "en", { dateStyle: "medium", timeStyle: "short" }).format(date);
  } catch {
    return date.toISOString();
  }
}

export function turnKindLabel(kind: string): string {
  if (kind === "opening") return "Opening";
  if (kind === "act") return "Act";
  if (kind === "correction") return "Correction";
  if (kind === "roll") return "Roll";
  if (kind === "back_off") return "Back off";
  return kind;
}

export interface GmTimingSource {
  requestedAt?: unknown;
  startedAt?: unknown;
  proseReadyAt?: unknown;
}

export interface GmTimingDisplay {
  requestedAt: string;
  startedAt: string;
  proseReadyAt: string;
  createdAt: string;
  timeToStart: string | null;
  timeToProse: string | null;
  timeToSettle: string | null;
}

const GM_NOT_RECORDED = "Not recorded";

function gmTimestampText(value: unknown): string {
  return typeof value === "string" && value.trim().length > 0 ? value : GM_NOT_RECORDED;
}

function gmDurationText(start: unknown, end: unknown): string | null {
  if (typeof start !== "string" || typeof end !== "string") return null;
  const startMs = Date.parse(start);
  const endMs = Date.parse(end);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return null;
  return formatElapsedTime(endMs - startMs);
}

// GM timing block. The timestamps come from the server clock. Durations are
// shown only when both timestamps parse and stay in order.
export function gmTimingDisplay(
  timing: GmTimingSource | null | undefined,
  createdAt: unknown,
): GmTimingDisplay {
  const source = timing && typeof timing === "object" ? timing : {};
  return {
    requestedAt: gmTimestampText(source.requestedAt),
    startedAt: gmTimestampText(source.startedAt),
    proseReadyAt: gmTimestampText(source.proseReadyAt),
    createdAt: gmTimestampText(createdAt),
    timeToStart: gmDurationText(source.requestedAt, source.startedAt),
    timeToProse: gmDurationText(source.requestedAt, source.proseReadyAt),
    timeToSettle: gmDurationText(source.requestedAt, createdAt),
  };
}

export interface GmModelSource {
  modelName?: unknown;
  providerImplementation?: unknown;
  usage?: {
    promptTokens?: unknown;
    outputTokens?: unknown;
    reasoningTokens?: unknown;
  } | null;
  latencyMs?: unknown;
  finishReason?: unknown;
  repairAttempted?: unknown;
  repairSucceeded?: unknown;
  promptCharacters?: unknown;
  promptTokenBudget?: unknown;
  promptCuts?: unknown;
  rawOutputs?: unknown;
}

export interface GmModelDisplay {
  modelName: string;
  providerImplementation: string | null;
  latencyText: string;
  charactersText: string;
  tokenBudgetText: string;
  cutsText: string;
  providerPromptTokensText: string;
  outputTokensText: string;
  tokensText: string;
  finishReason: string | null;
  repairText: string | null;
}

function gmNonNegativeInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

// Prompt size text. The character and token values stay separate and are never added together.
export function formatPromptCharacters(value: unknown): string {
  const characters = gmNonNegativeInteger(value);
  if (characters === null) return "not reported";
  return `${characters} characters (UTF-16 units; about ${Math.ceil(characters / 4)} tokens)`;
}

export function formatPromptTokenBudget(value: unknown): string {
  const budget = gmNonNegativeInteger(value);
  if (budget === null) return "not reported";
  return `${budget} tokens`;
}

const GM_PROMPT_CUTS_MAX = 24;
const GM_PROMPT_CUT_LENGTH_MAX = 60;

export function formatPromptCuts(value: unknown): string {
  if (!Array.isArray(value)) return "not reported";
  const cuts: string[] = [];
  for (const entry of value) {
    if (cuts.length >= GM_PROMPT_CUTS_MAX) break;
    if (typeof entry !== "string" || entry.length === 0) continue;
    cuts.push(entry.slice(0, GM_PROMPT_CUT_LENGTH_MAX));
  }
  return cuts.length > 0 ? cuts.join(", ") : "none";
}

// Explicit allow-list for the GM model metrics. Unknown fields are ignored.
export function gmModelDisplay(model: GmModelSource | null | undefined): GmModelDisplay | null {
  if (!model || typeof model !== "object") return null;
  const usage = model.usage && typeof model.usage === "object" ? model.usage : null;
  const tokenText = (value: unknown): string => {
    const token = gmNonNegativeInteger(value);
    return token === null ? "not reported" : String(token);
  };
  const latency = gmNonNegativeInteger(model.latencyMs);
  const modelName =
    typeof model.modelName === "string" && model.modelName.trim().length > 0
      ? model.modelName
      : "Unknown model";
  const provider =
    typeof model.providerImplementation === "string" && model.providerImplementation.trim().length > 0
      ? model.providerImplementation
      : null;
  const finishReason =
    typeof model.finishReason === "string" && model.finishReason.trim().length > 0
      ? model.finishReason
      : null;
  const repairText =
    model.repairAttempted === true
      ? model.repairSucceeded === true
        ? "Repair succeeded"
        : "Repair failed"
      : model.repairAttempted === false
        ? "No repair"
        : null;
  return {
    modelName,
    providerImplementation: provider,
    latencyText: latency === null ? "Not reported" : `${latency} ms`,
    charactersText: formatPromptCharacters(model.promptCharacters),
    tokenBudgetText: formatPromptTokenBudget(model.promptTokenBudget),
    cutsText: formatPromptCuts(model.promptCuts),
    providerPromptTokensText: tokenText(usage?.promptTokens),
    outputTokensText: `Output ${tokenText(usage?.outputTokens)}, reasoning ${tokenText(usage?.reasoningTokens)}`,
    tokensText: `Prompt ${tokenText(usage?.promptTokens)}, output ${tokenText(usage?.outputTokens)}, reasoning ${tokenText(usage?.reasoningTokens)}`,
    finishReason,
    repairText,
  };
}

export interface GmRawOutputEntryDisplay {
  label: string;
  text: string;
  truncated: boolean;
}

export const GM_RAW_OUTPUT_LABEL = "Raw model output";

// Explicit allow-list for collapsed GM raw model output entries. Text is
// bounded again for display, so stored or malformed data cannot grow this list.
export function gmRawOutputDisplay(
  source: { rawOutputs?: unknown } | null | undefined,
): GmRawOutputEntryDisplay[] {
  if (!source || typeof source !== "object" || !Array.isArray(source.rawOutputs)) return [];
  const entries: GmRawOutputEntryDisplay[] = [];
  for (const raw of source.rawOutputs) {
    if (entries.length >= 2) break;
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as { attempt?: unknown; text?: unknown; truncated?: unknown };
    if (typeof entry.text !== "string") continue;
    const label =
      entry.attempt === "first" ? "First attempt" : entry.attempt === "repair" ? "Repair attempt" : "Attempt";
    entries.push({
      label,
      text: truncateCodePoints(entry.text, RAW_OUTPUT_LIMITS.maxCodePoints),
      truncated: entry.truncated === true,
    });
  }
  return entries;
}

export const PITCH_HISTORY_FULL_NOTICE = "The pitch history is full. This version was not added.";
export const PITCH_HISTORY_FAILED_NOTICE = "This pitch version could not be added to the pitch history.";

// One muted notice line for a pitch job history outcome. Recorded and off show
// no notice.
export function pitchHistoryNotice(history: unknown): string | null {
  if (history === "full") return PITCH_HISTORY_FULL_NOTICE;
  if (history === "failed") return PITCH_HISTORY_FAILED_NOTICE;
  return null;
}

export interface PitchCompletionRevisionSource {
  baseRevision?: unknown;
  campaignRevision?: unknown;
}

export type PitchCompletionRevisionResult =
  | { action: "none" }
  | { action: "adopt"; revision: number }
  | { action: "conflict"; currentRevision: number | null };

// Adopts the campaign revision written by a recorded pitch history append when
// the client still holds the revision the job started from. Any other base
// revision means another tab saved during the job.
export function pitchCompletionRevision(
  clientRevision: number | null,
  view: PitchCompletionRevisionSource | null | undefined,
): PitchCompletionRevisionResult {
  const baseRevision =
    view && typeof view.baseRevision === "number" && Number.isInteger(view.baseRevision)
      ? view.baseRevision
      : null;
  const campaignRevision =
    view && typeof view.campaignRevision === "number" && Number.isInteger(view.campaignRevision)
      ? view.campaignRevision
      : null;
  if (baseRevision === null || campaignRevision === null) return { action: "none" };
  // The client revision can already include the job's own pitch-history append
  // when the job finished while this view was unmounted and the first load read
  // the bumped revision. The job's base and campaign revisions still come from
  // that one write, so an equal campaign revision is not a conflict.
  if (clientRevision !== null && (baseRevision === clientRevision || campaignRevision === clientRevision)) {
    return { action: "adopt", revision: campaignRevision };
  }
  return { action: "conflict", currentRevision: campaignRevision };
}

export interface PitchHistoryRowDisplay {
  version: number;
  atText: string;
  modelText: string;
  elapsedText: string;
  tokensText: string;
  notesText: string;
  pitch: string;
  rawOutputs: GmRawOutputEntryDisplay[];
  marksOpening: boolean;
}

// Shared pitch history rows, newest first. Version numbers are the stored
// position plus one, so a rewrite keeps its version when the list grows.
export function pitchHistoryRowDisplays(
  entries: unknown,
  openingPlan?: string | null,
): PitchHistoryRowDisplay[] {
  if (!Array.isArray(entries)) return [];
  const rows: PitchHistoryRowDisplay[] = [];
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const raw = entries[index];
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as {
      at?: unknown;
      notes?: unknown;
      pitch?: unknown;
      model?: GmModelSource | null;
    };
    const pitch = typeof entry.pitch === "string" ? entry.pitch : "";
    const notes = typeof entry.notes === "string" ? entry.notes : "";
    const model = gmModelDisplay(entry.model ?? null);
    const provider = model?.providerImplementation;
    rows.push({
      version: index + 1,
      atText: typeof entry.at === "string" && entry.at.length > 0 ? entry.at : GM_NOT_RECORDED,
      modelText: model ? (provider ? `${model.modelName} (${provider})` : model.modelName) : GM_NOT_RECORDED,
      elapsedText: model ? model.latencyText : GM_NOT_RECORDED,
      tokensText: model ? model.tokensText : GM_NOT_RECORDED,
      notesText: notes.trim().length > 0 ? notes : "First pitch",
      pitch,
      rawOutputs: gmRawOutputDisplay(entry.model ?? null),
      marksOpening:
        typeof openingPlan === "string" &&
        openingPlan.length > 0 &&
        pitch.length > 0 &&
        pitch === openingPlan,
    });
  }
  return rows;
}

export function checkDecisionStatusLabel(status: unknown): string {
  if (status === "check") return "Check called";
  if (status === "none") return "No check";
  if (status === "failed") return "Decision failed";
  if (status === "copied") return "Check copied";
  return typeof status === "string" && status.length > 0 ? status : GM_NOT_RECORDED;
}

export function recordsStatusLabel(status: unknown): string {
  if (status === "applied") return "Records updated";
  if (status === "failed") return "Records failed";
  return typeof status === "string" && status.length > 0 ? status : GM_NOT_RECORDED;
}

export function planCallStatusLabel(status: unknown): string {
  if (status === "created") return "Plan created";
  if (status === "copied") return "Plan copied";
  if (status === "replanned") return "Plan revised";
  if (status === "failed") return "Plan failed";
  return typeof status === "string" && status.length > 0 ? status : GM_NOT_RECORDED;
}

export function planCallTriggerLabel(trigger: unknown): string {
  if (trigger === "opening") return "Opening";
  if (trigger === "no_thread") return "No live threads";
  if (trigger === "cold") return "Cold thread";
  if (trigger === "chapter") return "Chapter Replan";
  return typeof trigger === "string" && trigger.length > 0 ? trigger : GM_NOT_RECORDED;
}

export interface VersionEntryInput {
  turnId: string;
  createdAt?: string | null;
}

export interface VersionLabelEntry {
  turnId: string;
  position: number;
  total: number;
  label: string;
  isSelected: boolean;
}

export function versionLabel(position: number, total: number): string {
  const safeTotal = Number.isFinite(total) ? Math.max(1, Math.floor(total)) : 1;
  const safePosition = Number.isFinite(position) ? Math.min(safeTotal, Math.max(1, Math.floor(position))) : 1;
  return `Version ${safePosition} of ${safeTotal}`;
}

// Orders versions oldest first by createdAt. If any timestamp is missing or
// invalid, keep the server's recorded order, which is insertion/commit order.
export function orderVersionEntries<T extends VersionEntryInput>(entries: readonly T[]): T[] {
  const timed = entries.map((entry) => {
    const value = entry.createdAt ? Date.parse(entry.createdAt) : Number.NaN;
    return Number.isFinite(value) ? value : null;
  });
  if (timed.some((value) => value === null)) return [...entries];
  const indexed = entries.map((entry, index) => ({ entry, index, time: timed[index] as number }));
  indexed.sort((left, right) => {
    if (left.time !== right.time) return left.time - right.time;
    return left.index - right.index;
  });
  return indexed.map((item) => item.entry);
}

export function versionEntries(
  versionTurnIds: readonly string[],
  createdAtById: Readonly<Record<string, string | null | undefined>>,
  selectedTurnId: string | null,
): VersionLabelEntry[] {
  const seen = new Set<string>();
  const entries: VersionEntryInput[] = [];
  for (const turnId of versionTurnIds) {
    if (typeof turnId !== "string" || turnId.length === 0 || seen.has(turnId)) continue;
    seen.add(turnId);
    const createdAt = createdAtById[turnId] ?? null;
    entries.push({ turnId, createdAt });
  }
  const ordered = orderVersionEntries(entries);
  const total = ordered.length;
  return ordered.map((entry, index) => ({
    turnId: entry.turnId,
    position: index + 1,
    total,
    label: versionLabel(index + 1, total),
    isSelected: selectedTurnId !== null && entry.turnId === selectedTurnId,
  }));
}

export function regenerateVisible(input: { kind: string | null; lost: boolean; loadable: boolean }): boolean {
  return input.kind !== null && input.kind !== "correction" && !input.lost && input.loadable;
}

export function regenerateAvailable(input: {
  kind: string | null;
  lost: boolean;
  loadable: boolean;
  busy: boolean;
}): boolean {
  return !input.busy && regenerateVisible(input);
}

export function branchAvailable(input: {
  turnId: string | null;
  headTurnId: string | null;
  lost: boolean;
  loadable: boolean;
  busy: boolean;
}): boolean {
  return (
    !input.busy &&
    input.loadable &&
    !input.lost &&
    typeof input.turnId === "string" &&
    input.turnId.length > 0 &&
    input.turnId !== input.headTurnId
  );
}

export function previousVersionAvailable(input: {
  selectedTurnId: string | null;
  headTurnId: string | null;
  headVersionTurnIds: readonly string[];
  busy: boolean;
}): boolean {
  if (input.busy || !input.selectedTurnId || input.selectedTurnId !== input.headTurnId) return false;
  if (!input.headVersionTurnIds.includes(input.selectedTurnId)) return false;
  return input.headVersionTurnIds.some((turnId) => turnId !== input.selectedTurnId);
}

export function headMoveControlAvailable(input: {
  busy: boolean;
  hasHeadRequestId?: boolean;
  allowNullExpectedHead?: boolean;
}): boolean {
  return !input.busy && (input.hasHeadRequestId !== false || input.allowNullExpectedHead === true);
}

export interface HeadKeyedOutcome {
  headRequestId: string | null;
}

export interface HistorySelectionInput {
  previousHeadTurnId: string | null;
  nextHeadTurnId: string | null;
  selectedTurnId: string | null;
  selectedExplicitly: boolean;
  selectableTurnIds: readonly string[];
  fallbackTurnId: string | null;
}

export interface HistorySelectionResult {
  selectedTurnId: string | null;
  selectedExplicitly: boolean;
}

export function nextHistorySelection(input: HistorySelectionInput): HistorySelectionResult {
  const selectable = new Set(input.selectableTurnIds);
  const headChanged = input.previousHeadTurnId !== input.nextHeadTurnId;
  let selected = input.selectedTurnId;
  let explicit = input.selectedExplicitly === true;
  if (headChanged && (selected === null || !explicit || selected === input.previousHeadTurnId)) {
    selected = input.nextHeadTurnId;
    explicit = false;
  }
  if (selected !== null && selectable.has(selected)) {
    return { selectedTurnId: selected, selectedExplicitly: explicit };
  }
  const fallback =
    input.fallbackTurnId !== null && selectable.has(input.fallbackTurnId) ? input.fallbackTurnId : null;
  return { selectedTurnId: fallback, selectedExplicitly: false };
}

// A regenerate outcome belongs to the head request id it was created against.
// Once a refresh shows a different head, the stale outcome is ignored so an
// old Retry can never rewind a newer head.
export function outcomeForHead<T extends HeadKeyedOutcome>(
  outcome: T | null,
  headRequestId: string | null,
): T | null {
  if (!outcome) return null;
  return outcome.headRequestId === headRequestId ? outcome : null;
}

export interface HeadMoveErrorDecision {
  title: string;
  message: string;
  refreshHead: boolean;
  refreshHistory: boolean;
}

export function decideHeadMoveError(error: MappedError): HeadMoveErrorDecision {
  if (error.kind === "head_conflict") {
    return {
      title: "The story moved",
      message: historyErrorMessage(error),
      refreshHead: true,
      refreshHistory: true,
    };
  }
  if (error.kind === "conflict") {
    return {
      title: "The campaign changed elsewhere",
      message: historyErrorMessage(error),
      refreshHead: true,
      refreshHistory: true,
    };
  }
  if (error.kind === "job_running") {
    return {
      title: "A turn is in progress",
      message: historyErrorMessage(error),
      refreshHead: false,
      refreshHistory: true,
    };
  }
  if (error.kind === "lines_full") {
    return {
      title: "Line limit reached",
      message: historyErrorMessage(error),
      refreshHead: false,
      refreshHistory: true,
    };
  }
  if (error.kind === "turn_lost" || error.kind === "not_found" || error.kind === "save_point_not_found") {
    return {
      title: "The head did not move",
      message: historyErrorMessage(error),
      refreshHead: true,
      refreshHistory: true,
    };
  }
  return {
    title: "The head did not move",
    message: historyErrorMessage(error),
    refreshHead: false,
    refreshHistory: false,
  };
}

export type SavePointNameCheck = { ok: true; name: string } | { ok: false; message: string };

export function normalizeSavePointName(value: unknown): SavePointNameCheck {
  if (typeof value !== "string") return { ok: false, message: "Enter a save point name." };
  const name = value.trim();
  if (name.length === 0) return { ok: false, message: "Enter a save point name." };
  if (name.length > CAMPAIGN_LIMITS.savePointNameMax) {
    return {
      ok: false,
      message: `Save point names can have at most ${CAMPAIGN_LIMITS.savePointNameMax} characters.`,
    };
  }
  return { ok: true, name };
}

// Save-point naming is a Campaign document edit, so it stays available while a
// model job runs. It only needs a valid name, an indexed turn, and room under
// the campaign save-point cap.
export function savePointAddAvailable(input: {
  name: string;
  turnId: string | null;
  lost: boolean;
  savePointCount: number;
}): boolean {
  if (!input.turnId || input.lost) return false;
  if (input.savePointCount >= CAMPAIGN_LIMITS.savePointsMax) return false;
  return normalizeSavePointName(input.name).ok;
}

export function savePointLoadAvailable(input: { busy: boolean; lost: boolean; missing: boolean }): boolean {
  return !input.busy && !input.lost && !input.missing;
}

export interface HistoryAvailabilityInput {
  busy: boolean;
  selectedTurnId: string | null;
  selectedKind: string | null;
  selectedLost: boolean;
  selectedLoadable: boolean;
  branchLoadable?: boolean;
  headTurnId: string | null;
  headRequestId?: string | null;
  headless?: boolean;
  headVersionTurnIds: readonly string[];
  savePointName: string;
  savePointTurnId: string | null;
  savePointTurnLost: boolean;
  savePointCount: number;
  savePointLoadLost?: boolean;
  savePointLoadMissing?: boolean;
}

export interface HistoryAvailability {
  regenerateVisible: boolean;
  regenerate: boolean;
  branch: boolean;
  previousVersion: boolean;
  headMove: boolean;
  savePointAdd: boolean;
  savePointLoad: boolean;
}

export function historyAvailability(input: HistoryAvailabilityInput): HistoryAvailability {
  const busy = input.busy === true;
  const headReady = input.headRequestId !== null;
  const headMoveReady =
    headReady || (input.headless === true && input.headTurnId === null && input.headRequestId === null);
  const branchLoadable = input.branchLoadable ?? input.selectedLoadable;
  const regenerateVisibleNow = regenerateVisible({
    kind: input.selectedKind,
    lost: input.selectedLost,
    loadable: input.selectedLoadable,
  });
  return {
    regenerateVisible: regenerateVisibleNow && headReady,
    regenerate: headReady && !busy && regenerateVisibleNow,
    branch:
      headMoveReady &&
      branchAvailable({
        turnId: input.selectedTurnId,
        headTurnId: input.headTurnId,
        lost: input.selectedLost,
        loadable: branchLoadable,
        busy,
      }),
    previousVersion:
      headReady &&
      previousVersionAvailable({
        selectedTurnId: input.selectedTurnId,
        headTurnId: input.headTurnId,
        headVersionTurnIds: input.headVersionTurnIds,
        busy,
      }),
    headMove: headMoveControlAvailable({ busy, hasHeadRequestId: headMoveReady }),
    savePointAdd: savePointAddAvailable({
      name: input.savePointName,
      turnId: input.savePointTurnId,
      lost: input.savePointTurnLost,
      savePointCount: input.savePointCount,
    }),
    savePointLoad:
      headMoveReady &&
      savePointLoadAvailable({
        busy,
        lost: input.savePointLoadLost === true,
        missing: input.savePointLoadMissing === true,
      }),
  };
}

export function historyErrorMessage(error: MappedError): string {
  const byKind: Partial<Record<MappedErrorKind, string>> = {
    job_running: "A turn is in progress. Wait for it to finish, then try again.",
    head_conflict: "The story moved. History and Play now show the current head.",
    regenerate_correction: "A correction turn cannot be regenerated.",
    regenerate_lost: "This turn was lost and cannot be regenerated.",
    regenerate_revealed:
      "A version of this turn already revealed its check result, so it cannot be regenerated.",
    not_in_version_group: "The turn is not another version of the current head.",
    turn_lost: "The turn was lost and cannot be opened.",
    turn_not_indexed: "The turn is not in campaign history.",
    save_point_not_found: "The save point no longer exists.",
    save_points_full: "A campaign can keep at most 100 save points.",
    lines_full:
      "This campaign already has the maximum of 32 lines. You can still read and switch between your existing lines, but a new line cannot be started.",
    conflict: "The campaign changed elsewhere. Reloaded the latest campaign. Try again.",
    request_mismatch: "This request was already used for a different action. Start again.",
    not_found: "The requested item was not found.",
  };
  return clipText(byKind[error.kind] ?? error.message);
}

export interface QuestGroups<T> {
  leads: T[];
  quests: T[];
}

// Offered quests are Leads. Every other quest stays in Quests.
export function groupQuestsByStatus<T extends { status: string }>(
  quests: readonly T[] | null | undefined,
): QuestGroups<T> {
  const leads: T[] = [];
  const rest: T[] = [];
  for (const quest of Array.isArray(quests) ? quests : []) {
    if (quest?.status === "offered") leads.push(quest);
    else rest.push(quest);
  }
  return { leads, quests: rest };
}

export { playerQuestStatusLabel };

export const SETUP_STAGES = ["guided", "edit", "review"] as const;
export type SetupStage = (typeof SETUP_STAGES)[number];

export interface PitchProposalData {
  pitch: PitchParts;
  rendered: string;
  warnings: string[];
}

export interface PitchAttemptInput {
  previousPitch: string | null;
  feedback: string;
}

export interface GuidedProposalData {
  proposal: GuidedProposal;
  warnings: string[];
}

export type PitchDraftOrigin = "player" | "saved" | "unknown";

export interface PitchDraftLabel {
  kind: "player" | "saved";
  testId: string;
  text: string;
}

function parsePitchDraftOrigin(value: unknown): PitchDraftOrigin {
  if (value === "player" || value === "saved") return value;
  return "unknown";
}

// A generated pitch saved without starting and a server-loaded pitch with no
// session marker use neutral wording. Only text entered by the player is
// marked player-authored.
export function pitchDraftLabel(origin: PitchDraftOrigin): PitchDraftLabel {
  if (origin === "player") {
    return {
      kind: "player",
      testId: "setup-pitch-authored",
      text: "Player-authored pitch. Tavola uses this text as written and starts the opening without a Pitch call.",
    };
  }
  return {
    kind: "saved",
    testId: "setup-pitch-saved",
    text: "Saved Story pitch. Tavola uses this text as written and starts the opening without a Pitch call.",
  };
}

export type PitchErrorPlacement = "none" | "edit" | "review";

// One pitch error surface only. Review shows Review, and Edit setup and Guided
// setup show the same error in the setup form.
export function pitchErrorPlacement(stage: SetupStage, hasPitchError: boolean): PitchErrorPlacement {
  if (!hasPitchError) return "none";
  return stage === "review" ? "review" : "edit";
}

export interface SetupScratch {
  stage: SetupStage;
  request: string;
  guidedFeedback: string;
  proposal: GuidedProposal | null;
  proposalWarnings: string[];
  selection: GuidedSelection | null;
  answers: string[];
  pitchDraft: string;
  pitchOrigin: PitchDraftOrigin;
  pitchFeedback: string;
  pitchProposal: PitchProposalData | null;
  pitchStale: boolean;
  guidedJobId: string | null;
  guidedJobMode: "propose" | "refine" | null;
  pitchJobId: string | null;
  pitchAttempt: PitchAttemptInput | null;
}

export function initialSetupScratch(): SetupScratch {
  return {
    stage: "edit",
    request: "",
    guidedFeedback: "",
    proposal: null,
    proposalWarnings: [],
    selection: null,
    answers: [],
    pitchDraft: "",
    pitchOrigin: "unknown",
    pitchFeedback: "",
    pitchProposal: null,
    pitchStale: false,
    guidedJobId: null,
    guidedJobMode: null,
    pitchJobId: null,
    pitchAttempt: null,
  };
}

export function setupScratchStorageKey(campaignId: string | null): string {
  return `${SESSION_KEY_PREFIX}setup:${campaignId ?? "new"}`;
}

function boundWarnings(warnings: readonly string[]): string[] {
  const result: string[] = [];
  for (const warning of warnings) {
    if (typeof warning !== "string") continue;
    const text = clipText(warning, 200);
    if (!text || result.includes(text)) continue;
    result.push(text);
    if (result.length >= GUIDED_LIMITS.warningsMax) break;
  }
  return result;
}

function boundedSetupText(value: unknown, max: number): string {
  return typeof value === "string" ? truncateCodePoints(value, max) : "";
}

function storedSelection(value: unknown, proposal: GuidedProposal | null): GuidedSelection | null {
  if (!proposal || !isRecord(value)) return null;
  if (value.keepMine === true && Object.keys(value).length === 1) return { keepMine: true };
  const index = value.characterIndex;
  if (
    Object.keys(value).length === 1 &&
    typeof index === "number" &&
    Number.isInteger(index) &&
    index >= 0 &&
    index < proposal.characters.length
  ) {
    return { characterIndex: index };
  }
  return null;
}

// Setup job results use the shared core salvage. Fewer than three valid
// characters or two valid questions is a bounded failure that keeps the old
// proposal in the caller.
export function parseGuidedJobProposal(
  rawProposal: unknown,
  rawWarnings?: unknown,
): GuidedProposalData | null {
  const parsed = parseGuidedProposal(rawProposal);
  if (!parsed.ok) return null;
  const warnings = Array.isArray(rawWarnings) ? rawWarnings.filter((entry) => typeof entry === "string") : [];
  return { proposal: parsed.proposal, warnings: boundWarnings([...warnings, ...parsed.warnings]) };
}

export function parsePitchJobResult(input: unknown, rawWarnings?: unknown): PitchProposalData | null {
  const parsed = parsePitchResponse(input);
  if (!parsed.ok) return null;
  const warnings = Array.isArray(rawWarnings) ? rawWarnings.filter((entry) => typeof entry === "string") : [];
  return {
    pitch: parsed.pitch,
    rendered: parsed.rendered,
    warnings: boundWarnings([...warnings, ...parsed.warnings]),
  };
}

export function serializeSetupScratch(scratch: SetupScratch): string {
  const proposalParsed = scratch.proposal === null ? null : parseGuidedProposal(scratch.proposal);
  const proposal = proposalParsed?.ok ? proposalParsed.proposal : null;
  const proposalWarnings =
    proposalParsed?.ok && proposal !== null
      ? boundWarnings([...scratch.proposalWarnings, ...proposalParsed.warnings])
      : [];
  const selection = storedSelection(scratch.selection, proposal);
  const answers: string[] = [];
  if (Array.isArray(scratch.answers)) {
    for (const entry of scratch.answers.slice(0, GUIDED_LIMITS.questionsMax)) {
      answers.push(boundedSetupText(entry, GUIDED_LIMITS.answerMax));
    }
  }
  let pitchProposal: PitchProposalData | null = null;
  if (scratch.pitchProposal !== null) {
    const parsedPitch = parsePitchResponse(scratch.pitchProposal.pitch);
    if (parsedPitch.ok) {
      pitchProposal = {
        pitch: parsedPitch.pitch,
        rendered: parsedPitch.rendered,
        warnings: boundWarnings([...scratch.pitchProposal.warnings, ...parsedPitch.warnings]),
      };
    }
  }
  const pitchDraft = truncateCodePoints(scratch.pitchDraft ?? "", CAMPAIGN_LIMITS.openingPlanMax);
  const pitchAttempt =
    scratch.pitchAttempt === null
      ? null
      : {
          previousPitch:
            scratch.pitchAttempt.previousPitch === null
              ? null
              : truncateCodePoints(scratch.pitchAttempt.previousPitch, PITCH_LIMITS.previousRenderedMax),
          feedback: truncateCodePoints(scratch.pitchAttempt.feedback, PITCH_LIMITS.feedbackMax),
        };
  return JSON.stringify({
    stage: SETUP_STAGES.includes(scratch.stage) ? scratch.stage : "edit",
    request: boundedSetupText(scratch.request, GUIDED_LIMITS.requestMax),
    guidedFeedback: boundedSetupText(scratch.guidedFeedback, GUIDED_LIMITS.feedbackMax),
    proposal,
    proposalWarnings,
    selection,
    answers,
    pitchDraft,
    pitchOrigin: parsePitchDraftOrigin(scratch.pitchOrigin),
    pitchFeedback: boundedSetupText(scratch.pitchFeedback, PITCH_LIMITS.feedbackMax),
    pitchProposal,
    pitchStale: pitchProposal !== null && scratch.pitchStale === true,
    guidedJobId: parseStoredJobId(scratch.guidedJobId),
    guidedJobMode:
      scratch.guidedJobMode === "propose" || scratch.guidedJobMode === "refine"
        ? scratch.guidedJobMode
        : null,
    pitchJobId: parseStoredJobId(scratch.pitchJobId),
    pitchAttempt,
  });
}

export function parseStoredSetupScratch(raw: string | null): SetupScratch {
  const base = initialSetupScratch();
  if (!raw) return base;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return base;
  }
  if (!isRecord(parsed)) return base;
  const proposalParsed =
    parsed.proposal === null || parsed.proposal === undefined ? null : parseGuidedProposal(parsed.proposal);
  const proposal = proposalParsed?.ok ? proposalParsed.proposal : null;
  const storedWarnings = Array.isArray(parsed.proposalWarnings)
    ? parsed.proposalWarnings.filter((entry): entry is string => typeof entry === "string")
    : [];
  const proposalWarnings =
    proposalParsed?.ok && proposal !== null
      ? boundWarnings([...storedWarnings, ...proposalParsed.warnings])
      : [];
  const selection = storedSelection(parsed.selection, proposal);
  const answers: string[] = [];
  if (Array.isArray(parsed.answers)) {
    for (const entry of parsed.answers.slice(0, GUIDED_LIMITS.questionsMax)) {
      if (typeof entry === "string") answers.push(truncateCodePoints(entry, GUIDED_LIMITS.answerMax));
    }
  }
  let pitchProposal: PitchProposalData | null = null;
  if (isRecord(parsed.pitchProposal)) {
    const storedPitchWarnings = Array.isArray(parsed.pitchProposal.warnings)
      ? parsed.pitchProposal.warnings.filter((entry): entry is string => typeof entry === "string")
      : [];
    const parsedPitch = parsePitchResponse(parsed.pitchProposal.pitch);
    if (parsedPitch.ok) {
      pitchProposal = {
        pitch: parsedPitch.pitch,
        rendered: parsedPitch.rendered,
        warnings: boundWarnings([...storedPitchWarnings, ...parsedPitch.warnings]),
      };
    }
  }
  let pitchAttempt: PitchAttemptInput | null = null;
  if (isRecord(parsed.pitchAttempt)) {
    pitchAttempt = {
      previousPitch:
        typeof parsed.pitchAttempt.previousPitch === "string"
          ? truncateCodePoints(parsed.pitchAttempt.previousPitch, PITCH_LIMITS.previousRenderedMax)
          : null,
      feedback: boundedSetupText(parsed.pitchAttempt.feedback, PITCH_LIMITS.feedbackMax),
    };
  }
  return {
    stage: SETUP_STAGES.includes(parsed.stage as SetupStage) ? (parsed.stage as SetupStage) : "edit",
    request: boundedSetupText(parsed.request, GUIDED_LIMITS.requestMax),
    guidedFeedback: boundedSetupText(parsed.guidedFeedback, GUIDED_LIMITS.feedbackMax),
    proposal,
    proposalWarnings,
    selection,
    answers,
    pitchDraft: truncateCodePoints(
      typeof parsed.pitchDraft === "string" ? parsed.pitchDraft : "",
      CAMPAIGN_LIMITS.openingPlanMax,
    ),
    pitchOrigin: parsePitchDraftOrigin(parsed.pitchOrigin),
    pitchFeedback: boundedSetupText(parsed.pitchFeedback, PITCH_LIMITS.feedbackMax),
    pitchProposal,
    pitchStale: pitchProposal !== null && parsed.pitchStale === true,
    guidedJobId: parseStoredJobId(typeof parsed.guidedJobId === "string" ? parsed.guidedJobId : null),
    guidedJobMode:
      parsed.guidedJobMode === "propose" || parsed.guidedJobMode === "refine" ? parsed.guidedJobMode : null,
    pitchJobId: parseStoredJobId(typeof parsed.pitchJobId === "string" ? parsed.pitchJobId : null),
    pitchAttempt,
  };
}

export interface SetupFormValidation {
  ok: boolean;
  overFields: CampaignTextField[];
  missingFields: CampaignTextField[];
  pitchOver: boolean;
  pitchLength: number;
  connectionMissing: boolean;
  message: string | null;
}

const REQUIRED_SETUP_FIELDS: readonly CampaignTextField[] = ["title", "premise", "tone", "playerName"];

export function storyPitchOverLimitMessage(): string {
  return `Story pitch can have at most ${CAMPAIGN_LIMITS.openingPlanMax} characters.`;
}

export function setupFormValidation(
  fields: CampaignFieldsShape,
  pitchDraft: string,
  connectionId: string | null,
): SetupFormValidation {
  const overFields = campaignFieldsOverLimit(fields);
  const missingFields = REQUIRED_SETUP_FIELDS.filter((field) => (fields[field] ?? "").trim().length === 0);
  const pitchLength = codePointLength(pitchDraft ?? "");
  const pitchOver = pitchLength > CAMPAIGN_LIMITS.openingPlanMax;
  const connectionMissing = normalizeCampaignConnectionId(connectionId) === null;
  let message: string | null = null;
  if (missingFields.length > 0) message = "Fill the required fields before you continue.";
  else if (overFields.length > 0) message = "Shorten the fields that are over their limit.";
  else if (pitchOver)
    message = `Shorten the Story pitch to ${CAMPAIGN_LIMITS.openingPlanMax} characters or fewer.`;
  else if (connectionMissing) message = "Choose a Narrator connection before you continue.";
  return {
    ok: message === null,
    overFields,
    missingFields,
    pitchOver,
    pitchLength,
    connectionMissing,
    message,
  };
}

export function markPitchStaleOnFieldEdit(scratch: SetupScratch): SetupScratch {
  if (scratch.pitchProposal === null) return scratch;
  return { ...scratch, pitchStale: true };
}

export type SetupStartIntent =
  | { action: "typed_pitch"; pitch: string }
  | { action: "review_proposal"; stale: boolean }
  | { action: "pitch_job" };

// A typed Story pitch starts the opening as written. An unsaved proposal always
// goes to explicit review. Otherwise a new Pitch job starts.
export function setupStartIntent(scratch: SetupScratch): SetupStartIntent {
  if (scratch.pitchDraft.trim().length > 0) {
    return { action: "typed_pitch", pitch: scratch.pitchDraft };
  }
  if (scratch.pitchProposal !== null) {
    return { action: "review_proposal", stale: scratch.pitchStale };
  }
  return { action: "pitch_job" };
}

export interface GuidedSetupInput {
  connectionId: string;
  mode: "propose" | "refine";
  fields: CampaignFieldsShape;
  request?: string;
  previous?: GuidedProposal;
  selection?: GuidedSelection;
  answers?: string[];
  feedback?: string;
}

export function buildGuidedSetupInput(input: {
  connectionId: string;
  mode: "propose" | "refine";
  fields: CampaignFieldsShape;
  request: string;
  proposal: GuidedProposal | null;
  selection: GuidedSelection | null;
  answers: readonly string[];
  feedback: string;
}): GuidedSetupInput | null {
  const connectionId = normalizeCampaignConnectionId(input.connectionId);
  if (!connectionId) return null;
  const base = { connectionId, mode: input.mode, fields: { ...input.fields } };
  if (input.mode === "propose") {
    return {
      ...base,
      request: truncateCodePoints(input.request ?? "", GUIDED_LIMITS.requestMax),
    };
  }
  if (!input.proposal || !input.selection) return null;
  const questions = input.proposal.questions.length;
  const answers: string[] = [];
  for (let index = 0; index < questions; index += 1) {
    answers.push(truncateCodePoints(input.answers[index] ?? "", GUIDED_LIMITS.answerMax));
  }
  return {
    ...base,
    previous: input.proposal,
    selection: input.selection,
    answers,
    feedback: truncateCodePoints(input.feedback ?? "", GUIDED_LIMITS.feedbackMax),
  };
}

export interface PitchSetupInput {
  connectionId: string;
  planConnectionId?: string | null;
  fields: CampaignFieldsShape;
  chosenCharacter?: GuidedCharacter;
  drivesLine?: string;
  previousPitch?: string;
  feedback?: string;
}

export function buildPitchSetupInput(input: {
  connectionId: string | null;
  planConnectionId?: string | null;
  fields: CampaignFieldsShape;
  proposal: GuidedProposal | null;
  selection: GuidedSelection | null;
  answers: readonly string[];
  previousPitch: string | null;
  feedback: string;
}): PitchSetupInput | null {
  const connectionId = normalizeCampaignConnectionId(input.connectionId);
  if (!connectionId) return null;
  const body: PitchSetupInput = { connectionId, fields: { ...input.fields } };
  const planConnectionId = normalizeCampaignConnectionId(input.planConnectionId ?? null);
  if (planConnectionId !== null) body.planConnectionId = planConnectionId;
  let drives: string | null = null;
  if (input.proposal && input.selection && "characterIndex" in input.selection) {
    const character = input.proposal.characters[input.selection.characterIndex];
    if (character) {
      body.chosenCharacter = { ...character };
      const parts = [character.drive, ...input.answers.map((entry) => entry.trim())].filter(
        (entry) => entry.length > 0,
      );
      drives = `Drives: ${parts.join("; ")}`;
    }
  } else {
    const parts = input.answers.map((entry) => entry.trim()).filter((entry) => entry.length > 0);
    if (parts.length > 0) drives = `Drives: ${parts.join("; ")}`;
  }
  if (drives) body.drivesLine = truncateCodePoints(drives, CAMPAIGN_LIMITS.playerDescriptionMax);
  if (input.previousPitch !== null && input.previousPitch.trim().length > 0) {
    body.previousPitch = truncateCodePoints(input.previousPitch, PITCH_LIMITS.previousRenderedMax);
  }
  const feedback = truncateCodePoints(input.feedback ?? "", PITCH_LIMITS.feedbackMax);
  if (feedback.trim().length > 0) body.feedback = feedback;
  return body;
}

export function setupScratchStartGuided(
  scratch: SetupScratch,
  mode: "propose" | "refine",
  jobId: string,
): SetupScratch {
  return { ...scratch, stage: "guided", guidedJobId: parseStoredJobId(jobId), guidedJobMode: mode };
}

export function setupScratchGuidedResult(scratch: SetupScratch, data: GuidedProposalData): SetupScratch {
  return {
    ...scratch,
    stage: "guided",
    proposal: data.proposal,
    proposalWarnings: boundWarnings(data.warnings),
    selection: null,
    answers: [],
    guidedJobId: null,
    guidedJobMode: null,
  };
}

// A failed or cancelled Guided job keeps the current form, proposal, selection,
// and answers. The old mode stays available for Retry.
export function setupScratchGuidedFailure(scratch: SetupScratch): SetupScratch {
  return { ...scratch, guidedJobId: null };
}

export function setupScratchAfterConfirm(scratch: SetupScratch): SetupScratch {
  const next = { ...scratch, stage: "edit" as const };
  return markPitchStaleOnFieldEdit(next);
}

export function setupScratchStartPitchJob(
  scratch: SetupScratch,
  jobId: string,
  attempt: PitchAttemptInput,
): SetupScratch {
  return {
    ...scratch,
    stage: "review",
    pitchJobId: parseStoredJobId(jobId),
    pitchAttempt: { ...attempt },
  };
}

// A failed or cancelled Pitch keeps the previous valid proposal and attempt.
export function setupScratchPitchFailure(scratch: SetupScratch): SetupScratch {
  return { ...scratch, pitchJobId: null };
}

export function setupScratchPitchResult(scratch: SetupScratch, data: PitchProposalData): SetupScratch {
  return {
    ...scratch,
    stage: "review",
    pitchProposal: data,
    pitchStale: false,
    pitchJobId: null,
    pitchAttempt: null,
    pitchFeedback: "",
  };
}

// Save without starting stores the exact reviewed pitch as the form pitch and
// leaves the draft ready for a later Start. The pitch keeps its saved origin.
export function setupScratchPitchSaved(scratch: SetupScratch, rendered: string): SetupScratch {
  return {
    ...scratch,
    stage: "edit",
    pitchDraft: truncateCodePoints(rendered, CAMPAIGN_LIMITS.openingPlanMax),
    pitchOrigin: "saved",
    pitchProposal: null,
    pitchStale: false,
    pitchJobId: null,
    pitchAttempt: null,
    pitchFeedback: "",
  };
}

// Text entered in the Story pitch field is player-authored.
export function setupScratchSetPitchDraft(scratch: SetupScratch, value: string): SetupScratch {
  return { ...scratch, pitchDraft: value, pitchOrigin: "player" };
}

export function setupScratchSetSelection(
  scratch: SetupScratch,
  selection: GuidedSelection | null,
): SetupScratch {
  const next = storedSelection(selection, scratch.proposal);
  return { ...scratch, selection: next };
}

export function setupScratchSetAnswer(scratch: SetupScratch, index: number, value: string): SetupScratch {
  const count = scratch.proposal ? scratch.proposal.questions.length : scratch.answers.length;
  if (!Number.isInteger(index) || index < 0 || index >= Math.max(0, count)) return scratch;
  const answers = Array.from({ length: Math.max(scratch.answers.length, index + 1) }, (_, position) =>
    truncateCodePoints(scratch.answers[position] ?? "", GUIDED_LIMITS.answerMax),
  );
  answers[index] = truncateCodePoints(value, GUIDED_LIMITS.answerMax);
  return { ...scratch, answers };
}

export type SetupJobResumeDecision =
  { action: "none" } | { action: "rejoin"; kind: "guided" | "pitch"; jobId: string };

export function decideSetupJobResume(scratch: SetupScratch): SetupJobResumeDecision {
  if (scratch.pitchJobId) return { action: "rejoin", kind: "pitch", jobId: scratch.pitchJobId };
  if (scratch.guidedJobId) return { action: "rejoin", kind: "guided", jobId: scratch.guidedJobId };
  return { action: "none" };
}

export function isSetupJobActive(status: string | null | undefined): boolean {
  return status === "running";
}

export function isSetupJobTerminal(status: string | null | undefined): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

export function setupJobErrorTitle(code: string | null | undefined): string {
  if (code === FAILURE_CODES.cancelled) return "The setup job was cancelled";
  if (code === FAILURE_CODES.capacity) return "The setup job did not fit the model context";
  if (code === FAILURE_CODES.expired) return "The setup job expired";
  if (code === ROUTE_ERROR_CODES.busy) return "Tavola is busy";
  return "The setup job failed";
}

export function guidedAnswerLabel(index: number): string {
  return `Answer ${index + 1}`;
}

export function setupStageLabel(stage: SetupStage): string {
  if (stage === "guided") return "Guided setup";
  if (stage === "review") return "Pitch review";
  return "Edit setup";
}

// Client-only staged reveal of an already code-rolled instant check on the
// newest live Turn. Stores only revealed Turn IDs in safe local storage; before
// Roll nothing is written, so a reload still shows the staged card. Once revealed
// the Turn ID stays stored and later reloads show the normal unstaged Turn.
export const INSTANT_REVEAL_STORAGE_KEY = "tavola:instant-reveals:v1";
export const MAX_REVEALED_INSTANT_TURNS = 256;
export const INSTANT_STAGED_ROLL_MS = 600;
const INSTANT_REVEAL_ID_MAX_CHARS = 160;

export function parseRevealedInstantTurnIds(raw: string | null): string[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: string[] = [];
  for (const entry of parsed) {
    if (typeof entry !== "string" || entry.length === 0 || entry.length > INSTANT_REVEAL_ID_MAX_CHARS) {
      continue;
    }
    if (!out.includes(entry)) out.push(entry);
  }
  return out.slice(-MAX_REVEALED_INSTANT_TURNS);
}

export function addRevealedInstantTurnId(ids: readonly string[], turnId: string): string[] {
  const clean = parseRevealedInstantTurnIds(JSON.stringify(ids));
  if (typeof turnId !== "string" || turnId.length === 0 || turnId.length > INSTANT_REVEAL_ID_MAX_CHARS) {
    return clean;
  }
  return [...clean.filter((id) => id !== turnId), turnId].slice(-MAX_REVEALED_INSTANT_TURNS);
}

// Concealment stages only the displayed newest live story Turn with a code-rolled
// instant act roll and public check. It deliberately does not read reader
// readiness: same-head loading or refresh failures must keep the unrevealed Turn
// concealed while Roll itself is disabled until liveActionReady. Earlier Turns,
// earlier pages, non-live views, and already-revealed Turns never stage.
export function instantRollNeedsStaging(input: {
  turnKind: string;
  hasRoll: boolean;
  hasCheck: boolean;
  isLiveHead: boolean;
  revealed: boolean;
}): boolean {
  return input.turnKind === "act" && input.hasRoll && input.hasCheck && input.isLiveHead && !input.revealed;
}

// ===========================================================================
// CP5: device-local read marks, composer drafts, visit state, and Find pool.
// Pure state and projection helpers only. Storage I/O lives in storage.ts.
// All stored shapes are validated field by field and bounded on parse.
// ===========================================================================

export const UNLISTED_LINE_KEY = "unlisted";

export const READ_STATE_STORAGE_PREFIX = "tavola:read:v1:";
export const MAX_READ_LINE_MARKS = 64;
export const MAX_READ_EXTRA_IDS = 48;
export const MAX_READ_CHAIN_IDS = 24;
export const READ_STATE_MAX_JSON_CHARS = 262_144;
export const READ_AT_BOTTOM_PX = 90;
export const READING_LINE_RATIO = 0.5;

export const DRAFTS_STORAGE_PREFIX = "tavola:drafts:v1:";
export const MAX_DRAFTS_PER_LINE = 8;
export const MAX_DRAFTS_PER_CAMPAIGN = 64;
export const DRAFTS_MAX_JSON_CHARS = 131_072;

export const VISIT_STORAGE_PREFIX = "tavola:visit:v1:";
export const VISIT_AWAY_MS = 60 * 60 * 1_000;
export const VISIT_MAX_JSON_CHARS = 8_192;

export const MAX_FIND_RESULTS_PER_GROUP = 50;
export const MAX_FIND_TOKENS = 12;
export const MAX_FIND_QUERY_CHARS = 200;
export const FIND_TEXT_CACHE_MAX = 4_096;

export interface ReadChainTurn {
  id: string;
  storyPoint: number;
  createdAt?: string;
}

export interface ReadLineMark {
  turnId: string;
  storyPoint: number;
  ids: string[];
  chainIds: string[];
  maxCreatedAt: string;
  updatedAt: number;
}

export interface StoredReadState {
  v: 1;
  lines: Record<string, ReadLineMark>;
}

export function emptyStoredReadState(): StoredReadState {
  return { v: 1, lines: {} };
}

// Durable line key for per-line device state. Falls back to one stable bucket
// only when Progress reports no valid named line id.
export function lineKeyForLineId(activeLineId: string | null | undefined): string {
  return isValidLineId(activeLineId) ? activeLineId : UNLISTED_LINE_KEY;
}

function cpIsValidLineKey(key: string): boolean {
  return key === UNLISTED_LINE_KEY || isValidLineId(key);
}

function cpIsFiniteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function cpIsPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 1_000_000_000;
}

export function readStateStorageKey(campaignId: string): string {
  return `${READ_STATE_STORAGE_PREFIX}${campaignId}`;
}

function cpCleanExtraIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (!isValidTurnId(entry)) continue;
    if (!out.includes(entry)) out.push(entry);
  }
  return out.slice(-MAX_READ_EXTRA_IDS);
}

function cpCleanChainIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (!isValidTurnId(entry)) continue;
    if (!out.includes(entry)) out.push(entry);
  }
  return out.slice(-MAX_READ_CHAIN_IDS);
}

function cpCleanCreatedAtWatermark(value: unknown): string {
  return typeof value === "string" && value.length <= 64 ? value : "";
}

function cpParseReadLineMark(value: unknown): ReadLineMark | null {
  if (!isRecord(value)) return null;
  if (!isValidTurnId(value.turnId)) return null;
  if (!cpIsPositiveInt(value.storyPoint)) return null;
  if (!cpIsFiniteNonNegative(value.updatedAt)) return null;
  return {
    turnId: value.turnId,
    storyPoint: value.storyPoint,
    ids: cpCleanExtraIds(value.ids),
    chainIds: cpCleanChainIds(value.chainIds),
    maxCreatedAt: cpCleanCreatedAtWatermark(value.maxCreatedAt),
    updatedAt: value.updatedAt,
  };
}

function cpSerializeReadStateLines(entries: readonly (readonly [string, ReadLineMark])[]): string {
  const lines: Record<string, ReadLineMark> = {};
  for (const [key, mark] of entries) lines[key] = mark;
  return JSON.stringify({ v: 1, lines });
}

export function pruneStoredReadState(state: StoredReadState): StoredReadState {
  const entries = Object.entries(state.lines)
    .filter(([key, mark]) => cpIsValidLineKey(key) && mark !== null && typeof mark === "object")
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt || a[0].localeCompare(b[0]))
    .slice(0, MAX_READ_LINE_MARKS)
    .map(([key, mark]) => {
      const cleanMark: ReadLineMark = {
        turnId: mark.turnId,
        storyPoint: mark.storyPoint,
        ids: cpCleanExtraIds(mark.ids),
        chainIds: cpCleanChainIds(mark.chainIds),
        maxCreatedAt: cpCleanCreatedAtWatermark(mark.maxCreatedAt),
        updatedAt: mark.updatedAt,
      };
      return [key, cleanMark] as const;
    });
  if (cpSerializeReadStateLines(entries).length <= READ_STATE_MAX_JSON_CHARS) {
    const lines: Record<string, ReadLineMark> = {};
    for (const [key, mark] of entries) lines[key] = mark;
    return { v: 1, lines };
  }
  // Newest lines first: binary-search how many newest line marks fit inside the
  // same JSON budget the parser enforces, so serialized state never parses empty.
  let lo = 0;
  let hi = entries.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (cpSerializeReadStateLines(entries.slice(0, mid)).length <= READ_STATE_MAX_JSON_CHARS) lo = mid;
    else hi = mid - 1;
  }
  const lines: Record<string, ReadLineMark> = {};
  for (const [key, mark] of entries.slice(0, lo)) lines[key] = mark;
  return { v: 1, lines };
}

export function parseStoredReadState(raw: string | null): StoredReadState {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > READ_STATE_MAX_JSON_CHARS) {
    return emptyStoredReadState();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return emptyStoredReadState();
  }
  if (!isRecord(parsed) || parsed.v !== 1 || !isRecord(parsed.lines)) {
    return emptyStoredReadState();
  }
  const lines: Record<string, ReadLineMark> = {};
  for (const [key, rawMark] of Object.entries(parsed.lines)) {
    if (!cpIsValidLineKey(key)) continue;
    const mark = cpParseReadLineMark(rawMark);
    if (mark) lines[key] = mark;
  }
  return pruneStoredReadState({ v: 1, lines });
}

export function serializeStoredReadState(state: StoredReadState): string {
  return JSON.stringify(pruneStoredReadState(state));
}

export function readStateWithLineMark(
  state: StoredReadState,
  activeLineId: string | null,
  mark: ReadLineMark | null,
): StoredReadState {
  const key = lineKeyForLineId(activeLineId);
  const lines: Record<string, ReadLineMark> = { ...state.lines };
  if (mark === null) delete lines[key];
  else lines[key] = { ...mark, ids: cpCleanExtraIds(mark.ids) };
  return pruneStoredReadState({ v: 1, lines });
}

// Shared read flags over one oldest-first chain. A turn is read when it is at or
// before the frontier turn on that chain, or explicitly listed in extra ids.
// When the frontier Turn ID is no longer on this chain (older regeneration or
// lost-node replacement), never infer read membership from storyPoint: walk the
// longest contiguous surviving prefix of known read IDs or Turns created before
// the read-epoch creation watermark (`maxCreatedAt`), plus explicit `ids`.
// Replacement Turns created at or after the watermark break that run and start
// unread, even with identical createdAt at the boundary (strict `<` at ties).
export function readTurnFlagsForChain(turns: readonly ReadChainTurn[], mark: ReadLineMark | null): boolean[] {
  if (!mark) return turns.map(() => false);
  const extra = new Set(mark.ids);
  const markIndex = turns.findIndex((turn) => turn.id === mark.turnId);
  if (markIndex >= 0) {
    return turns.map((turn, index) => index <= markIndex || extra.has(turn.id));
  }
  const chainIds = Array.isArray(mark.chainIds) ? mark.chainIds : [];
  const knownChainIds = new Set(chainIds);
  const watermark = typeof mark.maxCreatedAt === "string" ? mark.maxCreatedAt : "";
  let runEndIdx = -1;
  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i];
    if (!turn) break;
    const created = typeof turn.createdAt === "string" && turn.createdAt.length > 0 ? turn.createdAt : null;
    const verified =
      watermark !== "" && created !== null
        ? created < watermark || knownChainIds.has(turn.id)
        : knownChainIds.has(turn.id);
    if (!verified) break;
    runEndIdx = i;
  }
  return turns.map((turn, index) => (runEndIdx >= 0 && index <= runEndIdx) || extra.has(turn.id));
}

// Turns read from geometry: a turn whose bottom is at or above the reading line
// (mid-screen of the story scroller in r20), or every turn on the page when the
// reader has reached the reachable page bottom.
export function computeReadTurnIds(input: {
  turnIds: readonly string[];
  bottoms: readonly number[];
  scrollerHeight: number;
  distFromBottom: number;
  bottomThresholdPx?: number;
  readingLineRatio?: number;
}): string[] {
  const threshold = input.bottomThresholdPx ?? READ_AT_BOTTOM_PX;
  const ratio = input.readingLineRatio ?? READING_LINE_RATIO;
  const count = Math.min(input.turnIds.length, input.bottoms.length);
  if (input.distFromBottom < threshold) return input.turnIds.slice(0, count);
  const lineY = input.scrollerHeight * ratio;
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const bottom = input.bottoms[i];
    const id = input.turnIds[i];
    if (id !== undefined && bottom !== undefined && bottom <= lineY) out.push(id);
  }
  return out;
}

function cpSameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

export function sameReadLineMark(a: ReadLineMark | null, b: ReadLineMark | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.turnId === b.turnId &&
    a.storyPoint === b.storyPoint &&
    cpSameStringList(a.ids, b.ids) &&
    cpSameStringList(a.chainIds ?? [], b.chainIds ?? []) &&
    (a.maxCreatedAt ?? "") === (b.maxCreatedAt ?? "")
  );
}

function cpChainIdsUpToIndex(chain: readonly ReadChainTurn[], index: number): string[] {
  return chain.slice(Math.max(0, index - MAX_READ_CHAIN_IDS + 1), index + 1).map((turn) => turn.id);
}

function cpMaxCreatedAtThrough(chain: readonly ReadChainTurn[], index: number): string {
  let best = "";
  for (let i = 0; i <= index && i < chain.length; i += 1) {
    const c = chain[i]?.createdAt;
    if (typeof c === "string" && c.length > 0 && c > best) best = c;
  }
  return best;
}

// Monotonic per-line update. Never unmarks a Turn that survives on this chain
// and never infers identity from storyPoint when an ID disappeared. Returns
// `current` unchanged (same reference) when nothing new became read so callers
// can skip storage writes and re-renders.
export function advanceReadMark(
  current: ReadLineMark | null,
  chainTurns: readonly ReadChainTurn[],
  readTurnIdsNow: readonly string[],
  now: number,
): ReadLineMark | null {
  const chain = chainTurns.filter((turn) => typeof turn.id === "string" && turn.id.length > 0);
  const prevFlags = readTurnFlagsForChain(chain, current);
  const nowSet = new Set(readTurnIdsNow);
  const unionFlags = chain.map((turn, index) => prevFlags[index] === true || nowSet.has(turn.id));

  let lastTrueIdx = -1;
  for (let i = 0; i < unionFlags.length; i += 1) if (unionFlags[i]) lastTrueIdx = i;
  if (lastTrueIdx < 0) {
    // Nothing read on this chain: keep an explicit extra-only mark clean, or
    // preserve current when it already yields no chain reads.
    return current;
  }

  const candidate = chain[lastTrueIdx];
  if (!candidate) return current;
  const frontierTurnId = candidate.id;
  const frontierStoryPoint = candidate.storyPoint;
  const resIdx = lastTrueIdx;
  const coveredByPrefix = (index: number): boolean => index <= resIdx;

  const extras: string[] = [];
  if (current) {
    for (const id of current.ids) if (!extras.includes(id)) extras.push(id);
  }
  for (let i = 0; i < chain.length; i += 1) {
    const turn = chain[i];
    if (!turn || !unionFlags[i] || coveredByPrefix(i)) continue;
    const existing = extras.indexOf(turn.id);
    if (existing >= 0) extras.splice(existing, 1);
    extras.push(turn.id);
  }
  const finalExtras = extras.filter((id) => {
    const idx = chain.findIndex((turn) => turn.id === id);
    return idx < 0 || !coveredByPrefix(idx);
  });
  const boundedExtras = finalExtras.slice(-MAX_READ_EXTRA_IDS);
  const next: ReadLineMark = {
    turnId: frontierTurnId,
    storyPoint: frontierStoryPoint,
    ids: boundedExtras,
    chainIds: cpChainIdsUpToIndex(chain, resIdx),
    maxCreatedAt: cpMaxCreatedAtThrough(chain, resIdx),
    updatedAt: now,
  };
  return sameReadLineMark(current, next) ? current : next;
}

// Monotonic union of two marks for the same durable line on one chain (used to
// merge cross-tab writes and storage events without regressing either writer).
export function mergeReadLineMarks(
  chainTurns: readonly ReadChainTurn[],
  a: ReadLineMark | null,
  b: ReadLineMark | null,
  now = Date.now(),
): ReadLineMark | null {
  if (!a && !b) return null;
  if (!a) return b;
  if (!b) return a;
  const flagsB = readTurnFlagsForChain(chainTurns, b);
  const bReadIds = chainTurns.filter((_, index) => flagsB[index]).map((turn) => turn.id);
  const base: ReadLineMark = {
    ...a,
    ids: [...a.ids, ...b.ids.filter((id) => !a.ids.includes(id))].slice(-MAX_READ_EXTRA_IDS),
    chainIds: Array.isArray(a.chainIds) ? a.chainIds : [],
  };
  const merged = advanceReadMark(base, chainTurns, bReadIds, Math.max(a.updatedAt, b.updatedAt, now));
  return merged ?? base;
}

// Last read Turn on the chain excluding a named Turn (normally the unread
// latest Turn), or null when no other Turn on the chain is read.
export function lastReadTurnExcluding<T extends ReadChainTurn>(
  chainTurns: readonly T[],
  readMark: ReadLineMark | null,
  excludeTurnId: string | null,
): T | null {
  const flags = readTurnFlagsForChain(chainTurns, readMark);
  for (let i = chainTurns.length - 1; i >= 0; i -= 1) {
    const turn = chainTurns[i];
    if (turn && flags[i] === true && turn.id !== excludeTurnId) return turn;
  }
  return null;
}

// Public Turn that feeds masthead and dock Here & Now. While the latest live
// Turn is still unread (and not an explicitly revealed instant Turn), it uses
// the last read Turn on the chain or null for safe redaction — never the unread
// Turn. Staged instant keeps its pre-staged Turn (CP3 rule). Earlier pages keep
// their existing page-local scene Turn.
export function selectSceneContextTurn<T extends ReadChainTurn>(input: {
  isLiveView: boolean;
  instantStaged: boolean;
  instantPreStagedTurn: T | null;
  latestLiveTurnHidden: boolean;
  preferredTurn: T | null;
  lastReadTurn: T | null;
}): T | null {
  if (input.instantStaged) return input.instantPreStagedTurn;
  if (input.isLiveView && input.latestLiveTurnHidden) return input.lastReadTurn;
  return input.preferredTurn;
}

// Hour tone and the painting layer follow the Turn at the reading line, while
// masthead, Here & Now and the dock keep selectSceneContextTurn. A staged
// instant keeps its pre-staged Turn; an unread latest Turn at the reading line
// falls back to the safe scene Turn (the last read Turn, or null redaction); a
// correction head's public projection applies when the reading line rests on
// the latest story Turn. Earlier pages use their page-local reading-line Turn.
export function selectLookTurn<T extends ReadChainTurn>(input: {
  isLiveView: boolean;
  instantStaged: boolean;
  instantPreStagedTurn: T | null;
  readingLineTurn: T | null;
  readingLineIsUnreadLatest: boolean;
  latestTurnId: string | null;
  latestProjectedTurn: T | null;
  sceneBarTurn: T | null;
}): T | null {
  if (input.instantStaged) return input.instantPreStagedTurn;
  const reading = input.readingLineTurn;
  if (reading === null) return null;
  if (input.isLiveView && input.readingLineIsUnreadLatest) return input.sceneBarTurn;
  if (
    input.isLiveView &&
    input.latestTurnId !== null &&
    reading.id === input.latestTurnId &&
    input.latestProjectedTurn !== null
  ) {
    return input.latestProjectedTurn;
  }
  return reading;
}

// Look-turn changes (hour tone and painting layer) settle briefly so scrolling
// across a Turn boundary does not flicker the palette; initial load, jumps and
// reduced motion apply instantly.
export const LOOK_TURN_SETTLE_MS = 180;

export function lookTurnChangeAppliesInstantly(input: {
  reducedMotion: boolean;
  isInitialLoad: boolean;
  isAfterJump: boolean;
}): boolean {
  return input.reducedMotion || input.isInitialLoad || input.isAfterJump;
}

// The reading line sits at 35% of the stage (story area plus action bar), so
// the bar growing cannot move the line that selects the reading-line Turn.
// Used for activeTurnId (reading-earlier detection and the rail highlight);
// the look Turn uses LOOK_BOUNDARY_RATIO against the visible viewport instead.
export const STAGE_READING_LINE_RATIO = 0.35;

// The look Turn (hour tone and painting layer) changes when a scene or
// time-part boundary crosses this fraction of the VISIBLE viewport height.
// Measured against the visible screen, not the stage, so bar growth cannot
// move it and the look changes as the boundary reaches mid-screen rather than
// after it has scrolled past.
export const LOOK_BOUNDARY_RATIO = 0.55;

// Indexes of Turns that start a new scene or time-part boundary. Index 0 is
// always a boundary; any Turn whose location OR time part differs from the
// previous Turn is a boundary, so time-only changes (same place, new hour)
// count alongside location changes.
export function lookBoundaryIndexes(
  turns: readonly { scene: { location: string; time: { part: string } } }[],
): number[] {
  const indexes: number[] = [];
  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i];
    if (!turn) continue;
    const prev = i > 0 ? turns[i - 1] : undefined;
    if (
      !prev ||
      turn.scene.location !== prev.scene.location ||
      turn.scene.time.part !== prev.scene.time.part
    ) {
      indexes.push(i);
    }
  }
  return indexes;
}

// Selects the look Turn from measured boundary anchor positions (viewport
// coordinates). The look Turn is the last boundary whose anchor top has passed
// the boundary line (visibleTop + visibleHeight * ratio); when no boundary has
// passed yet, the first boundary on the page applies. The anchor is the scene
// heading top when a heading exists, else the article top for time-only
// boundaries.
export function selectLookBoundaryTurnId(input: {
  boundaries: readonly { turnId: string; top: number }[];
  visibleTop: number;
  visibleHeight: number;
  ratio?: number;
}): string | null {
  const first = input.boundaries[0];
  if (!first) return null;
  const ratio = input.ratio ?? LOOK_BOUNDARY_RATIO;
  const lineY = input.visibleTop + input.visibleHeight * ratio;
  let chosen = first.turnId;
  for (const boundary of input.boundaries) {
    if (boundary.top <= lineY) chosen = boundary.turnId;
    else break;
  }
  return chosen;
}

// Cross-fade duration for look changes (painting and hour tone together),
// applied after the LOOK_TURN_SETTLE_MS settle. Initial load, explicit jumps
// and reduced motion skip the fade and apply instantly.
export const LOOK_FADE_MS = 1400;

// Clamped fade progress in [0, 1] at a given timestamp.
export function lookFadeProgress(startedAt: number, now: number, durationMs: number = LOOK_FADE_MS): number {
  if (durationMs <= 0) return 1;
  const t = (now - startedAt) / durationMs;
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

// Parses a CSS hex colour, rgba() colour, or percentage into numeric channels
// for interpolation. Returns null for values this helper does not handle.
function parseCssInterpolationValue(
  value: string,
): { kind: "hex" | "rgba" | "pct"; channels: number[] } | null {
  const trimmed = value.trim();
  if (trimmed.startsWith("#")) {
    const clean = trimmed.slice(1);
    if (clean.length === 6) {
      const n = Number.parseInt(clean, 16);
      if (Number.isFinite(n)) {
        return { kind: "hex", channels: [(n >> 16) & 255, (n >> 8) & 255, n & 255] };
      }
    }
    return null;
  }
  const rgbaMatch = trimmed.match(
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/u,
  );
  if (rgbaMatch) {
    return {
      kind: "rgba",
      channels: [
        Number(rgbaMatch[1]),
        Number(rgbaMatch[2]),
        Number(rgbaMatch[3]),
        rgbaMatch[4] !== undefined ? Number(rgbaMatch[4]) : 1,
      ],
    };
  }
  const pctMatch = trimmed.match(/^(-?[\d.]+)%$/u);
  if (pctMatch) return { kind: "pct", channels: [Number(pctMatch[1])] };
  return null;
}

function formatCssInterpolationValue(kind: "hex" | "rgba" | "pct", channels: number[]): string {
  const clampByte = (v: number | undefined) => Math.min(255, Math.max(0, Math.round(v ?? 0)));
  if (kind === "hex") {
    return (
      "#" +
      channels
        .slice(0, 3)
        .map((v) => clampByte(v).toString(16).padStart(2, "0"))
        .join("")
    );
  }
  if (kind === "rgba") {
    const a = Math.min(1, Math.max(0, channels[3] ?? 1));
    return `rgba(${clampByte(channels[0])},${clampByte(channels[1])},${clampByte(channels[2])},${Math.round(a * 1000) / 1000})`;
  }
  return `${Math.round((channels[0] ?? 0) * 100) / 100}%`;
}

// Interpolates two tone-var maps at progress t in [0, 1]. Hex colours, rgba()
// colours and percentages interpolate numerically per channel; values this
// helper cannot parse switch to the target at t >= 1. Keys present in only one
// map take that map's value.
export function interpolateToneVars(
  from: Record<string, string>,
  to: Record<string, string>,
  t: number,
): Record<string, string> {
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t;
  const out: Record<string, string> = {};
  const keys = new Set([...Object.keys(from), ...Object.keys(to)]);
  for (const key of keys) {
    const fromVal = from[key];
    const toVal = to[key];
    if (toVal === undefined) {
      if (fromVal !== undefined) out[key] = fromVal;
      continue;
    }
    if (fromVal === undefined || fromVal === toVal) {
      out[key] = toVal;
      continue;
    }
    const parsedFrom = parseCssInterpolationValue(fromVal);
    const parsedTo = parseCssInterpolationValue(toVal);
    if (
      parsedFrom &&
      parsedTo &&
      parsedFrom.kind === parsedTo.kind &&
      parsedFrom.channels.length === parsedTo.channels.length
    ) {
      const channels = parsedFrom.channels.map((c, i) => c + ((parsedTo.channels[i] ?? c) - c) * clamped);
      out[key] = formatCssInterpolationValue(parsedFrom.kind, channels);
    } else {
      out[key] = clamped >= 1 ? toVal : fromVal;
    }
  }
  return out;
}

// A send follows the story tail only at the real end (within
// READ_AT_BOTTOM_PX) or when the story end is on screen, so the waiting block
// appears in view. A player rereading above the end is never moved.
export function shouldFollowSend(input: {
  distFromBottom: number;
  storyEndBottomPx: number | null;
  scrollerClientHeight: number;
  bottomThresholdPx?: number;
}): boolean {
  if (input.distFromBottom <= (input.bottomThresholdPx ?? READ_AT_BOTTOM_PX)) return true;
  const end = input.storyEndBottomPx;
  if (end === null) return false;
  return end >= 0 && end <= input.scrollerClientHeight;
}

// An intentional upward scroll (beyond sub-pixel jitter) cancels a followed
// send, so a player who starts rereading is never pulled back on commit.
export const SEND_FOLLOW_CANCEL_PX = 8;

// The dock's top fade height: the 30px gradient above dock.top
// (`.dock::before` in play-styles.ts) that the story scroller's bottom edge
// slides under. A waiting block must sit fully above it to stay readable.
export const DOCK_TOP_FADE_PX = 30;

// Whether a waiting block sits fully above the dock's top fade (viewport
// coordinates, 1px tolerance) — the invariant a followed send's reveal
// guarantees for the waiting block.
export function waitingBlockAboveDockFade(input: {
  blockBottomViewportPx: number;
  dockTopViewportPx: number;
}): boolean {
  return input.blockBottomViewportPx <= input.dockTopViewportPx - DOCK_TOP_FADE_PX + 1;
}

// Bounded re-scroll budget for the send-reveal verification session. The
// waiting block's geometry is not final when the reveal first scrolls: the
// job details replace the short starting placeholder on the first status
// poll, hints appear later, and the dock can grow when a hint card mounts,
// each moving the block or the top fade after a scroll target was already
// computed. The session therefore stays alive while the follow holds and
// re-verifies on every late layout change instead of exiting on its first
// good measurement. Each violation episode (a violated measurement after a
// settled one) gets its own bounded re-scroll budget, and a whole-session
// cap bounds the total, so the session can never fight the player; deliberate
// input, follow loss, or a missing block ends it at once.
export const SEND_REVEAL_MAX_RESCROLLS = 3;
export const SEND_REVEAL_MAX_TOTAL_RESCROLLS = 12;

// One settled-geometry check in a followed send's reveal verification
// session. "settled" parks the frame watcher and opens a fresh episode budget
// (the layout observers stay, so a late change is re-verified); "rescroll"
// re-scrolls and counts the attempt; "stop" ends the session. Deliberate
// player input since the reveal or a lost follow stops the session even when
// the geometry currently passes, so a player who took over is never pulled
// back by a late layout change.
export type SendRevealCheckAction = "settled" | "rescroll" | "stop";

export function sendRevealCheck(input: {
  aboveFade: boolean;
  following: boolean;
  realInputSinceReveal: boolean;
  attempts: number;
  totalAttempts: number;
  maxAttempts: number;
  maxTotalAttempts: number;
}): { action: SendRevealCheckAction; attempts: number; totalAttempts: number } {
  if (!input.following || input.realInputSinceReveal) {
    return { action: "stop", attempts: input.attempts, totalAttempts: input.totalAttempts };
  }
  if (input.aboveFade) {
    return { action: "settled", attempts: 0, totalAttempts: input.totalAttempts };
  }
  if (input.attempts >= input.maxAttempts || input.totalAttempts >= input.maxTotalAttempts) {
    return { action: "stop", attempts: input.attempts, totalAttempts: input.totalAttempts };
  }
  return {
    action: "rescroll",
    attempts: input.attempts + 1,
    totalAttempts: input.totalAttempts + 1,
  };
}

// Send-follow state for ordinary Say/Do sends. A composer send, an ordinary
// Retry, or an ordinary Check again captures whether the reader was at the
// story end; the arrival frames the new Turn only while that follow still
// holds. Deliberate navigation partially cancels the follow but keeps the
// ordinary marker, so an in-flight ordinary send never falls back to the
// near-bottom proximity rule. These pure transitions are the single source of
// truth for the reader's send-follow ref.
export interface SendFollowScrollRun {
  // Last observed scrollTop, so each delta is measured from the actual
  // current position, never from a stale pre-programmatic one.
  lastScrollTop: number | null;
  // Last observed scroller viewport and content heights. A frame where either
  // changed moved the position by layout (a clamp when the dock resizes the
  // scroller, or scroll anchoring when content inserts), not by a gesture.
  lastClientHeight: number | null;
  lastScrollHeight: number | null;
  // Last observed real-input count. A frame whose count is higher than this
  // carried fresh real input, so its movement is a gesture even when the
  // scroller size also changed in the same frame.
  lastInputSeq: number | null;
  // Accumulated consecutive deliberate upward movement in px.
  upwardPx: number;
}

export interface SendFollowState {
  following: boolean;
  scrollRun: SendFollowScrollRun;
  revealPending: boolean;
  ordinaryPending: boolean;
}

export function initialSendFollowState(): SendFollowState {
  return {
    following: false,
    scrollRun: {
      lastScrollTop: null,
      lastClientHeight: null,
      lastScrollHeight: null,
      lastInputSeq: null,
      upwardPx: 0,
    },
    revealPending: false,
    ordinaryPending: false,
  };
}

// A composer send or an ordinary Say/Do Retry / Check again captures the
// follow decision from current geometry and marks the arrival ordinary,
// followed or not, so it never falls back to the proximity rule.
export function captureOrdinarySendFollow(input: {
  state: SendFollowState;
  canCapture: boolean;
  distFromBottom: number;
  storyEndBottomPx: number | null;
  scrollerClientHeight: number;
  scrollTop: number;
  inputSeq?: number;
}): SendFollowState {
  const follow =
    input.canCapture &&
    shouldFollowSend({
      distFromBottom: input.distFromBottom,
      storyEndBottomPx: input.storyEndBottomPx,
      scrollerClientHeight: input.scrollerClientHeight,
    });
  return {
    following: follow,
    scrollRun: {
      lastScrollTop: input.canCapture ? input.scrollTop : null,
      lastClientHeight: input.canCapture ? input.scrollerClientHeight : null,
      // scrollHeight derives exactly from the measured inputs:
      // distFromBottom = scrollHeight - scrollTop - clientHeight.
      lastScrollHeight: input.canCapture
        ? input.distFromBottom + input.scrollTop + input.scrollerClientHeight
        : null,
      lastInputSeq: input.canCapture ? (input.inputSeq ?? null) : null,
      upwardPx: 0,
    },
    revealPending: follow,
    ordinaryPending: true,
  };
}

// Deliberate reader navigation (page select, Find result, rail entry)
// partially cancels send-following: the follow and the pending reveal clear,
// but the ordinary-send marker stays, so an in-flight ordinary send's arrival
// is still classified as ordinary and cannot use proximity framing.
export function cancelSendFollowForNavigation(state: SendFollowState): SendFollowState {
  return { ...state, following: false, revealPending: false };
}

// One scroll event while a send is followed. Consecutive deliberate upward
// deltas accumulate toward the cancel threshold, so a slow reread of many
// small upward movements cancels the follow just like one large flick; any
// deliberate downward or stationary movement resets the run. Programmatic and
// layout movement only re-syncs the position baseline: it never accumulates
// and never cancels. A frame where the scroller viewport or content height
// changed is layout movement by definition (a dock-resize clamp or scroll
// anchoring), so it re-syncs and never cancels — UNLESS fresh real input
// arrived since the previous observation (the input count grew): explicit
// fresh real-input evidence takes precedence over size-change suppression, so
// a sustained upward gesture still cancels within a few input frames even
// while waiting content changes the scroller size on consecutive frames.
// Layout-only size changes (no input since the last observation) never
// cancel. Cancellation clears the follow and the pending reveal but keeps the
// ordinary-send marker.
export function noteSendFollowScroll(input: {
  state: SendFollowState;
  scrollTop: number;
  deliberate: boolean;
  clientHeight?: number;
  scrollHeight?: number;
  inputSeq?: number;
  cancelPx?: number;
}): { state: SendFollowState; cancelled: boolean } {
  const state = input.state;
  const run = state.scrollRun;
  const previous = run.lastScrollTop;
  const clientHeight = input.clientHeight ?? run.lastClientHeight;
  const scrollHeight = input.scrollHeight ?? run.lastScrollHeight;
  // Every observation consumes the input evidence it saw, so one input event
  // counts as fresh on exactly one frame.
  const lastInputSeq = input.inputSeq ?? run.lastInputSeq;
  const freshRealInput =
    input.inputSeq != null && run.lastInputSeq != null && input.inputSeq > run.lastInputSeq;
  if (previous === null) {
    return {
      state: {
        ...state,
        scrollRun: {
          lastScrollTop: input.scrollTop,
          lastClientHeight: clientHeight,
          lastScrollHeight: scrollHeight,
          lastInputSeq,
          upwardPx: 0,
        },
      },
      cancelled: false,
    };
  }
  const sizeChanged =
    run.lastClientHeight !== null &&
    run.lastScrollHeight !== null &&
    clientHeight !== null &&
    scrollHeight !== null &&
    (clientHeight !== run.lastClientHeight || scrollHeight !== run.lastScrollHeight);
  if (sizeChanged && !freshRealInput) {
    return {
      state: {
        ...state,
        scrollRun: {
          lastScrollTop: input.scrollTop,
          lastClientHeight: clientHeight,
          lastScrollHeight: scrollHeight,
          lastInputSeq,
          upwardPx: run.upwardPx,
        },
      },
      cancelled: false,
    };
  }
  if (!input.deliberate) {
    return {
      state: {
        ...state,
        scrollRun: {
          lastScrollTop: input.scrollTop,
          lastClientHeight: clientHeight,
          lastScrollHeight: scrollHeight,
          lastInputSeq,
          upwardPx: run.upwardPx,
        },
      },
      cancelled: false,
    };
  }
  const upwardDelta = previous - input.scrollTop;
  if (upwardDelta <= 0) {
    // Deliberate downward or stationary movement resets the run.
    return {
      state: {
        ...state,
        scrollRun: {
          lastScrollTop: input.scrollTop,
          lastClientHeight: clientHeight,
          lastScrollHeight: scrollHeight,
          lastInputSeq,
          upwardPx: 0,
        },
      },
      cancelled: false,
    };
  }
  const upwardPx = run.upwardPx + upwardDelta;
  const cancelled = upwardPx > (input.cancelPx ?? SEND_FOLLOW_CANCEL_PX);
  return {
    state: {
      ...state,
      following: cancelled ? false : state.following,
      revealPending: cancelled ? false : state.revealPending,
      scrollRun: {
        lastScrollTop: input.scrollTop,
        lastClientHeight: clientHeight,
        lastScrollHeight: scrollHeight,
        lastInputSeq,
        upwardPx: cancelled ? 0 : upwardPx,
      },
    },
    cancelled,
  };
}

// Near-bottom threshold for framing a newly arrived live Turn when the arrival
// is not an ordinary Say/Do send.
export const ARRIVAL_NEAR_BOTTOM_PX = 560;

// Whether a newly arrived live Turn frames its first line. An ordinary Say/Do
// send arrival frames only while that send is still followed — an unfollowed
// send never falls back to the proximity rule, so a rereading player is never
// moved by their own send. Any other arrival (regeneration, Roll, Back off,
// head move) keeps the near-bottom rule. Any story-covering overlay (the
// component supplies the combined drawer, lightbox, paint dialog, auto review,
// and Welcome back state) prevents framing outright: the reading position
// stays on the older Turn, so the arrived Turn stays concealed and no paid
// work starts for it. The gate never retracts genuine exposure — exposure is
// reading-position identity, not overlay absence (see autoHeadTurnForContext).
export function shouldFrameArrival(input: {
  ordinarySendArrival: boolean;
  stillFollowing: boolean;
  distFromBottom: number;
  nearBottomPx?: number;
  overlayOpen: boolean;
}): boolean {
  if (input.overlayOpen) return false;
  if (input.ordinarySendArrival) return input.stillFollowing;
  return input.distFromBottom < (input.nearBottomPx ?? ARRIVAL_NEAR_BOTTOM_PX);
}

// ---------------------------------------------------------------------------
// Scroll intent guard. DOM scroll events do not say who moved the scroll
// position: real wheel/touch/keyboard input, programmatic scrolls (send
// reveal, arrival framing, sign activation, pin-to-end, direct scrollTop
// writes, jumps) and layout changes (resize, visual viewport, scroll
// clamping) all fire the same event. Only deliberate user scrolls may cancel
// a followed send or release a pinned phone bar; every programmatic and
// layout-induced movement must not.
//
// The guard is default-deliberate: a scroll event with no recent suppression
// and no recent input is treated as user input (scrollbar drags fire no
// wheel/touch/key events). Every programmatic scroll site and every layout
// handler marks suppression before it moves the position, and real input
// (wheel, touch, scroll keys, pointer down) always overrides suppression.
// ---------------------------------------------------------------------------

// A real input event marks scrolls deliberate for this long.
export const REAL_SCROLL_INPUT_WINDOW_MS = 250;
// Instant programmatic scrolls settle within this window.
export const PROGRAMMATIC_SCROLL_INSTANT_MS = 150;
// Smooth programmatic scrolls are covered for their whole duration; each
// suppressed event extends the window while events keep flowing.
export const PROGRAMMATIC_SCROLL_SMOOTH_MS = 900;
export const PROGRAMMATIC_SCROLL_SETTLE_MS = 120;
// Layout handlers (resize, visual viewport, observers) guard against the
// scroll clamping their changes can cause.
export const LAYOUT_SCROLL_GUARD_MS = 250;

export interface ScrollIntentState {
  // Monotonic timestamp of the last real input event.
  lastRealInputAtMs: number;
  // Suppression expiry for programmatic/layout scroll events.
  suppressedUntilMs: number;
  // True while a touch scroll session is active (touchstart to touchend).
  touchSession: boolean;
  // Count of real input events observed. A send-follow observation compares
  // this against the count it last recorded: a higher count means real input
  // arrived since that observation, which is exact per-frame freshness no
  // timestamp window can express.
  inputSeq: number;
}

export function initialScrollIntentState(): ScrollIntentState {
  return {
    lastRealInputAtMs: Number.NEGATIVE_INFINITY,
    suppressedUntilMs: Number.NEGATIVE_INFINITY,
    touchSession: false,
    inputSeq: 0,
  };
}

// Wheel, scroll-key keydown, pointer down and touch events mark real input.
// Real input always wins over suppression (a user wheel cancels a smooth
// programmatic scroll, and their scroll is deliberate).
export function noteRealScrollInput(state: ScrollIntentState, nowMs: number): ScrollIntentState {
  return {
    ...state,
    lastRealInputAtMs: nowMs,
    suppressedUntilMs: Number.NEGATIVE_INFINITY,
    inputSeq: state.inputSeq + 1,
  };
}

export function noteTouchScrollSession(
  state: ScrollIntentState,
  active: boolean,
  nowMs: number,
): ScrollIntentState {
  return active
    ? { ...state, touchSession: true, lastRealInputAtMs: nowMs, inputSeq: state.inputSeq + 1 }
    : { ...state, touchSession: false, lastRealInputAtMs: nowMs, inputSeq: state.inputSeq + 1 };
}

// Mark a programmatic scroll before it moves the position. Smooth scrolls get
// a long window; each suppressed event extends it while events keep flowing,
// so arbitrarily long glides stay classified for their whole duration.
export function noteProgrammaticScroll(
  state: ScrollIntentState,
  nowMs: number,
  options?: { smooth?: boolean },
): ScrollIntentState {
  const windowMs = options?.smooth ? PROGRAMMATIC_SCROLL_SMOOTH_MS : PROGRAMMATIC_SCROLL_INSTANT_MS;
  return { ...state, suppressedUntilMs: Math.max(state.suppressedUntilMs, nowMs + windowMs) };
}

// Mark a layout change (resize, visual viewport, observer) that can clamp or
// shift the scroll position without any user gesture.
export function noteLayoutScrollGuard(state: ScrollIntentState, nowMs: number): ScrollIntentState {
  return {
    ...state,
    suppressedUntilMs: Math.max(state.suppressedUntilMs, nowMs + LAYOUT_SCROLL_GUARD_MS),
  };
}

// Classify one scroll event and advance the guard. Deliberate events refresh
// the real-input timestamp and clear suppression; suppressed events extend
// the suppression window while they keep flowing.
export function reduceScrollIntent(input: { state: ScrollIntentState; nowMs: number }): {
  state: ScrollIntentState;
  deliberate: boolean;
} {
  const { state, nowMs } = input;
  const realInputEvidence =
    state.touchSession || nowMs - state.lastRealInputAtMs <= REAL_SCROLL_INPUT_WINDOW_MS;
  const deliberate = realInputEvidence || nowMs > state.suppressedUntilMs;
  if (deliberate) {
    return {
      state: {
        ...state,
        // Only real input evidence arms the real-input window. The
        // default-deliberate fallback (no suppression active) also covers
        // layout clamps, and refreshing the window there would let one
        // misclassified layout event classify the next 250ms of layout
        // movement as player input too, overriding an active layout guard.
        lastRealInputAtMs: realInputEvidence ? nowMs : state.lastRealInputAtMs,
        suppressedUntilMs: Number.NEGATIVE_INFINITY,
      },
      deliberate: true,
    };
  }
  return {
    state: { ...state, suppressedUntilMs: nowMs + PROGRAMMATIC_SCROLL_SETTLE_MS },
    deliberate: false,
  };
}

// ---------------------------------------------------------------------------
// Phone action bar (item 4, A2): a gradual open proportion p in 0..1.
//
// p depends only on where the story's end sits relative to the top of the
// COMPACT bar. Raising the bar shrinks the story area from the bottom but does
// not move the text or change that relative position, so the bar cannot feed
// back into itself and flap. The ramp is longer than the bar's growth, so a
// visible line is never covered while scrolling down.
// ---------------------------------------------------------------------------

// Ramp length: at least 300px, or 1.5x the bar's growth, whichever is longer.
export const PHONE_BAR_RAMP_MIN_PX = 300;
export const PHONE_BAR_RAMP_GROWTH_FACTOR = 1.5;

// Inert thresholds: the open part is inert below p=0.2, the strip above p=0.8.
// Mid-ramp both regions stay usable.
export const PHONE_BAR_OPEN_INERT_BELOW = 0.2;
export const PHONE_BAR_STRIP_INERT_ABOVE = 0.8;

// A tapped-open bar releases after this much intentional upward scroll.
export const PHONE_BAR_RELEASE_SCROLL_PX = 56;

// Tap, Hide and send animate for 240ms; scroll-driven changes have no
// transition; reduced motion is instant.
export const PHONE_BAR_ANIMATE_MS = 240;

// At the very end, a released tapped-open bar stays at p=1 until the end has
// moved the bar's growth plus this many px, then lowers over the ramp. The
// stream's bottom padding is set to this same value so the measured story-end
// position produces exactly this geometry.
export const PHONE_BAR_END_RELEASE_EXTRA_PX = 48;

// The ramp length for a given bar growth (open height minus strip height).
export function phoneBarRampPx(barGrowthPx: number): number {
  return Math.max(PHONE_BAR_RAMP_MIN_PX, PHONE_BAR_RAMP_GROWTH_FACTOR * Math.max(0, barGrowthPx));
}

// Scroll-driven p: where the story end sits relative to the compact bar top.
// storyEndBelowCompactTopPx is how far the end is BELOW the compact bar top
// (negative when the end is above it). p starts at 0 when the end is one ramp
// below that point and reaches 1 when the end reaches it.
export function phoneBarScrollProgress(input: { storyEndBelowCompactTopPx: number; rampPx: number }): number {
  const { storyEndBelowCompactTopPx: x, rampPx } = input;
  if (rampPx <= 0) return x <= 0 ? 1 : 0;
  return Math.min(1, Math.max(0, (rampPx - x) / rampPx));
}

// Inert state for the two traded regions at a given p.
export function phoneBarInertState(p: number): { openInert: boolean; stripInert: boolean } {
  return {
    openInert: p < PHONE_BAR_OPEN_INERT_BELOW,
    stripInert: p > PHONE_BAR_STRIP_INERT_ABOVE,
  };
}

// Bar modes. "follow" tracks scrollProgress; "pinned" is tapped-open at p=1;
// "hidden" is Hide-tapped at p=0 until the player leaves the end.
//
// There is no separate at-end hold mode: follow mode's own clamping already
// produces the designed at-end behavior from the ACTUAL story-end position.
// At the real end (scrolled to the bottom with the bar open) the story end
// sits the bar's growth plus PHONE_BAR_END_RELEASE_EXTRA_PX (48px, matching
// the stream's bottom padding) above the compact bar top, so p stays 1 through
// exactly that much upward movement and then lowers gradually over the ramp.
// A release hands off to follow while p is still 1, so there is never a snap
// from p=1 to the ordinary follow value; mid-story the follow value is below
// 1, so the bar lowers at once.
export type PhoneBarMode = "follow" | "pinned" | "hidden";

export interface PhoneBarState {
  mode: PhoneBarMode;
  // Upward scroll accumulation toward the 56px release threshold.
  upRunPx: number;
  lastScrollTop: number;
}

export function initialPhoneBarState(): PhoneBarState {
  return {
    mode: "follow",
    upRunPx: 0,
    lastScrollTop: 0,
  };
}

// Pure reducer for phone bar events. Scroll events carry the current scrollTop
// and the scroll-driven progress. Only DELIBERATE user scroll events may be
// reduced here (see the scroll intent guard above); programmatic and
// layout-induced scrolls arrive as "scroll-position" syncs that keep
// lastScrollTop honest without counting as gestures, so the next deliberate
// delta is measured from the real position.
export function phoneBarReduce(input: {
  state: PhoneBarState;
  event:
    | { kind: "scroll"; scrollTop: number; scrollProgress: number }
    | { kind: "scroll-position"; scrollTop: number }
    | { kind: "strip-tap"; scrollTop: number }
    | { kind: "hide" }
    | { kind: "send" };
}): PhoneBarState {
  const { state, event } = input;
  switch (event.kind) {
    case "strip-tap":
      return {
        ...state,
        mode: "pinned",
        upRunPx: 0,
        lastScrollTop: event.scrollTop,
      };
    case "hide":
      return {
        ...state,
        mode: "hidden",
        upRunPx: 0,
      };
    case "send":
      return {
        ...state,
        mode: "follow",
        upRunPx: 0,
      };
    case "scroll-position":
      // Programmatic/layout movement: sync the position and break any
      // accumulation run, but never count it toward the release threshold.
      return { ...state, upRunPx: 0, lastScrollTop: event.scrollTop };
    case "scroll": {
      const dy = event.scrollTop - state.lastScrollTop;
      const next: PhoneBarState = { ...state, lastScrollTop: event.scrollTop };
      if (state.mode === "pinned") {
        // Accumulate intentional upward scroll; reset on downward movement.
        if (dy < 0) {
          next.upRunPx = state.upRunPx + -dy;
          if (next.upRunPx >= PHONE_BAR_RELEASE_SCROLL_PX) {
            // Released after 56px of deliberate upward scroll. Follow mode
            // takes over from the actual story-end position: at the very end
            // its clamping keeps p=1 until the end reaches the compact bar
            // top and then lowers over the ramp (no snap); mid-story it
            // lowers at once.
            next.mode = "follow";
            next.upRunPx = 0;
          }
        } else {
          next.upRunPx = 0;
        }
      } else if (state.mode === "hidden") {
        // Re-arm when the player leaves the end (progress returns to 0).
        if (event.scrollProgress <= 0) {
          next.mode = "follow";
        }
      }
      return next;
    }
  }
}

// Target p for the current state. Busy (writing) forces compact; a focused
// textarea pins the bar open; otherwise the mode decides.
export function phoneBarTargetP(input: {
  state: PhoneBarState;
  busy: boolean;
  textareaFocused: boolean;
  scrollProgress: number;
}): number {
  if (input.busy) return 0;
  if (input.textareaFocused) return 1;
  switch (input.state.mode) {
    case "pinned":
      return 1;
    case "hidden":
      return 0;
    case "follow":
      return input.scrollProgress;
  }
}

// ---------------------------------------------------------------------------
// The sign (item 5): a quiet pill at the bottom edge of the visible story,
// above the fade, on the live page only. It replaces the dock-foot
// latest-turn button on live pages; earlier pages keep their page-bar link.
// ---------------------------------------------------------------------------

export type SignKind = "latest" | "new-turn" | "writing" | "failed";

export interface SignModel {
  kind: SignKind;
  label: string;
  // "turn" scrolls to a Turn's first line; "block" scrolls to the waiting or
  // failure block. The target element is resolved by the caller.
  target: "turn" | "block";
  amber: boolean;
}

// One timer home: while a turn is being written, the elapsed time shows in
// the waiting block when that block is visible, and in the sign when it is
// not. The two never show together and the strip shows none. When nothing is
// being written there is no timer anywhere ("none").
export function signTimerHome(input: {
  writing: boolean;
  waitingBlockVisible: boolean;
}): "block" | "sign" | "none" {
  if (!input.writing) return "none";
  return input.waitingBlockVisible ? "block" : "sign";
}

// New-turn sign eligibility. Two sources, either is enough:
// - the in-memory arrival marker (a Turn arrived while the reader was away
//   and its first line has not been seen yet; the caller clears the marker
//   when that first line comes into view), or
// - current read state plus target visibility: the latest Turn is unread
//   and its first line is out of view.
// The second source derives eligibility from read state and away/target
// visibility instead of mount-local memory, so the sign still offers
// "New turn ↓" after leaving and reopening Tavola and after an Engine
// restart/remount. A visible target needs no sign; an unread latest Turn
// while rereading must offer New turn. Read state alone never raises the
// sign while its target first line is on screen.
// Both mount-local exclusions keep the sources honest within one mount,
// where read state lags first-line visibility by design (a Turn counts read
// only when its bottom passes the reading line). latestOwnSend is absolute:
// a Turn the player just sent themselves (an own Say/Do send, Retry, or
// Check again) never shows New turn from EITHER source, regardless of
// overlays — Latest turn may while the reader is below. latestCleared makes
// marker clearing monotonic — once the arrival marker was cleared for a Turn
// (its first line came into view), the derived source never re-raises New
// turn for that Turn on a later scroll back. After a remount both memories
// are gone, so the derived source falls back to read state plus visibility
// as designed.
export function unreadArrivalSignEligible(input: {
  hasArrivalMarker: boolean;
  hasLatestTurn: boolean;
  latestTurnRead: boolean;
  latestFirstLineVisible: boolean;
  latestOwnSend?: boolean;
  latestCleared?: boolean;
}): boolean {
  if (input.latestOwnSend === true) return false;
  if (input.hasArrivalMarker) return true;
  if (!input.hasLatestTurn || input.latestTurnRead) return false;
  if (input.latestCleared === true) return false;
  return !input.latestFirstLineVisible;
}

// The in-memory New-turn arrival marker belongs to one campaign and durable
// line and is honoured only while its Turn is on the current loaded chain. A
// campaign or line change clears it, and a marker whose Turn left the chain
// (line switch, diverged head move) is ignored, so sign eligibility and
// activation fall back to the actual current latest Turn.
export function reconcileUnreadArrivedMarker(input: {
  markerTurnId: string | null;
  scopeChanged: boolean;
  chainTurnIds: ReadonlySet<string>;
}): string | null {
  if (input.markerTurnId === null) return null;
  if (input.scopeChanged) return null;
  return input.chainTurnIds.has(input.markerTurnId) ? input.markerTurnId : null;
}

// An arrival marker records a Turn that arrived while the reader was away. It
// is recorded only for a genuine append on the same campaign and line: the
// previous latest Turn still on the current loaded chain. A campaign or line
// change records no marker even when the previous latest Turn remains on the
// new chain (a shared chain), and a chain replacement within one line
// (diverged head move) records none either, so the sign falls back to the
// actual current latest Turn instead of a stale arrival.
export function shouldRecordArrivalMarker(input: {
  previousLatestTurnId: string | null;
  chainTurnIds: ReadonlySet<string>;
  scopeChanged: boolean;
}): boolean {
  if (input.scopeChanged) return false;
  if (input.previousLatestTurnId === null) return true;
  return input.chainTurnIds.has(input.previousLatestTurnId);
}

// The New-turn arrival baseline: the previous latest Turn ID kept TOGETHER
// with the campaign and durable line scope it was processed under, as one
// object. A campaign or line change cannot consume the new scope against the
// previous chain, because the baseline advances only when the arrival effect
// processes a page that reflects the current scope.
export interface ArrivalBaseline {
  campaignId: string;
  lineKey: string;
  latestTurnId: string | null;
}

export type ArrivalRunKind = "initial" | "arrival" | "none";

export interface ArrivalRunDecision {
  baseline: ArrivalBaseline;
  kind: ArrivalRunKind;
  scopeChanged: boolean;
  previousLatestTurnId: string | null;
  recordMarker: boolean;
}

// One arrival-effect run, decided purely so the two-phase render timing is
// testable without a component harness. scopeCurrent is false while a
// campaign or line change's replacement chunks are still in flight and the
// loaded page still shows the previous chain; such a run consumes nothing,
// so the baseline still names the previous scope and latest Turn when the
// replacement chain arrives and the switch records no marker even on a
// shared chain. A run that processes a page advances the scope and the
// latest Turn ID together; a scope change whose page ends at the same latest
// Turn (a shared tip keeps one loaded chain) advances the scope alone, so a
// later genuine append on the new line still records normally.
export function decideArrivalRun(input: {
  baseline: ArrivalBaseline;
  campaignId: string;
  lineKey: string;
  lastTurnId: string;
  chainTurnIds: ReadonlySet<string>;
  isLiveView: boolean;
  initialFramed: boolean;
  scopeCurrent: boolean;
}): ArrivalRunDecision {
  if (!input.scopeCurrent) {
    return {
      baseline: input.baseline,
      kind: "none",
      scopeChanged: false,
      previousLatestTurnId: input.baseline.latestTurnId,
      recordMarker: false,
    };
  }
  const scopeChanged =
    input.baseline.campaignId !== input.campaignId || input.baseline.lineKey !== input.lineKey;
  if (!input.initialFramed) {
    return {
      baseline: {
        campaignId: input.campaignId,
        lineKey: input.lineKey,
        latestTurnId: input.lastTurnId,
      },
      kind: "initial",
      scopeChanged,
      previousLatestTurnId: null,
      recordMarker: false,
    };
  }
  if (input.baseline.latestTurnId === input.lastTurnId) {
    return {
      baseline: scopeChanged
        ? {
            campaignId: input.campaignId,
            lineKey: input.lineKey,
            latestTurnId: input.baseline.latestTurnId,
          }
        : input.baseline,
      kind: "none",
      scopeChanged,
      previousLatestTurnId: input.baseline.latestTurnId,
      recordMarker: false,
    };
  }
  if (!input.isLiveView) {
    // Reading an earlier page: the baseline stays put so the live page
    // processes the arrival when it is shown again.
    return {
      baseline: input.baseline,
      kind: "none",
      scopeChanged,
      previousLatestTurnId: input.baseline.latestTurnId,
      recordMarker: false,
    };
  }
  const previousLatestTurnId = input.baseline.latestTurnId;
  return {
    baseline: {
      campaignId: input.campaignId,
      lineKey: input.lineKey,
      latestTurnId: input.lastTurnId,
    },
    kind: "arrival",
    scopeChanged,
    previousLatestTurnId,
    recordMarker: shouldRecordArrivalMarker({
      previousLatestTurnId,
      chainTurnIds: input.chainTurnIds,
      scopeChanged,
    }),
  };
}

// Build the sign model from the current state. Priority: writing (when the
// waiting block is out of view) > failed (when the failure block is out of
// view) > new-turn (a Turn arrived while the reader was away and its first
// line is not yet visible) > latest (rereading older Turns away from the
// bottom). Returns null when no sign should show.
//
// "New turn" comes from unreadArrivalSignEligible: the in-memory arrival
// marker, or an unread latest Turn whose first line is out of view. A
// latest Turn that is simply unread while its first line is on screen
// never shows a sign. The caller clears the arrival marker when the target
// Turn's first line comes into view.
export function signModel(input: {
  isLiveView: boolean;
  overlayOpen: boolean;
  pendingCheckVisible: boolean;
  welcomeBackOpen: boolean;
  writing: boolean;
  waitingBlockVisible: boolean;
  elapsedText: string;
  failed: boolean;
  failureBlockVisible: boolean;
  // True only when a Turn arrived while the reader was away AND its target
  // first line is not yet visible. Never derived from read state alone.
  hasArrivedUnread: boolean;
  readingEarlierTurns: boolean;
  distFromBottom: number;
  atBottomPx?: number;
}): SignModel | null {
  if (!input.isLiveView) return null;
  if (input.overlayOpen || input.pendingCheckVisible || input.welcomeBackOpen) return null;
  if (input.writing && !input.waitingBlockVisible) {
    return {
      kind: "writing",
      label: `Writing the story · ${input.elapsedText} ↓`,
      target: "block",
      amber: true,
    };
  }
  if (input.failed && !input.failureBlockVisible) {
    return { kind: "failed", label: "The turn was not written ↓", target: "block", amber: false };
  }
  if (input.hasArrivedUnread) {
    return { kind: "new-turn", label: "New turn ↓", target: "turn", amber: true };
  }
  const atBottom = input.distFromBottom <= (input.atBottomPx ?? READ_AT_BOTTOM_PX);
  if (input.readingEarlierTurns && !atBottom) {
    return { kind: "latest", label: "Latest turn ↓", target: "turn", amber: false };
  }
  return null;
}

// Initial read mark seeded for a brand-new line branched at fromTurnId from a
// source line's mark: the contiguous read prefix of the source line up to and
// including fromTurnId only when that prefix is fully read. No unread or later
// Turn becomes read; branching at an unread Turn never unlocks its passage.
export function initialBranchLineReadMark(input: {
  chainTurns: readonly ReadChainTurn[];
  sourceReadMark: ReadLineMark | null;
  fromTurnId: string;
  now?: number;
}): ReadLineMark | null {
  if (!input.sourceReadMark) return null;
  const fromIndex = input.chainTurns.findIndex((turn) => turn.id === input.fromTurnId);
  if (fromIndex < 0) return null;
  const flags = readTurnFlagsForChain(input.chainTurns, input.sourceReadMark);
  let lastContiguous = -1;
  for (let i = 0; i <= fromIndex; i += 1) {
    if (flags[i] !== true) break;
    lastContiguous = i;
  }
  if (lastContiguous < 0) return null;
  const anchor = input.chainTurns[lastContiguous];
  if (!anchor) return null;
  return {
    turnId: anchor.id,
    storyPoint: anchor.storyPoint,
    ids: [],
    chainIds: cpChainIdsUpToIndex(input.chainTurns, lastContiguous),
    maxCreatedAt: cpMaxCreatedAtThrough(input.chainTurns, lastContiguous),
    updatedAt: input.now ?? Date.now(),
  };
}

export interface TurnJumpStepInput<TTarget> {
  attempt: number;
  maxAttempts: number;
  alreadyScrolled: boolean;
  target: TTarget | null;
  scrollTargetIntoView: (target: TTarget) => void;
  focusArticle: boolean;
  safeToFocus: boolean;
  focusTarget: (target: TTarget) => void;
  isTargetFocused: () => boolean;
}

export interface TurnJumpStepResult {
  nextAction: "retry" | "done";
  scrolled: boolean;
  focused: boolean;
}

// One bounded step of a turn jump. Scrolls on the first step where the target
// node actually exists (even when a delayed chapter load makes that a later
// retry), then focuses without scrolling again on later focus retries.
export function stepTurnJump<TTarget>(input: TurnJumpStepInput<TTarget>): TurnJumpStepResult {
  const target = input.target;
  if (!target) {
    return {
      nextAction: input.attempt < input.maxAttempts ? "retry" : "done",
      scrolled: input.alreadyScrolled,
      focused: false,
    };
  }
  let scrolled = input.alreadyScrolled;
  if (!scrolled) {
    input.scrollTargetIntoView(target);
    scrolled = true;
  }
  if (!input.focusArticle || !input.safeToFocus) {
    return { nextAction: "done", scrolled, focused: false };
  }
  input.focusTarget(target);
  const focused = input.isTargetFocused();
  if (!focused && input.attempt < input.maxAttempts) {
    return { nextAction: "retry", scrolled, focused: false };
  }
  return { nextAction: "done", scrolled, focused };
}

// ---------------------------------------------------------------------------
// Composer drafts: keyed by campaign (storage key) and durable line + head Turn.
// ---------------------------------------------------------------------------

export interface DraftEntry {
  lineKey: string;
  headTurnId: string;
  kind: "say" | "do";
  text: string;
  updatedAt: number;
}

export interface StoredDraftMap {
  v: 1;
  entries: DraftEntry[];
}

export function draftsStorageKey(campaignId: string): string {
  return `${DRAFTS_STORAGE_PREFIX}${campaignId}`;
}

export function emptyStoredDraftMap(): StoredDraftMap {
  return { v: 1, entries: [] };
}

export function composerDraftSlotKey(activeLineId: string | null, headTurnId: string): string {
  return `${lineKeyForLineId(activeLineId)}|${headTurnId}`;
}

function cpNormalizeDraftText(text: string): string {
  return truncateCodePoints(text, PROBE_LIMITS.actionTextMax);
}

function cpCleanDraftEntry(raw: DraftEntry): DraftEntry | null {
  if (!cpIsValidLineKey(raw.lineKey)) return null;
  if (!isValidTurnId(raw.headTurnId)) return null;
  const kind = raw.kind === "do" ? "do" : raw.kind === "say" ? "say" : null;
  if (kind === null || typeof raw.text !== "string") return null;
  const text = cpNormalizeDraftText(raw.text);
  if (text.trim().length === 0) return null;
  const updatedAt = cpIsFiniteNonNegative(raw.updatedAt) ? raw.updatedAt : 0;
  return { lineKey: raw.lineKey, headTurnId: raw.headTurnId, kind, text, updatedAt };
}

function cpNormalizeDraftEntries(entries: readonly DraftEntry[]): DraftEntry[] {
  const bySlot = new Map<string, DraftEntry>();
  for (const raw of entries) {
    const clean = cpCleanDraftEntry(raw);
    if (!clean) continue;
    const key = `${clean.lineKey}|${clean.headTurnId}`;
    const existing = bySlot.get(key);
    if (!existing || clean.updatedAt >= existing.updatedAt) bySlot.set(key, clean);
  }
  const sorted = Array.from(bySlot.values()).sort(
    (a, b) =>
      b.updatedAt - a.updatedAt ||
      `${a.lineKey}|${a.headTurnId}`.localeCompare(`${b.lineKey}|${b.headTurnId}`),
  );
  const perLine = new Map<string, number>();
  const kept: DraftEntry[] = [];
  for (const entry of sorted) {
    if (kept.length >= MAX_DRAFTS_PER_CAMPAIGN) break;
    const count = perLine.get(entry.lineKey) ?? 0;
    if (count >= MAX_DRAFTS_PER_LINE) continue;
    perLine.set(entry.lineKey, count + 1);
    kept.push(entry);
  }
  return kept;
}

export function parseStoredDraftMap(raw: string | null): StoredDraftMap {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > DRAFTS_MAX_JSON_CHARS) {
    return emptyStoredDraftMap();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return emptyStoredDraftMap();
  }
  if (!isRecord(parsed) || parsed.v !== 1 || !Array.isArray(parsed.entries)) {
    return emptyStoredDraftMap();
  }
  const rawEntries: DraftEntry[] = [];
  for (const item of parsed.entries) {
    if (!isRecord(item)) continue;
    rawEntries.push({
      lineKey: typeof item.lineKey === "string" ? item.lineKey : "",
      headTurnId: typeof item.headTurnId === "string" ? item.headTurnId : "",
      kind: item.kind === "do" ? "do" : item.kind === "say" ? "say" : ("invalid" as "say"),
      text: typeof item.text === "string" ? item.text : "",
      updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : 0,
    });
  }
  return { v: 1, entries: cpDraftEntriesWithinBudget(cpNormalizeDraftEntries(rawEntries)) };
}

function cpDraftEntriesWithinBudget(entries: readonly DraftEntry[]): DraftEntry[] {
  // entries are sorted newest-first by cpNormalizeDraftEntries. Binary-search
  // the longest newest-first prefix whose JSON fits the parser's char budget so
  // deterministic oldest eviction preserves the active/newest draft and the
  // serializer can never emit JSON the parser would reject as empty.
  const list = entries.slice();
  if (JSON.stringify({ v: 1, entries: list }).length <= DRAFTS_MAX_JSON_CHARS) return list;
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const raw = JSON.stringify({ v: 1, entries: list.slice(0, mid) });
    if (raw.length <= DRAFTS_MAX_JSON_CHARS) lo = mid;
    else hi = mid - 1;
  }
  return list.slice(0, lo);
}

export function serializeStoredDraftMap(map: StoredDraftMap): string {
  const entries = cpDraftEntriesWithinBudget(cpNormalizeDraftEntries(map.entries));
  return JSON.stringify({ v: 1, entries });
}

export function draftMapGet(
  map: StoredDraftMap,
  activeLineId: string | null,
  headTurnId: string,
): ComposerDraftState | null {
  const lineKey = lineKeyForLineId(activeLineId);
  for (const entry of map.entries) {
    if (entry.lineKey === lineKey && entry.headTurnId === headTurnId) {
      return { kind: entry.kind, text: entry.text };
    }
  }
  return null;
}

export function draftMapPut(
  map: StoredDraftMap,
  input: {
    activeLineId: string | null;
    headTurnId: string;
    draft: ComposerDraftState;
    updatedAt: number;
  },
): StoredDraftMap {
  const lineKey = lineKeyForLineId(input.activeLineId);
  const rest = map.entries.filter(
    (entry) => !(entry.lineKey === lineKey && entry.headTurnId === input.headTurnId),
  );
  const clean = cpCleanDraftEntry({
    lineKey,
    headTurnId: input.headTurnId,
    kind: input.draft.kind === "do" ? "do" : "say",
    text: input.draft.text,
    updatedAt: input.updatedAt,
  });
  const next = clean ? [...rest, clean] : rest;
  return { v: 1, entries: cpNormalizeDraftEntries(next) };
}

export function draftMapRemove(
  map: StoredDraftMap,
  activeLineId: string | null,
  headTurnId: string,
): StoredDraftMap {
  const lineKey = lineKeyForLineId(activeLineId);
  const next = map.entries.filter((entry) => !(entry.lineKey === lineKey && entry.headTurnId === headTurnId));
  if (next.length === map.entries.length) return map;
  return { v: 1, entries: next };
}

function cpDraftMatchesAction(
  draft: ComposerDraftState | null,
  action: { kind: string; text?: string },
  actionText: string,
): boolean {
  return draft !== null && draft.kind === action.kind && draft.text.trim() === actionText;
}

// Drafts clear only when an ordinary Say/Do turn actually commits (not on a
// failed job, not on Retry, and not on Check again before the server confirms).
// Only the exact submission slot recorded in the request journal is eligible
// for clearing. Visible composer text clears only when the current line+head
// matches that submission slot AND kind/text still match the submitted action,
// so unsubmitted edits A->B and other-line drafts survive commit and Check again.
export function draftCommitClearPlan(
  action: { kind: string; text?: string } | null,
  input: {
    submittedSlot: { activeLineId: string | null; headTurnId: string | null } | null;
    storedAtSubmittedSlot: ComposerDraftState | null;
    currentLineId: string | null;
    currentHeadTurnId: string | null;
    currentDraft: ComposerDraftState;
  },
): { removeSubmittedDraft: boolean; clearComposerText: boolean } {
  if (!action || (action.kind !== "say" && action.kind !== "do")) {
    return { removeSubmittedDraft: false, clearComposerText: false };
  }
  const actionText = typeof action.text === "string" ? action.text.trim() : "";
  const submitted = input.submittedSlot;
  if (!submitted || submitted.headTurnId === null || actionText.length === 0) {
    return { removeSubmittedDraft: false, clearComposerText: false };
  }
  // Never delete a stored slot whose text has become a newer edit, and clear
  // visible composer independently of storage deletion so a null stored draft
  // with matching visible text still clears. A newer stored edit at that slot
  // blocks visible clearing too so storage edits are never contradicted.
  const storedMatches =
    input.storedAtSubmittedSlot !== null &&
    cpDraftMatchesAction(input.storedAtSubmittedSlot, action, actionText);
  const removeSubmittedDraft = storedMatches;
  const sameSlot =
    submitted.activeLineId === input.currentLineId && submitted.headTurnId === input.currentHeadTurnId;
  const clearComposerText =
    sameSlot &&
    cpDraftMatchesAction(input.currentDraft, action, actionText) &&
    (input.storedAtSubmittedSlot === null || storedMatches);
  return { removeSubmittedDraft, clearComposerText };
}

function cpSameDraftExact(a: ComposerDraftState | null, b: ComposerDraftState): boolean {
  return a !== null && a.kind === b.kind && a.text === b.text;
}

// Reconciles a correction draft carry after awaiting detail refresh. Re-reads
// both slots at the call site and decides from captured A, current old slot, and
// current new slot so edits typed during refresh (A->B) are carried forward
// rather than overwritten by our stale copy of A and lost on old-slot cleanup.
export function correctionDraftCarryReconcile(input: {
  capturedDraft: ComposerDraftState;
  oldSlotDraft: ComposerDraftState | null;
  newSlotDraft: ComposerDraftState | null;
  applyVisibleDraft: boolean;
}): {
  setNewDraft: boolean;
  newDraftValue: ComposerDraftState | null;
  clearNewDraft: boolean;
  clearOldDraft: boolean;
  visibleDraft: ComposerDraftState | null;
} {
  const cap = input.capturedDraft;
  const oldD = input.oldSlotDraft;
  const newD = input.newSlotDraft;
  const visible = (draft: ComposerDraftState) =>
    input.applyVisibleDraft ? { kind: draft.kind, text: draft.text } : null;

  if (oldD === null) {
    const clearNewDraft = cpSameDraftExact(newD, cap);
    return {
      setNewDraft: false,
      newDraftValue: null,
      clearNewDraft,
      clearOldDraft: false,
      visibleDraft: clearNewDraft ? visible({ kind: cap.kind, text: "" }) : null,
    };
  }
  if (cpSameDraftExact(oldD, cap)) {
    return {
      setNewDraft: false,
      newDraftValue: null,
      clearNewDraft: false,
      clearOldDraft: true,
      visibleDraft: input.applyVisibleDraft ? (newD ?? { kind: cap.kind, text: "" }) : null,
    };
  }
  // Old slot changed to newer B during refresh.
  const newSlotStillCopyOfA = newD === null || cpSameDraftExact(newD, cap);
  if (newSlotStillCopyOfA) {
    return {
      setNewDraft: true,
      newDraftValue: { kind: oldD.kind, text: oldD.text },
      clearNewDraft: false,
      clearOldDraft: true,
      visibleDraft: visible(oldD),
    };
  }
  // New slot has an independent edit D: preserve both B (old) and D (new).
  return {
    setNewDraft: false,
    newDraftValue: null,
    clearNewDraft: false,
    clearOldDraft: false,
    visibleDraft: visible(newD),
  };
}

// ---------------------------------------------------------------------------
// Visit state and Welcome back model (shared read mark only).
// ---------------------------------------------------------------------------

export interface VisitState {
  lastVisitAt: number | null;
  dismissedHeadTurnId: string | null;
  sessionToken: string | null;
}

export function visitStorageKey(campaignId: string): string {
  return `${VISIT_STORAGE_PREFIX}${campaignId}`;
}

export function emptyVisitState(): VisitState {
  return { lastVisitAt: null, dismissedHeadTurnId: null, sessionToken: null };
}

export function parseVisitState(raw: string | null): VisitState {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > VISIT_MAX_JSON_CHARS) {
    return emptyVisitState();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return emptyVisitState();
  }
  if (!isRecord(parsed)) return emptyVisitState();
  const lastVisitAt = cpIsFiniteNonNegative(parsed.lastVisitAt) ? parsed.lastVisitAt : null;
  const dismissedHeadTurnId = isValidTurnId(parsed.dismissedHeadTurnId) ? parsed.dismissedHeadTurnId : null;
  const sessionToken =
    typeof parsed.sessionToken === "string" &&
    parsed.sessionToken.length > 0 &&
    parsed.sessionToken.length <= 128
      ? parsed.sessionToken
      : null;
  return { lastVisitAt, dismissedHeadTurnId, sessionToken };
}

export function serializeVisitState(state: VisitState): string {
  return JSON.stringify({
    lastVisitAt: cpIsFiniteNonNegative(state.lastVisitAt) ? state.lastVisitAt : null,
    dismissedHeadTurnId: isValidTurnId(state.dismissedHeadTurnId) ? state.dismissedHeadTurnId : null,
    sessionToken:
      typeof state.sessionToken === "string" && state.sessionToken.length <= 128 ? state.sessionToken : null,
  });
}

export function shouldShowWelcomeBack(input: {
  freshMount: boolean;
  isLiveView: boolean;
  campaignTabPlay: boolean;
  jobActive: boolean;
  pendingCheckPresent: boolean;
  instantStaged: boolean;
  headTurnId: string | null;
  latestTurnId: string | null;
  lastReadTurnId: string | null;
  dismissedHeadTurnId: string | null;
  nowMs: number;
  lastVisitAt: number | null;
  browserRestart: boolean;
  hasDraftAtHead: boolean;
}): boolean {
  if (!input.freshMount || !input.isLiveView || !input.campaignTabPlay) return false;
  if (input.jobActive || input.pendingCheckPresent || input.instantStaged) return false;
  if (!input.headTurnId || !input.latestTurnId) return false;
  if (!input.lastReadTurnId) return false;
  if (input.dismissedHeadTurnId === input.headTurnId) return false;
  const unreadLatest = input.lastReadTurnId !== input.latestTurnId;
  const awayLongEnough =
    input.lastVisitAt !== null &&
    Number.isFinite(input.nowMs - input.lastVisitAt) &&
    input.nowMs - input.lastVisitAt >= VISIT_AWAY_MS;
  const restartWithDraft = input.browserRestart && input.hasDraftAtHead;
  return unreadLatest || awayLongEnough || restartWithDraft;
}

export interface WelcomeBackSourceTurn extends ReadChainTurn {
  recap: string;
  scene: { location: string; time: WorldTime };
  story: { number: number; chapter: number };
  chapterCard: { story: number; storyChapter: number } | null;
  hereNow: {
    people: readonly { id: string; label: string; known: boolean; role?: string }[];
    quests: readonly {
      id: string;
      title: string;
      status: string;
      objective: string;
      due?: WorldTime | null;
      dueShownStoryPoint?: number | null;
    }[];
    learned: readonly {
      id: string;
      kind: string;
      text: string;
      due?: WorldTime | null;
      dueShownStoryPoint?: number | null;
    }[];
  };
}

export interface WelcomeBackModel {
  anchorTurnId: string;
  lastReadTurnId: string;
  unread: boolean;
  newTurnLabel: string;
  primaryReadLabel: string;
  location: string;
  whenLine: string;
  people: { id: string; label: string }[];
  thread: { label: string; text: string } | null;
  showDraft: boolean;
  draftKindLabel: "Say" | "Do";
  draftText: string;
  recaps: { turnId: string; meta: string; recap: string }[];
}

const CP_FACT_KIND_LABEL: Record<string, string> = {
  clue: "Learned",
  injury: "Hurt",
  condition: "Condition",
  promise: "Promised",
  debt: "Owed",
  possession: "Carrying",
};

function cpTurnChapterNumbers(turn: WelcomeBackSourceTurn): { story: number; chapter: number } {
  if (turn.chapterCard) {
    return { story: turn.chapterCard.story, chapter: turn.chapterCard.storyChapter };
  }
  return { story: turn.story.number, chapter: turn.story.chapter };
}

function cpTurnTimeText(turn: { scene: { time: WorldTime } }): string {
  return formatWorldTime(turn.scene.time);
}

export function welcomeBackThreadLine(turn: WelcomeBackSourceTurn): { label: string; text: string } | null {
  const activeQuest = turn.hereNow.quests.find((quest) => quest.status === "active");
  if (activeQuest) {
    return { label: "Quest · Active", text: `${activeQuest.title}. ${activeQuest.objective}` };
  }
  const dueLine = worldDueLine({
    facts: turn.hereNow.learned.map((fact) => ({
      id: fact.id,
      text: fact.text,
      status: "active",
      due: fact.due ?? null,
      dueShownStoryPoint: fact.dueShownStoryPoint ?? null,
    })),
    quests: turn.hereNow.quests.map((quest) => ({
      id: quest.id,
      title: quest.title,
      status: quest.status,
      due: quest.due ?? null,
      dueShownStoryPoint: quest.dueShownStoryPoint ?? null,
    })),
  });
  if (dueLine) return { label: "Due", text: dueLine.replace(/^Due:\s*/, "") };
  const owed = turn.hereNow.learned.filter((fact) => fact.kind === "promise" || fact.kind === "debt");
  const lastOwed = owed[owed.length - 1];
  if (lastOwed) {
    return { label: CP_FACT_KIND_LABEL[lastOwed.kind] ?? "Promised", text: lastOwed.text };
  }
  const firstQuest = turn.hereNow.quests[0];
  if (firstQuest) {
    const statusLabel = playerQuestStatusLabel(firstQuest.status);
    return { label: `Quest · ${statusLabel}`, text: firstQuest.title };
  }
  return null;
}

export function lastReadIndexOnChain(
  chainTurns: readonly ReadChainTurn[],
  readMark: ReadLineMark | null,
): number {
  const flags = readTurnFlagsForChain(chainTurns, readMark);
  for (let i = flags.length - 1; i >= 0; i -= 1) if (flags[i]) return i;
  return -1;
}

// Builds the Welcome back view model strictly from read turns on the chain.
// Unread turns never contribute location, people, quests, records, or recaps.
export function buildWelcomeBackModel(input: {
  chainTurns: readonly WelcomeBackSourceTurn[];
  readMark: ReadLineMark | null;
  activeLineName: string | null;
  composer: ComposerDraftState;
  composerCanWrite: boolean;
}): WelcomeBackModel | null {
  const { chainTurns } = input;
  if (chainTurns.length === 0) return null;
  const anchorIdx = lastReadIndexOnChain(chainTurns, input.readMark);
  if (anchorIdx < 0) return null;
  const anchor = chainTurns[anchorIdx];
  const latest = chainTurns[chainTurns.length - 1];
  if (!anchor || !latest) return null;

  const unread = anchor.id !== latest.id;
  const ref = cpTurnChapterNumbers(anchor);
  const whenBase = `${cpTurnTimeText(anchor)} · Story ${ref.story} · Chapter ${ref.chapter}`;
  const whenLine = input.activeLineName ? `${whenBase} · ${input.activeLineName}` : whenBase;
  const thread = welcomeBackThreadLine(anchor);
  const showDraft = input.composerCanWrite && input.composer.text.trim().length > 0;

  const readRecaps: { turnId: string; meta: string; recap: string }[] = [];
  const flags = readTurnFlagsForChain(chainTurns, input.readMark);
  for (let i = 0; i <= anchorIdx && i < chainTurns.length; i += 1) {
    const turn = chainTurns[i];
    if (!turn || !flags[i]) continue;
    readRecaps.push({
      turnId: turn.id,
      meta: `Story point ${turn.storyPoint} · ${cpTurnTimeText(turn)} · ${turn.scene.location}`,
      recap: turn.recap,
    });
  }

  return {
    anchorTurnId: anchor.id,
    lastReadTurnId: anchor.id,
    unread,
    newTurnLabel: unread ? `New turn · Story point ${latest.storyPoint}` : "",
    primaryReadLabel: unread ? "Read the new turn" : "Read the last turn",
    location: anchor.scene.location,
    whenLine,
    people: anchor.hereNow.people.map((person) => ({ id: person.id, label: person.label })),
    thread,
    showDraft,
    draftKindLabel: input.composer.kind === "do" ? "Do" : "Say",
    draftText: showDraft ? input.composer.text : "",
    recaps: readRecaps.slice(-3),
  };
}

// ---------------------------------------------------------------------------
// Story so far rows and Find pool/search. Recaps and records come only from
// turns the shared read mark says the player has read.
// ---------------------------------------------------------------------------

export interface StorySoFarRecapRow {
  turnId: string;
  meta: string;
  recap: string | null;
  read: boolean;
  current: boolean;
}

export function storySoFarRecapRows(
  chainTurns: readonly (ReadChainTurn & { recap: string; scene: { location: string; time: WorldTime } })[],
  pageTurns: readonly { id: string }[],
  readMark: ReadLineMark | null,
  readingTurnId: string | null,
): StorySoFarRecapRow[] {
  const flags = readTurnFlagsForChain(chainTurns, readMark);
  const flagById = new Map<string, boolean>();
  chainTurns.forEach((turn, index) => flagById.set(turn.id, flags[index] === true));
  const byId = new Map<string, (typeof chainTurns)[number]>();
  for (const turn of chainTurns) byId.set(turn.id, turn);

  const rows: StorySoFarRecapRow[] = [];
  for (const pageTurn of pageTurns) {
    const turn = byId.get(pageTurn.id);
    if (!turn) continue;
    const read = flagById.get(turn.id) === true;
    rows.push({
      turnId: turn.id,
      // No-spoiler tightening over r20: unread rows show only a safe Story point
      // label, never their location or world-time metadata.
      meta: read ? `${cpTurnTimeText(turn)} · ${turn.scene.location}` : `Story point ${turn.storyPoint}`,
      recap: read ? turn.recap : null,
      read,
      current: readingTurnId !== null && turn.id === readingTurnId,
    });
  }
  return rows;
}

export type FindGroupKey = "recaps" | "learned" | "carry" | "people";

export interface FindItem {
  key: string;
  meta: string;
  text: string;
  sub?: string;
  matchText: string;
  action: { kind: "turn"; turnId: string } | { kind: "person"; turnId: string; personId: string };
}

export interface FindPool {
  recaps: FindItem[];
  learned: FindItem[];
  carry: FindItem[];
  people: FindItem[];
  searchedRecaps: number;
  reachedPageTurnCount: number;
  oldestSearchedStoryPoint: number | null;
}

export interface FindSourceTurn extends WelcomeBackSourceTurn {
  hereNow: WelcomeBackSourceTurn["hereNow"] & {
    carrying: readonly string[];
  };
}

export function buildFindPool(input: {
  chainTurns: readonly FindSourceTurn[];
  pageTurns: readonly FindSourceTurn[];
  readMark: ReadLineMark | null;
  isLiveView: boolean;
}): FindPool {
  const chainFlags = readTurnFlagsForChain(input.chainTurns, input.readMark);
  const chainFlagById = new Map<string, boolean>();
  input.chainTurns.forEach((turn, index) => chainFlagById.set(turn.id, chainFlags[index] === true));

  const currentPageIds = new Set(input.pageTurns.map((turn) => turn.id));
  const recapSources = input.isLiveView ? input.chainTurns : input.pageTurns;
  // Search every loaded read recap in the pool before any group cap; never drop
  // older recaps to a fixed pool window that could hide the only match.
  const readRecapTurns = recapSources.filter((turn) => chainFlagById.get(turn.id) === true);
  const reachedPageTurnCount = input.pageTurns.filter((turn) => chainFlagById.get(turn.id) === true).length;
  const pool: FindPool = {
    recaps: [],
    learned: [],
    carry: [],
    people: [],
    searchedRecaps: readRecapTurns.length,
    reachedPageTurnCount,
    oldestSearchedStoryPoint: readRecapTurns[0]?.storyPoint ?? null,
  };
  readRecapTurns.forEach((turn, index) => {
    const ref = cpTurnChapterNumbers(turn);
    const meta =
      input.isLiveView && !currentPageIds.has(turn.id)
        ? `Story ${ref.story} · Chapter ${ref.chapter} · Story point ${turn.storyPoint} · ${cpTurnTimeText(turn)} · ${turn.scene.location}`
        : `Story point ${turn.storyPoint} · ${cpTurnTimeText(turn)} · ${turn.scene.location}`;
    pool.recaps.push({
      key: `recap:${turn.id}:${index}`,
      meta,
      text: turn.recap,
      matchText: `${meta} ${turn.recap}`,
      action: { kind: "turn", turnId: turn.id },
    });
  });

  // Reached turns on the page on screen only: never head state and never an
  // unread or concealed turn's snapshot.
  const reachedPageTurns = input.pageTurns.filter((turn) => chainFlagById.get(turn.id) === true);
  const knowledgeTurn = reachedPageTurns[reachedPageTurns.length - 1];
  if (!knowledgeTurn) return pool;

  knowledgeTurn.hereNow.learned.forEach((fact, index) => {
    const source =
      reachedPageTurns.find((turn) => turn.hereNow.learned.some((entry) => entry.id === fact.id)) ??
      knowledgeTurn;
    const meta = `${CP_FACT_KIND_LABEL[fact.kind] ?? "Learned"} · ${cpTurnTimeText(source)}`;
    pool.learned.push({
      key: `learned:${fact.id}:${index}`,
      meta,
      text: fact.text,
      matchText: `${meta} ${fact.text}`,
      action: { kind: "turn", turnId: source.id },
    });
  });

  knowledgeTurn.hereNow.carrying.forEach((text, index) => {
    const source = reachedPageTurns.find((turn) => turn.hereNow.carrying.includes(text)) ?? knowledgeTurn;
    const meta = `Carrying · ${cpTurnTimeText(source)}`;
    pool.carry.push({
      key: `carry:${index}:${text.slice(0, 24)}`,
      meta,
      text,
      matchText: `${meta} ${text}`,
      action: { kind: "turn", turnId: source.id },
    });
  });

  const peopleById = new Map<string, { label: string; sub: string; turnId: string }>();
  for (const turn of reachedPageTurns) {
    for (const person of turn.hereNow.people) {
      peopleById.set(person.id, {
        label: person.label,
        sub: person.known && person.role ? person.role : "",
        turnId: turn.id,
      });
    }
  }
  let personIndex = 0;
  for (const [personId, entry] of peopleById) {
    const presentNow = knowledgeTurn.hereNow.people.some((person) => person.id === personId);
    const meta = `${presentNow ? "With you" : "Known so far"} · ${cpTurnTimeText(knowledgeTurn)}`;
    pool.people.push({
      key: `person:${personId}:${personIndex}`,
      meta,
      text: entry.label,
      sub: entry.sub,
      matchText: `${meta} ${entry.label} ${entry.sub}`,
      action: { kind: "person", turnId: entry.turnId, personId },
    });
    personIndex += 1;
  }

  return pool;
}

export function findSearchHint(isLiveView: boolean): string {
  return isLiveView
    ? "Searches recaps you have read here and in earlier chapters, and Learned, Carrying and people from turns you have reached on this page."
    : "Searches recaps you have read on this page, and Learned, Carrying and people from turns you have reached here. Later pages stay hidden.";
}

export function findEmptySearchCopy(isLiveView: boolean): string {
  return isLiveView
    ? "Recaps from turns you have read here and in earlier chapters, and Learned, Carrying and people from turns you have reached on this page, are searched."
    : "This page's recaps you have read, and Learned, Carrying and people from turns you have reached here, are searched.";
}

// Exact searched/omitted scope while an older source window remains unloaded.
export function findPartialScopeText(input: {
  searchedRecaps: number;
  reachedPageTurnCount: number;
  oldestSearchedStoryPoint: number | null;
}): string {
  const recapsText = `${input.searchedRecaps} ${input.searchedRecaps === 1 ? "read recap" : "read recaps"}`;
  const turnsText = `${input.reachedPageTurnCount} ${
    input.reachedPageTurnCount === 1 ? "reached turn" : "reached turns"
  } on this page`;
  if (input.oldestSearchedStoryPoint === null) {
    return `Searched ${turnsText}; no loaded recaps are in scope yet. Turns before this window are omitted until loaded.`;
  }
  return `Searched ${recapsText} and ${turnsText} back to Story point ${input.oldestSearchedStoryPoint}. Earlier turns before Story point ${input.oldestSearchedStoryPoint} are omitted until loaded.`;
}

export function findTokensFor(query: string): string[] {
  return query
    .slice(0, MAX_FIND_QUERY_CHARS)
    .toLowerCase()
    .trim()
    .split(/\s+/u)
    .filter((token) => token.length > 0)
    .slice(0, MAX_FIND_TOKENS);
}

export function createFindTextCache(maxEntries = FIND_TEXT_CACHE_MAX): {
  lower: (text: string) => string;
} {
  const bound = Math.max(32, Math.floor(maxEntries));
  const map = new Map<string, string>();
  return {
    lower(text: string): string {
      const hit = map.get(text);
      if (hit !== undefined) return hit;
      const value = text.toLowerCase();
      if (map.size >= bound) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
      }
      map.set(text, value);
      return value;
    },
  };
}

export interface HighlightSegment {
  text: string;
  match: boolean;
}

// Splits text into plain and highlighted ranges without regular expressions
// built from user input. Overlapping token matches merge cleanly.
export function highlightSegments(text: string, tokens: readonly string[]): HighlightSegment[] {
  if (text.length === 0) return [];
  const cleanTokens = tokens
    .filter((token) => token.length > 0)
    .slice(0, MAX_FIND_TOKENS)
    .sort((a, b) => b.length - a.length);
  if (cleanTokens.length === 0) return [{ text, match: false }];
  const lower = text.toLowerCase();
  const ranges: [number, number][] = [];
  for (const token of cleanTokens) {
    const needle = token.toLowerCase();
    if (!needle) continue;
    let from = 0;
    while (from < lower.length) {
      const at = lower.indexOf(needle, from);
      if (at < 0) break;
      ranges.push([at, at + needle.length]);
      from = at + Math.max(1, needle.length);
      if (ranges.length >= 1_000) break;
    }
  }
  if (ranges.length === 0) return [{ text, match: false }];
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: [number, number][] = [];
  for (const [start, end] of ranges) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  const out: HighlightSegment[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) out.push({ text: text.slice(cursor, start), match: false });
    out.push({ text: text.slice(start, end), match: true });
    cursor = end;
  }
  if (cursor < text.length) out.push({ text: text.slice(cursor), match: false });
  return out;
}

export interface FindResultGroup {
  key: FindGroupKey;
  title: string;
  total: number;
  items: FindItem[];
}

export interface FindSearchResult {
  groups: FindResultGroup[];
  totalMatches: number;
  truncated: boolean;
}

export const EMPTY_FIND_RESULT: FindSearchResult = {
  groups: [],
  totalMatches: 0,
  truncated: false,
};

export function searchFindPool(
  pool: FindPool,
  query: string,
  options?: {
    cache?: { lower: (text: string) => string };
    maxPerGroup?: number;
  },
): FindSearchResult {
  const tokens = findTokensFor(query);
  if (tokens.length === 0) return EMPTY_FIND_RESULT;
  const cache = options?.cache ?? createFindTextCache();
  const maxPerGroup = Math.max(1, Math.floor(options?.maxPerGroup ?? MAX_FIND_RESULTS_PER_GROUP));

  const matchItems = (items: readonly FindItem[]): { total: number; items: FindItem[] } => {
    const matched: FindItem[] = [];
    let total = 0;
    for (const item of items) {
      const hay = cache.lower(item.matchText);
      let ok = true;
      for (const token of tokens) {
        if (!hay.includes(token)) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      total += 1;
      if (matched.length < maxPerGroup) matched.push(item);
    }
    return { total, items: matched };
  };

  const specs: { key: FindGroupKey; title: string; items: FindItem[] }[] = [
    { key: "recaps", title: "Turn recaps", items: pool.recaps },
    { key: "learned", title: "Learned", items: pool.learned },
    { key: "carry", title: "Carrying", items: pool.carry },
    { key: "people", title: "People", items: pool.people },
  ];
  const groups: FindResultGroup[] = [];
  let totalMatches = 0;
  let truncated = false;
  for (const spec of specs) {
    const { total, items } = matchItems(spec.items);
    totalMatches += total;
    if (total > items.length) truncated = true;
    if (total > 0) groups.push({ key: spec.key, title: spec.title, total, items });
  }
  return { groups, totalMatches, truncated };
}
