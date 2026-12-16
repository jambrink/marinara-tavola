import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { canonicalJson } from "../src/core/canonical.ts";
import { checkIdFor } from "../src/core/check.ts";
import { createTavolaService } from "../src/server/service.ts";
import { ProbeJobManager } from "../src/server/jobs.ts";
import { registerTavolaRoutes } from "../src/server/routes.ts";
import {
  campaignBody,
  createFakeApp,
  createFakeDocuments,
  createFakeLanguageModels,
  createFakeLogger,
  defaultProbeResponse,
  turnListCalls,
  waitForJob,
  waitForOpeningJob,
} from "./fake-host.mjs";

const NOW = "2026-12-15T00:00:00.000Z";

function progressIdFor(campaignId) {
  return campaignId.replace("tavola:campaign:", "tavola:progress:");
}

function responseOk(parsed) {
  return { content: JSON.stringify(parsed), finishReason: "stop" };
}

function actResponse(overrides = {}) {
  return {
    beats: [{ kind: "narration", text: "The ferryman looks up." }],
    recap: "The ferryman answers.",
    choices: [{ kind: "say", text: "Ask about the locks." }],
    changes: { npcs: [], quests: [], facts: [], pressures: [] },
    ...overrides,
  };
}

const CHECK_OFFER = {
  count: 2,
  sides: 6,
  successAt: 10,
  costAt: 7,
  stake: "Cross the river",
  onCost: "Lose the map",
  onMiss: "The warden sees you",
  pressureId: "pressure:1",
};

function expectedRngKey(seed, turnId) {
  return createHash("sha256").update(`${seed}|turn|${turnId}`, "utf8").digest("hex").slice(0, 32);
}

function hashTuple(tuple) {
  return createHash("sha256").update(canonicalJson(tuple), "utf8").digest("hex");
}

const MISS_SEED = "cd1add4065f5d41ad528607ada1b2b35";

function fixedUuidSequence() {
  let next = 0;
  return () => `00000000-0000-4000-8000-${String((next += 1)).padStart(12, "0")}`;
}

function regenerateBody(requestId, targetTurnId, expectedHeadRequestId) {
  return { requestId, targetTurnId, expectedHeadRequestId };
}

function headBody(expectedHeadRequestId, mode, fields = {}) {
  return { expectedHeadRequestId, mode, ...fields };
}

async function setup(connectionDefinitions = { "conn-1": {} }, options = {}) {
  const documents = createFakeDocuments();
  const models = createFakeLanguageModels(connectionDefinitions);
  const logger = createFakeLogger();
  const service = createTavolaService(
    { documents: documents.store, languageModels: models.host, logger: logger.logger },
    options,
  );
  const fakeApp = createFakeApp();
  registerTavolaRoutes(fakeApp.app, service);
  return {
    documents,
    models,
    logger,
    service,
    invoke: fakeApp.invoke,
    cleanup: () => service.dispose(),
  };
}

function finishHost(t, host) {
  t.after(() => host.cleanup());
  return host;
}

async function createCampaign(invoke, overrides = {}) {
  const response = await invoke("POST", "/campaigns", campaignBody(overrides));
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body;
}

