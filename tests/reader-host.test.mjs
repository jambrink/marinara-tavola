import test from "node:test";
import assert from "node:assert/strict";
import { CHECK_BAND_LABELS } from "../src/core/check.ts";
import { storedRollLine } from "../src/core/roll-format.ts";
import { formatReaderTurnRoll, rollFormatInputFor } from "../src/client/reader/page.ts";
import {
  commitAct,
  commitCorrection,
  commitRoll,
  createCampaign,
  createHost,
  decisionCheckReply,
  decisionReply,
  openCampaign,
  openingRecordsReply,
  proseReply,
  recordsReply,
  scriptedChat,
  writeCounts,
} from "./host-kit.mjs";
import { responseOk } from "./fake-host.mjs";

function planReply(overrides = {}) {
  return responseOk({
    hook: "HIDDEN_HOOK_SENTINEL",
    opening: "You stand at the river dock.",
    threads: [
      {
        title: "Open the river",
        objective: "Find who closed the locks.",
        lead: "The lock keeper's ledger",
        contact: "HIDDEN_CONTACT_SENTINEL",
        secret: "HIDDEN_SECRET_SENTINEL",
        turn: "HIDDEN_TURN_SENTINEL",
        conclusion: "HIDDEN_CONCLUSION_SENTINEL",
      },
    ],
    pressures: [
      {
        name: "Lock Guild",
        goal: "HIDDEN_GOAL_SENTINEL",
        sign: "HIDDEN_SIGN_SENTINEL",
        consequence: "HIDDEN_CONSEQUENCE_SENTINEL",
        moves: ["HIDDEN_MOVE_SENTINEL", "m2", "m3", "m4"],
      },
    ],
    ...overrides,
  });
}

// A chat script with distinct prose and recaps per call so pages are easy to
// tell apart. The opening records create one present, known NPC.
function storyChat(overrides = {}) {
  let narratorCount = 0;
  let recordsCount = 0;
  return scriptedChat({
    plan: () => planReply(),
    narrator: () => proseReply(`Prose turn ${++narratorCount}.`),
    records: (messages) => {
      const user = messages.at(-1)?.content ?? "";
      if (/Turn type:\s*opening/u.test(user)) {
        return openingRecordsReply(overrides.openingRecords ?? {});
      }
      recordsCount += 1;
      return recordsReply({
        recap: `Recap ${recordsCount}.`,
        ...(overrides.records ? overrides.records(recordsCount, messages) : {}),
      });
    },
    decision: overrides.decision ?? (() => decisionReply(null)),
  });
}

async function storyCampaign(t, chatOverrides = {}, hostOptions = {}) {
  const host = await createHost(t, { "conn-1": { chat: storyChat(chatOverrides) } }, hostOptions);
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  return { host, campaignId, opened };
}

