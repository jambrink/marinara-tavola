import test from "node:test";
import assert from "node:assert/strict";
import { CHILD_SAFETY_RULE } from "../src/core/prompt.ts";
import { progressIdFor } from "./host-kit.mjs";
import {
  createCampaign,
  createHost,
  decisionReply,
  openCampaign,
  proseReply,
  responseOk,
  openingRecordsReply,
  recordsReply,
  scriptedChat,
} from "./host-kit.mjs";
import { defaultPlanReply, waitForCondition, waitForJob } from "./fake-host.mjs";

const RECORDS_FAILED_MESSAGE =
  "Story saved. Records were not updated for this turn. Use Correct in People, Quests, or Facts, or regenerate the turn in History.";

function turnDocuments(host) {
  return [...host.documents.records.values()].filter((record) => record.kind === "turn");
}

test("opening commits one Turn with phase prompts, model info, timing, and the exact prose", async (t) => {
  const host = await createHost(
    t,
    { "conn-1": {} },
    { randomUUID: () => "00000000-0000-4000-8000-000000000001" },
  );
  const created = await createCampaign(host, { openingPlan: "Begin at the dock." });
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  assert.equal(host.models.calls.chatComplete, 3, "opening runs Plan, Narrator, then Records");
  const systems = host.models.calls.chatInputs.map(
    (call) => call.messages.find((message) => message.role === "system").content,
  );
  assert.equal(
    systems.some((content) => content.startsWith("You decide one thing only")),
    false,
  );
  for (const system of systems) assert.equal(system.endsWith(CHILD_SAFETY_RULE), true);
  const promptText = host.models.calls.chatInputs
    .flatMap((call) => call.messages.map((message) => message.content))
    .join("\n");
  assert.match(promptText, /Begin at the dock\./);
  assert.match(promptText, /# Your job\n\nOPENING\n- Write the first scene of the story/);
  assert.match(promptText, /Turn type: opening/);

  const progress = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(progress.headTurnId, opened.turnId);
  assert.equal(progress.inflight, null);
  assert.equal(progress.nodes.length, 1);
  const turn = host.documents.peek(opened.turnId).data;
  assert.equal(turn.response.prose, "Rain falls on the river city.");
  assert.equal(turn.response.recap, "Rain falls on the river city.");
  assert.deepEqual(turn.response.suggestions, [{ kind: "say", text: "The ferryman looks worried." }]);
  assert.equal(turn.records.status, "applied");
  assert.equal(turn.records.model.modelName, "fake-model");
  assert.equal(turn.checkDecision, null);
  assert.equal(turn.planCall.status, "created");
  assert.equal(turn.planCall.trigger, "opening");
  assert.equal(turn.planCall.failureCode, null);
  assert.equal(turn.planCall.model.modelName, "fake-model");
  assert.ok(turn.planCall.model.promptCharacters > 0);
  assert.equal(turn.push, null);
  assert.equal(turn.model.modelName, "fake-model");
  assert.equal(turn.model.repairAttempted, false);
  assert.ok(turn.model.promptCharacters > 0);
  assert.deepEqual(turn.model.rawOutputs, [
    { attempt: "first", text: "Rain falls on the river city.", truncated: false },
  ]);
  assert.equal(turn.planCall.model.rawOutputs.length, 1);
  assert.equal(turn.planCall.model.rawOutputs[0].attempt, "first");
  assert.match(turn.planCall.model.rawOutputs[0].text, /"hook":/u);
  assert.equal(turn.records.model.rawOutputs.length, 1);
  assert.equal(turn.records.model.rawOutputs[0].attempt, "first");
  assert.match(turn.records.model.rawOutputs[0].text, /"recap":/u);
  assert.ok(turn.timing.requestedAt && turn.timing.startedAt && turn.timing.proseReadyAt);
  for (const key of ["requestedAt", "startedAt", "proseReadyAt", "createdAt"]) {
    assert.equal(Number.isNaN(Date.parse(turn[key] ?? turn.timing[key])), false, key);
  }
  assert.equal(turn.stateAfter.npcs[0].knownToPlayer, true);
  assert.equal(turn.stateAfter.pressures.length, 1);
  assert.equal(turn.stateAfter.pressures[0].id, "pressure:1");
  assert.equal(turn.stateAfter.pressures[0].cadence, 4);
  assert.equal(turn.stateAfter.plan.threads[0].id, "thread:1");
});

test("Records failure commits the exact prose through an empty reduction and replays without a call", async (t) => {
  const cases = [
    {
      name: "invalid JSON twice",
      connections: { "conn-1": {} },
      records: () => ({ content: "not json", finishReason: "stop" }),
      expectedCode: "format_invalid",
      expectedModel: true,
      expectedCalls: 4,
    },
    {
      name: "provider error",
      connections: { "conn-1": {} },
      records: () => {
        throw new Error("record provider failed");
      },
      expectedCode: "provider_error",
      expectedModel: true,
      expectedRawOutputs: [],
      expectedCalls: 3,
    },
    {
      name: "finish reason length",
      connections: { "conn-1": {} },
      records: () => ({ content: "RUNAWAY_RAW_RECORDS", finishReason: "length" }),
      expectedCode: "capacity",
      expectedModel: true,
      expectedRawOutputs: ["RUNAWAY_RAW_RECORDS"],
      expectedCalls: 3,
    },
    {
      name: "prompt does not fit",
      distinctRecords: true,
      connections: {
        "conn-1": {},
        "conn-records": { maxContext: 300, maxOutputTokens: 1200 },
      },
      expectedCode: "capacity",
      expectedModel: false,
      expectedCalls: 2,
    },
  ];
  for (const scenario of cases) {
    const chat = scriptedChat({
      narrator: proseReply("Rain falls on the river city."),
      ...(scenario.records ? { records: scenario.records } : {}),
    });
    const definitions = {};
    for (const [connectionId, definition] of Object.entries(scenario.connections)) {
      definitions[connectionId] = { ...definition, chat };
    }
    const host = await createHost(t, definitions);
    const created = await createCampaign(
      host,
      scenario.distinctRecords ? { recordsConnectionId: "conn-records" } : {},
    );
    const campaignId = created.campaign.id;
    const opened = await openCampaign(host, campaignId, "req-fail-open");
    assert.equal(host.models.calls.chatComplete, scenario.expectedCalls, `${scenario.name}: calls`);
    const turn = host.documents.peek(opened.turnId).data;
    assert.equal(turn.response.prose, "Rain falls on the river city.", scenario.name);
    assert.equal(turn.response.recap, "Rain falls on the river city.", scenario.name);
    assert.ok(turn.response.suggestions.length > 0, `${scenario.name}: fallback Ideas`);
    assert.equal(turn.records.status, "failed", scenario.name);
    assert.equal(turn.records.failureCode, scenario.expectedCode, scenario.name);
    if (scenario.expectedModel) {
      assert.notEqual(turn.records.model, null, scenario.name);
    } else {
      assert.equal(turn.records.model, null, scenario.name);
    }
    if (scenario.expectedRawOutputs !== undefined) {
      assert.deepEqual(
        turn.records.model?.rawOutputs.map((entry) => entry.text),
        scenario.expectedRawOutputs,
        scenario.name,
      );
      if (scenario.expectedRawOutputs.length === 1) {
        assert.equal(turn.records.model.rawOutputs[0].attempt, "first", scenario.name);
      }
    }
    assert.equal(
      turn.notices.some(
        (notice) => notice.code === "records_failed" && notice.message === RECORDS_FAILED_MESSAGE,
      ),
      true,
      scenario.name,
    );
    assert.equal(turn.stateAfter.scene.location, "Location not recorded", scenario.name);
    assert.equal(turn.stateAfter.npcs.length, 0, scenario.name);
    assert.equal(turn.operations.npcs.length, 0, scenario.name);

    const callsBefore = host.models.calls.chatComplete;
    const replay = await host.invoke("POST", `/campaigns/${campaignId}/opening`, {
      requestId: "req-fail-open",
      expectedHeadRequestId: null,
    });
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.status, "committed", scenario.name);
    assert.equal(host.models.calls.chatComplete, callsBefore, scenario.name);
  }
});