async function openCampaign(invoke, campaignId, requestId = "req-open") {
  const started = await invoke("POST", `/campaigns/${campaignId}/opening`, {
    requestId,
    expectedHeadRequestId: null,
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForOpeningJob(invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  return { jobId: started.body.jobId, turnId: started.body.turnId, requestId };
}

async function startAct(invoke, campaignId, requestId, expectedHeadRequestId, action) {
  return invoke("POST", `/campaigns/${campaignId}/turns`, {
    requestId,
    expectedHeadRequestId,
    action,
  });
}

async function commitAct(invoke, campaignId, requestId, expectedHeadRequestId, action) {
  const started = await startAct(invoke, campaignId, requestId, expectedHeadRequestId, action);
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForOpeningJob(invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  return { jobId: started.body.jobId, turnId: started.body.turnId, requestId };
}

async function waitForCondition(predicate, label, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error(`Timeout waiting for ${label}`);
}

function recordsOfKind(documents, kind) {
  return [...documents.records.values()].filter((record) => record.kind === kind);
}

function turnWriteCalls(documents) {
  return documents.calls.callLog.filter(
    (entry) =>
      (entry.op === "create" || entry.op === "update" || entry.op === "remove") &&
      typeof entry.id === "string" &&
      entry.id.startsWith("tavola:turn:"),
  );
}

function turnReadCalls(documents) {
  return documents.calls.callLog.filter(
    (entry) => entry.op === "getById" && typeof entry.id === "string" && entry.id.startsWith("tavola:turn:"),
  );
}

function addSavePoint(invoke, campaignId, expectedRevision, name, turnId) {
  return invoke("POST", `/campaigns/${campaignId}/save-points`, {
    expectedRevision,
    name,
    turnId,
  });
}

test("non-root regenerate rewinds, cancels, fails, and retries with a fresh id for the same key", async (t) => {
  let resolveLate;
  const late = new Promise((resolve) => {
    resolveLate = resolve;
  });
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: (_messages, _options, callNumber) => {
          if (callNumber === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          if (callNumber === 2) return responseOk(actResponse({ recap: "Original act." }));
          if (callNumber === 3) return late;
          if (callNumber === 4 || callNumber === 5) return { content: "not json", finishReason: "stop" };
          return responseOk(actResponse({ recap: "Regenerated act." }));
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");
  const action = { kind: "say", text: "Ask about the lock." };
  const target = await commitAct(host.invoke, campaignId, "req-act-1", "req-open", action);
  const targetTurn = host.documents.peek(target.turnId).data;

  const started = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/regenerate`,
    regenerateBody("req-regen-cancel", target.turnId, "req-act-1"),
  );
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await waitForCondition(() => host.models.calls.chatComplete === 3, "cancel regenerate call");
  const rewound = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(rewound.headTurnId, opened.turnId);
  assert.equal(rewound.inflight.regenerateTargetId, target.turnId);
  assert.equal(rewound.inflight.guardHeadTurnId, opened.turnId);
  assert.equal(rewound.inflight.parentId, opened.turnId);
  assert.equal(rewound.inflight.kind, "act");
  const cancel = await host.invoke("POST", `/jobs/${started.body.jobId}/cancel`);
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  assert.equal(cancel.body.status, "cancelled");
  const afterCancel = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(afterCancel.inflight, null);
  assert.equal(afterCancel.headTurnId, opened.turnId);
  assert.equal(afterCancel.nodes.length, 2);
  resolveLate(responseOk(actResponse({ recap: "Late ignored." })));
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(recordsOfKind(host.documents, "turn").length, 2);

  const failedStart = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/regenerate`,
    regenerateBody("req-regen-fail", target.turnId, "req-open"),
  );
  assert.equal(failedStart.status, 202, JSON.stringify(failedStart.body));
  const failed = await waitForOpeningJob(host.invoke, failedStart.body.jobId);
  assert.equal(failed.body.status, "failed");
  assert.equal(failed.body.error.code, "format_invalid");
  const afterFailure = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(afterFailure.inflight, null);
  assert.equal(afterFailure.headTurnId, opened.turnId);
  assert.equal(recordsOfKind(host.documents, "turn").length, 2);

  const retryStart = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/regenerate`,
    regenerateBody("req-regen-good", target.turnId, "req-open"),
  );
  assert.equal(retryStart.status, 202, JSON.stringify(retryStart.body));
  const retry = await waitForOpeningJob(host.invoke, retryStart.body.jobId);
  assert.equal(retry.body.status, "committed", JSON.stringify(retry.body));
  const siblingId = retry.body.turnId;
  assert.notEqual(siblingId, target.turnId);
  const progress = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(progress.headTurnId, siblingId);
  assert.equal(progress.nodes.length, 3);
  const sibling = host.documents.peek(siblingId).data;
  assert.equal(sibling.parentId, opened.turnId);
  assert.equal(sibling.kind, "act");
  assert.equal(sibling.storyPoint, targetTurn.storyPoint);
  assert.deepEqual(sibling.request, {
    kind: "act",
    parentRequestId: "req-open",
    expectedHeadRequestId: "req-open",
    regenerateTargetRequestId: "req-act-1",
    action,
  });
  assert.equal(sibling.stateAfter.rngKey, targetTurn.stateAfter.rngKey);
  assert.equal(sibling.stateAfter.storyPoint, targetTurn.storyPoint);
  const siblingNode = progress.nodes.find((node) => node.turnId === siblingId);
  assert.equal(siblingNode.versionKey, targetTurn.stateAfter.rngKey);

  // Same-id replay returns the committed sibling and never moves the head.
  const progressBeforeReplay = canonicalJson(progress);
  const callsBeforeReplay = host.models.calls.chatComplete;
  host.documents.resetCalls();
  const replay = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/regenerate`,
    regenerateBody("req-regen-good", target.turnId, "req-open"),
  );
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.deepEqual(replay.body, { status: "committed", turnId: siblingId });
  assert.equal(host.models.calls.chatComplete, callsBeforeReplay);
  assert.equal(canonicalJson(host.documents.peek(progressIdFor(campaignId)).data), progressBeforeReplay);
  assert.equal(host.documents.calls.create + host.documents.calls.update + host.documents.calls.remove, 0);
  assert.equal(
    callCount(host.documents, "list", (entry) => entry.kind === "turn"),
    0,
  );
  const mismatch = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/regenerate`,
    regenerateBody("req-regen-good", target.turnId, "req-other"),
  );
  assert.equal(mismatch.status, 409, JSON.stringify(mismatch.body));
  assert.equal(mismatch.body.error, "request_mismatch");
});

function callCount(documents, op, predicate = () => true) {
  return documents.calls.callLog.filter((entry) => entry.op === op && predicate(entry)).length;
}

class FailRegenerateCreateJobManager extends ProbeJobManager {
  constructor(requestId) {
    super({});
    this.failRequestId = requestId;
  }

  createTurnJob(input) {
    if (input.requestId === this.failRequestId) return { ok: false, code: "too_many_jobs" };
    return super.createTurnJob(input);
  }
}

test("root opening regenerate selects and guards the target root", async (t) => {
  let resolveLate;
  const late = new Promise((resolve) => {
    resolveLate = resolve;
  });
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: (_messages, _options, callNumber) => {
          if (callNumber === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          if (callNumber === 2) return responseOk(actResponse());
          if (callNumber === 3) return late;
          return { content: defaultProbeResponse(), finishReason: "stop" };
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");
  const targetOpening = host.documents.peek(opened.turnId).data;
  await commitAct(host.invoke, campaignId, "req-act-1", "req-open", { kind: "say", text: "One." });

  const started = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/regenerate`,
    regenerateBody("req-root-cancel", opened.turnId, "req-act-1"),
  );
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await waitForCondition(() => host.models.calls.chatComplete === 3, "root regenerate call");
  const rewound = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(rewound.headTurnId, opened.turnId);
  assert.equal(rewound.inflight.kind, "opening");
  assert.equal(rewound.inflight.parentId, null);
  assert.equal(rewound.inflight.guardHeadTurnId, opened.turnId);
  assert.equal(rewound.inflight.regenerateTargetId, opened.turnId);
  const prompt = JSON.stringify(host.models.calls.chatInputs[2].messages);
  assert.ok(prompt.includes("Regeneration facts"));
  assert.ok(prompt.includes("No check is allowed"));
  assert.ok(prompt.includes("No world move applies"));
  const cancel = await host.invoke("POST", `/jobs/${started.body.jobId}/cancel`);
  assert.equal(cancel.body.status, "cancelled");
  const afterCancel = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(afterCancel.headTurnId, opened.turnId, "cancelled root regenerate leaves the root selected");
  assert.equal(afterCancel.inflight, null);
  resolveLate({ content: defaultProbeResponse(), finishReason: "stop" });
  await new Promise((resolve) => setTimeout(resolve, 25));

  const retryStart = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/regenerate`,
    regenerateBody("req-root-good", opened.turnId, "req-open"),
  );
  assert.equal(retryStart.status, 202, JSON.stringify(retryStart.body));
  const retry = await waitForOpeningJob(host.invoke, retryStart.body.jobId);
  assert.equal(retry.body.status, "committed", JSON.stringify(retry.body));
  const sibling = host.documents.peek(retry.body.turnId).data;
  assert.equal(sibling.parentId, null);
  assert.equal(sibling.kind, "opening");
  assert.equal(sibling.storyPoint, 1);
  assert.equal(sibling.stateAfter.rngKey, targetOpening.stateAfter.rngKey);
  assert.deepEqual(sibling.request, {
    kind: "opening",
    parentRequestId: null,
    expectedHeadRequestId: "req-open",
    regenerateTargetRequestId: "req-open",
    action: null,
  });
  const progress = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(progress.headTurnId, retry.body.turnId);
  assert.equal(progress.nodes.length, 3, "the old opening and its act stay indexed");
});

test("regenerate refuses a stale head, correction, lost target, and a check revealed on another branch", async (t) => {
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: (_messages, _options, callNumber) => {
          if (callNumber === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          return responseOk(actResponse());
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(host.invoke, campaignId, "req-open");
  const target = await commitAct(host.invoke, campaignId, "req-act-1", "req-open", {
    kind: "say",
    text: "One.",
  });
  const correction = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId: "req-corr-1",
    expectedHeadRequestId: "req-act-1",
    edits: [{ kind: "scene", changes: { location: "East quay" } }],
  });
  assert.equal(correction.status, 200, JSON.stringify(correction.body));
  const progressId = progressIdFor(campaignId);
  const before = host.documents.peek(progressId);
  const modelCalls = host.models.calls.chatComplete;

  const stale = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/regenerate`,
    regenerateBody("req-stale", target.turnId, "req-wrong"),
  );
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, "head_conflict");
  assert.equal(stale.body.headRequestId, "req-corr-1");

  const correctionRegen = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/regenerate`,
    regenerateBody("req-regen-corr", correction.body.turnId, "req-corr-1"),
  );
  assert.equal(correctionRegen.status, 409);
  assert.equal(correctionRegen.body.error, "regenerate_correction");

  const progressRecord = host.documents.peek(progressId);
  const lostProgress = structuredClone(progressRecord.data);
  lostProgress.nodes.find((node) => node.turnId === target.turnId).lost = true;
  await host.documents.store.update({
    id: progressRecord.id,
    packageId: "tavola",
    expectedRevision: progressRecord.revision,
    name: progressRecord.name,
    description: "",
    data: lostProgress,
    updatedAt: NOW,
  });
  const revisionAfterSeed = host.documents.peek(progressId).revision;
  const lost = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/regenerate`,
    regenerateBody("req-regen-lost", target.turnId, "req-corr-1"),
  );
  assert.equal(lost.status, 409);
  assert.equal(lost.body.error, "regenerate_lost");
  assert.equal(host.documents.peek(progressId).revision, revisionAfterSeed);
  assert.equal(host.models.calls.chatComplete, modelCalls);

  // Revealed check on another branch: Try, Roll, branch back to the opening, then regenerate Try.
  let revealedCall = 0;
  const revealedHost = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: () => {
          revealedCall += 1;
          if (revealedCall === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          if (revealedCall === 2) return responseOk(actResponse({ check: { ...CHECK_OFFER } }));
          return responseOk(actResponse());
        },
      },
    }),
  );
  const revealedCreated = await createCampaign(revealedHost.invoke);
  const revealedCampaign = revealedCreated.campaign.id;
  const revealedOpening = await openCampaign(revealedHost.invoke, revealedCampaign, "req-open");
  const tried = await commitAct(revealedHost.invoke, revealedCampaign, "req-try", "req-open", {
    kind: "try",
    text: "Force the lock.",
  });
  const tryTurn = revealedHost.documents.peek(tried.turnId).data;
  const pendingCheck = tryTurn.stateAfter.pendingCheck;
  assert.ok(pendingCheck);
  assert.equal(pendingCheck.id, checkIdFor(2, tryTurn.stateAfter.rngKey));
  const rolled = await revealedHost.invoke("POST", `/campaigns/${revealedCampaign}/roll`, {
    requestId: "req-roll",
    expectedHeadRequestId: "req-try",
    checkId: pendingCheck.id,
  });
  assert.equal(rolled.status, 202, JSON.stringify(rolled.body));
  const rollSettled = await waitForOpeningJob(revealedHost.invoke, rolled.body.jobId);
  assert.equal(rollSettled.body.status, "committed", JSON.stringify(rollSettled.body));
  const branch = await revealedHost.invoke(
    "POST",
    `/campaigns/${revealedCampaign}/head`,
    headBody("req-roll", "branch", { turnId: revealedOpening.turnId }),
  );
  assert.equal(branch.status, 200, JSON.stringify(branch.body));
  const revealedProgress = revealedHost.documents.peek(progressIdFor(revealedCampaign)).data;
  assert.equal(revealedProgress.headTurnId, revealedOpening.turnId);
  const revealedBefore = revealedHost.documents.peek(progressIdFor(revealedCampaign));
  const revealedCalls = revealedHost.models.calls.chatComplete;
  revealedHost.documents.resetCalls();
  const revealed = await revealedHost.invoke(
    "POST",
    `/campaigns/${revealedCampaign}/regenerate`,
    regenerateBody("req-regen-revealed", tried.turnId, "req-open"),
  );
  assert.equal(revealed.status, 409, JSON.stringify(revealed.body));
  assert.equal(revealed.body.error, "regenerate_revealed");
  assert.equal(revealedHost.models.calls.chatComplete, revealedCalls);
  assert.equal(
    revealedHost.documents.peek(progressIdFor(revealedCampaign)).revision,
    revealedBefore.revision,
  );
  assert.equal(
    revealedHost.documents.peek(progressIdFor(revealedCampaign)).data.headTurnId,
    revealedOpening.turnId,
  );
  assert.equal(turnWriteCalls(revealedHost.documents).length, 0);
});

