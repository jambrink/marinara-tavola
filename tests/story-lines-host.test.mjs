import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import { ROUTE_ERROR_CODES } from "../src/core/codes.ts";
import { TURN_ANNOTATION_LIMITS } from "../src/core/limits.ts";
import { canonicalJsonLength } from "../src/core/canonical.ts";
import { isTurnOnChain, validateProgressDocument } from "../src/core/progress.ts";
import { validateTurnDocument } from "../src/core/turn.ts";
import { validateBackupEnvelope } from "../src/core/backup.ts";
import { isInstantOffer, validatePendingCheck } from "../src/core/check.ts";
import {
  createLine,
  getLines,
  getReader,
  getTurnBookmark,
  moveHead,
  patchTurnBookmark,
  selectLine,
} from "../src/client/api.ts";
import { TavolaDocumentStore } from "../src/server/store.ts";
import { recoverCampaignProgress } from "../src/server/recovery.ts";
import { BACKUP_UNSUPPORTED_OLDER_MESSAGE } from "../src/server/backup.ts";
import { defaultPlanReply, responseOk, waitForCondition, waitForJob } from "./fake-host.mjs";
import {
  commitAct,
  commitRegenerate,
  createCampaign,
  createHost,
  decisionCheckReply,
  decisionReply,
  openCampaign,
  openingRecordsReply,
  progressIdFor,
  proseReply,
  recordsReply,
  scriptedChat,
  startAct,
  startRegenerate,
} from "./host-kit.mjs";

const NOW_ISO = "2026-12-26T12:00:00.000Z";
const sha256Hex = (value) => createHash("sha256").update(value).digest("hex");

function makeChat(handlers = {}) {
  const counts = { decision: 0, narrator: 0, records: 0, plan: 0, replan: 0 };
  return scriptedChat({
    decision: (messages) => {
      const idx = counts.decision++;
      const h = handlers.decision;
      let result;
      if (typeof h === "function") result = h(messages, idx);
      else if (Array.isArray(h) && h.length > 0) {
        const item = h[Math.min(idx, h.length - 1)];
        result = typeof item === "function" ? item(messages, idx) : item;
      }
      return result !== undefined ? result : decisionReply(null);
    },
    narrator: (messages) => {
      const idx = counts.narrator++;
      const h = handlers.narrator;
      let result;
      if (typeof h === "function") result = h(messages, idx);
      else if (Array.isArray(h) && h.length > 0) {
        const item = h[Math.min(idx, h.length - 1)];
        result = typeof item === "function" ? item(messages, idx) : item;
      }
      return result !== undefined ? result : proseReply("The ferryman looks up.");
    },
    records: (messages) => {
      const idx = counts.records++;
      const h = handlers.records;
      let result;
      if (typeof h === "function") result = h(messages, idx);
      else if (Array.isArray(h) && h.length > 0) {
        const item = h[Math.min(idx, h.length - 1)];
        result = typeof item === "function" ? item(messages, idx) : item;
      }
      return result !== undefined ? result : idx === 0 ? openingRecordsReply() : recordsReply();
    },
    plan: (messages) => {
      const idx = counts.plan++;
      const h = handlers.plan;
      let result;
      if (typeof h === "function") result = h(messages, idx);
      else if (Array.isArray(h) && h.length > 0) {
        const item = h[Math.min(idx, h.length - 1)];
        result = typeof item === "function" ? item(messages, idx) : item;
      }
      return result !== undefined ? result : responseOk(defaultPlanReply({ pressures: [] }));
    },
    replan: (messages) => {
      const idx = counts.replan++;
      const h = handlers.replan;
      let result;
      if (typeof h === "function") result = h(messages, idx);
      else if (Array.isArray(h) && h.length > 0) {
        const item = h[Math.min(idx, h.length - 1)];
        result = typeof item === "function" ? item(messages, idx) : item;
      }
      return result !== undefined
        ? result
        : responseOk({
            threads: [
              {
                title: `Next chapter main ${idx + 1}`,
                objective: "Follow the fresh clue.",
                lead: "A marked lantern",
                secret: "Hidden next secret",
                turn: "Hidden next turn",
                conclusion: "Hidden next conclusion",
              },
            ],
            pressures: [],
          });
    },
  });
}

function progressData(host, campaignId) {
  return host.documents.peek(progressIdFor(campaignId)).data;
}

function mainLine(host, campaignId) {
  const p = progressData(host, campaignId);
  return p.lines[0] ?? null;
}

async function campaignDetail(host, campaignId) {
  const res = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
}

function assertProgressValid(host, campaignId) {
  const v = validateProgressDocument(progressData(host, campaignId));
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  for (const line of v.ok ? v.value.lines : []) {
    assert.equal(
      isTurnOnChain(v.value.nodes, line.forkTurnId, line.tipTurnId),
      true,
      `fork on tip chain for ${line.name}`,
    );
  }
}

async function seedStoredTurn(host, turnId, mutate) {
  const record = host.documents.peek(turnId);
  const data = structuredClone(record.data);
  mutate(data);
  const updated = await host.documents.store.update({
    id: turnId,
    packageId: "tavola",
    expectedRevision: record.revision,
    name: record.name,
    description: record.description,
    data,
    updatedAt: record.updatedAt,
  });
  assert.notEqual(updated, null);
}

async function seedProgress(host, campaignId, mutate) {
  const pid = progressIdFor(campaignId);
  const record = host.documents.peek(pid);
  const data = structuredClone(record.data);
  mutate(data);
  const updated = await host.documents.store.update({
    id: pid,
    packageId: "tavola",
    expectedRevision: record.revision,
    name: record.name,
    description: record.description,
    data,
    updatedAt: record.updatedAt,
  });
  assert.notEqual(updated, null);
}

async function currentHeadRequestId(host, campaignId) {
  return (await campaignDetail(host, campaignId)).progress.headRequestId;
}

test("bookmark routes set, clear, no-op, conflict with current state, merge with feedback, and make no model calls", async (t) => {
  const host = await createHost(t, {
    "conn-1": { chat: makeChat() },
  });
  const created = await createCampaign(host);
  const cid = created.campaign.id;
  const opened = await openCampaign(host, cid);
  const act = await commitAct(host, cid, "req-bm-act", opened.requestId, {
    kind: "do",
    text: "Look at the bell.",
  });
  const base = `/campaigns/${cid}/turns/${act.turnId}/bookmark`;
  const chatCallsBefore = host.models.calls.chatComplete;

  // Unmarked initially; clear on unmarked is a no-op even with a mismatched revision.
  const initial = await host.invoke("GET", base);
  assert.equal(initial.status, 200);
  assert.equal(initial.body.bookmark, null);
  const clearAbsent = await host.invoke("PATCH", base, { marked: false, expectedBookmarkRevision: 99 });
  assert.equal(clearAbsent.status, 200);
  assert.equal(clearAbsent.body.bookmark, null);

  host.documents.resetCalls();
  const mark1 = await host.invoke("PATCH", base, { marked: true, expectedBookmarkRevision: null });
  assert.equal(mark1.status, 200, JSON.stringify(mark1.body));
  assert.equal(mark1.body.bookmark.revision, 1);
  assert.ok(!Number.isNaN(Date.parse(mark1.body.bookmark.markedAt)));

  // Same-value mark is a no-op BEFORE revision guard: stale revision also returns current bookmark without writing.
  host.documents.resetCalls();
  const markAgain = await host.invoke("PATCH", base, { marked: true, expectedBookmarkRevision: 77 });
  assert.equal(markAgain.status, 200);
  assert.deepEqual(markAgain.body.bookmark, mark1.body.bookmark);
  assert.equal(host.documents.calls.update, 0, "same-value bookmark write made zero Progress updates");

  // Stale unmark (expected null while marked) -> 409 conflict carrying current bookmark state, no write.
  const staleClear = await host.invoke("PATCH", base, { marked: false, expectedBookmarkRevision: null });
  assert.equal(staleClear.status, 409);
  assert.equal(staleClear.body.error, ROUTE_ERROR_CODES.conflict);
  assert.deepEqual(staleClear.body.bookmark, mark1.body.bookmark);

  // Feedback write on the same Turn preserves bookmark; bookmark write preserves feedback and its revision.
  const fbPath = `/campaigns/${cid}/turns/${act.turnId}/feedback`;
  const fb1 = await host.invoke("PATCH", fbPath, {
    rating: "up",
    note: "Good turn.",
    expectedFeedbackRevision: null,
  });
  assert.equal(fb1.status, 200);
  const bmRecord = await host.invoke("GET", base);
  assert.deepEqual(bmRecord.body.bookmark, mark1.body.bookmark);
  const fb2 = await host.invoke("PATCH", fbPath, { rating: "down", note: null, expectedFeedbackRevision: 1 });
  assert.equal(fb2.status, 200);
  const bmAfterFb = await host.invoke("GET", base);
  assert.deepEqual(bmAfterFb.body.bookmark, mark1.body.bookmark, "bookmark survives feedback update");

  // Concurrent feedback lands during bookmark CAS miss -> bookmark retries and merges only its own part.
  let injected = false;
  host.documents.hooks.beforeUpdate = async (input) => {
    if (injected || input.id !== progressIdFor(cid)) return;
    injected = true;
    const cur = host.documents.peek(progressIdFor(cid));
    const next = structuredClone(cur.data);
    next.turnAnnotations = next.turnAnnotations.map((a) =>
      a.turnId === act.turnId
        ? { ...a, feedback: { rating: "up", note: "Concurrent note", feedbackRevision: 9 } }
        : a,
    );
    await host.documents.store.update({
      id: progressIdFor(cid),
      packageId: "tavola",
      expectedRevision: cur.revision,
      name: cur.name,
      description: cur.description,
      data: next,
      updatedAt: cur.updatedAt,
    });
    host.documents.faults.add({
      op: "update",
      mode: "null",
      times: 1,
      when: (i) => i.id === progressIdFor(cid),
    });
  };
  const clearWithFeedbackKept = await host.invoke("PATCH", base, {
    marked: false,
    expectedBookmarkRevision: 1,
  });
  host.documents.hooks.beforeUpdate = null;
  assert.equal(injected, true, "concurrent write injection ran");
  assert.equal(clearWithFeedbackKept.status, 200, JSON.stringify(clearWithFeedbackKept.body));
  assert.equal(clearWithFeedbackKept.body.bookmark, null);
  const afterBoth = progressData(host, cid).turnAnnotations.find((a) => a.turnId === act.turnId);
  assert.equal(afterBoth.bookmark, undefined);
  assert.equal(
    afterBoth.feedback.feedbackRevision,
    9,
    "concurrent feedback merged by bookmark retry survives",
  );
  assert.equal(afterBoth.feedback.note, "Concurrent note");

  // Reader projection exposes only public bookmark flags and hides annotation internals.
  const reader = await host.invoke("GET", `/campaigns/${cid}/reader`);
  assert.equal(reader.status, 200);
  const rt = reader.body.turns.find((turn) => turn.id === act.turnId);
  assert.equal(rt.bookmarked, false);
  assert.equal(rt.bookmarkRevision, null);
  assert.equal(JSON.stringify(reader.body).includes('"turnAnnotations"'), false);
  assert.equal(JSON.stringify(reader.body).includes('"feedback"'), false);
  assert.equal(JSON.stringify(reader.body).includes('"markedAt"'), false);
  assert.equal(JSON.stringify(reader.body).includes('"note"'), false);

  // Mark again then export reader projection sees flag + revision.
  const mark2 = await host.invoke("PATCH", base, { marked: true, expectedBookmarkRevision: null });
  assert.equal(mark2.status, 200);
  const reader2 = await host.invoke("GET", `/campaigns/${cid}/reader`);
  const rt2 = reader2.body.turns.find((turn) => turn.id === act.turnId);
  assert.equal(rt2.bookmarked, true);
  assert.equal(rt2.bookmarkRevision, mark2.body.bookmark.revision);

  // Bounds and param validation.
  for (const badBody of [
    { marked: "yes", expectedBookmarkRevision: null },
    { marked: true, expectedBookmarkRevision: 0 },
    { marked: true },
    { marked: true, expectedBookmarkRevision: null, extra: 1 },
  ]) {
    const bad = await host.invoke("PATCH", base, badBody);
    assert.equal(bad.status, 400, JSON.stringify(badBody));
  }
  const missing = await host.invoke(
    "GET",
    `/campaigns/${cid}/turns/tavola:turn:00000000-0000-4000-8000-000000009999/bookmark`,
  );
  assert.equal(missing.status, 404);

  assert.equal(
    host.models.calls.chatComplete,
    chatCallsBefore,
    "bookmark and feedback ops made zero model calls",
  );
});

