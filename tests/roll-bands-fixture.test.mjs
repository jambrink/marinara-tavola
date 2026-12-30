import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { validateBackupEnvelope } from "../src/core/backup.ts";
import { checkIdFor, rollCheck } from "../src/core/check.ts";
import {
  buildRollBandFixtures,
  ROLL_BAND_KEYS,
  ROLL_BAND_RNG_KEYS,
  ROLL_BAND_SEED,
} from "../scripts/platform/flows/roll-bands-fixture.mjs";

const sha256 = (message) => createHash("sha256").update(message, "utf8").digest("hex");

// The risky-tier offer used by the fixture builder: 1d20, successAt 11, paused.
const RISKY_OFFER = {
  count: 1,
  sides: 20,
  successAt: 11,
  baseTier: "risky",
  edge: null,
  backOff: "allowed",
  stake: "Force the gate",
  onMiss: "The guard sees you",
};

test("roll-band fixture rngKeys produce the expected bands through production rollCheck", () => {
  for (const band of ROLL_BAND_KEYS) {
    const rngKey = ROLL_BAND_RNG_KEYS[band];
    assert.match(rngKey, /^[0-9a-f]{32}$/u, `${band} rngKey is 32 lowercase hex`);
    const checkId = checkIdFor(2, rngKey);
    const result = rollCheck({ seed: ROLL_BAND_SEED, checkId, offer: RISKY_OFFER, sha256 });
    assert.equal(result.band, band, `${band} rollCheck band`);
    if (band === "critical_success") assert.equal(result.dice[0], 20, "critical_success natural 20");
    if (band === "critical_miss") assert.equal(result.dice[0], 1, "critical_miss natural 1");
    if (band === "success") {
      assert.notEqual(result.dice[0], 20, "success is not a natural 20");
      assert.notEqual(result.dice[0], 1, "success is not a natural 1");
    }
    if (band === "miss") {
      assert.notEqual(result.dice[0], 20, "miss is not a natural 20");
      assert.notEqual(result.dice[0], 1, "miss is not a natural 1");
    }
  }
});

test("roll-band fixtures build four valid backup envelopes with matching pending checks", () => {
  const fixtures = buildRollBandFixtures();
  assert.equal(fixtures.length, 4, "four fixtures built");
  const bands = fixtures.map((f) => f.band);
  assert.deepEqual(bands, [...ROLL_BAND_KEYS], "fixture bands match ROLL_BAND_KEYS");

  for (const fixture of fixtures) {
    const validation = validateBackupEnvelope(fixture.envelope, { sha256 });
    assert.equal(
      validation.ok,
      true,
      `${fixture.band} envelope valid: ${JSON.stringify(validation.errors ?? [])}`,
    );
    assert.equal(fixture.expected.band, fixture.band, `${fixture.band} expected band`);
    assert.equal(
      fixture.expected.checkId,
      checkIdFor(2, ROLL_BAND_RNG_KEYS[fixture.band]),
      `${fixture.band} expected check id`,
    );

    // The envelope's Act Turn carries the pending check with the expected result.
    const actTurn = fixture.envelope.turns.find((t) => t.kind === "act");
    assert.ok(actTurn, `${fixture.band} envelope has an act Turn`);
    const pending = actTurn.stateAfter.pendingCheck;
    assert.ok(pending, `${fixture.band} act Turn has a pending check`);
    assert.equal(pending.id, fixture.expected.checkId, `${fixture.band} pending check id`);
    assert.equal(pending.result.band, fixture.band, `${fixture.band} pending result band`);
    assert.deepEqual(pending.result.dice, fixture.expected.dice, `${fixture.band} pending dice`);
    assert.equal(pending.result.total, fixture.expected.total, `${fixture.band} pending total`);

    // The campaign seed matches the fixture seed so the server reproduces the
    // same dice on Roll.
    assert.equal(fixture.envelope.campaign.seed, ROLL_BAND_SEED, `${fixture.band} campaign seed`);

    // The head is the Act Turn (the one with the pending check).
    assert.equal(fixture.envelope.progress.headTurnId, actTurn.id, `${fixture.band} head is the act Turn`);
  }
});

test("roll-band fixtures are deterministic across builds", () => {
  const first = buildRollBandFixtures();
  const second = buildRollBandFixtures();
  for (let i = 0; i < first.length; i += 1) {
    assert.deepEqual(
      first[i].expected,
      second[i].expected,
      `${first[i].band} expected result is deterministic`,
    );
    assert.equal(
      JSON.stringify(first[i].envelope),
      JSON.stringify(second[i].envelope),
      `${first[i].band} envelope is byte-identical across builds`,
    );
  }
});
