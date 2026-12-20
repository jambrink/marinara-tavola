import test from "node:test";
import assert from "node:assert/strict";
import { CHILD_SAFETY_RULE } from "../src/core/prompt.ts";
import {
  createCampaign,
  createHost,
  openCampaign,
  proseReply,
  recordsReply,
  openingRecordsReply,
  scriptedChat,
} from "./host-kit.mjs";
import { responseOk, waitForCondition, waitForJob } from "./fake-host.mjs";

function chatKinds() {
  return (messages) => messages.find((message) => message.role === "system")?.content ?? "";
}

async function waitSetup(host, jobId, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await host.invoke("GET", `/setup-jobs/${jobId}`);
    if (response.status === 200 && response.body.status !== "running") return response;
    await new Promise((resolve) => setTimeout(resolve, 3));
  }
  throw new Error("Setup job did not settle in time.");
}

function pitchBody(overrides = {}) {
  return {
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
    ...overrides,
  };
}

function guidedBody(overrides = {}) {
  return {
    connectionId: "conn-1",
    mode: "propose",
    fields: {
      title: "Flooded City",
      premise: "A river city floods.",
      tone: "hopeful mystery",
      writingDirections: "",
      playerName: "Mira",
      playerDescription: "A ferry pilot.",
      contentBoundaries: "",
    },
    request: "A hopeful mystery in a flooded city.",
    ...overrides,
  };
}

test("setup jobs run Guided Propose and Refine with bounded inputs, salvage, repair, and ephemeral metrics", async (t) => {
  let repair = true;
  const chat = scriptedChat({
    guided: () => {
      if (repair) {
        repair = false;
        return { content: "not json", finishReason: "stop", usage: { promptTokens: 5, completionTokens: 7 } };
      }
      return {
        ...responseOk({
          fields: { title: "Flooded City" },
          characters: [
            { name: "Mira", description: "Pilot.", hook: "Owes a debt.", drive: "Protect the district." },
            { name: "Tomas", description: "Clerk.", hook: "Seeks a key.", drive: "Find the keel." },
            { name: "Sela", description: "Guard.", hook: "Hides a past.", drive: "Keep peace." },
            { name: "Extra", description: "Too many.", hook: "Hook.", drive: "Drive." },
          ],
          yourHook: "Keep the ferry afloat.",
          questions: [
            { text: "What matters most?", options: ["A", "B", "C"] },
            { text: "What do you hide?", options: ["A", "B", "C"] },
          ],
          pitch: "FORBIDDEN_PITCH",
          contentBoundaries: "FORBIDDEN_BOUNDARIES",
        }),
        usage: { promptTokens: 6, completionTokens: 8 },
      };
    },
  });
  const host = await createHost(
    t,
    { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } },
    {
      randomUUID: (() => {
        let next = 0;
        return () => `00000000-0000-4000-8000-${String((next += 1)).padStart(12, "0")}`;
      })(),
    },
  );
  const started = await host.invoke("POST", "/setup-jobs/guided", guidedBody());
  assert.equal(started.status, 202, JSON.stringify(started.body));
  assert.equal(started.body.kind, "guided");
  assert.equal(started.body.mode, "propose");
  const settled = await waitSetup(host, started.body.jobId);
  assert.equal(settled.body.status, "completed", JSON.stringify(settled.body));
  assert.equal(settled.body.result.kind, "guided");
  assert.equal(settled.body.result.proposal.characters.length, 4, "four valid characters survive");
  assert.equal(settled.body.result.proposal.fields.contentBoundaries, undefined);
  assert.equal(settled.body.result.proposal.pitch, undefined);
  assert.ok(settled.body.result.warnings.some((entry) => entry.includes("contentBoundaries")));
  assert.ok(settled.body.result.warnings.some((entry) => entry.includes("Forbidden")) === false);
  assert.equal(settled.body.metrics.promptCharacters > 0, true);
  assert.equal(settled.body.metrics.repairAttempted, true);
  assert.equal(settled.body.metrics.repairSucceeded, true);
  assert.equal("rawOutputs" in settled.body.metrics, false, "setup jobs skip raw model output");
  assert.equal(settled.body.metrics.usage.promptTokens, 11);
  assert.equal(settled.body.metrics.usage.outputTokens, 15);
  assert.ok(settled.body.elapsedMs >= 0);
  const guidedCalls = host.models.calls.chatInputs.filter((call) =>
    chatKinds()(call.messages).startsWith("You help the player prepare"),
  );
  assert.equal(guidedCalls.length, 2, "one repair");
  for (const call of guidedCalls) {
    assert.equal(call.messages[0].content.endsWith(CHILD_SAFETY_RULE), true);
    assert.equal(call.reasoningEffort, undefined);
    assert.equal(call.maxTokens, 8192);
  }
  const largest = Math.max(
    ...guidedCalls.map((call) => call.messages.reduce((total, message) => total + message.content.length, 0)),
  );
  assert.equal(settled.body.metrics.promptCharacters, largest, "largest attempt includes repair");

  const proposal = settled.body.result.proposal;
  const refineChat = scriptedChat({
    guided: () =>
      responseOk({
        fields: { tone: "grim mystery" },
        characters: [
          { name: "Mira", description: "Pilot.", hook: "Owes a debt.", drive: "Protect the district." },
          { name: "Tomas", description: "Clerk.", hook: "Seeks a key.", drive: "Find the keel." },
          { name: "Sela", description: "Guard.", hook: "Hides a past.", drive: "Keep peace." },
        ],
        questions: [
          { text: "What matters most?", options: ["A", "B", "C"] },
          { text: "What do you hide?", options: ["A", "B", "C"] },
        ],
      }),
  });
  host.models.calls.chatInputs.length = 0;
  const host2 = await createHost(t, {
    "conn-1": { chat: refineChat, maxContext: 20000, maxOutputTokens: 8192 },
  });
  const { request: _request, ...guidedBase } = guidedBody();
  const refine = await host2.invoke("POST", "/setup-jobs/guided", {
    ...guidedBase,
    mode: "refine",
    previous: proposal,
    selection: { characterIndex: 0 },
    answers: ["Protect the neighbors.", "Never abandon a passenger."],
    feedback: "Make it stranger.",
  });
  assert.equal(refine.status, 202, JSON.stringify(refine.body));
  const refineSettled = await waitSetup(host2, refine.body.jobId);
  assert.equal(refineSettled.body.result.proposal.fields.tone, "grim mystery");
  const refinePrompt = host2.models.calls.chatInputs[0].messages.map((message) => message.content).join("\n");
  assert.match(refinePrompt, /Selection: character 1 \(Mira\)/u);
  assert.match(refinePrompt, /Protect the neighbors\./u);
  assert.match(refinePrompt, /Never abandon a passenger\./u);
  assert.match(refinePrompt, /Make it stranger\./u);
  assert.equal(refinePrompt.includes("FORBIDDEN"), false);
  assert.equal(host.documents.calls.create, 0);
  assert.equal(host.documents.calls.update, 0);
  assert.equal([...host.documents.records.values()].length, 0);
});

