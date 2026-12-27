import test from "node:test";
import assert from "node:assert/strict";
import { CHECK_BAND_LABELS } from "../src/core/check.ts";
import { storedRollLine } from "../src/core/roll-format.ts";
import { formatReaderTurnRoll, rollFormatInputFor } from "../src/client/reader/page.ts";
import { parseReaderPage } from "../src/client/reader/types.ts";
import {
  commitAct,
  commitBackOff,
  commitCorrection,
  commitRoll,
  createCampaign,
  createHost,
  decisionCheckReply,
  decisionReply,
  openCampaign,
  openingRecordsReply,
  proseReply,
  progressIdFor,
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

// Writes stored ready speaker rows for one Turn directly into the Progress
// document, the way the speaker feature stores them. Structural validation on
// read still applies, so the rows must be well formed.
async function setSpeakerRows(host, campaignId, turnId, rows) {
  const progressId = progressIdFor(campaignId);
  const record = host.documents.peek(progressId);
  assert.ok(record, "progress record exists");
  const data = structuredClone(record.data);
  const others = data.turnAnnotations.filter((entry) => entry.turnId !== turnId);
  data.turnAnnotations = [
    ...others,
    {
      turnId,
      speaker: {
        status: "ready",
        quotes: rows,
        failureCode: null,
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    },
  ];
  const updated = await host.documents.store.update({
    id: progressId,
    packageId: "tavola",
    expectedRevision: record.revision,
    name: record.name,
    description: record.description,
    data,
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  assert.ok(updated, "progress update landed");
}

// Pages through the whole chain with the given query suffix, collecting every
// page in newest-first order.
async function pageThrough(host, campaignId, suffix) {
  const pages = [];
  let before = null;
  for (let guard = 0; guard < 50; guard += 1) {
    const query = before === null ? suffix : `${suffix}&before=${encodeURIComponent(before)}`;
    const page = await host.invoke("GET", `/campaigns/${campaignId}/reader${query}`);
    assert.equal(page.status, 200, JSON.stringify(page.body));
    pages.push(page.body);
    if (page.body.before === null) break;
    before = page.body.before;
  }
  return pages;
}

function allPositions(pages, kind) {
  const found = [];
  for (const page of pages) {
    for (const turn of page.turns) {
      for (const position of turn.introductions) {
        if (position.kind === kind) found.push({ turnId: turn.id, ...position });
      }
    }
  }
  return found;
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

  const page3 = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/reader?before=${encodeURIComponent(opened.turnId)}`,
  );
  assert.equal(page3.status, 200);
  assert.deepEqual(page3.body.turns, []);
  assert.equal(page3.body.before, null);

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
});

test("introductions and arrivals emit exactly once across limit=1 pages", async (t) => {
  // The Ferryman is known and present from the opening (chain start).
  const { host, campaignId, opened } = await storyCampaign(t);
  const act2 = await commitAct(host, campaignId, "req-act-2", opened.requestId, {
    kind: "do",
    text: "Ask about the lock.",
  });
  const act3 = await commitAct(host, campaignId, "req-act-3", act2.requestId, {
    kind: "say",
    text: "Ask about the tide.",
  });

  const pages = await pageThrough(host, campaignId, "?limit=1");
  assert.deepEqual(
    pages.map((page) => page.turns.map((turn) => turn.id)),
    [[act3.turnId], [act2.turnId], [opened.turnId]],
    "one Turn per page, newest first",
  );
  const introduced = allPositions(pages, "introduced");
  assert.equal(introduced.length, 1, "exactly one introduction across all pages");
  assert.equal(introduced[0].turnId, opened.turnId, "on the chain-start page");
  assert.equal(introduced[0].label, "Ferryman");
  // The opening carries no arrival (opening Turns never do).
  assert.equal(allPositions(pages, "arrives").length, 0);
});

test("a mid-chain introduction emits exactly once across limit=1 pages", async (t) => {
  let narratorCount = 0;
  let recordsCount = 0;
  const chatWithProse = scriptedChat({
    plan: () => planReply(),
    narrator: () => {
      narratorCount += 1;
      return proseReply(narratorCount === 2 ? "Mara Quell steps forward." : `Prose turn ${narratorCount}.`);
    },
    records: (messages) => {
      const user = messages.at(-1)?.content ?? "";
      if (/Turn type:\s*opening/u.test(user)) {
        return openingRecordsReply({
          npcs: [],
          quests: [],
          facts: [],
          suggestions: [],
          scene: { location: "River dock" },
        });
      }
      recordsCount += 1;
      if (recordsCount > 1) return recordsReply();
      return recordsReply({
        scene: { location: "River dock", present: ["new:npc:0"] },
        npcs: [
          {
            op: "create",
            ref: "new:npc:0",
            name: "Mara Quell",
            knownToPlayer: true,
            role: "Guide",
          },
        ],
      });
    },
    decision: () => decisionReply(null),
  });
  const host = await createHost(t, { "conn-1": { chat: chatWithProse } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act2 = await commitAct(host, campaignId, "req-act-2", opened.requestId, {
    kind: "do",
    text: "Greet the stranger.",
  });
  const act3 = await commitAct(host, campaignId, "req-act-3", act2.requestId, {
    kind: "say",
    text: "Ask about the tide.",
  });

  const pages = await pageThrough(host, campaignId, "?limit=1");
  assert.deepEqual(
    pages.map((page) => page.turns.map((turn) => turn.id)),
    [[act3.turnId], [act2.turnId], [opened.turnId]],
  );
  const introduced = allPositions(pages, "introduced");
  assert.equal(introduced.length, 1, "exactly one introduction across all pages");
  assert.equal(introduced[0].turnId, act2.turnId, "on the first-known page, not the newest");
  assert.equal(introduced[0].label, "Mara Quell");
  assert.equal(introduced[0].paragraphIndex, 0);
  const arrivals = allPositions(pages, "arrives");
  assert.equal(arrivals.length, 1, "exactly one arrival across all pages");
  assert.equal(arrivals[0].turnId, act2.turnId, "on the first-present page");
});

test("markers emit exactly once across correction-separated limit=1 pages", async (t) => {
  let narratorCount = 0;
  let recordsCount = 0;
  const chatWithProse = scriptedChat({
    plan: () => planReply(),
    narrator: () => {
      narratorCount += 1;
      return proseReply(narratorCount === 2 ? "Mara Quell steps forward." : `Prose turn ${narratorCount}.`);
    },
    records: (messages) => {
      const user = messages.at(-1)?.content ?? "";
      if (/Turn type:\s*opening/u.test(user)) {
        return openingRecordsReply({
          npcs: [],
          quests: [],
          facts: [],
          suggestions: [],
          scene: { location: "River dock" },
        });
      }
      recordsCount += 1;
      if (recordsCount > 1) return recordsReply();
      return recordsReply({
        scene: { location: "River dock", present: ["new:npc:0"] },
        npcs: [
          {
            op: "create",
            ref: "new:npc:0",
            name: "Mara Quell",
            knownToPlayer: true,
            role: "Guide",
          },
        ],
      });
    },
    decision: () => decisionReply(null),
  });
  const host = await createHost(t, { "conn-1": { chat: chatWithProse } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act2 = await commitAct(host, campaignId, "req-act-2", opened.requestId, {
    kind: "do",
    text: "Greet the stranger.",
  });
  const corrected = await commitCorrection(host, campaignId, "req-corr-1", act2.requestId, [
    { kind: "scene", changes: { location: "Upper stairs" } },
  ]);
  assert.equal(corrected.status, "committed");
  const act3 = await commitAct(host, campaignId, "req-act-3", "req-corr-1", {
    kind: "say",
    text: "Climb the stairs.",
  });

  const pages = await pageThrough(host, campaignId, "?limit=1");
  assert.deepEqual(
    pages.map((page) => page.turns.map((turn) => turn.id)),
    [[act3.turnId], [act2.turnId], [opened.turnId]],
    "corrections never occupy a page",
  );
  const introduced = allPositions(pages, "introduced");
  assert.equal(introduced.length, 1, "exactly one introduction across the correction boundary");
  assert.equal(introduced[0].turnId, act2.turnId);
  const arrivals = allPositions(pages, "arrives");
  assert.equal(arrivals.length, 1, "exactly one arrival across the correction boundary");
  assert.equal(arrivals[0].turnId, act2.turnId);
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

test("the byte cap measures final views including introduction labels", async (t) => {
  // Host A measures the real final and pre-label sizes of a two-Turn page.
  const hostA = await createHost(t, { "conn-1": { chat: storyChat() } });
  const createdA = await createCampaign(hostA);
  const campaignA = createdA.campaign.id;
  const openedA = await openCampaign(hostA, campaignA);
  const actA = await commitAct(hostA, campaignA, "req-act-2", openedA.requestId, {
    kind: "do",
    text: "Ask about the lock.",
  });
  const full = await hostA.invoke("GET", `/campaigns/${campaignA}/reader`);
  assert.equal(full.status, 200, JSON.stringify(full.body));
  assert.equal(full.body.turns.length, 2);
  const sizeOf = (view) => Buffer.byteLength(JSON.stringify(view), "utf8");
  const newest = full.body.turns[1];
  const oldest = full.body.turns[0];
  assert.ok(oldest.introductions.length > 0, "the chain-start Turn carries an introduction label");
  const finNew = sizeOf(newest);
  const finOld = sizeOf(oldest);
  const preNew = sizeOf({ ...newest, introductions: [] });
  const preOld = sizeOf({ ...oldest, introductions: [] });
  assert.ok(finNew + finOld > preNew + preOld, "labels add real bytes");
  // A cap that fits the pre-label sum but not the final sum.
  const cap = preNew + preOld;
  assert.ok(cap < finNew + finOld);

  // Host B runs the same script under that cap: the final-size measurement
  // keeps one Turn where a pre-label measurement would have kept two.
  const hostB = await createHost(t, { "conn-1": { chat: storyChat() } }, { readerPageByteCap: cap });
  const createdB = await createCampaign(hostB);
  const campaignB = createdB.campaign.id;
  const openedB = await openCampaign(hostB, campaignB);
  const actB = await commitAct(hostB, campaignB, "req-act-2", openedB.requestId, {
    kind: "do",
    text: "Ask about the lock.",
  });
  const capped = await hostB.invoke("GET", `/campaigns/${campaignB}/reader`);
  assert.equal(capped.status, 200, JSON.stringify(capped.body));
  assert.deepEqual(
    capped.body.turns.map((turn) => turn.id),
    [actB.turnId],
    "final-size measurement keeps only the newest Turn",
  );
  assert.equal(capped.body.before, actB.turnId, "cursor advances to the kept Turn");
  const next = await hostB.invoke(
    "GET",
    `/campaigns/${campaignB}/reader?before=${encodeURIComponent(capped.body.before)}`,
  );
  assert.deepEqual(
    next.body.turns.map((turn) => turn.id),
    [openedB.turnId],
  );
  assert.equal(next.body.before, null);
  // The introduction marker emits exactly once, on the chain-start page.
  const intros = [
    ...capped.body.turns.flatMap((turn) => turn.introductions),
    ...next.body.turns.flatMap((turn) => turn.introductions),
  ];
  assert.equal(intros.length, 1);
  assert.equal(intros[0].label, "Ferryman");
  void actA;
});

test("an all-unreadable window returns a cursor that advances to older readable Turns", async (t) => {
  const { host, campaignId, opened } = await storyCampaign(t);
  const act2 = await commitAct(host, campaignId, "req-act-2", opened.requestId, {
    kind: "do",
    text: "Ask about the lock.",
  });
  const act3 = await commitAct(host, campaignId, "req-act-3", act2.requestId, {
    kind: "say",
    text: "Ask about the tide.",
  });

  // Trigger first-touch recovery while healthy, then hide the two newest Turns.
  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detail.status, 200);
  const writesBefore = writeCounts(host.documents);
  host.documents.faults.add({
    op: "getById",
    mode: "hide",
    times: 100,
    when: (input) => input.id === act2.turnId || input.id === act3.turnId,
  });

  // limit=2 plans exactly the two hidden Turns: the page is empty but the
  // cursor advances past the attempted window instead of stalling at null.
  const stalled = await host.invoke("GET", `/campaigns/${campaignId}/reader?limit=2`);
  assert.equal(stalled.status, 200, JSON.stringify(stalled.body));
  assert.deepEqual(stalled.body.turns, []);
  assert.equal(stalled.body.skippedUnreadable, 2);
  assert.equal(stalled.body.before, act2.turnId, "cursor advances past the unreadable window");

  const resumed = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/reader?limit=2&before=${encodeURIComponent(stalled.body.before)}`,
  );
  assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
  assert.deepEqual(
    resumed.body.turns.map((turn) => turn.id),
    [opened.turnId],
    "the next request reaches the older readable Turn",
  );
  assert.equal(resumed.body.before, null);
  assert.deepEqual(writeCounts(host.documents), writesBefore, "paging performs no durable writes");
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

  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detail.status, 200);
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
  const marked = await host.invoke("PATCH", `/campaigns/${campaignId}/turns/${opened.turnId}/bookmark`, {
    marked: true,
    expectedBookmarkRevision: null,
  });
  assert.equal(marked.status, 200);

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
    "speaker",
    "quotes",
    "feedback",
    "turnAnnotations",
    "bookmark",
    "markedAt",
    "note",
    "revision",
  ]) {
    assert.equal(serialized.includes(`"${key}"`), false, key);
  }
  const opening = page.body.turns[0];
  assert.equal(opening.bookmarked, true, "bookmark flag projects publicly on marked Turn");
  assert.equal(opening.bookmarkRevision, 1, "bookmark revision projects publicly on marked Turn");
  assert.equal(opening.hereNow.people.length, 1);
  const person = opening.hereNow.people[0];
  assert.deepEqual(Object.keys(person).sort(), ["id", "known", "label", "name", "notes", "role"].sort());
  assert.equal(person.known, true);
  assert.deepEqual(person.notes, ["The ferryman fears the Lock Guild."]);

  const early = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/reader?tipTurnId=${encodeURIComponent(opened.turnId)}`,
  );
  assert.equal(early.status, 200);
  assert.equal(JSON.stringify(early.body).includes("FUTURE_FACT_SENTINEL"), false);
  const head = await host.invoke("GET", `/campaigns/${campaignId}/reader`);
  const act2View = head.body.turns.find((turn) => turn.id === act2.turnId);
  assert.ok(act2View.hereNow.learned.some((fact) => fact.text === "FUTURE_FACT_SENTINEL"));
});

test("unknown present people stay visible with safe labels and names follow each Turn", async (t) => {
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

  // Before introduction the person is visible by safe role, never by name.
  const before = await host.invoke("GET", `/campaigns/${campaignId}/reader`);
  assert.equal(before.status, 200);
  const openingView = before.body.turns[0];
  assert.equal(openingView.hereNow.people.length, 1, "unknown present person stays visible");
  assert.equal(openingView.hereNow.people[0].known, false);
  assert.equal(openingView.hereNow.people[0].name, undefined, "no name while unknown");
  assert.equal(openingView.hereNow.people[0].label, "Hooded figure");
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
  const page = await host.invoke("GET", `/campaigns/${campaignId}/reader`);
  assert.equal(page.status, 200, JSON.stringify(page.body));
  const act2View = page.body.turns.find((turn) => turn.id === act2.turnId);
  assert.equal(act2View.hereNow.people.length, 1);
  assert.equal(act2View.hereNow.people[0].known, true);
  assert.equal(act2View.hereNow.people[0].name, "Stranger Sentinel");
  assert.equal(act2View.hereNow.people[0].label, "Stranger Sentinel");
  // The introduction marker emits on the first-known page.
  const intros = page.body.turns.flatMap((turn) =>
    turn.introductions.filter((position) => position.kind === "introduced"),
  );
  assert.equal(intros.length, 1);
  assert.equal(intros[0].label, "Stranger Sentinel");
  // The opening Turn still shows the name-free label and no name.
  const openingAfter = page.body.turns.find((turn) => turn.id === opened.turnId);
  assert.equal(openingAfter.hereNow.people[0].known, false);
  assert.equal(openingAfter.hereNow.people[0].label, "Hooded figure");
  assert.equal(JSON.stringify(openingAfter).includes("Stranger Sentinel"), false);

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

test("reader route omits raw appearance for an unknown person with a safe role", async (t) => {
  const name = "Vesper Quill";
  const safeRole = "Hooded figure";
  const unsafeAppearance = `${name} under a CRIMSON_CLOAK_SENTINEL`;
  const chat = storyChat({
    openingRecords: {
      scene: { location: "River dock", present: ["new:npc:0"] },
      npcs: [
        {
          op: "create",
          ref: "new:npc:0",
          name,
          knownToPlayer: false,
          role: safeRole,
          appearance: unsafeAppearance,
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
  await openCampaign(host, campaignId);

  const page = await host.invoke("GET", `/campaigns/${campaignId}/reader`);
  assert.equal(page.status, 200, JSON.stringify(page.body));
  const opening = page.body.turns[0];
  assert.equal(opening.hereNow.people.length, 1);
  const person = opening.hereNow.people[0];
  assert.deepEqual(person, { id: "npc:1", known: false, label: safeRole, notes: [] });

  for (const serialized of [JSON.stringify(person), JSON.stringify(page.body)]) {
    assert.equal(serialized.includes(name), false, "unknown name never appears on the page");
    assert.equal(serialized.includes(unsafeAppearance), false, "raw appearance never appears on the page");
    assert.equal(serialized.includes("CRIMSON_CLOAK_SENTINEL"), false, "appearance sentinel never appears");
    assert.equal(serialized.includes(safeRole), true, "safe label remains");
  }

  const parsed = parseReaderPage(page.body);
  assert.ok(parsed);
  assert.deepEqual(parsed.turns[0].hereNow.people[0], person);
});

test("reader route omits raw role for an unknown person with a safe appearance", async (t) => {
  const name = "Sable Wren";
  const unsafeRole = `${name}, the OCHRE_WARDEN_SENTINEL`;
  const safeAppearance = "A tall figure in a grey cloak";
  const chat = storyChat({
    openingRecords: {
      scene: { location: "River dock", present: ["new:npc:0", "new:npc:1"] },
      npcs: [
        {
          op: "create",
          ref: "new:npc:0",
          name,
          knownToPlayer: false,
          role: unsafeRole,
          appearance: safeAppearance,
        },
        {
          op: "create",
          ref: "new:npc:1",
          name: "Mara Quell",
          knownToPlayer: true,
          role: "Guide",
          appearance: "Weathered coat",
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
  await openCampaign(host, campaignId);

  const page = await host.invoke("GET", `/campaigns/${campaignId}/reader`);
  assert.equal(page.status, 200, JSON.stringify(page.body));
  const opening = page.body.turns[0];
  assert.equal(opening.hereNow.people.length, 2);
  const person = opening.hereNow.people.find((entry) => entry.id === "npc:1");
  assert.deepEqual(person, { id: "npc:1", known: false, label: safeAppearance, notes: [] });

  // Known people keep their name, raw role, and appearance on the route.
  const known = opening.hereNow.people.find((entry) => entry.id === "npc:2");
  assert.deepEqual(known, {
    id: "npc:2",
    known: true,
    name: "Mara Quell",
    label: "Mara Quell",
    role: "Guide",
    appearance: "Weathered coat",
    notes: [],
  });

  for (const serialized of [JSON.stringify(person), JSON.stringify(page.body)]) {
    assert.equal(serialized.includes(name), false, "unknown name never appears on the page");
    assert.equal(serialized.includes(unsafeRole), false, "raw role never appears on the page");
    assert.equal(serialized.includes("OCHRE_WARDEN_SENTINEL"), false, "role sentinel never appears");
    assert.equal(serialized.includes(safeAppearance), true, "safe label remains");
  }

  const parsed = parseReaderPage(page.body);
  assert.ok(parsed);
  assert.deepEqual(
    parsed.turns[0].hereNow.people.find((entry) => entry.id === "npc:1"),
    person,
  );
});

test("an unknown NPC's stored ready quote locates the arrival without leaking", async (t) => {
  const chat = scriptedChat({
    plan: () => planReply(),
    narrator: (() => {
      let count = 0;
      return () => {
        count += 1;
        return proseReply(
          count === 2
            ? 'A hooded figure blocks the road.\n\n"Turn back," the figure says.'
            : `Prose turn ${count}.`,
        );
      };
    })(),
    records: (messages) => {
      const user = messages.at(-1)?.content ?? "";
      if (/Turn type:\s*opening/u.test(user)) {
        return openingRecordsReply({
          npcs: [],
          quests: [],
          facts: [],
          suggestions: [],
          scene: { location: "River dock" },
        });
      }
      return recordsReply({
        scene: { location: "River dock", present: ["new:npc:0"] },
        npcs: [
          {
            op: "create",
            ref: "new:npc:0",
            name: "Unknown Name Sentinel",
            knownToPlayer: false,
            role: "Hooded figure",
          },
        ],
      });
    },
    decision: () => decisionReply(null),
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act2 = await commitAct(host, campaignId, "req-act-2", opened.requestId, {
    kind: "do",
    text: "Stand your ground.",
  });
  // Store a ready speaker row attributing the act's quote to the unknown NPC.
  await setSpeakerRows(host, campaignId, act2.turnId, [{ q: 1, speaker: "npc:1", origin: "model" }]);

  const page = await host.invoke("GET", `/campaigns/${campaignId}/reader`);
  assert.equal(page.status, 200, JSON.stringify(page.body));
  const act2View = page.body.turns.find((turn) => turn.id === act2.turnId);
  const arrival = act2View.introductions.find((position) => position.kind === "arrives");
  assert.ok(arrival, "the stored ready quote locates the silent arrival");
  assert.equal(arrival.npcId, "npc:1");
  assert.equal(arrival.paragraphIndex, 1, "arrival at the quote paragraph");
  assert.equal(arrival.label, "Hooded figure", "role label, never the unknown name");
  const serialized = JSON.stringify(page.body);
  assert.equal(serialized.includes("Unknown Name Sentinel"), false, "unknown name never leaks");
  assert.equal(serialized.includes('"speaker"'), false, "raw speaker rows never leak");
  assert.equal(serialized.includes('"quotes"'), false, "raw quote rows never leak");
  // Here & Now shows the same person by safe role.
  assert.equal(act2View.hereNow.people[0].known, false);
  assert.equal(act2View.hereNow.people[0].label, "Hooded figure");
  void opened;
});

test("a same-Turn arrival before the name keeps a name-free label (r20, host level)", async (t) => {
  const chat = scriptedChat({
    plan: () => planReply(),
    narrator: (() => {
      let count = 0;
      return () => {
        count += 1;
        return proseReply(
          count === 2
            ? 'A cloaked figure blocks the road.\n\n"Turn back," the figure says.\n\nMara Quell lowers her hood.'
            : `Prose turn ${count}.`,
        );
      };
    })(),
    records: (messages) => {
      const user = messages.at(-1)?.content ?? "";
      if (/Turn type:\s*opening/u.test(user)) {
        return openingRecordsReply({
          npcs: [],
          quests: [],
          facts: [],
          suggestions: [],
          scene: { location: "River dock" },
        });
      }
      return recordsReply({
        scene: { location: "River dock", present: ["new:npc:0"] },
        npcs: [
          {
            op: "create",
            ref: "new:npc:0",
            name: "Mara Quell",
            knownToPlayer: true,
            role: "Cloaked figure",
          },
        ],
      });
    },
    decision: () => decisionReply(null),
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act2 = await commitAct(host, campaignId, "req-act-2", opened.requestId, {
    kind: "do",
    text: "Stand your ground.",
  });
  await setSpeakerRows(host, campaignId, act2.turnId, [{ q: 1, speaker: "npc:1", origin: "model" }]);

  const page = await host.invoke("GET", `/campaigns/${campaignId}/reader`);
  assert.equal(page.status, 200, JSON.stringify(page.body));
  const act2View = page.body.turns.find((turn) => turn.id === act2.turnId);
  const arrival = act2View.introductions.find((position) => position.kind === "arrives");
  assert.ok(arrival);
  assert.equal(arrival.paragraphIndex, 1, "arrival at the quote paragraph");
  assert.equal(arrival.label, "Cloaked figure", "name-free label before the name position");
  assert.equal(arrival.label.includes("Mara"), false);
  const introduced = act2View.introductions.find((position) => position.kind === "introduced");
  assert.ok(introduced);
  assert.equal(introduced.paragraphIndex, 2, "introduction at the name paragraph");
  assert.equal(introduced.label, "Mara Quell");
  void opened;
});

test("a back-off Turn keeps its public offering check on the same and separate pages", async (t) => {
  const chat = storyChat({
    decision: (() => {
      let count = 0;
      return () => {
        count += 1;
        return count === 1
          ? decisionCheckReply({ onBackOff: "The fence keeps your deposit." })
          : decisionReply(null);
      };
    })(),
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
  const backOff = await commitBackOff(host, campaignId, "req-back-1", offering.requestId, pending.id);

  // Same page: the back-off Turn carries the resolved public offering check.
  const page = await host.invoke("GET", `/campaigns/${campaignId}/reader`);
  assert.equal(page.status, 200, JSON.stringify(page.body));
  const backOffView = page.body.turns.find((turn) => turn.id === backOff.turnId);
  assert.ok(backOffView, "back-off Turn on the page");
  assert.equal(backOffView.kind, "back_off");
  assert.deepEqual(backOffView.backOff, { checkId: pending.id });
  assert.ok(backOffView.check, "offering check resolved on the same page");
  assert.equal(backOffView.check.id, pending.id);
  assert.equal(backOffView.check.stake, "Force the gate");
  assert.equal(backOffView.check.backOff, "allowed");
  assert.equal(backOffView.check.onBackOff, "The fence keeps your deposit.");

  // Separate page: with limit=1 the offering Turn sits on another page and the
  // back-off Turn still retains its public offering check.
  const single = await host.invoke("GET", `/campaigns/${campaignId}/reader?limit=1`);
  assert.equal(single.status, 200, JSON.stringify(single.body));
  assert.deepEqual(
    single.body.turns.map((turn) => turn.id),
    [backOff.turnId],
  );
  const singleView = single.body.turns[0];
  assert.ok(singleView.check, "offering check resolved across the page boundary");
  assert.equal(singleView.check.id, pending.id);
  assert.equal(singleView.check.stake, "Force the gate");
  assert.equal(singleView.check.backOff, "allowed");
  assert.equal(singleView.check.onBackOff, "The fence keeps your deposit.");
});

test("reader roll Turns carry the stored roll with the resolved public check and format exactly", async (t) => {
  const chat = storyChat({
    decision: (() => {
      let count = 0;
      return () => {
        count += 1;
        return count === 1 ? decisionCheckReply() : decisionReply(null);
      };
    })(),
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
  assert.deepEqual(rollView.roll.dice, pending.result.dice);
  assert.equal(rollView.roll.total, pending.result.total);
  assert.equal(rollView.roll.band, pending.result.band);
  assert.equal(rollView.check.id, pending.id);
  assert.equal(rollView.check.tier, "risky");
  assert.equal(rollView.check.stake, "Force the gate");
  assert.equal(rollView.check.backOff, "allowed");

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
  const instantChat = scriptedChat({
    plan: () => planReply(),
    narrator: () => proseReply("Prose."),
    records: (messages) => {
      const user = messages.at(-1)?.content ?? "";
      if (/Turn type:\s*opening/u.test(user)) return openingRecordsReply();
      return recordsReply();
    },
    decision: (() => {
      let count = 0;
      return () => {
        count += 1;
        return count === 1 ? decisionCheckReply({ tier: "easy" }) : decisionReply(null);
      };
    })(),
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

test("reader speakerLabels carry masked public labels only when speaker connection is on", async (t) => {
  const chat = scriptedChat({
    plan: () => planReply(),
    narrator: (() => {
      let count = 0;
      return () => {
        count += 1;
        return proseReply(
          count === 2
            ? '"Steady now," Mara says.\n\n"Turn back," the stranger says.'
            : `Prose turn ${count}.`,
        );
      };
    })(),
    records: (messages) => {
      const user = messages.at(-1)?.content ?? "";
      if (/Turn type:\s*opening/u.test(user)) {
        return openingRecordsReply({
          npcs: [
            { op: "create", ref: "new:npc:0", name: "Mara Quell", knownToPlayer: true, role: "Ferry pilot" },
            {
              op: "create",
              ref: "new:npc:1",
              name: "Hidden Speaker Sentinel",
              knownToPlayer: false,
              role: "Stranger",
            },
          ],
          scene: { location: "River dock", present: ["new:npc:0", "new:npc:1"] },
        });
      }
      return recordsReply({ scene: { location: "River dock", present: ["npc:1", "npc:2"] } });
    },
    decision: () => decisionReply(null),
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act2 = await commitAct(host, campaignId, "req-spk-act", opened.requestId, {
    kind: "do",
    text: "Listen at the gate.",
  });
  await setSpeakerRows(host, campaignId, act2.turnId, [
    { q: 1, speaker: "npc:1", origin: "model" },
    { q: 2, speaker: "npc:2", origin: "model" },
  ]);

  // Off by default: stored ready rows never show while the speaker connection is Off.
  const offPage = await host.invoke("GET", `/campaigns/${campaignId}/reader`);
  assert.equal(offPage.status, 200);
  const offView = offPage.body.turns.find((entry) => entry.id === act2.turnId);
  assert.deepEqual(offView.speakerLabels, []);

  // Enable speaker connection without running any ensure.
  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  const patched = await host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: detail.body.revision,
    speakerConnectionId: "conn-1",
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));

  const onPage = await host.invoke("GET", `/campaigns/${campaignId}/reader`);
  assert.equal(onPage.status, 200);
  const onView = onPage.body.turns.find((entry) => entry.id === act2.turnId);
  assert.deepEqual(onView.speakerLabels, [
    { q: 1, label: "Mara Quell" },
    { q: 2, label: "Not sure" },
  ]);
  const serialized = JSON.stringify(onPage.body);
  assert.equal(serialized.includes("Hidden Speaker Sentinel"), false, "hidden speaker name never leaks");
  assert.equal(serialized.includes('"speaker"'), false, "raw speaker key never present");
  assert.equal(serialized.includes('"quotes"'), false, "raw quotes key never present");
  const parsed = parseReaderPage(onPage.body);
  assert.ok(parsed, "client parser accepts projected speakerLabels");
  for (const turn of parsed.turns) {
    for (const label of turn.speakerLabels) {
      assert.deepEqual(Object.keys(label).sort(), ["label", "q"]);
    }
  }
});
