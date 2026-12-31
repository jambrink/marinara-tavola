import test from "node:test";
import assert from "node:assert/strict";
import {
  ART_AUTO_CAPACITY_STOPPED_COPY,
  ART_AUTO_DOCUMENT_KIND,
  ART_AUTO_LIMITS,
  ART_AUTO_STOP_REASONS,
  appendArtAutoClaim,
  artAutoStoppedMessage,
  capacityReachedStopped,
  emptyArtAuto,
  findMatchingArtAutoClaim,
  parseArtReserveMode,
  validateArtAutoDocument,
} from "../src/core/art-auto.ts";
import { artAutoDocumentIdForCampaign } from "../src/core/ids.ts";

const CAMPAIGN_ID = "tavola:campaign:00000000-0000-4000-8000-000000000001";
const TURN_ID = "tavola:turn:00000000-0000-4000-8000-000000000002";
const AT = "2026-12-31T00:00:00.000Z";

function validDoc(overrides = {}) {
  return {
    paintAutomatically: true,
    claims: [
      { target: { kind: "person", id: "player" }, atTurnId: TURN_ID },
      { target: { kind: "person", id: "npc:1" }, atTurnId: TURN_ID },
      { target: { kind: "place", placeKey: "river dock" }, atTurnId: TURN_ID },
    ],
    stopped: { reason: "generation_failed", at: AT },
    ...overrides,
  };
}

function claimDoc(claim) {
  return validDoc({ claims: [claim] });
}

function issueCodes(result) {
  assert.equal(result.ok, false);
  return result.errors.map((entry) => entry.code);
}

test("document kind, per-campaign id derivation, and a full valid round-trip", () => {
  assert.equal(ART_AUTO_DOCUMENT_KIND, "tavola-art-auto");
  assert.equal(
    artAutoDocumentIdForCampaign(CAMPAIGN_ID),
    "tavola:art-auto:00000000-0000-4000-8000-000000000001",
  );
  assert.throws(() => artAutoDocumentIdForCampaign("not-an-id"));
  const input = validDoc();
  const result = validateArtAutoDocument(input);
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, input);
});

test("emptyArtAuto builds the creation shape and appendArtAutoClaim is append-only and bounded", () => {
  const empty = emptyArtAuto(false);
  assert.deepEqual(empty, { paintAutomatically: false, claims: [], stopped: null });
  assert.equal(validateArtAutoDocument(empty).ok, true);
  let doc = empty;
  for (let index = 0; index < ART_AUTO_LIMITS.claimsMax; index += 1) {
    const appended = appendArtAutoClaim(doc, {
      target: { kind: "place", placeKey: `place ${index}` },
      atTurnId: TURN_ID,
    });
    assert.equal(appended.ok, true);
    doc = appended.value;
  }
  assert.equal(doc.claims.length, ART_AUTO_LIMITS.claimsMax);
  assert.equal(validateArtAutoDocument(doc).ok, true);
  const full = appendArtAutoClaim(doc, { target: { kind: "person", id: "player" }, atTurnId: TURN_ID });
  assert.deepEqual(full, { ok: false, code: "claims_full" });
  assert.deepEqual(doc.claims[0], { target: { kind: "place", placeKey: "place 0" }, atTurnId: TURN_ID });
});

test("the allow-list rejects unknown keys at every level and non-objects", () => {
  const person = { kind: "person", id: "player" };
  const cases = [
    validDoc({ extra: true }),
    claimDoc({ target: person, atTurnId: TURN_ID, extra: 1 }),
    claimDoc({ target: { ...person, extra: 1 }, atTurnId: TURN_ID }),
    claimDoc({ target: { kind: "place", placeKey: "river dock", extra: 1 }, atTurnId: TURN_ID }),
    validDoc({ stopped: { reason: "generation_failed", at: AT, extra: 1 } }),
  ];
  for (const input of cases) {
    assert.deepEqual(issueCodes(validateArtAutoDocument(input)), ["unknown_key"]);
  }
  for (const bad of [null, undefined, 42, "doc", [], true]) {
    assert.deepEqual(issueCodes(validateArtAutoDocument(bad)), ["artAuto.type"]);
  }
});

