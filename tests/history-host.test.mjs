import test from "node:test";
import assert from "node:assert/strict";
import { OPENING_SCENERY_HEADER } from "../src/core/prompt.ts";
import { decisionCalls, narratorCalls, waitForCondition } from "./fake-host.mjs";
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
  responseOk,
  scriptedChat,
  waitSetup,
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
      recordsReply({ recap: "One.", scene: { location: "New dock", newScene: true } }),
      recordsReply({ recap: "Two." }),
      recordsReply({ recap: "One again." }),
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const narratorTexts = () =>
    host.models.calls.chatInputs
      .filter((call) => call.messages[0].content.startsWith("You are the narrator and game master"))
      .map((call) => call.messages.map((message) => message.content).join("\n"));
  const act1 = await commitAct(host, campaignId, "req-act-1", opened.requestId, {
    kind: "say",
    text: "First.",
  });
  assert.equal(narratorTexts().at(-1).includes(OPENING_SCENERY_HEADER), true, "act 1 scenery");
  const act2 = await commitAct(host, campaignId, "req-act-2", act1.requestId, {
    kind: "do",
    text: "Second.",
  });
  assert.equal(
    narratorTexts().at(-1).includes(OPENING_SCENERY_HEADER),
    false,
    "act 2 omits scenery after newScene",
  );
  const act1Turn = host.documents.peek(act1.turnId).data;
  const decisionCallsBefore = decisionCalls(host).length;
  const regen = await commitRegenerate(host, campaignId, "req-regen-1", act1.turnId, act2.requestId);
  assert.equal(
    narratorTexts().at(-1).includes(OPENING_SCENERY_HEADER),
    true,
    "regenerated act 1 sees the same scenery decision as the original",
  );
  const decisionCallsAfter = decisionCalls(host).length;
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

