import test from "node:test";
import assert from "node:assert/strict";
import { canonicalJson } from "../src/core/canonical.ts";
import { PITCH_HISTORY_LIMITS } from "../src/core/limits.ts";
import { CHILD_SAFETY_RULE } from "../src/core/prompt.ts";
import { estimatePromptTokens, pitchOutputTokenCap, promptTokenBudget } from "../src/core/prompt-base.ts";
import { fitPitchMessages } from "../src/core/prompt-m3.ts";
import { REPAIR_FIT_ERROR_MESSAGE } from "../src/server/generator.ts";
import { parsePitchSlateResponse, renderPitch } from "../src/core/setup.ts";
import {
  createCampaign,
  createHost,
  fixedUuidSequence,
  openCampaign,
  proseReply,
  recordsReply,
  openingRecordsReply,
  scriptedChat,
  waitSetup,
  writeCounts,
} from "./host-kit.mjs";
import { callKindOf, defaultPlanReply, responseOk, waitForCondition, waitForJob } from "./fake-host.mjs";

function chatKinds() {
  return (messages) => messages.find((message) => message.role === "system")?.content ?? "";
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

function pitchCandidate(overrides = {}) {
  return {
    start: "A flooded quay.",
    hook: "The locks stay shut.",
    play: "Find who holds the key.",
    directions: ["Follow the ledger.", "Watch the tide."],
    ...overrides,
  };
}

// The default slate answers four identical candidates, so the local selection
// returns the same rendered pitch for every draw.
function pitchReply(overrides = {}) {
  const candidate = pitchCandidate(overrides);
  return { pitches: [candidate, candidate, candidate, candidate] };
}

function slateReply(candidates) {
  return responseOk({ pitches: candidates });
}

function startPitch(host, campaignId, expectedRevision, overrides = {}) {
  return host.invoke("POST", "/setup-jobs/pitch", pitchBody({ campaignId, expectedRevision, ...overrides }));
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
      responseOk(
        pitchReply({
          directions: ["Follow the ledger.", "Watch the tide.", "Extra direction", "One too many."],
        }),
      ),
  });
  const host = await createHost(t, { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } });
  const draft = await createCampaign(host);
  const pitchFields = { campaignId: draft.campaign.id, expectedRevision: draft.revision };
  const createsBefore = host.documents.calls.create;
  const started = await host.invoke(
    "POST",
    "/setup-jobs/pitch",
    pitchBody({
      ...pitchFields,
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
  assert.equal(host.documents.calls.create, createsBefore);

  const badField = await host.invoke(
    "POST",
    "/setup-jobs/pitch",
    pitchBody({ ...pitchFields, fields: { title: "" } }),
  );
  assert.equal(badField.status, 400);
  const missingConnection = await host.invoke(
    "POST",
    "/setup-jobs/pitch",
    pitchBody({
      ...pitchFields,
      expectedRevision: host.documents.peek(pitchFields.campaignId).revision,
      connectionId: "missing",
    }),
  );
  assert.equal(missingConnection.status, 409, JSON.stringify(missingConnection.body));
  assert.equal(missingConnection.body.error, "connection_unavailable");
  const unknown = await host.invoke("GET", "/setup-jobs/nope-missing");
  assert.equal(unknown.status, 404);
});

test("a pitch job finished while the view is unmounted leaves a remounted client at the job campaign revision", async (t) => {
  let resolvePitch;
  const pendingPitch = new Promise((resolve) => {
    resolvePitch = resolve;
  });
  let pitchPending = false;
  const chat = (messages) => {
    if (chatKinds()(messages).startsWith("You write player-safe Story pitch candidates")) {
      if (!pitchPending) {
        pitchPending = true;
        return pendingPitch;
      }
      return responseOk(pitchReply());
    }
    return { content: "{}", finishReason: "stop" };
  };
  const host = await createHost(t, { "conn-1": { chat } });
  const draft = await createCampaign(host);
  const campaignId = draft.campaign.id;
  const started = await host.invoke(
    "POST",
    "/setup-jobs/pitch",
    pitchBody({ campaignId, expectedRevision: draft.revision }),
  );
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await waitForCondition(() => pitchPending, "pitch call pending");
  const running = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(running.body.revision, draft.revision, "campaign revision before the job completes");
  resolvePitch(responseOk(pitchReply()));
  const settled = await waitSetup(host, started.body.jobId);
  assert.equal(settled.body.status, "completed", JSON.stringify(settled.body));
  assert.equal(settled.body.history, "recorded");
  assert.equal(settled.body.baseRevision, draft.revision);
  assert.equal(settled.body.campaignRevision, draft.revision + 1);
  const remount = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(
    remount.body.revision,
    settled.body.campaignRevision,
    "a remounted view already reads the job's campaign revision",
  );
});

test("Pitch setup uses the Planning connection and falls back to the Narrator", async (t) => {
  const chat = scriptedChat({
    pitch: () => responseOk(pitchReply()),
  });
  const host = await createHost(t, {
    "conn-1": { chat, model: "narrator-model" },
    "conn-planning": { chat, model: "planning-model" },
  });
  const draft = await createCampaign(host);
  const pitchFields = { campaignId: draft.campaign.id, expectedRevision: draft.revision };
  const planned = await host.invoke(
    "POST",
    "/setup-jobs/pitch",
    pitchBody({ ...pitchFields, planConnectionId: "conn-planning" }),
  );
  assert.equal(planned.status, 202, JSON.stringify(planned.body));
  const plannedSettled = await waitSetup(host, planned.body.jobId);
  assert.equal(plannedSettled.body.status, "completed", JSON.stringify(plannedSettled.body));
  assert.equal(plannedSettled.body.metrics.modelName, "planning-model");
  assert.equal(host.models.calls.chatInputs.at(-1).connectionId, "conn-planning");
  pitchFields.expectedRevision = plannedSettled.body.campaignRevision;

  const fallback = await host.invoke("POST", "/setup-jobs/pitch", pitchBody(pitchFields));
  assert.equal(fallback.status, 202, JSON.stringify(fallback.body));
  const fallbackSettled = await waitSetup(host, fallback.body.jobId);
  assert.equal(fallbackSettled.body.status, "completed", JSON.stringify(fallbackSettled.body));
  assert.equal(fallbackSettled.body.metrics.modelName, "narrator-model");
  assert.equal(host.models.calls.chatInputs.at(-1).connectionId, "conn-1");
  pitchFields.expectedRevision = fallbackSettled.body.campaignRevision;

  const sameAsNarrator = await host.invoke(
    "POST",
    "/setup-jobs/pitch",
    pitchBody({ ...pitchFields, planConnectionId: "conn-1" }),
  );
  assert.equal(sameAsNarrator.status, 202, JSON.stringify(sameAsNarrator.body));
  const sameAsNarratorSettled = await waitSetup(host, sameAsNarrator.body.jobId);
  assert.equal(host.models.calls.chatInputs.at(-1).connectionId, "conn-1");
  pitchFields.expectedRevision = sameAsNarratorSettled.body.campaignRevision;

  const missing = await host.invoke(
    "POST",
    "/setup-jobs/pitch",
    pitchBody({ ...pitchFields, planConnectionId: "missing-planning" }),
  );
  assert.equal(missing.status, 409, JSON.stringify(missing.body));
  assert.equal(missing.body.error, "connection_unavailable");
  assert.equal(
    missing.body.message,
    "The selected Planning connection is not available. Choose another saved Connection.",
  );
  const invalid = await host.invoke(
    "POST",
    "/setup-jobs/pitch",
    pitchBody({ ...pitchFields, planConnectionId: "random" }),
  );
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
    if (system.startsWith("You write player-safe Story pitch candidates")) {
      if (pendingSystem === null) {
        pendingSystem = system;
        return pitchPending;
      }
      return responseOk(pitchReply());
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

  const draft = await createCampaign(host);
  const campaignId = draft.campaign.id;
  const firstPitchBody = pitchBody({ campaignId, expectedRevision: draft.revision });
  const setup = await host.invoke("POST", "/setup-jobs/pitch", firstPitchBody);
  assert.equal(setup.status, 202, JSON.stringify(setup.body));
  const setupJobId = setup.body.jobId;
  const running = await host.invoke("GET", `/setup-jobs/${setupJobId}`);
  assert.equal(running.status, 200);
  assert.equal(running.body.status, "running");
  assert.ok(pendingSystem !== null);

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
  resolvePitch(responseOk(pitchReply()));
  await new Promise((resolve) => setTimeout(resolve, 10));
  const afterCancel = await host.invoke("GET", `/setup-jobs/${setupJobId}`);
  assert.equal(afterCancel.body.status, "cancelled");

  pendingSystem = "already-used";
  const second = await host.invoke("POST", "/setup-jobs/pitch", firstPitchBody);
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
    if (system.startsWith("You write player-safe Story pitch candidates")) {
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
  const draft2 = await createCampaign(host2);
  const slow = await host2.invoke(
    "POST",
    "/setup-jobs/pitch",
    pitchBody({ campaignId: draft2.campaign.id, expectedRevision: draft2.revision }),
  );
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

  const started = await host.invoke(
    "POST",
    "/setup-jobs/pitch",
    pitchBody({ campaignId: draftId, expectedRevision: saved.body.revision }),
  );
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settledPitch = await waitSetup(host, started.body.jobId);
  assert.equal(settledPitch.body.status, "completed", JSON.stringify(settledPitch.body));
  assert.equal(settledPitch.body.history, "recorded");
  const currentRevision = host.documents.peek(draftId).revision;
  const opened = await openCampaign(host, draftId, "req-open");
  const locked = await host.invoke("PATCH", `/campaigns/${draftId}`, {
    expectedRevision: currentRevision,
    openingPlan: "A different pitch after opening.",
  });
  assert.equal(locked.status, 409, JSON.stringify(locked.body));
  assert.equal(locked.body.error, "pitch_locked");
  assert.equal(locked.body.message, "The Story pitch is locked after the opening.");
  const unchanged = host.documents.peek(draftId);
  assert.equal(unchanged.data.openingPlan, savedPitch);
  assert.equal(unchanged.revision, currentRevision);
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

test("pitch history records Debug-on first and rewrite pitches with notes, model, budget, and raw output", async (t) => {
  const replies = [
    responseOk(pitchReply({ start: "First quay start." })),
    responseOk(pitchReply({ start: "Second quay start." })),
  ];
  let index = 0;
  const chat = scriptedChat({ pitch: () => replies[Math.min(index++, replies.length - 1)] });
  const host = await createHost(t, { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } });
  const draft = await createCampaign(host);
  const campaignId = draft.campaign.id;
  const expectedBudget = promptTokenBudget({ maxContext: 20000, maxOutputTokens: 8192 });
  const first = await startPitch(host, campaignId, draft.revision);
  assert.equal(first.status, 202, JSON.stringify(first.body));
  const firstSettled = await waitSetup(host, first.body.jobId);
  assert.equal(firstSettled.body.status, "completed", JSON.stringify(firstSettled.body));
  assert.equal(firstSettled.body.history, "recorded");
  assert.equal(firstSettled.body.baseRevision, draft.revision);
  assert.equal(firstSettled.body.campaignRevision, draft.revision + 1);
  assert.equal("rawOutputs" in firstSettled.body.metrics, false);
  assert.equal(JSON.stringify(firstSettled.body.metrics).includes("First quay start."), false);

  const afterFirst = host.documents.peek(campaignId);
  assert.equal(afterFirst.revision, firstSettled.body.campaignRevision);
  assert.equal(afterFirst.data.pitchHistory.length, 1);
  const firstEntry = afterFirst.data.pitchHistory[0];
  assert.equal(firstEntry.notes, "");
  assert.equal(firstEntry.pitch, firstSettled.body.result.rendered);
  assert.equal(firstEntry.model.modelName, "fake-model");
  assert.equal(firstEntry.model.providerImplementation, "FakeProvider");
  assert.equal(firstEntry.model.promptTokenBudget, expectedBudget);
  assert.deepEqual(firstEntry.model.promptCuts, []);
  assert.equal(firstEntry.model.rawOutputs.length, 1);
  assert.equal(firstEntry.model.rawOutputs[0].attempt, "first");
  assert.equal(firstEntry.model.rawOutputs[0].text, replies[0].content);
  assert.equal(firstEntry.model.rawOutputs[0].truncated, false);
  assert.ok(typeof firstEntry.at === "string" && !Number.isNaN(Date.parse(firstEntry.at)));

  const second = await startPitch(host, campaignId, firstSettled.body.campaignRevision, {
    previousPitch: firstSettled.body.result.rendered,
    feedback: "More mystery.",
  });
  assert.equal(second.status, 202, JSON.stringify(second.body));
  const secondSettled = await waitSetup(host, second.body.jobId);
  assert.equal(secondSettled.body.status, "completed", JSON.stringify(secondSettled.body));
  assert.equal(secondSettled.body.history, "recorded");
  assert.equal(secondSettled.body.baseRevision, firstSettled.body.campaignRevision);
  assert.equal(secondSettled.body.campaignRevision, firstSettled.body.campaignRevision + 1);
  const afterSecond = host.documents.peek(campaignId);
  assert.equal(afterSecond.data.pitchHistory.length, 2);
  const secondEntry = afterSecond.data.pitchHistory[1];
  assert.equal(secondEntry.notes, "More mystery.");
  assert.equal(secondEntry.pitch, secondSettled.body.result.rendered);
  assert.equal(secondEntry.model.rawOutputs[0].text, replies[1].content);
  assert.deepEqual(afterSecond.data.pitchHistory[0], firstEntry);
});

test("pitch history stays off when Debug is off at start or switched off during the job", async (t) => {
  const hostOffStart = await createHost(t, { "conn-1": { chat: scriptedChat({}) } });
  const offDraft = await createCampaign(hostOffStart, { storeRawModelOutput: false });
  assert.equal(offDraft.campaign.storeRawModelOutput, false);
  const offStarted = await startPitch(hostOffStart, offDraft.campaign.id, offDraft.revision);
  assert.equal(offStarted.status, 202, JSON.stringify(offStarted.body));
  const offSettled = await waitSetup(hostOffStart, offStarted.body.jobId);
  assert.equal(offSettled.body.status, "completed", JSON.stringify(offSettled.body));
  assert.equal(offSettled.body.result.kind, "pitch");
  assert.equal(offSettled.body.history, "off");
  assert.equal(offSettled.body.baseRevision, undefined);
  assert.equal(offSettled.body.campaignRevision, undefined);
  assert.equal("rawOutputs" in offSettled.body.metrics, false);
  const offRecord = hostOffStart.documents.peek(offDraft.campaign.id);
  assert.equal(offRecord.revision, offDraft.revision);
  assert.deepEqual(offRecord.data.pitchHistory, []);

  let resolvePitch;
  let pitchStarted = false;
  const pendingPitch = new Promise((resolve) => {
    resolvePitch = resolve;
  });
  const hostOffAppend = await createHost(t, {
    "conn-1": {
      chat: scriptedChat({
        pitch: () => {
          pitchStarted = true;
          return pendingPitch;
        },
      }),
    },
  });
  const onDraft = await createCampaign(hostOffAppend);
  const started = await startPitch(hostOffAppend, onDraft.campaign.id, onDraft.revision);
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await waitForCondition(() => pitchStarted, "pitch start");
  const patched = await hostOffAppend.invoke("PATCH", `/campaigns/${onDraft.campaign.id}`, {
    expectedRevision: onDraft.revision,
    storeRawModelOutput: false,
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  resolvePitch(responseOk(pitchReply()));
  const settled = await waitSetup(hostOffAppend, started.body.jobId);
  assert.equal(settled.body.status, "completed", JSON.stringify(settled.body));
  assert.equal(settled.body.result.kind, "pitch");
  assert.equal(settled.body.history, "off");
  assert.equal(settled.body.baseRevision, undefined);
  assert.equal(settled.body.campaignRevision, undefined);
  const record = hostOffAppend.documents.peek(onDraft.campaign.id);
  assert.equal(record.revision, patched.body.revision);
  assert.deepEqual(record.data.pitchHistory, []);
});

test("pitch history stays off when an opening exists or an opening job is in flight", async (t) => {
  const host = await createHost(t, { "conn-1": { chat: scriptedChat({}) } });
  const draft = await createCampaign(host);
  const opened = await openCampaign(host, draft.campaign.id);
  const afterOpening = host.documents.peek(draft.campaign.id);
  const existing = await startPitch(host, draft.campaign.id, afterOpening.revision);
  assert.equal(existing.status, 202, JSON.stringify(existing.body));
  const existingSettled = await waitSetup(host, existing.body.jobId);
  assert.equal(existingSettled.body.status, "completed", JSON.stringify(existingSettled.body));
  assert.equal(existingSettled.body.result.kind, "pitch");
  assert.equal(existingSettled.body.history, "off");
  assert.equal(host.documents.peek(draft.campaign.id).data.pitchHistory.length, 0);
  assert.equal(opened.turnId.startsWith("tavola:turn:"), true);

  let resolvePitch;
  let pitchStarted = false;
  const pendingPitch = new Promise((resolve) => {
    resolvePitch = resolve;
  });
  let resolvePlan;
  let planStarted = false;
  const pendingPlan = new Promise((resolve) => {
    resolvePlan = resolve;
  });
  const host2 = await createHost(t, {
    "conn-1": {
      chat: scriptedChat({
        pitch: () => {
          pitchStarted = true;
          return pendingPitch;
        },
        plan: () => {
          planStarted = true;
          return pendingPlan;
        },
      }),
    },
  });
  const draft2 = await createCampaign(host2);
  const startedPitch = await startPitch(host2, draft2.campaign.id, draft2.revision);
  assert.equal(startedPitch.status, 202, JSON.stringify(startedPitch.body));
  await waitForCondition(() => pitchStarted, "pitch start");
  const startedOpening = await host2.invoke("POST", `/campaigns/${draft2.campaign.id}/opening`, {
    requestId: "req-open-while-pitch",
    expectedHeadRequestId: null,
  });
  assert.equal(startedOpening.status, 202, JSON.stringify(startedOpening.body));
  await waitForCondition(() => planStarted, "opening plan call");
  resolvePitch(responseOk(pitchReply()));
  const settledPitch = await waitSetup(host2, startedPitch.body.jobId);
  assert.equal(settledPitch.body.status, "completed", JSON.stringify(settledPitch.body));
  assert.equal(settledPitch.body.result.kind, "pitch");
  assert.equal(settledPitch.body.history, "off");
  assert.equal(host2.documents.peek(draft2.campaign.id).data.pitchHistory.length, 0);
  resolvePlan(responseOk(defaultPlanReply()));
  const settledOpening = await waitForJob(host2.invoke, startedOpening.body.jobId);
  assert.equal(settledOpening.body.status, "committed", JSON.stringify(settledOpening.body));
});

test("pitch history reports full over the canonical JSON bound and still returns the pitch", async (t) => {
  const rawPitch = () => {
    const json = JSON.stringify(
      pitchReply({
        start: `A ${"a".repeat(260)}`,
        hook: `B ${"b".repeat(260)}`,
        play: `C ${"c".repeat(260)}`,
      }),
    );
    return { content: `${" ".repeat(4000)}${json}${" ".repeat(4000)}`, finishReason: "stop" };
  };
  const host = await createHost(t, {
    "conn-1": { chat: scriptedChat({ pitch: () => rawPitch() }) },
  });
  const draft = await createCampaign(host);
  const campaignId = draft.campaign.id;
  const first = await startPitch(host, campaignId, draft.revision, {
    previousPitch: "Start: Old quay.",
    feedback: "n".repeat(2000),
  });
  assert.equal(first.status, 202, JSON.stringify(first.body));
  const firstSettled = await waitSetup(host, first.body.jobId);
  assert.equal(firstSettled.body.history, "recorded", JSON.stringify(firstSettled.body));
  const afterFirst = host.documents.peek(campaignId);
  const template = afterFirst.data.pitchHistory[0];
  assert.equal(template.model.rawOutputs.length, 1);
  assert.equal(template.model.rawOutputs[0].text.length, 8000);
  assert.equal(template.model.rawOutputs[0].truncated, true);
  assert.equal(template.notes.length, 2000);

  const seededHistory = [];
  while (canonicalJson([...seededHistory, template]).length <= PITCH_HISTORY_LIMITS.charactersMax) {
    seededHistory.push(structuredClone(template));
    assert.ok(seededHistory.length <= 40, "seed loop stays bounded");
  }
  const seeded = await host.documents.store.update({
    id: campaignId,
    packageId: "tavola",
    expectedRevision: afterFirst.revision,
    name: afterFirst.name,
    description: afterFirst.description,
    data: { ...afterFirst.data, pitchHistory: seededHistory },
    updatedAt: afterFirst.updatedAt,
  });
  assert.ok(seeded, "seeded campaign stores a valid history near the bound");
  let revision = seeded.revision;
  let fullJob = null;
  for (let attempt = 0; attempt < 3 && fullJob === null; attempt += 1) {
    const before = host.documents.peek(campaignId);
    const started = await startPitch(host, campaignId, revision, {
      previousPitch: firstSettled.body.result.rendered,
      feedback: "n".repeat(2000),
    });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const settled = await waitSetup(host, started.body.jobId);
    assert.equal(settled.body.status, "completed", JSON.stringify(settled.body));
    assert.equal(settled.body.result.kind, "pitch");
    if (settled.body.history === "full") {
      assert.equal(settled.body.baseRevision, undefined);
      assert.equal(settled.body.campaignRevision, undefined);
      const after = host.documents.peek(campaignId);
      assert.equal(after.revision, before.revision);
      assert.equal(after.data.pitchHistory.length, before.data.pitchHistory.length);
      assert.equal(after.data.pitchHistory.length, seededHistory.length);
      fullJob = settled;
      break;
    }
    assert.equal(settled.body.history, "recorded");
    const after = host.documents.peek(campaignId);
    assert.ok(after.data.pitchHistory.length > seededHistory.length);
    revision = after.revision;
  }
  assert.ok(fullJob !== null, "a pitch over the bound reports full");
});

test("pitch history write failure reports failed while the pitch still completes", async (t) => {
  const host = await createHost(t, { "conn-1": { chat: scriptedChat({}) } });
  const draft = await createCampaign(host);
  const campaignId = draft.campaign.id;
  host.documents.faults.add({ op: "update", mode: "error", message: "forced pitch history write failure" });
  const started = await startPitch(host, campaignId, draft.revision);
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitSetup(host, started.body.jobId);
  assert.equal(settled.body.status, "completed", JSON.stringify(settled.body));
  assert.equal(settled.body.result.kind, "pitch");
  assert.equal(settled.body.result.rendered.length > 0, true);
  assert.equal(settled.body.history, "failed");
  assert.equal(settled.body.baseRevision, undefined);
  assert.equal(settled.body.campaignRevision, undefined);
  const after = host.documents.peek(campaignId);
  assert.equal(after.revision, draft.revision);
  assert.deepEqual(after.data.pitchHistory, []);
});

test("pitch history reports the base revision when another save lands during the job", async (t) => {
  let resolvePitch;
  let pitchStarted = false;
  const pendingPitch = new Promise((resolve) => {
    resolvePitch = resolve;
  });
  const host = await createHost(t, {
    "conn-1": {
      chat: scriptedChat({
        pitch: () => {
          pitchStarted = true;
          return pendingPitch;
        },
      }),
    },
  });
  const draft = await createCampaign(host);
  const campaignId = draft.campaign.id;
  const started = await startPitch(host, campaignId, draft.revision);
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await waitForCondition(() => pitchStarted, "pitch start");
  const savedElsewhere = await host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: draft.revision,
    title: "Saved elsewhere",
  });
  assert.equal(savedElsewhere.status, 200, JSON.stringify(savedElsewhere.body));
  resolvePitch(responseOk(pitchReply()));
  const settled = await waitSetup(host, started.body.jobId);
  assert.equal(settled.body.status, "completed", JSON.stringify(settled.body));
  assert.equal(settled.body.history, "recorded");
  assert.equal(settled.body.baseRevision, savedElsewhere.body.revision);
  assert.equal(settled.body.campaignRevision, savedElsewhere.body.revision + 1);
  const after = host.documents.peek(campaignId);
  assert.equal(after.data.title, "Saved elsewhere");
  assert.equal(after.data.pitchHistory.length, 1);
  assert.equal(after.revision, settled.body.campaignRevision);
});

test("pitch setup requires campaignId and expectedRevision and finds the campaign", async (t) => {
  const host = await createHost(t, { "conn-1": { chat: scriptedChat({}) } });
  const draft = await createCampaign(host);
  const noCampaign = await host.invoke(
    "POST",
    "/setup-jobs/pitch",
    pitchBody({ expectedRevision: draft.revision }),
  );
  assert.equal(noCampaign.status, 400, JSON.stringify(noCampaign.body));
  assert.equal(noCampaign.body.error, "campaign_required");
  const noRevision = await host.invoke(
    "POST",
    "/setup-jobs/pitch",
    pitchBody({ campaignId: draft.campaign.id }),
  );
  assert.equal(noRevision.status, 400, JSON.stringify(noRevision.body));
  assert.equal(noRevision.body.error, "campaign_required");
  const missing = await startPitch(host, "tavola:campaign:00000000-0000-4000-8000-000000000099", 1);
  assert.equal(missing.status, 400, JSON.stringify(missing.body));
  assert.equal(missing.body.error, "campaign_required");
  assert.equal(host.models.calls.chatComplete, 0);
});

test("pitch start rejects a stale expectedRevision with 409 conflict before model resolution or writes", async (t) => {
  for (const storeRawModelOutput of [true, false]) {
    const host = await createHost(t, {
      "conn-1": { chat: scriptedChat({}) },
      "conn-planning": { chat: scriptedChat({}) },
    });
    const draft = await createCampaign(host, { storeRawModelOutput });
    const campaignId = draft.campaign.id;
    const revised = await host.invoke("PATCH", `/campaigns/${campaignId}`, {
      expectedRevision: draft.revision,
      title: "Revised title",
    });
    assert.equal(revised.status, 200, JSON.stringify(revised.body));
    assert.equal(revised.body.revision, 2);
    const before = host.documents.peek(campaignId);
    host.documents.resetCalls();
    host.models.calls.resolve = 0;
    host.models.calls.resolveForRequest = 0;
    host.models.calls.chatComplete = 0;

    const stale = await startPitch(host, campaignId, 1, { planConnectionId: "conn-planning" });
    assert.equal(stale.status, 409, JSON.stringify(stale.body));
    assert.deepEqual(stale.body, { error: "conflict", currentRevision: 2 });
    assert.equal(typeof stale.body.currentRevision, "number");
    assert.equal(host.models.calls.resolve, 0, "no connection resolution");
    assert.equal(host.models.calls.resolveForRequest, 0, "no Narrator or Planning model resolution");
    assert.equal(host.models.calls.chatComplete, 0, "no model chat call");
    assert.deepEqual(writeCounts(host.documents), { create: 0, update: 0, remove: 0 }, "no history write");
    assert.deepEqual(host.documents.peek(campaignId), before, "revision and pitch history stay unchanged");
  }
});

test("cancelling a pitch job while its history append waits in the campaign queue skips the append", async (t) => {
  let releasePitch;
  const pitchGate = new Promise((resolve) => {
    releasePitch = resolve;
  });
  let pitchCalled = false;
  const chat = scriptedChat({
    pitch: () => {
      pitchCalled = true;
      return pitchGate;
    },
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const draft = await createCampaign(host);
  const campaignId = draft.campaign.id;
  const started = await startPitch(host, campaignId, draft.revision);
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await waitForCondition(() => pitchCalled, "pitch model call");

  let releasePatch;
  let patchUpdating = false;
  const patchGate = new Promise((resolve) => {
    releasePatch = resolve;
  });
  host.documents.hooks.beforeUpdate = async (input) => {
    if (input.id !== campaignId) return;
    patchUpdating = true;
    await patchGate;
  };
  const patchedPromise = host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: draft.revision,
    title: "Saved while pitch finished",
  });
  await waitForCondition(() => patchUpdating, "queued campaign update");

  releasePitch(responseOk(pitchReply({ start: "Late quay start." })));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(host.documents.calls.update, 1, "history append still waits behind the PATCH");

  const cancelled = await host.invoke("POST", `/setup-jobs/${started.body.jobId}/cancel`);
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  assert.equal(cancelled.body.status, "cancelled");

  releasePatch();
  const patched = await patchedPromise;
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  await host.service.queue.run(campaignId, () => {});

  const after = host.documents.peek(campaignId);
  assert.equal(host.documents.calls.update, 1, "cancelled job never calls updateCampaign");
  assert.equal(after.revision, patched.body.revision);
  assert.equal(after.data.title, "Saved while pitch finished");
  assert.deepEqual(after.data.pitchHistory, [], "a cancelled pitch job appends no history");
});

function distinctCandidates() {
  const rows = [
    ["Alphaquay at dawn.", "alpha", "Alpha"],
    ["Brackenmoor at dusk.", "bracken", "Bracken"],
    ["Cinderfell at noon.", "cinder", "Cinder"],
    ["Dunmarrow at midnight.", "dun", "Dun"],
  ];
  return rows.map(([start, t, T]) =>
    pitchCandidate({
      start,
      hook: `The ${t} hook.`,
      play: `The ${t} play.`,
      directions: [`${T} one.`, `${T} two.`],
    }),
  );
}

function slateHost(t, pitch, options = {}, hostOptions = {}) {
  return createHost(
    t,
    { "conn-1": { chat: scriptedChat({ pitch }), maxContext: 20000, maxOutputTokens: 8192, ...options } },
    hostOptions,
  );
}

test("pitch slate selection returns exactly one candidate and replays the identical result", async (t) => {
  const candidates = distinctCandidates();
  const host = await slateHost(t, () => slateReply(candidates), {}, { randomUUID: fixedUuidSequence() });
  const draft = await createCampaign(host);
  const started = await startPitch(host, draft.campaign.id, draft.revision);
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitSetup(host, started.body.jobId);
  assert.equal(settled.body.status, "completed", JSON.stringify(settled.body));
  assert.equal(settled.body.result.kind, "pitch");
  const rendered = settled.body.result.rendered;
  const selected = candidates.filter((candidate) => renderPitch(candidate) === rendered);
  assert.equal(selected.length, 1, "exactly one slate candidate was selected");
  assert.deepEqual(settled.body.result.pitch, selected[0]);
  const resultJson = JSON.stringify(settled.body.result);
  for (const candidate of candidates) {
    if (renderPitch(candidate) === rendered) continue;
    for (const text of [candidate.start, candidate.hook]) assert.equal(resultJson.includes(text), false);
  }
  const replay = await host.invoke("GET", `/setup-jobs/${started.body.jobId}`);
  assert.equal(replay.status, 200);
  assert.deepEqual(
    replay.body.result,
    settled.body.result,
    "completed-job polling replays the identical selection",
  );
});

test("pitch slate Debug on/off keeps raw slate only in Debug history and leaks no unselected pitch", async (t) => {
  const candidates = distinctCandidates();
  for (const storeRawModelOutput of [true, false]) {
    const host = await slateHost(t, () => slateReply(candidates));
    const draft = await createCampaign(host, { storeRawModelOutput });
    const started = await startPitch(host, draft.campaign.id, draft.revision);
    const settled = await waitSetup(host, started.body.jobId);
    assert.equal(settled.body.status, "completed", JSON.stringify(settled.body));
    assert.equal(settled.body.history, storeRawModelOutput ? "recorded" : "off");
    assert.equal("rawOutputs" in settled.body.metrics, false, "client metrics never carry raw output");
    const bodyJson = JSON.stringify(settled.body);
    for (const candidate of candidates) {
      if (renderPitch(candidate) === settled.body.result.rendered) continue;
      assert.equal(
        bodyJson.includes(candidate.start),
        false,
        "public body never leaks unselected candidates",
      );
    }
    const history = host.documents.peek(draft.campaign.id).data.pitchHistory;
    if (!storeRawModelOutput) {
      assert.deepEqual(history, []);
      continue;
    }
    assert.equal(history.length, 1);
    assert.equal(history[0].pitch, settled.body.result.rendered, "history stores the selected pitch only");
    assert.equal(history[0].model.rawOutputs.length, 1);
    assert.equal(history[0].model.rawOutputs[0].truncated, false);
    for (const candidate of candidates)
      assert.ok(history[0].model.rawOutputs[0].text.includes(candidate.start));
  }
});

test("pitch slate calls pass the explicit 16,384-token output cap", async (t) => {
  const host = await slateHost(t, () => responseOk(pitchReply()), {
    maxContext: 200000,
    maxOutputTokens: 32768,
  });
  const draft = await createCampaign(host);
  const started = await startPitch(host, draft.campaign.id, draft.revision);
  const settled = await waitSetup(host, started.body.jobId);
  assert.equal(settled.body.status, "completed", JSON.stringify(settled.body));
  const pitchCalls = host.models.calls.chatInputs.filter((call) => callKindOf(call.messages) === "pitch");
  assert.equal(pitchCalls.length, 1);
  assert.equal(pitchCalls[0].maxTokens, 16384, "slate call uses the explicit 16,384-token output cap");
});

test("a malformed slate gets the single repair and a single-pitch reply never falls back", async (t) => {
  // The first slate is invalid only in its late candidate, whose marker text
  // sits beyond the old 2,000-unit single-pitch repair bound.
  const lateMarker = "Latecandidate marker harbor.";
  const bulky = (text, fill) => `${text} ${fill.repeat(420)}`;
  const firstCandidates = distinctCandidates().map((entry, index) => ({
    ...entry,
    start: index === 3 ? "" : bulky(entry.start, "a"),
    hook: bulky(index === 3 ? lateMarker : entry.hook, "b"),
    play: bulky(entry.play, "c"),
  }));
  let firstContent = "";
  let calls = 0;
  const chat = scriptedChat({
    pitch: () => {
      calls += 1;
      if (calls === 1) {
        const reply = slateReply(firstCandidates);
        firstContent = reply.content;
        return reply;
      }
      return responseOk(pitchReply());
    },
  });
  const host = await createHost(t, { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } });
  const draft = await createCampaign(host);
  const started = await startPitch(host, draft.campaign.id, draft.revision);
  const settled = await waitSetup(host, started.body.jobId);
  assert.equal(settled.body.status, "completed", JSON.stringify(settled.body));
  assert.equal(settled.body.metrics.repairAttempted, true);
  assert.equal(settled.body.metrics.repairSucceeded, true);
  assert.equal(calls, 2, "exactly one repair attempt");
  assert.match(settled.body.result.rendered, /^Start: A flooded quay\./u, "the repaired slate was accepted");
  assert.ok(firstContent.indexOf(lateMarker) > 2000, "late marker sits beyond the old bound");
  const pitchCalls = host.models.calls.chatInputs.filter((call) =>
    chatKinds()(call.messages).startsWith("You write player-safe Story pitch candidates"),
  );
  const repairPrompt = pitchCalls[1].messages.map((message) => message.content).join("\n");
  assert.ok(repairPrompt.includes("pitches[3]"), "format errors name the late candidate");
  assert.ok(repairPrompt.includes(lateMarker), "repair request contains late-slate text");

  let singleCalls = 0;
  const singleChat = scriptedChat({
    pitch: () => {
      singleCalls += 1;
      return responseOk(pitchCandidate());
    },
  });
  const host2 = await createHost(t, {
    "conn-1": { chat: singleChat, maxContext: 20000, maxOutputTokens: 8192 },
  });
  const draft2 = await createCampaign(host2);
  const started2 = await startPitch(host2, draft2.campaign.id, draft2.revision);
  const settled2 = await waitSetup(host2, started2.body.jobId);
  assert.equal(settled2.body.status, "failed", JSON.stringify(settled2.body));
  assert.equal(settled2.body.error.code, "format_invalid");
  assert.equal(singleCalls, 2, "one repair, then failure instead of a single-pitch fallback");
});

test("tight-context slate repair dispatches or fails honestly before repair dispatch", async (t) => {
  const runPitch = async (maxContext, firstRaw, overrides = {}) => {
    let first = true;
    const pitch = () => {
      if (!first) return responseOk(pitchReply());
      first = false;
      return { content: firstRaw, finishReason: "stop" };
    };
    const fit = (messages, { maxTokens }) => {
      const est = estimatePromptTokens(messages);
      return { messages, maxTokens, estimatedTokensBefore: est, trimmed: est + maxTokens > maxContext };
    };
    const host = await slateHost(t, pitch, { maxContext, maxOutputTokens: null, fit });
    const draft = await createCampaign(host);
    const started = await startPitch(host, draft.campaign.id, draft.revision, overrides);
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const settled = await waitSetup(host, started.body.jobId);
    const pitchCalls = host.models.calls.chatInputs.filter((call) => callKindOf(call.messages) === "pitch");
    return { host, settled, pitchCalls };
  };

  const slateRaw = (c, n) => {
    const make = (s) => ({ start: s, hook: s, play: s, directions: [c.repeat(100), c.repeat(100)] });
    const bad = make(c.repeat(n));
    delete bad.play; // missing play on pitches[2]
    return JSON.stringify({ pitches: [make(c.repeat(n)), make(c.repeat(n)), bad, make(c.repeat(n))] });
  };
  const englishRaw = slateRaw("x", 335);
  assert.equal(englishRaw.length, 4704);
  const englishParsed = parsePitchSlateResponse(JSON.parse(englishRaw));
  assert.equal(englishParsed.ok, false);
  const cyrRaw = slateRaw("с", 800);
  assert.ok(cyrRaw.length > 9000);
  const sizedFields = (c, ns) => {
    const [premise, tone, writingDirections, playerDescription, contentBoundaries] = ns.map((n) =>
      c.repeat(n),
    );
    return { ...pitchBody().fields, premise, tone, writingDirections, playerDescription, contentBoundaries };
  };
  const chosenCharacter = {
    name: "M".repeat(40),
    description: "c".repeat(600),
    hook: "h".repeat(300),
    drive: "d".repeat(200),
  };
  const englishOverrides = {
    fields: sizedFields("p", [4000, 1000, 4000, 2000, 2400]),
    chosenCharacter,
    feedback: "f".repeat(1500),
  };
  const cyrOverrides = {
    fields: sizedFields("т", [3200, 800, 3200, 1600, 1600]),
    previousPitch: "п".repeat(1500),
    feedback: "ф".repeat(1000),
  };
  const extraOverrides = {
    drivesLine: `Drives: ${"x".repeat(1392)}`,
    previousPitch: `Previous ${"p".repeat(1990)}`,
  };

  const rows = [
    ["21k English", 21000, englishRaw, englishRaw, { ...englishOverrides, ...extraOverrides }],
    ["24k Cyrillic", 24576, cyrRaw, cyrRaw.slice(0, 9000), cyrOverrides],
  ];
  for (const [name, maxContext, firstRaw, expectedPrevious, overrides] of rows) {
    const { host, settled, pitchCalls } = await runPitch(maxContext, firstRaw, overrides);
    assert.equal(settled.body.status, "completed", `${name}: ${JSON.stringify(settled.body)}`);
    assert.equal(settled.body.metrics.repairAttempted, true, name);
    assert.equal(settled.body.metrics.repairSucceeded, true, name);
    assert.equal(pitchCalls.length, 2, name);
    assert.equal(host.models.calls.chatComplete, 2, name);
    assert.deepEqual(
      pitchCalls.map((c) => c.maxTokens),
      [8192, 8192],
      name,
    );
    assert.match(settled.body.result.rendered, /^Start: A flooded quay\./u, name);
    const lastRepair = pitchCalls[1].messages.at(-1).content;
    assert.ok(lastRepair.includes("pitches[2]"), name);
    assert.equal(lastRepair.endsWith(CHILD_SAFETY_RULE), true, name);
    const sentPrevious = lastRepair.split("Previous reply:\n")[1].split(`\n\n${CHILD_SAFETY_RULE}`)[0];
    assert.equal(sentPrevious, expectedPrevious, `${name}: uncut previousOutput excerpt sent`);
  }

  // Irreducible pre-dispatch repair fit: first fits and dispatches; even fully cut repair is over budget.
  const tinyFields = {
    ...pitchBody().fields,
    premise: "p",
    tone: "t",
    playerName: "M",
    playerDescription: "d",
  };
  const minFirst = fitPitchMessages({ campaign: tinyFields }, { maxTokens: 0 });
  const minRepair = fitPitchMessages(
    { campaign: tinyFields },
    { maxTokens: 0, repair: { previousOutput: englishRaw, formatErrors: englishParsed.errors } },
  );
  const targetBudget = Math.floor((minFirst.tokens + minRepair.tokens) / 2);
  assert.ok(minFirst.tokens < targetBudget && targetBudget < minRepair.tokens);
  const tightContext = 8192 + 600 + targetBudget;
  assert.equal(pitchOutputTokenCap({ maxContext: tightContext, maxOutputTokens: null }), 8192);
  assert.equal(promptTokenBudget({ maxContext: tightContext, maxOutputTokens: null }, 8192), targetBudget);
  const failed = await runPitch(tightContext, englishRaw, { fields: tinyFields });
  assert.equal(failed.settled.body.status, "failed", JSON.stringify(failed.settled.body));
  assert.equal(failed.host.models.calls.chatComplete, 1, "only the first request reached the provider");
  assert.equal(failed.pitchCalls.length, 1);
  assert.equal(failed.settled.body.metrics.repairAttempted, false);
  assert.equal(failed.settled.body.metrics.repairSucceeded, false);
  assert.equal(failed.settled.body.error.code, "format_invalid");
  assert.equal(failed.settled.body.error.message, REPAIR_FIT_ERROR_MESSAGE);
  assert.doesNotMatch(failed.settled.body.error.message, /larger context window/iu);
});

test("pitch slate selection avoids repeats of other campaigns' saved pitches and includes the previous pitch", async (t) => {
  const candidates = distinctCandidates();
  const repeated = candidates[0];
  const host = await slateHost(t, () => slateReply(candidates), {}, { randomUUID: fixedUuidSequence() });
  const other = await createCampaign(host, { openingPlan: renderPitch(repeated) });
  assert.equal(other.campaign.openingPlan, renderPitch(repeated));
  const draft = await createCampaign(host);
  const first = await startPitch(host, draft.campaign.id, draft.revision);
  const firstSettled = await waitSetup(host, first.body.jobId);
  assert.equal(firstSettled.body.status, "completed", JSON.stringify(firstSettled.body));
  assert.notEqual(firstSettled.body.result.rendered, renderPitch(repeated), "saved repeat never selected");
  const second = await startPitch(host, draft.campaign.id, firstSettled.body.campaignRevision, {
    previousPitch: renderPitch(candidates[1]),
    feedback: "More mystery.",
  });
  const secondSettled = await waitSetup(host, second.body.jobId);
  assert.equal(secondSettled.body.status, "completed", JSON.stringify(secondSettled.body));
  const allowed = [renderPitch(candidates[2]), renderPitch(candidates[3])];
  assert.ok(allowed.includes(secondSettled.body.result.rendered), "previous pitch excluded");
});