test("regenerate copies check and move exactly once, satisfies Try without repair, and redacts non-head bodies", async (t) => {
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: (_messages, _options, callNumber) => {
          if (callNumber === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          if (callNumber === 2) {
            return responseOk(
              actResponse({
                changes: {
                  pressures: [{ op: "update", id: "pressure:1", changes: { goal: "Hold the lock." } }],
                },
              }),
            );
          }
          if (callNumber === 3) {
            return responseOk(
              actResponse({
                check: { ...CHECK_OFFER },
                moveAck: { moveId: "move:3:pressure:1", outcome: "shown" },
              }),
            );
          }
          return responseOk(
            actResponse({
              recap: "A different telling of the gate.",
              moveAck: { moveId: "move:3:pressure:1", outcome: "deferred" },
            }),
          );
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");
  await commitAct(host.invoke, campaignId, "req-act-1", "req-open", {
    kind: "say",
    text: "Nudge the guild.",
  });
  const target = await commitAct(host.invoke, campaignId, "req-act-2", "req-act-1", {
    kind: "try",
    text: "Force the gate.",
  });
  const targetTurn = host.documents.peek(target.turnId).data;
  assert.ok(targetTurn.stateAfter.pendingCheck);
  assert.deepEqual(targetTurn.move, {
    id: "move:3:pressure:1",
    pressureId: "pressure:1",
    text: "Close the gates",
    delivery: 1,
    outcome: "shown",
    ack: "shown",
  });
  assert.equal(targetTurn.stateAfter.pressures[0].clock.filled, 1);

  const regenStart = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/regenerate`,
    regenerateBody("req-regen-2", target.turnId, "req-act-2"),
  );
  assert.equal(regenStart.status, 202, JSON.stringify(regenStart.body));
  const settled = await waitForOpeningJob(host.invoke, regenStart.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  assert.equal(host.models.calls.chatComplete, 4, "missing model check does not trigger repair");
  const siblingId = settled.body.turnId;
  const sibling = host.documents.peek(siblingId).data;
  assert.equal(canonicalJson(sibling.stateAfter), canonicalJson(targetTurn.stateAfter));
  assert.deepEqual(sibling.stateAfter.pendingCheck, targetTurn.stateAfter.pendingCheck);
  assert.deepEqual(sibling.response.check, targetTurn.response.check);
  assert.deepEqual(sibling.move, targetTurn.move);
  assert.equal(sibling.stateAfter.pressures[0].clock.filled, 1, "the move clock advances once");
  assert.equal(sibling.stateAfter.causeLog.length, 1);
  assert.ok(sibling.notices.some((entry) => entry.code === "regenerate_move_ack_ignored"));
  const regenPrompt = JSON.stringify(host.models.calls.chatInputs[3].messages);
  assert.ok(regenPrompt.includes("Regeneration facts"));
  assert.ok(regenPrompt.includes("Copied check offer"));
  assert.ok(regenPrompt.includes("Copied world-move outcome"));
  assert.ok(regenPrompt.includes("shown"));

  // Non-head Turn bodies still load and redact unrevealed check results.
  const oldView = await host.invoke("GET", `/campaigns/${campaignId}/turns/${target.turnId}`);
  assert.equal(oldView.status, 200, JSON.stringify(oldView.body));
  assert.equal(oldView.body.turn.id, target.turnId);
  assert.equal(oldView.body.turn.stateAfter.pendingCheck.result, undefined);
  assert.equal(JSON.stringify(oldView.body).includes('"dice"'), false);
  assert.equal(JSON.stringify(oldView.body).includes('"band"'), false);
  assert.equal(host.documents.peek(progressIdFor(campaignId)).data.headTurnId, siblingId);
});

test("an unverified regenerate publication keeps the Turn and replays as committed once", async (t) => {
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: (_messages, _options, callNumber) => {
          if (callNumber === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          return responseOk(actResponse());
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(host.invoke, campaignId, "req-open");
  const target = await commitAct(host.invoke, campaignId, "req-act-1", "req-open", {
    kind: "say",
    text: "One.",
  });
  const progressId = progressIdFor(campaignId);
  const before = host.documents.peek(progressId).data;
  let updateFaultSeen = false;
  const requestId = "req-regen-unverified";
  host.documents.faults.add({
    op: "update",
    when: (input) => {
      if (
        input.id === progressId &&
        input.data.inflight === null &&
        input.data.nodes.length === before.nodes.length + 1
      ) {
        updateFaultSeen = true;
        return true;
      }
      return false;
    },
    mode: "error_after_write",
    times: 1,
  });
  host.documents.faults.add({
    op: "getById",
    when: (input) => updateFaultSeen && input.id === progressId,
    mode: "error",
    times: 1,
  });
  const started = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/regenerate`,
    regenerateBody(requestId, target.turnId, "req-act-1"),
  );
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "failed", JSON.stringify(settled.body));
  assert.equal(settled.body.error.code, "publication_unverified");
  const landed = host.documents.peek(progressId).data;
  const node = landed.nodes.find((entry) => entry.requestId === requestId);
  assert.ok(node, "the node landed");
  assert.equal(landed.headTurnId, node.turnId);
  assert.equal(landed.inflight, null);
  assert.ok(host.documents.peek(node.turnId));
  const callsBeforeReplay = host.models.calls.chatComplete;

  host.documents.resetCalls();
  const replay = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/regenerate`,
    regenerateBody(requestId, target.turnId, "req-act-1"),
  );
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.deepEqual(replay.body, { status: "committed", turnId: node.turnId });
  assert.equal(host.models.calls.chatComplete, callsBeforeReplay);
  const after = host.documents.peek(progressId).data;
  assert.equal(after.nodes.length, before.nodes.length + 1);
  assert.equal(after.headTurnId, node.turnId);
  assert.equal(turnWriteCalls(host.documents).length, 0);
});

test("save points run during a running job without touching Progress and validate revision only", async (t) => {
  let resolveLate;
  const late = new Promise((resolve) => {
    resolveLate = resolve;
  });
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: (_messages, _options, callNumber) => {
          if (callNumber === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          if (callNumber === 2) return responseOk(actResponse());
          return late;
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");
  const target = await commitAct(host.invoke, campaignId, "req-act-1", "req-open", {
    kind: "say",
    text: "One.",
  });
  const running = await startAct(host.invoke, campaignId, "req-run-act", "req-act-1", {
    kind: "say",
    text: "Still running.",
  });
  assert.equal(running.status, 202, JSON.stringify(running.body));
  await waitForCondition(() => host.models.calls.chatComplete === 3, "running act call");
  const progressId = progressIdFor(campaignId);
  const progressBefore = canonicalJson(host.documents.peek(progressId).data);
  const progressRevisionBefore = host.documents.peek(progressId).revision;
  let campaignRevision = host.documents.peek(campaignId).revision;

  const added = await addSavePoint(host.invoke, campaignId, campaignRevision, "  Gate  ", opened.turnId);
  assert.equal(added.status, 200, JSON.stringify(added.body));
  assert.equal(added.body.revision, campaignRevision + 1);
  assert.equal(added.body.campaign.savePoints.length, 1);
  assert.equal(added.body.campaign.savePoints[0].name, "Gate");
  assert.match(added.body.campaign.savePoints[0].id, /^tavola:savepoint:[0-9a-f-]{36}$/);
  campaignRevision = added.body.revision;
  const firstId = added.body.campaign.savePoints[0].id;

  const duplicate = await addSavePoint(host.invoke, campaignId, campaignRevision, "Gate", target.turnId);
  assert.equal(duplicate.status, 200, JSON.stringify(duplicate.body));
  assert.equal(duplicate.body.campaign.savePoints.length, 2);
  assert.notEqual(duplicate.body.campaign.savePoints[0].id, duplicate.body.campaign.savePoints[1].id);
  campaignRevision = duplicate.body.revision;

  const renamed = await host.invoke("PATCH", `/campaigns/${campaignId}/save-points/${firstId}`, {
    expectedRevision: campaignRevision,
    name: "Renamed",
  });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  assert.equal(renamed.body.campaign.savePoints[0].name, "Renamed");
  campaignRevision = renamed.body.revision;

  const wrongRevision = await host.invoke("PATCH", `/campaigns/${campaignId}/save-points/${firstId}`, {
    expectedRevision: campaignRevision - 1,
    name: "No write",
  });
  assert.equal(wrongRevision.status, 409);
  assert.equal(wrongRevision.body.error, "conflict");

  const headDuring = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/head`,
    headBody("req-act-1", "branch", { turnId: opened.turnId }),
  );
  assert.equal(headDuring.status, 409);
  assert.equal(headDuring.body.error, "job_running");
  assert.equal(headDuring.body.jobId, running.body.jobId);

  const correctionDuring = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId: "req-corr-during",
    expectedHeadRequestId: "req-act-1",
    edits: [{ kind: "scene", changes: { location: "Quay" } }],
  });
  assert.equal(correctionDuring.status, 409);
  assert.equal(correctionDuring.body.error, "job_running");

  const secondId = duplicate.body.campaign.savePoints[1].id;
  const removed = await host.invoke("POST", `/campaigns/${campaignId}/save-points/${secondId}/remove`, {
    expectedRevision: campaignRevision,
  });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal(removed.body.campaign.savePoints.length, 1);
  campaignRevision = removed.body.revision;

  const unknownTurn = await addSavePoint(
    host.invoke,
    campaignId,
    campaignRevision,
    "Ghost",
    "tavola:turn:00000000-0000-4000-8000-0000000000aa",
  );
  assert.equal(unknownTurn.status, 409);
  assert.equal(unknownTurn.body.error, "turn_not_indexed");

  const progressDuring = host.documents.peek(progressId);
  assert.equal(progressDuring.revision, progressRevisionBefore);
  assert.equal(canonicalJson(progressDuring.data), progressBefore);
  assert.equal(host.models.calls.chatComplete, 3);

  const cancel = await host.invoke("POST", `/jobs/${running.body.jobId}/cancel`);
  assert.equal(cancel.body.status, "cancelled");
  resolveLate(responseOk(actResponse()));
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(host.documents.peek(progressId).data.headTurnId, target.turnId);
});