test("plans route returns pitch history before and after the opening and campaign GET omits it", async (t) => {
  const host = await createHost(t, { "conn-1": { chat: scriptedChat({}) } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const started = await host.invoke("POST", "/setup-jobs/pitch", {
    campaignId,
    expectedRevision: created.revision,
    connectionId: "conn-1",
    fields: {
      title: "Flooded City",
      premise: "A river city floods while the locks stay closed.",
      tone: "hopeful mystery",
      writingDirections: "",
      playerName: "Mira",
      playerDescription: "A ferry pilot.",
      contentBoundaries: "",
    },
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitSetup(host, started.body.jobId);
  assert.equal(settled.body.status, "completed", JSON.stringify(settled.body));
  assert.equal(settled.body.history, "recorded");

  const plansBefore = await host.invoke("GET", `/campaigns/${campaignId}/plans`);
  assert.equal(plansBefore.status, 200, JSON.stringify(plansBefore.body));
  assert.equal(plansBefore.body.headTurnId, null);
  assert.equal(plansBefore.body.pitchHistory.length, 1);
  assert.equal(plansBefore.body.pitchHistory[0].pitch, settled.body.result.rendered);
  assert.ok(plansBefore.body.pitchHistory[0].model.rawOutputs.length > 0);
  const detailBefore = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detailBefore.status, 200, JSON.stringify(detailBefore.body));
  assert.equal("pitchHistory" in detailBefore.body.campaign, false);

  const opened = await openCampaign(host, campaignId);
  const plansAfter = await host.invoke("GET", `/campaigns/${campaignId}/plans`);
  assert.equal(plansAfter.status, 200, JSON.stringify(plansAfter.body));
  assert.equal(plansAfter.body.headTurnId, opened.turnId);
  assert.equal(plansAfter.body.pitchHistory.length, 1);
  assert.equal(plansAfter.body.pitchHistory[0].pitch, settled.body.result.rendered);
  const detailAfter = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detailAfter.status, 200, JSON.stringify(detailAfter.body));
  assert.equal("pitchHistory" in detailAfter.body.campaign, false);
});

test("regenerated act after an earlier newScene keeps opening-area scenery omitted", async (t) => {
  const chat = queueChat({
    decision: [decisionReply(null)],
    narrator: [
      proseReply("Rain falls on the river city."),
      proseReply("One."),
      proseReply("Two."),
      proseReply("Three."),
      proseReply("Two again."),
    ],
    records: [
      openingRecordsReply(),
      recordsReply({ recap: "One.", scene: { location: "New dock", newScene: true } }),
      recordsReply({ recap: "Two." }),
      recordsReply({ recap: "Three." }),
      recordsReply({ recap: "Two again." }),
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const narratorText = () =>
    host.models.calls.chatInputs
      .filter((call) => call.messages[0].content.startsWith("You are the narrator and game master"))
      .at(-1)
      .messages.map((message) => message.content)
      .join("\n");
  const act1 = await commitAct(host, campaignId, "req-omit-1", opened.requestId, {
    kind: "do",
    text: "First.",
  });
  assert.equal(narratorText().includes(OPENING_SCENERY_HEADER), true, "act 1 scenery");
  const act2 = await commitAct(host, campaignId, "req-omit-2", act1.requestId, {
    kind: "do",
    text: "Second.",
  });
  assert.equal(narratorText().includes(OPENING_SCENERY_HEADER), false, "act 2 omits scenery");
  const act3 = await commitAct(host, campaignId, "req-omit-3", act2.requestId, {
    kind: "do",
    text: "Third.",
  });
  assert.equal(narratorText().includes(OPENING_SCENERY_HEADER), false, "act 3 omits scenery");
  const regen = await commitRegenerate(host, campaignId, "req-omit-regen-2", act2.turnId, act3.requestId);
  const sibling = host.documents.peek(regen.turnId).data;
  assert.equal(sibling.parentId, act1.turnId);
  assert.equal(sibling.request.regenerateTargetRequestId, act2.requestId);
  assert.equal(
    narratorText().includes(OPENING_SCENERY_HEADER),
    false,
    "regenerated act 2 keeps scenery omitted",
  );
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

test("branch restore keeps the stage clock state so the next act delivers the same main beat", async (t) => {
  const records = [openingRecordsReply()];
  for (let index = 1; index <= 13; index += 1) {
    records.push(recordsReply({ recap: "Turn " + index + "." }));
  }
  let recordsCount = 0;
  const chat = scriptedChat({
    plan: () =>
      responseOk({
        hook: "Hidden hook.",
        opening: "Opening scene.",
        threads: [
          {
            title: "Main thread",
            objective: "Close the chapter.",
            lead: "A clue",
            secret: "HIDDEN_SECRET",
            turn: "HIDDEN_TURN",
            conclusion: "HIDDEN_CONCLUSION",
          },
        ],
        pressures: [],
      }),
    decision: () => decisionReply(null),
    narrator: () => proseReply("Rain falls."),
    records: () => {
      const reply = records[Math.min(recordsCount, records.length - 1)];
      recordsCount += 1;
      return reply;
    },
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  let head = await openCampaign(host, campaignId);
  let eleven = null;
  for (let index = 1; index <= 12; index += 1) {
    head = await commitAct(host, campaignId, "req-stage-" + index, head.requestId, {
      kind: "do",
      text: "Turn " + index + ".",
    });
    if (index === 11) eleven = head;
  }
  const beatTurn = host.documents.peek(head.turnId).data;
  assert.deepEqual(beatTurn.direction, { kind: "main_beat", threadId: "thread:1", beat: "turn" });
  assert.equal(beatTurn.stateAfter.plan.threads[0].stage, "turned");
  assert.equal(beatTurn.stateAfter.plan.threads[0].stageAct, 12);

  const branch = await host.invoke("POST", "/campaigns/" + campaignId + "/head", {
    expectedHeadRequestId: head.requestId,
    mode: "branch",
    turnId: eleven.turnId,
  });
  assert.equal(branch.status, 200, JSON.stringify(branch.body));
  const restored = host.documents.peek(eleven.turnId).data;
  assert.equal(restored.stateAfter.plan.threads[0].stage, "open");
  assert.equal(restored.stateAfter.plan.chapter, 1);
  const again = await commitAct(host, campaignId, "req-stage-12-again", eleven.requestId, {
    kind: "do",
    text: "Turn 12 again.",
  });
  const againTurn = host.documents.peek(again.turnId).data;
  assert.deepEqual(againTurn.direction, { kind: "main_beat", threadId: "thread:1", beat: "turn" });
  assert.equal(againTurn.stateAfter.plan.threads[0].stage, "turned");
  assert.equal(againTurn.stateAfter.plan.threads[0].stageAct, 12);
  assert.equal(branch.body.headTurn.id, eleven.turnId);
});

test("History and save-point routes keep results identical with a warm classification cache", async (t) => {
  const source = await createHost(t, { "conn-1": {} });
  const created = await createCampaign(source);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(source, campaignId);
  const act = await commitAct(source, campaignId, "req-cache-history-act", opened.requestId, {
    kind: "do",
    text: "Cache probe act.",
  });
  const records = [...source.documents.records.values()].map((record) => structuredClone(record));

  // Seed a fresh service without exercising any route, so its process-local
  // classification cache starts cold.
  const host = await createHost(t, { "conn-1": {} });
  for (const record of records) {
    await host.documents.store.create({
      id: record.id,
      packageId: record.packageId,
      kind: record.kind,
      name: record.name,
      description: record.description,
      data: record.data,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    });
  }
  const originalGetById = host.documents.store.getById;
  let turnDataReads = 0;
  host.documents.store.getById = async (packageId, id) => {
    const record = await originalGetById(packageId, id);
    if (record === null || packageId !== "tavola" || !id.startsWith("tavola:turn:")) return record;
    return {
      ...record,
      get data() {
        turnDataReads += 1;
        return record.data;
      },
    };
  };

  const cold = await host.invoke("GET", `/campaigns/${campaignId}/history`);
  const coldDataReads = turnDataReads;
  const warm = await host.invoke("GET", `/campaigns/${campaignId}/history`);
  assert.equal(cold.status, 200, JSON.stringify(cold.body));
  assert.equal(warm.status, 200, JSON.stringify(warm.body));
  assert.deepEqual(warm.body, cold.body);
  assert.ok(coldDataReads > 0, "the cold walk validates Turn data");
  assert.equal(turnDataReads, coldDataReads, "the warm walk reuses every classification");

  const beforeSave = turnDataReads;
  const campaignRecord = host.documents.peek(campaignId);
  const save = await host.invoke("POST", `/campaigns/${campaignId}/save-points`, {
    expectedRevision: campaignRecord.revision,
    name: "Cache probe save",
    turnId: act.turnId,
  });
  assert.equal(save.status, 200, JSON.stringify(save.body));
  assert.equal(save.body.campaign.savePoints[0].turnId, act.turnId);
  assert.equal(turnDataReads - beforeSave, 1, "only the save-point head body read remains uncached");
});
