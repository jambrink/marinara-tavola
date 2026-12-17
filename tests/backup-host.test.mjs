import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { BACKUP_MAX_BYTES } from "../src/core/backup.ts";
import { canonicalJson } from "../src/core/canonical.ts";
import { createTavolaService } from "../src/server/service.ts";
import { registerTavolaRoutes } from "../src/server/routes.ts";
import {
  campaignBody,
  createFakeApp,
  createFakeDocuments,
  createFakeLanguageModels,
  createFakeLogger,
  actResponse,
  defaultOpeningResponse,
  finishHost,
  progressIdFor,
  responseOk,
  turnListCalls,
  waitForCondition,
  waitForOpeningJob,
  writeCounts,
} from "./fake-host.mjs";

const NOW = "2026-12-15T00:00:00.000Z";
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

function fixedUuidSequence(start = 1) {
  let next = start - 1;
  return () => `00000000-0000-4000-8000-${String((next += 1)).padStart(12, "0")}`;
}

async function setup(handler = defaultHandler, options = {}) {
  const documents = createFakeDocuments();
  const models = createFakeLanguageModels({
    "conn-1": { chat: handler },
  });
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
    fakeApp,
    routes: fakeApp.routes,
    invoke: fakeApp.invoke,
    cleanup: () => service.dispose(),
  };
}