test("head moves load heads only and never rewrite Turns or call the model", async (t) => {
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: (_messages, _options, callNumber) => {
          if (callNumber === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          return responseOk(actResponse());
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const seed = host.documents.peek(campaignId).data.seed;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");
  const act1 = await commitAct(host.invoke, campaignId, "req-act-1", "req-open", {
    kind: "say",
    text: "One.",
  });
  const act2 = await commitAct(host.invoke, campaignId, "req-act-2", "req-act-1", {
    kind: "say",
    text: "Two.",
  });
  const regenStart = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/regenerate`,
    regenerateBody("req-regen-2", act2.turnId, "req-act-2"),
  );
  assert.equal(regenStart.status, 202, JSON.stringify(regenStart.body));
  const regenSettled = await waitForOpeningJob(host.invoke, regenStart.body.jobId);
  assert.equal(regenSettled.body.status, "committed", JSON.stringify(regenSettled.body));
  const siblingId = regenSettled.body.turnId;
  const act2Turn = host.documents.peek(act2.turnId).data;
  const act1Turn = host.documents.peek(act1.turnId).data;

  let campaignRevision = host.documents.peek(campaignId).revision;
  const savePointResponse = await addSavePoint(
    host.invoke,
    campaignId,
    campaignRevision,
    "Act one",
    act1.turnId,
  );
  assert.equal(savePointResponse.status, 200, JSON.stringify(savePointResponse.body));
  const savePointId = savePointResponse.body.campaign.savePoints[0].id;

  host.documents.resetCalls();
  const callsBefore = host.models.calls.chatComplete;
  const version = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/head`,
    headBody("req-regen-2", "version", { turnId: act2.turnId }),
  );
  assert.equal(version.status, 200, JSON.stringify(version.body));
  assert.equal(version.body.status, "moved");
  assert.equal(version.body.headTurnId, act2.turnId);
  assert.equal(version.body.headRequestId, "req-act-2");
  assert.equal(version.body.headTurn.id, act2.turnId);
  assert.equal(turnWriteCalls(host.documents).length, 0);
  assert.equal(host.models.calls.chatComplete, callsBefore);
  assert.equal(host.documents.peek(progressIdFor(campaignId)).data.headTurnId, act2.turnId);

  const backToVersion = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/head`,
    headBody("req-act-2", "version", { turnId: siblingId }),
  );
  assert.equal(backToVersion.status, 200, JSON.stringify(backToVersion.body));
  assert.equal(backToVersion.body.headTurnId, siblingId);

  const savePointLoad = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/head`,
    headBody("req-regen-2", "save_point", { savePointId }),
  );
  assert.equal(savePointLoad.status, 200, JSON.stringify(savePointLoad.body));
  assert.equal(savePointLoad.body.headTurnId, act1.turnId);
  assert.equal(savePointLoad.body.headTurn.id, act1.turnId);

  const branch = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/head`,
    headBody("req-act-1", "branch", { turnId: opened.turnId }),
  );
  assert.equal(branch.status, 200, JSON.stringify(branch.body));
  assert.equal(branch.body.headTurnId, opened.turnId);

  const revisionBeforeNoop = host.documents.peek(progressIdFor(campaignId)).revision;
  const noop = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/head`,
    headBody("req-open", "branch", { turnId: opened.turnId }),
  );
  assert.equal(noop.status, 200, JSON.stringify(noop.body));
  assert.equal(noop.body.status, "unchanged");
  assert.equal(host.documents.peek(progressIdFor(campaignId)).revision, revisionBeforeNoop);

  const progressRecord = host.documents.peek(progressIdFor(campaignId)).revision;
  const stale = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/head`,
    headBody("req-wrong", "branch", { turnId: act2.turnId }),
  );
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, "head_conflict");
  assert.equal(stale.body.headRequestId, "req-open");
  assert.equal(host.documents.peek(progressIdFor(campaignId)).revision, progressRecord);

  const notVersion = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/head`,
    headBody("req-open", "version", { turnId: act2.turnId }),
  );
  assert.equal(notVersion.status, 409);
  assert.equal(notVersion.body.error, "not_in_version_group");

  const missingTurn = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/head`,
    headBody("req-open", "branch", { turnId: "tavola:turn:00000000-0000-4000-8000-0000000000ff" }),
  );
  assert.equal(missingTurn.status, 404);
  assert.equal(missingTurn.body.error, "not_found");

  const missingSavePoint = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/head`,
    headBody("req-open", "save_point", { savePointId: "tavola:savepoint:missing" }),
  );
  assert.equal(missingSavePoint.status, 404);
  assert.equal(missingSavePoint.body.error, "save_point_not_found");
  assert.equal(turnWriteCalls(host.documents).length, 0);
  assert.equal(
    callCount(host.documents, "list", (entry) => entry.kind === "turn"),
    0,
  );
  assert.equal(callCount(host.documents, "list"), 0);
  assert.equal(host.models.calls.chatComplete, callsBefore);

  // A new Act after a branch gets a fresh Turn id and key.
  const fresh = await commitAct(host.invoke, campaignId, "req-fresh-act", "req-open", {
    kind: "say",
    text: "A new branch.",
  });
  assert.notEqual(fresh.turnId, act1.turnId);
  assert.notEqual(fresh.turnId, act2.turnId);
  assert.notEqual(fresh.turnId, siblingId);
  const freshTurn = host.documents.peek(fresh.turnId).data;
  assert.equal(freshTurn.parentId, opened.turnId);
  assert.equal(freshTurn.storyPoint, 2);
  assert.equal(freshTurn.stateAfter.rngKey, expectedRngKey(seed, fresh.turnId));
  assert.notEqual(freshTurn.stateAfter.rngKey, act1Turn.stateAfter.rngKey);
  assert.notEqual(freshTurn.stateAfter.rngKey, act2Turn.stateAfter.rngKey);
  const freshNode = host.documents
    .peek(progressIdFor(campaignId))
    .data.nodes.find((node) => node.turnId === fresh.turnId);
  assert.equal(freshNode.versionKey, freshTurn.stateAfter.rngKey);
});