test("Pitch setup returns rendered pitch, validates inputs, and exposes typed errors", async (t) => {
  const chat = scriptedChat({
    pitch: () =>
      responseOk({
        start: "A flooded quay.",
        hook: "The locks stay shut.",
        play: "Find who holds the key.",
        directions: ["Follow the ledger.", "Watch the tide.", "Extra direction", "One too many."],
      }),
  });
  const host = await createHost(t, { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } });
  const started = await host.invoke(
    "POST",
    "/setup-jobs/pitch",
    pitchBody({
      chosenCharacter: {
        name: "Mira",
        description: "A ferry pilot.",
        hook: "Owes the guild a debt.",
        drive: "Protect the lower district.",
      },
      drivesLine: "Drives: Protect the lower district.; Help the neighbors.",
      previousPitch: "Start: Old quay.",
      feedback: "More mystery.",
    }),
  );
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitSetup(host, started.body.jobId);
  assert.equal(settled.body.result.kind, "pitch");
  assert.match(settled.body.result.rendered, /^Start: A flooded quay\./u);
  assert.equal(settled.body.result.pitch.directions.length, 3);
  assert.ok(settled.body.result.warnings.length > 0);
  assert.equal(settled.body.metrics.repairAttempted, false);
  assert.equal(host.models.calls.chatInputs[0].messages[0].content.endsWith(CHILD_SAFETY_RULE), true);
  assert.equal(host.models.calls.chatInputs[0].reasoningEffort, undefined);
  const prompt = host.models.calls.chatInputs[0].messages.map((message) => message.content).join("\n");
  assert.match(prompt, /Chosen player character:/u);
  assert.match(prompt, /Name: Mira/u);
  assert.match(prompt, /Chosen Drives:\nDrives: Protect the lower district/u);
  assert.match(prompt, /Previous pitch:\nStart: Old quay\./u);
  assert.match(prompt, /Player feedback:\nMore mystery\./u);
  assert.equal(host.documents.calls.create, 0);

  const badField = await host.invoke("POST", "/setup-jobs/pitch", pitchBody({ fields: { title: "" } }));
  assert.equal(badField.status, 400);
  const missingConnection = await host.invoke(
    "POST",
    "/setup-jobs/pitch",
    pitchBody({ connectionId: "missing" }),
  );
  assert.equal(missingConnection.status, 409, JSON.stringify(missingConnection.body));
  assert.equal(missingConnection.body.error, "connection_unavailable");
  const unknown = await host.invoke("GET", "/setup-jobs/nope-missing");
  assert.equal(unknown.status, 404);
});