function defaultHandler(_messages, _options, callNumber) {
  if (callNumber === 1) return { content: defaultOpeningResponse(), finishReason: "stop" };
  return responseOk(actResponse());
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

async function commitAct(invoke, campaignId, requestId, expectedHeadRequestId, action) {
  const started = await invoke("POST", `/campaigns/${campaignId}/turns`, {
    requestId,
    expectedHeadRequestId,
    action,
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForOpeningJob(invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  return { jobId: started.body.jobId, turnId: settled.body.turnId, requestId };
}

async function commitCorrection(invoke, campaignId, requestId, expectedHeadRequestId, edits) {
  const response = await invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId,
    expectedHeadRequestId,
    edits,
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return { turnId: response.body.turnId, requestId };
}

async function commitRegenerate(invoke, campaignId, requestId, targetTurnId, expectedHeadRequestId) {
  const started = await invoke("POST", `/campaigns/${campaignId}/regenerate`, {
    requestId,
    targetTurnId,
    expectedHeadRequestId,
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForOpeningJob(invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  return { jobId: started.body.jobId, turnId: settled.body.turnId, requestId };
}

async function commitRoll(invoke, campaignId, requestId, expectedHeadRequestId, checkId) {
  const started = await invoke("POST", `/campaigns/${campaignId}/roll`, {
    requestId,
    expectedHeadRequestId,
    checkId,
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForOpeningJob(invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  return { jobId: started.body.jobId, turnId: settled.body.turnId, requestId };
}

async function moveHead(invoke, campaignId, expectedHeadRequestId, mode, fields = {}) {
  const response = await invoke("POST", `/campaigns/${campaignId}/head`, {
    expectedHeadRequestId,
    mode,
    ...fields,
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
}

async function addSavePoint(invoke, campaignId, name, turnId) {
  const detail = await invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  const response = await invoke("POST", `/campaigns/${campaignId}/save-points`, {
    expectedRevision: detail.body.revision,
    name,
    turnId,
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
}

function callCount(documents, op, predicate = () => true) {
  return documents.calls.callLog.filter((entry) => entry.op === op && predicate(entry)).length;
}

async function exportEnvelope(invoke, campaignId) {
  const response = await invoke("GET", `/campaigns/${campaignId}/backup`);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
}

function nodeForRequest(progress, requestId) {
  const node = progress.nodes.find((entry) => entry.requestId === requestId);
  assert.ok(node, `missing node for ${requestId}`);
  return node;
}

function normalizeBackupEnvelope(envelope) {
  const requestByTurn = new Map(envelope.progress.nodes.map((node) => [node.turnId, node.requestId]));
  return {
    campaign: {
      title: envelope.campaign.title,
      premise: envelope.campaign.premise,
      tone: envelope.campaign.tone,
      writingDirections: envelope.campaign.writingDirections,
      playerName: envelope.campaign.playerName,
      playerDescription: envelope.campaign.playerDescription,
      contentBoundaries: envelope.campaign.contentBoundaries,
      recordsConnectionId: envelope.campaign.recordsConnectionId,
      openingPlan: envelope.campaign.openingPlan,
      narratorConnectionId: envelope.campaign.narratorConnectionId,
      seed: envelope.campaign.seed,
      rulesVersion: envelope.campaign.rulesVersion,
      lifecycle: envelope.campaign.lifecycle,
      createdAt: envelope.campaign.createdAt,
      savePoints: envelope.campaign.savePoints.map((savePoint) => ({
        id: savePoint.id,
        name: savePoint.name,
        createdAt: savePoint.createdAt,
        requestId: requestByTurn.get(savePoint.turnId),
      })),
    },
    progress: {
      headRequestId:
        envelope.progress.headTurnId === null
          ? null
          : (requestByTurn.get(envelope.progress.headTurnId) ?? null),
      nodes: envelope.progress.nodes.map((node) => ({
        kind: node.kind,
        parentRequestId: node.parentId === null ? null : requestByTurn.get(node.parentId),
        requestId: node.requestId,
        requestHash: node.requestHash,
        versionKey: node.versionKey,
        storyPoint: node.storyPoint,
        recap: node.recap,
        createdAt: node.createdAt,
        schemaVersion: node.schemaVersion,
        rulesVersion: node.rulesVersion,
        offeredCheckId: node.offeredCheckId,
        revealedCheckId: node.revealedCheckId,
      })),
    },
    turns: envelope.progress.nodes.map((node) => {
      const turn = envelope.turns.find((entry) => entry.id === node.turnId);
      assert.ok(turn, `missing turn for ${node.requestId}`);
      return {
        kind: turn.kind,
        requestId: turn.requestId,
        requestHash: turn.requestHash,
        request: turn.request,
        parentRequestId: turn.parentId === null ? null : requestByTurn.get(turn.parentId),
        storyPoint: turn.storyPoint,
        rulesVersion: turn.rulesVersion,
        response: turn.response,
        roll: turn.roll,
        backOff: turn.backOff,
        move: turn.move,
        operations: turn.operations,
        notices: turn.notices,
        model: turn.model,
        stateAfter: turn.stateAfter,
        createdAt: turn.createdAt,
      };
    }),
  };
}

function treeHandler(_messages, _options, callNumber) {
  switch (callNumber) {
    case 1:
      return { content: defaultOpeningResponse(), finishReason: "stop" };
    case 2:
      return responseOk(actResponse({ recap: "Act one." }));
    case 3:
      return responseOk(actResponse({ recap: "Act two." }));
    case 4:
      return responseOk(
        actResponse({
          recap: "Try gate.",
          check: { ...CHECK_OFFER },
          moveAck: { moveId: "move:4:pressure:1", outcome: "deferred" },
        }),
      );
    case 5:
      return responseOk(
        actResponse({
          recap: "Regenerated try.",
          moveAck: { moveId: "move:4:pressure:1", outcome: "deferred" },
        }),
      );
    case 6:
      return responseOk(actResponse({ recap: "Roll resolved." }));
    case 7:
      return responseOk(actResponse({ recap: "Branch act." }));
    default:
      return responseOk(
        actResponse({
          recap: "Branch try.",
          check: { ...CHECK_OFFER },
          moveAck: { moveId: "move:4:pressure:1", outcome: "shown" },
        }),
      );
  }
}

test("campaign backup round trip preserves deterministic state, alternatives, saves, and hidden import rules", async (t) => {
  const source = finishHost(t, await setup(treeHandler));
  const created = await createCampaign(source.invoke);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(source.invoke, campaignId, "req-open");
  const a1 = await commitAct(source.invoke, campaignId, "req-act-1", "req-open", {
    kind: "say",
    text: "One.",
  });
  const a2 = await commitAct(source.invoke, campaignId, "req-act-2", a1.requestId, {
    kind: "say",
    text: "Two.",
  });
  const a3 = await commitAct(source.invoke, campaignId, "req-try-a", a2.requestId, {
    kind: "try",
    text: "Force the gate.",
  });
  const a3Turn = source.documents.peek(a3.turnId).data;
  const checkId = a3Turn.stateAfter.pendingCheck.id;
  const correction = await commitCorrection(source.invoke, campaignId, "req-corr-a", a3.requestId, [
    { kind: "npc", id: "npc:1", changes: { summary: "Corrected." } },
  ]);
  const sibling = await commitRegenerate(
    source.invoke,
    campaignId,
    "req-regen-try",
    a3.turnId,
    correction.requestId,
  );
  const siblingTurn = source.documents.peek(sibling.turnId).data;
  assert.equal(siblingTurn.parentId, a2.turnId);
  assert.equal(siblingTurn.stateAfter.rngKey, a3Turn.stateAfter.rngKey);
  const roll = await commitRoll(source.invoke, campaignId, "req-roll", sibling.requestId, checkId);
  const savePointS = await addSavePoint(source.invoke, campaignId, "Pending gate", sibling.turnId);
  assert.equal(savePointS.campaign.savePoints.length, 1);
  const savePointSId = savePointS.campaign.savePoints[0].id;

  await moveHead(source.invoke, campaignId, roll.requestId, "branch", { turnId: a1.turnId });
  const branch = await commitAct(source.invoke, campaignId, "req-branch-b", a1.requestId, {
    kind: "say",
    text: "Branch.",
  });
  const branchTry = await commitAct(source.invoke, campaignId, "req-try-branch-t", branch.requestId, {
    kind: "try",
    text: "Branch try.",
  });
  const branchTryTurn = source.documents.peek(branchTry.turnId).data;
  const savePointT = await addSavePoint(source.invoke, campaignId, "Branch check", branchTry.turnId);
  assert.equal(savePointT.campaign.savePoints.length, 2);
  await moveHead(source.invoke, campaignId, branchTry.requestId, "save_point", {
    savePointId: savePointSId,
  });
  const sourceProgress = source.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(sourceProgress.headTurnId, sibling.turnId);

  const envelope = await exportEnvelope(source.invoke, campaignId);
  assert.equal(envelope.format, "tavola-campaign-backup");
  assert.equal(envelope.formatVersion, 2);
  assert.equal(envelope.campaign.narratorConnectionId, null);
  assert.equal(envelope.campaign.lifecycle, "ready");
  assert.equal(envelope.progress.nodes.length, 9);
  assert.equal(envelope.turns.length, 9);
  assert.equal(envelope.turns.filter((turn) => turn.kind === "correction").length, 1);
  assert.equal(envelope.progress.nodes.filter((node) => node.revealedCheckId !== null).length, 1);
  assert.equal(JSON.stringify(envelope).includes("conn-1"), false);
  const oldIds = [campaignId, ...envelope.progress.nodes.map((node) => node.turnId)];
  const target = finishHost(
    t,
    await setup((_messages, _options, callNumber) => {
      if (callNumber === 1) return responseOk(actResponse({ recap: "Imported regeneration." }));
      return responseOk(actResponse({ recap: "Fresh act." }));
    }),
  );
  target.documents.resetCalls();
  const importedResponse = await target.invoke("POST", "/campaigns/import", envelope);
  assert.equal(importedResponse.status, 201, JSON.stringify(importedResponse.body));
  const importedCampaignId = importedResponse.body.campaign.id;
  assert.notEqual(importedCampaignId, campaignId);
  assert.equal(importedResponse.body.revision, 2);
  assert.equal(importedResponse.body.campaign.lifecycle, "ready");
  assert.equal(importedResponse.body.campaign.narratorConnectionId, null);
  assert.equal(importedResponse.body.campaign.savePoints.length, 2);
  assert.equal(importedResponse.body.campaign.savePoints[0].name, "Pending gate");
  assert.equal(importedResponse.body.campaign.savePoints[1].name, "Branch check");
  const targetSerialized = JSON.stringify([...target.documents.records.values()]);
  for (const oldId of oldIds) assert.equal(targetSerialized.includes(oldId), false);
  const progressId = progressIdFor(importedCampaignId);
  const importedProgress = target.documents.peek(progressId).data;
  assert.equal(importedProgress.nodes.length, 9);
  for (const savePoint of importedResponse.body.campaign.savePoints) {
    assert.ok(importedProgress.nodes.some((node) => node.turnId === savePoint.turnId));
  }
  const importedS = nodeForRequest(importedProgress, "req-regen-try");
  const importedA3 = nodeForRequest(importedProgress, "req-try-a");
  const importedT = nodeForRequest(importedProgress, "req-try-branch-t");
  const importedB = nodeForRequest(importedProgress, "req-branch-b");
  const importedA1 = nodeForRequest(importedProgress, "req-act-1");
  const importedCorrection = nodeForRequest(importedProgress, "req-corr-a");
  assert.equal(importedProgress.headTurnId, importedS.turnId);
  const importedTargetT = target.documents.peek(importedT.turnId).data;
  assert.equal(importedTargetT.requestId, "req-try-branch-t");
  assert.equal(importedTargetT.stateAfter.pendingCheck.id, branchTryTurn.stateAfter.pendingCheck.id);
  assert.deepEqual(importedTargetT.move, branchTryTurn.move);

  // Same-ID replay of a source regenerate request returns the imported sibling
  // with no provider call and no write.
  target.documents.resetCalls();
  const replayRegenerate = await target.invoke("POST", `/campaigns/${importedCampaignId}/regenerate`, {
    requestId: "req-regen-try",
    targetTurnId: importedA3.turnId,
    expectedHeadRequestId: "req-corr-a",
  });
  assert.equal(replayRegenerate.status, 200, JSON.stringify(replayRegenerate.body));
  assert.deepEqual(replayRegenerate.body, { status: "committed", turnId: importedS.turnId });
  assert.deepEqual(writeCounts(target.documents), { create: 0, update: 0, remove: 0 });
  assert.equal(target.models.calls.chatComplete, 0);

  // Same-ID replay of a source correction request returns the imported
  // correction with no provider call and no write.
  target.documents.resetCalls();
  const replayCorrection = await target.invoke("POST", `/campaigns/${importedCampaignId}/corrections`, {
    requestId: "req-corr-a",
    expectedHeadRequestId: "req-try-a",
    edits: [{ kind: "npc", id: "npc:1", changes: { summary: "Corrected." } }],
  });
  assert.equal(replayCorrection.status, 200, JSON.stringify(replayCorrection.body));
  assert.deepEqual(replayCorrection.body, { status: "committed", turnId: importedCorrection.turnId });
  assert.deepEqual(writeCounts(target.documents), { create: 0, update: 0, remove: 0 });
  assert.equal(target.models.calls.chatComplete, 0);

  // Import has no Connection and refuses model actions without writes.
  const progressBeforeNull = canonicalJson(target.documents.peek(progressId).data);
  const progressRevisionBeforeNull = target.documents.peek(progressId).revision;
  target.documents.resetCalls();
  const importedHeadNode = importedProgress.nodes.find((node) => node.turnId === importedProgress.headTurnId);
  const nullRegenerate = await target.invoke("POST", `/campaigns/${importedCampaignId}/regenerate`, {
    requestId: "req-null-regen",
    targetTurnId: importedT.turnId,
    expectedHeadRequestId: importedHeadNode.requestId,
  });
  assert.equal(nullRegenerate.status, 400, JSON.stringify(nullRegenerate.body));
  assert.equal(nullRegenerate.body.error, "connection_missing");
  assert.deepEqual(writeCounts(target.documents), { create: 0, update: 0, remove: 0 });
  assert.equal(target.models.calls.chatComplete, 0);

  const movedToBranch = await moveHead(
    target.invoke,
    importedCampaignId,
    importedHeadNode.requestId,
    "branch",
    { turnId: importedB.turnId },
  );
  assert.equal(movedToBranch.headRequestId, "req-branch-b");
  const progressBeforeNullAct = canonicalJson(target.documents.peek(progressId).data);
  const progressRevisionBeforeNullAct = target.documents.peek(progressId).revision;
  target.documents.resetCalls();
  const nullAct = await target.invoke("POST", `/campaigns/${importedCampaignId}/turns`, {
    requestId: "req-null-act",
    expectedHeadRequestId: "req-branch-b",
    action: { kind: "say", text: "No connection." },
  });
  assert.equal(nullAct.status, 400, JSON.stringify(nullAct.body));
  assert.equal(nullAct.body.error, "connection_missing");
  assert.deepEqual(writeCounts(target.documents), { create: 0, update: 0, remove: 0 });
  assert.equal(target.documents.peek(progressId).revision, progressRevisionBeforeNullAct);
  assert.equal(canonicalJson(target.documents.peek(progressId).data), progressBeforeNullAct);
  assert.equal(target.models.calls.chatComplete, 0);

  const patchedConnection = await target.invoke("PATCH", `/campaigns/${importedCampaignId}`, {
    expectedRevision: importedResponse.body.revision,
    narratorConnectionId: "conn-1",
  });
  assert.equal(patchedConnection.status, 200, JSON.stringify(patchedConnection.body));
  assert.equal(patchedConnection.body.campaign.narratorConnectionId, "conn-1");

  // Post-import regenerate keeps the target check, dice, move, and key.
  const regenerated = await commitRegenerate(
    target.invoke,
    importedCampaignId,
    "req-regen-imported",
    importedT.turnId,
    "req-branch-b",
  );
  assert.equal(target.models.calls.chatComplete, 1);
  const regeneratedTurn = target.documents.peek(regenerated.turnId).data;
  assert.equal(regeneratedTurn.kind, "act");
  assert.equal(regeneratedTurn.parentId, importedB.turnId);
  assert.equal(regeneratedTurn.storyPoint, importedTargetT.storyPoint);
  assert.equal(regeneratedTurn.stateAfter.rngKey, importedTargetT.stateAfter.rngKey);
  assert.equal(regeneratedTurn.request.regenerateTargetRequestId, "req-try-branch-t");
  assert.equal(canonicalJson(regeneratedTurn.stateAfter), canonicalJson(importedTargetT.stateAfter));
  assert.equal(
    canonicalJson(regeneratedTurn.stateAfter.pendingCheck),
    canonicalJson(importedTargetT.stateAfter.pendingCheck),
  );
  assert.deepEqual(regeneratedTurn.move, importedTargetT.move);

  // Same-ID replay returns the imported Turn without a model call.
  const replay = await target.invoke("POST", `/campaigns/${importedCampaignId}/turns`, {
    requestId: "req-try-branch-t",
    expectedHeadRequestId: "req-branch-b",
    action: { kind: "try", text: "Branch try." },
  });
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.deepEqual(replay.body, { status: "committed", turnId: importedT.turnId });
  assert.equal(target.models.calls.chatComplete, 1);

  // The global revealed-check refusal still applies after import.
  const regeneratedHead = nodeForRequest(target.documents.peek(progressId).data, "req-regen-imported");
  const refused = await target.invoke("POST", `/campaigns/${importedCampaignId}/regenerate`, {
    requestId: "req-revealed-refused",
    targetTurnId: importedA3.turnId,
    expectedHeadRequestId: regeneratedHead.requestId,
  });
  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.equal(refused.body.error, "regenerate_revealed");
  assert.equal(target.models.calls.chatComplete, 1);

  // A new Act receives a fresh key derived from the preserved seed and new id.
  await moveHead(target.invoke, importedCampaignId, regeneratedHead.requestId, "branch", {
    turnId: importedB.turnId,
  });
  const freshAct = await commitAct(target.invoke, importedCampaignId, "req-after-import", "req-branch-b", {
    kind: "say",
    text: "After import.",
  });
  assert.equal(target.models.calls.chatComplete, 2);
  const freshTurn = target.documents.peek(freshAct.turnId).data;
  const seed = target.documents.peek(importedCampaignId).data.seed;
  assert.equal(freshTurn.stateAfter.rngKey, expectedRngKey(seed, freshAct.turnId));
  const importedKeys = new Set(envelope.turns.map((turn) => turn.stateAfter.rngKey));
  assert.equal(importedKeys.has(freshTurn.stateAfter.rngKey), false);
  const importedA1Turn = target.documents.peek(importedA1.turnId).data;
  assert.equal(
    importedA1Turn.stateAfter.rngKey,
    envelope.turns.find((turn) => turn.requestId === "req-act-1").stateAfter.rngKey,
  );
  assert.equal(
    callCount(target.documents, "list", (entry) => entry.kind === "turn"),
    0,
  );
});

test("imported empty drafts refuse an opening with no Connection and no writes", async (t) => {
  const source = finishHost(t, await setup());
  const sourceCampaignId = "tavola:campaign:00000000-0000-4000-8000-0000000000a1";
  const v1 = {
    schemaVersion: 1,
    id: sourceCampaignId,
    title: "Flooded City",
    premise: "A river city floods while the locks stay closed.",
    tone: "hopeful mystery",
    playerName: "Mira",
    playerDescription: "A ferry pilot.",
    narratorConnectionId: "conn-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  await source.documents.store.create({
    id: sourceCampaignId,
    packageId: "tavola",
    kind: "campaign",
    name: "Flooded City",
    description: "",
    data: v1,
    createdAt: NOW,
    updatedAt: NOW,
  });
  source.documents.resetCalls();
  const draftEnvelope = await exportEnvelope(source.invoke, sourceCampaignId);
  assert.equal(draftEnvelope.campaign.seed, null);
  assert.deepEqual(writeCounts(source.documents), { create: 0, update: 0, remove: 0 });
  assert.equal(source.documents.peek(sourceCampaignId).data.schemaVersion, 1);
  assert.deepEqual(draftEnvelope.progress, { schemaVersion: 1, headTurnId: null, nodes: [] });
  assert.deepEqual(draftEnvelope.turns, []);
  const target = finishHost(t, await setup());
  const imported = await target.invoke("POST", "/campaigns/import", draftEnvelope);
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  const campaignId = imported.body.campaign.id;
  assert.equal(imported.body.campaign.narratorConnectionId, null);
  assert.equal(target.documents.peek(campaignId).data.seed.length, 32);
  assert.equal(target.documents.peek(progressIdFor(campaignId)), null);
  target.documents.resetCalls();
  const opening = await target.invoke("POST", `/campaigns/${campaignId}/opening`, {
    requestId: "req-draft-open",
    expectedHeadRequestId: null,
  });
  assert.equal(opening.status, 400, JSON.stringify(opening.body));
  assert.equal(opening.body.error, "connection_missing");
  assert.deepEqual(writeCounts(target.documents), { create: 0, update: 0, remove: 0 });
  assert.equal(target.documents.peek(progressIdFor(campaignId)), null);
  assert.equal(target.models.calls.chatComplete, 0);
  const list = await target.invoke("GET", "/campaigns");
  assert.equal(list.status, 200);
  assert.equal(list.body.campaigns.length, 1);
  assert.equal(list.body.campaigns[0].state, "draft");
});

async function simpleExport(t) {
  const source = finishHost(t, await setup());
  const created = await createCampaign(source.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(source.invoke, campaignId, "req-open");
  await commitAct(source.invoke, campaignId, "req-act-1", "req-open", {
    kind: "say",
    text: "One.",
  });
  const envelope = await exportEnvelope(source.invoke, campaignId);
  assert.equal(envelope.turns.length, 2);
  return envelope;
}

test("export refuses missing, invalid, foreign, and lost turn bodies", async (t) => {
  const cases = [
    [
      "missing body",
      async (host, campaignId, turnId) => {
        const record = host.documents.peek(turnId);
        const removed = await host.documents.store.remove("tavola", turnId, record.revision);
        assert.equal(removed, true);
      },
    ],
    [
      "invalid body",
      async (host, _campaignId, turnId) => {
        const record = host.documents.records.get(`tavola\u0000${turnId}`);
        record.data = { schemaVersion: 1, id: turnId };
      },
    ],
    [
      "foreign campaign body",
      async (host, _campaignId, turnId) => {
        const record = host.documents.records.get(`tavola\u0000${turnId}`);
        record.data = {
          ...record.data,
          campaignId: "tavola:campaign:99999999-9999-4999-8999-999999999999",
        };
      },
    ],
    [
      "lost marker",
      async (host, campaignId) => {
        const progressId = progressIdFor(campaignId);
        const record = host.documents.peek(progressId);
        const data = structuredClone(record.data);
        data.nodes[0].lost = true;
        const updated = await host.documents.store.update({
          id: progressId,
          packageId: "tavola",
          expectedRevision: record.revision,
          name: record.name,
          description: "",
          data,
          updatedAt: NOW,
        });
        assert.ok(updated);
      },
    ],
  ];
  for (const [label, mutate] of cases) {
    const host = await setup();
    try {
      const created = await createCampaign(host.invoke);
      const campaignId = created.campaign.id;
      const opened = await openCampaign(host.invoke, campaignId, "req-open");
      await mutate(host, campaignId, opened.turnId);
      const response = await host.invoke("GET", `/campaigns/${campaignId}/backup`);
      assert.equal(response.status, 409, `${label}: ${JSON.stringify(response.body)}`);
      assert.equal(response.body.error, "backup_incomplete", label);
      assert.equal(response.body.count, 1, label);
      assert.deepEqual(response.body.lostTurnIds, [opened.turnId], label);
    } finally {
      host.cleanup();
    }
  }
});

test("export reports oversize backups and registers the exact import body limit", async (t) => {
  const host = finishHost(t, await setup(defaultHandler, { backupMaxBytes: 50 }));
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(host.invoke, campaignId, "req-open");
  const response = await host.invoke("GET", `/campaigns/${campaignId}/backup`);
  assert.equal(response.status, 413, JSON.stringify(response.body));
  assert.equal(response.body.error, "backup_too_large");
  assert.equal(response.body.maxBytes, 50);
  assert.ok(response.body.bytes > 50);
  assert.equal(Object.hasOwn(response.body, "format"), false);
  assert.equal(Object.hasOwn(response.body, "turns"), false);
  const importRoute = host.routes.find(
    (route) => route.method === "POST" && route.path === "/campaigns/import",
  );
  assert.ok(importRoute);
  assert.equal(importRoute.options.bodyLimit, BACKUP_MAX_BYTES);
  assert.equal(BACKUP_MAX_BYTES, 128 * 1024 * 1024);
  assert.ok(host.routes.some((route) => route.method === "GET" && route.path === "/campaigns/:id/backup"));
});

test("invalid imports are refused before any document write", async (t) => {
  const envelope = await simpleExport(t);
  const target = finishHost(t, await setup());
  const invalid = structuredClone(envelope);
  invalid.turns[0].move = { id: "move:1:pressure:1" };
  target.documents.resetCalls();
  const response = await target.invoke("POST", "/campaigns/import", invalid);
  assert.equal(response.status, 400, JSON.stringify(response.body));
  assert.equal(response.body.error, "invalid_backup");
  assert.ok(response.body.issues.length > 0 && response.body.issues.length <= 20);
  for (const entry of response.body.issues) {
    assert.deepEqual(Object.keys(entry).sort(), ["code", "path"]);
  }
  assert.deepEqual(writeCounts(target.documents), { create: 0, update: 0, remove: 0 });
  assert.equal(target.documents.records.size, 0);
  const notObject = await target.invoke("POST", "/campaigns/import", []);
  assert.equal(notObject.status, 400);
  assert.equal(notObject.body.error, "invalid_backup");
  assert.equal(target.documents.records.size, 0);
});

test("import rejects pending-state structural violations without partial writes", async (t) => {
  const openingPendingMove = structuredClone(await simpleExport(t));
  openingPendingMove.turns[0].stateAfter.pendingMove = {
    id: "move:1:pressure:1",
    pressureId: "pressure:1",
    text: "Close the gates",
    selectedStoryPoint: 1,
    deliveries: 0,
  };

  const handler = (_messages, _options, callNumber) => {
    if (callNumber === 1) return { content: defaultOpeningResponse(), finishReason: "stop" };
    if (callNumber === 2) return responseOk(actResponse({ recap: "Act one." }));
    return responseOk(actResponse({ recap: "Try gate.", check: { ...CHECK_OFFER } }));
  };
  const source = finishHost(t, await setup(handler));
  const created = await createCampaign(source.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(source.invoke, campaignId, "req-open");
  const acted = await commitAct(source.invoke, campaignId, "req-act-1", "req-open", {
    kind: "say",
    text: "One.",
  });
  const tried = await commitAct(source.invoke, campaignId, "req-try-a", acted.requestId, {
    kind: "try",
    text: "Force the gate.",
  });
  const corrected = await commitCorrection(source.invoke, campaignId, "req-corr-a", tried.requestId, [
    { kind: "npc", id: "npc:1", changes: { summary: "Corrected." } },
  ]);
  const actAfterCheck = structuredClone(await exportEnvelope(source.invoke, campaignId));
  const forged = actAfterCheck.turns.find((turn) => turn.requestId === "req-act-1");
  const correction = actAfterCheck.turns.find((turn) => turn.requestId === "req-corr-a");
  const forgedNode = actAfterCheck.progress.nodes.find((node) => node.turnId === forged.id);
  forged.parentId = correction.id;
  forged.request.parentRequestId = correction.requestId;
  forged.request.expectedHeadRequestId = corrected.requestId;
  forged.requestHash = createHash("sha256").update(canonicalJson(forged.request), "utf8").digest("hex");
  forgedNode.parentId = correction.id;

  for (const [label, envelope, code] of [
    ["opening pending move", openingPendingMove, "backup.move_delivery"],
    ["act after pending check", actAfterCheck, "backup.act_pending_check"],
  ]) {
    const target = finishHost(t, await setup());
    target.documents.resetCalls();
    const response = await target.invoke("POST", "/campaigns/import", envelope);
    assert.equal(response.status, 400, `${label}: ${JSON.stringify(response.body)}`);
    assert.equal(response.body.error, "invalid_backup", label);
    assert.ok(
      response.body.issues.some((entry) => entry.code === code),
      `${label}: ${JSON.stringify(response.body.issues)}`,
    );
    assert.deepEqual(writeCounts(target.documents), { create: 0, update: 0, remove: 0 }, label);
    assert.equal(target.documents.records.size, 0, label);
  }
});

test("import write boundary faults clean up inline and return import_failed", async (t) => {
  const envelope = await simpleExport(t);
  const cases = [
    [
      "campaign create",
      (documents) => {
        documents.faults.add({
          op: "create",
          when: (input) => input.kind === "campaign",
          mode: "error",
          times: 1,
        });
      },
    ],
    [
      "progress create",
      (documents) => {
        documents.faults.add({
          op: "create",
          when: (input) => input.kind === "progress",
          mode: "error",
          times: 1,
        });
      },
    ],
    [
      "first turn create",
      (documents) => {
        documents.faults.add({
          op: "create",
          when: (input) => input.kind === "turn",
          mode: "error",
          times: 1,
        });
      },
    ],
    [
      "first turn create after write",
      (documents) => {
        documents.faults.add({
          op: "create",
          when: (input) => input.kind === "turn",
          mode: "error_after_write",
          times: 1,
        });
      },
    ],
    [
      "second turn create",
      (documents) => {
        let createdTurns = 0;
        documents.faults.add({
          op: "create",
          when: (input) => input.kind === "turn" && (createdTurns += 1) === 2,
          mode: "error",
          times: 1,
        });
      },
    ],
    [
      "ready update",
      (documents) => {
        documents.faults.add({
          op: "update",
          when: (input, current) => current?.kind === "campaign" && input.data?.lifecycle === "ready",
          mode: "error",
          times: 1,
        });
      },
    ],
    [
      "ready update after write",
      (documents) => {
        documents.faults.add({
          op: "update",
          when: (input, current) => current?.kind === "campaign" && input.data?.lifecycle === "ready",
          mode: "error_after_write",
          times: 1,
        });
      },
    ],
    [
      "ready update returns null",
      (documents) => {
        documents.faults.add({
          op: "update",
          when: (input, current) => current?.kind === "campaign" && input.data?.lifecycle === "ready",
          mode: "null",
          times: 1,
        });
      },
    ],
  ];
  for (const [label, installFault] of cases) {
    const target = await setup();
    try {
      installFault(target.documents);
      const response = await target.invoke("POST", "/campaigns/import", structuredClone(envelope));
      assert.equal(response.status, 500, `${label}: ${JSON.stringify(response.body)}`);
      assert.deepEqual(response.body, {
        error: "import_failed",
        message: "The campaign could not be imported.",
      });
      assert.equal(target.documents.records.size, 0, `${label}: documents remain`);
    } finally {
      target.cleanup();
    }
  }
});

test("a failed cleanup leaves a hidden importing campaign that lazy cleanup removes on the next list", async (t) => {
  const envelope = await simpleExport(t);
  const target = finishHost(t, await setup());
  target.documents.faults.add({
    op: "update",
    when: (input, current) => current?.kind === "campaign" && input.data?.lifecycle === "ready",
    mode: "error",
    times: 1,
  });
  target.documents.faults.add({
    op: "remove",
    when: (input) => input.id.startsWith("tavola:turn:"),
    mode: "error",
    times: 1,
  });
  const failed = await target.invoke("POST", "/campaigns/import", structuredClone(envelope));
  assert.equal(failed.status, 500, JSON.stringify(failed.body));
  const records = [...target.documents.records.values()];
  const importing = records.find((record) => record.kind === "campaign");
  assert.ok(importing);
  assert.equal(importing.data.lifecycle, "importing");
  assert.ok(records.some((record) => record.kind === "progress"));
  assert.ok(records.some((record) => record.kind === "turn"));
  const getImporting = await target.invoke("GET", `/campaigns/${importing.id}`);
  assert.equal(getImporting.status, 404);
  const hidden = await target.invoke("GET", "/campaigns");
  assert.equal(hidden.status, 200, JSON.stringify(hidden.body));
  assert.deepEqual(hidden.body, { campaigns: [] });
  assert.equal(target.documents.records.size, 0);
});

test("live import ownership blocks lazy cleanup of its hidden campaign", async (t) => {
  const envelope = await simpleExport(t);
  const target = finishHost(t, await setup());
  let releaseGate;
  const gate = new Promise((resolve) => {
    releaseGate = resolve;
  });
  let paused = false;
  target.documents.hooks.beforeCreate = async (input) => {
    if (input.kind === "progress" && !paused) {
      paused = true;
      await gate;
    }
  };
  const importPromise = target.invoke("POST", "/campaigns/import", structuredClone(envelope));
  await waitForCondition(() => paused, "import pause after campaign create");
  const listDuring = await target.invoke("GET", "/campaigns");
  assert.equal(listDuring.status, 200, JSON.stringify(listDuring.body));
  assert.deepEqual(listDuring.body, { campaigns: [] });
  const duringRecords = [...target.documents.records.values()];
  assert.equal(duringRecords.filter((record) => record.kind === "campaign").length, 1);
  assert.equal(duringRecords[0].data.lifecycle, "importing");
  releaseGate();
  const imported = await importPromise;
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  target.documents.hooks.beforeCreate = null;
  const listAfter = await target.invoke("GET", "/campaigns");
  assert.equal(listAfter.status, 200, JSON.stringify(listAfter.body));
  assert.equal(listAfter.body.campaigns.length, 1);
  assert.equal(listAfter.body.campaigns[0].id, imported.body.campaign.id);
  assert.equal(listAfter.body.campaigns[0].state, "active");
});

test("cleanup never removes another campaign's Turn with a colliding id", async (t) => {
  const envelope = await simpleExport(t);
  const documents = createFakeDocuments();
  const otherCampaignId = "tavola:campaign:99999999-9999-4999-8999-999999999999";
  const collidingTurnId = "tavola:turn:00000000-0000-4000-8000-000000000002";
  const foreignTurn = structuredClone(envelope.turns[0]);
  foreignTurn.id = collidingTurnId;
  foreignTurn.campaignId = otherCampaignId;
  await documents.store.create({
    id: collidingTurnId,
    packageId: "tavola",
    kind: "turn",
    name: collidingTurnId,
    description: "",
    data: foreignTurn,
    createdAt: NOW,
    updatedAt: NOW,
  });
  const logger = createFakeLogger();
  const models = createFakeLanguageModels({ "conn-1": {} });
  const service = createTavolaService(
    { documents: documents.store, languageModels: models.host, logger: logger.logger },
    { randomUUID: fixedUuidSequence(1), now: () => NOW },
  );
  t.after(() => service.dispose());
  const fakeApp = createFakeApp();
  registerTavolaRoutes(fakeApp.app, service);
  const foreignBefore = canonicalJson(documents.peek(collidingTurnId).data);
  const response = await fakeApp.invoke("POST", "/campaigns/import", structuredClone(envelope));
  assert.equal(response.status, 500, JSON.stringify(response.body));
  assert.equal(response.body.error, "import_failed");
  const remaining = [...documents.records.values()];
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].id, collidingTurnId);
  assert.equal(canonicalJson(remaining[0].data), foreignBefore);
});

test("importing campaigns refuse reads and writes without changes, then list cleanup removes them", async (t) => {
  const host = finishHost(t, await setup());
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");
  const record = host.documents.peek(campaignId);
  const updated = await host.documents.store.update({
    id: campaignId,
    packageId: "tavola",
    expectedRevision: record.revision,
    name: record.name,
    description: "",
    data: { ...record.data, lifecycle: "importing", updatedAt: NOW },
    updatedAt: NOW,
  });
  assert.ok(updated);
  const campaignRevision = host.documents.peek(campaignId).revision;
  const progressId = progressIdFor(campaignId);
  const progressBefore = canonicalJson(host.documents.peek(progressId).data);
  const progressRevision = host.documents.peek(progressId).revision;
  const turnBefore = canonicalJson(host.documents.peek(opened.turnId).data);
  const turnRevision = host.documents.peek(opened.turnId).revision;
  host.documents.resetCalls();
  const cases = [
    ["get campaign", () => host.invoke("GET", `/campaigns/${campaignId}`), 404, "not_found"],
    [
      "patch campaign",
      () =>
        host.invoke("PATCH", `/campaigns/${campaignId}`, {
          expectedRevision: campaignRevision,
          title: "Changed",
        }),
      409,
      "not_ready",
    ],
    ["export", () => host.invoke("GET", `/campaigns/${campaignId}/backup`), 409, "not_ready"],
    ["plans", () => host.invoke("GET", `/campaigns/${campaignId}/plans`), 409, "not_ready"],
    ["history", () => host.invoke("GET", `/campaigns/${campaignId}/history`), 409, "not_ready"],
    [
      "turn read",
      () => host.invoke("GET", `/campaigns/${campaignId}/turns/${opened.turnId}`),
      404,
      "not_found",
    ],
    [
      "head",
      () =>
        host.invoke("POST", `/campaigns/${campaignId}/head`, {
          expectedHeadRequestId: "req-open",
          mode: "branch",
          turnId: opened.turnId,
        }),
      409,
      "not_ready",
    ],
    [
      "save point",
      () =>
        host.invoke("POST", `/campaigns/${campaignId}/save-points`, {
          expectedRevision: campaignRevision,
          name: "Gate",
          turnId: opened.turnId,
        }),
      409,
      "not_ready",
    ],
    [
      "opening",
      () =>
        host.invoke("POST", `/campaigns/${campaignId}/opening`, {
          requestId: "req-blocked-open",
          expectedHeadRequestId: null,
        }),
      409,
      "not_ready",
    ],
    [
      "act",
      () =>
        host.invoke("POST", `/campaigns/${campaignId}/turns`, {
          requestId: "req-blocked-act",
          expectedHeadRequestId: "req-open",
          action: { kind: "say", text: "Blocked." },
        }),
      409,
      "not_ready",
    ],
    [
      "regenerate",
      () =>
        host.invoke("POST", `/campaigns/${campaignId}/regenerate`, {
          requestId: "req-blocked-regen",
          targetTurnId: opened.turnId,
          expectedHeadRequestId: "req-open",
        }),
      409,
      "not_ready",
    ],
    [
      "correction",
      () =>
        host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
          requestId: "req-blocked-corr",
          expectedHeadRequestId: "req-open",
          edits: [{ kind: "scene", changes: { location: "Quay" } }],
        }),
      409,
      "not_ready",
    ],
    [
      "roll",
      () =>
        host.invoke("POST", `/campaigns/${campaignId}/roll`, {
          requestId: "req-blocked-roll",
          expectedHeadRequestId: "req-open",
          checkId: "check:1:aaaaaaaaaaaa:0",
        }),
      409,
      "not_ready",
    ],
    [
      "back off",
      () =>
        host.invoke("POST", `/campaigns/${campaignId}/back-off`, {
          requestId: "req-blocked-backoff",
          expectedHeadRequestId: "req-open",
          checkId: "check:1:aaaaaaaaaaaa:0",
        }),
      409,
      "not_ready",
    ],
  ];
  for (const [label, invoke, status, code] of cases) {
    const response = await invoke();
    assert.equal(response.status, status, `${label}: ${JSON.stringify(response.body)}`);
    assert.equal(response.body.error, code, label);
  }
  assert.deepEqual(writeCounts(host.documents), { create: 0, update: 0, remove: 0 });
  assert.equal(host.documents.peek(campaignId).revision, campaignRevision);
  assert.equal(host.documents.peek(progressId).revision, progressRevision);
  assert.equal(canonicalJson(host.documents.peek(progressId).data), progressBefore);
  assert.equal(host.documents.peek(opened.turnId).revision, turnRevision);
  assert.equal(canonicalJson(host.documents.peek(opened.turnId).data), turnBefore);
  const hidden = await host.invoke("GET", "/campaigns");
  assert.equal(hidden.status, 200, JSON.stringify(hidden.body));
  assert.deepEqual(hidden.body, { campaigns: [] });
  assert.equal(host.documents.records.size, 0);
});

test("backup round trip preserves a root regeneration", async (t) => {
  const source = finishHost(
    t,
    await setup(() => ({ content: defaultOpeningResponse(), finishReason: "stop" })),
  );
  const created = await createCampaign(source.invoke);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(source.invoke, campaignId, "req-open");
  const regenerated = await commitRegenerate(
    source.invoke,
    campaignId,
    "req-regen-root",
    opened.turnId,
    opened.requestId,
  );
  const envelope = await exportEnvelope(source.invoke, campaignId);
  assert.equal(envelope.turns.length, 2);
  assert.equal(envelope.turns[1].id, regenerated.turnId);
  assert.equal(envelope.progress.nodes[1].kind, "opening");
  assert.equal(envelope.turns[1].request.kind, "opening");
  assert.equal(envelope.turns[1].request.regenerateTargetRequestId, envelope.turns[0].requestId);
  assert.equal(envelope.turns[1].stateAfter.rngKey, envelope.turns[0].stateAfter.rngKey);
  const target = finishHost(t, await setup());
  const imported = await target.invoke("POST", "/campaigns/import", envelope);
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  const importedCampaignId = imported.body.campaign.id;
  const importedProgress = target.documents.peek(progressIdFor(importedCampaignId)).data;
  assert.equal(importedProgress.nodes.length, 2);
  assert.equal(importedProgress.headTurnId, importedProgress.nodes[1].turnId);
  assert.equal(importedProgress.nodes[1].kind, "opening");
  assert.equal(importedProgress.nodes[1].parentId, null);
  assert.equal(importedProgress.nodes[1].versionKey, importedProgress.nodes[0].versionKey);
});

test("first-touch recovery does not mark an importing campaign as recovered", async (t) => {
  const host = finishHost(t, await setup());
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");
  const progressId = progressIdFor(campaignId);
  const progressRecord = host.documents.peek(progressId);
  const data = structuredClone(progressRecord.data);
  data.inflight = {
    requestId: "req-stale",
    requestHash: "0".repeat(64),
    turnId: opened.turnId,
    kind: "opening",
    parentId: null,
    guardHeadTurnId: null,
    regenerateTargetId: null,
    startedAt: NOW,
  };
  const updated = await host.documents.store.update({
    id: progressId,
    packageId: "tavola",
    expectedRevision: progressRecord.revision,
    name: progressRecord.name,
    description: "",
    data,
    updatedAt: NOW,
  });
  assert.ok(updated);
  const campaign = host.documents.peek(campaignId).data;
  await host.service.recoverFirstTouchWithCampaign({ ...campaign, lifecycle: "importing" });
  assert.equal(host.documents.peek(progressId).data.inflight.requestId, "req-stale");
  await host.service.recoverFirstTouchWithCampaign(campaign);
  const recovered = host.documents.peek(progressId).data;
  assert.equal(recovered.inflight, null);
  assert.equal(recovered.interrupted.length, 1);
  assert.equal(recovered.interrupted[0].requestId, "req-stale");
  assert.notEqual(host.documents.peek(opened.turnId), null);
});

test("export, import, export, and re-import preserve keys and second-generation documents", async (t) => {
  const handler = (_messages, _options, callNumber) => {
    switch (callNumber) {
      case 1:
        return { content: defaultOpeningResponse(), finishReason: "stop" };
      case 2:
        return responseOk(actResponse({ recap: "Act one." }));
      case 3:
        return responseOk(
          actResponse({
            recap: "Try gate.",
            check: { ...CHECK_OFFER },
          }),
        );
      case 4:
        return responseOk(actResponse({ recap: "Regenerated try." }));
      case 5:
        return responseOk(actResponse({ recap: "Roll resolved." }));
      default:
        return responseOk(actResponse({ recap: "Extra." }));
    }
  };
  const source = finishHost(t, await setup(handler));
  const created = await createCampaign(source.invoke);
  const sourceCampaignId = created.campaign.id;
  await openCampaign(source.invoke, sourceCampaignId, "req-open");
  const a1 = await commitAct(source.invoke, sourceCampaignId, "req-act-1", "req-open", {
    kind: "say",
    text: "One.",
  });
  const a2 = await commitAct(source.invoke, sourceCampaignId, "req-try-a", a1.requestId, {
    kind: "try",
    text: "Force the gate.",
  });
  const checkId = source.documents.peek(a2.turnId).data.stateAfter.pendingCheck.id;
  const correction = await commitCorrection(source.invoke, sourceCampaignId, "req-corr-a", a2.requestId, [
    { kind: "npc", id: "npc:1", changes: { summary: "Corrected." } },
  ]);
  const sibling = await commitRegenerate(
    source.invoke,
    sourceCampaignId,
    "req-regen-try",
    a2.turnId,
    correction.requestId,
  );
  const roll = await commitRoll(source.invoke, sourceCampaignId, "req-roll", sibling.requestId, checkId);
  await addSavePoint(source.invoke, sourceCampaignId, "Check", sibling.turnId);
  await addSavePoint(source.invoke, sourceCampaignId, "Resolved", roll.turnId);
  const envelope1 = await exportEnvelope(source.invoke, sourceCampaignId);

  const first = finishHost(t, await setup());
  const imported1 = await first.invoke("POST", "/campaigns/import", structuredClone(envelope1));
  assert.equal(imported1.status, 201, JSON.stringify(imported1.body));
  const importedCampaignId1 = imported1.body.campaign.id;
  const envelope2 = await exportEnvelope(first.invoke, importedCampaignId1);
  assert.equal(envelope2.campaign.id, importedCampaignId1);
  assert.notEqual(envelope2.campaign.id, sourceCampaignId);
  assert.equal(
    canonicalJson(normalizeBackupEnvelope(envelope2)),
    canonicalJson(normalizeBackupEnvelope(envelope1)),
  );
  const sourceSerialized = JSON.stringify(envelope1.turns);
  for (const turn of envelope2.turns) {
    assert.equal(sourceSerialized.includes(`"id":${JSON.stringify(turn.id)}`), false);
  }
});

test("a tampered backup with a records connection id is rejected and writes nothing", async (t) => {
  const host = finishHost(t, await setup());
  const created = await createCampaign(host.invoke);
  const envelope = await exportEnvelope(host.invoke, created.campaign.id);
  const tampered = structuredClone(envelope);
  tampered.campaign.recordsConnectionId = "conn-records";
  host.documents.resetCalls();
  const before = JSON.stringify([...host.documents.records.values()]);
  const response = await host.invoke("POST", "/campaigns/import", tampered);
  assert.equal(response.status, 400, JSON.stringify(response.body));
  assert.equal(response.body.error, "invalid_backup");
  assert.ok(
    response.body.issues.some(
      (entry) => entry.path === "campaign.recordsConnectionId" && entry.code === "backup.connection_id",
    ),
    JSON.stringify(response.body.issues),
  );
  assert.deepEqual(writeCounts(host.documents), { create: 0, update: 0, remove: 0 });
  assert.equal(JSON.stringify([...host.documents.records.values()]), before);
});

test("backup format 1 and format 2 envelopes import through the host", async (t) => {
  const source = finishHost(t, await setup());
  const created = await createCampaign(source.invoke);
  const format2 = await exportEnvelope(source.invoke, created.campaign.id);
  assert.equal(format2.formatVersion, 2);

  const format1 = structuredClone(format2);
  format1.formatVersion = 1;
  format1.campaign = {
    schemaVersion: 2,
    id: format2.campaign.id,
    title: format2.campaign.title,
    premise: format2.campaign.premise,
    tone: format2.campaign.tone,
    writingDirections: format2.campaign.writingDirections,
    playerName: format2.campaign.playerName,
    playerDescription: format2.campaign.playerDescription,
    contentSetting: "Teen mystery.",
    contentLimits: "No graphic harm.",
    narratorConnectionId: null,
    seed: format2.campaign.seed,
    rulesVersion: 1,
    lifecycle: "ready",
    savePoints: [],
    createdAt: format2.campaign.createdAt,
    updatedAt: format2.campaign.updatedAt,
  };

  const target1 = finishHost(t, await setup());
  const imported1 = await target1.invoke("POST", "/campaigns/import", format1);
  assert.equal(imported1.status, 201, JSON.stringify(imported1.body));
  assert.equal(imported1.body.campaign.schemaVersion, 3);
  assert.equal(imported1.body.campaign.contentBoundaries, "Teen mystery.\n\nNo graphic harm.");
  assert.equal(imported1.body.campaign.recordsConnectionId, null);
  assert.equal(imported1.body.campaign.openingPlan, "");

  const target2 = finishHost(t, await setup());
  const imported2 = await target2.invoke("POST", "/campaigns/import", format2);
  assert.equal(imported2.status, 201, JSON.stringify(imported2.body));
  assert.equal(imported2.body.campaign.schemaVersion, 3);
  assert.equal(imported2.body.campaign.recordsConnectionId, null);
});

test("export self-check failure returns bounded safe issues and logs only safe codes", async (t) => {
  const host = finishHost(t, await setup());
  const created = await createCampaign(host.invoke, { title: "SECRET_BACKUP_TITLE" });
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");
  const progressId = progressIdFor(campaignId);
  const record = host.documents.records.get(`tavola\u0000${progressId}`);
  const data = structuredClone(record.data);
  data.nodes[0].recap = "Mismatched recap.";
  record.data = data;
  host.logger.lines.length = 0;
  const response = await host.invoke("GET", `/campaigns/${campaignId}/backup`);
  assert.equal(response.status, 500, JSON.stringify(response.body));
  assert.equal(response.body.error, "backup_invalid");
  assert.ok(Array.isArray(response.body.issues));
  assert.ok(response.body.issues.length > 0 && response.body.issues.length <= 20);
  for (const entry of response.body.issues) {
    assert.deepEqual(Object.keys(entry).sort(), ["code", "path"]);
  }
  assert.ok(response.body.issues.some((entry) => entry.code === "backup.node_mismatch"));
  const bodyText = JSON.stringify(response.body);
  assert.equal(bodyText.includes("SECRET_BACKUP_TITLE"), false);
  assert.equal(bodyText.includes("Rain falls on the river city."), false);
  const logText = host.logger.lines.join("\n");
  assert.equal(logText.includes("SECRET_BACKUP_TITLE"), false);
  assert.equal(logText.includes("Rain falls on the river city."), false);
  assert.ok(logText.includes("backup.node_mismatch"), logText);
});

test("import uses the manager maxBytes gate", async (t) => {
  const envelope = await simpleExport(t);
  const target = finishHost(t, await setup(defaultHandler, { backupMaxBytes: 100 }));
  target.documents.resetCalls();
  const response = await target.invoke("POST", "/campaigns/import", structuredClone(envelope));
  assert.equal(response.status, 413, JSON.stringify(response.body));
  assert.equal(response.body.error, "body_too_large");
  assert.deepEqual(writeCounts(target.documents), { create: 0, update: 0, remove: 0 });
  assert.equal(target.documents.records.size, 0);
});

test("zero-node import ready-update failure cleans up its campaign", async (t) => {
  const source = finishHost(t, await setup());
  const created = await createCampaign(source.invoke);
  const draftEnvelope = await exportEnvelope(source.invoke, created.campaign.id);
  assert.equal(draftEnvelope.turns.length, 0);
  const target = finishHost(t, await setup());
  target.documents.faults.add({
    op: "update",
    when: (input, current) => current?.kind === "campaign" && input.data?.lifecycle === "ready",
    mode: "error",
    times: 1,
  });
  const response = await target.invoke("POST", "/campaigns/import", draftEnvelope);
  assert.equal(response.status, 500, JSON.stringify(response.body));
  assert.deepEqual(response.body, {
    error: "import_failed",
    message: "The campaign could not be imported.",
  });
  assert.equal(target.documents.records.size, 0);
});

test("lazy cleanup removes an importing campaign with no progress", async (t) => {
  const host = finishHost(t, await setup());
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const record = host.documents.peek(campaignId);
  const updated = await host.documents.store.update({
    id: campaignId,
    packageId: "tavola",
    expectedRevision: record.revision,
    name: record.name,
    description: "",
    data: { ...record.data, lifecycle: "importing", updatedAt: NOW },
    updatedAt: NOW,
  });
  assert.ok(updated);
  assert.equal(host.documents.peek(progressIdFor(campaignId)), null);
  const list = await host.invoke("GET", "/campaigns");
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.deepEqual(list.body, { campaigns: [] });
  assert.equal(host.documents.records.size, 0);
});

test("cleanup removal failures leave hidden state that lazy cleanup later completes", async (t) => {
  for (const [label, installFault, remainingKinds] of [
    [
      "progress removal",
      (documents) => {
        documents.faults.add({
          op: "remove",
          when: (input) => input.id.startsWith("tavola:progress:"),
          mode: "error",
          times: 1,
        });
      },
      ["campaign", "progress"],
    ],
    [
      "campaign removal",
      (documents) => {
        documents.faults.add({
          op: "remove",
          when: (input) => input.id.startsWith("tavola:campaign:"),
          mode: "error",
          times: 1,
        });
      },
      ["campaign"],
    ],
  ]) {
    const envelope = await simpleExport(t);
    const target = finishHost(t, await setup());
    target.documents.faults.add({
      op: "update",
      when: (input, current) => current?.kind === "campaign" && input.data?.lifecycle === "ready",
      mode: "error",
      times: 1,
    });
    installFault(target.documents);
    const failed = await target.invoke("POST", "/campaigns/import", structuredClone(envelope));
    assert.equal(failed.status, 500, `${label}: ${JSON.stringify(failed.body)}`);
    const remaining = [...target.documents.records.values()];
    assert.deepEqual(
      remaining.map((record) => record.kind).sort(),
      remainingKinds,
      `${label}: remaining documents`,
    );
    const importing = remaining.find((record) => record.kind === "campaign");
    assert.ok(importing);
    assert.equal(importing.data.lifecycle, "importing", label);
    const list = await target.invoke("GET", "/campaigns");
    assert.equal(list.status, 200, `${label}: ${JSON.stringify(list.body)}`);
    assert.deepEqual(list.body, { campaigns: [] }, label);
    assert.equal(target.documents.records.size, 0, label);
  }
});

test("backup host routes never list turn documents", () => {
  assert.deepEqual(turnListCalls, []);
});