test("history reads Progress only and reports path, versions, branch tips, save points, and busy", async (t) => {
  let resolveLate;
  const late = new Promise((resolve) => {
    resolveLate = resolve;
  });
  let finishRegen = false;
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: (_messages, _options, callNumber) => {
          if (callNumber === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          if (callNumber === 4 && !finishRegen) return late;
          if (callNumber === 5) return late;
          return responseOk(actResponse());
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");
  const act1 = await commitAct(host.invoke, campaignId, "req-act-1", "req-open", {
    kind: "say",
    text: "One.",
  });
  const act2 = await commitAct(host.invoke, campaignId, "req-act-2", "req-act-1", {
    kind: "say",
    text: "Two.",
  });
  const regenStart = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/regenerate`,
    regenerateBody("req-regen-2", act2.turnId, "req-act-2"),
  );
  assert.equal(regenStart.status, 202, JSON.stringify(regenStart.body));
  await waitForCondition(() => host.models.calls.chatComplete === 4, "running regenerate call");
  const progressId = progressIdFor(campaignId);
  const progressDuring = host.documents.peek(progressId).data;
  assert.equal(progressDuring.headTurnId, act1.turnId);

  // History during the running regenerate reports busy and reads no Turn documents.
  host.documents.resetCalls();
  const listBefore = turnListCalls.length;
  const busyHistory = await host.invoke("GET", `/campaigns/${campaignId}/history`);
  assert.equal(busyHistory.status, 200, JSON.stringify(busyHistory.body));
  assert.equal(busyHistory.body.busy.jobId, regenStart.body.jobId);
  assert.equal(busyHistory.body.busy.kind, "act");
  assert.equal(busyHistory.body.busy.status, "running");
  assert.equal(busyHistory.body.busy.regenerateTargetId, act2.turnId);
  assert.equal(busyHistory.body.busy.turnId, regenStart.body.turnId);
  assert.equal(busyHistory.body.inflight.regenerateTargetId, act2.turnId);
  assert.equal(busyHistory.body.headTurnId, act1.turnId);
  assert.equal(turnListCalls.length, listBefore);
  assert.deepEqual(turnReadCalls(host.documents), []);
  assert.equal(callCount(host.documents, "list"), 0);

  finishRegen = true;
  resolveLate(responseOk(actResponse({ recap: "Regenerated two." })));
  const settled = await waitForOpeningJob(host.invoke, regenStart.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  const siblingId = settled.body.turnId;

  let campaignRevision = host.documents.peek(campaignId).revision;
  const sp1 = await addSavePoint(host.invoke, campaignId, campaignRevision, "Gate", act1.turnId);
  assert.equal(sp1.status, 200, JSON.stringify(sp1.body));
  campaignRevision = sp1.body.revision;
  const sp2 = await addSavePoint(host.invoke, campaignId, campaignRevision, "Gate", act2.turnId);
  assert.equal(sp2.status, 200, JSON.stringify(sp2.body));

  host.documents.resetCalls();
  const listBeforeFinal = turnListCalls.length;
  const history = await host.invoke("GET", `/campaigns/${campaignId}/history`);
  assert.equal(history.status, 200, JSON.stringify(history.body));
  assert.equal(turnListCalls.length, listBeforeFinal);
  assert.deepEqual(turnReadCalls(host.documents), []);
  assert.equal(callCount(host.documents, "list"), 0);
  const body = history.body;
  assert.equal(body.headTurnId, siblingId);
  assert.equal(body.headRequestId, "req-regen-2");
  assert.equal(body.path.length, 3);
  assert.deepEqual(
    body.path.map((node) => node.kind),
    ["opening", "act", "act"],
  );
  assert.equal(body.path[0].turnId, opened.turnId);
  assert.equal(body.path[1].turnId, act1.turnId);
  assert.equal(body.path[2].turnId, siblingId);
  assert.equal(body.path[1].versionCount, 1);
  assert.deepEqual(body.path[1].versionTurnIds, [act1.turnId]);
  assert.equal(body.path[2].versionCount, 2);
  assert.deepEqual(new Set(body.path[2].versionTurnIds), new Set([act2.turnId, siblingId]));
  const group = body.versionGroups.find((entry) => entry.parentId === act1.turnId);
  assert.ok(group);
  assert.deepEqual(new Set(group.turnIds), new Set([act2.turnId, siblingId]));
  assert.equal(group.versionCount, 2);
  assert.equal(Object.hasOwn(group, "versionKey"), false);
  assert.equal(body.branches.length, 0);
  assert.equal(body.branchesTruncated, 0);
  assert.equal(body.savePoints.length, 2);
  assert.deepEqual(
    body.savePoints.map((entry) => [entry.name, entry.turnId, entry.lost, entry.missing]),
    [
      ["Gate", act1.turnId, false, false],
      ["Gate", act2.turnId, false, false],
    ],
  );
  assert.equal(body.busy, null);
  assert.equal(body.inflight, null);
  assert.equal(body.staleInflight, false);
  assert.equal(body.turnLost, null);

  // Lost and missing body states belong to Progress/Campaign only.
  const moveToOldAct = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/head`,
    headBody("req-regen-2", "branch", { turnId: act2.turnId }),
  );
  assert.equal(moveToOldAct.status, 200, JSON.stringify(moveToOldAct.body));
  assert.equal(moveToOldAct.body.headTurnId, act2.turnId);
  const targetTurnRecord = host.documents.peek(act2.turnId);
  assert.equal(await host.documents.store.remove("tavola", act2.turnId, targetTurnRecord.revision), true);
  const lostHead = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/head`,
    headBody("req-act-2", "branch", { turnId: act2.turnId }),
  );
  assert.equal(lostHead.status, 409, JSON.stringify(lostHead.body));
  assert.equal(lostHead.body.error, "turn_lost");
  const afterLostHead = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(afterLostHead.headTurnId, act1.turnId, "a lost head falls back to its loadable ancestor");
  assert.equal(afterLostHead.nodes.find((node) => node.turnId === act2.turnId).lost, true);
  assert.ok(afterLostHead.turnLost.lostTurnIds.includes(act2.turnId));
  const campaignRecord = host.documents.peek(campaignId);
  const campaignWithMissing = structuredClone(campaignRecord.data);
  campaignWithMissing.savePoints.push({
    id: "tavola:savepoint:missing",
    name: "Missing",
    turnId: "tavola:turn:00000000-0000-4000-8000-0000000000aa",
    createdAt: NOW,
  });
  await host.documents.store.update({
    id: campaignRecord.id,
    packageId: "tavola",
    expectedRevision: campaignRecord.revision,
    name: campaignRecord.name,
    description: "",
    data: campaignWithMissing,
    updatedAt: NOW,
  });
  host.documents.resetCalls();
  const lostHistory = await host.invoke("GET", `/campaigns/${campaignId}/history`);
  assert.equal(lostHistory.status, 200, JSON.stringify(lostHistory.body));
  assert.deepEqual(turnReadCalls(host.documents), []);
  assert.equal(lostHistory.body.headTurnId, act1.turnId);
  assert.equal(lostHistory.body.path.at(-1).turnId, act1.turnId);
  assert.equal(
    lostHistory.body.path.some((node) => node.turnId === act2.turnId),
    false,
  );
  const lostBranch = lostHistory.body.branches.find((branch) => branch.turnId === act2.turnId);
  assert.ok(lostBranch);
  assert.equal(lostBranch.lost, true);
  assert.ok(lostHistory.body.turnLost.lostTurnIds.includes(act2.turnId));
  const lostSavePoint = lostHistory.body.savePoints.find((entry) => entry.turnId === act2.turnId);
  assert.equal(lostSavePoint.lost, true);
  assert.equal(lostSavePoint.missing, false);
  const missingSavePoint = lostHistory.body.savePoints.find(
    (entry) => entry.id === "tavola:savepoint:missing",
  );
  assert.equal(missingSavePoint.lost, false);
  assert.equal(missingSavePoint.missing, true);
});

test("a stale regenerate inflight recovers to interrupted and a fresh retry keeps the same target key", async (t) => {
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: (_messages, _options, callNumber) => {
          if (callNumber === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          return responseOk(actResponse());
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");
  const action = { kind: "say", text: "Ask." };
  const target = await commitAct(host.invoke, campaignId, "req-act-1", "req-open", action);
  const targetTurn = host.documents.peek(target.turnId).data;
  const tuple = {
    kind: "act",
    parentRequestId: "req-open",
    expectedHeadRequestId: "req-act-1",
    regenerateTargetRequestId: "req-act-1",
    action,
  };
  const requestHash = hashTuple(tuple);
  const progressId = progressIdFor(campaignId);
  const progressRecord = host.documents.peek(progressId);
  const staleProgress = structuredClone(progressRecord.data);
  staleProgress.headTurnId = opened.turnId;
  staleProgress.inflight = {
    requestId: "req-regen-stale",
    requestHash,
    turnId: "tavola:turn:00000000-0000-4000-8000-0000000000ff",
    kind: "act",
    parentId: opened.turnId,
    guardHeadTurnId: opened.turnId,
    regenerateTargetId: target.turnId,
    startedAt: NOW,
  };
  await host.documents.store.update({
    id: progressRecord.id,
    packageId: "tavola",
    expectedRevision: progressRecord.revision,
    name: progressRecord.name,
    description: "",
    data: staleProgress,
    updatedAt: NOW,
  });
  const callsBefore = host.models.calls.chatComplete;
  const interrupted = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/regenerate`,
    regenerateBody("req-regen-stale", target.turnId, "req-act-1"),
  );
  assert.equal(interrupted.status, 409, JSON.stringify(interrupted.body));
  assert.equal(interrupted.body.error, "interrupted");
  assert.equal(host.models.calls.chatComplete, callsBefore);
  const afterRecovery = host.documents.peek(progressId).data;
  assert.equal(afterRecovery.inflight, null);
  assert.equal(afterRecovery.headTurnId, opened.turnId);
  assert.ok(afterRecovery.interrupted.some((entry) => entry.requestId === "req-regen-stale"));

  const freshStart = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/regenerate`,
    regenerateBody("req-regen-fresh", target.turnId, "req-open"),
  );
  assert.equal(freshStart.status, 202, JSON.stringify(freshStart.body));
  const fresh = await waitForOpeningJob(host.invoke, freshStart.body.jobId);
  assert.equal(fresh.body.status, "committed", JSON.stringify(fresh.body));
  const sibling = host.documents.peek(fresh.body.turnId).data;
  assert.equal(sibling.parentId, opened.turnId);
  assert.equal(sibling.storyPoint, targetTurn.storyPoint);
  assert.equal(sibling.stateAfter.rngKey, targetTurn.stateAfter.rngKey);
  assert.deepEqual(sibling.request.action, action);
});

test("a committed regenerate whose target is later lost replays as committed", async (t) => {
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: (_messages, _options, callNumber) => {
          if (callNumber === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          return responseOk(actResponse());
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(host.invoke, campaignId, "req-open");
  const target = await commitAct(host.invoke, campaignId, "req-act-1", "req-open", {
    kind: "say",
    text: "One.",
  });
  const regenStart = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/regenerate`,
    regenerateBody("req-regen-lost-target", target.turnId, "req-act-1"),
  );
  assert.equal(regenStart.status, 202, JSON.stringify(regenStart.body));
  const settled = await waitForOpeningJob(host.invoke, regenStart.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  const siblingId = settled.body.turnId;

  const progressId = progressIdFor(campaignId);
  const progressRecord = host.documents.peek(progressId);
  const lostProgress = structuredClone(progressRecord.data);
  lostProgress.nodes.find((node) => node.turnId === target.turnId).lost = true;
  await host.documents.store.update({
    id: progressRecord.id,
    packageId: "tavola",
    expectedRevision: progressRecord.revision,
    name: progressRecord.name,
    description: "",
    data: lostProgress,
    updatedAt: NOW,
  });
  const targetRecord = host.documents.peek(target.turnId);
  assert.equal(await host.documents.store.remove("tavola", target.turnId, targetRecord.revision), true);
  const callsBefore = host.models.calls.chatComplete;
  const progressBefore = canonicalJson(host.documents.peek(progressId).data);
  const revisionBefore = host.documents.peek(progressId).revision;
  host.documents.resetCalls();

  const replay = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/regenerate`,
    regenerateBody("req-regen-lost-target", target.turnId, "req-act-1"),
  );
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.deepEqual(replay.body, { status: "committed", turnId: siblingId });
  assert.equal(host.models.calls.chatComplete, callsBefore);
  assert.equal(host.documents.peek(progressId).revision, revisionBefore);
  assert.equal(canonicalJson(host.documents.peek(progressId).data), progressBefore);
  assert.equal(turnWriteCalls(host.documents).length, 0);
});

test("regenerate checks job capacity before rewind and restores the original head on create failure", async (t) => {
  const capacityHost = finishHost(
    t,
    await setup(
      {
        "conn-1": {
          chat: (_messages, _options, callNumber) => {
            if (callNumber === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
            return responseOk(actResponse());
          },
        },
      },
      { jobManagerOptions: { maxJobs: 2 } },
    ),
  );
  const capacityCreated = await createCampaign(capacityHost.invoke);
  const capacityCampaign = capacityCreated.campaign.id;
  await openCampaign(capacityHost.invoke, capacityCampaign, "req-open");
  const capacityTarget = await commitAct(capacityHost.invoke, capacityCampaign, "req-act-1", "req-open", {
    kind: "say",
    text: "One.",
  });
  const progressId = progressIdFor(capacityCampaign);
  const progressBefore = canonicalJson(capacityHost.documents.peek(progressId).data);
  const revisionBefore = capacityHost.documents.peek(progressId).revision;
  const callsBefore = capacityHost.models.calls.chatComplete;
  const busy = await capacityHost.invoke(
    "POST",
    `/campaigns/${capacityCampaign}/regenerate`,
    regenerateBody("req-regen-cap", capacityTarget.turnId, "req-act-1"),
  );
  assert.equal(busy.status, 429, JSON.stringify(busy.body));
  assert.equal(busy.body.error, "busy");
  assert.equal(capacityHost.models.calls.chatComplete, callsBefore);
  assert.equal(capacityHost.documents.peek(progressId).revision, revisionBefore);
  assert.equal(canonicalJson(capacityHost.documents.peek(progressId).data), progressBefore);
  assert.equal(capacityHost.documents.peek(progressId).data.headTurnId, capacityTarget.turnId);

  const requestId = "req-regen-race";
  const raceManager = new FailRegenerateCreateJobManager(requestId);
  const raceHost = finishHost(
    t,
    await setup(
      {
        "conn-1": {
          chat: (_messages, _options, callNumber) => {
            if (callNumber === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
            return responseOk(actResponse());
          },
        },
      },
      { jobManager: raceManager },
    ),
  );
  const raceCreated = await createCampaign(raceHost.invoke);
  const raceCampaign = raceCreated.campaign.id;
  await openCampaign(raceHost.invoke, raceCampaign, "req-open");
  const raceTarget = await commitAct(raceHost.invoke, raceCampaign, "req-act-1", "req-open", {
    kind: "say",
    text: "One.",
  });
  const raceProgressId = progressIdFor(raceCampaign);
  const raceBusy = await raceHost.invoke(
    "POST",
    `/campaigns/${raceCampaign}/regenerate`,
    regenerateBody(requestId, raceTarget.turnId, "req-act-1"),
  );
  assert.equal(raceBusy.status, 429, JSON.stringify(raceBusy.body));
  assert.equal(raceBusy.body.error, "busy");
  const raceProgress = raceHost.documents.peek(raceProgressId).data;
  assert.equal(raceProgress.headTurnId, raceTarget.turnId, "the original head is restored");
  assert.equal(raceProgress.inflight, null);
  assert.equal(raceProgress.nodes.length, 2);
  assert.equal(raceHost.models.calls.chatComplete, 2);
});

test("roll regeneration copies the stored resolution and applies the Miss clock effect once", async (t) => {
  const host = finishHost(
    t,
    await setup(
      {
        "conn-1": {
          chat: (_messages, _options, callNumber) => {
            if (callNumber === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
            if (callNumber === 2) return responseOk(actResponse({ check: { ...CHECK_OFFER } }));
            return responseOk(actResponse());
          },
        },
      },
      { randomUUID: fixedUuidSequence(), randomSeed: () => MISS_SEED },
    ),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(host.invoke, campaignId, "req-open");
  const tried = await commitAct(host.invoke, campaignId, "req-try", "req-open", {
    kind: "try",
    text: "Force the lock.",
  });
  const tryTurn = host.documents.peek(tried.turnId).data;
  const pendingCheck = tryTurn.stateAfter.pendingCheck;
  assert.ok(pendingCheck);
  assert.equal(pendingCheck.result.band, "miss");

  const rollStart = await host.invoke("POST", `/campaigns/${campaignId}/roll`, {
    requestId: "req-roll",
    expectedHeadRequestId: "req-try",
    checkId: pendingCheck.id,
  });
  assert.equal(rollStart.status, 202, JSON.stringify(rollStart.body));
  const rollSettled = await waitForOpeningJob(host.invoke, rollStart.body.jobId);
  assert.equal(rollSettled.body.status, "committed", JSON.stringify(rollSettled.body));
  const rollTurnId = rollSettled.body.turnId;
  const targetRoll = host.documents.peek(rollTurnId).data;
  assert.deepEqual(targetRoll.roll, {
    checkId: pendingCheck.id,
    dice: pendingCheck.result.dice,
    total: pendingCheck.result.total,
    band: pendingCheck.result.band,
  });
  assert.equal(targetRoll.stateAfter.pressures[0].clock.filled, 1);
  assert.equal(targetRoll.stateAfter.causeLog.length, 1);

  const regenStart = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/regenerate`,
    regenerateBody("req-roll-regen", rollTurnId, "req-roll"),
  );
  assert.equal(regenStart.status, 202, JSON.stringify(regenStart.body));
  const regenSettled = await waitForOpeningJob(host.invoke, regenStart.body.jobId);
  assert.equal(regenSettled.body.status, "committed", JSON.stringify(regenSettled.body));
  assert.equal(host.models.calls.chatComplete, 4);
  const siblingId = regenSettled.body.turnId;
  const sibling = host.documents.peek(siblingId).data;
  assert.equal(sibling.kind, "roll");
  assert.equal(sibling.parentId, tried.turnId);
  assert.deepEqual(sibling.request, {
    kind: "roll",
    parentRequestId: "req-try",
    expectedHeadRequestId: "req-roll",
    regenerateTargetRequestId: "req-roll",
    checkId: pendingCheck.id,
  });
  assert.equal(sibling.stateAfter.rngKey, targetRoll.stateAfter.rngKey);
  assert.deepEqual(sibling.roll, targetRoll.roll);
  assert.deepEqual(sibling.response.check, pendingCheck.offer);
  assert.equal(sibling.stateAfter.pendingCheck, null);
  assert.equal(sibling.stateAfter.pressures[0].clock.filled, 1, "the Miss advances once in the sibling");
  assert.deepEqual(sibling.stateAfter.causeLog, targetRoll.stateAfter.causeLog);
  assert.equal(canonicalJson(sibling.stateAfter), canonicalJson(targetRoll.stateAfter));
  const siblingNode = host.documents
    .peek(progressIdFor(campaignId))
    .data.nodes.find((node) => node.turnId === siblingId);
  assert.equal(siblingNode.revealedCheckId, pendingCheck.id);
  assert.equal(siblingNode.versionKey, targetRoll.stateAfter.rngKey);
});