test("every field is required: missing keys fail instead of defaulting silently", () => {
  for (const field of ["paintAutomatically", "claims", "stopped"]) {
    const input = validDoc();
    delete input[field];
    assert.equal(validateArtAutoDocument(input).ok, false, field);
  }
  for (const bad of [null, "true", 0, 1, {}, [], undefined]) {
    assert.deepEqual(issueCodes(validateArtAutoDocument(validDoc({ paintAutomatically: bad }))), [
      "paintAutomatically.invalid",
    ]);
  }
});

test("claims must be an array bounded at 500", () => {
  for (const bad of [null, {}]) {
    assert.deepEqual(issueCodes(validateArtAutoDocument(validDoc({ claims: bad }))), ["claims.type"]);
  }
  const atBound = Array.from({ length: ART_AUTO_LIMITS.claimsMax }, () => ({
    target: { kind: "person", id: "player" },
    atTurnId: TURN_ID,
  }));
  assert.equal(validateArtAutoDocument(validDoc({ claims: atBound })).ok, true);
  const overBound = [...atBound, { target: { kind: "person", id: "player" }, atTurnId: TURN_ID }];
  assert.deepEqual(issueCodes(validateArtAutoDocument(validDoc({ claims: overBound }))), ["claims.too_long"]);
});

test("claim shape requires a valid atTurnId and an allow-listed target", () => {
  const person = { kind: "person", id: "player" };
  const cases = [
    [null, "claim.type"],
    [{ target: person, atTurnId: "not-a-turn" }, "claim.atTurnId.invalid"],
    [{ target: null, atTurnId: TURN_ID }, "claim.target.invalid"],
    [{ target: { kind: "monster", id: "x" }, atTurnId: TURN_ID }, "claim.target.invalid"],
  ];
  for (const [claim, code] of cases) {
    assert.deepEqual(issueCodes(validateArtAutoDocument(claimDoc(claim))), [code]);
  }
});

test("person targets accept only the player or an NPC id", () => {
  for (const good of ["player", "npc:0", "npc:1", "npc:123456"]) {
    assert.equal(
      validateArtAutoDocument(claimDoc({ target: { kind: "person", id: good }, atTurnId: TURN_ID })).ok,
      true,
      good,
    );
  }
  for (const bad of ["npc:", "npc:01", "npc:1234567", "character:1", "", 42, null]) {
    const result = validateArtAutoDocument(
      claimDoc({ target: { kind: "person", id: bad }, atTurnId: TURN_ID }),
    );
    assert.deepEqual(issueCodes(result), ["claim.target.invalid"], String(bad));
  }
});

test("place targets need a canonical place key within the art bound", () => {
  for (const good of ["river dock", "a".repeat(200)]) {
    assert.equal(
      validateArtAutoDocument(claimDoc({ target: { kind: "place", placeKey: good }, atTurnId: TURN_ID })).ok,
      true,
      good.slice(0, 20),
    );
  }
  for (const bad of ["", "River Dock", "river  dock", " river dock", "a".repeat(201), 42, null]) {
    const result = validateArtAutoDocument(
      claimDoc({ target: { kind: "place", placeKey: bad }, atTurnId: TURN_ID }),
    );
    assert.deepEqual(issueCodes(result), ["claim.placeKey.invalid"], String(bad).slice(0, 20));
  }
});

test("stopped is null or a bounded known reason with a valid timestamp", () => {
  assert.equal(validateArtAutoDocument(validDoc({ stopped: null })).ok, true);
  for (const reason of ART_AUTO_STOP_REASONS) {
    assert.equal(validateArtAutoDocument(validDoc({ stopped: { reason, at: AT } })).ok, true, reason);
  }
  const cases = [
    [{ reason: "unknown_reason", at: AT }, "stopped.reason.invalid"],
    [{ reason: "generation_failed", at: "not-a-date" }, "timestamp.invalid"],
    [{ reason: "generation_failed" }, "timestamp.invalid"],
    [{ at: AT }, "stopped.reason.invalid"],
    ["generation_failed", "stopped.invalid"],
    [42, "stopped.invalid"],
  ];
  for (const [stopped, code] of cases) {
    assert.deepEqual(issueCodes(validateArtAutoDocument(validDoc({ stopped }))), [code]);
  }
});