test("Pitch setup uses the Planning connection and falls back to the Narrator", async (t) => {
  const chat = scriptedChat({
    pitch: () =>
      responseOk({
        start: "A flooded quay.",
        hook: "The locks stay shut.",
        play: "Find who holds the key.",
        directions: ["Follow the ledger.", "Watch the tide."],
      }),
  });
  const host = await createHost(t, {
    "conn-1": { chat, model: "narrator-model" },
    "conn-planning": { chat, model: "planning-model" },
  });
  const planned = await host.invoke(
    "POST",
    "/setup-jobs/pitch",
    pitchBody({ planConnectionId: "conn-planning" }),
  );
  assert.equal(planned.status, 202, JSON.stringify(planned.body));
  const plannedSettled = await waitSetup(host, planned.body.jobId);
  assert.equal(plannedSettled.body.status, "completed", JSON.stringify(plannedSettled.body));
  assert.equal(plannedSettled.body.metrics.modelName, "planning-model");
  assert.equal(host.models.calls.chatInputs.at(-1).connectionId, "conn-planning");

  const fallback = await host.invoke("POST", "/setup-jobs/pitch", pitchBody());
  assert.equal(fallback.status, 202, JSON.stringify(fallback.body));
  const fallbackSettled = await waitSetup(host, fallback.body.jobId);
  assert.equal(fallbackSettled.body.status, "completed", JSON.stringify(fallbackSettled.body));
  assert.equal(fallbackSettled.body.metrics.modelName, "narrator-model");
  assert.equal(host.models.calls.chatInputs.at(-1).connectionId, "conn-1");

  const sameAsNarrator = await host.invoke(
    "POST",
    "/setup-jobs/pitch",
    pitchBody({ planConnectionId: "conn-1" }),
  );
  assert.equal(sameAsNarrator.status, 202, JSON.stringify(sameAsNarrator.body));
  await waitSetup(host, sameAsNarrator.body.jobId);
  assert.equal(host.models.calls.chatInputs.at(-1).connectionId, "conn-1");

  const missing = await host.invoke(
    "POST",
    "/setup-jobs/pitch",
    pitchBody({ planConnectionId: "missing-planning" }),
  );
  assert.equal(missing.status, 409, JSON.stringify(missing.body));
  assert.equal(missing.body.error, "connection_unavailable");
  assert.equal(
    missing.body.message,
    "The selected Planning connection is not available. Choose another saved Connection.",
  );
  const invalid = await host.invoke("POST", "/setup-jobs/pitch", pitchBody({ planConnectionId: "random" }));
  assert.equal(invalid.status, 400, JSON.stringify(invalid.body));

  host.models.calls.chatInputs.length = 0;
  const guided = await host.invoke("POST", "/setup-jobs/guided", guidedBody());
  assert.equal(guided.status, 202, JSON.stringify(guided.body));
  const guidedSettled = await waitSetup(host, guided.body.jobId);
  assert.equal(guidedSettled.body.status, "completed", JSON.stringify(guidedSettled.body));
  assert.equal(host.models.calls.chatInputs.at(-1).connectionId, "conn-1");
});