test("back off regeneration never reveals the check and records a null revealedCheckId", async (t) => {
  const host = finishHost(
    t,
    await setup(
      {
        "conn-1": {
          chat: (_messages, _options, callNumber) => {
            if (callNumber === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
            if (callNumber === 2) return responseOk(actResponse({ check: { ...CHECK_OFFER } }));
            return responseOk(actResponse());
          },
        },
      },
      { randomUUID: fixedUuidSequence(), randomSeed: () => MISS_SEED },
    ),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(host.invoke, campaignId, "req-open");
  const tried = await commitAct(host.invoke, campaignId, "req-try", "req-open", {
    kind: "try",
    text: "Force the lock.",
  });
  const tryTurn = host.documents.peek(tried.turnId).data;
  const pendingCheck = tryTurn.stateAfter.pendingCheck;
  assert.ok(pendingCheck);

  const backOffStart = await host.invoke("POST", `/campaigns/${campaignId}/back-off`, {
    requestId: "req-back-off",
    expectedHeadRequestId: "req-try",
    checkId: pendingCheck.id,
  });
  assert.equal(backOffStart.status, 202, JSON.stringify(backOffStart.body));
  const backOffSettled = await waitForOpeningJob(host.invoke, backOffStart.body.jobId);
  assert.equal(backOffSettled.body.status, "committed", JSON.stringify(backOffSettled.body));
  const backOffTurnId = backOffSettled.body.turnId;
  const targetBackOff = host.documents.peek(backOffTurnId).data;
  assert.equal(targetBackOff.roll, null);
  assert.deepEqual(targetBackOff.backOff, { checkId: pendingCheck.id });
  assert.equal(targetBackOff.stateAfter.pendingCheck, null);
  assert.equal(targetBackOff.stateAfter.pressures[0].clock.filled, 0);
  assert.deepEqual(targetBackOff.stateAfter.causeLog, []);
  const targetNode = host.documents
    .peek(progressIdFor(campaignId))
    .data.nodes.find((node) => node.turnId === backOffTurnId);
  assert.equal(targetNode.revealedCheckId, null);

  const regenStart = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/regenerate`,
    regenerateBody("req-backoff-regen", backOffTurnId, "req-back-off"),
  );
  assert.equal(regenStart.status, 202, JSON.stringify(regenStart.body));
  const regenSettled = await waitForOpeningJob(host.invoke, regenStart.body.jobId);
  assert.equal(regenSettled.body.status, "committed", JSON.stringify(regenSettled.body));
  assert.equal(host.models.calls.chatComplete, 4);
  const siblingId = regenSettled.body.turnId;
  const sibling = host.documents.peek(siblingId).data;
  assert.equal(sibling.kind, "back_off");
  assert.deepEqual(sibling.request, {
    kind: "back_off",
    parentRequestId: "req-try",
    expectedHeadRequestId: "req-back-off",
    regenerateTargetRequestId: "req-back-off",
    checkId: pendingCheck.id,
  });
  assert.equal(sibling.stateAfter.rngKey, targetBackOff.stateAfter.rngKey);
  assert.equal(sibling.roll, null);
  assert.deepEqual(sibling.backOff, { checkId: pendingCheck.id });
  assert.equal(sibling.response.check, undefined);
  assert.equal(sibling.stateAfter.pendingCheck, null);
  assert.equal(sibling.stateAfter.pressures[0].clock.filled, 0);
  assert.deepEqual(sibling.stateAfter.causeLog, []);
  assert.equal(canonicalJson(sibling.stateAfter), canonicalJson(targetBackOff.stateAfter));
  const siblingNode = host.documents
    .peek(progressIdFor(campaignId))
    .data.nodes.find((node) => node.turnId === siblingId);
  assert.equal(siblingNode.revealedCheckId, null);
  assert.equal(siblingNode.versionKey, targetBackOff.stateAfter.rngKey);

  const view = await host.invoke("GET", `/campaigns/${campaignId}/turns/${siblingId}`);
  assert.equal(view.status, 200, JSON.stringify(view.body));
  assert.equal(view.body.turn.roll, null);
  assert.equal(view.body.turn.check, null);
  assert.equal(view.body.turn.stateAfter.pendingCheck, null);
  assert.equal(JSON.stringify(view.body).includes('"dice"'), false);
  assert.equal(JSON.stringify(view.body).includes('"band"'), false);
});

test("history reports a stale inflight as not busy and a head move clears it", async (t) => {
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: (_messages, _options, callNumber) => {
          if (callNumber === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          return responseOk(actResponse());
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");
  const target = await commitAct(host.invoke, campaignId, "req-act-1", "req-open", {
    kind: "say",
    text: "One.",
  });
  const progressId = progressIdFor(campaignId);
  const progressRecord = host.documents.peek(progressId);
  const stale = structuredClone(progressRecord.data);
  stale.inflight = {
    requestId: "req-stale-act",
    requestHash: "a".repeat(64),
    turnId: "tavola:turn:00000000-0000-4000-8000-0000000000ff",
    kind: "act",
    parentId: opened.turnId,
    guardHeadTurnId: opened.turnId,
    regenerateTargetId: null,
    startedAt: NOW,
  };
  await host.documents.store.update({
    id: progressRecord.id,
    packageId: "tavola",
    expectedRevision: progressRecord.revision,
    name: progressRecord.name,
    description: "",
    data: stale,
    updatedAt: NOW,
  });
  const callsBefore = host.models.calls.chatComplete;
  host.documents.resetCalls();
  const history = await host.invoke("GET", `/campaigns/${campaignId}/history`);
  assert.equal(history.status, 200, JSON.stringify(history.body));
  assert.equal(history.body.busy, null);
  assert.equal(history.body.staleInflight, true);
  assert.equal(history.body.inflight.requestId, "req-stale-act");
  assert.deepEqual(turnReadCalls(host.documents), []);

  const moved = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/head`,
    headBody("req-act-1", "branch", { turnId: opened.turnId }),
  );
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.body.headTurnId, opened.turnId);
  assert.equal(host.models.calls.chatComplete, callsBefore);
  const afterMove = host.documents.peek(progressId).data;
  assert.equal(afterMove.headTurnId, opened.turnId);
  assert.equal(afterMove.inflight, null);
  assert.ok(afterMove.interrupted.some((entry) => entry.requestId === "req-stale-act"));
});

