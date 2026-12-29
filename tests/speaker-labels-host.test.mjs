import test from "node:test";
import assert from "node:assert/strict";
import { canonicalJsonLength } from "../src/core/canonical.ts";
import { ROUTE_ERROR_CODES } from "../src/core/codes.ts";
import { SPEAKER_LABEL_LIMITS, TURN_ANNOTATION_LIMITS } from "../src/core/limits.ts";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import { SPEAKER_SYSTEM_TEXT } from "../src/core/speaker-labels.ts";
import { callKindOf, scriptedChat } from "./fake-host.mjs";
import {
  commitAct,
  commitBackOff,
  commitCorrection,
  commitRegenerate,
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
} from "./host-kit.mjs";

// Host tests for the speaker labels server engine. The story connection is
// conn-1; speaker connections are conn-spk and conn-spk-2. Unless a test says
// otherwise, the speaker connection is enabled only after the Turn commits,
// so the post-commit hook has already passed and each ensure is explicit.

const QUOTED_OPENING = '"All aboard," the ferryman says. "The river is high."';
const QUOTED_ACT = 'The ferryman says "Steady now." and you answer "Always."';
const PLAIN_ACT = "The ferryman looks up and waits.";

function storyChat(narratorProse) {
  const counters = { decision: 0, narrator: 0, records: 0 };
  return scriptedChat({
    decision: () => {
      counters.decision += 1;
      return decisionReply(null);
    },
    narrator: () => {
      counters.narrator += 1;
      return proseReply(counters.narrator === 1 ? narratorProse.opening : narratorProse.act);
    },
    records: () => {
      counters.records += 1;
      return counters.records === 1 ? openingRecordsReply() : recordsReply();
    },
  });
}

