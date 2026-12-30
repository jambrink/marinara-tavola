import test from "node:test";
import assert from "node:assert/strict";
import { CAMPAIGN_LIMITS, RESERVED_CONNECTION_IDS } from "../src/core/campaign.ts";
import {
  DEFAULT_TAVOLA_SETTINGS,
  TAVOLA_PORTRAIT_MODES,
  TAVOLA_SETTINGS_DOCUMENT_ID,
  TAVOLA_SETTINGS_DOCUMENT_KIND,
  TAVOLA_SETTINGS_KEYS,
  validateTavolaSettingsDocument,
  validateTavolaSettingsFields,
} from "../src/core/settings.ts";

const CONNECTION_FIELDS = [
  "narratorConnectionId",
  "planConnectionId",
  "recordsConnectionId",
  "speakerConnectionId",
  "imageConnectionId",
];

function validSettings(overrides = {}) {
  return {
    narratorConnectionId: "conn-narrator",
    planConnectionId: null,
    recordsConnectionId: "conn-records",
    speakerConnectionId: null,
    imageConnectionId: "conn-image",
    storeRawModelOutput: true,
    paintAutomatically: false,
    portraits: "two",
    ...overrides,
  };
}

function issueCodes(result) {
  assert.equal(result.ok, false);
  return result.errors.map((entry) => entry.code);
}

test("settings document kind and id name the Tavola-wide singleton", () => {
  assert.equal(TAVOLA_SETTINGS_DOCUMENT_KIND, "tavola-settings");
  assert.equal(TAVOLA_SETTINGS_DOCUMENT_ID, "tavola:settings");
  assert.deepEqual([...TAVOLA_SETTINGS_KEYS].sort(), [
    "imageConnectionId",
    "narratorConnectionId",
    "paintAutomatically",
    "planConnectionId",
    "portraits",
    "recordsConnectionId",
    "speakerConnectionId",
    "storeRawModelOutput",
  ]);
});

test("built-in defaults keep today's null meanings and default flags", () => {
  assert.deepEqual(DEFAULT_TAVOLA_SETTINGS, {
    narratorConnectionId: null,
    planConnectionId: null,
    recordsConnectionId: null,
    speakerConnectionId: null,
    imageConnectionId: null,
    storeRawModelOutput: true,
    paintAutomatically: true,
    portraits: "one",
  });
  assert.equal(Object.isFrozen(DEFAULT_TAVOLA_SETTINGS), true);
  const validated = validateTavolaSettingsDocument(DEFAULT_TAVOLA_SETTINGS);
  assert.equal(validated.ok, true);
  assert.deepEqual(validated.value, DEFAULT_TAVOLA_SETTINGS);
});

test("a full valid document round-trips through validation", () => {
  const input = validSettings();
  const result = validateTavolaSettingsDocument(input);
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, input);
  assert.deepEqual(Object.keys(result.value), [...TAVOLA_SETTINGS_KEYS]);
});

test("every connection field accepts null and a bounded string", () => {
  for (const field of CONNECTION_FIELDS) {
    const withNull = validateTavolaSettingsDocument(validSettings({ [field]: null }));
    assert.equal(withNull.ok, true, field);
    const withId = validateTavolaSettingsDocument(validSettings({ [field]: "conn-x" }));
    assert.equal(withId.ok, true, field);
    const atBound = validateTavolaSettingsDocument(
      validSettings({ [field]: "x".repeat(CAMPAIGN_LIMITS.connectionIdMax) }),
    );
    assert.equal(atBound.ok, true, field);
  }
});

test("every connection field rejects reserved ids", () => {
  for (const field of CONNECTION_FIELDS) {
    for (const reserved of RESERVED_CONNECTION_IDS) {
      const result = validateTavolaSettingsDocument(validSettings({ [field]: reserved }));
      assert.deepEqual(issueCodes(result), [`${field}.reserved`], `${field} ${reserved}`);
    }
  }
});

test("every connection field rejects empty, over-long, and non-string values", () => {
  for (const field of CONNECTION_FIELDS) {
    for (const empty of ["", "   "]) {
      const result = validateTavolaSettingsDocument(validSettings({ [field]: empty }));
      assert.deepEqual(issueCodes(result), [`${field}.required`], `${field} empty`);
    }
    const tooLong = validateTavolaSettingsDocument(
      validSettings({ [field]: "x".repeat(CAMPAIGN_LIMITS.connectionIdMax + 1) }),
    );
    assert.deepEqual(issueCodes(tooLong), [`${field}.too_long`], field);
    for (const bad of [42, true, {}, [], undefined]) {
      const result = validateTavolaSettingsDocument(validSettings({ [field]: bad }));
      assert.deepEqual(issueCodes(result), [`${field}.type`], `${field} ${String(bad)}`);
    }
  }
});

test("storeRawModelOutput and paintAutomatically must be booleans", () => {
  for (const field of ["storeRawModelOutput", "paintAutomatically"]) {
    for (const good of [true, false]) {
      assert.equal(validateTavolaSettingsDocument(validSettings({ [field]: good })).ok, true, field);
    }
    for (const bad of [null, "true", 0, 1, {}, [], undefined]) {
      const result = validateTavolaSettingsDocument(validSettings({ [field]: bad }));
      assert.deepEqual(issueCodes(result), [`${field}.invalid`], `${field} ${String(bad)}`);
    }
  }
});

test("portraits accepts only the one and two enum values", () => {
  assert.deepEqual([...TAVOLA_PORTRAIT_MODES], ["one", "two"]);
  for (const good of ["one", "two"]) {
    assert.equal(validateTavolaSettingsDocument(validSettings({ portraits: good })).ok, true);
  }
  for (const bad of ["three", "", "ONE", null, 1, true, {}, [], undefined]) {
    const result = validateTavolaSettingsDocument(validSettings({ portraits: bad }));
    assert.deepEqual(issueCodes(result), ["portraits.invalid"], String(bad));
  }
});

test("the document allow-list rejects unknown keys and non-objects", () => {
  const unknown = validateTavolaSettingsDocument(validSettings({ extra: true }));
  assert.deepEqual(issueCodes(unknown), ["unknown_key"]);
  assert.equal(unknown.errors[0].path, "extra");
  for (const bad of [null, undefined, 42, "settings", [], true]) {
    const result = validateTavolaSettingsDocument(bad);
    assert.deepEqual(issueCodes(result), ["settings.type"]);
  }
});

test("a missing field fails validation instead of defaulting silently", () => {
  const input = validSettings();
  delete input.speakerConnectionId;
  const result = validateTavolaSettingsDocument(input);
  assert.deepEqual(issueCodes(result), ["speakerConnectionId.type"]);
});

test("field validation reports every broken field on a shared issue list", () => {
  const issues = [];
  validateTavolaSettingsFields(
    { narratorConnectionId: "random", storeRawModelOutput: "yes", portraits: "three" },
    issues,
  );
  assert.deepEqual(
    issues.map((entry) => entry.code),
    [
      "narratorConnectionId.reserved",
      "planConnectionId.type",
      "recordsConnectionId.type",
      "speakerConnectionId.type",
      "imageConnectionId.type",
      "storeRawModelOutput.invalid",
      "paintAutomatically.invalid",
      "portraits.invalid",
    ],
  );
});

test("bounded validation caps the reported issues", () => {
  const result = validateTavolaSettingsDocument({ unknownA: 1, unknownB: 2, unknownC: 3 }, { errorLimit: 2 });
  assert.equal(result.ok, false);
  assert.equal(result.errors.length, 2);
});