test("an explicit Records Connection resolves separately and fails admission when unavailable", async (t) => {
  const host = await createHost(t, {
    "conn-1": { model: "narrator-model" },
    "conn-records": { model: "records-model" },
  });
  const created = await createCampaign(host, { recordsConnectionId: "conn-records" });
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const turn = host.documents.peek(opened.turnId).data;
  assert.equal(turn.model.modelName, "narrator-model");
  assert.equal(turn.records.model.modelName, "records-model");
  assert.equal(
    host.models.calls.resolveRequests.some((req) => req.connectionId === "conn-records"),
    true,
  );

  const missing = await createHost(t, { "conn-1": {} });
  const missingCampaign = await createCampaign(missing, { recordsConnectionId: "missing-records" });
  const failed = await missing.invoke("POST", `/campaigns/${missingCampaign.campaign.id}/opening`, {
    requestId: "req-missing-records",
    expectedHeadRequestId: null,
  });
  assert.equal(failed.status, 409, JSON.stringify(failed.body));
  assert.equal(failed.body.error, "connection_unavailable");
  assert.match(failed.body.message, /Records connection/);
  assert.equal(missing.models.calls.chatComplete, 0);
  assert.equal(missing.documents.peek(progressIdFor(missingCampaign.campaign.id)), null);
});