test("a null head with surviving nodes allows branch and save-point moves with a null expected head", async (t) => {
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: (_messages, _options, callNumber) => {
          if (callNumber === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          return responseOk(actResponse());
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");
  const target = await commitAct(host.invoke, campaignId, "req-act-1", "req-open", {
    kind: "say",
    text: "One.",
  });
  const campaignRevision = host.documents.peek(campaignId).revision;
  const added = await addSavePoint(host.invoke, campaignId, campaignRevision, "Gate", target.turnId);
  assert.equal(added.status, 200, JSON.stringify(added.body));
  const savePointId = added.body.campaign.savePoints[0].id;

  const progressId = progressIdFor(campaignId);
  const progressRecord = host.documents.peek(progressId);
  const nullHead = structuredClone(progressRecord.data);
  nullHead.headTurnId = null;
  await host.documents.store.update({
    id: progressRecord.id,
    packageId: "tavola",
    expectedRevision: progressRecord.revision,
    name: progressRecord.name,
    description: "",
    data: nullHead,
    updatedAt: NOW,
  });

  const history = await host.invoke("GET", `/campaigns/${campaignId}/history`);
  assert.equal(history.status, 200, JSON.stringify(history.body));
  assert.equal(history.body.headTurnId, null);
  assert.equal(history.body.headRequestId, null);
  assert.equal(history.body.path.length, 0);
  assert.ok(history.body.branches.some((branch) => branch.turnId === target.turnId));

  const version = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/head`,
    headBody(null, "version", { turnId: target.turnId }),
  );
  assert.equal(version.status, 409, JSON.stringify(version.body));
  assert.equal(version.body.error, "head_conflict");

  const stringHead = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/head`,
    headBody("req-act-1", "branch", { turnId: target.turnId }),
  );
  assert.equal(stringHead.status, 409, JSON.stringify(stringHead.body));
  assert.equal(stringHead.body.error, "head_conflict");

  const branch = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/head`,
    headBody(null, "branch", { turnId: target.turnId }),
  );
  assert.equal(branch.status, 200, JSON.stringify(branch.body));
  assert.equal(branch.body.headTurnId, target.turnId);
  assert.equal(branch.body.headRequestId, "req-act-1");

  const progressAgain = host.documents.peek(progressId);
  const nullHeadAgain = structuredClone(progressAgain.data);
  nullHeadAgain.headTurnId = null;
  await host.documents.store.update({
    id: progressAgain.id,
    packageId: "tavola",
    expectedRevision: progressAgain.revision,
    name: progressAgain.name,
    description: "",
    data: nullHeadAgain,
    updatedAt: NOW,
  });
  const load = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/head`,
    headBody(null, "save_point", { savePointId }),
  );
  assert.equal(load.status, 200, JSON.stringify(load.body));
  assert.equal(load.body.headTurnId, target.turnId);
  assert.equal(load.body.headRequestId, "req-act-1");
});