// A speaker reply that answers every marker in the user message with a valid
// strict-parser line, so any quote count succeeds. `map` overrides speakers by
// q number; the default is unknown.
function speakerChatAnswering(map = {}) {
  return (messages) => {
    const user = messages.find((message) => message.role === "user")?.content ?? "";
    const lines = [];
    for (const match of user.matchAll(/\u27E6q(\d+)\u27E7/gu)) {
      const q = Number(match[1]);
      lines.push(`q${q}: ${map[q] ?? "unknown"}, neutral`);
    }
    return { content: lines.join("\n"), finishReason: "stop" };
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function speakerCalls(host, connectionId = "conn-spk") {
  return host.models.calls.chatInputs.filter(
    (call) => call.connectionId === connectionId && callKindOf(call.messages) === "speaker",
  );
}

async function patchCampaign(host, campaignId, changes) {
  const get = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(get.status, 200, JSON.stringify(get.body));
  const response = await host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: get.body.revision,
    ...changes,
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
}

async function enableSpeaker(host, campaignId, connectionId = "conn-spk") {
  return patchCampaign(host, campaignId, { speakerConnectionId: connectionId });
}

function labelsPath(campaignId, turnId) {
  return `/campaigns/${campaignId}/turns/${turnId}/speaker-labels`;
}

async function getLabels(host, campaignId, turnId) {
  const response = await host.invoke("GET", labelsPath(campaignId, turnId));
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
}

async function ensureLabels(host, campaignId, turnId, body = {}) {
  return host.invoke("POST", `${labelsPath(campaignId, turnId)}/ensure`, body);
}

async function waitForLabels(host, campaignId, turnId, predicate, label) {
  const deadline = Date.now() + 5000;
  let last = null;
  while (Date.now() < deadline) {
    const body = await getLabels(host, campaignId, turnId);
    last = body.labels;
    if (predicate(last)) return { turnId: body.turnId, labels: last };
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Timeout waiting for ${label}: ${JSON.stringify(last)}`);
}

function storedAnnotations(host, campaignId) {
  const record = host.documents.peek(progressIdFor(campaignId));
  return record.data.turnAnnotations;
}

function storedSpeaker(host, campaignId, turnId) {
  return storedAnnotations(host, campaignId).find((entry) => entry.turnId === turnId)?.speaker;
}

// The speaker module is created lazily by the first speaker route call. Its
// transient map is private state, read here only to assert the campaign bound.
function transientCampaigns(host) {
  return host.service.speakerLabelsModule?.transient;
}

// Seeds synthetic nodes and filler annotation records so the shared canonical
// bound leaves exactly `targetHeadroom` UTF-16 units. Only the head Turn needs
// a loadable body; the walk from the head stops there.
function fillAnnotationsToBound(host, campaignId, baseAnnotations, targetHeadroom) {
  const progressId = progressIdFor(campaignId);
  const record = host.documents.peek(progressId);
  const data = structuredClone(record.data);
  const baseNode = data.nodes[0];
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
  const max = TURN_ANNOTATION_LIMITS.charactersMax;
  const annotations = [...baseAnnotations];
  const length = () => canonicalJsonLength(annotations);
  const recordFor = (turnId, note) => ({
    turnId,
    feedback: { rating: "up", note, feedbackRevision: 1 },
  });
  let filler = 1;
  let guard = 0;
  while (max - length() > targetHeadroom && guard < 2000) {
    guard += 1;
    const headroom = max - length();
    // Measured cost of pushing one more record with a one-character note on
    // the current array, minus the character itself. Measured fresh each step
    // so the array comma is always counted.
    const deltaOne =
      canonicalJsonLength([...annotations, recordFor(nodes[filler].turnId, "z")]) - length() - 1;
    const noteLength = Math.min(500, headroom - targetHeadroom - deltaOne);
    if (noteLength >= 1) {
      annotations.push(recordFor(nodes[filler].turnId, "z".repeat(noteLength)));
      filler += 1;
      continue;
    }
    // Fine-tune: shrink the last filler note so the headroom lands exactly on
    // the target. The last note is long enough because the coarse steps use
    // 500-character notes.
    const last = annotations[annotations.length - 1];
    const shrink = headroom - targetHeadroom;
    assert.ok(last.feedback.note.length > shrink, "the last filler note can shrink");
    last.feedback.note = last.feedback.note.slice(0, last.feedback.note.length - shrink);
    break;
  }
  assert.equal(max - length(), targetHeadroom, "headroom lands on the target");
  data.turnAnnotations = annotations;
  return { data, record, annotations };
}

async function seedRawProgress(host, campaignId, data, record) {
  await host.documents.store.update({
    id: progressIdFor(campaignId),
    packageId: "tavola",
    expectedRevision: record.revision,
    name: record.name,
    description: record.description,
    data,
    updatedAt: record.updatedAt,
  });
}

test("speaker labels off with a valid Narrator connection makes zero speaker calls", async (t) => {
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { chat: speakerChatAnswering() },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  // The campaign keeps speakerConnectionId null while the Narrator connection
  // is valid, so neither the post-commit hook nor explicit routes call out.
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-off-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  const status = await getLabels(host, campaignId, act.turnId);
  assert.equal(status.turnId, act.turnId);
  assert.equal(status.labels.status, "off");
  const ensure = await ensureLabels(host, campaignId, act.turnId);
  assert.equal(ensure.status, 200);
  assert.equal(ensure.body.labels.status, "off");
  assert.equal(speakerCalls(host).length, 0);
  assert.equal(storedSpeaker(host, campaignId, act.turnId), undefined);
});

test("zero-quote Turns derive ready with no call and no speaker write", async (t) => {
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: PLAIN_ACT }) },
    "conn-spk": { chat: speakerChatAnswering() },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-plain-act", opened.requestId, {
    kind: "do",
    text: "Wave at the ferryman.",
  });
  await enableSpeaker(host, campaignId);
  const before = storedAnnotations(host, campaignId);
  const ensure = await ensureLabels(host, campaignId, act.turnId);
  assert.equal(ensure.status, 200);
  assert.deepEqual(ensure.body.labels, {
    status: "ready",
    quotes: [],
    reason: null,
    failureCode: null,
    retryAvailable: false,
    busy: false,
  });
  assert.equal(speakerCalls(host).length, 0);
  assert.deepEqual(storedAnnotations(host, campaignId), before);
  const status = await getLabels(host, campaignId, act.turnId);
  assert.equal(status.labels.status, "ready");
  assert.deepEqual(status.labels.quotes, []);
});

test("ensure dedupes to one call, stores ready rows, and sends the production message shape", async (t) => {
  const hold = deferred();
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": {
      chat: (messages) => {
        if (callKindOf(messages) !== "speaker")
          return speakerChatAnswering({ 1: "npc:1", 2: "you" })(messages);
        return hold.promise;
      },
    },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-dedupe-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  await enableSpeaker(host, campaignId);
  const first = await ensureLabels(host, campaignId, act.turnId);
  assert.equal(first.status, 200);
  assert.equal(first.body.labels.status, "pending");
  // A concurrent ensure for the same Turn dedupes onto the in-flight slot.
  const second = await ensureLabels(host, campaignId, act.turnId);
  assert.equal(second.status, 200);
  assert.equal(second.body.labels.status, "pending");
  assert.equal(speakerCalls(host).length, 1);
  hold.resolve(
    speakerChatAnswering({ 1: "npc:1", 2: "you" })([
      { role: "user", content: '\u27E6q1\u27E7"Steady now." and \u27E6q2\u27E7"Always."' },
    ]),
  );
  const ready = await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "ready", "ready");
  assert.deepEqual(ready.labels.quotes, [
    { q: 1, speaker: "npc:1" },
    { q: 2, speaker: "you" },
  ]);
  assert.equal(speakerCalls(host).length, 1);
  // The stored part keeps canonical rows with model origins.
  const stored = storedSpeaker(host, campaignId, act.turnId);
  assert.equal(stored.status, "ready");
  assert.equal(stored.failureCode, null);
  assert.deepEqual(
    stored.quotes.map((row) => [row.q, row.speaker, row.origin]),
    [
      [1, "npc:1", "model"],
      [2, "you", "model"],
    ],
  );
  // The request uses the production system text, one user message with all
  // markers, and the 1,024 output cap.
  const call = speakerCalls(host)[0];
  assert.equal(call.messages.length, 2);
  assert.equal(call.messages[0].role, "system");
  assert.equal(call.messages[0].content, SPEAKER_SYSTEM_TEXT);
  assert.equal(call.messages[1].role, "user");
  assert.ok(call.messages[1].content.includes("\u27E6q1\u27E7"));
  assert.ok(call.messages[1].content.includes("\u27E6q2\u27E7"));
  assert.ok(call.messages[1].content.includes("npc:1 = Ferryman"));
  assert.equal(call.maxTokens, 1024);
  // A later ensure is idempotent and makes no new call.
  const again = await ensureLabels(host, campaignId, act.turnId);
  assert.equal(again.body.labels.status, "ready");
  assert.equal(speakerCalls(host).length, 1);
});

test("a busy slot on another Turn returns idle with busy and recovers later", async (t) => {
  const hold = deferred();
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": {
      chat: (messages) => {
        if (callKindOf(messages) !== "speaker") return speakerChatAnswering({ 1: "npc:1" })(messages);
        return hold.promise;
      },
    },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const actA = await commitAct(host, campaignId, "req-busy-a", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  const actB = await commitAct(host, campaignId, "req-busy-b", actA.requestId, {
    kind: "do",
    text: "Ask about the river.",
  });
  await enableSpeaker(host, campaignId);
  const first = await ensureLabels(host, campaignId, actA.turnId);
  assert.equal(first.body.labels.status, "pending");
  // Ensure for a different Turn while the slot is busy: idle + busy, no queue.
  const busy = await ensureLabels(host, campaignId, actB.turnId);
  assert.equal(busy.status, 200);
  assert.equal(busy.body.labels.status, "idle");
  assert.equal(busy.body.labels.busy, true);
  assert.equal(speakerCalls(host).length, 1);
  // Release the held reply; the first Turn completes and a later ensure for
  // the second Turn runs without any waiting queue.
  hold.resolve(
    speakerChatAnswering({ 1: "npc:1", 2: "you" })([
      { role: "user", content: '\u27E6q1\u27E7"Steady now." and \u27E6q2\u27E7"Always."' },
    ]),
  );
  await waitForLabels(host, campaignId, actA.turnId, (l) => l.status === "ready", "A ready");
  const later = await ensureLabels(host, campaignId, actB.turnId);
  assert.equal(later.body.labels.status, "pending");
  await waitForLabels(host, campaignId, actB.turnId, (l) => l.status === "ready", "B ready");
  assert.equal(speakerCalls(host).length, 2);
});

test("a held speaker reply never blocks commit and late labels preserve feedback byte-for-byte", async (t) => {
  const hold = deferred();
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { chat: () => hold.promise },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  await enableSpeaker(host, campaignId);
  // The post-commit hook starts the label call; the held reply must not block
  // the Turn job from committing.
  const act = await commitAct(host, campaignId, "req-held-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  const pending = await getLabels(host, campaignId, act.turnId);
  assert.equal(pending.labels.status, "pending");
  assert.equal(speakerCalls(host).length, 1);
  // The Turn body is readable while the label call is unresolved.
  const turn = await host.invoke("GET", `/campaigns/${campaignId}/turns/${act.turnId}`);
  assert.equal(turn.status, 200);
  assert.equal(turn.body.turn.prose, QUOTED_ACT);
  // Feedback lands while labels are pending and must survive the speaker write.
  const feedbackBase = `/campaigns/${campaignId}/turns/${act.turnId}/feedback`;
  const feedback = await host.invoke("PATCH", feedbackBase, {
    rating: "up",
    note: "Keep this note.",
    expectedFeedbackRevision: null,
  });
  assert.equal(feedback.status, 200);
  hold.resolve(
    speakerChatAnswering({ 1: "npc:1", 2: "you" })([
      { role: "user", content: '\u27E6q1\u27E7"Steady now." and \u27E6q2\u27E7"Always."' },
    ]),
  );
  await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "ready", "ready");
  const annotations = storedAnnotations(host, campaignId);
  const record = annotations.find((entry) => entry.turnId === act.turnId);
  assert.deepEqual(record.feedback, { rating: "up", note: "Keep this note.", feedbackRevision: 1 });
  assert.equal(record.speaker.status, "ready");
  assert.equal(speakerCalls(host).length, 1);
});

test("GET status never starts model work", async (t) => {
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { chat: speakerChatAnswering() },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-get-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  await enableSpeaker(host, campaignId);
  for (let index = 0; index < 5; index += 1) {
    const status = await getLabels(host, campaignId, act.turnId);
    assert.equal(status.labels.status, "idle");
  }
  assert.equal(speakerCalls(host).length, 0);
});

test("unsupported quote layout derives an explanation with no call and no retry", async (t) => {
  const host = await createHost(t, {
    "conn-1": {
      chat: storyChat({ opening: QUOTED_OPENING, act: 'The ferryman says "Steady now.\u201D and poles on.' }),
    },
    "conn-spk": { chat: speakerChatAnswering() },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-unsup-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  await enableSpeaker(host, campaignId);
  const status = await getLabels(host, campaignId, act.turnId);
  assert.equal(status.labels.status, "idle");
  assert.equal(status.labels.reason, "unsupported_quotes");
  assert.equal(status.labels.retryAvailable, false);
  const ensure = await ensureLabels(host, campaignId, act.turnId);
  assert.equal(ensure.body.labels.reason, "unsupported_quotes");
  assert.equal(speakerCalls(host).length, 0);
  assert.equal(storedSpeaker(host, campaignId, act.turnId), undefined);
});

test("invalid_response persists and only an explicit retry starts a new attempt", async (t) => {
  let broken = true;
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": {
      chat: (messages) =>
        broken
          ? { content: "this is not a valid label reply", finishReason: "stop" }
          : speakerChatAnswering({ 1: "npc:1", 2: "you" })(messages),
    },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-invalid-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  await enableSpeaker(host, campaignId);
  await ensureLabels(host, campaignId, act.turnId);
  const failed = await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "failed", "failed");
  assert.equal(failed.labels.failureCode, "invalid_response");
  assert.equal(failed.labels.retryAvailable, true);
  const stored = storedSpeaker(host, campaignId, act.turnId);
  assert.equal(stored.status, "failed");
  assert.equal(stored.failureCode, "invalid_response");
  assert.deepEqual(stored.quotes, []);
  assert.equal(speakerCalls(host).length, 1);
  // Reload and plain ensure do not auto-retry a persisted failure.
  const status = await getLabels(host, campaignId, act.turnId);
  assert.equal(status.labels.status, "failed");
  const plain = await ensureLabels(host, campaignId, act.turnId);
  assert.equal(plain.body.labels.status, "failed");
  assert.equal(speakerCalls(host).length, 1);
  // An explicit retry starts exactly one new attempt and can recover.
  broken = false;
  const retry = await ensureLabels(host, campaignId, act.turnId, { retry: true });
  assert.equal(retry.body.labels.status, "pending");
  await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "ready", "recovered");
  assert.equal(speakerCalls(host).length, 2);
  const recovered = storedSpeaker(host, campaignId, act.turnId);
  assert.equal(recovered.status, "ready");
});

test("local pre-fit overflow persists prompt_capacity with zero provider calls", async (t) => {
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    // A tiny context makes the local deterministic budget refuse the prompt.
    "conn-spk": { maxContext: 1024, chat: speakerChatAnswering() },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-cap-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  await enableSpeaker(host, campaignId);
  const fitContextBefore = host.models.calls.fitContext;
  await ensureLabels(host, campaignId, act.turnId);
  const failed = await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "failed", "failed");
  assert.equal(failed.labels.failureCode, "prompt_capacity");
  assert.equal(speakerCalls(host).length, 0);
  // The local fit refuses before the host gate, so fitContext never runs for
  // the speaker connection either.
  assert.equal(host.models.calls.fitContext, fitContextBefore);
  const stored = storedSpeaker(host, campaignId, act.turnId);
  assert.equal(stored.status, "failed");
  assert.equal(stored.failureCode, "prompt_capacity");
});

test("host fitContext refusal persists prompt_capacity with zero provider calls", async (t) => {
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": {
      fit: (messages, options) => ({
        messages,
        maxTokens: options.maxTokens,
        estimatedTokensBefore: 100000,
        estimatedTokensAfter: 100000,
        trimmed: true,
      }),
      chat: speakerChatAnswering(),
    },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-hostfit-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  await enableSpeaker(host, campaignId);
  await ensureLabels(host, campaignId, act.turnId);
  const failed = await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "failed", "failed");
  assert.equal(failed.labels.failureCode, "prompt_capacity");
  // The host gate refused before the provider call.
  assert.equal(speakerCalls(host).length, 0);
  const stored = storedSpeaker(host, campaignId, act.turnId);
  assert.equal(stored.failureCode, "prompt_capacity");
});

test("provider errors stay in memory and a later ensure recovers without cleanup", async (t) => {
  let fail = true;
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": {
      chat: (messages) => {
        if (fail) throw new Error("provider down");
        return speakerChatAnswering({ 1: "npc:1", 2: "you" })(messages);
      },
    },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-prov-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  await enableSpeaker(host, campaignId);
  await ensureLabels(host, campaignId, act.turnId);
  const failed = await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "failed", "failed");
  assert.equal(failed.labels.reason, "transient");
  assert.equal(failed.labels.failureCode, null);
  // Nothing persisted: a later display can recover without a durable Retry.
  assert.equal(storedSpeaker(host, campaignId, act.turnId), undefined);
  fail = false;
  const retry = await ensureLabels(host, campaignId, act.turnId);
  assert.equal(retry.body.labels.status, "pending");
  await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "ready", "ready");
  assert.equal(speakerCalls(host).length, 2);
});

test("connection unavailable stays in memory with zero calls", async (t) => {
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { resolveError: "missing connection" },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-unavail-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  await enableSpeaker(host, campaignId);
  await ensureLabels(host, campaignId, act.turnId);
  const failed = await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "failed", "failed");
  assert.equal(failed.labels.reason, "transient");
  assert.equal(speakerCalls(host).length, 0);
  assert.equal(storedSpeaker(host, campaignId, act.turnId), undefined);
});

test("model call timeout stays in memory and never persists", async (t) => {
  const host = await createHost(
    t,
    {
      "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
      // The delay respects the abort signal, so the timeout abort propagates.
      "conn-spk": { delayMs: 5000, chat: speakerChatAnswering() },
    },
    { speakerModelTimeoutMs: 50 },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-timeout-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  await enableSpeaker(host, campaignId);
  await ensureLabels(host, campaignId, act.turnId);
  const failed = await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "failed", "failed");
  assert.equal(failed.labels.reason, "transient");
  assert.equal(failed.labels.failureCode, null);
  assert.equal(storedSpeaker(host, campaignId, act.turnId), undefined);
});

test("Off mid-call aborts and discards the late result", async (t) => {
  const hold = deferred();
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { chat: () => hold.promise },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-offmid-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  await enableSpeaker(host, campaignId);
  const ensure = await ensureLabels(host, campaignId, act.turnId);
  assert.equal(ensure.body.labels.status, "pending");
  await patchCampaign(host, campaignId, { speakerConnectionId: null });
  hold.resolve(
    speakerChatAnswering({ 1: "npc:1", 2: "you" })([
      { role: "user", content: '\u27E6q1\u27E7"Steady now." and \u27E6q2\u27E7"Always."' },
    ]),
  );
  // Give the discarded attempt time to settle.
  await new Promise((resolve) => setTimeout(resolve, 50));
  const status = await getLabels(host, campaignId, act.turnId);
  assert.equal(status.labels.status, "off");
  assert.equal(storedSpeaker(host, campaignId, act.turnId), undefined);
  assert.equal(speakerCalls(host).length, 1);
  // The provider signal was actually aborted, not merely discarded later.
  assert.equal(speakerCalls(host)[0].signal.aborted, true);
});

test("connection change mid-call discards the old connection's late result", async (t) => {
  const hold = deferred();
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { chat: () => hold.promise },
    "conn-spk-2": { chat: speakerChatAnswering({ 1: "npc:1", 2: "you" }) },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-connchange-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  await enableSpeaker(host, campaignId, "conn-spk");
  const ensure = await ensureLabels(host, campaignId, act.turnId);
  assert.equal(ensure.body.labels.status, "pending");
  await patchCampaign(host, campaignId, { speakerConnectionId: "conn-spk-2" });
  hold.resolve(
    speakerChatAnswering({ 1: "npc:1", 2: "you" })([
      { role: "user", content: '\u27E6q1\u27E7"Steady now." and \u27E6q2\u27E7"Always."' },
    ]),
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  // The stale result from the old connection was discarded.
  assert.equal(storedSpeaker(host, campaignId, act.turnId), undefined);
  // The new connection can label the same Turn.
  const ensure2 = await ensureLabels(host, campaignId, act.turnId);
  assert.equal(ensure2.body.labels.status, "pending");
  await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "ready", "ready");
  assert.equal(speakerCalls(host, "conn-spk").length, 1);
  assert.equal(speakerCalls(host, "conn-spk-2").length, 1);
  // The old connection's provider signal was actually aborted; the new
  // connection's call ran on a live signal.
  assert.equal(speakerCalls(host, "conn-spk")[0].signal.aborted, true);
  assert.equal(speakerCalls(host, "conn-spk-2")[0].signal.aborted, false);
});

test("dispose aborts in-flight work and discards late results", async (t) => {
  const hold = deferred();
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { chat: () => hold.promise },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-dispose-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  await enableSpeaker(host, campaignId);
  const ensure = await ensureLabels(host, campaignId, act.turnId);
  assert.equal(ensure.body.labels.status, "pending");
  host.service.dispose();
  hold.resolve(
    speakerChatAnswering({ 1: "npc:1", 2: "you" })([
      { role: "user", content: '\u27E6q1\u27E7"Steady now." and \u27E6q2\u27E7"Always."' },
    ]),
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(storedSpeaker(host, campaignId, act.turnId), undefined);
  assert.equal(speakerCalls(host).length, 1);
  // Dispose actually aborted the provider signal.
  assert.equal(speakerCalls(host)[0].signal.aborted, true);
});

test("post-commit scheduling labels a committed Turn without an explicit ensure", async (t) => {
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { chat: speakerChatAnswering({ 1: "npc:1", 2: "you" }) },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  await enableSpeaker(host, campaignId);
  const act = await commitAct(host, campaignId, "req-hook-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  // No explicit ensure: the post-commit hook scheduled the work.
  const ready = await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "ready", "ready");
  assert.deepEqual(ready.labels.quotes, [
    { q: 1, speaker: "npc:1" },
    { q: 2, speaker: "you" },
  ]);
  assert.equal(speakerCalls(host).length, 1);
});

test("correction changes only the targeted quote with zero model calls and no Turn edit", async (t) => {
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { chat: speakerChatAnswering({ 1: "npc:1", 2: "you" }) },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-correct-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  await enableSpeaker(host, campaignId);
  await ensureLabels(host, campaignId, act.turnId);
  await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "ready", "ready");
  const turnBefore = structuredClone(host.documents.peek(act.turnId).data);
  const callsBefore = speakerCalls(host).length;
  const corrected = await host.invoke("PATCH", labelsPath(campaignId, act.turnId), {
    q: 1,
    speaker: "unknown",
  });
  assert.equal(corrected.status, 200, JSON.stringify(corrected.body));
  assert.deepEqual(corrected.body.labels.quotes, [
    { q: 1, speaker: "unknown" },
    { q: 2, speaker: "you" },
  ]);
  assert.equal(speakerCalls(host).length, callsBefore);
  // The Turn document is untouched.
  assert.deepEqual(host.documents.peek(act.turnId).data, turnBefore);
  const stored = storedSpeaker(host, campaignId, act.turnId);
  assert.deepEqual(
    stored.quotes.map((row) => [row.q, row.speaker, row.origin]),
    [
      [1, "unknown", "player"],
      [2, "you", "model"],
    ],
  );
  // Correcting to You, Not sure, and Not spoken all work.
  for (const speaker of ["you", "unknown", "narration"]) {
    const response = await host.invoke("PATCH", labelsPath(campaignId, act.turnId), { q: 2, speaker });
    assert.equal(response.status, 200, speaker);
    assert.equal(response.body.labels.quotes[1].speaker, speaker);
  }
  assert.equal(speakerCalls(host).length, callsBefore);
});

test("correction validates bodies, quote range, and speaker choices", async (t) => {
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { chat: speakerChatAnswering({ 1: "npc:1", 2: "you" }) },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-correctval-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  const base = labelsPath(campaignId, act.turnId);
  // Body shape failures.
  assert.equal((await host.invoke("PATCH", base, { q: "1", speaker: "you" })).status, 400);
  assert.equal((await host.invoke("PATCH", base, { q: 1 })).status, 400);
  assert.equal((await host.invoke("PATCH", base, { q: 1, speaker: "you", extra: true })).status, 400);
  assert.equal((await host.invoke("PATCH", base, { speaker: "you" })).status, 400);
  // Unknown Turn and foreign Turn.
  assert.equal(
    (
      await host.invoke("PATCH", labelsPath(campaignId, "tavola:turn:00000000-0000-4000-8000-000000000099"), {
        q: 1,
        speaker: "you",
      })
    ).status,
    404,
  );
  const other = await createCampaign(host);
  assert.equal(
    (await host.invoke("PATCH", labelsPath(other.campaign.id, act.turnId), { q: 1, speaker: "you" })).status,
    404,
  );
  // No ready labels yet: conflict, and no model call is made by correcting.
  await enableSpeaker(host, campaignId);
  const notReady = await host.invoke("PATCH", base, { q: 1, speaker: "you" });
  assert.equal(notReady.status, 409);
  assert.equal(notReady.body.error, ROUTE_ERROR_CODES.conflict);
  assert.equal(speakerCalls(host).length, 0);
  // Generate ready labels, then range and choice validation.
  await ensureLabels(host, campaignId, act.turnId);
  await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "ready", "ready");
  assert.equal((await host.invoke("PATCH", base, { q: 0, speaker: "you" })).status, 400);
  assert.equal((await host.invoke("PATCH", base, { q: 3, speaker: "you" })).status, 400);
  assert.equal((await host.invoke("PATCH", base, { q: 1, speaker: "npc:9" })).status, 400);
  assert.equal((await host.invoke("PATCH", base, { q: 1, speaker: "Ferryman" })).status, 400);
  assert.equal((await host.invoke("PATCH", base, { q: 1, speaker: "?" })).status, 400);
  // Ensure body validation.
  assert.equal((await ensureLabels(host, campaignId, act.turnId, { retry: "yes" })).status, 400);
  assert.equal((await ensureLabels(host, campaignId, act.turnId, { extra: 1 })).status, 400);
  assert.equal((await host.invoke("GET", labelsPath(campaignId, "not-a-turn"))).status, 400);
});

test("correction CAS retries reapply to fresh rows so different-q edits merge", async (t) => {
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { chat: speakerChatAnswering({ 1: "npc:1", 2: "you" }) },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-cas-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  await enableSpeaker(host, campaignId);
  await ensureLabels(host, campaignId, act.turnId);
  await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "ready", "ready");
  const progressId = progressIdFor(campaignId);
  let racesRemaining = 1;
  host.documents.hooks.beforeUpdate = async (input) => {
    if (input.id !== progressId || racesRemaining <= 0) return;
    racesRemaining -= 1;
    // A concurrent correction to a different quote lands between our read and
    // our write, bumping the revision.
    const record = host.documents.records.get(`tavola\u0000${progressId}`);
    const data = structuredClone(record.data);
    const entry = data.turnAnnotations.find((a) => a.turnId === act.turnId);
    entry.speaker.quotes = entry.speaker.quotes.map((row) =>
      row.q === 2 ? { q: 2, speaker: "narration", origin: "player" } : row,
    );
    record.data = data;
    record.revision += 1;
  };
  const corrected = await host.invoke("PATCH", labelsPath(campaignId, act.turnId), {
    q: 1,
    speaker: "unknown",
  });
  assert.equal(corrected.status, 200, JSON.stringify(corrected.body));
  const stored = storedSpeaker(host, campaignId, act.turnId);
  assert.deepEqual(
    stored.quotes.map((row) => [row.q, row.speaker, row.origin]),
    [
      [1, "unknown", "player"],
      [2, "narration", "player"],
    ],
  );
  // Same-quote writes are last writer wins.
  await host.invoke("PATCH", labelsPath(campaignId, act.turnId), { q: 1, speaker: "you" });
  const last = await host.invoke("PATCH", labelsPath(campaignId, act.turnId), { q: 1, speaker: "narration" });
  assert.equal(last.status, 200);
  assert.equal(storedSpeaker(host, campaignId, act.turnId).quotes[0].speaker, "narration");
});

test("spoiler masking hides knownToPlayer false attributions before the client sees them", async (t) => {
  const host = await createHost(t, {
    "conn-1": {
      chat: scriptedChat({
        decision: () => decisionReply(null),
        narrator: (() => {
          let count = 0;
          return () => {
            count += 1;
            return proseReply(
              count === 1 ? QUOTED_OPENING : 'The stranger says "You should not be here." and steps closer.',
            );
          };
        })(),
        records: (() => {
          let count = 0;
          return () => {
            count += 1;
            if (count === 1) return openingRecordsReply();
            return recordsReply({
              npcs: [
                {
                  op: "create",
                  ref: "new:npc:0",
                  name: "Stranger",
                  knownToPlayer: false,
                  role: "Watching",
                },
              ],
            });
          };
        })(),
      }),
    },
    // The model attributes the quote to the hidden NPC, which is a candidate
    // because its name appears in the prose.
    "conn-spk": { chat: speakerChatAnswering({ 1: "npc:2" }) },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-spoiler-act", opened.requestId, {
    kind: "do",
    text: "Face the stranger.",
  });
  await enableSpeaker(host, campaignId);
  await ensureLabels(host, campaignId, act.turnId);
  const ready = await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "ready", "ready");
  // The public DTO masks the hidden NPC attribution to unknown.
  assert.deepEqual(ready.labels.quotes, [{ q: 1, speaker: "unknown" }]);
  // The stored row keeps the real id for later re-enable and correction.
  const stored = storedSpeaker(host, campaignId, act.turnId);
  assert.equal(stored.quotes[0].speaker, "npc:2");
  // The hidden NPC is not assignable through a crafted correction request.
  const hidden = await host.invoke("PATCH", labelsPath(campaignId, act.turnId), {
    q: 1,
    speaker: "npc:2",
  });
  assert.equal(hidden.status, 400);
});

test("annotations capacity prechecks the cap, skips writes, and refuses over-cap corrections", async (t) => {
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { chat: speakerChatAnswering({ 1: "npc:1", 2: "you" }) },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  await enableSpeaker(host, campaignId);

  // Already at the cap: ensure refuses paid work up front. No slot is
  // claimed, no model call runs, nothing persists, and no Retry is offered.
  const filled = fillAnnotationsToBound(host, campaignId, [], 0);
  await seedRawProgress(host, campaignId, filled.data, filled.record);
  const before = storedAnnotations(host, campaignId);
  const refused = await ensureLabels(host, campaignId, opened.turnId);
  assert.equal(refused.status, 200);
  assert.equal(refused.body.labels.status, "failed");
  assert.equal(refused.body.labels.reason, "annotations_full");
  assert.equal(refused.body.labels.retryAvailable, false);
  assert.equal(refused.body.labels.failureCode, null);
  assert.equal(speakerCalls(host).length, 0);
  assert.deepEqual(storedAnnotations(host, campaignId), before);
  const full = await getLabels(host, campaignId, opened.turnId);
  assert.equal(full.labels.status, "failed");
  assert.equal(full.labels.reason, "annotations_full");
  assert.equal(full.labels.retryAvailable, false);
  assert.deepEqual(storedAnnotations(host, campaignId), before);

  // Under the cap but too tight for the new part: the model call runs and
  // the storage write is skipped without eviction or persistence.
  const tight = fillAnnotationsToBound(host, campaignId, [], 64);
  await seedRawProgress(host, campaignId, tight.data, tight.record);
  const beforeTight = storedAnnotations(host, campaignId);
  await ensureLabels(host, campaignId, opened.turnId);
  const skipped = await waitForLabels(
    host,
    campaignId,
    opened.turnId,
    (l) => l.status === "failed" && l.reason === "annotations_full",
    "annotations_full",
  );
  assert.equal(skipped.labels.retryAvailable, false);
  assert.equal(speakerCalls(host).length, 1);
  assert.deepEqual(storedAnnotations(host, campaignId), beforeTight);

  // After the player shrinks notes, a later display can ensure again.
  const shrunk = fillAnnotationsToBound(host, campaignId, [], 4000);
  await seedRawProgress(host, campaignId, shrunk.data, shrunk.record);
  const recovered = await ensureLabels(host, campaignId, opened.turnId);
  assert.equal(recovered.body.labels.status, "pending");
  const ready = await waitForLabels(host, campaignId, opened.turnId, (l) => l.status === "ready", "ready");
  assert.deepEqual(ready.labels.quotes, [
    { q: 1, speaker: "npc:1" },
    { q: 2, speaker: "you" },
  ]);
  assert.equal(speakerCalls(host).length, 2);

  // Correction over the bound: seed a ready part that matches the opening
  // prose scan, refill to the bound, and correct.
  const host2 = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { chat: speakerChatAnswering({ 1: "npc:1", 2: "you" }) },
  });
  const created2 = await createCampaign(host2);
  const campaignId2 = created2.campaign.id;
  const opened2 = await openCampaign(host2, campaignId2);
  await enableSpeaker(host2, campaignId2);
  await ensureLabels(host2, campaignId2, opened2.turnId);
  await waitForLabels(host2, campaignId2, opened2.turnId, (l) => l.status === "ready", "ready");
  const readyAnnotations = storedAnnotations(host2, campaignId2);
  const filled2 = fillAnnotationsToBound(host2, campaignId2, readyAnnotations, 0);
  await seedRawProgress(host2, campaignId2, filled2.data, filled2.record);
  // Valid stored ready labels stay readable at the cap.
  const atCap = await getLabels(host2, campaignId2, opened2.turnId);
  assert.equal(atCap.labels.status, "ready");
  assert.deepEqual(atCap.labels.quotes, [
    { q: 1, speaker: "npc:1" },
    { q: 2, speaker: "you" },
  ]);
  const beforeCorrect = storedAnnotations(host2, campaignId2);
  const over = await host2.invoke("PATCH", labelsPath(campaignId2, opened2.turnId), {
    q: 1,
    speaker: "narration",
  });
  assert.equal(over.status, 409);
  assert.equal(over.body.error, ROUTE_ERROR_CODES.annotationsFull);
  assert.deepEqual(storedAnnotations(host2, campaignId2), beforeCorrect);
});

test("annotations_full transient wins over a stored failure so status never re-offers a useless Retry", async (t) => {
  // Attempt 1 persists invalid_response. Attempt 2 is held open, then its
  // valid reply cannot fit the shared bound. Attempt 3 recovers after the
  // player shrinks notes.
  let attempt = 0;
  const hold = deferred();
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": {
      chat: (messages) => {
        attempt += 1;
        if (attempt === 1) return { content: "this is not a label line", finishReason: "stop" };
        if (attempt === 2) return hold.promise;
        return speakerChatAnswering({ 1: "npc:1", 2: "you" })(messages);
      },
    },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  await enableSpeaker(host, campaignId);

  // The first attempt persists a deterministic failure with Retry available.
  await ensureLabels(host, campaignId, opened.turnId);
  const failed = await waitForLabels(
    host,
    campaignId,
    opened.turnId,
    (l) => l.status === "failed" && l.failureCode === "invalid_response",
    "invalid_response",
  );
  assert.equal(failed.labels.retryAvailable, true);
  assert.equal(speakerCalls(host).length, 1);

  // Fill the shared bound so the retry's ready write cannot fit, but the
  // precheck still lets the attempt run (headroom is under the cap).
  const tight = fillAnnotationsToBound(host, campaignId, storedAnnotations(host, campaignId), 64);
  await seedRawProgress(host, campaignId, tight.data, tight.record);

  // The explicit retry starts one attempt. While it is in flight, status
  // reports pending first, ahead of the stored failure.
  const retry = await ensureLabels(host, campaignId, opened.turnId, { retry: true });
  assert.equal(retry.status, 200);
  assert.equal(retry.body.labels.status, "pending");
  const duringAttempt = await getLabels(host, campaignId, opened.turnId);
  assert.equal(duringAttempt.labels.status, "pending");
  assert.equal(speakerCalls(host).length, 2);

  // The held reply lands valid, but the storage write is skipped at the bound.
  hold.resolve(
    speakerChatAnswering({ 1: "npc:1", 2: "you" })([
      { role: "user", content: '\u27E6q1\u27E7"All aboard," and \u27E6q2\u27E7"The river is high."' },
    ]),
  );
  const full = await waitForLabels(
    host,
    campaignId,
    opened.turnId,
    (l) => l.status === "failed" && l.reason === "annotations_full",
    "annotations_full",
  );
  assert.equal(full.labels.retryAvailable, false);
  assert.equal(full.labels.failureCode, null);

  // Status keeps reporting annotations_full with no Retry instead of
  // re-offering the stored failure's Retry, and the stored part is untouched.
  const status = await getLabels(host, campaignId, opened.turnId);
  assert.equal(status.labels.status, "failed");
  assert.equal(status.labels.reason, "annotations_full");
  assert.equal(status.labels.retryAvailable, false);
  const stored = storedSpeaker(host, campaignId, opened.turnId);
  assert.equal(stored?.status, "failed");
  assert.equal(stored?.failureCode, "invalid_response");

  // A plain ensure returns the same annotations_full view and starts no work.
  const plain = await ensureLabels(host, campaignId, opened.turnId);
  assert.equal(plain.body.labels.status, "failed");
  assert.equal(plain.body.labels.reason, "annotations_full");
  assert.equal(plain.body.labels.retryAvailable, false);
  assert.equal(speakerCalls(host).length, 2);

  // After the player shrinks notes, an explicit retry recovers and valid
  // ready labels win over every earlier state. Seeding only the real Turn
  // record drops every filler note, which frees the bound.
  const current = host.documents.peek(progressIdFor(campaignId));
  const realRecords = current.data.turnAnnotations.filter((entry) => entry.turnId === opened.turnId);
  const shrunkData = { ...structuredClone(current.data), turnAnnotations: realRecords };
  await seedRawProgress(host, campaignId, shrunkData, current);
  const recovered = await ensureLabels(host, campaignId, opened.turnId, { retry: true });
  assert.equal(recovered.body.labels.status, "pending");
  const ready = await waitForLabels(host, campaignId, opened.turnId, (l) => l.status === "ready", "ready");
  assert.deepEqual(ready.labels.quotes, [
    { q: 1, speaker: "npc:1" },
    { q: 2, speaker: "you" },
  ]);
  assert.equal(speakerCalls(host).length, 3);
  const finalStatus = await getLabels(host, campaignId, opened.turnId);
  assert.equal(finalStatus.labels.status, "ready");
});

test("feedback notes never enter the speaker request", async (t) => {
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { chat: speakerChatAnswering({ 1: "npc:1", 2: "you" }) },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-sentinel-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  const sentinel = "SENTINEL-NOTE-7f3a";
  const feedback = await host.invoke("PATCH", `/campaigns/${campaignId}/turns/${act.turnId}/feedback`, {
    rating: "down",
    note: sentinel,
    expectedFeedbackRevision: null,
  });
  assert.equal(feedback.status, 200);
  await enableSpeaker(host, campaignId);
  await ensureLabels(host, campaignId, act.turnId);
  await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "ready", "ready");
  const calls = speakerCalls(host);
  assert.equal(calls.length, 1);
  for (const message of calls[0].messages) {
    assert.equal(message.content.includes(sentinel), false);
    assert.equal(message.content.includes("SENTINEL"), false);
  }
  // The stored feedback survives the speaker write byte-for-byte.
  const record = storedAnnotations(host, campaignId).find((entry) => entry.turnId === act.turnId);
  assert.deepEqual(record.feedback, { rating: "down", note: sentinel, feedbackRevision: 1 });
});

test("backup import refuses ready speaker rows that mismatch the Turn scan", async (t) => {
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { chat: speakerChatAnswering() },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const exported = await host.invoke("GET", `/campaigns/${campaignId}/backup`);
  assert.equal(exported.status, 200);
  const envelope = structuredClone(exported.body);
  // A ready row claiming q1 on the quote-free... quoted opening but with an
  // NPC id that does not exist in that Turn's stateAfter.
  envelope.progress.turnAnnotations = [
    {
      turnId: envelope.progress.nodes[0].turnId,
      speaker: {
        status: "ready",
        quotes: [
          { q: 1, speaker: "npc:1", origin: "model" },
          { q: 2, speaker: "npc:77", origin: "model" },
        ],
        failureCode: null,
        updatedAt: "2026-12-15T00:00:00.000Z",
      },
    },
  ];
  const target = await createHost(t, { "conn-1": {} });
  const imported = await target.invoke("POST", "/campaigns/import", envelope);
  assert.equal(imported.status, 400);
  assert.equal(imported.body.error, ROUTE_ERROR_CODES.invalidBackup);
  const issues = JSON.stringify(imported.body);
  assert.ok(issues.includes("backup.annotation_speaker"), issues);
  // Zero writes: the target host stores no campaign.
  const list = await target.invoke("GET", "/campaigns");
  assert.deepEqual(list.body, { campaigns: [] });
});

test("retry on a stored failure reports pending while the new attempt is in flight", async (t) => {
  const hold = deferred();
  let broken = true;
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": {
      chat: (messages) =>
        broken ? { content: "this is not a valid label reply", finishReason: "stop" } : hold.promise,
    },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-retry-pending-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  await enableSpeaker(host, campaignId);
  await ensureLabels(host, campaignId, act.turnId);
  await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "failed", "failed");
  assert.equal(storedSpeaker(host, campaignId, act.turnId).failureCode, "invalid_response");

  // Explicit retry starts a new attempt; the old stored failure must not stop
  // bounded polling while that attempt is in flight.
  broken = false;
  const retry = await ensureLabels(host, campaignId, act.turnId, { retry: true });
  assert.equal(retry.status, 200);
  assert.equal(retry.body.labels.status, "pending");
  const during = await getLabels(host, campaignId, act.turnId);
  assert.equal(during.labels.status, "pending");
  const plainDuring = await ensureLabels(host, campaignId, act.turnId);
  assert.equal(plainDuring.body.labels.status, "pending");
  assert.equal(speakerCalls(host).length, 2);

  hold.resolve(
    speakerChatAnswering({ 1: "npc:1", 2: "you" })([
      { role: "user", content: '\u27E6q1\u27E7"Steady now." and \u27E6q2\u27E7"Always."' },
    ]),
  );
  const ready = await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "ready", "ready");
  assert.deepEqual(ready.labels.quotes, [
    { q: 1, speaker: "npc:1" },
    { q: 2, speaker: "you" },
  ]);
  assert.equal(speakerCalls(host).length, 2);
});

test("re-run of a stale ready part reports pending during the attempt and ready after", async (t) => {
  const hold = deferred();
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { chat: () => hold.promise },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-stale-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  await enableSpeaker(host, campaignId);
  // Seed a structurally valid but stale ready part: one row while the prose
  // scans two spans, so coverage no longer matches.
  const progressId = progressIdFor(campaignId);
  const record = host.documents.peek(progressId);
  const data = structuredClone(record.data);
  data.turnAnnotations = [
    {
      turnId: act.turnId,
      speaker: {
        status: "ready",
        quotes: [{ q: 1, speaker: "npc:1", origin: "model" }],
        failureCode: null,
        updatedAt: "2026-12-15T00:00:00.000Z",
      },
    },
  ];
  await host.documents.store.update({
    id: progressId,
    packageId: "tavola",
    expectedRevision: record.revision,
    name: record.name,
    description: record.description,
    data,
    updatedAt: record.updatedAt,
  });
  const stale = await getLabels(host, campaignId, act.turnId);
  assert.equal(stale.labels.status, "idle");
  // Ensure re-runs the attempt for the stale part; while it runs the view is
  // pending, not the stale idle state.
  const ensure = await ensureLabels(host, campaignId, act.turnId);
  assert.equal(ensure.body.labels.status, "pending");
  const during = await getLabels(host, campaignId, act.turnId);
  assert.equal(during.labels.status, "pending");
  hold.resolve(
    speakerChatAnswering({ 1: "npc:1", 2: "you" })([
      { role: "user", content: '\u27E6q1\u27E7"Steady now." and \u27E6q2\u27E7"Always."' },
    ]),
  );
  const ready = await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "ready", "ready");
  assert.deepEqual(ready.labels.quotes, [
    { q: 1, speaker: "npc:1" },
    { q: 2, speaker: "you" },
  ]);
  assert.equal(speakerCalls(host).length, 1);
  const stored = storedSpeaker(host, campaignId, act.turnId);
  assert.equal(stored.quotes.length, 2);
});

test("correction while Off is refused with the off view and no write", async (t) => {
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { chat: speakerChatAnswering({ 1: "npc:1", 2: "you" }) },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-correctoff-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  await enableSpeaker(host, campaignId);
  await ensureLabels(host, campaignId, act.turnId);
  await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "ready", "ready");
  const before = storedAnnotations(host, campaignId);
  const callsBefore = speakerCalls(host).length;
  await patchCampaign(host, campaignId, { speakerConnectionId: null });
  const refused = await host.invoke("PATCH", labelsPath(campaignId, act.turnId), {
    q: 1,
    speaker: "narration",
  });
  assert.equal(refused.status, 200);
  assert.equal(refused.body.turnId, act.turnId);
  assert.deepEqual(refused.body.labels, {
    status: "off",
    quotes: [],
    reason: null,
    failureCode: null,
    retryAvailable: false,
    busy: false,
  });
  // No write and no model call; the stored labels survive for re-enable.
  assert.equal(speakerCalls(host).length, callsBefore);
  assert.deepEqual(storedAnnotations(host, campaignId), before);
  await enableSpeaker(host, campaignId);
  const restored = await getLabels(host, campaignId, act.turnId);
  assert.equal(restored.labels.status, "ready");
  assert.deepEqual(restored.labels.quotes, [
    { q: 1, speaker: "npc:1" },
    { q: 2, speaker: "you" },
  ]);
});

test("a storage task queued behind an Off then On race re-checks the abort signal", async (t) => {
  const hold = deferred();
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { chat: () => hold.promise },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-offon-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  await enableSpeaker(host, campaignId);
  const campaignGet = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(campaignGet.status, 200);
  const revision = campaignGet.body.revision;

  // Start the label attempt and hold the provider reply in flight.
  const ensure = await ensureLabels(host, campaignId, act.turnId);
  assert.equal(ensure.body.labels.status, "pending");
  const callDeadline = Date.now() + 5000;
  while (speakerCalls(host).length === 0 && Date.now() < callDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(speakerCalls(host).length, 1);

  // Block the campaign queue inside the document hook with a feedback write,
  // so the Off, On, and storage tasks chain behind it deterministically.
  const progressId = progressIdFor(campaignId);
  const gate = deferred();
  let blocked = false;
  host.documents.hooks.beforeUpdate = async (input) => {
    if (input.id !== progressId || blocked) return;
    blocked = true;
    await gate.promise;
  };
  const feedbackPromise = host.invoke("PATCH", `/campaigns/${campaignId}/turns/${act.turnId}/feedback`, {
    rating: "up",
    note: "Blocker note.",
    expectedFeedbackRevision: null,
  });
  const blockDeadline = Date.now() + 5000;
  while (!blocked && Date.now() < blockDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(blocked, true, "the feedback write reached the document hook");

  // Queue Off and then On with the same connection behind the blocker. The On
  // patch predicts the revision the Off patch leaves behind.
  const offPromise = host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: revision,
    speakerConnectionId: null,
  });
  const onPromise = host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: revision + 1,
    speakerConnectionId: "conn-spk",
  });

  // Release the held reply so the attempt reaches its storage task, which
  // chains last. Flush microtasks so the storage task is enqueued before the
  // blocker opens.
  hold.resolve(
    speakerChatAnswering({ 1: "npc:1", 2: "you" })([
      { role: "user", content: '\u27E6q1\u27E7"Steady now." and \u27E6q2\u27E7"Always."' },
    ]),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  gate.resolve();

  const [feedback, off, on] = await Promise.all([feedbackPromise, offPromise, onPromise]);
  assert.equal(feedback.status, 200, JSON.stringify(feedback.body));
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.equal(on.status, 200, JSON.stringify(on.body));
  // Let the queued storage task run.
  await new Promise((resolve) => setTimeout(resolve, 50));

  // The Off patch aborted the attempt's controller and the On patch restored
  // the same connection, so only the in-task abort re-check can stop the
  // queued storage task from persisting the abandoned result.
  assert.equal(speakerCalls(host)[0].signal.aborted, true);
  assert.equal(storedSpeaker(host, campaignId, act.turnId), undefined);
  assert.equal(speakerCalls(host).length, 1);
  // The blocker feedback landed and survived untouched.
  const record = storedAnnotations(host, campaignId).find((entry) => entry.turnId === act.turnId);
  assert.deepEqual(record.feedback, { rating: "up", note: "Blocker note.", feedbackRevision: 1 });
  assert.equal(record.speaker, undefined);
  // The campaign is On again and a fresh ensure recovers cleanly.
  const idle = await getLabels(host, campaignId, act.turnId);
  assert.equal(idle.labels.status, "idle");
  await ensureLabels(host, campaignId, act.turnId);
  const ready = await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "ready", "ready");
  assert.deepEqual(ready.labels.quotes, [
    { q: 1, speaker: "npc:1" },
    { q: 2, speaker: "you" },
  ]);
  assert.equal(speakerCalls(host).length, 2);
});

test("a generated write that lands before an error is recognized and never repeated", async (t) => {
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { chat: speakerChatAnswering({ 1: "npc:1", 2: "you" }) },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-recon-gen-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  await enableSpeaker(host, campaignId);
  const progressId = progressIdFor(campaignId);
  let matched = false;
  host.documents.faults.add({
    op: "update",
    when: (input) => {
      if (input.id !== progressId) return false;
      matched = true;
      return true;
    },
    mode: "error_after_write",
    times: 1,
  });
  host.documents.resetCalls();
  await ensureLabels(host, campaignId, act.turnId);
  const ready = await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "ready", "ready");
  assert.deepEqual(ready.labels.quotes, [
    { q: 1, speaker: "npc:1" },
    { q: 2, speaker: "you" },
  ]);
  // The fault fired after the write landed; the re-read recognized the landed
  // part, so the attempt stored once with no repeated model call or write.
  assert.equal(matched, true);
  assert.equal(speakerCalls(host).length, 1);
  const updates = host.documents.calls.callLog.filter(
    (entry) => entry.op === "update" && entry.id === progressId,
  );
  assert.equal(updates.length, 1);
  assert.equal(storedSpeaker(host, campaignId, act.turnId).status, "ready");
});

test("a generated write that fails before landing stays unconfirmed and never ready", async (t) => {
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { chat: speakerChatAnswering({ 1: "npc:1", 2: "you" }) },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-recon-fail-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  await enableSpeaker(host, campaignId);
  const progressId = progressIdFor(campaignId);
  let matched = false;
  host.documents.faults.add({
    op: "update",
    when: (input) => {
      if (input.id !== progressId) return false;
      matched = true;
      return true;
    },
    mode: "error",
    times: 1,
  });
  await ensureLabels(host, campaignId, act.turnId);
  const failed = await waitForLabels(
    host,
    campaignId,
    act.turnId,
    (l) => l.status === "failed" && l.reason === "transient",
    "transient failure",
  );
  assert.equal(failed.labels.retryAvailable, true);
  // The write never landed, so nothing is stored and the unconfirmed output
  // never renders ready.
  assert.equal(matched, true);
  assert.equal(storedSpeaker(host, campaignId, act.turnId), undefined);
  assert.equal(speakerCalls(host).length, 1);
  // A later ensure recovers once the fault is gone.
  await ensureLabels(host, campaignId, act.turnId);
  const ready = await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "ready", "ready");
  assert.deepEqual(ready.labels.quotes, [
    { q: 1, speaker: "npc:1" },
    { q: 2, speaker: "you" },
  ]);
  assert.equal(speakerCalls(host).length, 2);
});

test("a correction write that lands before an error is recognized and returned", async (t) => {
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { chat: speakerChatAnswering({ 1: "npc:1", 2: "you" }) },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-recon-corr-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  await enableSpeaker(host, campaignId);
  await ensureLabels(host, campaignId, act.turnId);
  await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "ready", "ready");
  const progressId = progressIdFor(campaignId);
  let matched = false;
  host.documents.faults.add({
    op: "update",
    when: (input) => {
      if (input.id !== progressId) return false;
      matched = true;
      return true;
    },
    mode: "error_after_write",
    times: 1,
  });
  host.documents.resetCalls();
  const callsBefore = speakerCalls(host).length;
  const corrected = await host.invoke("PATCH", labelsPath(campaignId, act.turnId), {
    q: 1,
    speaker: "narration",
  });
  assert.equal(corrected.status, 200, JSON.stringify(corrected.body));
  assert.equal(corrected.body.labels.status, "ready");
  assert.deepEqual(corrected.body.labels.quotes, [
    { q: 1, speaker: "narration" },
    { q: 2, speaker: "you" },
  ]);
  // The landed write was recognized after the throw: one update, no model
  // call, and the stored row shows the player origin.
  assert.equal(matched, true);
  assert.equal(speakerCalls(host).length, callsBefore);
  const updates = host.documents.calls.callLog.filter(
    (entry) => entry.op === "update" && entry.id === progressId,
  );
  assert.equal(updates.length, 1);
  const stored = storedSpeaker(host, campaignId, act.turnId);
  assert.deepEqual(
    stored.quotes.map((row) => [row.q, row.speaker, row.origin]),
    [
      [1, "narration", "player"],
      [2, "you", "model"],
    ],
  );
});

test("a correction write that fails before landing returns an error and stores nothing", async (t) => {
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { chat: speakerChatAnswering({ 1: "npc:1", 2: "you" }) },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-recon-corrfail-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  await enableSpeaker(host, campaignId);
  await ensureLabels(host, campaignId, act.turnId);
  await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "ready", "ready");
  const progressId = progressIdFor(campaignId);
  let matched = false;
  host.documents.faults.add({
    op: "update",
    when: (input) => {
      if (input.id !== progressId) return false;
      matched = true;
      return true;
    },
    mode: "error",
    times: 1,
  });
  const callsBefore = speakerCalls(host).length;
  const corrected = await host.invoke("PATCH", labelsPath(campaignId, act.turnId), {
    q: 1,
    speaker: "narration",
  });
  assert.equal(corrected.status, 500);
  assert.equal(corrected.body.error, ROUTE_ERROR_CODES.internal);
  assert.equal(matched, true);
  assert.equal(speakerCalls(host).length, callsBefore);
  // The stored labels are unchanged.
  const stored = storedSpeaker(host, campaignId, act.turnId);
  assert.deepEqual(
    stored.quotes.map((row) => [row.q, row.speaker, row.origin]),
    [
      [1, "npc:1", "model"],
      [2, "you", "model"],
    ],
  );
});

test("a generated write CAS miss re-merges fresh rows without repeating the model call", async (t) => {
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { chat: speakerChatAnswering({ 1: "npc:1", 2: "you" }) },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-gen-cas-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  await enableSpeaker(host, campaignId);
  const progressId = progressIdFor(campaignId);
  let racesRemaining = 1;
  host.documents.hooks.beforeUpdate = async (input) => {
    if (input.id !== progressId || racesRemaining <= 0) return;
    racesRemaining -= 1;
    // A concurrent feedback write on the opening Turn lands between the
    // attempt's read and its write, bumping the revision.
    const record = host.documents.records.get(`tavola\u0000${progressId}`);
    const data = structuredClone(record.data);
    const feedback = { rating: "up", note: "Concurrent note.", feedbackRevision: 1 };
    const existing = data.turnAnnotations.find((entry) => entry.turnId === opened.turnId);
    if (existing) {
      existing.feedback = feedback;
    } else {
      data.turnAnnotations.push({ turnId: opened.turnId, feedback });
    }
    record.data = data;
    record.revision += 1;
  };
  host.documents.resetCalls();
  await ensureLabels(host, campaignId, act.turnId);
  const ready = await waitForLabels(host, campaignId, act.turnId, (l) => l.status === "ready", "ready");
  assert.deepEqual(ready.labels.quotes, [
    { q: 1, speaker: "npc:1" },
    { q: 2, speaker: "you" },
  ]);
  // One model call; the storage loop retried the write with a fresh read.
  assert.equal(speakerCalls(host).length, 1);
  const updates = host.documents.calls.callLog.filter(
    (entry) => entry.op === "update" && entry.id === progressId,
  );
  assert.equal(updates.length, 2);
  // The concurrent feedback survived the re-merge byte-for-byte.
  const openingEntry = storedAnnotations(host, campaignId).find((entry) => entry.turnId === opened.turnId);
  assert.deepEqual(openingEntry.feedback, {
    rating: "up",
    note: "Concurrent note.",
    feedbackRevision: 1,
  });
  assert.equal(storedSpeaker(host, campaignId, act.turnId).status, "ready");
});

test("post-commit scheduling covers opening, acts, Roll, Back off, and regenerate but not corrections", async (t) => {
  let offerCheck = false;
  const host = await createHost(t, {
    "conn-1": {
      chat: scriptedChat({
        decision: () => (offerCheck ? decisionCheckReply() : decisionReply(null)),
        narrator: (() => {
          let count = 0;
          return () => {
            count += 1;
            return proseReply(count === 1 ? QUOTED_OPENING : QUOTED_ACT);
          };
        })(),
        records: (() => {
          let count = 0;
          return () => {
            count += 1;
            return count === 1 ? openingRecordsReply() : recordsReply();
          };
        })(),
      }),
    },
    "conn-spk": { chat: speakerChatAnswering({ 1: "npc:1", 2: "you" }) },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  // Enable speaker labels before the opening so the hook covers it too.
  await enableSpeaker(host, campaignId);
  const opened = await openCampaign(host, campaignId);
  await waitForLabels(host, campaignId, opened.turnId, (l) => l.status === "ready", "opening ready");
  assert.equal(speakerCalls(host).length, 1);

  const act1 = await commitAct(host, campaignId, "req-hook-1", opened.requestId, {
    kind: "do",
    text: "Act one.",
  });
  await waitForLabels(host, campaignId, act1.turnId, (l) => l.status === "ready", "act1 ready");
  assert.equal(speakerCalls(host).length, 2);

  // Regenerating the act labels the regenerated prose.
  const regen = await commitRegenerate(host, campaignId, "req-hook-regen", act1.turnId, act1.requestId);
  await waitForLabels(host, campaignId, regen.turnId, (l) => l.status === "ready", "regen ready");
  assert.equal(speakerCalls(host).length, 3);

  // An act that offers a check, then Roll.
  offerCheck = true;
  const act2 = await commitAct(host, campaignId, "req-hook-2", regen.requestId, {
    kind: "do",
    text: "Offer a check.",
  });
  await waitForLabels(host, campaignId, act2.turnId, (l) => l.status === "ready", "act2 ready");
  assert.equal(speakerCalls(host).length, 4);
  const pending2 = host.documents.peek(act2.turnId).data.stateAfter.pendingCheck;
  assert.notEqual(pending2, null, "act2 offers a check");
  offerCheck = false;
  const roll = await commitRoll(host, campaignId, "req-hook-roll", act2.requestId, pending2.id);
  await waitForLabels(host, campaignId, roll.turnId, (l) => l.status === "ready", "roll ready");
  assert.equal(speakerCalls(host).length, 5);

  // An act that offers a check, then Back off.
  offerCheck = true;
  const act3 = await commitAct(host, campaignId, "req-hook-3", roll.requestId, {
    kind: "do",
    text: "Offer another check.",
  });
  await waitForLabels(host, campaignId, act3.turnId, (l) => l.status === "ready", "act3 ready");
  assert.equal(speakerCalls(host).length, 6);
  const pending3 = host.documents.peek(act3.turnId).data.stateAfter.pendingCheck;
  assert.notEqual(pending3, null, "act3 offers a check");
  offerCheck = false;
  const backOff = await commitBackOff(host, campaignId, "req-hook-backoff", act3.requestId, pending3.id);
  await waitForLabels(host, campaignId, backOff.turnId, (l) => l.status === "ready", "backoff ready");
  assert.equal(speakerCalls(host).length, 7);

  // A correction commits no new prose and starts no label work.
  const callsBefore = speakerCalls(host).length;
  const corrected = await commitCorrection(host, campaignId, "req-hook-corr", backOff.requestId, [
    { kind: "scene", changes: { location: "Dock office" } },
  ]);
  assert.equal(corrected.status, "committed", JSON.stringify(corrected));
  assert.equal(speakerCalls(host).length, callsBefore);
  assert.equal(storedSpeaker(host, campaignId, corrected.turnId), undefined);
});

test("freeing note space lets an ordinary ensure expose the stored failure Retry", async (t) => {
  // Attempt 1 persists invalid_response. The explicit retry runs but its
  // ready write cannot fit the shared bound, so an annotations_full transient
  // covers the stored failure. Deleting a real feedback note through the
  // feedback route frees space, and an ordinary ensure must then expose the
  // stored failure's explicit Retry fields without any retry call.
  let attempt = 0;
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": {
      chat: (messages) => {
        attempt += 1;
        if (attempt === 1) return { content: "this is not a label line", finishReason: "stop" };
        return speakerChatAnswering({ 1: "npc:1", 2: "you" })(messages);
      },
    },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  await enableSpeaker(host, campaignId);

  // A real feedback note through the feedback route.
  const feedbackBase = `/campaigns/${campaignId}/turns/${opened.turnId}/feedback`;
  const noted = await host.invoke("PATCH", feedbackBase, {
    rating: "up",
    note: "N".repeat(500),
    expectedFeedbackRevision: null,
  });
  assert.equal(noted.status, 200, JSON.stringify(noted.body));

  // Attempt 1 persists a deterministic failure with Retry available.
  await ensureLabels(host, campaignId, opened.turnId);
  const failed = await waitForLabels(
    host,
    campaignId,
    opened.turnId,
    (l) => l.status === "failed" && l.failureCode === "invalid_response",
    "invalid_response",
  );
  assert.equal(failed.labels.retryAvailable, true);
  assert.equal(speakerCalls(host).length, 1);

  // Fill the shared bound so the retry's ready write cannot fit, but the
  // precheck still lets the attempt run (headroom is under the cap).
  const tight = fillAnnotationsToBound(host, campaignId, storedAnnotations(host, campaignId), 64);
  await seedRawProgress(host, campaignId, tight.data, tight.record);

  // The explicit retry starts one attempt; its valid reply cannot be stored.
  const retry = await ensureLabels(host, campaignId, opened.turnId, { retry: true });
  assert.equal(retry.body.labels.status, "pending");
  const full = await waitForLabels(
    host,
    campaignId,
    opened.turnId,
    (l) => l.status === "failed" && l.reason === "annotations_full",
    "annotations_full",
  );
  assert.equal(full.labels.retryAvailable, false);
  assert.equal(speakerCalls(host).length, 2);

  // While space is still tight, status keeps the annotations_full view.
  const stillFull = await getLabels(host, campaignId, opened.turnId);
  assert.equal(stillFull.labels.reason, "annotations_full");
  assert.equal(stillFull.labels.retryAvailable, false);

  // The player deletes the note through the feedback route, keeping the
  // rating. This frees real space in the shared bound.
  const deleted = await host.invoke("PATCH", feedbackBase, {
    rating: "up",
    note: null,
    expectedFeedbackRevision: 1,
  });
  assert.equal(deleted.status, 200, JSON.stringify(deleted.body));

  // An ordinary ensure (no retry flag) now clears the stale transient and
  // exposes the stored failure's UI-facing Retry fields. No model call runs
  // and no retry was requested.
  const recovered = await ensureLabels(host, campaignId, opened.turnId);
  assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
  assert.equal(recovered.body.labels.status, "failed");
  assert.equal(recovered.body.labels.failureCode, "invalid_response");
  assert.equal(recovered.body.labels.reason, null);
  assert.equal(recovered.body.labels.retryAvailable, true);
  assert.equal(speakerCalls(host).length, 2);

  // Status reads agree, and the stored failure is untouched.
  const status = await getLabels(host, campaignId, opened.turnId);
  assert.equal(status.labels.status, "failed");
  assert.equal(status.labels.failureCode, "invalid_response");
  assert.equal(status.labels.retryAvailable, true);
  const stored = storedSpeaker(host, campaignId, opened.turnId);
  assert.equal(stored?.status, "failed");
  assert.equal(stored?.failureCode, "invalid_response");
  assert.equal(speakerCalls(host).length, 2);
});

test("freeing note space lets an ordinary ensure start work when nothing is stored", async (t) => {
  // No persisted failure exists. The first attempt's ready write cannot fit
  // the shared bound, so only an annotations_full transient remains. After
  // the player deletes a real note through the feedback route, an ordinary
  // ensure clears the stale transient and starts work instead of dead-ending.
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": { chat: speakerChatAnswering({ 1: "npc:1", 2: "you" }) },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  await enableSpeaker(host, campaignId);

  const feedbackBase = `/campaigns/${campaignId}/turns/${opened.turnId}/feedback`;
  const noted = await host.invoke("PATCH", feedbackBase, {
    rating: "up",
    note: "N".repeat(500),
    expectedFeedbackRevision: null,
  });
  assert.equal(noted.status, 200, JSON.stringify(noted.body));

  // Fill the shared bound so the first ready write cannot fit.
  const tight = fillAnnotationsToBound(host, campaignId, storedAnnotations(host, campaignId), 64);
  await seedRawProgress(host, campaignId, tight.data, tight.record);

  // The ordinary ensure starts one attempt; its write is skipped at the bound
  // and nothing is stored.
  const first = await ensureLabels(host, campaignId, opened.turnId);
  assert.equal(first.body.labels.status, "pending");
  const full = await waitForLabels(
    host,
    campaignId,
    opened.turnId,
    (l) => l.status === "failed" && l.reason === "annotations_full",
    "annotations_full",
  );
  assert.equal(full.labels.retryAvailable, false);
  assert.equal(speakerCalls(host).length, 1);
  assert.equal(storedSpeaker(host, campaignId, opened.turnId), undefined);

  // The player deletes the note through the feedback route.
  const deleted = await host.invoke("PATCH", feedbackBase, {
    rating: "up",
    note: null,
    expectedFeedbackRevision: 1,
  });
  assert.equal(deleted.status, 200, JSON.stringify(deleted.body));

  // An ordinary ensure now starts work and stores valid ready labels.
  const second = await ensureLabels(host, campaignId, opened.turnId);
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.labels.status, "pending");
  const ready = await waitForLabels(host, campaignId, opened.turnId, (l) => l.status === "ready", "ready");
  assert.deepEqual(ready.labels.quotes, [
    { q: 1, speaker: "npc:1" },
    { q: 2, speaker: "you" },
  ]);
  assert.equal(speakerCalls(host).length, 2);
});

test("transient view state is capped across campaigns and evicts the least recently used", async (t) => {
  const host = await createHost(
    t,
    {
      "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
      "conn-spk": {
        chat: () => {
          throw new Error("provider down");
        },
      },
    },
    // The bound wave opens more campaigns than the default job cap allows.
    { jobManagerOptions: { maxJobs: 256 } },
  );
  const bound = SPEAKER_LABEL_LIMITS.transientCampaignsMax;

  // Opens a campaign with a quoted opening and speaker labels enabled.
  const openQuoted = async (requestId) => {
    const created = await createCampaign(host);
    const campaignId = created.campaign.id;
    const opened = await openCampaign(host, campaignId, requestId);
    await enableSpeaker(host, campaignId);
    return { campaignId, turnId: opened.turnId };
  };

  // Two campaigns hold a real transient outcome each.
  const first = await openQuoted("req-bound-a");
  await ensureLabels(host, first.campaignId, first.turnId);
  const firstFailed = await waitForLabels(
    host,
    first.campaignId,
    first.turnId,
    (l) => l.status === "failed",
    "failed",
  );
  assert.equal(firstFailed.labels.reason, "transient");
  const second = await openQuoted("req-bound-b");
  await ensureLabels(host, second.campaignId, second.turnId);
  await waitForLabels(host, second.campaignId, second.turnId, (l) => l.status === "failed", "failed");

  // Touching the first campaign refreshes it ahead of the second.
  const refreshed = await getLabels(host, first.campaignId, first.turnId);
  assert.equal(refreshed.labels.status, "failed");
  assert.equal(refreshed.labels.reason, "transient");

  // Newer campaigns fill the bound; the untouched second campaign is oldest.
  const fillers = [];
  for (let index = 0; index < bound - 1; index += 1) {
    const filler = await openQuoted(`req-bound-fill-${index}`);
    fillers.push(filler);
    const status = await getLabels(host, filler.campaignId, filler.turnId);
    assert.equal(status.labels.status, "idle");
  }
  const map = transientCampaigns(host);
  assert.equal(map.size, bound);
  assert.equal(map.has(first.campaignId), true);
  assert.equal(map.has(second.campaignId), false, "the least recently used campaign is evicted");
  assert.equal(map.has(fillers[fillers.length - 1].campaignId), true);

  // The live campaign keeps its transient view; the evicted campaign reads
  // exactly as it would after a process restart, and the bound still holds.
  const liveStatus = await getLabels(host, first.campaignId, first.turnId);
  assert.equal(liveStatus.labels.status, "failed");
  assert.equal(liveStatus.labels.reason, "transient");
  assert.equal(liveStatus.labels.retryAvailable, true);
  const evictedStatus = await getLabels(host, second.campaignId, second.turnId);
  assert.equal(evictedStatus.labels.status, "idle");
  assert.equal(evictedStatus.labels.retryAvailable, true);
  assert.equal(transientCampaigns(host).size, bound, "the bound holds after re-creation");
});

test("dispose clears transient view state for every campaign", async (t) => {
  const host = await createHost(t, {
    "conn-1": { chat: storyChat({ opening: QUOTED_OPENING, act: QUOTED_ACT }) },
    "conn-spk": {
      chat: () => {
        throw new Error("provider down");
      },
    },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  await enableSpeaker(host, campaignId);
  await ensureLabels(host, campaignId, opened.turnId);
  await waitForLabels(host, campaignId, opened.turnId, (l) => l.status === "failed", "failed");
  const map = transientCampaigns(host);
  assert.equal(map.has(campaignId), true);
  host.cleanup();
  assert.equal(map.size, 0, "dispose clears the whole transient map");
});