test("bookmark annotations_full refuses growth without dropping feedback or existing bookmarks", async (t) => {
  const host = await createHost(t, { "conn-1": { chat: makeChat() } });
  const created = await createCampaign(host);
  const cid = created.campaign.id;
  const opened = await openCampaign(host, cid);
  const realAct = await commitAct(host, cid, "req-bm-fill-real", opened.requestId, {
    kind: "do",
    text: "Second real turn",
  });
  const progressId = progressIdFor(cid);
  const record = host.documents.peek(progressId);
  const data = structuredClone(record.data);
  const baseNode = data.nodes[0];
  const nodes = [...data.nodes];
  let prevSyntheticParent = baseNode.turnId;
  for (let index = 1; index <= 600; index += 1) {
    const synthId = `tavola:turn:00000000-0000-4000-8000-${String(800000 + index).padStart(12, "0")}`;
    nodes.push({
      turnId: synthId,
      parentId: prevSyntheticParent,
      kind: "act",
      requestId: `req-bm-fill-${index}`,
      requestHash: "a".repeat(64),
      versionKey: "0123456789abcdef0123456789abcdef",
      storyPoint: index + 1,
      recap: "Recap.",
      createdAt: NOW_ISO,
      schemaVersion: SAVE_VERSION,
      rulesVersion: SAVE_VERSION,
      offeredCheckId: null,
      revealedCheckId: null,
      chapterEnd: null,
    });
    prevSyntheticParent = synthId;
  }
  data.nodes = nodes;
  data.headTurnId = baseNode.turnId;
  data.lines = [
    {
      id: "00000000-0000-4000-8000-000000000001",
      name: "Main line",
      forkTurnId: baseNode.turnId,
      tipTurnId: baseNode.turnId,
    },
  ];
  data.activeLineId = data.lines[0].id;
  const annotations = [{ turnId: baseNode.turnId, bookmark: { revision: 1, markedAt: NOW_ISO } }];
  const realTurnIds = new Set([baseNode.turnId, realAct.turnId]);
  for (let index = 1; index < nodes.length; index += 1) {
    const turnId = nodes[index].turnId;
    if (realTurnIds.has(turnId)) continue;
    const headroom = TURN_ANNOTATION_LIMITS.charactersMax - canonicalJsonLength(annotations);
    if (headroom < 150) break;
    const overhead =
      canonicalJsonLength([{ turnId, feedback: { rating: "up", note: "z", feedbackRevision: 1 } }]) - 1;
    const noteLength = Math.min(500, headroom - overhead - 40);
    if (noteLength < 1) break;
    annotations.push({
      turnId,
      feedback: { rating: "up", note: "z".repeat(noteLength), feedbackRevision: 1 },
    });
  }
  const headroom = TURN_ANNOTATION_LIMITS.charactersMax - canonicalJsonLength(annotations);
  assert.ok(headroom < 130, `seeded headroom ${headroom} leaves no room for another bookmark`);
  data.turnAnnotations = annotations;
  const updated = await host.documents.store.update({
    id: progressId,
    packageId: "tavola",
    expectedRevision: record.revision,
    name: record.name,
    description: record.description,
    data,
    updatedAt: record.updatedAt,
  });
  assert.notEqual(updated, null);
  assert.equal(
    progressData(host, cid).turnAnnotations.length,
    annotations.length,
    "seeded Progress validates on read",
  );

  // Unmarked Turn at the cap cannot gain a bookmark; existing bookmark on opening can be removed (shrinks store).
  const newBookmarkTarget = realAct.turnId;
  const over = await host.invoke("PATCH", `/campaigns/${cid}/turns/${newBookmarkTarget}/bookmark`, {
    marked: true,
    expectedBookmarkRevision: null,
  });
  assert.equal(over.status, 409, JSON.stringify(over.body));
  assert.equal(over.body.error, ROUTE_ERROR_CODES.annotationsFull);
  assert.deepEqual(progressData(host, cid).turnAnnotations, annotations);

  const unmarkExisting = await host.invoke("PATCH", `/campaigns/${cid}/turns/${baseNode.turnId}/bookmark`, {
    marked: false,
    expectedBookmarkRevision: 1,
  });
  assert.equal(unmarkExisting.status, 200);
  assert.equal(unmarkExisting.body.bookmark, null);
});

test("opening and Turn commits create and advance the active line tip atomically in one Progress CAS", async (t) => {
  const host = await createHost(t, { "conn-1": { chat: makeChat() } });
  const created = await createCampaign(host);
  const cid = created.campaign.id;

  // Record Progress payloads seen in every update during opening.
  const progressWrites = [];
  host.documents.hooks.beforeUpdate = async (input) => {
    if (input.id === progressIdFor(cid)) progressWrites.push(structuredClone(input.data));
  };
  const opened = await openCampaign(host, cid);
  host.documents.hooks.beforeUpdate = null;

  // Initial Progress was created via createProgress (inflight marker); the single Progress UPDATE is the commit
  // carrying the new node, headTurnId, and Main line tip together in one CAS payload.
  assert.equal(
    progressWrites.length,
    1,
    `expected exactly one commit Progress update, got ${progressWrites.length}`,
  );
  const commitWrite = progressWrites[0];
  assert.equal(commitWrite.inflight, null);
  assert.equal(commitWrite.nodes.length, 1);
  assert.equal(commitWrite.headTurnId, opened.turnId);
  assert.equal(commitWrite.lines.length, 1);
  assert.equal(commitWrite.lines[0].name, "Main line");
  assert.equal(commitWrite.lines[0].forkTurnId, opened.turnId);
  assert.equal(commitWrite.lines[0].tipTurnId, opened.turnId);
  assert.equal(commitWrite.activeLineId, commitWrite.lines[0].id);

  const main = mainLine(host, cid);
  assert.equal(main.id, commitWrite.lines[0].id);

  const act1 = await commitAct(host, cid, "req-tip-1", opened.requestId, { kind: "do", text: "One" });
  const after1 = progressData(host, cid);
  assert.equal(after1.lines.length, 1);
  assert.equal(after1.lines[0].tipTurnId, act1.turnId);
  assert.equal(after1.lines[0].forkTurnId, opened.turnId, "forkTurnId stays at opening");
  assert.equal(after1.headTurnId, act1.turnId);
  assertProgressValid(host, cid);

  // Correction commit also advances active tip to the correction head.
  const corr = await host.invoke("POST", `/campaigns/${cid}/corrections`, {
    requestId: "req-tip-corr",
    expectedHeadRequestId: act1.requestId,
    edits: [{ kind: "scene", fields: { location: "New quay" } }],
  });
  if (corr.status === 200) {
    const afterCorr = progressData(host, cid);
    assert.equal(afterCorr.headTurnId, corr.body.turnId);
    assert.equal(
      afterCorr.lines[0].tipTurnId,
      corr.body.turnId,
      "committed correction Turn advances active tip",
    );
    assertProgressValid(host, cid);
  }
});

