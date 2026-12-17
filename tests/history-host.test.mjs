import test from "node:test";
import assert from "node:assert/strict";
import { waitForCondition } from "./fake-host.mjs";
import {
  commitAct,
  commitRegenerate,
  createCampaign,
  createHost,
  decisionReply,
  openCampaign,
  openingRecordsReply,
  proseReply,
  recordsReply,
  scriptedChat,
} from "./host-kit.mjs";

function queueChat(queues = {}) {
  const counters = { decision: 0, narrator: 0, records: 0 };
  return scriptedChat({
    decision: () => {
      const queue = queues.decision ?? [];
      const index = counters.decision;
      counters.decision += 1;
      return queue[Math.min(index, Math.max(0, queue.length - 1))] ?? decisionReply(null);
    },
    narrator: () => {
      const queue = queues.narrator ?? [];
      const index = counters.narrator;
      counters.narrator += 1;
      return queue[Math.min(index, Math.max(0, queue.length - 1))] ?? proseReply("The ferryman looks up.");
    },
    records: () => {
      const queue = queues.records ?? [];
      const index = counters.records;
      counters.records += 1;
      return (
        queue[Math.min(index, Math.max(0, queue.length - 1))] ??
        (index === 0 ? openingRecordsReply() : recordsReply())
      );
    },
  });
}

test("regenerate commits a sibling with the target key and History reports versions and save points", async (t) => {
  const chat = queueChat({
    decision: [decisionReply(null)],
    narrator: [
      proseReply("Rain falls on the river city."),
      proseReply("One."),
      proseReply("Two."),
      proseReply("One again."),
    ],
    records: [
      openingRecordsReply(),
      recordsReply({ recap: "One." }),
      recordsReply({ recap: "Two." }),
      recordsReply({ recap: "One again." }),
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act1 = await commitAct(host, campaignId, "req-act-1", opened.requestId, {
    kind: "say",
    text: "First.",
  });
  const act2 = await commitAct(host, campaignId, "req-act-2", act1.requestId, {
    kind: "do",
    text: "Second.",
  });
  const act1Turn = host.documents.peek(act1.turnId).data;
  const decisionCallsBefore = host.models.calls.chatInputs.filter((call) =>
    call.messages[0].content.startsWith("You decide one thing only"),
  ).length;
  const regen = await commitRegenerate(host, campaignId, "req-regen-1", act1.turnId, act2.requestId);
  const decisionCallsAfter = host.models.calls.chatInputs.filter((call) =>
    call.messages[0].content.startsWith("You decide one thing only"),
  ).length;
  assert.equal(decisionCallsAfter, decisionCallsBefore, "regeneration makes no decision call");
  const sibling = host.documents.peek(regen.turnId).data;
  assert.equal(sibling.parentId, opened.turnId);
  assert.equal(sibling.request.regenerateTargetRequestId, act1.requestId);
  assert.equal(sibling.stateAfter.rngKey, act1Turn.stateAfter.rngKey);
  assert.equal(sibling.response.prose, "One again.");

  const history = await host.invoke("GET", `/campaigns/${campaignId}/history`);
  assert.equal(history.status, 200, JSON.stringify(history.body));
  const group = history.body.versionGroups.find((entry) => entry.turnIds.includes(act1.turnId));
  assert.ok(group, JSON.stringify(history.body.versionGroups));
  assert.equal(group.versionCount, 2);
  assert.deepEqual([...group.turnIds].sort(), [act1.turnId, regen.turnId].sort());

  const head = await host.invoke("POST", `/campaigns/${campaignId}/head`, {
    expectedHeadRequestId: regen.requestId,
    mode: "version",
    turnId: act1.turnId,
  });
  assert.equal(head.status, 200, JSON.stringify(head.body));
  assert.equal(head.body.status, "moved");
  assert.equal(head.body.headTurnId, act1.turnId);
  assert.equal(head.body.headRequestId, act1.requestId);
  const campaignRecord = host.documents.peek(campaignId);
  const save = await host.invoke("POST", `/campaigns/${campaignId}/save-points`, {
    expectedRevision: campaignRecord.revision,
    name: "After act one",
    turnId: act1.turnId,
  });
  assert.equal(save.status, 200, JSON.stringify(save.body));
  const renamed = await host.invoke(
    "PATCH",
    `/campaigns/${campaignId}/save-points/${save.body.campaign.savePoints[0].id}`,
    { expectedRevision: save.body.revision, name: "Renamed" },
  );
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  assert.equal(renamed.body.campaign.savePoints[0].name, "Renamed");
  const afterSave = await host.invoke("GET", `/campaigns/${campaignId}/history`);
  assert.equal(afterSave.body.savePoints.length, 1);
  assert.equal(afterSave.body.savePoints[0].name, "Renamed");
});

test("history and head moves never rewrite Turns or call the model", async (t) => {
  const chat = queueChat({
    decision: [decisionReply(null)],
    narrator: [proseReply("Rain falls."), proseReply("One."), proseReply("Two.")],
    records: [openingRecordsReply(), recordsReply(), recordsReply()],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act1 = await commitAct(host, campaignId, "req-act-1", opened.requestId, {
    kind: "say",
    text: "First.",
  });
  const act2 = await commitAct(host, campaignId, "req-act-2", act1.requestId, {
    kind: "do",
    text: "Second.",
  });
  host.documents.resetCalls();
  const callsBefore = host.models.calls.chatComplete;
  const history = await host.invoke("GET", `/campaigns/${campaignId}/history`);
  assert.equal(history.status, 200);
  const moved = await host.invoke("POST", `/campaigns/${campaignId}/head`, {
    expectedHeadRequestId: act2.requestId,
    mode: "branch",
    turnId: act1.turnId,
  });
  assert.equal(moved.status, 200);
  assert.equal(host.models.calls.chatComplete, callsBefore);
  const turnWrites = host.documents.calls.callLog.filter(
    (entry) =>
      (entry.op === "create" || entry.op === "update" || entry.op === "remove") &&
      typeof entry.id === "string" &&
      entry.id.startsWith("tavola:turn:"),
  );
  assert.equal(turnWrites.length, 0);
});