test("reader route returns the ancestor page oldest-first without moving head or writing", async (t) => {
  const { host, campaignId, opened } = await storyCampaign(t);
  const act2 = await commitAct(host, campaignId, "req-act-2", opened.requestId, {
    kind: "do",
    text: "Ask about the lock.",
  });
  const act3 = await commitAct(host, campaignId, "req-act-3", act2.requestId, {
    kind: "say",
    text: "Ask about the tide.",
  });
  const act4 = await commitAct(host, campaignId, "req-act-4", act3.requestId, {
    kind: "do",
    text: "Climb the stairs.",
  });

  // Trigger first-touch recovery with a plain read, then prove the reader
  // itself performs no durable writes.
  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detail.status, 200);
  const writesBefore = writeCounts(host.documents);

  const page = await host.invoke("GET", `/campaigns/${campaignId}/reader`);
  assert.equal(page.status, 200, JSON.stringify(page.body));
  assert.equal(page.body.tipTurnId, act4.turnId);
  assert.equal(page.body.headTurnId, act4.turnId);
  assert.equal(page.body.before, null);
  assert.equal(page.body.skippedUnreadable, 0);
  assert.deepEqual(
    page.body.turns.map((turn) => turn.id),
    [opened.turnId, act2.turnId, act3.turnId, act4.turnId],
    "oldest first",
  );
  assert.deepEqual(
    page.body.turns.map((turn) => turn.kind),
    ["opening", "act", "act", "act"],
  );
  const first = page.body.turns[0];
  assert.equal(typeof first.prose, "string");
  assert.equal(typeof first.recap, "string");
  assert.equal(first.scene.location, "River dock");
  assert.deepEqual(first.story, { number: 1, chapter: 1, chapters: 3, ended: false });
  assert.ok(Array.isArray(first.hereNow.people));
  assert.ok(Array.isArray(first.introductions));
  // The allow-list never carries raw state or GM blocks.
  for (const key of [
    "stateAfter",
    "operations",
    "model",
    "planCall",
    "push",
    "timing",
    "checkDecision",
    "records",
    "direction",
    "chapterReplanCopy",
    "notices",
    "suggestions",
    "requestHash",
  ]) {
    assert.equal(Object.hasOwn(first, key), false, key);
  }

  // Reading with an older tip never moves the head and never writes.
  const older = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/reader?tipTurnId=${encodeURIComponent(act2.turnId)}`,
  );
  assert.equal(older.status, 200, JSON.stringify(older.body));
  assert.deepEqual(
    older.body.turns.map((turn) => turn.id),
    [opened.turnId, act2.turnId],
  );
  assert.equal(older.body.headTurnId, act4.turnId, "head unchanged by the read");
  const history = await host.invoke("GET", `/campaigns/${campaignId}/history`);
  assert.equal(history.body.headTurnId, act4.turnId);
  assert.deepEqual(writeCounts(host.documents), writesBefore, "reader performs no durable writes");
});

test("reader pagination walks backwards with the before cursor and validates input", async (t) => {
  const { host, campaignId, opened } = await storyCampaign(t);
  const act2 = await commitAct(host, campaignId, "req-act-2", opened.requestId, {
    kind: "do",
    text: "Ask about the lock.",
  });
  const act3 = await commitAct(host, campaignId, "req-act-3", act2.requestId, {
    kind: "say",
    text: "Ask about the tide.",
  });
  const act4 = await commitAct(host, campaignId, "req-act-4", act3.requestId, {
    kind: "do",
    text: "Climb the stairs.",
  });

  const page1 = await host.invoke("GET", `/campaigns/${campaignId}/reader?limit=2`);
  assert.equal(page1.status, 200, JSON.stringify(page1.body));
  assert.deepEqual(
    page1.body.turns.map((turn) => turn.id),
    [act3.turnId, act4.turnId],
  );
  assert.equal(page1.body.before, act3.turnId);

  const page2 = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/reader?limit=2&before=${encodeURIComponent(page1.body.before)}`,
  );
  assert.equal(page2.status, 200, JSON.stringify(page2.body));
  assert.deepEqual(
    page2.body.turns.map((turn) => turn.id),
    [opened.turnId, act2.turnId],
  );
  assert.equal(page2.body.before, null, "chain start reached");

  // A cursor at the chain start pages to an empty page that terminates.
  const page3 = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/reader?before=${encodeURIComponent(opened.turnId)}`,
  );
  assert.equal(page3.status, 200);
  assert.deepEqual(page3.body.turns, []);
  assert.equal(page3.body.before, null);

  // Input validation.
  for (const query of ["limit=0", "limit=26", "limit=abc", "limit=2.5", "limit=-1"]) {
    const bad = await host.invoke("GET", `/campaigns/${campaignId}/reader?${query}`);
    assert.equal(bad.status, 400, query);
    assert.equal(bad.body.error, "invalid_input", query);
  }
  const badTip = await host.invoke("GET", `/campaigns/${campaignId}/reader?tipTurnId=not-a-turn`);
  assert.equal(badTip.status, 400);
  const badBefore = await host.invoke("GET", `/campaigns/${campaignId}/reader?before=nope`);
  assert.equal(badBefore.status, 400);
  const unknownTip = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/reader?tipTurnId=${encodeURIComponent("tavola:turn:00000000-0000-4000-8000-000000000999")}`,
  );
  assert.equal(unknownTip.status, 404);
  const unknownBefore = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/reader?before=${encodeURIComponent("tavola:turn:00000000-0000-4000-8000-000000000999")}`,
  );
  assert.equal(unknownBefore.status, 404);
  const badCampaign = await host.invoke("GET", "/campaigns/not-a-campaign/reader");
  assert.equal(badCampaign.status, 400);
  const missingCampaign = await host.invoke(
    "GET",
    "/campaigns/tavola:campaign:00000000-0000-4000-8000-000000000999/reader",
  );
  assert.equal(missingCampaign.status, 404);

  // A draft campaign with no Turns reads as an empty page.
  const draft = await createCampaign(host);
  const empty = await host.invoke("GET", `/campaigns/${draft.campaign.id}/reader`);
  assert.equal(empty.status, 200, JSON.stringify(empty.body));
  assert.deepEqual(empty.body.turns, []);
  assert.equal(empty.body.tipTurnId, null);
  assert.equal(empty.body.headTurnId, null);
  assert.equal(empty.body.before, null);
});

test("reader pages skip correction Turns and stay on the story chain", async (t) => {
  const { host, campaignId, opened } = await storyCampaign(t);
  const act2 = await commitAct(host, campaignId, "req-act-2", opened.requestId, {
    kind: "do",
    text: "Ask about the lock.",
  });
  const corrected = await commitCorrection(host, campaignId, "req-corr-1", act2.requestId, [
    { kind: "npc", id: "npc:1", changes: { summary: "Corrected summary." } },
  ]);
  assert.equal(corrected.status, "committed");
  const act3 = await commitAct(host, campaignId, "req-act-3", "req-corr-1", {
    kind: "say",
    text: "Ask about the tide.",
  });

  const page = await host.invoke("GET", `/campaigns/${campaignId}/reader`);
  assert.equal(page.status, 200, JSON.stringify(page.body));
  assert.deepEqual(
    page.body.turns.map((turn) => turn.id),
    [opened.turnId, act2.turnId, act3.turnId],
  );
  assert.equal(
    page.body.turns.some((turn) => turn.kind === "correction"),
    false,
    "corrections never appear on a reader page",
  );
  // The correction's effects flow through the next story Turn's own snapshot.
  const act3View = page.body.turns.at(-1);
  assert.equal(act3View.id, act3.turnId);
});

test("reader byte cap truncates pages and the cursor continues", async (t) => {
  const { host, campaignId, opened } = await storyCampaign(t, {}, { readerPageByteCap: 1 });
  const act2 = await commitAct(host, campaignId, "req-act-2", opened.requestId, {
    kind: "do",
    text: "Ask about the lock.",
  });
  const act3 = await commitAct(host, campaignId, "req-act-3", act2.requestId, {
    kind: "say",
    text: "Ask about the tide.",
  });

  // With a 1-byte cap every page holds exactly one Turn (the first always
  // fits so pagination makes progress).
  const page1 = await host.invoke("GET", `/campaigns/${campaignId}/reader`);
  assert.equal(page1.status, 200, JSON.stringify(page1.body));
  assert.deepEqual(
    page1.body.turns.map((turn) => turn.id),
    [act3.turnId],
  );
  assert.equal(page1.body.before, act3.turnId);

  const page2 = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/reader?before=${encodeURIComponent(page1.body.before)}`,
  );
  assert.deepEqual(
    page2.body.turns.map((turn) => turn.id),
    [act2.turnId],
  );
  assert.equal(page2.body.before, act2.turnId);

  const page3 = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/reader?before=${encodeURIComponent(page2.body.before)}`,
  );
  assert.deepEqual(
    page3.body.turns.map((turn) => turn.id),
    [opened.turnId],
  );
  assert.equal(page3.body.before, null);
});

test("reader skips unreadable Turn documents safely and keeps paging", async (t) => {
  const { host, campaignId, opened } = await storyCampaign(t);
  const act2 = await commitAct(host, campaignId, "req-act-2", opened.requestId, {
    kind: "do",
    text: "Ask about the lock.",
  });
  const act3 = await commitAct(host, campaignId, "req-act-3", act2.requestId, {
    kind: "say",
    text: "Ask about the tide.",
  });

  // Hide the middle Turn document: the walk skips it, counts it, and continues.
  host.documents.faults.add({
    op: "getById",
    mode: "hide",
    times: 100,
    when: (input) => input.id === act2.turnId,
  });
  const page = await host.invoke("GET", `/campaigns/${campaignId}/reader`);
  assert.equal(page.status, 200, JSON.stringify(page.body));
  assert.deepEqual(
    page.body.turns.map((turn) => turn.id),
    [opened.turnId, act3.turnId],
  );
  assert.equal(page.body.skippedUnreadable, 1);
  // The cursor stays conservative and the next page terminates.
  assert.equal(page.body.before, opened.turnId);
  const next = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/reader?before=${encodeURIComponent(page.body.before)}`,
  );
  assert.equal(next.status, 200);
  assert.deepEqual(next.body.turns, []);
  assert.equal(next.body.before, null);
});

