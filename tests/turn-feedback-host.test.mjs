import test from "node:test";
import assert from "node:assert/strict";
import { canonicalJsonLength } from "../src/core/canonical.ts";
import { ROUTE_ERROR_CODES } from "../src/core/codes.ts";
import { TURN_ANNOTATION_LIMITS } from "../src/core/limits.ts";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import { callKindOf, responseOk, scriptedChat, waitForCondition } from "./fake-host.mjs";
import {
  commitAct,
  commitRegenerate,
  createCampaign,
  createHost,
  decisionReply,
  openCampaign,
  openingRecordsReply,
  proseReply,
  progressIdFor,
  recordsReply,
  startAct,
  writeCounts,
} from "./host-kit.mjs";

function queueChat() {
  const counters = { decision: 0, narrator: 0, records: 0 };
  return scriptedChat({
    decision: () => {
      counters.decision += 1;
      return decisionReply(null);
    },
    narrator: () => {
      counters.narrator += 1;
      return counters.narrator === 1
        ? proseReply("Rain falls on the river city.")
        : proseReply("The ferryman looks up.");
    },
    records: () => {
      counters.records += 1;
      return counters.records === 1 ? openingRecordsReply() : recordsReply();
    },
  });
}

async function seedAnnotations(host, campaignId, turnAnnotations) {
  const progressId = progressIdFor(campaignId);
  const record = host.documents.peek(progressId);
  const data = structuredClone(record.data);
  data.turnAnnotations = turnAnnotations;
  await host.documents.store.update({
    id: progressId,
    packageId: "tavola",
    expectedRevision: record.revision,
    name: record.name,
    description: record.description,
    data,
    updatedAt: record.updatedAt,
  });
}

function storedAnnotations(host, campaignId) {
  return host.documents.peek(progressIdFor(campaignId)).data.turnAnnotations;
}

async function updateStoredTurn(host, turnId, mutate) {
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
  assert.notEqual(updated, null, "stored turn fixture updated");
}

function twoThreadPlanReply() {
  return {
    hook: "The Lock Guild holds the only key.",
    opening: "You stand at the river dock while the water rises.",
    threads: [
      {
        title: "Open the river",
        objective: "Find who closed the locks.",
        lead: "The lock keeper's ledger",
        contact: "The ferryman",
        secret: "The guild chair holds the only key.",
        turn: "The ledger names the guild chair.",
        conclusion: "The guild chair offers a bargain for the key.",
      },
      {
        title: "Watch the tide",
        objective: "Learn when the water rises.",
        lead: "A marked post",
        contact: "The ferryman",
        secret: "The tide table is locked away.",
        turn: "The post shows a high mark.",
        conclusion: "The tide table names the flood hour.",
      },
    ],
    pressures: [],
  };
}

// Simulates a concurrent Progress write that lands between the feedback
// route's read and its update, so the route's update sees a stale revision
// and returns null (a document CAS miss). The record is mutated in place so
// the store's already-captured `current` reference observes the new revision.
// The write bypasses the store's call counters.
function simulateConcurrentProgressWrite(host, campaignId, mutate) {
  const progressId = progressIdFor(campaignId);
  const key = `tavola\u0000${progressId}`;
  const record = host.documents.records.get(key);
  assert.ok(record, "progress record exists for the concurrent write");
  const data = structuredClone(record.data);
  mutate(data);
  record.data = data;
  record.revision += 1;
}