test("explicit version, branch, and save-point moves create or reuse lines and never rewrite tips backward; reads never create lines at cap", async (t) => {
  const host = await createHost(t, { "conn-1": { chat: makeChat() } });
  const created = await createCampaign(host);
  const cid = created.campaign.id;
  const opened = await openCampaign(host, cid);
  const a1 = await commitAct(host, cid, "req-mv-1", opened.requestId, { kind: "do", text: "One" });
  const a2 = await commitAct(host, cid, "req-mv-2", a1.requestId, { kind: "do", text: "Two" });
  const p0 = progressData(host, cid);
  assert.equal(p0.lines.length, 1, "ordinary play keeps one Main line");
  const mainId = p0.lines[0].id;
  const mainTipBefore = p0.lines[0].tipTurnId;
  assert.equal(mainTipBefore, a2.turnId);

  // Save point creation itself is not a line move; loading it is an explicit move.
  const sp = await host.invoke("POST", `/campaigns/${cid}/save-points`, {
    expectedRevision: created.revision,
    name: "Early quay",
    turnId: a1.turnId,
  });
  assert.equal(sp.status, 200, JSON.stringify(sp.body));
  const savePointId = sp.body.campaign.savePoints.find((s) => s.name === "Early quay").id;

  // Explicit branch move back to earlier non-tip turn a1: creates {fork=tip=a1}, does NOT rewrite Main tip a2 backward.
  const mv1 = await host.invoke("POST", `/campaigns/${cid}/head`, {
    expectedHeadRequestId: a2.requestId,
    mode: "branch",
    turnId: a1.turnId,
  });
  assert.equal(mv1.status, 200, JSON.stringify(mv1.body));
  assert.equal(mv1.body.status, "moved");
  assert.equal(mv1.body.headTurnId, a1.turnId);
  let p = progressData(host, cid);
  assert.equal(p.lines.length, 2);
  const lBranch = p.lines.find((l) => l.id !== mainId);
  assert.equal(lBranch.forkTurnId, a1.turnId);
  assert.equal(lBranch.tipTurnId, a1.turnId);
  assert.equal(p.lines[0].tipTurnId, a2.turnId, "Main tip stayed at a2 and was not rewritten backward");
  assert.equal(p.activeLineId, lBranch.id);

  // Playing a committed Turn on the branch advances ONLY this active line tip.
  const bAct = await commitAct(host, cid, "req-mv-b1", a1.requestId, { kind: "do", text: "Branch one" });
  p = progressData(host, cid);
  assert.equal(p.lines.length, 2, "Turn commits never create lines");
  assert.equal(p.lines.find((l) => l.id === lBranch.id).tipTurnId, bAct.turnId);
  assert.equal(p.lines.find((l) => l.id === mainId).tipTurnId, a2.turnId);

  // Explicit move to Main's existing tip (a2) reuses Main without creating another line and never touches tips.
  const mvBack = await host.invoke("POST", `/campaigns/${cid}/head`, {
    expectedHeadRequestId: bAct.requestId,
    mode: "branch",
    turnId: a2.turnId,
  });
  assert.equal(mvBack.status, 200);
  p = progressData(host, cid);
  assert.equal(p.lines.length, 2);
  assert.equal(p.activeLineId, mainId);
  assert.equal(p.headTurnId, a2.turnId);
  assert.equal(p.lines.find((l) => l.id === lBranch.id).tipTurnId, bAct.turnId, "other line tip preserved");

  // Explicit move to same head (no line change) is unchanged with ZERO Progress writes.
  host.documents.resetCalls();
  const noop = await host.invoke("POST", `/campaigns/${cid}/head`, {
    expectedHeadRequestId: a2.requestId,
    mode: "branch",
    turnId: a2.turnId,
  });
  assert.equal(noop.status, 200);
  assert.equal(noop.body.status, "unchanged");
  assert.equal(host.documents.calls.update, 0, "no-op head move wrote nothing");

  // Save-point explicit move creates {fork=tip=a1} only if no line tip at a1? Line tip at bAct (not a1), so a new line at a1 is created.
  const mvSp = await host.invoke("POST", `/campaigns/${cid}/head`, {
    expectedHeadRequestId: a2.requestId,
    mode: "save_point",
    savePointId,
  });
  assert.equal(mvSp.status, 200, JSON.stringify(mvSp.body));
  assert.equal(mvSp.body.headTurnId, a1.turnId);
  p = progressData(host, cid);
  assert.equal(p.headTurnId, a1.turnId);
  assert.equal(p.activeLineId, p.lines.at(-1).id);
  assert.equal(p.lines.at(-1).tipTurnId, a1.turnId);

  // Regenerate a2 to make an inactive version of a2, then explicit version move to that non-tip version.
  const headAtSp = await campaignDetail(host, cid);
  // Switch head to a2 line tip via select (select never creates a line and opens line tip).
  const selMain = await host.invoke("POST", `/campaigns/${cid}/lines/${mainId}/select`, {
    expectedHeadRequestId: a1.requestId,
  });
  assert.equal(selMain.status, 200);
  assert.equal(selMain.body.headTurnId, a2.turnId, "selecting a line opens its tip");
  assert.equal(progressData(host, cid).lines.length, p.lines.length);

  // Build a real inactive version sibling of a2 via regenerate from head a2? Regenerate makes new version on active line.
  const regen = await commitRegenerate(host, cid, "req-mv-regen", a2.turnId, a2.requestId);
  p = progressData(host, cid);
  assert.equal(p.lines[0].tipTurnId, regen.turnId, "regeneration commit advances active tip to new version");
  const versionGroup = (await host.invoke("GET", `/campaigns/${cid}/history`)).body.path.find(
    (n) => n.turnId === regen.turnId,
  );
  assert.ok(versionGroup.versionTurnIds.includes(a2.turnId));
  const inactiveVersionId = versionGroup.versionTurnIds.find((id) => id !== regen.turnId);
  // Inactive version a2 already had a line tip? l1 was created for a2 earlier when mvBack reused Main -> tip moved on. Now a2's current line tip is regen -> a2 is a non-tip Turn (unless other line tip a1).
  const countBeforeVersionMove = p.lines.length;
  const vMove = await host.invoke("POST", `/campaigns/${cid}/head`, {
    expectedHeadRequestId: regen.requestId,
    mode: "version",
    turnId: inactiveVersionId,
  });
  assert.equal(vMove.status, 200, JSON.stringify(vMove.body));
  p = progressData(host, cid);
  assert.equal(p.headTurnId, inactiveVersionId);
  const activeAfterVMove = p.lines.find((l) => l.id === p.activeLineId);
  assert.equal(activeAfterVMove.tipTurnId, inactiveVersionId);
  assert.ok(p.lines.length === countBeforeVersionMove || p.lines.length === countBeforeVersionMove + 1);
  assertProgressValid(host, cid);

  // Cap behavior: pad stored lines to exactly 32 valid lines (share forks/tips on existing nodes).
  const baseNodes = p.nodes.map((n) => n.turnId);
  await seedProgress(host, cid, (d) => {
    d.lines = Array.from({ length: 32 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(700000 + i).padStart(12, "0")}`,
      name: i === 0 ? "Main line" : `Stored line ${i + 1}`,
      forkTurnId: baseNodes[0],
      tipTurnId: baseNodes[i % Math.min(3, baseNodes.length)],
    }));
    d.activeLineId = d.lines[0].id;
    // Ensure head is unchanged and loadable.
    d.headTurnId = baseNodes[baseNodes.length - 1];
  });
  assertProgressValid(host, cid);
  const headBeforeReads = progressData(host, cid).headTurnId;

  // Reading routes at the 32-line cap: zero writes, zero line creation, no cap errors.
  host.documents.resetCalls();
  const r1 = await host.invoke("GET", `/campaigns/${cid}/reader`);
  const r2 = await host.invoke(
    "GET",
    `/campaigns/${cid}/reader?tipTurnId=${encodeURIComponent(baseNodes[0])}`,
  );
  const r3 = await host.invoke(
    "GET",
    `/campaigns/${cid}/reader?limit=1&tipTurnId=${encodeURIComponent(headBeforeReads)}`,
  );
  const h1 = await host.invoke("GET", `/campaigns/${cid}/history`);
  assert.ok(
    Array.isArray(h1.body.lines) && h1.body.lines.length === 32,
    "History view lists real lines at cap",
  );
  assert.equal(h1.body.activeLineId, progressData(host, cid).activeLineId);
  const c1 = await host.invoke("GET", `/campaigns/${cid}`);
  const l1 = await host.invoke("GET", `/campaigns/${cid}/lines`);
  assert.ok([r1, r2, r3, h1, c1, l1].every((r) => r.status === 200));
  assert.equal(r2.body.tipTurnId, baseNodes[0], "reader honors requested tip for reading");
  assert.equal(r2.body.headTurnId, headBeforeReads, "reader never moves head to read tip");
  assert.equal(host.documents.calls.update, 0, "reading at line cap performed ZERO document updates");
  assert.equal(host.documents.calls.create, 0, "reading at line cap created ZERO documents");
  const pAfterReads = progressData(host, cid);
  assert.equal(pAfterReads.lines.length, 32);
  assert.equal(pAfterReads.headTurnId, headBeforeReads);

  // Explicit non-tip move at cap refuses with lines_full and leaves head/lines untouched with zero writes.
  const nonTipTurnId = baseNodes.find(
    (id) => id !== headBeforeReads && !pAfterReads.lines.some((l) => l.tipTurnId === id),
  );
  assert.ok(nonTipTurnId, "fixture has a non-tip indexed Turn");
  const capHeadBefore = await campaignDetail(host, cid);
  host.documents.resetCalls();
  const capMove = await host.invoke("POST", `/campaigns/${cid}/head`, {
    expectedHeadRequestId: capHeadBefore.progress.headRequestId,
    mode: "branch",
    turnId: nonTipTurnId,
  });
  assert.equal(capMove.status, 409, JSON.stringify(capMove.body));
  assert.equal(capMove.body.error, ROUTE_ERROR_CODES.linesFull);
  assert.match(capMove.body.message, /32 lines/);
  assert.equal(host.documents.calls.update, 0, "refused cap move made zero writes");
  assert.equal(progressData(host, cid).headTurnId, headBeforeReads);

  const capCreate = await host.invoke("POST", `/campaigns/${cid}/lines`, {
    name: "One too many",
    fromTurnId: nonTipTurnId,
    expectedHeadRequestId: capHeadBefore.progress.headRequestId,
  });
  assert.equal(capCreate.status, 409);
  assert.equal(capCreate.body.error, ROUTE_ERROR_CODES.linesFull);

  // At cap, reusing an existing tip via /head and selecting an existing line still work (no new line).
  const reuseTipTarget = pAfterReads.lines[4].tipTurnId;
  const capReuse = await host.invoke("POST", `/campaigns/${cid}/head`, {
    expectedHeadRequestId: capHeadBefore.progress.headRequestId,
    mode: "branch",
    turnId: reuseTipTarget,
  });
  assert.equal(capReuse.status, 200, JSON.stringify(capReuse.body));
  assert.equal(progressData(host, cid).lines.length, 32);

  const capSel = await host.invoke("POST", `/campaigns/${cid}/lines/${pAfterReads.lines[7].id}/select`, {
    expectedHeadRequestId: (await campaignDetail(host, cid)).progress.headRequestId,
  });
  assert.equal(capSel.status, 200, JSON.stringify(capSel.body));
  assert.equal(progressData(host, cid).headTurnId, pAfterReads.lines[7].tipTurnId);
  assert.equal(progressData(host, cid).activeLineId, pAfterReads.lines[7].id);
  assert.equal(progressData(host, cid).lines.length, 32);
  assertProgressValid(host, cid);
});

test("line create/select CAS, head conflicts, job_running guards, and CAS write faults refuse cleanly without line or head changes", async (t) => {
  let releaseGate = () => {};
  const gate = new Promise((resolve) => {
    releaseGate = () => resolve();
  });
  let narratorHeld = false;
  const chat = makeChat({
    narrator: (messages, idx) => {
      if (idx === 2) {
        narratorHeld = true;
        return gate.then(() => proseReply("Held act prose."));
      }
      return undefined;
    },
  });
  const host = await createHost(t, { "conn-1": { chat } });
  try {
    const created = await createCampaign(host);
    const cid = created.campaign.id;
    const opened = await openCampaign(host, cid);
    const a1 = await commitAct(host, cid, "req-g-act1", opened.requestId, { kind: "do", text: "First" });

    // Stale expectedHeadRequestId refuses before any write.
    const stale = await host.invoke("POST", `/campaigns/${cid}/lines`, {
      name: "Stale",
      fromTurnId: opened.turnId,
      expectedHeadRequestId: opened.requestId,
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error, ROUTE_ERROR_CODES.headConflict);
    assert.equal(progressData(host, cid).lines.length, 1);

    // CAS fault (returns null on first Progress update of line create) -> 409 conflict and line not created.
    host.documents.faults.add({
      op: "update",
      mode: "null",
      times: 1,
      when: (input) => input.id === progressIdFor(cid),
    });
    const faulted = await host.invoke("POST", `/campaigns/${cid}/lines`, {
      name: "Faulted",
      fromTurnId: opened.turnId,
      expectedHeadRequestId: a1.requestId,
    });
    assert.equal(faulted.status, 409, JSON.stringify(faulted.body));
    assert.equal(faulted.body.error, ROUTE_ERROR_CODES.conflict);
    assert.equal(progressData(host, cid).lines.length, 1);

    // Start a real held act job so job_running blocks line create/select.
    const started = await startAct(host, cid, "req-held-act", a1.requestId, {
      kind: "do",
      text: "Hold here",
    });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    await waitForCondition(() => narratorHeld, "held narrator reached before line move assertions", 3000);

    const createWhileBusy = await host.invoke("POST", `/campaigns/${cid}/lines`, {
      name: "Busy",
      fromTurnId: opened.turnId,
      expectedHeadRequestId: a1.requestId,
    });
    assert.equal(createWhileBusy.status, 409);
    assert.equal(createWhileBusy.body.error, ROUTE_ERROR_CODES.jobRunning);

    const mainId = progressData(host, cid).lines[0].id;
    const selWhileBusy = await host.invoke("POST", `/campaigns/${cid}/lines/${mainId}/select`, {
      expectedHeadRequestId: a1.requestId,
    });
    assert.equal(selWhileBusy.status, 409);
    assert.equal(selWhileBusy.body.error, ROUTE_ERROR_CODES.jobRunning);
    assert.equal(progressData(host, cid).lines.length, 1);

    // Release gate and cancel so the job settles cleanly, then clear inflight.
    releaseGate();
    await host.invoke("POST", `/jobs/${started.body.jobId}/cancel`).catch(() => undefined);
    await waitForJob(host.invoke, started.body.jobId, 3000).catch(() => undefined);
    await waitForCondition(
      async () =>
        progressData(host, cid).inflight === null ||
        host.service.jobs.getJob(started.body.jobId)?.status !== "running",
      "held job settled",
      3000,
    ).catch(() => undefined);

    const headReq = await currentHeadRequestId(host, cid);
    const badName = await host.invoke("POST", `/campaigns/${cid}/lines`, {
      name: "x".repeat(81),
      fromTurnId: opened.turnId,
      expectedHeadRequestId: headReq,
    });
    assert.equal(badName.status, 400);
    assertProgressValid(host, cid);
  } finally {
    releaseGate();
  }
});

test("regeneration moves active tip only on committed new Turn, keeps fork on chain, and never moves tip on failed job", async (t) => {
  let failNextNarrator = false;
  let releaseGate = null;
  let holdGate = false;
  const gatePromise = new Promise((resolve) => {
    releaseGate = resolve;
  });
  const baseChat = makeChat({
    narrator: async (messages, idx) => {
      const isOpening = /^# Your job\n\nOPENING$/mu.test(
        messages
          .filter((m) => m.role === "user")
          .map((m) => m.content)
          .join("\n"),
      );
      if (isOpening) return proseReply("Rain falls on the river city.");
      if (failNextNarrator) {
        failNextNarrator = false;
        throw new Error("Injected narrator failure for tip test");
      }
      if (holdGate) {
        await gatePromise;
      }
      return proseReply(`Act prose ${idx}`);
    },
  });
  const host = await createHost(t, { "conn-1": { chat: baseChat } });
  const created = await createCampaign(host);
  const cid = created.campaign.id;
  const opened = await openCampaign(host, cid);
  const a1 = await commitAct(host, cid, "req-rg-1", opened.requestId, { kind: "do", text: "Act one" });
  const mainId = mainLine(host, cid).id;

  // Hold regeneration on a gate: while inflight (head rewound to parent), active line tip stays at target a1.
  holdGate = true;
  const regenStart = await startRegenerate(host, cid, "req-rg-held", a1.turnId, a1.requestId);
  assert.equal(regenStart.status, 202, JSON.stringify(regenStart.body));
  await (async () => {
    const { waitForCondition } = await import("./fake-host.mjs");
    await waitForCondition(
      async () => progressData(host, cid).inflight !== null,
      "regeneration inflight stored",
      3000,
    );
  })();
  let during = progressData(host, cid);
  assert.equal(during.headTurnId, opened.turnId, "regeneration rewinds head to parent during job");
  assert.equal(
    during.lines.find((l) => l.id === mainId).tipTurnId,
    a1.turnId,
    "line tip not moved by rewind/inflight",
  );
  holdGate = false;
  releaseGate();
  const settled = await waitForJob(host.invoke, regenStart.body.jobId, 3000);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  const afterRegen = progressData(host, cid);
  const newTip = afterRegen.lines.find((l) => l.id === mainId).tipTurnId;
  assert.equal(newTip, regenStart.body.turnId, "committed regenerated Turn advances active line tip");
  assert.equal(afterRegen.headTurnId, regenStart.body.turnId);
  assertProgressValid(host, cid);

  // Branch line whose fork equals its tip, then regenerate that tip: fork stays on new tip chain.
  const named = await host.invoke("POST", `/campaigns/${cid}/lines`, {
    name: "Regen fork line",
    fromTurnId: regenStart.body.turnId,
    expectedHeadRequestId: regenStart.body.requestId,
  });
  assert.equal(named.status, 200);
  const forkLineId = named.body.lineId;
  const regen2 = await commitRegenerate(
    host,
    cid,
    "req-rg-fork",
    regenStart.body.turnId,
    named.body.headRequestId,
  );
  const pAfterForkRegen = progressData(host, cid);
  const forkLine = pAfterForkRegen.lines.find((l) => l.id === forkLineId);
  assert.equal(forkLine.tipTurnId, regen2.turnId);
  assert.equal(
    isTurnOnChain(pAfterForkRegen.nodes, forkLine.forkTurnId, forkLine.tipTurnId),
    true,
    "fork on regenerated tip chain",
  );
  assertProgressValid(host, cid);

  // Failed regeneration before publication never advances line tip.
  const tipBeforeFail = forkLine.tipTurnId;
  failNextNarrator = true;
  const failedStart = await startRegenerate(host, cid, "req-rg-fail", tipBeforeFail, regen2.requestId);
  assert.equal(failedStart.status, 202, JSON.stringify(failedStart.body));
  await (async () => {
    const { waitForCondition } = await import("./fake-host.mjs");
    await waitForCondition(
      async () =>
        host.service.jobs.getJob(failedStart.body.jobId)?.status === "failed" ||
        host.service.jobs.getJob(failedStart.body.jobId)?.status === "committed",
      "failed regen job settled",
      4000,
    );
    await waitForCondition(
      async () => progressData(host, cid).inflight === null,
      "inflight cleared",
      3000,
    ).catch(() => undefined);
  })();
  const afterFail = progressData(host, cid);
  assert.equal(
    afterFail.lines.find((l) => l.id === forkLineId).tipTurnId,
    tipBeforeFail,
    "failed regen never advanced line tip",
  );
  assert.equal(
    afterFail.nodes.some((n) => n.turnId === failedStart.body.turnId),
    false,
    "failed regen Turn not indexed",
  );
  assertProgressValid(host, cid);
});

test("lost inactive line tips recover to nearest loadable ancestor while healthy inactive tips and head stay fixed", async (t) => {
  const host = await createHost(t, { "conn-1": { chat: makeChat() } });
  const created = await createCampaign(host);
  const cid = created.campaign.id;
  const opened = await openCampaign(host, cid);
  const a = await commitAct(host, cid, "req-lt-a", opened.requestId, { kind: "do", text: "A" });
  const b = await commitAct(host, cid, "req-lt-b", a.requestId, { kind: "do", text: "B" });
  const mainId = mainLine(host, cid).id;

  // Branch line from a with two of its own commits c1 -> c2.
  const branchCreate = await host.invoke("POST", `/campaigns/${cid}/lines`, {
    name: "Fragile branch",
    fromTurnId: a.turnId,
    expectedHeadRequestId: b.requestId,
  });
  assert.equal(branchCreate.status, 200);
  const fragileLineId = branchCreate.body.lineId;
  const c1 = await commitAct(host, cid, "req-lt-c1", a.requestId, { kind: "do", text: "C1" });
  const c2 = await commitAct(host, cid, "req-lt-c2", c1.requestId, { kind: "do", text: "C2" });
  assert.equal(progressData(host, cid).lines.find((l) => l.id === fragileLineId).tipTurnId, c2.turnId);

  // Another healthy inactive line sharing tip b.
  const otherCreate = await host.invoke("POST", `/campaigns/${cid}/lines`, {
    name: "Healthy inactive",
    fromTurnId: b.turnId,
    expectedHeadRequestId: c2.requestId,
  });
  const otherLineId = otherCreate.body.lineId;
  // Switch back to Main line (opens Main tip b).
  const sel = await host.invoke("POST", `/campaigns/${cid}/lines/${mainId}/select`, {
    expectedHeadRequestId: await currentHeadRequestId(host, cid),
  });
  assert.equal(sel.status, 200, JSON.stringify(sel.body));
  const before = progressData(host, cid);
  const healthyOtherBefore = structuredClone(before.lines.find((l) => l.id === otherLineId));
  assert.equal(before.headTurnId, b.turnId);

  // Lose BOTH c2 and c1 Turn bodies: nearest loadable ancestor on fragile line is a.
  for (const tid of [c2.turnId, c1.turnId]) {
    const rec = host.documents.peek(tid);
    const removed = await host.documents.store.remove("tavola", tid, rec.revision);
    assert.equal(removed, true);
  }

  const store = new TavolaDocumentStore(host.documents.store);
  const campaignDoc = host.documents.peek(cid).data;
  const outcome = await recoverCampaignProgress(store, host.service.jobs, campaignDoc, () => NOW_ISO);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(outcome.changed, true);

  const after = outcome.progress;
  const fragileAfter = after.lines.find((l) => l.id === fragileLineId);
  assert.equal(
    fragileAfter.tipTurnId,
    a.turnId,
    "lost tip moved to nearest loadable ancestor (skipped two missing bodies)",
  );
  assert.equal(fragileAfter.forkTurnId, a.turnId);
  assert.equal(after.nodes.find((n) => n.turnId === c2.turnId).lost, true);
  assert.equal(after.nodes.find((n) => n.turnId === c1.turnId).lost, true);
  assert.deepEqual(
    after.lines.find((l) => l.id === otherLineId),
    healthyOtherBefore,
    "healthy inactive line never moved",
  );
  assert.equal(after.lines.find((l) => l.id === mainId).tipTurnId, b.turnId, "active healthy tip unchanged");
  assert.equal(after.headTurnId, b.turnId, "head on another healthy line did not move");
  assert.equal(after.activeLineId, mainId);
  assertProgressValid(host, cid);

  // Selecting a line whose tip body is missing recovers the tip then opens it.
  const secondCreate = await host.invoke("POST", `/campaigns/${cid}/lines`, {
    name: "Second fragile",
    fromTurnId: a.turnId,
    expectedHeadRequestId: await currentHeadRequestId(host, cid),
  });
  assert.equal(secondCreate.status, 200);
  const secondLineId = secondCreate.body.lineId;
  const tempTip = await commitAct(host, cid, "req-lt-temp", a.requestId, {
    kind: "do",
    text: "Temporary tip",
  });
  const backMain = await host.invoke("POST", `/campaigns/${cid}/lines/${mainId}/select`, {
    expectedHeadRequestId: tempTip.requestId,
  });
  assert.equal(backMain.status, 200);
  assert.equal(progressData(host, cid).lines.find((l) => l.id === secondLineId).tipTurnId, tempTip.turnId);
  const recTip = host.documents.peek(tempTip.turnId);
  await host.documents.store.remove("tavola", tempTip.turnId, recTip.revision);
  const selRecovered = await host.invoke("POST", `/campaigns/${cid}/lines/${secondLineId}/select`, {
    expectedHeadRequestId: await currentHeadRequestId(host, cid),
  });
  assert.equal(selRecovered.status, 200, JSON.stringify(selRecovered.body));
  assert.equal(selRecovered.body.headTurnId, a.turnId, "select opens recovered nearest loadable tip");
  assert.equal(progressData(host, cid).lines.find((l) => l.id === secondLineId).tipTurnId, a.turnId);
  assertProgressValid(host, cid);

  // Unsupported Turn body on an inactive line chain stops recovery with ZERO writes and no lost marker rewrite.
  const badLine = await host.invoke("POST", `/campaigns/${cid}/lines`, {
    name: "Bad body line",
    fromTurnId: b.turnId,
    expectedHeadRequestId: await currentHeadRequestId(host, cid),
  });
  assert.equal(badLine.status, 200, JSON.stringify(badLine.body));
  const badAct = await commitAct(host, cid, "req-bad-body-act", b.requestId, {
    kind: "do",
    text: "Bad body child",
  });
  await seedStoredTurn(host, badAct.turnId, (turn) => {
    turn.schemaVersion = SAVE_VERSION - 1;
  });
  const storedBeforeBad = structuredClone(progressData(host, cid));
  host.documents.resetCalls();
  const outcomeBad = await recoverCampaignProgress(store, host.service.jobs, campaignDoc, () => NOW_ISO);
  assert.equal(outcomeBad.ok, false);
  assert.equal(outcomeBad.reason, "unsupported");
  assert.equal(
    host.documents.calls.update,
    0,
    "unsupported Turn body on line chain caused zero Progress writes",
  );
  assert.deepEqual(
    progressData(host, cid),
    storedBeforeBad,
    "stored Progress untouched after unsupported recovery refusal",
  );
});

test("two named lines survive chapter ends, chapter Replan, story end, and Story Plan and can branch from earlier pages", async (t) => {
  const storyPlanRaw = {
    hook: "The next harbor secret",
    opening: "A new lantern is lit at the far pier.",
    storyChapters: 2,
    threads: [
      {
        title: "Second story main",
        objective: "Follow the far lantern.",
        lead: "The far pier",
        secret: "Story two secret",
        turn: "Story two turn",
        conclusion: "Story two conclusion",
      },
    ],
    pressures: [],
    dropped: [],
  };
  const records = (messages) => {
    const user = messages.map((m) => m.content).join("\n");
    if (/Turn type:\s*opening/u.test(user))
      return openingRecordsReply({ scene: { location: "Dock tavern", present: [] } });
    const match = /- (thread:\d+): [^\n]*\(finale\)/u.exec(user);
    if (match) {
      return recordsReply({
        recap: `Main thread ${match[1]} closed.`,
        closedThreads: [match[1]],
        usedComplication: false,
        scene: { location: "Dock tavern" },
      });
    }
    return recordsReply({
      recap: "Chapter events unfold.",
      usedComplication: false,
      scene: { location: "Dock tavern" },
    });
  };
  const chat = makeChat({
    plan: (messages) => {
      const user = messages.map((m) => m.content).join("\n");
      if (user.includes("Previous story hook:")) return responseOk(storyPlanRaw);
      return responseOk(defaultPlanReply({ storyChapters: 2, pressures: [] }));
    },
    records,
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const cid = created.campaign.id;
  const opened = await openCampaign(host, cid);

  const closeChapter = async (head, label) => {
    let current = head;
    for (let step = 0; step < 8; step += 1) {
      const data = host.documents.peek(current.turnId).data;
      const thread = data.stateAfter.plan.threads[0];
      if (thread && data.stateAfter.plan.mainVacant === false && thread.stage !== "finale") {
        await seedStoredTurn(host, current.turnId, (turn) => {
          turn.stateAfter.plan.threads[0].stage = "finale";
        });
      }
      const act = await commitAct(host, cid, `${label}-${step}`, current.requestId, {
        kind: "do",
        text: `Chapter step ${step}`,
      });
      const turn = host.documents.peek(act.turnId).data;
      if (turn.chapterEnd !== null) return { act, turn };
      current = act;
    }
    throw new Error("chapter did not end in 8 steps");
  };

  // Commit one early Turn so there is a real earlier-chapter fork point and later turns after it.
  const earlyAct = await commitAct(host, cid, "req-story-early", opened.requestId, {
    kind: "do",
    text: "Early fork turn",
  });
  // Create branch line B at earlyAct and then switch back to Main A so A advances independently.
  const bCreate = await host.invoke("POST", `/campaigns/${cid}/lines`, {
    name: "Chapter one branch B",
    fromTurnId: earlyAct.turnId,
    expectedHeadRequestId: earlyAct.requestId,
  });
  assert.equal(bCreate.status, 200);
  const lineBId = bCreate.body.lineId;
  const lineAId = mainLine(host, cid).id;
  assert.equal(lineAId === lineBId, false);

  // Switch back to Main A (at earlyAct tip), commit an extra Turn so Main moves past B's tip.
  const selA1 = await host.invoke("POST", `/campaigns/${cid}/lines/${lineAId}/select`, {
    expectedHeadRequestId: earlyAct.requestId,
  });
  assert.equal(selA1.status, 200);
  const mainExtra = await commitAct(host, cid, "req-story-main-extra", earlyAct.requestId, {
    kind: "do",
    text: "Main extra before close",
  });
  let detail = await campaignDetail(host, cid);
  assert.equal(detail.progress.headTurnId, mainExtra.turnId);

  // Line A closes chapter 1 and starts chapter 2 via chapter Replan.
  const ch1End = await closeChapter(mainExtra, "req-a-c1");
  assert.equal(ch1End.turn.chapterEnd, 1);
  assert.equal(ch1End.turn.chapterCard.story, 1);
  const ch2Start = await commitAct(host, cid, "req-a-c2-start", ch1End.act.requestId, {
    kind: "do",
    text: "Start chapter two",
  });
  const ch2StartTurn = host.documents.peek(ch2Start.turnId).data;
  assert.equal(ch2StartTurn.planCall?.trigger, "chapter", "chapter Replan ran on first act of chapter 2");
  let prog = progressData(host, cid);
  assert.equal(prog.lines.find((l) => l.id === lineAId).tipTurnId, ch2Start.turnId);
  assert.equal(
    prog.lines.find((l) => l.id === lineBId).tipTurnId,
    earlyAct.turnId,
    "line B stayed in chapter 1 at its own tip",
  );

  // Switch to B: opens B's tip in chapter 1; reader from head returns that chapter.
  const selB = await host.invoke("POST", `/campaigns/${cid}/lines/${lineBId}/select`, {
    expectedHeadRequestId: ch2Start.requestId,
  });
  assert.equal(selB.status, 200);
  assert.equal(selB.body.headTurnId, earlyAct.turnId);
  const readerB = await host.invoke(
    "GET",
    `/campaigns/${cid}/reader?tipTurnId=${encodeURIComponent(earlyAct.turnId)}`,
  );
  assert.equal(
    readerB.body.turns.some((turn) => turn.id === earlyAct.turnId),
    true,
  );

  // Switch back to A and run A to story end (chapter 2 end) then Story Plan into Story 2.
  const selA2 = await host.invoke("POST", `/campaigns/${cid}/lines/${lineAId}/select`, {
    expectedHeadRequestId: earlyAct.requestId,
  });
  assert.equal(selA2.status, 200);
  assert.equal(selA2.body.headTurnId, ch2Start.turnId);
  const ch2End = await closeChapter(ch2Start, "req-a-c2");
  assert.equal(ch2End.turn.chapterEnd, 2);
  assert.equal(ch2End.turn.chapterCard.storyEnd, true);

  const storyTurn = await commitAct(host, cid, "req-a-story2", ch2End.act.requestId, {
    kind: "do",
    text: "Begin the next story",
  });
  const storyTurnData = host.documents.peek(storyTurn.turnId).data;
  assert.equal(storyTurnData.planCall?.trigger, "story");
  assert.deepEqual(storyTurnData.direction, { kind: "new_story" });
  prog = progressData(host, cid);
  assert.equal(
    prog.lines.find((l) => l.id === lineAId).tipTurnId,
    storyTurn.turnId,
    "line A advanced into Story 2",
  );
  assert.equal(
    prog.lines.find((l) => l.id === lineBId).tipTurnId,
    earlyAct.turnId,
    "line B survived Story Plan with tip in Story 1",
  );
  const detailAfterStory = await campaignDetail(host, cid);
  assert.equal(detailAfterStory.headTurn.stateAfter.story.number, 2);
  assertProgressValid(host, cid);

  // Earlier-page branch from a chapter-1 Turn while head is in Story 2: creates new line and opens earlier turn.
  const earlierBranch = await host.invoke("POST", `/campaigns/${cid}/lines`, {
    name: "Branch from chapter one page",
    fromTurnId: opened.turnId,
    expectedHeadRequestId: storyTurn.requestId,
  });
  assert.equal(earlierBranch.status, 200, JSON.stringify(earlierBranch.body));
  const lineCId = earlierBranch.body.lineId;
  assert.equal(
    earlierBranch.body.headTurnId,
    opened.turnId,
    "branch from earlier page moves head to fork turn",
  );
  const pAfterBranchC = progressData(host, cid);
  assert.equal(pAfterBranchC.lines.find((l) => l.id === lineCId).forkTurnId, opened.turnId);
  assert.equal(pAfterBranchC.lines.find((l) => l.id === lineCId).tipTurnId, opened.turnId);
  assert.equal(
    pAfterBranchC.lines.find((l) => l.id === lineAId).tipTurnId,
    storyTurn.turnId,
    "Story 2 line tip untouched by earlier-page branch",
  );
  assert.equal(pAfterBranchC.lines.find((l) => l.id === lineBId).tipTurnId, earlyAct.turnId);

  const readerC = await host.invoke("GET", `/campaigns/${cid}/reader`);
  assert.equal(readerC.status, 200);
  assert.equal(readerC.body.turns.at(-1).id, opened.turnId, "reader tip at earlier page turn");

  // Play a new Turn on the new earlier-page line: it branches from opening and advances only line C.
  const cAct = await commitAct(host, cid, "req-c-branch-play", opened.requestId, {
    kind: "do",
    text: "Take the other path from the opening",
  });
  assert.equal(
    host.documents.peek(cAct.turnId).data.parentId,
    opened.turnId,
    "new Turn forks from earlier turn",
  );
  const pAfterCPlay = progressData(host, cid);
  assert.equal(pAfterCPlay.lines.find((l) => l.id === lineCId).tipTurnId, cAct.turnId);
  assert.equal(pAfterCPlay.lines.find((l) => l.id === lineAId).tipTurnId, storyTurn.turnId);
  assert.equal(pAfterCPlay.lines.find((l) => l.id === lineBId).tipTurnId, earlyAct.turnId);
  assertProgressValid(host, cid);

  // Line B also advances independently in Story 1 while A stays in Story 2 and C stays on its fork.
  const selBAgain = await host.invoke("POST", `/campaigns/${cid}/lines/${lineBId}/select`, {
    expectedHeadRequestId: await currentHeadRequestId(host, cid),
  });
  assert.equal(selBAgain.status, 200);
  const bContinue = await commitAct(host, cid, "req-b-continue-story1", earlyAct.requestId, {
    kind: "do",
    text: "Continue branch B in Story 1 while A is in Story 2",
  });
  const bContinueData = host.documents.peek(bContinue.turnId).data;
  assert.equal(bContinueData.stateAfter.plan.story, 1, "branch B continuation stays in Story 1");
  let pIndep = progressData(host, cid);
  assert.equal(
    pIndep.lines.find((l) => l.id === lineBId).tipTurnId,
    bContinue.turnId,
    "line B tip advanced on its own chain",
  );
  assert.equal(
    pIndep.lines.find((l) => l.id === lineAId).tipTurnId,
    storyTurn.turnId,
    "line A Story 2 tip untouched",
  );
  assert.equal(
    pIndep.lines.find((l) => l.id === lineCId).tipTurnId,
    cAct.turnId,
    "line C fork tip untouched",
  );
  assertProgressValid(host, cid);

  // Return active line to C so export activeLineId is line C.
  const selCBack = await host.invoke("POST", `/campaigns/${cid}/lines/${lineCId}/select`, {
    expectedHeadRequestId: bContinue.requestId,
  });
  assert.equal(selCBack.status, 200);
  assert.equal(selCBack.body.headTurnId, cAct.turnId);
  assertProgressValid(host, cid);

  // Bookmark two turns on different lines and export/import a v16 backup on the real server: all refs remap and validate.
  const bmA = await host.invoke("PATCH", `/campaigns/${cid}/turns/${storyTurn.turnId}/bookmark`, {
    marked: true,
    expectedBookmarkRevision: null,
  });
  const bmB = await host.invoke("PATCH", `/campaigns/${cid}/turns/${earlyAct.turnId}/bookmark`, {
    marked: true,
    expectedBookmarkRevision: null,
  });
  assert.equal(bmA.status, 200);
  assert.equal(bmB.status, 200);
  await host.invoke("PATCH", `/campaigns/${cid}/turns/${storyTurn.turnId}/feedback`, {
    rating: "up",
    note: "Story turn note",
    expectedFeedbackRevision: null,
  });

  const exported = await host.invoke("GET", `/campaigns/${cid}/backup`);
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  const envelope = exported.body;
  assert.equal(envelope.formatVersion, 16);
  assert.equal(envelope.progress.lines.length, 3);
  assert.equal(envelope.progress.activeLineId, lineCId);
  assert.equal(envelope.progress.lines.find((l) => l.id === lineAId).tipTurnId, storyTurn.turnId);
  assert.equal(
    envelope.progress.turnAnnotations.find((a) => a.turnId === storyTurn.turnId).bookmark.revision,
    bmA.body.bookmark.revision,
  );
  assert.equal(
    envelope.progress.turnAnnotations.find((a) => a.turnId === storyTurn.turnId).feedback.note,
    "Story turn note",
  );

  const imported = await host.invoke("POST", "/campaigns/import", envelope);
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  const importedCid = imported.body.campaign.id;
  assert.notEqual(importedCid, cid);
  const impProgress = progressData(host, importedCid);
  assert.equal(impProgress.lines.length, 3);
  const impLinesRes = await host.invoke("GET", `/campaigns/${importedCid}/lines`);
  assert.equal(impLinesRes.status, 200);
  assert.equal(impLinesRes.body.lines.length, 3);
  const impLineA = impProgress.lines.find((l) => l.name === mainLine(host, cid).name || l.id === lineAId);
  assert.equal(impLineA.id, lineAId, "line IDs survive import");
  const oldStoryTip = impLineA.tipTurnId;
  assert.notEqual(oldStoryTip, storyTurn.turnId, "tipTurnId was remapped to a new Turn id");
  assert.ok(
    impProgress.nodes.some((n) => n.turnId === oldStoryTip),
    "remapped tip is indexed",
  );
  assert.equal(impLineA.forkTurnId !== undefined, true);
  assertProgressValid(host, importedCid);

  // Imported bookmarks readable at remapped Turn ids.
  const impBm = await host.invoke("GET", `/campaigns/${importedCid}/turns/${oldStoryTip}/bookmark`);
  assert.equal(impBm.status, 200);
  assert.equal(impBm.body.bookmark?.revision, 1);
  const impBmReader = await host.invoke(
    "GET",
    `/campaigns/${importedCid}/reader?tipTurnId=${encodeURIComponent(oldStoryTip)}`,
  );
  const impStoryRow = impBmReader.body.turns.find((turn) => turn.id === oldStoryTip);
  assert.equal(impStoryRow.bookmarked, true);

  // Imported lines selectable and play opens their remapped tips.
  const impSelB = await host.invoke("POST", `/campaigns/${importedCid}/lines/${lineBId}/select`, {
    expectedHeadRequestId: impProgress.nodes.find((n) => n.turnId === impProgress.headTurnId).requestId,
  });
  assert.equal(impSelB.status, 200, JSON.stringify(impSelB.body));
  const impLineB = impProgress.lines.find((l) => l.id === lineBId);
  assert.equal(impSelB.body.headTurnId, impLineB.tipTurnId);
});

test("backup v16 refuses save-15 format and invalid lines or bookmark records without writes; annotations refusals carry codes", async (t) => {
  const host = await createHost(t, { "conn-1": { chat: makeChat() } });
  const created = await createCampaign(host);
  const cid = created.campaign.id;
  const opened = await openCampaign(host, cid);
  const exported = (await host.invoke("GET", `/campaigns/${cid}/backup`)).body;

  const importCountBefore = host.documents.calls.create;
  const fmt15 = structuredClone(exported);
  fmt15.formatVersion = 15;
  const r15 = await host.invoke("POST", "/campaigns/import", fmt15);
  assert.equal(r15.status, 400);
  assert.equal(r15.body.error, ROUTE_ERROR_CODES.backupUnsupported);
  assert.equal(r15.body.message, BACKUP_UNSUPPORTED_OLDER_MESSAGE);

  const coreInvalid = structuredClone(exported);
  delete coreInvalid.progress.lines;
  const rMissingLines = await host.invoke("POST", "/campaigns/import", coreInvalid);
  assert.equal(rMissingLines.status, 400);
  assert.equal(rMissingLines.body.error, ROUTE_ERROR_CODES.invalidBackup);

  for (const mutate of [
    (env) => {
      env.progress.activeLineId = "00000000-0000-4000-8000-000000009999";
    },
    (env) => {
      env.progress.lines = [
        { id: "not-a-uuid", name: "X", forkTurnId: opened.turnId, tipTurnId: opened.turnId },
      ];
    },
    (env) => {
      env.progress.turnAnnotations = [
        {
          turnId: "tavola:turn:00000000-0000-4000-8000-000000009999",
          bookmark: { revision: 1, markedAt: NOW_ISO },
        },
      ];
    },
    (env) => {
      env.progress.turnAnnotations = [
        { turnId: opened.turnId, bookmark: { revision: 0, markedAt: NOW_ISO } },
      ];
    },
    (env) => {
      env.progress.turnAnnotations = [{ turnId: opened.turnId, bookmark: { revision: 1, markedAt: "bad" } }];
    },
  ]) {
    const env = structuredClone(exported);
    mutate(env);
    // Add a valid line so activeLineId tests isolate the line rule.
    if (!env.progress.lines) env.progress.lines = [];
    if (env.progress.lines.length === 0 && env.progress.activeLineId !== null) {
      env.progress.lines = [
        {
          id: "00000000-0000-4000-8000-000000000001",
          name: "Main",
          forkTurnId: opened.turnId,
          tipTurnId: opened.turnId,
        },
      ];
    }
    const res = await host.invoke("POST", "/campaigns/import", env);
    assert.equal(res.status, 400, JSON.stringify(env.progress));
  }

  // Bookmark-only annotation on unindexed Turn gets backup.annotation_turn specifically.
  const orphanEnv = structuredClone(exported);
  orphanEnv.progress.turnAnnotations = [
    {
      turnId: "tavola:turn:00000000-0000-4000-8000-000000009999",
      bookmark: { revision: 1, markedAt: NOW_ISO },
    },
  ];
  const orphanCore = validateBackupEnvelope(orphanEnv, { sha256: sha256Hex });
  assert.equal(orphanCore.ok, false);
  assert.ok(
    orphanCore.errors.some((entry) => entry.code === "backup.annotation_turn"),
    JSON.stringify(orphanCore.errors),
  );
  const orphanImport = await host.invoke("POST", "/campaigns/import", orphanEnv);
  assert.equal(orphanImport.status, 400);
  assert.ok(
    orphanImport.body.issues.some((entry) => entry.code === "backup.annotation_turn"),
    JSON.stringify(orphanImport.body.issues),
  );

  assert.equal(host.documents.calls.create, importCountBefore, "every refused backup wrote zero documents");
});

test("base-tier pause rule Turns pass Turn validator and v16 backup self-check; tampered historical offers fail", async (t) => {
  const chat = makeChat({
    decision: [
      decisionCheckReply({
        tier: "easy",
        edge: "brawling",
        backOff: "none",
        onBackOff: "Cost",
        stake: "Easy weakened",
      }),
      decisionCheckReply({
        tier: "risky",
        edge: "charm",
        backOff: "none",
        onBackOff: "Cost",
        stake: "Risky strengthened forced",
      }),
    ],
  });
  const host = await createHost(t, {
    "conn-1": { chat },
  });
  const created = await createCampaign(host);
  const cid = created.campaign.id;
  await host.invoke("PATCH", `/campaigns/${cid}`, {
    expectedRevision: created.revision,
    traits: { strengths: ["charm"], weakness: "brawling" },
  });
  const opened = await openCampaign(host, cid);

  // Easy base hardened to Risky target 11 -> instant in act with stored roll and no pendingCheck.
  const easyWeakened = await commitAct(host, cid, "req-bt-instant", opened.requestId, {
    kind: "do",
    text: "Easy action with weakness",
  });
  const easyTurn = host.documents.peek(easyWeakened.turnId).data;
  assert.equal(easyTurn.response.check.baseTier, "easy");
  assert.equal(easyTurn.response.check.successAt, 11);
  assert.equal(isInstantOffer(easyTurn.response.check), true);
  assert.ok(easyTurn.roll);
  assert.equal(easyTurn.stateAfter.pendingCheck, null);
  assert.equal(
    validateTurnDocument(easyTurn).ok,
    true,
    JSON.stringify(validateTurnDocument(easyTurn).errors),
  );

  // Risky base eased to Easy target 6 with backOff none -> pauses as forced Roll-only at target 6.
  const riskyPaused = await commitAct(host, cid, "req-bt-paused", easyWeakened.requestId, {
    kind: "do",
    text: "Risky action with strength and forced",
  });
  const riskyTurn = host.documents.peek(riskyPaused.turnId).data;
  assert.equal(riskyTurn.response.check.baseTier, "risky");
  assert.equal(riskyTurn.response.check.successAt, 6);
  assert.equal(riskyTurn.response.check.backOff, "none");
  assert.equal(isInstantOffer(riskyTurn.response.check), false);
  assert.equal(riskyTurn.roll, null);
  assert.notEqual(riskyTurn.stateAfter.pendingCheck, null);
  assert.equal(validateTurnDocument(riskyTurn).ok, true);
  assert.equal(
    validatePendingCheck(riskyTurn.stateAfter.pendingCheck, {
      storyPoint: riskyTurn.storyPoint,
      rngKey: riskyTurn.stateAfter.rngKey,
      rulesVersion: SAVE_VERSION,
    }).ok,
    true,
  );

  // Forced back off refused on this eased forced check; Roll resolves it.
  const backOffRefused = await host.invoke("POST", `/campaigns/${cid}/back-off`, {
    requestId: "req-bt-backoff",
    expectedHeadRequestId: riskyPaused.requestId,
    checkId: riskyTurn.stateAfter.pendingCheck.id,
  });
  assert.equal(backOffRefused.status, 409, JSON.stringify(backOffRefused.body));
  assert.equal(backOffRefused.body.error, ROUTE_ERROR_CODES.backOffNotAllowed);
  const rollRes = await host.invoke("POST", `/campaigns/${cid}/roll`, {
    requestId: "req-bt-roll",
    expectedHeadRequestId: riskyPaused.requestId,
    checkId: riskyTurn.stateAfter.pendingCheck.id,
  });
  assert.equal(rollRes.status, 202, JSON.stringify(rollRes.body));
  const settled = await waitForJob(host.invoke, rollRes.body.jobId, 4000);
  assert.equal(settled.body.status, "committed");
  const rollTurn = host.documents.peek(rollRes.body.turnId).data;
  assert.equal(validateTurnDocument(rollTurn, { parentSnapshot: riskyTurn.stateAfter }).ok, true);

  // Turn validator refusals for edge mismatches:
  const badPausedAsInstant = structuredClone(riskyTurn);
  badPausedAsInstant.roll = {
    checkId: riskyTurn.stateAfter.pendingCheck.id,
    dice: [10],
    total: 10,
    band: "success",
  };
  assert.equal(
    validateTurnDocument(badPausedAsInstant).ok,
    false,
    "paused base offer cannot store act roll without clearing pendingCheck",
  );

  const badInstantWithPending = structuredClone(easyTurn);
  badInstantWithPending.stateAfter.pendingCheck = {
    id: easyTurn.roll.checkId,
    rulesVersion: SAVE_VERSION,
    storyPoint: easyTurn.storyPoint,
    offer: easyTurn.response.check,
    result: easyTurn.roll,
  };
  assert.equal(
    validateTurnDocument(badInstantWithPending).ok,
    false,
    "instant base offer cannot sit in pendingCheck",
  );

  // Full backup export self-check and real import succeed with both edge-direction Turns.
  const exported = await host.invoke("GET", `/campaigns/${cid}/backup`);
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  const imported = await host.invoke("POST", "/campaigns/import", exported.body);
  assert.equal(imported.status, 201, JSON.stringify(imported.body));

  // Historical Roll Turn check offer mismatching parent's paused offer fails validateBackupEnvelope.
  // Build a small clean paused-check campaign envelope by exporting one from a fresh campaign is covered above;
  // here tamper Roll Turn's response.check stake and its band consistency is fine since stake does not affect band.
  const tampered = structuredClone(exported.body);
  const tamperedRoll = tampered.turns.find((turn) => turn.kind === "roll");
  assert.ok(tamperedRoll, "exported backup contains a Roll Turn");
  tamperedRoll.response.check = { ...tamperedRoll.response.check, stake: "Tampered stake text" };
  const tamperedCore = validateBackupEnvelope(tampered, { sha256: sha256Hex });
  assert.equal(tamperedCore.ok, false);
  assert.ok(
    tamperedCore.errors.some((entry) => entry.code === "backup.check_offer_mismatch"),
    JSON.stringify(tamperedCore.errors),
  );
  const tamperedImport = await host.invoke("POST", "/campaigns/import", tampered);
  assert.equal(tamperedImport.status, 400, "Roll Turn with mismatched parent offer refused on import");
});

test("real client API functions parse real server line, head, reader, and bookmark responses end to end", async (t) => {
  const host = await createHost(t, { "conn-1": { chat: makeChat() } });
  const created = await createCampaign(host);
  const cid = created.campaign.id;
  const opened = await openCampaign(host, cid);
  const a1 = await commitAct(host, cid, "req-e2e-a1", opened.requestId, { kind: "do", text: "First step" });
  const a2 = await commitAct(host, cid, "req-e2e-a2", a1.requestId, { kind: "do", text: "Second step" });

  const originalFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    const parsed = new URL(String(url), "http://localhost");
    assert.equal(parsed.origin, "http://localhost");
    assert.ok(parsed.pathname.startsWith("/api/tavola/"), `unexpected fetch path ${parsed.pathname}`);
    const routePath = parsed.pathname.slice("/api/tavola".length) + parsed.search;
    const method = init?.method ?? "GET";
    const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    seen.push({ method, routePath });
    const res = await host.invoke(method, routePath, body);
    return new Response(JSON.stringify(res.body), {
      status: res.status,
      headers: { "Content-Type": "application/json" },
    });
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  try {
    const initialLines = await getLines(cid);
    assert.equal(initialLines.lines.length, 1);
    assert.equal(initialLines.maxLines, 32);

    // createLine response carries lineId, activeLineId, lines, headTurn and passes strict client parsing.
    const createdLine = await createLine(cid, {
      name: "Client bridge branch",
      fromTurnId: a1.turnId,
      expectedHeadRequestId: a2.requestId,
    });
    assert.equal(createdLine.status, "moved");
    assert.equal(createdLine.headTurnId, a1.turnId);
    assert.equal(createdLine.headRequestId, a1.requestId);
    assert.equal(typeof createdLine.lineId, "string");
    assert.equal(createdLine.activeLineId, createdLine.lineId);
    assert.equal(createdLine.lines.length, 2);
    assert.equal(createdLine.line?.name, "Client bridge branch");

    // selectLine response (both moved and unchanged paths) parses on the client.
    const mainLineId = initialLines.lines[0].id;
    const selectedMain = await selectLine(cid, mainLineId, { expectedHeadRequestId: a1.requestId });
    assert.equal(selectedMain.status, "moved");
    assert.equal(selectedMain.headTurnId, a2.turnId, "select opens Main line tip");
    assert.equal(selectedMain.activeLineId, mainLineId);
    const selectedAgain = await selectLine(cid, mainLineId, { expectedHeadRequestId: a2.requestId });
    assert.equal(selectedAgain.status, "unchanged");
    assert.equal(selectedAgain.activeLineId, mainLineId);

    // Explicit /head move to non-tip turn a1 creates a line and parses on client.
    const movedHead = await moveHead(cid, {
      expectedHeadRequestId: a2.requestId,
      mode: "branch",
      turnId: a1.turnId,
    });
    assert.equal(movedHead.status, "moved");
    assert.equal(movedHead.headTurnId, a1.turnId);

    // Bookmark client API calls round-trip through strict client parsers.
    assert.equal(await getTurnBookmark(cid, a1.turnId), null);
    const marked = await patchTurnBookmark(cid, a1.turnId, { marked: true, expectedBookmarkRevision: null });
    assert.equal(marked?.revision, 1);
    const fetched = await getTurnBookmark(cid, a1.turnId);
    assert.deepEqual(fetched, marked);

    // Strict client reader parser accepts server pages carrying bookmarked/bookmarkRevision.
    const readerPage = await getReader(cid, { tipTurnId: a1.turnId });
    const markedTurn = readerPage.turns.find((turn) => turn.id === a1.turnId);
    assert.equal(markedTurn?.bookmarked, true);
    assert.equal(markedTurn?.bookmarkRevision, 1);

    const unmarked = await patchTurnBookmark(cid, a1.turnId, { marked: false, expectedBookmarkRevision: 1 });
    assert.equal(unmarked, null);
    assert.ok(seen.some((entry) => entry.routePath.includes("/lines")));
    assert.ok(seen.some((entry) => entry.routePath.includes("/bookmark")));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("select missing line tip writes all lost markers and tip repairs in one Progress update before optional selection", async (t) => {
  const host = await createHost(t, { "conn-1": { chat: makeChat() } });
  const created = await createCampaign(host);
  const cid = created.campaign.id;
  const pid = progressIdFor(cid);

  // Case A: active line tip (also current head) lost two bodies deep -> exactly one combined recovery write, no selection write needed.
  const opened = await openCampaign(host, cid);
  const a = await commitAct(host, cid, "req-lost-a", opened.requestId, { kind: "do", text: "Anchor a" });
  const lineB = await host.invoke("POST", `/campaigns/${cid}/lines`, {
    name: "Active fragile",
    fromTurnId: a.turnId,
    expectedHeadRequestId: a.requestId,
  });
  assert.equal(lineB.status, 200);
  const lineBId = lineB.body.lineId;
  const c1 = await commitAct(host, cid, "req-lost-c1", a.requestId, { kind: "do", text: "Fragile c1" });
  const c2 = await commitAct(host, cid, "req-lost-c2", c1.requestId, { kind: "do", text: "Fragile c2" });
  assert.equal(progressData(host, cid).activeLineId, lineBId);
  assert.equal(progressData(host, cid).headTurnId, c2.turnId);

  for (const tid of [c2.turnId, c1.turnId]) {
    const rec = host.documents.peek(tid);
    assert.equal(await host.documents.store.remove("tavola", tid, rec.revision), true);
  }

  const updatePayloads = [];
  host.documents.hooks.beforeUpdate = async (input) => {
    if (input.id === pid) updatePayloads.push(structuredClone(input.data));
  };
  host.documents.resetCalls();
  const resA = await host.invoke("POST", `/campaigns/${cid}/lines/${lineBId}/select`, {
    expectedHeadRequestId: c2.requestId,
  });
  host.documents.hooks.beforeUpdate = null;

  assert.equal(resA.status, 200, JSON.stringify(resA.body));
  assert.equal(resA.body.status, "unchanged", "after tip repair head and active line already match tip");
  assert.equal(resA.body.headTurnId, a.turnId);
  assert.equal(
    updatePayloads.length,
    1,
    `expected exactly one Progress update for combined recovery, got ${updatePayloads.length}`,
  );
  assert.equal(host.documents.calls.update, 1, "no other Progress or document updates");
  assert.equal(progressData(host, cid).lines.find((l) => l.id === lineBId).tipTurnId, a.turnId);
  assert.equal(progressData(host, cid).headTurnId, a.turnId);
  assert.equal(progressData(host, cid).nodes.find((n) => n.turnId === c1.turnId).lost, true);
  assert.equal(progressData(host, cid).nodes.find((n) => n.turnId === c2.turnId).lost, true);
  const oneWrite = updatePayloads[0];
  assert.ok(
    oneWrite.turnLost.lostTurnIds.includes(c1.turnId) && oneWrite.turnLost.lostTurnIds.includes(c2.turnId),
  );
  assert.deepEqual(progressData(host, cid), oneWrite, "every change landed in that single write");
  assertProgressValid(host, cid);

  // Case B: inactive line tip missing -> one recovery write plus one selection-only write.
  const host2 = await createHost(t, { "conn-1": { chat: makeChat() } });
  const created2 = await createCampaign(host2);
  const cid2 = created2.campaign.id;
  const pid2 = progressIdFor(cid2);
  const opened2 = await openCampaign(host2, cid2);
  const mainAnchor = await commitAct(host2, cid2, "req-lost2-a", opened2.requestId, {
    kind: "do",
    text: "Main anchor",
  });
  const mainLineId = mainLine(host2, cid2).id;
  const lineB2 = await host2.invoke("POST", `/campaigns/${cid2}/lines`, {
    name: "Inactive fragile",
    fromTurnId: mainAnchor.turnId,
    expectedHeadRequestId: mainAnchor.requestId,
  });
  const lineB2Id = lineB2.body.lineId;
  const d1 = await commitAct(host2, cid2, "req-lost2-d1", mainAnchor.requestId, {
    kind: "do",
    text: "Inactive tip d1",
  });
  const selMain = await host2.invoke("POST", `/campaigns/${cid2}/lines/${mainLineId}/select`, {
    expectedHeadRequestId: d1.requestId,
  });
  assert.equal(selMain.status, 200);
  assert.equal(progressData(host2, cid2).activeLineId, mainLineId);
  assert.equal(progressData(host2, cid2).lines.find((l) => l.id === lineB2Id).tipTurnId, d1.turnId);

  const recD1 = host2.documents.peek(d1.turnId);
  assert.equal(await host2.documents.store.remove("tavola", d1.turnId, recD1.revision), true);

  const payloads2 = [];
  host2.documents.hooks.beforeUpdate = async (input) => {
    if (input.id === pid2) payloads2.push(structuredClone(input.data));
  };
  host2.documents.resetCalls();
  const resB = await host2.invoke("POST", `/campaigns/${cid2}/lines/${lineB2Id}/select`, {
    expectedHeadRequestId: mainAnchor.requestId,
  });
  host2.documents.hooks.beforeUpdate = null;

  assert.equal(resB.status, 200, JSON.stringify(resB.body));
  assert.equal(resB.body.status, "moved");
  assert.equal(resB.body.headTurnId, mainAnchor.turnId, "opens repaired tip at anchor");
  assert.equal(
    payloads2.length,
    2,
    `expected one recovery write and one selection write, got ${payloads2.length}`,
  );
  // First write is pure recovery: tip and lost markers repaired, head and activeLineId untouched.
  assert.equal(payloads2[0].lines.find((l) => l.id === lineB2Id).tipTurnId, mainAnchor.turnId);
  assert.equal(payloads2[0].nodes.find((n) => n.turnId === d1.turnId).lost, true);
  assert.equal(payloads2[0].headTurnId, mainAnchor.turnId);
  assert.equal(payloads2[0].activeLineId, mainLineId, "recovery write does not switch active line");
  // Second write is selection only: lines and nodes unchanged from recovery payload.
  assert.equal(payloads2[1].activeLineId, lineB2Id);
  assert.equal(payloads2[1].headTurnId, mainAnchor.turnId);
  assert.deepEqual(payloads2[1].lines, payloads2[0].lines, "selection write never rewrites lines");
  assert.deepEqual(payloads2[1].nodes, payloads2[0].nodes, "selection write never changes lost markers");
  assertProgressValid(host2, cid2);
});

test("select missing tip with unsupported Turn on another inactive line refuses unsupported with zero writes", async (t) => {
  const host = await createHost(t, { "conn-1": { chat: makeChat() } });
  const created = await createCampaign(host);
  const cid = created.campaign.id;
  const opened = await openCampaign(host, cid);
  const a = await commitAct(host, cid, "req-sup-a", opened.requestId, { kind: "do", text: "Anchor" });
  const mainLineId = mainLine(host, cid).id;

  const bCreate = await host.invoke("POST", `/campaigns/${cid}/lines`, {
    name: "Missing tip line",
    fromTurnId: a.turnId,
    expectedHeadRequestId: a.requestId,
  });
  const bLineId = bCreate.body.lineId;
  const f1 = await commitAct(host, cid, "req-sup-f1", a.requestId, { kind: "do", text: "Tip to lose" });

  const selMain1 = await host.invoke("POST", `/campaigns/${cid}/lines/${mainLineId}/select`, {
    expectedHeadRequestId: f1.requestId,
  });
  assert.equal(selMain1.status, 200);

  const cCreate = await host.invoke("POST", `/campaigns/${cid}/lines`, {
    name: "Unsupported line",
    fromTurnId: a.turnId,
    expectedHeadRequestId: a.requestId,
  });
  assert.equal(cCreate.status, 200, JSON.stringify(cCreate.body));
  const g1 = await commitAct(host, cid, "req-sup-g1", a.requestId, { kind: "do", text: "Unsupported child" });

  // Return to Main so both B and C are inactive and head is healthy at a.
  const selMain2 = await host.invoke("POST", `/campaigns/${cid}/lines/${mainLineId}/select`, {
    expectedHeadRequestId: g1.requestId,
  });
  assert.equal(selMain2.status, 200);
  assert.equal(progressData(host, cid).headTurnId, a.turnId);

  // Selected line B tip body missing (not yet marked lost); inactive line C has an unsupported Turn body.
  const recF1 = host.documents.peek(f1.turnId);
  assert.equal(await host.documents.store.remove("tavola", f1.turnId, recF1.revision), true);
  await seedStoredTurn(host, g1.turnId, (turn) => {
    turn.schemaVersion = SAVE_VERSION - 1;
  });

  const progressBefore = structuredClone(progressData(host, cid));
  host.documents.resetCalls();
  const res = await host.invoke("POST", `/campaigns/${cid}/lines/${bLineId}/select`, {
    expectedHeadRequestId: a.requestId,
  });

  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.equal(
    res.body.error,
    ROUTE_ERROR_CODES.unsupported,
    `expected unsupported, got ${JSON.stringify(res.body)}`,
  );
  assert.notEqual(res.body.error, ROUTE_ERROR_CODES.turnLost);
  assert.equal(host.documents.calls.update, 0, "zero Progress updates before unsupported refusal");
  assert.equal(host.documents.calls.create, 0, "zero document creates");
  assert.equal(host.documents.calls.remove, 0, "zero document removes");
  assert.deepEqual(progressData(host, cid), progressBefore, "stored Progress byte-for-byte unchanged");
});

test("select missing tip with recovery CAS conflict returns 409 conflict and never turn_lost or partial writes", async (t) => {
  const host = await createHost(t, { "conn-1": { chat: makeChat() } });
  const created = await createCampaign(host);
  const cid = created.campaign.id;
  const pid = progressIdFor(cid);
  const opened = await openCampaign(host, cid);
  const a = await commitAct(host, cid, "req-cas-c-a", opened.requestId, { kind: "do", text: "Anchor" });
  const mainLineId = mainLine(host, cid).id;
  const bCreate = await host.invoke("POST", `/campaigns/${cid}/lines`, {
    name: "Cas conflict line",
    fromTurnId: a.turnId,
    expectedHeadRequestId: a.requestId,
  });
  const bLineId = bCreate.body.lineId;
  const c = await commitAct(host, cid, "req-cas-c-c", a.requestId, { kind: "do", text: "Tip c" });
  const selMain = await host.invoke("POST", `/campaigns/${cid}/lines/${mainLineId}/select`, {
    expectedHeadRequestId: c.requestId,
  });
  assert.equal(selMain.status, 200);

  const recC = host.documents.peek(c.turnId);
  assert.equal(await host.documents.store.remove("tavola", c.turnId, recC.revision), true);
  const progressBefore = structuredClone(progressData(host, cid));
  const revisionBefore = host.documents.peek(pid).revision;

  host.documents.resetCalls();
  host.documents.faults.add({
    op: "update",
    mode: "null",
    times: 10,
    when: (input) => input.id === pid,
  });

  const res = await host.invoke("POST", `/campaigns/${cid}/lines/${bLineId}/select`, {
    expectedHeadRequestId: a.requestId,
  });

  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.equal(
    res.body.error,
    ROUTE_ERROR_CODES.conflict,
    `expected conflict, got ${JSON.stringify(res.body)}`,
  );
  assert.notEqual(res.body.error, ROUTE_ERROR_CODES.turnLost);
  const progressAttempts = host.documents.calls.callLog.filter(
    (entry) => entry.op === "update" && entry.id === pid,
  ).length;
  assert.equal(progressAttempts, 3, `bounded three recovery CAS attempts, got ${progressAttempts}`);
  assert.equal(host.documents.calls.update, 3, "selection CAS never attempted after failed recovery");
  assert.equal(host.documents.peek(pid).revision, revisionBefore, "no Progress write landed");
  assert.deepEqual(progressData(host, cid), progressBefore, "stored Progress unchanged after CAS misses");
});