test("regenerating a Turn that was itself a regeneration keeps the same key and check", async (t) => {
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: (_messages, _options, callNumber) => {
          if (callNumber === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          if (callNumber === 2) return responseOk(actResponse({ check: { ...CHECK_OFFER } }));
          return responseOk(actResponse());
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");
  const action = { kind: "try", text: "Force the lock." };
  const target = await commitAct(host.invoke, campaignId, "req-try", "req-open", action);
  const targetTurn = host.documents.peek(target.turnId).data;
  const pendingCheck = targetTurn.stateAfter.pendingCheck;
  assert.ok(pendingCheck);

  const firstStart = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/regenerate`,
    regenerateBody("req-regen-1", target.turnId, "req-try"),
  );
  assert.equal(firstStart.status, 202, JSON.stringify(firstStart.body));
  const firstSettled = await waitForOpeningJob(host.invoke, firstStart.body.jobId);
  assert.equal(firstSettled.body.status, "committed", JSON.stringify(firstSettled.body));
  const firstId = firstSettled.body.turnId;

  const secondStart = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/regenerate`,
    regenerateBody("req-regen-2", firstId, "req-regen-1"),
  );
  assert.equal(secondStart.status, 202, JSON.stringify(secondStart.body));
  const secondSettled = await waitForOpeningJob(host.invoke, secondStart.body.jobId);
  assert.equal(secondSettled.body.status, "committed", JSON.stringify(secondSettled.body));
  assert.equal(host.models.calls.chatComplete, 4, "neither regeneration needs a repair");
  const secondId = secondSettled.body.turnId;
  const secondTurn = host.documents.peek(secondId).data;
  assert.equal(secondTurn.parentId, opened.turnId);
  assert.equal(secondTurn.kind, "act");
  assert.equal(secondTurn.storyPoint, targetTurn.storyPoint);
  assert.deepEqual(secondTurn.request, {
    kind: "act",
    parentRequestId: "req-open",
    expectedHeadRequestId: "req-regen-1",
    regenerateTargetRequestId: "req-regen-1",
    action,
  });
  assert.equal(secondTurn.stateAfter.rngKey, targetTurn.stateAfter.rngKey);
  assert.deepEqual(secondTurn.stateAfter.pendingCheck, pendingCheck);
  assert.deepEqual(secondTurn.response.check, pendingCheck.offer);
  const progress = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(progress.headTurnId, secondId);
  const headNode = progress.nodes.find((node) => node.turnId === secondId);
  assert.equal(headNode.versionKey, targetTurn.stateAfter.rngKey);
  assert.equal(headNode.offeredCheckId, pendingCheck.id);
  const group = progress.nodes.filter(
    (node) =>
      node.parentId === opened.turnId &&
      node.versionKey === targetTurn.stateAfter.rngKey &&
      node.kind !== "correction",
  );
  assert.deepEqual(new Set(group.map((node) => node.turnId)), new Set([target.turnId, firstId, secondId]));
});

test("History keeps deep branch tips when head versions crowd the branch list", async (t) => {
  const host = finishHost(t, await setup());
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const progressId = progressIdFor(campaignId);
  const turnId = (n) => `tavola:turn:00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const node = (input) => ({
    parentId: null,
    kind: "act",
    requestId: "req-node",
    requestHash: "a".repeat(64),
    versionKey: "0".repeat(32),
    storyPoint: 1,
    recap: "Recap.",
    createdAt: "2026-12-15T00:00:00.000Z",
    schemaVersion: 1,
    rulesVersion: 1,
    offeredCheckId: null,
    revealedCheckId: null,
    ...input,
  });
  const rootId = turnId(1);
  const pathActId = turnId(2);
  const headId = turnId(3);
  const oldVersionId = turnId(30);
  const oldChildId = turnId(31);
  const deepTipId = turnId(32);
  const nodes = [
    node({
      turnId: rootId,
      parentId: null,
      kind: "opening",
      requestId: "req-open",
      versionKey: "1".repeat(32),
      storyPoint: 1,
      createdAt: "2026-12-15T00:00:00.000Z",
    }),
    node({
      turnId: pathActId,
      parentId: rootId,
      kind: "act",
      requestId: "req-path",
      versionKey: "2".repeat(32),
      storyPoint: 2,
      createdAt: "2026-12-15T00:00:01.000Z",
    }),
    node({
      turnId: headId,
      parentId: pathActId,
      kind: "act",
      requestId: "req-head",
      versionKey: "3".repeat(32),
      storyPoint: 3,
      createdAt: "2026-12-15T00:00:02.000Z",
    }),
  ];
  for (let index = 1; index <= 21; index += 1) {
    nodes.push(
      node({
        turnId: turnId(100 + index),
        parentId: pathActId,
        kind: "act",
        requestId: `req-version-${index}`,
        versionKey: "3".repeat(32),
        storyPoint: 3,
        createdAt: `2026-12-15T01:00:${String(index).padStart(2, "0")}.000Z`,
      }),
    );
  }
  nodes.push(
    node({
      turnId: oldVersionId,
      parentId: rootId,
      kind: "act",
      requestId: "req-old-version",
      versionKey: "2".repeat(32),
      storyPoint: 2,
      createdAt: "2026-12-14T23:00:00.000Z",
    }),
    node({
      turnId: oldChildId,
      parentId: oldVersionId,
      kind: "act",
      requestId: "req-old-child",
      versionKey: "4".repeat(32),
      storyPoint: 3,
      createdAt: "2026-12-14T23:01:00.000Z",
    }),
    node({
      turnId: deepTipId,
      parentId: oldChildId,
      kind: "act",
      requestId: "req-deep-tip",
      versionKey: "5".repeat(32),
      storyPoint: 4,
      createdAt: "2026-12-15T00:05:00.000Z",
    }),
  );
  for (let index = 1; index <= 22; index += 1) {
    nodes.push(
      node({
        turnId: turnId(200 + index),
        parentId: rootId,
        kind: "act",
        requestId: `req-side-${index}`,
        versionKey: `${(index + 10).toString(16).padStart(2, "0")}`.repeat(16),
        storyPoint: 2,
        createdAt: `2026-12-14T22:${String(index).padStart(2, "0")}:00.000Z`,
      }),
    );
  }
  await host.documents.store.create({
    id: progressId,
    packageId: "tavola",
    kind: "progress",
    name: "Progress",
    description: "",
    data: {
      schemaVersion: 1,
      campaignId,
      headTurnId: headId,
      nodes,
      inflight: null,
      interrupted: [],
      turnLost: null,
    },
    createdAt: NOW,
    updatedAt: NOW,
  });
  const history = await host.invoke("GET", `/campaigns/${campaignId}/history`);
  assert.equal(history.status, 200, JSON.stringify(history.body));
  assert.equal(history.body.path.length, 3);
  assert.equal(history.body.path[2].turnId, headId);
  assert.equal(history.body.path[2].versionCount, 22);
  assert.equal(history.body.branches.length, 20);
  assert.equal(history.body.branches[0].turnId, deepTipId);
  assert.equal(
    history.body.branches.some(
      (branch) => branch.turnId === headId || history.body.path[2].versionTurnIds.includes(branch.turnId),
    ),
    false,
  );
  assert.equal(history.body.branchesTruncated, 3);
});

test("History, head move, and save-point routes refuse an importing campaign without writes", async (t) => {
  const host = finishHost(t, await setup());
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const campaignRecord = host.documents.peek(campaignId);
  const importing = structuredClone(campaignRecord.data);
  importing.lifecycle = "importing";
  await host.documents.store.update({
    id: campaignRecord.id,
    packageId: "tavola",
    expectedRevision: campaignRecord.revision,
    name: campaignRecord.name,
    description: "",
    data: importing,
    updatedAt: NOW,
  });
  const campaignRevision = host.documents.peek(campaignId).revision;
  const turnId = "tavola:turn:00000000-0000-4000-8000-000000000010";
  const progressId = progressIdFor(campaignId);
  await host.documents.store.create({
    id: progressId,
    packageId: "tavola",
    kind: "progress",
    name: "Progress",
    description: "",
    data: {
      schemaVersion: 1,
      campaignId,
      headTurnId: turnId,
      nodes: [
        {
          turnId,
          parentId: null,
          kind: "opening",
          requestId: "req-open",
          requestHash: "a".repeat(64),
          versionKey: "a".repeat(32),
          storyPoint: 1,
          recap: "Opening.",
          createdAt: NOW,
          schemaVersion: 1,
          rulesVersion: 1,
          offeredCheckId: null,
          revealedCheckId: null,
        },
      ],
      inflight: null,
      interrupted: [],
      turnLost: null,
    },
    createdAt: NOW,
    updatedAt: NOW,
  });
  const progressBefore = canonicalJson(host.documents.peek(progressId).data);
  const progressRevision = host.documents.peek(progressId).revision;
  const campaignBefore = canonicalJson(host.documents.peek(campaignId).data);
  host.documents.resetCalls();
  const cases = [
    ["history", () => host.invoke("GET", `/campaigns/${campaignId}/history`)],
    [
      "head",
      () => host.invoke("POST", `/campaigns/${campaignId}/head`, headBody("req-open", "branch", { turnId })),
    ],
    ["save point add", () => addSavePoint(host.invoke, campaignId, campaignRevision, "Gate", turnId)],
    [
      "save point rename",
      () =>
        host.invoke("PATCH", `/campaigns/${campaignId}/save-points/tavola:savepoint:one`, {
          expectedRevision: campaignRevision,
          name: "Renamed",
        }),
    ],
    [
      "save point remove",
      () =>
        host.invoke("POST", `/campaigns/${campaignId}/save-points/tavola:savepoint:one/remove`, {
          expectedRevision: campaignRevision,
        }),
    ],
  ];
  for (const [label, invoke] of cases) {
    const response = await invoke();
    assert.equal(response.status, 409, `${label}: ${JSON.stringify(response.body)}`);
    assert.equal(response.body.error, "not_ready", label);
    assert.ok(response.body.message.length <= 300, label);
  }
  assert.equal(host.documents.peek(campaignId).revision, campaignRevision);
  assert.equal(canonicalJson(host.documents.peek(campaignId).data), campaignBefore);
  assert.equal(host.documents.peek(progressId).revision, progressRevision);
  assert.equal(canonicalJson(host.documents.peek(progressId).data), progressBefore);
  assert.equal(turnWriteCalls(host.documents).length, 0);
  assert.equal(
    host.documents.calls.callLog.filter(
      (entry) => entry.op === "create" || entry.op === "update" || entry.op === "remove",
    ).length,
    0,
  );
});