test("cancel works during writing and is refused from recording with a 409", async (t) => {
  let resolveNarrator;
  const narratorPending = new Promise((resolve) => {
    resolveNarrator = resolve;
  });
  const host = await createHost(t, {
    "conn-1": { chat: scriptedChat({ narrator: () => narratorPending }) },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const started = await host.invoke("POST", `/campaigns/${campaignId}/opening`, {
    requestId: "req-cancel-writing",
    expectedHeadRequestId: null,
  });
  assert.equal(started.status, 202);
  await waitForCondition(() => host.models.calls.chatComplete >= 2, "narrator call");
  const running = await host.invoke("GET", `/jobs/${started.body.jobId}`);
  assert.equal(running.body.phase, "writing");
  const cancel = await host.invoke("POST", `/jobs/${started.body.jobId}/cancel`);
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  assert.equal(cancel.body.status, "cancelled");
  const progress = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(progress.inflight, null);
  resolveNarrator(proseReply("Late prose."));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(turnDocuments(host).length, 0);

  let resolveRecords;
  const recordsPending = new Promise((resolve) => {
    resolveRecords = resolve;
  });
  const host2 = await createHost(t, {
    "conn-1": {
      chat: scriptedChat({
        narrator: proseReply("The rain falls."),
        records: () => recordsPending,
      }),
    },
  });
  const created2 = await createCampaign(host2);
  const campaignId2 = created2.campaign.id;
  const started2 = await host2.invoke("POST", `/campaigns/${campaignId2}/opening`, {
    requestId: "req-cancel-recording",
    expectedHeadRequestId: null,
  });
  await waitForCondition(() => host2.models.calls.chatComplete >= 3, "records call");
  const recording = await host2.invoke("GET", `/jobs/${started2.body.jobId}`);
  assert.equal(recording.body.phase, "recording");
  const blocked = await host2.invoke("POST", `/jobs/${started2.body.jobId}/cancel`);
  assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
  assert.equal(blocked.body.message, "The story is written; records are being saved.");
  resolveRecords(openingRecordsReply());
  const settled = await waitForCondition(
    () => host2.service.jobs.getJob(started2.body.jobId)?.status === "committed",
    "commit after blocked cancel",
  );
  const progress2 = host2.documents.peek(progressIdFor(campaignId2)).data;
  assert.equal(progress2.nodes.length, 1);
  assert.equal(progress2.headTurnId, started2.body.turnId);
  assert.equal(turnDocuments(host2).length, 1);
  void settled;
});

test("an abort after the Records response leaves the marker for recovery and reports interrupted", async (t) => {
  const chat = scriptedChat({
    narrator: proseReply("Rain falls on the river city."),
    records: openingRecordsReply(),
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const campaignId = (await createCampaign(host)).campaign.id;
  let disposed = false;
  const jobs = host.service.jobs;
  const originalSetPhase = jobs.setPhase.bind(jobs);
  // Stage the abort after the Records response has been validated and
  // reduced, at the finishing phase boundary and before any publication write.
  jobs.setPhase = (jobId, phase) => {
    const applied = originalSetPhase(jobId, phase);
    if (applied && phase === "finishing" && !disposed) {
      disposed = true;
      jobs.dispose();
    }
    return applied;
  };
  const started = await host.invoke("POST", `/campaigns/${campaignId}/opening`, {
    requestId: "req-abort",
    expectedHeadRequestId: null,
  });
  assert.equal(started.status, 202);
  await waitForCondition(() => jobs.getJob(started.body.jobId)?.status === "failed", "interrupted job");
  assert.equal(disposed, true);
  assert.equal(host.models.calls.chatComplete, 3, "Plan, Narrator, and Records responses returned");
  const job = jobs.getJob(started.body.jobId);
  assert.equal(job.error.code, "interrupted");
  assert.equal(turnDocuments(host).length, 0);
  const progressId = progressIdFor(campaignId);
  const stuck = host.documents.peek(progressId).data;
  assert.equal(stuck.inflight.requestId, "req-abort");
  assert.equal(stuck.nodes.length, 0);
  assert.equal(stuck.headTurnId, null);
  assert.equal(stuck.interrupted.length, 0);

  const touch = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(touch.status, 200, JSON.stringify(touch.body));
  const recovered = host.documents.peek(progressId).data;
  assert.equal(recovered.inflight, null);
  assert.deepEqual(
    recovered.interrupted.map((entry) => entry.requestId),
    ["req-abort"],
  );
  const callsBefore = host.models.calls.chatComplete;
  const replay = await host.invoke("POST", `/campaigns/${campaignId}/opening`, {
    requestId: "req-abort",
    expectedHeadRequestId: null,
  });
  assert.equal(replay.status, 409, JSON.stringify(replay.body));
  assert.equal(replay.body.error, "interrupted");
  assert.equal(host.models.calls.chatComplete, callsBefore);
});

test("a failed opening keeps a durable failure that list and detail show and a new opening clears", async (t) => {
  let narratorCalls = 0;
  const chat = scriptedChat({
    narrator: () => {
      narratorCalls += 1;
      if (narratorCalls === 1) throw new Error("local model timed out");
      return proseReply("Rain falls on the river city.");
    },
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const pitch = created.campaign.openingPlan;
  // The campaigns list reads the campaign before the opening starts.
  assert.equal((await host.invoke("GET", "/campaigns")).status, 200);

  const started = await host.invoke("POST", `/campaigns/${campaignId}/opening`, {
    requestId: "req-fail",
    expectedHeadRequestId: null,
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "failed", JSON.stringify(settled.body));
  assert.equal(settled.body.error.code, "provider_error");

  const list = await host.invoke("GET", "/campaigns");
  assert.equal(list.status, 200, JSON.stringify(list.body));
  const row = list.body.campaigns.find((entry) => entry.id === campaignId);
  assert.equal(row.state, "draft");
  assert.deepEqual(Object.keys(row.openingFailure ?? {}).sort(), ["at", "code", "message"]);
  assert.equal(row.openingFailure.code, "provider_error");
  assert.ok(row.openingFailure.message.length > 0);
  assert.equal(Number.isNaN(Date.parse(row.openingFailure.at)), false);

  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.equal(detail.body.state, "draft");
  assert.equal(detail.body.campaign.openingPlan, pitch);
  assert.deepEqual(detail.body.progress.openingFailure, row.openingFailure);

  // A new opening clears the failure as soon as it starts.
  const retried = await host.invoke("POST", `/campaigns/${campaignId}/opening`, {
    requestId: "req-retry",
    expectedHeadRequestId: null,
  });
  assert.equal(retried.status, 202, JSON.stringify(retried.body));
  const startedProgress = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(startedProgress.openingFailure, undefined);
  assert.equal(startedProgress.inflight.requestId, "req-retry");

  // The committed opening has no failure marker.
  const committed = await waitForJob(host.invoke, retried.body.jobId);
  assert.equal(committed.body.status, "committed", JSON.stringify(committed.body));
  const afterProgress = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(afterProgress.openingFailure, undefined);
  assert.equal(afterProgress.headTurnId, committed.body.turnId);
  const after = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(after.body.state, "active");
  assert.equal(after.body.progress.openingFailure ?? null, null);
  const afterList = await host.invoke("GET", "/campaigns");
  const afterRow = afterList.body.campaigns.find((entry) => entry.id === campaignId);
  assert.equal(afterRow.state, "active");
  assert.equal(afterRow.openingFailure ?? null, null);
});

test("an opening interrupted by jobs.dispose leaves a durable failure that the next campaign reads show", async (t) => {
  let releasePlan;
  const pendingPlan = new Promise((resolve) => {
    releasePlan = resolve;
  });
  const chat = scriptedChat({
    plan: () => pendingPlan,
    narrator: proseReply("Rain falls on the river city."),
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  // The list read before the opening marks the campaign as already recovered.
  assert.equal((await host.invoke("GET", "/campaigns")).status, 200);
  const started = await host.invoke("POST", `/campaigns/${campaignId}/opening`, {
    requestId: "req-dispose",
    expectedHeadRequestId: null,
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await waitForCondition(() => host.models.calls.chatComplete >= 1, "plan call started");
  host.service.jobs.dispose();
  await waitForCondition(
    () => host.service.jobs.getJob(started.body.jobId)?.status === "failed",
    "disposed job",
  );
  assert.equal(host.service.jobs.getJob(started.body.jobId).error.code, "interrupted");
  releasePlan(responseOk(defaultPlanReply()));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(turnDocuments(host).length, 0);

  const list = await host.invoke("GET", "/campaigns");
  assert.equal(list.status, 200, JSON.stringify(list.body));
  const row = list.body.campaigns.find((entry) => entry.id === campaignId);
  assert.equal(row.state, "draft");
  assert.equal(row.openingFailure.code, "interrupted");
  assert.equal(row.openingFailure.message, "The opening was interrupted before publication.");
  assert.equal(Number.isNaN(Date.parse(row.openingFailure.at)), false);

  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.equal(detail.body.state, "draft");
  assert.equal(detail.body.campaign.openingPlan, created.campaign.openingPlan);
  assert.equal(detail.body.progress.inflightJobId, null);
  assert.deepEqual(detail.body.progress.openingFailure, row.openingFailure);
  const recovered = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(recovered.inflight, null);
  assert.deepEqual(
    recovered.interrupted.map((entry) => entry.requestId),
    ["req-dispose"],
  );
  assert.equal(recovered.openingFailure.code, "interrupted");
});

test("structural Records failure gets one repair and a repaired response commits", async (t) => {
  let recordsCalls = 0;
  let rejectedContent = "";
  let acceptedContent = "";
  const host = await createHost(t, {
    "conn-1": {
      chat: scriptedChat({
        narrator: proseReply("Rain falls on the river city."),
        records: () => {
          recordsCalls += 1;
          if (recordsCalls === 1) {
            const { suggestions: _suggestions, ...missing } = JSON.parse(openingRecordsReply().content);
            rejectedContent = JSON.stringify(missing);
            return { content: rejectedContent, finishReason: "stop" };
          }
          acceptedContent = openingRecordsReply().content;
          return openingRecordsReply();
        },
      }),
    },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const turn = host.documents.peek(opened.turnId).data;
  assert.equal(recordsCalls, 2);
  assert.equal(turn.records.status, "applied");
  assert.equal(turn.records.model.repairAttempted, true);
  assert.equal(turn.records.model.repairSucceeded, true);
  assert.deepEqual(turn.records.model.rawOutputs, [
    { attempt: "first", text: rejectedContent, truncated: false },
    { attempt: "repair", text: acceptedContent, truncated: false },
  ]);
});

test("opening Plan traits are validated, stored best effort, edited in Settings, and invalid traits yield null without repair", async (t) => {
  let planCalls = 0;
  let planReply = defaultPlanReply({
    traits: {
      strengths: [" charm ", "Charm", "stealth", "trickery", "extra", "bad1"],
      weakness: "brawling",
    },
  });
  const host = await createHost(t, {
    "conn-1": {
      chat: scriptedChat({
        plan: () => {
          planCalls += 1;
          return responseOk(planReply);
        },
      }),
    },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  assert.equal(created.campaign.traits, null);
  const opened = await openCampaign(host, campaignId);
  assert.equal(planCalls, 1, "invalid and extra trait labels never trigger a Plan repair");
  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.deepEqual(detail.body.campaign.traits, {
    strengths: ["charm", "stealth", "trickery"],
    weakness: "brawling",
  });
  const turn = host.documents.peek(opened.turnId).data;
  assert.ok(turn.notices.some((notice) => notice.code === "traits_dropped"));
  assert.equal(turn.planCall.model.repairAttempted, false);
  assert.equal(
    detail.body.headTurn.notices.some((notice) => notice.code === "traits_dropped"),
    false,
  );
  const gmTurn = await host.invoke("GET", `/campaigns/${campaignId}/turns/${opened.turnId}?gm=1`);
  assert.ok(gmTurn.body.gm.notices.some((notice) => notice.code === "traits_dropped"));

  const patched = await host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: detail.body.revision,
    traits: { strengths: ["charm", "stealth"], weakness: "brawling" },
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  assert.deepEqual(patched.body.campaign.traits, { strengths: ["charm", "stealth"], weakness: "brawling" });
  const stale = await host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: detail.body.revision,
    traits: null,
  });
  assert.equal(stale.status, 409);
  const invalidPatch = await host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: patched.body.revision,
    traits: { strengths: ["charm", "charm"], weakness: null },
  });
  assert.equal(invalidPatch.status, 400);

  planCalls = 0;
  planReply = defaultPlanReply({ traits: { strengths: ["bad1"], weakness: null } });
  const hostInvalid = await createHost(t, {
    "conn-1": {
      chat: scriptedChat({
        plan: () => {
          planCalls += 1;
          return responseOk(planReply);
        },
      }),
    },
  });
  const createdInvalid = await createCampaign(hostInvalid);
  const openedInvalid = await openCampaign(hostInvalid, createdInvalid.campaign.id);
  assert.equal(planCalls, 1, "invalid traits never trigger a Plan repair");
  const invalidDetail = await hostInvalid.invoke("GET", `/campaigns/${createdInvalid.campaign.id}`);
  assert.equal(invalidDetail.body.campaign.traits, null);
  const invalidTurn = hostInvalid.documents.peek(openedInvalid.turnId).data;
  assert.equal(invalidTurn.planCall.model.repairAttempted, false);
  assert.ok(invalidTurn.notices.some((notice) => notice.code === "traits_dropped"));

  let keptExisting = false;
  const existingHost = await createHost(t, {
    "conn-1": {
      chat: scriptedChat({
        plan: () => {
          keptExisting = true;
          return responseOk(defaultPlanReply({ traits: { strengths: ["charm"], weakness: null } }));
        },
      }),
    },
  });
  const existingCreated = await createCampaign(existingHost);
  const existingId = existingCreated.campaign.id;
  const existingPatch = await existingHost.invoke("PATCH", `/campaigns/${existingId}`, {
    expectedRevision: existingCreated.revision,
    traits: { strengths: ["stealth"], weakness: "brawling" },
  });
  assert.equal(existingPatch.status, 200, JSON.stringify(existingPatch.body));
  await openCampaign(existingHost, existingId);
  assert.equal(keptExisting, true);
  const existingDetail = await existingHost.invoke("GET", `/campaigns/${existingId}`);
  assert.deepEqual(existingDetail.body.campaign.traits, { strengths: ["stealth"], weakness: "brawling" });

  const failHost = await createHost(t, {
    "conn-1": {
      chat: scriptedChat({
        plan: () => responseOk(defaultPlanReply({ traits: { strengths: ["charm"], weakness: null } })),
      }),
    },
  });
  const failCreated = await createCampaign(failHost);
  const failId = failCreated.campaign.id;
  failHost.documents.faults.add({
    op: "update",
    when: (input) => input.id === failId && input.data?.traits != null,
    mode: "error",
  });
  const failOpened = await openCampaign(failHost, failId);
  assert.equal(failHost.documents.peek(failOpened.turnId).kind, "turn");
  const failDetail = await failHost.invoke("GET", `/campaigns/${failId}`);
  assert.equal(failDetail.status, 200, JSON.stringify(failDetail.body));
  assert.equal(failDetail.body.campaign.traits, null, "a failed traits write leaves traits null");

  const abortedHost = await createHost(t, {
    "conn-1": {
      chat: scriptedChat({
        plan: () => responseOk(defaultPlanReply({ traits: { strengths: ["charm"], weakness: null } })),
        narrator: () => {
          throw new Error("narrator failed before opening commit");
        },
      }),
    },
  });
  const abortedCreated = await createCampaign(abortedHost);
  const abortedStarted = await abortedHost.invoke(
    "POST",
    `/campaigns/${abortedCreated.campaign.id}/opening`,
    {
      requestId: "req-traits-abort",
      expectedHeadRequestId: null,
    },
  );
  assert.equal(abortedStarted.status, 202);
  await waitForCondition(
    () => abortedHost.service.jobs.getJob(abortedStarted.body.jobId)?.status === "failed",
    "aborted opening",
  );
  const abortedDetail = await abortedHost.invoke("GET", `/campaigns/${abortedCreated.campaign.id}`);
  assert.equal(abortedDetail.body.campaign.traits, null, "traits are not written before commit");
});

test("Narrator prompt capacity fails the job before any model call and clears the marker", async (t) => {
  const host = await createHost(t, { "conn-1": { maxContext: 300, maxOutputTokens: 1200 } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const started = await host.invoke("POST", `/campaigns/${campaignId}/opening`, {
    requestId: "req-capacity",
    expectedHeadRequestId: null,
  });
  assert.equal(started.status, 202);
  await waitForCondition(
    () =>
      host.service.jobs.getJob(started.body.jobId)?.status === "failed" &&
      host.documents.peek(progressIdFor(campaignId)).data.inflight === null,
    "capacity failure",
  );
  const job = host.service.jobs.getJob(started.body.jobId);
  assert.equal(job.error.code, "capacity");
  assert.match(job.error.message, /Retry plans the story again\./);
  assert.equal(host.models.calls.chatComplete, 0);
  assert.equal(host.documents.peek(progressIdFor(campaignId)).data.inflight, null);
  assert.equal(turnDocuments(host).length, 0);
});