async function openAnnotatedCampaign(t) {
  const host = await createHost(t, { "conn-1": { chat: queueChat() } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  return { host, campaignId, opened, base: `/campaigns/${campaignId}/turns/${opened.turnId}/feedback` };
}

test("feedback routes validate params and body with zero writes", async (t) => {
  const { host, campaignId, opened, base } = await openAnnotatedCampaign(t);
  // Invalid params are rejected before any store work.
  const badTurn = await host.invoke("GET", `/campaigns/${campaignId}/turns/not-a-turn/feedback`);
  assert.equal(badTurn.status, 400);
  const badCampaign = await host.invoke(
    "GET",
    `/campaigns/tavola:campaign:bad/turns/${opened.turnId}/feedback`,
  );
  assert.equal(badCampaign.status, 400);
  // An unindexed Turn id is not found.
  const missing = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/turns/tavola:turn:00000000-0000-4000-8000-000000000099/feedback`,
  );
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, ROUTE_ERROR_CODES.notFound);
  // A Turn owned by another campaign is not found.
  const other = await createCampaign(host);
  const foreign = await host.invoke("GET", `/campaigns/${other.campaign.id}/turns/${opened.turnId}/feedback`);
  assert.equal(foreign.status, 404);

  // Trigger first-touch recovery, then count writes for the body checks.
  const firstRead = await host.invoke("GET", base);
  assert.equal(firstRead.status, 200);
  assert.deepEqual(firstRead.body, { feedback: null });
  host.documents.resetCalls();

  const badBodies = [
    [{ rating: "up", note: null, expectedFeedbackRevision: null, revision: 1 }, "unknown key"],
    [{ rating: "up" }, "missing keys"],
    [{ rating: "sideways", note: null, expectedFeedbackRevision: null }, "invalid rating"],
    [{ rating: "up", note: 5, expectedFeedbackRevision: null }, "note type"],
    [{ rating: "up", note: "", expectedFeedbackRevision: null }, "empty note"],
    [{ rating: "up", note: "   ", expectedFeedbackRevision: null }, "blank note"],
    [{ rating: "up", note: "\n\t ", expectedFeedbackRevision: null }, "whitespace note"],
    [{ rating: "up", note: "x".repeat(501), expectedFeedbackRevision: null }, "over 500 code points"],
    [{ rating: "up", note: "\u{1F31F}".repeat(501), expectedFeedbackRevision: null }, "astral over limit"],
    [{ rating: "up", note: null, expectedFeedbackRevision: 0 }, "zero revision"],
    [{ rating: "up", note: null, expectedFeedbackRevision: -1 }, "negative revision"],
    [{ rating: "up", note: null, expectedFeedbackRevision: "1" }, "revision type"],
    [{ rating: "up", note: null }, "missing expected revision"],
  ];
  for (const [body, label] of badBodies) {
    const response = await host.invoke("PATCH", base, body);
    assert.equal(response.status, 400, `${label}: ${JSON.stringify(response.body)}`);
    assert.equal(response.body.error, ROUTE_ERROR_CODES.invalidInput, label);
  }
  assert.deepEqual(writeCounts(host.documents), { create: 0, update: 0, remove: 0 });
  assert.deepEqual(storedAnnotations(host, campaignId), []);
});

test("feedback PATCH creates, updates, and clears with revision guards and idempotency", async (t) => {
  const { host, campaignId, base } = await openAnnotatedCampaign(t);
  // Create with expectedFeedbackRevision null. Outer ends are trimmed.
  const created = await host.invoke("PATCH", base, {
    rating: "up",
    note: "  First note.  ",
    expectedFeedbackRevision: null,
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.deepEqual(created.body.feedback, { rating: "up", note: "First note.", feedbackRevision: 1 });

  // Internal whitespace and line breaks are preserved.
  const multiline = await host.invoke("PATCH", base, {
    rating: "down",
    note: "Line one.\n\nLine two  spaced.",
    expectedFeedbackRevision: 1,
  });
  assert.equal(multiline.status, 200, JSON.stringify(multiline.body));
  assert.deepEqual(multiline.body.feedback, {
    rating: "down",
    note: "Line one.\n\nLine two  spaced.",
    feedbackRevision: 2,
  });

  // A stale revision returns 409 with the current public feedback and keeps
  // the stored value intact.
  const stale = await host.invoke("PATCH", base, {
    rating: "up",
    note: null,
    expectedFeedbackRevision: 1,
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, ROUTE_ERROR_CODES.conflict);
  assert.deepEqual(stale.body.feedback, {
    rating: "down",
    note: "Line one.\n\nLine two  spaced.",
    feedbackRevision: 2,
  });
  const afterStale = await host.invoke("GET", base);
  assert.deepEqual(afterStale.body.feedback, stale.body.feedback);

  // An explicit retry with the returned revision overwrites.
  const retry = await host.invoke("PATCH", base, {
    rating: "up",
    note: null,
    expectedFeedbackRevision: 2,
  });
  assert.equal(retry.status, 200);
  assert.deepEqual(retry.body.feedback, { rating: "up", note: null, feedbackRevision: 3 });

  // An identical repeat makes no write and does not increment the revision,
  // even when the expected revision is stale.
  host.documents.resetCalls();
  const repeat = await host.invoke("PATCH", base, {
    rating: "up",
    note: null,
    expectedFeedbackRevision: 3,
  });
  assert.equal(repeat.status, 200);
  assert.deepEqual(repeat.body.feedback, { rating: "up", note: null, feedbackRevision: 3 });
  const repeatStale = await host.invoke("PATCH", base, {
    rating: "up",
    note: null,
    expectedFeedbackRevision: 1,
  });
  assert.equal(repeatStale.status, 200);
  assert.deepEqual(repeatStale.body.feedback, { rating: "up", note: null, feedbackRevision: 3 });
  assert.deepEqual(writeCounts(host.documents), { create: 0, update: 0, remove: 0 });

  // Clearing removes the feedback and drops the wrapper record.
  const cleared = await host.invoke("PATCH", base, {
    rating: null,
    note: null,
    expectedFeedbackRevision: 3,
  });
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.body, { feedback: null });
  assert.deepEqual(storedAnnotations(host, campaignId), []);
  // Clear-when-absent is idempotent and writes nothing.
  host.documents.resetCalls();
  const clearAgain = await host.invoke("PATCH", base, {
    rating: null,
    note: null,
    expectedFeedbackRevision: null,
  });
  assert.equal(clearAgain.status, 200);
  assert.deepEqual(clearAgain.body, { feedback: null });
  assert.deepEqual(writeCounts(host.documents), { create: 0, update: 0, remove: 0 });
});

test("feedback retry after a write that lands and then throws increments once", async (t) => {
  const { host, campaignId, base } = await openAnnotatedCampaign(t);
  // Complete first-touch recovery before arming the fault.
  await host.invoke("GET", base);
  host.documents.faults.add({
    op: "update",
    when: (input) => input.id === progressIdFor(campaignId),
    mode: "error_after_write",
    times: 1,
  });
  const first = await host.invoke("PATCH", base, {
    rating: "up",
    note: "Land once.",
    expectedFeedbackRevision: null,
  });
  // The throw path re-reads, recognizes the landed value, and returns success.
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual(first.body.feedback, { rating: "up", note: "Land once.", feedbackRevision: 1 });
  // A client retry with the old expected revision hits the idempotent rule:
  // no second write and no double increment.
  host.documents.resetCalls();
  const retry = await host.invoke("PATCH", base, {
    rating: "up",
    note: "Land once.",
    expectedFeedbackRevision: null,
  });
  assert.equal(retry.status, 200);
  assert.deepEqual(retry.body.feedback, { rating: "up", note: "Land once.", feedbackRevision: 1 });
  assert.deepEqual(writeCounts(host.documents), { create: 0, update: 0, remove: 0 });
});

test("feedback writes preserve the speaker part and wrapper semantics", async (t) => {
  const { host, campaignId, opened, base } = await openAnnotatedCampaign(t);
  const act = await commitAct(host, campaignId, "req-speaker-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  const speaker = {
    status: "ready",
    quotes: [{ q: 1, speaker: "npc:1", origin: "model" }],
    failureCode: null,
    updatedAt: "2026-12-15T00:00:00.000Z",
  };
  await seedAnnotations(host, campaignId, [
    { turnId: opened.turnId, speaker },
    { turnId: act.turnId, feedback: { rating: "up", note: null, feedbackRevision: 1 } },
  ]);
  // Adding feedback to a speaker-only record keeps the speaker byte-for-byte.
  const added = await host.invoke("PATCH", base, {
    rating: "down",
    note: "Noted.",
    expectedFeedbackRevision: null,
  });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  let annotations = storedAnnotations(host, campaignId);
  assert.deepEqual(
    annotations.find((a) => a.turnId === opened.turnId),
    {
      turnId: opened.turnId,
      feedback: { rating: "down", note: "Noted.", feedbackRevision: 1 },
      speaker,
    },
  );
  // Updating feedback leaves the speaker part untouched.
  const updated = await host.invoke("PATCH", base, {
    rating: "up",
    note: null,
    expectedFeedbackRevision: 1,
  });
  assert.equal(updated.status, 200);
  annotations = storedAnnotations(host, campaignId);
  assert.deepEqual(annotations.find((a) => a.turnId === opened.turnId).speaker, speaker);
  assert.deepEqual(annotations.find((a) => a.turnId === opened.turnId).feedback, {
    rating: "up",
    note: null,
    feedbackRevision: 2,
  });
  // Removing feedback from the shared record keeps the wrapper with speaker only.
  const removed = await host.invoke("PATCH", base, {
    rating: null,
    note: null,
    expectedFeedbackRevision: 2,
  });
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.body, { feedback: null });
  annotations = storedAnnotations(host, campaignId);
  assert.deepEqual(
    annotations.find((a) => a.turnId === opened.turnId),
    {
      turnId: opened.turnId,
      speaker,
    },
  );
  // The other Turn's feedback-only record is untouched.
  assert.deepEqual(annotations.find((a) => a.turnId === act.turnId).feedback, {
    rating: "up",
    note: null,
    feedbackRevision: 1,
  });
  // Removing the last part of a feedback-only record drops the wrapper.
  const actBase = `/campaigns/${campaignId}/turns/${act.turnId}/feedback`;
  const dropped = await host.invoke("PATCH", actBase, {
    rating: null,
    note: null,
    expectedFeedbackRevision: 1,
  });
  assert.equal(dropped.status, 200);
  annotations = storedAnnotations(host, campaignId);
  assert.equal(
    annotations.find((a) => a.turnId === act.turnId),
    undefined,
  );
  assert.equal(annotations.length, 1);
});

test("over-cap feedback returns 409 annotations_full and preserves the previous value", async (t) => {
  const { host, campaignId, opened, base } = await openAnnotatedCampaign(t);
  const progressId = progressIdFor(campaignId);
  const record = host.documents.peek(progressId);
  const data = structuredClone(record.data);
  const baseNode = data.nodes[0];
  // Extend the indexed nodes with a synthetic chain. Only the head Turn needs
  // a loadable body; the walk from the head stops there.
  const nodes = [baseNode];
  for (let index = 1; index <= 600; index += 1) {
    nodes.push({
      turnId: `tavola:turn:00000000-0000-4000-8000-${String(900000 + index).padStart(12, "0")}`,
      parentId: nodes[index - 1].turnId,
      kind: "act",
      requestId: `req-fill-${index}`,
      requestHash: "a".repeat(64),
      versionKey: "0123456789abcdef0123456789abcdef",
      storyPoint: index + 1,
      recap: "Recap.",
      createdAt: "2026-12-15T00:00:00.000Z",
      schemaVersion: SAVE_VERSION,
      rulesVersion: SAVE_VERSION,
      offeredCheckId: null,
      revealedCheckId: null,
      chapterEnd: null,
    });
  }
  data.nodes = nodes;
  data.headTurnId = baseNode.turnId;
  // Fill the shared bound until the remaining headroom is smaller than one
  // maximal note edit. The opening Turn keeps a small existing record.
  const annotations = [
    {
      turnId: baseNode.turnId,
      feedback: { rating: "up", note: "Small note.", feedbackRevision: 1 },
    },
  ];
  for (let index = 1; index < nodes.length; index += 1) {
    const turnId = nodes[index].turnId;
    const headroom = TURN_ANNOTATION_LIMITS.charactersMax - canonicalJsonLength(annotations);
    if (headroom < 100) break;
    const overhead =
      canonicalJsonLength([{ turnId, feedback: { rating: "up", note: "z", feedbackRevision: 1 } }]) - 1;
    const noteLength = Math.min(500, headroom - overhead - 1);
    if (noteLength < 1) break;
    annotations.push({
      turnId,
      feedback: { rating: "up", note: "z".repeat(noteLength), feedbackRevision: 1 },
    });
  }
  assert.ok(annotations.length > 100, "the filler set is large");
  const headroom = TURN_ANNOTATION_LIMITS.charactersMax - canonicalJsonLength(annotations);
  assert.ok(headroom < 489, `headroom ${headroom} is smaller than one maximal note edit`);
  data.turnAnnotations = annotations;
  await host.documents.store.update({
    id: progressId,
    packageId: "tavola",
    expectedRevision: record.revision,
    name: record.name,
    description: record.description,
    data,
    updatedAt: record.updatedAt,
  });

  // Growing the opening record past the bound fails and preserves the old value.
  const before = storedAnnotations(host, campaignId);
  const over = await host.invoke("PATCH", base, {
    rating: "down",
    note: "y".repeat(500),
    expectedFeedbackRevision: 1,
  });
  assert.equal(over.status, 409, JSON.stringify(over.body));
  assert.equal(over.body.error, ROUTE_ERROR_CODES.annotationsFull);
  assert.deepEqual(storedAnnotations(host, campaignId), before);

  // Deletion at the cap succeeds and frees room.
  const cleared = await host.invoke("PATCH", base, {
    rating: null,
    note: null,
    expectedFeedbackRevision: 1,
  });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  assert.deepEqual(cleared.body, { feedback: null });

  // A small note fits again after the deletion.
  const afterDelete = storedAnnotations(host, campaignId);
  const candidate = {
    turnId: opened.turnId,
    feedback: { rating: "up", note: "Fit.", feedbackRevision: 1 },
  };
  const cost = canonicalJsonLength([...afterDelete, candidate]) - canonicalJsonLength(afterDelete);
  const headroomAfter = TURN_ANNOTATION_LIMITS.charactersMax - canonicalJsonLength(afterDelete);
  assert.ok(cost <= headroomAfter, "the small note fits after deletion");
  const small = await host.invoke("PATCH", base, {
    rating: "up",
    note: "Fit.",
    expectedFeedbackRevision: null,
  });
  assert.equal(small.status, 200, JSON.stringify(small.body));
  assert.deepEqual(small.body.feedback, { rating: "up", note: "Fit.", feedbackRevision: 1 });
});

test("feedback PATCH during a held model job keeps publication and the annotation", async (t) => {
  let releaseNarrator;
  const narratorGate = new Promise((resolve) => {
    releaseNarrator = resolve;
  });
  let narratorStarted = false;
  const chat = scriptedChat({
    decision: () => decisionReply(null),
    narrator: (messages) => {
      const user = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
      if (/OPENING/mu.test(user)) return proseReply("Rain falls on the river city.");
      narratorStarted = true;
      return narratorGate;
    },
    records: (messages) => {
      const user = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
      return /Turn type:\s*opening/u.test(user) ? openingRecordsReply() : recordsReply();
    },
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const base = `/campaigns/${campaignId}/turns/${opened.turnId}/feedback`;
  const saved = await host.invoke("PATCH", base, {
    rating: "up",
    note: "Before the act.",
    expectedFeedbackRevision: null,
  });
  assert.equal(saved.status, 200);

  // Start an act and hold its Narrator call open. Model generation runs
  // outside the campaign queue, so the feedback write is accepted mid-job.
  const started = await startAct(host, campaignId, "req-held-act", opened.requestId, {
    kind: "do",
    text: "Hold the act.",
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await waitForCondition(() => narratorStarted, "narrator started");
  const during = await host.invoke("PATCH", base, {
    rating: "down",
    note: "During the job.",
    expectedFeedbackRevision: 1,
  });
  assert.equal(during.status, 200, JSON.stringify(during.body));
  assert.deepEqual(during.body.feedback, {
    rating: "down",
    note: "During the job.",
    feedbackRevision: 2,
  });

  // Releasing the job commits publication and keeps the annotation.
  releaseNarrator(proseReply("The ferryman looks up."));
  await waitForCondition(
    () => host.service.jobs.getJob(started.body.jobId)?.status === "committed",
    "act commit",
  );
  const progress = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(progress.headTurnId, started.body.turnId);
  assert.equal(progress.inflight, null);
  const annotation = progress.turnAnnotations.find((a) => a.turnId === opened.turnId);
  assert.deepEqual(annotation.feedback, {
    rating: "down",
    note: "During the job.",
    feedbackRevision: 2,
  });
});

test("feedback stays with its exact Turn across versions and save points", async (t) => {
  const { host, campaignId, opened, base } = await openAnnotatedCampaign(t);
  const saved = await host.invoke("PATCH", base, {
    rating: "up",
    note: "Opening note.",
    expectedFeedbackRevision: null,
  });
  assert.equal(saved.status, 200);
  const act = await commitAct(host, campaignId, "req-version-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  // Regeneration creates a new Turn id that starts with no feedback.
  const regen = await commitRegenerate(host, campaignId, "req-version-regen", act.turnId, act.requestId);
  const regenBase = `/campaigns/${campaignId}/turns/${regen.turnId}/feedback`;
  const fresh = await host.invoke("GET", regenBase);
  assert.equal(fresh.status, 200);
  assert.deepEqual(fresh.body, { feedback: null });
  // The original Turn keeps its own state and the opening keeps its note.
  const openingAfter = await host.invoke("GET", base);
  assert.deepEqual(openingAfter.body.feedback, {
    rating: "up",
    note: "Opening note.",
    feedbackRevision: 1,
  });

  // A save point load moves the head and keeps every annotation.
  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detail.status, 200);
  const savePoint = await host.invoke("POST", `/campaigns/${campaignId}/save-points`, {
    name: "Opening point",
    turnId: opened.turnId,
    expectedRevision: detail.body.revision,
  });
  assert.equal(savePoint.status, 200, JSON.stringify(savePoint.body));
  const savePointId = savePoint.body.campaign.savePoints.find((entry) => entry.turnId === opened.turnId)?.id;
  assert.ok(savePointId, "the save point id is returned");
  const moved = await host.invoke("POST", `/campaigns/${campaignId}/head`, {
    expectedHeadRequestId: regen.requestId,
    mode: "save_point",
    savePointId,
  });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  const afterMove = await host.invoke("GET", base);
  assert.deepEqual(afterMove.body.feedback, {
    rating: "up",
    note: "Opening note.",
    feedbackRevision: 1,
  });
});

test("feedback operations make zero provider calls and stay out of every prompt", async (t) => {
  // The opening Plan returns two threads so the sentinel act can trigger a
  // cold Replan (a Plan-family call). The first decision on that act returns
  // a shape failure to force a repair call.
  let decisionCount = 0;
  const chat = scriptedChat({
    plan: () => responseOk(twoThreadPlanReply()),
    decision: () => {
      decisionCount += 1;
      if (decisionCount === 1) return { content: "{}", finishReason: "stop" };
      return decisionReply(null);
    },
    narrator: (messages) => {
      const user = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
      return /OPENING/mu.test(user)
        ? proseReply("Rain falls on the river city.")
        : proseReply("The ferryman looks up.");
    },
    records: (messages) => {
      const user = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
      return /Turn type:\s*opening/u.test(user) ? openingRecordsReply() : recordsReply();
    },
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host, { storeRawModelOutput: true });
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const base = `/campaigns/${campaignId}/turns/${opened.turnId}/feedback`;
  const callsBefore = host.models.calls.chatComplete;

  await host.invoke("GET", base);
  await host.invoke("PATCH", base, {
    rating: "up",
    note: "SENTINEL-NOTE-7f3a",
    expectedFeedbackRevision: null,
  });
  await host.invoke("PATCH", base, { rating: "down", note: null, expectedFeedbackRevision: 1 });
  // Stale conflict.
  await host.invoke("PATCH", base, { rating: "up", note: null, expectedFeedbackRevision: 1 });
  await host.invoke("GET", base);
  await host.invoke("PATCH", base, { rating: null, note: null, expectedFeedbackRevision: 2 });
  // Export and import also make no model calls.
  const exported = await host.invoke("GET", `/campaigns/${campaignId}/backup`);
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  const target = await createHost(t, { "conn-1": {} });
  const targetCallsBefore = target.models.calls.chatComplete;
  const imported = await target.invoke("POST", "/campaigns/import", exported.body);
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  assert.equal(target.models.calls.chatComplete, targetCallsBefore);
  assert.equal(host.models.calls.chatComplete, callsBefore);

  // Store a shared feedback+speaker record carrying the sentinel, then run an
  // act that makes a Plan-family (cold Replan) call and a repaired decision
  // call. No prompt of any model kind may contain annotation data.
  const speaker = {
    status: "ready",
    quotes: [{ q: 1, speaker: "npc:1", origin: "model" }],
    failureCode: null,
    updatedAt: "2026-12-15T00:00:00.000Z",
  };
  await seedAnnotations(host, campaignId, [
    {
      turnId: opened.turnId,
      feedback: { rating: "down", note: "SENTINEL-NOTE-7f3a\nsecond line", feedbackRevision: 1 },
      speaker,
    },
  ]);
  // Force a cold Replan on the next act by marking the side thread as pushed.
  await updateStoredTurn(host, opened.turnId, (turn) => {
    const side = turn.stateAfter.plan.threads.find((thread) => thread.id === "thread:2");
    side.pushes = 2;
  });

  const actCallsBefore = host.models.calls.chatInputs.length;
  await commitAct(host, campaignId, "req-sentinel-act", opened.requestId, {
    kind: "do",
    text: "Look at the ferryman.",
  });
  const actCalls = host.models.calls.chatInputs.slice(actCallsBefore);
  // Exact call sequence: replan (Plan-family), decision (shape failure),
  // decision (repair), narrator, records.
  assert.deepEqual(
    actCalls.map((call) => callKindOf(call.messages)),
    ["replan", "decision", "decision", "narrator", "records"],
  );
  for (const call of actCalls) {
    const text = call.messages.map((message) => message.content).join("\n");
    assert.equal(text.includes("SENTINEL-NOTE-7f3a"), false, "note text stays out of prompts");
    assert.equal(text.includes('"rating"'), false, "rating data stays out of prompts");
    assert.equal(text.includes("feedbackRevision"), false, "revision data stays out of prompts");
    assert.equal(text.includes("turnAnnotations"), false, "annotation data stays out of prompts");
    assert.equal(text.includes('"speaker"'), false, "speaker data stays out of prompts");
    assert.equal(text.includes('"quotes"'), false, "speaker quote data stays out of prompts");
  }
});

test("feedback CAS retry merges a concurrent different-Turn annotation from a fresh read", async (t) => {
  const { host, campaignId, opened, base } = await openAnnotatedCampaign(t);
  const act = await commitAct(host, campaignId, "req-cas-diff", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  // Complete first-touch recovery, then arm the race.
  await host.invoke("GET", base);
  host.documents.resetCalls();

  let racesRemaining = 1;
  const progressId = progressIdFor(campaignId);
  host.documents.hooks.beforeUpdate = async (input) => {
    if (input.id !== progressId || racesRemaining <= 0) return;
    racesRemaining -= 1;
    simulateConcurrentProgressWrite(host, campaignId, (data) => {
      data.turnAnnotations.push({
        turnId: act.turnId,
        feedback: { rating: "up", note: "Concurrent note.", feedbackRevision: 1 },
      });
    });
  };

  const response = await host.invoke("PATCH", base, {
    rating: "down",
    note: "My note.",
    expectedFeedbackRevision: null,
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(response.body.feedback, {
    rating: "down",
    note: "My note.",
    feedbackRevision: 1,
  });

  // Both records survive: the concurrent different-Turn annotation and the
  // new feedback record merged from the fresh read.
  const annotations = storedAnnotations(host, campaignId);
  assert.equal(annotations.length, 2);
  assert.deepEqual(annotations.find((a) => a.turnId === opened.turnId)?.feedback, {
    rating: "down",
    note: "My note.",
    feedbackRevision: 1,
  });
  assert.deepEqual(annotations.find((a) => a.turnId === act.turnId)?.feedback, {
    rating: "up",
    note: "Concurrent note.",
    feedbackRevision: 1,
  });
  // Exactly two update attempts: the first missed, the second landed.
  assert.equal(host.documents.calls.update, 2);
});

test("feedback CAS retry merges a concurrent same-Turn speaker-only change from a fresh read", async (t) => {
  const { host, campaignId, opened, base } = await openAnnotatedCampaign(t);
  await host.invoke("GET", base);
  host.documents.resetCalls();

  const speaker = {
    status: "ready",
    quotes: [{ q: 1, speaker: "npc:1", origin: "model" }],
    failureCode: null,
    updatedAt: "2026-12-15T00:00:00.000Z",
  };

  let racesRemaining = 1;
  const progressId = progressIdFor(campaignId);
  host.documents.hooks.beforeUpdate = async (input) => {
    if (input.id !== progressId || racesRemaining <= 0) return;
    racesRemaining -= 1;
    simulateConcurrentProgressWrite(host, campaignId, (data) => {
      data.turnAnnotations.push({ turnId: opened.turnId, speaker });
    });
  };

  const response = await host.invoke("PATCH", base, {
    rating: "up",
    note: "My note.",
    expectedFeedbackRevision: null,
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));

  // The merged record keeps both the new feedback and the concurrent speaker.
  const annotations = storedAnnotations(host, campaignId);
  assert.equal(annotations.length, 1);
  assert.deepEqual(annotations[0], {
    turnId: opened.turnId,
    feedback: { rating: "up", note: "My note.", feedbackRevision: 1 },
    speaker,
  });
  assert.equal(host.documents.calls.update, 2);
});

test("feedback CAS retry returns 409 with current feedback when the same Turn's feedback changed", async (t) => {
  const { host, campaignId, opened, base } = await openAnnotatedCampaign(t);
  const initial = await host.invoke("PATCH", base, {
    rating: "up",
    note: "Initial.",
    expectedFeedbackRevision: null,
  });
  assert.equal(initial.status, 200);
  await host.invoke("GET", base);
  host.documents.resetCalls();

  let racesRemaining = 1;
  const progressId = progressIdFor(campaignId);
  host.documents.hooks.beforeUpdate = async (input) => {
    if (input.id !== progressId || racesRemaining <= 0) return;
    racesRemaining -= 1;
    simulateConcurrentProgressWrite(host, campaignId, (data) => {
      const record = data.turnAnnotations.find((a) => a.turnId === opened.turnId);
      record.feedback = { rating: "down", note: "Concurrent.", feedbackRevision: 2 };
    });
  };

  // The update with the old expected revision misses once, then the fresh
  // read sees the concurrent feedback and the revision guard returns 409.
  const response = await host.invoke("PATCH", base, {
    rating: "up",
    note: "My update.",
    expectedFeedbackRevision: 1,
  });
  assert.equal(response.status, 409, JSON.stringify(response.body));
  assert.equal(response.body.error, ROUTE_ERROR_CODES.conflict);
  assert.deepEqual(response.body.feedback, {
    rating: "down",
    note: "Concurrent.",
    feedbackRevision: 2,
  });

  // The stored value is the concurrent one, never overwritten.
  const annotations = storedAnnotations(host, campaignId);
  assert.deepEqual(annotations.find((a) => a.turnId === opened.turnId)?.feedback, {
    rating: "down",
    note: "Concurrent.",
    feedbackRevision: 2,
  });
  // One missed update attempt, then the guard stopped before a second write.
  assert.equal(host.documents.calls.update, 1);
});

test("feedback CAS retry stops after three missed attempts with no further writes", async (t) => {
  const { host, campaignId, opened, base } = await openAnnotatedCampaign(t);
  await host.invoke("GET", base);
  host.documents.resetCalls();

  // Every update attempt sees a revision bump from a concurrent write.
  const progressId = progressIdFor(campaignId);
  host.documents.hooks.beforeUpdate = async (input) => {
    if (input.id !== progressId) return;
    simulateConcurrentProgressWrite(host, campaignId, () => {});
  };

  const response = await host.invoke("PATCH", base, {
    rating: "up",
    note: "My note.",
    expectedFeedbackRevision: null,
  });
  assert.equal(response.status, 409, JSON.stringify(response.body));
  assert.equal(response.body.error, ROUTE_ERROR_CODES.conflict);

  // Exactly three update attempts were made and then the loop stopped.
  assert.equal(host.documents.calls.update, 3);
  // No annotation was written.
  assert.deepEqual(storedAnnotations(host, campaignId), []);
});

test("feedback PATCH leaves the stored Turn document and stateAfter byte-for-byte unchanged", async (t) => {
  const { host, campaignId, opened, base } = await openAnnotatedCampaign(t);
  const act = await commitAct(host, campaignId, "req-immutable-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });

  // Capture both Turn documents before any feedback write.
  const openingBefore = host.documents.peek(opened.turnId);
  const actBefore = host.documents.peek(act.turnId);
  const openingJsonBefore = JSON.stringify(openingBefore.data);
  const actJsonBefore = JSON.stringify(actBefore.data);
  const openingStateAfterBefore = JSON.stringify(openingBefore.data.stateAfter);
  const actStateAfterBefore = JSON.stringify(actBefore.data.stateAfter);

  // Write feedback on both Turns.
  const first = await host.invoke("PATCH", base, {
    rating: "up",
    note: "Opening note.",
    expectedFeedbackRevision: null,
  });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const actBase = `/campaigns/${campaignId}/turns/${act.turnId}/feedback`;
  const second = await host.invoke("PATCH", actBase, {
    rating: "down",
    note: null,
    expectedFeedbackRevision: null,
  });
  assert.equal(second.status, 200, JSON.stringify(second.body));

  // The Turn documents are byte-for-byte identical, including host revision.
  const openingAfter = host.documents.peek(opened.turnId);
  const actAfter = host.documents.peek(act.turnId);
  assert.equal(JSON.stringify(openingAfter.data), openingJsonBefore);
  assert.equal(JSON.stringify(actAfter.data), actJsonBefore);
  assert.equal(JSON.stringify(openingAfter.data.stateAfter), openingStateAfterBefore);
  assert.equal(JSON.stringify(actAfter.data.stateAfter), actStateAfterBefore);
  assert.equal(openingAfter.revision, openingBefore.revision);
  assert.equal(actAfter.revision, actBefore.revision);
  assert.equal(openingAfter.updatedAt, openingBefore.updatedAt);
  assert.equal(actAfter.updatedAt, actBefore.updatedAt);
});

test("feedback GET on a speaker-only record returns null feedback", async (t) => {
  const { host, campaignId, opened, base } = await openAnnotatedCampaign(t);
  const speaker = {
    status: "failed",
    quotes: [],
    failureCode: "invalid_response",
    updatedAt: "2026-12-15T00:00:00.000Z",
  };
  await seedAnnotations(host, campaignId, [{ turnId: opened.turnId, speaker }]);

  const response = await host.invoke("GET", base);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(response.body, { feedback: null });
});

test("feedback PATCH rejects a missing Progress, a foreign-owned Turn, and a missing Turn body with no annotation write", async (t) => {
  // The chat branches on the request content so two campaigns can open in
  // one host: each opening gets the opening replies.
  const chat = scriptedChat({
    decision: () => decisionReply(null),
    narrator: (messages) => {
      const user = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
      return proseReply(/OPENING/mu.test(user) ? "Rain falls on the river city." : "The ferryman looks up.");
    },
    records: (messages) => {
      const user = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
      return /Turn type:\s*opening/u.test(user) ? openingRecordsReply() : recordsReply();
    },
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId, "req-open-a");
  const base = `/campaigns/${campaignId}/turns/${opened.turnId}/feedback`;

  // A draft campaign has no Progress document. Its write is rejected before
  // any Turn check. This is the missing-Progress case, not an ownership check.
  const draft = await createCampaign(host);

  // A second opened campaign owns its own Turn. Seeding its Progress with a
  // node for the first campaign's Turn sets up a true ownership mismatch: the
  // Turn id is indexed in the target campaign and the body loads, but the
  // Turn belongs to another campaign. The seeded node hangs below the head,
  // so the recovery walk from the head never visits it.
  const other = await createCampaign(host);
  const otherOpened = await openCampaign(host, other.campaign.id, "req-open-b");
  const otherProgressId = progressIdFor(other.campaign.id);
  const otherRecord = host.documents.peek(otherProgressId);
  const otherData = structuredClone(otherRecord.data);
  otherData.nodes.push({
    turnId: opened.turnId,
    parentId: otherOpened.turnId,
    kind: "act",
    requestId: "req-foreign-node",
    requestHash: "a".repeat(64),
    versionKey: "0123456789abcdef0123456789abcdef",
    storyPoint: 2,
    recap: "Recap.",
    createdAt: "2026-12-15T00:00:00.000Z",
    schemaVersion: SAVE_VERSION,
    rulesVersion: SAVE_VERSION,
    offeredCheckId: null,
    revealedCheckId: null,
    chapterEnd: null,
  });
  await host.documents.store.update({
    id: otherProgressId,
    packageId: "tavola",
    expectedRevision: otherRecord.revision,
    name: otherRecord.name,
    description: otherRecord.description,
    data: otherData,
    updatedAt: otherRecord.updatedAt,
  });

  // A Turn whose body is missing from the store is also rejected.
  const act = await commitAct(host, campaignId, "req-missing-body", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  const actRecord = host.documents.peek(act.turnId);
  await host.documents.store.remove("tavola", act.turnId, actRecord.revision);

  // All setup writes are done. Trigger first-touch recovery, then count only
  // the writes the rejections cause.
  const firstRead = await host.invoke("GET", base);
  assert.equal(firstRead.status, 200, JSON.stringify(firstRead.body));
  host.documents.resetCalls();

  // The seeded node is indexed in the target campaign and the Turn body
  // loads (the GET above returned 200), so the foreign rejection below can
  // only come from the Turn ownership check.
  const seededNodes = host.documents.peek(otherProgressId).data.nodes;
  assert.ok(
    seededNodes.some((node) => node.turnId === opened.turnId),
    "the foreign turn id is indexed in the target campaign",
  );

  const noProgress = await host.invoke(
    "PATCH",
    `/campaigns/${draft.campaign.id}/turns/${opened.turnId}/feedback`,
    { rating: "up", note: "No progress.", expectedFeedbackRevision: null },
  );
  assert.equal(noProgress.status, 404, JSON.stringify(noProgress.body));
  assert.equal(noProgress.body.error, ROUTE_ERROR_CODES.notFound);

  // The ownership check rejects the foreign-owned Turn even though it is
  // indexed in the target campaign and its body loads.
  const foreign = await host.invoke(
    "PATCH",
    `/campaigns/${other.campaign.id}/turns/${opened.turnId}/feedback`,
    { rating: "up", note: "Foreign.", expectedFeedbackRevision: null },
  );
  assert.equal(foreign.status, 404, JSON.stringify(foreign.body));
  assert.equal(foreign.body.error, ROUTE_ERROR_CODES.notFound);
  assert.deepEqual(storedAnnotations(host, other.campaign.id), []);

  const missing = await host.invoke("PATCH", `/campaigns/${campaignId}/turns/${act.turnId}/feedback`, {
    rating: "up",
    note: "Missing.",
    expectedFeedbackRevision: null,
  });
  assert.equal(missing.status, 404, JSON.stringify(missing.body));
  assert.equal(missing.body.error, ROUTE_ERROR_CODES.notFound);

  // No annotation write happened for any rejection.
  assert.deepEqual(writeCounts(host.documents), { create: 0, update: 0, remove: 0 });
  assert.deepEqual(storedAnnotations(host, campaignId), []);
});