test("setup jobs cancel, expire, rejoin by job id, and never lock Turn admission", async (t) => {
  let clock = 1_000_000;
  let resolvePitch;
  const pitchPending = new Promise((resolve) => {
    resolvePitch = resolve;
  });
  let pendingSystem = null;
  const chat = (messages) => {
    const system = chatKinds()(messages);
    if (system.startsWith("You write one player-safe Story pitch")) {
      if (pendingSystem === null) {
        pendingSystem = system;
        return pitchPending;
      }
      return responseOk({
        start: "A flooded quay.",
        hook: "The locks stay shut.",
        play: "Find who holds the key.",
        directions: ["Follow the ledger.", "Watch the tide."],
      });
    }
    if (system.startsWith("You create a hidden story plan")) {
      return responseOk({
        hook: "Hidden hook.",
        opening: "At the dock.",
        threads: [
          {
            title: "Open the river",
            objective: "Find the key.",
            lead: "The ledger",
            secret: "The guild holds it.",
            turn: "The ledger names the guild.",
            conclusion: "The guild offers a bargain for the key.",
          },
        ],
        pressures: [],
      });
    }
    if (system.startsWith("You are the narrator and game master")) {
      return proseReply(
        /^# Your job\n\nOPENING$/mu.test(messages.at(-1)?.content ?? "") ? "Rain falls." : "The dock.",
      );
    }
    if (system.startsWith("You read one finished turn")) {
      return /Turn type:\s*opening/u.test(messages.at(-1)?.content ?? "")
        ? openingRecordsReply()
        : recordsReply({ recap: "The dock." });
    }
    if (system.startsWith("You decide one thing only")) {
      return { content: JSON.stringify({ check: null }), finishReason: "stop" };
    }
    return { content: JSON.stringify({}), finishReason: "stop" };
  };
  const host = await createHost(
    t,
    { "conn-1": { chat } },
    {
      setupJobManagerOptions: { ttlMs: 50, now: () => clock },
      jobManagerOptions: { now: () => clock },
    },
  );

  const setup = await host.invoke("POST", "/setup-jobs/pitch", pitchBody());
  assert.equal(setup.status, 202, JSON.stringify(setup.body));
  const setupJobId = setup.body.jobId;
  const running = await host.invoke("GET", `/setup-jobs/${setupJobId}`);
  assert.equal(running.status, 200);
  assert.equal(running.body.status, "running");
  assert.ok(pendingSystem !== null);

  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  assert.equal(host.service.jobs.activeJobForCampaign(campaignId), null);
  const opened = await openCampaign(host, campaignId, "req-open-while-setup");
  assert.equal(opened.turnId.startsWith("tavola:turn:"), true);
  const rejoin = await host.invoke("GET", `/setup-jobs/${setupJobId}`);
  assert.equal(rejoin.status, 200);
  assert.equal(rejoin.body.status, "running", "reload rejoins the live setup job by id");

  const cancelled = await host.invoke("POST", `/setup-jobs/${setupJobId}/cancel`);
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  assert.equal(cancelled.body.status, "cancelled");
  assert.equal(cancelled.body.error.code, "cancelled");
  resolvePitch(
    responseOk({
      start: "A flooded quay.",
      hook: "The locks stay shut.",
      play: "Find who holds the key.",
      directions: ["Follow the ledger.", "Watch the tide."],
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  const afterCancel = await host.invoke("GET", `/setup-jobs/${setupJobId}`);
  assert.equal(afterCancel.body.status, "cancelled");

  pendingSystem = "already-used";
  const second = await host.invoke("POST", "/setup-jobs/pitch", pitchBody());
  assert.equal(second.status, 202, JSON.stringify(second.body));
  const settled = await waitSetup(host, second.body.jobId);
  assert.equal(settled.body.status, "completed");
  clock += 100;
  const expired = await host.invoke("GET", `/setup-jobs/${second.body.jobId}`);
  assert.equal(expired.status, 404, "finished setup results expire");

  let abortingPending = null;
  let rejectAbort;
  const abortChat = (messages, options) => {
    const system = chatKinds()(messages);
    if (system.startsWith("You write one player-safe Story pitch")) {
      return new Promise((resolve, reject) => {
        rejectAbort = reject;
        abortingPending = options.signal;
        options.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    }
    return chat(messages);
  };
  const host2 = await createHost(
    t,
    { "conn-1": { chat: abortChat } },
    { setupJobManagerOptions: { ttlMs: 50, now: () => clock } },
  );
  const slow = await host2.invoke("POST", "/setup-jobs/pitch", pitchBody());
  assert.equal(slow.status, 202);
  const slowRunning = await host2.invoke("GET", `/setup-jobs/${slow.body.jobId}`);
  assert.equal(slowRunning.body.status, "running");
  assert.ok(abortingPending !== null);
  clock += 100;
  const slowExpired = await host2.invoke("GET", `/setup-jobs/${slow.body.jobId}`);
  assert.equal(slowExpired.body.status, "failed");
  assert.equal(slowExpired.body.error.code, "expired");
  void rejectAbort;
});

test("draft pitch saves before opening, fresh opening needs it, and PATCH refuses pitch changes after opening", async (t) => {
  const plan = {
    hook: "Hidden hook.",
    opening: "At the dock.",
    threads: [
      {
        title: "Open the river",
        objective: "Find the key.",
        lead: "The ledger",
        secret: "The guild holds it.",
        turn: "The ledger names the guild.",
        conclusion: "The guild offers a bargain for the key.",
      },
    ],
    pressures: [],
  };
  const chat = scriptedChat({
    plan: () => responseOk(plan),
    narrator: () => proseReply("Rain falls."),
    records: () => openingRecordsReply(),
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const draft = await host.invoke("POST", "/campaigns", {
    title: "Flooded City",
    premise: "A river city floods.",
    tone: "hopeful mystery",
    playerName: "Mira",
    playerDescription: "A ferry pilot.",
    narratorConnectionId: "conn-1",
  });
  assert.equal(draft.status, 201, JSON.stringify(draft.body));
  const draftId = draft.body.campaign.id;
  assert.equal(draft.body.campaign.openingPlan, "");
  const emptyOpen = await host.invoke("POST", `/campaigns/${draftId}/opening`, {
    requestId: "req-no-pitch",
    expectedHeadRequestId: null,
  });
  assert.equal(emptyOpen.status, 409, JSON.stringify(emptyOpen.body));
  assert.equal(emptyOpen.body.error, "pitch_required");
  assert.equal(host.models.calls.chatComplete, 0);
  assert.equal(host.documents.peek(draftId).data.openingPlan, "");

  const savedPitch = "A flooded river city where the locks stay closed.";
  const saved = await host.invoke("PATCH", `/campaigns/${draftId}`, {
    expectedRevision: draft.body.revision,
    openingPlan: savedPitch,
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.campaign.openingPlan, savedPitch);

  const started = await host.invoke("POST", "/setup-jobs/pitch", pitchBody());
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const opened = await openCampaign(host, draftId, "req-open");
  const locked = await host.invoke("PATCH", `/campaigns/${draftId}`, {
    expectedRevision: saved.body.revision,
    openingPlan: "A different pitch after opening.",
  });
  assert.equal(locked.status, 409, JSON.stringify(locked.body));
  assert.equal(locked.body.error, "pitch_locked");
  assert.equal(locked.body.message, "The Story pitch is locked after the opening.");
  const unchanged = host.documents.peek(draftId);
  assert.equal(unchanged.data.openingPlan, savedPitch);
  assert.equal(unchanged.revision, saved.body.revision);
  assert.equal(host.documents.peek(opened.turnId).data.stateAfter.plan.hook, "Hidden hook.");
});

test("an in-flight opening locks the Story pitch before commit", async (t) => {
  let resolvePlan;
  const planPending = new Promise((resolve) => {
    resolvePlan = resolve;
  });
  let planStarted = false;
  const plan = {
    hook: "Hidden hook.",
    opening: "At the dock.",
    threads: [
      {
        title: "Open the river",
        objective: "Find the key.",
        lead: "The ledger",
        secret: "The guild holds it.",
        turn: "The ledger names the guild.",
        conclusion: "The guild offers a bargain for the key.",
      },
    ],
    pressures: [],
  };
  const chat = scriptedChat({
    plan: () => {
      planStarted = true;
      return planPending;
    },
    narrator: () => proseReply("Rain falls."),
    records: () => openingRecordsReply(),
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const draft = await createCampaign(host);
  const draftId = draft.campaign.id;
  const originalPitch = "A flooded river city where the locks stay closed.";
  const saved = await host.invoke("PATCH", `/campaigns/${draftId}`, {
    expectedRevision: draft.revision,
    openingPlan: originalPitch,
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const started = await host.invoke("POST", `/campaigns/${draftId}/opening`, {
    requestId: "req-open-inflight",
    expectedHeadRequestId: null,
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await waitForCondition(() => planStarted, "opening plan call");
  const blocked = await host.invoke("PATCH", `/campaigns/${draftId}`, {
    expectedRevision: saved.body.revision,
    openingPlan: "A different pitch while the opening runs.",
  });
  assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
  assert.equal(blocked.body.error, "pitch_locked");
  const unchanged = host.documents.peek(draftId);
  assert.equal(unchanged.data.openingPlan, originalPitch);
  assert.equal(unchanged.revision, saved.body.revision);
  resolvePlan(responseOk(plan));
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  assert.equal(host.documents.peek(draftId).data.openingPlan, originalPitch);
  const planCall = host.models.calls.chatInputs.find((call) =>
    chatKinds()(call.messages).startsWith("You create a hidden story plan"),
  );
  const planText = planCall.messages.map((message) => message.content).join("\n");
  assert.match(planText, new RegExp(originalPitch));
  assert.equal(planText.includes("A different pitch"), false);
});