test("the canonical size cap refuses pathological documents", () => {
  // Control characters escape to six JSON characters each, so max-size place
  // keys overflow the canonical budget long before the claim count does.
  const claims = Array.from({ length: ART_AUTO_LIMITS.claimsMax }, () => ({
    target: { kind: "place", placeKey: "\u0001".repeat(200) },
    atTurnId: TURN_ID,
  }));
  assert.deepEqual(issueCodes(validateArtAutoDocument(validDoc({ claims }))), ["artAuto.too_large"]);
});

test("bounded validation caps the reported issues", () => {
  const result = validateArtAutoDocument({ unknownA: 1, unknownB: 2, unknownC: 3 }, { errorLimit: 2 });
  assert.equal(result.ok, false);
  assert.equal(result.errors.length, 2);
});
test("parseArtReserveMode defaults absent to manual and refuses unknown modes", () => {
  assert.equal(parseArtReserveMode(undefined), "manual");
  assert.equal(parseArtReserveMode("manual"), "manual");
  assert.equal(parseArtReserveMode("automatic"), "automatic");
  for (const bad of [null, "auto", "Manual", 42, true, {}, []]) {
    assert.equal(parseArtReserveMode(bad), null, String(bad));
  }
});

test("the capacity stop copy is exact and stopped messages map every reason", () => {
  assert.equal(
    ART_AUTO_CAPACITY_STOPPED_COPY,
    "Automatic painting has stopped: this campaign has reached its painting limit. You can still paint by hand from each Paint control.",
  );
  const at = "2026-12-31T00:00:00.000Z";
  assert.deepEqual(capacityReachedStopped(at), { reason: "capacity_reached", at });
  assert.equal(artAutoStoppedMessage({ reason: "capacity_reached", at }), ART_AUTO_CAPACITY_STOPPED_COPY);
  assert.equal(
    artAutoStoppedMessage({ reason: "generation_failed", at }),
    "Automatic painting stopped after a failed painting.",
  );
  assert.equal(
    artAutoStoppedMessage({ reason: "connection_lost", at }),
    "Automatic painting stopped because the Image connection is unavailable.",
  );
});

test("findMatchingArtAutoClaim scopes places campaign-wide and people to the viewed chain", () => {
  const turn = (n) => `tavola:turn:00000000-0000-4000-8000-0000000000${n}`;
  const [ancestor, viewed, descendant, sibling] = [10, 11, 12, 13].map(turn);
  const chain = new Set([ancestor, viewed]);
  const person = (id, atTurnId) => ({ target: { kind: "person", id }, atTurnId });
  const place = (placeKey, atTurnId) => ({ target: { kind: "place", placeKey }, atTurnId });
  const match = (claims, target) => findMatchingArtAutoClaim(claims, target, chain);
  assert.deepEqual(
    match([person("npc:1", ancestor)], { kind: "person", id: "npc:1" }),
    person("npc:1", ancestor),
    "ancestor blocks descendants",
  );
  assert.deepEqual(
    match([person("npc:1", viewed)], { kind: "person", id: "npc:1" }),
    person("npc:1", viewed),
  );
  assert.equal(
    match([person("npc:1", descendant)], { kind: "person", id: "npc:1" }),
    null,
    "descendant claims do not block",
  );
  assert.equal(
    match([person("npc:1", sibling)], { kind: "person", id: "npc:1" }),
    null,
    "sibling lines do not block",
  );
  assert.equal(match([person("npc:2", ancestor)], { kind: "person", id: "npc:1" }), null);
  assert.deepEqual(
    match([place("river dock", sibling)], { kind: "place", placeKey: "river dock" }),
    place("river dock", sibling),
    "places count campaign-wide",
  );
  assert.equal(match([place("river dock", sibling)], { kind: "place", placeKey: "lantern annex" }), null);
  assert.equal(
    match([person("npc:1", ancestor)], { kind: "place", placeKey: "river dock" }),
    null,
    "kinds never cross",
  );
  assert.equal(match([place("river dock", ancestor)], { kind: "person", id: "npc:1" }), null);
});
