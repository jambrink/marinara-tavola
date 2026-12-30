import { validateConnectionId } from "./campaign.ts";
import {
  errorLimitOf,
  isBoundedValidation,
  isPlainObject,
  issue,
  unknownKeys,
  type ValidationIssue,
  type ValidationOptions,
} from "./issues.ts";

// One Tavola-wide settings document: a singleton record in the Engine document
// store with compare-and-set writes. It is separate from every campaign
// document, so story backups never carry it and a settings write never touches
// a campaign revision. The document holds exactly the eight fields below;
// there is no schema version because nothing here is part of a campaign save,
// and a shape this version does not know fails validation instead of being
// guessed at.
export const TAVOLA_SETTINGS_DOCUMENT_KIND = "tavola-settings";
export const TAVOLA_SETTINGS_DOCUMENT_ID = "tavola:settings";

export const TAVOLA_PORTRAIT_MODES = ["one", "two"] as const;
export type TavolaPortraitMode = (typeof TAVOLA_PORTRAIT_MODES)[number];

export interface TavolaSettings {
  narratorConnectionId: string | null;
  planConnectionId: string | null;
  recordsConnectionId: string | null;
  speakerConnectionId: string | null;
  imageConnectionId: string | null;
  storeRawModelOutput: boolean;
  paintAutomatically: boolean;
  portraits: TavolaPortraitMode;
}

export const TAVOLA_SETTINGS_KEYS: readonly string[] = Object.freeze([
  "narratorConnectionId",
  "planConnectionId",
  "recordsConnectionId",
  "speakerConnectionId",
  "imageConnectionId",
  "storeRawModelOutput",
  "paintAutomatically",
  "portraits",
]);

// Built-in defaults returned when no settings document exists yet. Null
// connection ids keep today's meanings: Planning and Records read Same as
// Narrator, Speaker reads Off, Image reads none.
export const DEFAULT_TAVOLA_SETTINGS: TavolaSettings = Object.freeze({
  narratorConnectionId: null,
  planConnectionId: null,
  recordsConnectionId: null,
  speakerConnectionId: null,
  imageConnectionId: null,
  storeRawModelOutput: true,
  paintAutomatically: true,
  portraits: "one",
});

export type TavolaSettingsValidationResult =
  { ok: true; value: TavolaSettings } | { ok: false; errors: ValidationIssue[] };

// Validates the eight settings fields on a plain object that may carry other
// keys (a route body also carries expectedRevision). Every field must be
// present: a missing connection id fails the string-or-null check, and a
// missing boolean or enum fails its own check. Connection ids follow the
// campaign connection-id rules (bounds and reserved ids) unchanged.
export function validateTavolaSettingsFields(
  input: Record<string, unknown>,
  errors: ValidationIssue[],
): void {
  validateConnectionId(input.narratorConnectionId, "narratorConnectionId", errors, "narratorConnectionId");
  validateConnectionId(input.planConnectionId, "planConnectionId", errors, "planConnectionId");
  validateConnectionId(input.recordsConnectionId, "recordsConnectionId", errors, "recordsConnectionId");
  validateConnectionId(input.speakerConnectionId, "speakerConnectionId", errors, "speakerConnectionId");
  validateConnectionId(input.imageConnectionId, "imageConnectionId", errors, "imageConnectionId");
  if (typeof input.storeRawModelOutput !== "boolean") {
    errors.push(
      issue(
        "storeRawModelOutput",
        "storeRawModelOutput.invalid",
        "Store raw model output must be a boolean.",
      ),
    );
  }
  if (typeof input.paintAutomatically !== "boolean") {
    errors.push(
      issue("paintAutomatically", "paintAutomatically.invalid", "Paint automatically must be a boolean."),
    );
  }
  if (
    typeof input.portraits !== "string" ||
    !TAVOLA_PORTRAIT_MODES.includes(input.portraits as TavolaPortraitMode)
  ) {
    errors.push(issue("portraits", "portraits.invalid", "Portraits must be one or two."));
  }
}

export function tavolaSettingsFromInput(input: Record<string, unknown>): TavolaSettings {
  return {
    narratorConnectionId: input.narratorConnectionId as string | null,
    planConnectionId: input.planConnectionId as string | null,
    recordsConnectionId: input.recordsConnectionId as string | null,
    speakerConnectionId: input.speakerConnectionId as string | null,
    imageConnectionId: input.imageConnectionId as string | null,
    storeRawModelOutput: input.storeRawModelOutput as boolean,
    paintAutomatically: input.paintAutomatically as boolean,
    portraits: input.portraits as TavolaPortraitMode,
  };
}

// Allow-listed document validation. The shape is bounded by construction: five
// connection ids of at most 200 code points each plus two booleans and one
// two-value enum, so no separate total-size check is needed.
export function validateTavolaSettingsDocument(
  input: unknown,
  options: ValidationOptions = {},
): TavolaSettingsValidationResult {
  const errorLimit = errorLimitOf(options);
  if (errorLimit <= 0) return { ok: false, errors: [] };
  if (!isPlainObject(input)) {
    return { ok: false, errors: [issue("", "settings.type", "Tavola settings must be an object.")] };
  }
  const errors = unknownKeys(input, TAVOLA_SETTINGS_KEYS, "", errorLimit);
  if (isBoundedValidation(options) && errors.length >= errorLimit) {
    return { ok: false, errors: errors.slice(0, errorLimit) };
  }
  validateTavolaSettingsFields(input, errors);
  if (errors.length > 0) return { ok: false, errors: errors.slice(0, errorLimit) };
  return { ok: true, value: tavolaSettingsFromInput(input) };
}