test("reader pages never expose GM-only fields, hidden values, or future records", async (t) => {
  const chat = storyChat({
    openingRecords: {
      npcs: [
        {
          op: "create",
          ref: "new:npc:0",
          name: "Ferryman",
          knownToPlayer: true,
          role: "Guide",
          learned: "KNOWS_SENTINEL",
        },
      ],
      facts: [{ op: "add", text: "The ferryman fears the Lock Guild.", kind: "clue", about: "new:npc:0" }],
    },
    records: (count) =>
      count === 1
        ? {
            npcs: [
              {
                op: "update",
                ref: "npc:1",
                want: "WANT_SENTINEL",
                nextAction: "NEXT_ACTION_SENTINEL",
              },
            ],
            facts: [{ op: "add", text: "FUTURE_FACT_SENTINEL", kind: "clue" }],
          }
        : {},
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act2 = await commitAct(host, campaignId, "req-act-2", opened.requestId, {
    kind: "do",
    text: "Ask about the lock.",
  });

  const page = await host.invoke("GET", `/campaigns/${campaignId}/reader`);
  assert.equal(page.status, 200, JSON.stringify(page.body));
  const serialized = JSON.stringify(page.body);
  for (const sentinel of [
    "KNOWS_SENTINEL",
    "WANT_SENTINEL",
    "NEXT_ACTION_SENTINEL",
    "HIDDEN_HOOK_SENTINEL",
    "HIDDEN_CONTACT_SENTINEL",
    "HIDDEN_SECRET_SENTINEL",
    "HIDDEN_TURN_SENTINEL",
    "HIDDEN_CONCLUSION_SENTINEL",
    "HIDDEN_GOAL_SENTINEL",
    "HIDDEN_SIGN_SENTINEL",
    "HIDDEN_CONSEQUENCE_SENTINEL",
    "HIDDEN_MOVE_SENTINEL",
  ]) {
    assert.equal(serialized.includes(sentinel), false, sentinel);
  }
  for (const key of [
    "stateAfter",
    "operations",
    "planCall",
    "push",
    "model",
    "timing",
    "checkDecision",
    "records",
    "rawOutputs",
    "direction",
    "chapterReplanCopy",
    "pressures",
    "threads",
    "plan",
    "rngKey",
    "counters",
    "causeLog",
    "pendingMove",
    "carriedEvents",
    "knows",
    "want",
    "nextAction",
    "threadId",
    "pressureId",
  ]) {
    assert.equal(serialized.includes(`"${key}"`), false, key);
  }
  // People carry only public fields; person notes come from aboutId facts.
  const opening = page.body.turns[0];
  assert.equal(opening.hereNow.people.length, 1);
  const person = opening.hereNow.people[0];
  assert.deepEqual(Object.keys(person).sort(), ["id", "name", "notes", "role"].sort());
  assert.deepEqual(person.notes, ["The ferryman fears the Lock Guild."]);

  // Future records stay off earlier pages: the opening page predates the fact.
  const early = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/reader?tipTurnId=${encodeURIComponent(opened.turnId)}`,
  );
  assert.equal(early.status, 200);
  assert.equal(JSON.stringify(early.body).includes("FUTURE_FACT_SENTINEL"), false);
  // The head page carries the fact in its own Turn's Here & Now.
  const head = await host.invoke("GET", `/campaigns/${campaignId}/reader`);
  const act2View = head.body.turns.find((turn) => turn.id === act2.turnId);
  assert.ok(act2View.hereNow.learned.some((fact) => fact.text === "FUTURE_FACT_SENTINEL"));
});

test("people appear only after introduction and names come from each Turn's own state", async (t) => {
  const chat = storyChat({
    openingRecords: {
      scene: { location: "River dock", present: ["new:npc:0"] },
      npcs: [
        {
          op: "create",
          ref: "new:npc:0",
          name: "Stranger Sentinel",
          knownToPlayer: false,
          role: "Hooded figure",
        },
      ],
      quests: [],
      facts: [],
      suggestions: [],
    },
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);

  // Before introduction the person is absent and the name never appears.
  const before = await host.invoke("GET", `/campaigns/${campaignId}/reader`);
  assert.equal(before.status, 200);
  assert.deepEqual(before.body.turns[0].hereNow.people, []);
  assert.equal(JSON.stringify(before.body).includes("Stranger Sentinel"), false);

  // A correction introduces the person; the next story Turn carries the name.
  const introduced = await commitCorrection(host, campaignId, "req-corr-know", opened.requestId, [
    { kind: "npc", id: "npc:1", changes: { knownToPlayer: true } },
  ]);
  assert.equal(introduced.status, "committed");
  const act2 = await commitAct(host, campaignId, "req-act-2", "req-corr-know", {
    kind: "do",
    text: "Greet the stranger.",
  });
  // Give the introduction Turn a prose name match for the position derivation.
  const page = await host.invoke("GET", `/campaigns/${campaignId}/reader`);
  assert.equal(page.status, 200, JSON.stringify(page.body));
  const act2View = page.body.turns.find((turn) => turn.id === act2.turnId);
  assert.equal(act2View.hereNow.people.length, 1);
  assert.equal(act2View.hereNow.people[0].name, "Stranger Sentinel");
  assert.equal(act2View.hereNow.people[0].role, "Hooded figure");
  // The opening Turn still shows nobody and no name.
  const openingView = page.body.turns.find((turn) => turn.id === opened.turnId);
  assert.deepEqual(openingView.hereNow.people, []);
  assert.equal(JSON.stringify(openingView).includes("Stranger Sentinel"), false);

  // A later rename must not rewrite earlier pages: names come from each
  // Turn's own public state, never from a newer head.
  const renamed = await commitCorrection(host, campaignId, "req-corr-rename", act2.requestId, [
    { kind: "npc", id: "npc:1", changes: { name: "Renamed Sentinel" } },
  ]);
  assert.equal(renamed.status, "committed");
  const act3 = await commitAct(host, campaignId, "req-act-3", "req-corr-rename", {
    kind: "say",
    text: "Ask the name.",
  });
  const earlierPage = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/reader?tipTurnId=${encodeURIComponent(act2.turnId)}`,
  );
  assert.equal(earlierPage.status, 200);
  assert.equal(JSON.stringify(earlierPage.body).includes("Renamed Sentinel"), false);
  const earlierAct2 = earlierPage.body.turns.find((turn) => turn.id === act2.turnId);
  assert.equal(earlierAct2.hereNow.people[0].name, "Stranger Sentinel");

  const headPage = await host.invoke("GET", `/campaigns/${campaignId}/reader`);
  const act3View = headPage.body.turns.find((turn) => turn.id === act3.turnId);
  assert.equal(act3View.hereNow.people[0].name, "Renamed Sentinel");
});

test("reader roll Turns carry the stored roll with the resolved public check and format exactly", async (t) => {
  let actCount = 0;
  const chat = storyChat({
    decision: () => {
      actCount += 1;
      return actCount === 1 ? decisionCheckReply() : decisionReply(null);
    },
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const offering = await commitAct(host, campaignId, "req-act-2", opened.requestId, {
    kind: "do",
    text: "Force the gate.",
  });
  const offeringData = host.documents.peek(offering.turnId).data;
  const pending = offeringData.stateAfter.pendingCheck;
  assert.ok(pending, "a risky check is pending");
  const roll = await commitRoll(host, campaignId, "req-roll-1", offering.requestId, pending.id);

  const page = await host.invoke("GET", `/campaigns/${campaignId}/reader`);
  assert.equal(page.status, 200, JSON.stringify(page.body));
  const rollView = page.body.turns.find((turn) => turn.id === roll.turnId);
  assert.ok(rollView, "roll turn on the page");
  assert.equal(rollView.kind, "roll");
  // The stored roll travels with the resolved public check offer.
  assert.deepEqual(rollView.roll.dice, pending.result.dice);
  assert.equal(rollView.roll.total, pending.result.total);
  assert.equal(rollView.roll.band, pending.result.band);
  assert.equal(rollView.check.id, pending.id);
  assert.equal(rollView.check.tier, "risky");
  assert.equal(rollView.check.stake, "Force the gate");
  assert.equal(rollView.check.backOff, "allowed");

  // The shared formatter builds the exact line from the stored values, and the
  // client helper agrees with the core formatter (screen = copy = Markdown).
  const stored = host.documents.peek(roll.turnId).data.roll;
  const expected = storedRollLine({
    tier: rollView.check.tier,
    baseTier: rollView.check.baseTier,
    edge: rollView.check.edge,
    dice: stored.dice,
    total: stored.total,
    band: stored.band,
  });
  const formatted = formatReaderTurnRoll(rollView, page.body.turns);
  assert.ok(formatted);
  assert.equal(formatted.line, expected);
  assert.equal(formatted.bandLabel, CHECK_BAND_LABELS[stored.band]);
  assert.equal(formatted.total, stored.total);
  assert.equal(formatted.backOffAllowed, true);
  assert.equal(formatted.instant, false);
  const die = stored.dice[0];
  const natural = die === 20 || die === 1;
  assert.equal(
    formatted.line,
    `Risky roll: ${natural ? `natural ${die}` : die} on d20 (needs 11+) — ${CHECK_BAND_LABELS[stored.band]}`,
  );

  // An instant easy check rolls inside the act Turn and formats as instant.
  const instantOffering = await commitAct(host, campaignId, "req-act-3", roll.requestId, {
    kind: "do",
    text: "Search the crate.",
  });
  // The second act had no check; force an instant check on the next act.
  void instantOffering;
  let decisionCount = 0;
  const instantChat = scriptedChat({
    plan: () => planReply(),
    narrator: () => proseReply("Prose."),
    records: (messages) => {
      const user = messages.at(-1)?.content ?? "";
      if (/Turn type:\s*opening/u.test(user)) return openingRecordsReply();
      return recordsReply();
    },
    decision: () => {
      decisionCount += 1;
      return decisionCount === 1 ? decisionCheckReply({ tier: "easy" }) : decisionReply(null);
    },
  });
  const instantHost = await createHost(t, { "conn-1": { chat: instantChat } });
  const instantCreated = await createCampaign(instantHost);
  const instantId = instantCreated.campaign.id;
  const instantOpened = await openCampaign(instantHost, instantId);
  const instantAct = await commitAct(instantHost, instantId, "req-instant-1", instantOpened.requestId, {
    kind: "do",
    text: "Search the crate.",
  });
  const instantData = instantHost.documents.peek(instantAct.turnId).data;
  assert.ok(instantData.roll, "an easy check rolls inside the act");
  const instantPage = await instantHost.invoke("GET", `/campaigns/${instantId}/reader`);
  assert.equal(instantPage.status, 200, JSON.stringify(instantPage.body));
  const instantView = instantPage.body.turns.find((turn) => turn.id === instantAct.turnId);
  assert.equal(instantView.kind, "act");
  assert.ok(instantView.roll);
  assert.ok(instantView.check);
  const instantInput = rollFormatInputFor(instantView, instantPage.body.turns);
  assert.equal(instantInput.instant, true);
  const instantFormatted = formatReaderTurnRoll(instantView, instantPage.body.turns);
  assert.equal(instantFormatted.instant, true);
  assert.equal(
    instantFormatted.line,
    storedRollLine({
      tier: instantView.check.tier,
      baseTier: instantView.check.baseTier,
      edge: instantView.check.edge,
      dice: instantData.roll.dice,
      total: instantData.roll.total,
      band: instantData.roll.band,
    }),
  );
});
