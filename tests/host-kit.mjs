import assert from "node:assert/strict";
import { createTavolaService } from "../src/server/service.ts";
import { tavolaWebRoutes } from "../src/server/routes.ts";
import {
  campaignBody,
  createFakeDocuments,
  createFakeFiles,
  createFakeLanguageModels,
  createFakeLogger,
  createFakeWebHost,
  defaultOpeningRecords,
  finishHost,
  progressIdFor,
  responseOk,
  scriptedChat,
  waitForJob,
  writeCounts,
} from "./fake-host.mjs";

export { progressIdFor, writeCounts };

export function fixedUuidSequence(prefix = "00000000-0000-4000-8000-") {
  let next = 0;
  return () => `${prefix}${String((next += 1)).padStart(12, "0")}`;
}

export async function createHost(t, connectionDefinitions = { "conn-1": {} }, options = {}) {
  const documents = options.documents ?? createFakeDocuments();
  const models = options.models ?? createFakeLanguageModels(connectionDefinitions);
  const logger = createFakeLogger();
  const files = options.files ?? createFakeFiles();
  const service = createTavolaService(
    {
      documents: documents.store,
      languageModels: models.host,
      logger: logger.logger,
      files,
      ...(options.resources !== undefined ? { resources: options.resources } : {}),
      ...(options.sprites !== undefined ? { sprites: options.sprites } : {}),
      ...(options.media !== undefined ? { media: options.media } : {}),
    },
    options,
  );
  const fakeHost = createFakeWebHost();
  await fakeHost.registerRoutes(tavolaWebRoutes(service), { prefix: "/api/tavola" });
  const host = {
    documents,
    models,
    logger,
    files,
    service,
    invoke: fakeHost.invoke,
    cleanup: () => service.dispose(),
  };
  return finishHost(t, host);
}

export async function createCampaign(host, overrides = {}) {
  const { recordsConnectionId, planConnectionId, ...createFields } = overrides;
  const response = await host.invoke("POST", "/campaigns", campaignBody(createFields));
  assert.equal(response.status, 201, JSON.stringify(response.body));
  if (recordsConnectionId === undefined && planConnectionId === undefined) return response.body;
  const patch = await host.invoke("PATCH", `/campaigns/${response.body.campaign.id}`, {
    expectedRevision: response.body.revision,
    ...(recordsConnectionId !== undefined ? { recordsConnectionId } : {}),
    ...(planConnectionId !== undefined ? { planConnectionId } : {}),
  });
  assert.equal(patch.status, 200, JSON.stringify(patch.body));
  return { ...response.body, campaign: patch.body.campaign, revision: patch.body.revision };
}

export async function openCampaign(host, campaignId, requestId = "req-open") {
  const started = await host.invoke("POST", `/campaigns/${campaignId}/opening`, {
    requestId,
    expectedHeadRequestId: null,
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  return { jobId: started.body.jobId, turnId: started.body.turnId, requestId };
}

export async function waitSetup(host, jobId, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await host.invoke("GET", `/setup-jobs/${jobId}`);
    if (response.status === 200 && response.body.status !== "running") return response;
    await new Promise((resolve) => setTimeout(resolve, 3));
  }
  throw new Error("Setup job did not settle in time.");
}

export function actBody(requestId, expectedHeadRequestId, action) {
  return { requestId, expectedHeadRequestId, action };
}

export async function startAct(host, campaignId, requestId, expectedHeadRequestId, action) {
  return host.invoke(
    "POST",
    `/campaigns/${campaignId}/turns`,
    actBody(requestId, expectedHeadRequestId, action),
  );
}

export async function commitAct(host, campaignId, requestId, expectedHeadRequestId, action) {
  const started = await startAct(host, campaignId, requestId, expectedHeadRequestId, action);
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  return { jobId: started.body.jobId, turnId: started.body.turnId, requestId };
}

export async function startRoll(host, campaignId, requestId, expectedHeadRequestId, checkId) {
  return host.invoke("POST", `/campaigns/${campaignId}/roll`, {
    requestId,
    expectedHeadRequestId,
    checkId,
  });
}

export async function commitRoll(host, campaignId, requestId, expectedHeadRequestId, checkId) {
  const started = await startRoll(host, campaignId, requestId, expectedHeadRequestId, checkId);
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  return { jobId: started.body.jobId, turnId: started.body.turnId, requestId };
}

export async function startBackOff(host, campaignId, requestId, expectedHeadRequestId, checkId) {
  return host.invoke("POST", `/campaigns/${campaignId}/back-off`, {
    requestId,
    expectedHeadRequestId,
    checkId,
  });
}

export async function commitBackOff(host, campaignId, requestId, expectedHeadRequestId, checkId) {
  const started = await startBackOff(host, campaignId, requestId, expectedHeadRequestId, checkId);
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  return { jobId: started.body.jobId, turnId: started.body.turnId, requestId };
}

export async function commitCorrection(host, campaignId, requestId, expectedHeadRequestId, edits) {
  const started = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId,
    expectedHeadRequestId,
    edits,
  });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  return started.body;
}

export async function startRegenerate(host, campaignId, requestId, targetTurnId, expectedHeadRequestId) {
  return host.invoke("POST", `/campaigns/${campaignId}/regenerate`, {
    requestId,
    targetTurnId,
    expectedHeadRequestId,
  });
}

export async function commitRegenerate(host, campaignId, requestId, targetTurnId, expectedHeadRequestId) {
  const started = await startRegenerate(host, campaignId, requestId, targetTurnId, expectedHeadRequestId);
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  return { jobId: started.body.jobId, turnId: started.body.turnId, requestId };
}

export function decisionReply(check = null) {
  return responseOk({ check });
}

export function decisionCheckReply(overrides = {}) {
  return decisionReply({
    tier: "risky",
    stake: "Force the gate",
    onMiss: "The guard sees you",
    ...overrides,
  });
}

export function proseReply(text) {
  return { content: text, finishReason: "stop" };
}

export function recordsReply(overrides = {}) {
  return responseOk({
    recap: "The ferryman answers.",
    usedComplication: false,
    scene: { location: "River dock" },
    npcs: [],
    quests: [],
    facts: [],
    pressures: [],
    suggestions: [],
    ...overrides,
  });
}

export function openingRecordsReply(overrides = {}) {
  return responseOk(defaultOpeningRecords(overrides));
}

export { createFakeLogger, createFakeDocuments, createFakeLanguageModels, responseOk, scriptedChat };
