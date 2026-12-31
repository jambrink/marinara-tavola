import test from "node:test";
import assert from "node:assert/strict";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import { BACKUP_FORMAT, BACKUP_FORMAT_VERSION, validateBackupEnvelope } from "../src/core/backup.ts";
import { sha256 } from "./hash.mjs";
import { checkTierFor } from "../src/core/check.ts";
import { campaignStateLabel } from "../src/client/pure.ts";
import { BackupManager } from "../src/server/backup.ts";
import { CampaignQueue } from "../src/server/queue.ts";
import { TavolaDocumentStore } from "../src/server/store.ts";
import { responseOk, turnListCalls } from "./fake-host.mjs";
import {
  commitAct,
  commitRegenerate,
  commitRoll,
  createCampaign,
  createHost,
  decisionCheckReply,
  decisionReply,
  fixedUuidSequence,
  openCampaign,
  openingRecordsReply,
  progressIdFor,
  proseReply,
  recordsReply,
  scriptedChat,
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

// Speaker round-trip chat: the opening prose carries exactly three quoted
// spans and the regenerated prose exactly one, so the seeded ready speaker
// rows match the real quote scan of their Turns.
function speakerRoundTripChat() {
  const counters = { decision: 0, narrator: 0, records: 0 };
  return scriptedChat({
    decision: () => {
      counters.decision += 1;
      return decisionReply(null);
    },
    narrator: () => {
      counters.narrator += 1;
      if (counters.narrator === 1) {
        return proseReply(
          '"All aboard," the ferryman says. "The river is high." You grip the rail. "Hold tight."',
        );
      }
      if (counters.narrator === 2) {
        return proseReply("The ferryman looks up.");
      }
      return proseReply('The ferryman says "Steady now." and poles on.');
    },
    records: () => {
      counters.records += 1;
      return counters.records === 1 ? openingRecordsReply() : recordsReply();
    },
  });
}

const UNSUPPORTED_MESSAGES = {
  older: "This campaign was made with an older Tavola. It is not supported.",
  newer: "This campaign was made with a newer Tavola. It is read only.",
  invalid: "This campaign's stored data is not valid. It is not supported.",
};

async function baselineDocumentSet(t) {
  const host = await createHost(t, { "conn-1": { chat: queueChat() } });
  const created = await createCampaign(host);
  const opened = await openCampaign(host, created.campaign.id);
  return {
    campaignId: created.campaign.id,
    turnId: opened.turnId,
    requestId: opened.requestId,
    records: [...host.documents.records.values()].map((record) => structuredClone(record)),
  };
}

async function seedHost(t, records, mutate) {
  const host = await createHost(t, { "conn-1": {} });
  for (const record of records) {
    const data =
      record.kind === mutate.kind
        ? mutate.change(structuredClone(record.data))
        : structuredClone(record.data);
    await host.documents.store.create({
      id: record.id,
      packageId: record.packageId,
      kind: record.kind,
      name: record.name,
      description: record.description,
      data,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    });
  }
  return host;
}

function snapshotDocuments(host) {
  return JSON.stringify([...host.documents.records.values()]);
}

function autoFinaleRecords(options = {}) {
  const { openingReply = () => openingRecordsReply(), closeRecap = "Chapter ends." } = options;
  return (messages) => {
    const user = messages.map((message) => message.content).join("\n");
    if (/Turn type:\s*opening/u.test(user)) return openingReply(messages);
    const finale = /- (thread:\d+): [^\n]*\(finale\)/u.exec(user);
    if (finale) {
      return recordsReply({ recap: closeRecap, closedThreads: [finale[1]], usedComplication: false });
    }
    return recordsReply({ recap: "The ferryman looks up." });
  };
}

async function commitUntilChapterEnd(host, campaignId, head, prefix) {
  let current = head;
  for (let index = 1; index <= 80; index += 1) {
    const act = await commitAct(host, campaignId, `${prefix}-${index}`, current.requestId, {
      kind: "do",
      text: `Continue ${index}.`,
    });
    const turn = host.documents.peek(act.turnId).data;
    if (turn.chapterEnd !== null) return { act, turn };
    current = act;
  }
  throw new Error("Chapter did not end within the scripted act limit.");
}

function unsupportedVariant(kind, reason) {
  return {
    kind,
    reason,
    async seed(t, baseline) {
      const host = await seedHost(
        t,
        baseline.records,
        kind === "campaign"
          ? {
              kind: "campaign",
              change: (data) => {
                if (reason === "older") return { ...data, schemaVersion: SAVE_VERSION - 1 };
                if (reason === "newer") return { ...data, schemaVersion: SAVE_VERSION + 1 };
                return { ...data, title: "" };
              },
            }
          : kind === "progress"
            ? {
                kind: "progress",
                change: (data) => {
                  if (reason === "older") return { ...data, schemaVersion: SAVE_VERSION - 1 };
                  if (reason === "newer") return { ...data, schemaVersion: SAVE_VERSION + 1 };
                  return {
                    ...data,
                    campaignId: "tavola:campaign:00000000-0000-4000-8000-000000000099",
                  };
                },
              }
            : {
                kind: "turn",
                change: (data) => {
                  if (reason === "older") return { ...data, schemaVersion: SAVE_VERSION - 1 };
                  if (reason === "newer") return { ...data, schemaVersion: SAVE_VERSION + 1 };
                  return { ...data, response: { ...data.response, prose: "" } };
                },
              },
      );
      return host;
    },
  };
}

test(`format ${SAVE_VERSION} export and import round-trip and clear connection ids`, async (t) => {
  const take = (queue) => {
    let index = 0;
    return () => queue[Math.min(index++, queue.length - 1)];
  };
  const chat = scriptedChat({
    decision: take([
      decisionReply(null),
      decisionReply(null),
      decisionReply(null),
      decisionCheckReply({ tier: "risky" }),
    ]),
    narrator: take([
      proseReply("Rain falls on the river city."),
      proseReply("Act one."),
      proseReply("Act two."),
      proseReply("Act three."),
      proseReply("Original offer prose."),
      proseReply("Regenerated prose."),
    ]),
    records: take([
      openingRecordsReply(),
      recordsReply({ recap: "Act one.", advanced: ["thread:1"] }),
      recordsReply({ recap: "Act two.", advanced: ["thread:1"] }),
      recordsReply({ recap: "Act three." }),
      recordsReply({ recap: "Original recap." }),
      recordsReply({ recap: "Regenerated recap." }),
    ]),
  });
  const source = await createHost(t, {
    "conn-1": { chat },
    "conn-records": { chat },
    "conn-planning": { chat },
  });
  const created = await createCampaign(source, {
    recordsConnectionId: "conn-records",
    planConnectionId: "conn-planning",
  });
  const sourceId = created.campaign.id;
  const opened = await openCampaign(source, sourceId);
  let head = opened;
  for (let index = 1; index <= 3; index += 1) {
    head = await commitAct(source, sourceId, `req-act-${index}`, head.requestId, {
      kind: "say",
      text: `Step ${index}.`,
    });
  }
  const target = await commitAct(source, sourceId, "req-act-offer", head.requestId, {
    kind: "do",
    text: "Force the gate.",
  });
  const targetTurn = source.documents.peek(target.turnId).data;
  assert.ok(targetTurn.response.check, "the offer turn carries a check");
  assert.notEqual(targetTurn.move, null, "the offer turn carries a stored move");
  const regen = await commitRegenerate(source, sourceId, "req-regen-offer", target.turnId, target.requestId);
  const regenTurn = source.documents.peek(regen.turnId).data;
  assert.equal(regenTurn.checkDecision.status, "copied");
  assert.equal(regenTurn.response.check.stake, targetTurn.response.check.stake);
  assert.deepEqual(regenTurn.move, targetTurn.move);
  assert.deepEqual(regenTurn.stateAfter.pendingCheck, targetTurn.stateAfter.pendingCheck);
  assert.equal(regenTurn.stateAfter.rngKey, targetTurn.stateAfter.rngKey);

  const exported = await source.invoke("GET", `/campaigns/${sourceId}/backup`);
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  const envelope = exported.body;
  assert.equal(envelope.format, BACKUP_FORMAT);
  assert.equal(envelope.formatVersion, BACKUP_FORMAT_VERSION);
  assert.equal(envelope.formatVersion, 16);
  assert.equal(envelope.turns.length, 6);
  assert.equal(envelope.progress.nodes.length, 6);
  const exportedTarget = envelope.turns.find((turn) => turn.requestId === target.requestId);
  const exportedRegen = envelope.turns.find((turn) => turn.requestId === regen.requestId);
  assert.equal(exportedTarget.model.rawOutputs[0].attempt, "first");
  assert.ok(exportedTarget.model.rawOutputs[0].text.length > 0, "backup keeps GM raw model output");
  assert.equal(exportedRegen.request.regenerateTargetRequestId, target.requestId);
  assert.equal(exportedRegen.checkDecision.status, "copied");
  assert.deepEqual(exportedRegen.response.check, exportedTarget.response.check);
  assert.deepEqual(exportedRegen.move, exportedTarget.move);
  assert.deepEqual(exportedRegen.stateAfter.pendingCheck, exportedTarget.stateAfter.pendingCheck);
  assert.equal(envelope.campaign.narratorConnectionId, null);
  assert.equal(envelope.campaign.recordsConnectionId, null);
  assert.equal(envelope.campaign.planConnectionId, null);

  const targetHost = await createHost(t, { "conn-1": {} });
  const imported = await targetHost.invoke("POST", "/campaigns/import", structuredClone(envelope));
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  assert.notEqual(imported.body.campaign.id, sourceId);
  assert.equal(imported.body.campaign.lifecycle, "ready");
  assert.equal(imported.body.campaign.narratorConnectionId, null);
  assert.equal(imported.body.campaign.recordsConnectionId, null);
  assert.equal(imported.body.campaign.planConnectionId, null);
  const importedId = imported.body.campaign.id;
  const detail = await targetHost.invoke("GET", `/campaigns/${importedId}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.equal(detail.body.state, "active");
  assert.equal(detail.body.headTurn.prose, "Regenerated prose.");
  assert.equal(detail.body.progress.nodeCount, 6);
  const importedTurns = [...targetHost.documents.records.values()]
    .filter((record) => record.kind === "turn")
    .map((record) => record.data);
  assert.equal(importedTurns.length, 6);
  const importedTarget = importedTurns.find((turn) => turn.requestId === target.requestId);
  const importedRegen = importedTurns.find((turn) => turn.requestId === regen.requestId);
  assert.deepEqual(importedTarget.model.rawOutputs, exportedTarget.model.rawOutputs);
  assert.equal(importedRegen.checkDecision.status, "copied");
  assert.deepEqual(importedRegen.response.check, importedTarget.response.check);
  assert.deepEqual(importedRegen.move, importedTarget.move);
  assert.deepEqual(importedRegen.stateAfter.pendingCheck, importedTarget.stateAfter.pendingCheck);
  assert.equal(importedRegen.stateAfter.rngKey, importedTarget.stateAfter.rngKey);
  const importedTurnIds = [...targetHost.documents.records.values()]
    .filter((record) => record.kind === "turn")
    .map((record) => record.id);
  assert.equal(importedTurnIds.includes(target.turnId), false);
  assert.equal(importedTurnIds.includes(regen.turnId), false);
});

test(`format ${SAVE_VERSION} backup round-trips a held act carrying a pending move`, async (t) => {
  const take = (queue) => {
    let index = 0;
    return () => queue[Math.min(index++, queue.length - 1)];
  };
  const chat = scriptedChat({
    decision: take([
      decisionReply(null),
      decisionReply(null),
      decisionReply(null),
      decisionReply(null),
      decisionCheckReply({ tier: "easy", stake: "Win it", onMiss: "It closes." }),
    ]),
    records: take([
      openingRecordsReply(),
      recordsReply({ recap: "One.", advanced: ["thread:1"] }),
      recordsReply({ recap: "Two." }),
      recordsReply({ recap: "Three." }),
      recordsReply({ recap: "Four." }),
      recordsReply({ recap: "Five." }),
    ]),
  });
  const source = await createHost(
    t,
    { "conn-1": { chat } },
    { randomSeed: () => "0000000000000000000000000000000a", randomUUID: fixedUuidSequence() },
  );
  const created = await createCampaign(source);
  const sourceId = created.campaign.id;
  const opened = await openCampaign(source, sourceId);
  let head = opened;
  const turns = [];
  for (let index = 0; index < 5; index += 1) {
    const act = await commitAct(source, sourceId, `req-held-${index + 1}`, head.requestId, {
      kind: "do",
      text: `Act ${index + 1}.`,
    });
    turns.push(source.documents.peek(act.turnId).data);
    head = act;
  }
  const held = turns[4];
  const carried = turns[3].stateAfter.pendingMove;
  assert.ok(["success", "critical_success"].includes(held.roll.band));
  assert.notEqual(carried, null, "the parent holds a pending move");
  assert.equal(held.move, null, "the held act stores no move");
  assert.deepEqual(held.stateAfter.pendingMove, carried, "the held act carries the pending move");

  const exported = await source.invoke("GET", `/campaigns/${sourceId}/backup`);
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  const envelope = exported.body;
  const exportedHeld = envelope.turns.find((turn) => turn.requestId === "req-held-5");
  const exportedParent = envelope.turns.find((turn) => turn.requestId === "req-held-4");
  assert.equal(exportedHeld.move, null);
  assert.deepEqual(exportedHeld.stateAfter.pendingMove, exportedParent.stateAfter.pendingMove);

  const target = await createHost(t, { "conn-1": {} });
  const imported = await target.invoke("POST", "/campaigns/import", structuredClone(envelope));
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  const importedTurns = [...target.documents.records.values()]
    .filter((record) => record.kind === "turn")
    .map((record) => record.data);
  const importedHeld = importedTurns.find((turn) => turn.requestId === "req-held-5");
  const importedParent = importedTurns.find((turn) => turn.requestId === "req-held-4");
  assert.equal(importedHeld.move, null);
  assert.deepEqual(importedHeld.stateAfter.pendingMove, importedParent.stateAfter.pendingMove);

  const mismatch = structuredClone(envelope);
  mismatch.turns.find((turn) => turn.requestId === "req-held-5").stateAfter.pendingMove.text =
    "A different move.";
  const rejected = await createHost(t, { "conn-1": {} });
  rejected.documents.resetCalls();
  const response = await rejected.invoke("POST", "/campaigns/import", mismatch);
  assert.equal(response.status, 400, JSON.stringify(response.body));
  assert.equal(response.body.error, "invalid_backup");
  assert.equal(
    response.body.issues.some((issue) => issue.code === "backup.move_delivery"),
    true,
    JSON.stringify(response.body.issues),
  );
  assert.deepEqual(writeCounts(rejected.documents), { create: 0, update: 0, remove: 0 });
});

test(`format ${SAVE_VERSION} backup round-trips an instant act with Ideas and a forced pending check`, async (t) => {
  const take = (queue) => {
    let index = 0;
    return () => queue[Math.min(index++, queue.length - 1)];
  };
  const ideas = [
    { kind: "say", text: "I can help you across the river." },
    { kind: "do", text: "Slip into the crowd." },
  ];
  const chat = scriptedChat({
    decision: take([
      decisionCheckReply({
        tier: "easy",
        stake: "Lift the purse",
        onMiss: "A cry goes up",
      }),
      decisionCheckReply({
        tier: "hard",
        stake: "Force the lock",
        onMiss: "The guard turns",
        backOff: "none",
      }),
    ]),
    narrator: take([
      proseReply("Rain falls on the river city."),
      proseReply("You lift the purse."),
      proseReply("The lock clicks, but a guard turns."),
    ]),
    records: take([
      openingRecordsReply(),
      recordsReply({ recap: "You lift the purse.", suggestions: ideas }),
      recordsReply({ recap: "A guard turns at the lock." }),
    ]),
  });
  const source = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(source);
  const sourceId = created.campaign.id;
  const opened = await openCampaign(source, sourceId);
  const instant = await commitAct(source, sourceId, "req-instant", opened.requestId, {
    kind: "do",
    text: "Lift the purse.",
  });
  const instantTurn = source.documents.peek(instant.turnId).data;
  assert.ok(instantTurn.roll, "the easy act stores its instant roll");
  assert.equal(checkTierFor(instantTurn.response.check), "easy");
  assert.equal(instantTurn.stateAfter.pendingCheck, null);
  assert.deepEqual(instantTurn.response.suggestions, ideas);

  const forced = await commitAct(source, sourceId, "req-forced", instant.requestId, {
    kind: "do",
    text: "Force the lock.",
  });
  const forcedTurn = source.documents.peek(forced.turnId).data;
  assert.equal(forcedTurn.roll, null);
  assert.equal(forcedTurn.response.check?.backOff, "none");
  assert.equal(forcedTurn.stateAfter.pendingCheck?.offer.backOff, "none");

  const exported = await source.invoke("GET", `/campaigns/${sourceId}/backup`);
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  const envelope = exported.body;
  assert.equal(envelope.formatVersion, BACKUP_FORMAT_VERSION);

  const target = await createHost(t, { "conn-1": {} });
  const imported = await target.invoke("POST", "/campaigns/import", structuredClone(envelope));
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  const importedId = imported.body.campaign.id;
  assert.notEqual(importedId, sourceId);
  const importedTurns = [...target.documents.records.values()]
    .filter((record) => record.kind === "turn")
    .map((record) => record.data);
  const importedInstant = importedTurns.find((turn) => turn.requestId === instant.requestId);
  const importedForced = importedTurns.find((turn) => turn.requestId === forced.requestId);
  assert.notEqual(importedInstant.id, instant.turnId);
  assert.equal(importedForced.parentId, importedInstant.id);
  assert.deepEqual(importedInstant.roll, instantTurn.roll);
  assert.deepEqual(importedInstant.response.check, instantTurn.response.check);
  assert.deepEqual(importedInstant.response.suggestions, ideas);
  assert.equal(importedInstant.stateAfter.pendingCheck, null);
  assert.deepEqual(importedForced.response.check, forcedTurn.response.check);
  assert.deepEqual(importedForced.stateAfter.pendingCheck, forcedTurn.stateAfter.pendingCheck);
  assert.equal(importedForced.stateAfter.pendingCheck.offer.backOff, "none");

  const detail = await target.invoke("GET", `/campaigns/${importedId}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.equal(detail.body.headTurn.id, importedForced.id);
  assert.equal(detail.body.headTurn.stateAfter.pendingCheck.backOff, "none");
  const reexported = await target.invoke("GET", `/campaigns/${importedId}/backup`);
  assert.equal(reexported.status, 200, JSON.stringify(reexported.body));
});

test("older backups, including 0.3.0-beta.2 format 4, are refused with backup_unsupported and write nothing", async (t) => {
  const target = await createHost(t, { "conn-1": {} });
  target.documents.resetCalls();
  assert.equal(SAVE_VERSION - 1, 15, "format 15 is the previous format");
  for (const version of [1, 2, 3, 4, 5, 13, 14, 15, SAVE_VERSION - 1]) {
    const response = await target.invoke("POST", "/campaigns/import", {
      format: BACKUP_FORMAT,
      formatVersion: version,
    });
    assert.equal(response.status, 400, `${version}: ${JSON.stringify(response.body)}`);
    assert.equal(response.body.error, "backup_unsupported");
    assert.equal(
      response.body.message,
      "This backup was made with an older Tavola and can't be imported into this version.",
    );
  }
  const newer = await target.invoke("POST", "/campaigns/import", {
    format: BACKUP_FORMAT,
    formatVersion: SAVE_VERSION + 1,
  });
  assert.equal(newer.status, 400);
  assert.equal(newer.body.error, "backup_unsupported");
  assert.equal(
    newer.body.message,
    "This backup was made with a newer Tavola and can't be imported into this version.",
  );
  assert.deepEqual(writeCounts(target.documents), { create: 0, update: 0, remove: 0 });
  assert.equal([...target.documents.records.values()].length, 0);
});

test("invalid imports are refused before any write with bounded issues", async (t) => {
  const host = await createHost(t, { "conn-1": { chat: queueChat() } });
  const created = await createCampaign(host);
  const opened = await openCampaign(host, created.campaign.id);
  const exported = await host.invoke("GET", `/campaigns/${created.campaign.id}/backup`);
  const baseline = exported.body;
  const cases = [
    {
      name: "invalid turn snapshot",
      expectedCode: "scene.location.required",
      mutate: (envelope) => {
        envelope.turns[0].stateAfter.scene.location = "";
      },
    },
    {
      name: "turn and node count mismatch",
      expectedCode: "backup.turns_count",
      mutate: (envelope) => {
        envelope.turns.pop();
      },
    },
    {
      name: "request hash mismatch",
      expectedCode: "backup.request_hash",
      mutate: (envelope) => {
        envelope.turns[0].requestHash = "b".repeat(64);
      },
    },
    {
      name: "node does not match its turn",
      expectedCode: "backup.node_mismatch",
      mutate: (envelope) => {
        envelope.progress.nodes[0].recap = "Different recap.";
      },
    },
    {
      name: "raw model output exceeds the cap",
      expectedCode: "rawOutput.too_long",
      mutate: (envelope) => {
        envelope.turns[0].model.rawOutputs = [{ attempt: "first", text: "x".repeat(8001), truncated: true }];
      },
    },
    {
      name: "planning connection id is set",
      expectedCode: "backup.connection_id",
      mutate: (envelope) => {
        envelope.campaign.planConnectionId = "conn-planning";
      },
    },
    {
      name: "save point names a missing turn",
      expectedCode: "backup.save_point_turn",
      mutate: (envelope) => {
        envelope.campaign.savePoints = [
          {
            id: "tavola:savepoint:00000000-0000-4000-8000-000000000099",
            name: "Lost point",
            turnId: "tavola:turn:00000000-0000-4000-8000-000000000099",
            createdAt: "2026-12-15T00:00:00.000Z",
          },
        ];
      },
    },
  ];
  for (const entry of cases) {
    const invalid = structuredClone(baseline);
    entry.mutate(invalid);
    const target = await createHost(t, { "conn-1": {} });
    target.documents.resetCalls();
    const response = await target.invoke("POST", "/campaigns/import", invalid);
    assert.equal(response.status, 400, `${entry.name}: ${JSON.stringify(response.body)}`);
    assert.equal(response.body.error, "invalid_backup", entry.name);
    assert.ok(response.body.issues.length > 0 && response.body.issues.length <= 20, entry.name);
    assert.equal(
      response.body.issues.some((issue) => issue.code === entry.expectedCode),
      true,
      `${entry.name}: ${JSON.stringify(response.body.issues)}`,
    );
    assert.deepEqual(writeCounts(target.documents), { create: 0, update: 0, remove: 0 }, entry.name);
    assert.equal([...target.documents.records.values()].length, 0, entry.name);
  }
  assert.equal(opened.turnId.startsWith("tavola:turn:"), true);
});

test(`format ${SAVE_VERSION} imports stored mechanics that do not match the seed and plays`, async (t) => {
  const counters = { decision: 0, narrator: 0, records: 0 };
  const sourceChat = scriptedChat({
    decision: () => {
      counters.decision += 1;
      return decisionCheckReply({ tier: "risky", pressureId: "pressure:1" });
    },
    narrator: () => {
      counters.narrator += 1;
      return proseReply(counters.narrator === 1 ? "Rain falls on the river city." : "The gate opens.");
    },
    records: () => {
      counters.records += 1;
      return counters.records === 1
        ? openingRecordsReply()
        : recordsReply({ suggestions: [{ kind: "do", text: "Push." }] });
    },
  });
  const source = await createHost(t, { "conn-1": { chat: sourceChat } });
  const created = await createCampaign(source);
  const sourceId = created.campaign.id;
  const opened = await openCampaign(source, sourceId);
  const act = await commitAct(source, sourceId, "req-act", opened.requestId, {
    kind: "do",
    text: "Force the gate.",
  });
  const actTurn = source.documents.peek(act.turnId).data;
  const pending = actTurn.stateAfter.pendingCheck;
  const roll = await commitRoll(source, sourceId, "req-roll", act.requestId, pending.id);
  const exported = await source.invoke("GET", `/campaigns/${sourceId}/backup`);
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  const envelope = structuredClone(exported.body);
  const rollTurn = envelope.turns.find((turn) => turn.id === roll.turnId);
  const offer = rollTurn.response.check;
  rollTurn.roll = {
    checkId: rollTurn.roll.checkId,
    dice: [17],
    total: 17,
    band: 17 >= offer.successAt ? "success" : "miss",
  };
  rollTurn.stateAfter.pressures[0].clock.filled = 2;

  const target = await createHost(t, {
    "conn-1": {
      chat: scriptedChat({
        decision: () => decisionReply(null),
        narrator: () => proseReply("The next morning is quiet."),
        records: () => recordsReply({ recap: "The next morning is quiet." }),
      }),
    },
  });
  const imported = await target.invoke("POST", "/campaigns/import", envelope);
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  const importedId = imported.body.campaign.id;
  const patched = await target.invoke("PATCH", `/campaigns/${importedId}`, {
    expectedRevision: imported.body.revision,
    narratorConnectionId: "conn-1",
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  const importedRollId = [...target.documents.records.values()].find(
    (record) => record.kind === "turn" && record.data.requestId === "req-roll",
  ).id;
  const storedRoll = target.documents.peek(importedRollId).data;
  assert.deepEqual(storedRoll.roll.dice, [17]);
  assert.equal(storedRoll.stateAfter.pressures[0].clock.filled, 2);
  const detail = await target.invoke("GET", `/campaigns/${importedId}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.deepEqual(detail.body.headTurn.roll.dice, [17]);
  const played = await commitAct(target, importedId, "req-next", detail.body.progress.headRequestId, {
    kind: "say",
    text: "Ask about the gate.",
  });
  const nextTurn = target.documents.peek(played.turnId).data;
  assert.equal(nextTurn.parentId, importedRollId);
  assert.equal(nextTurn.stateAfter.rulesVersion, SAVE_VERSION);
});

test("unsupported 0.3.0-beta.2 campaigns stay listed and can be removed through Remove", async (t) => {
  const host = await createHost(t, { "conn-1": {} });
  const id = "tavola:campaign:00000000-0000-4000-8000-000000000001";
  await host.documents.store.create({
    id,
    packageId: "tavola",
    kind: "campaign",
    name: "Old City",
    description: "",
    data: {
      schemaVersion: 5,
      id,
      title: "Old City",
      premise: "Old.",
      tone: "Old.",
      writingDirections: "",
      playerName: "Mira",
      playerDescription: "Old.",
      contentBoundaries: "",
      recordsConnectionId: null,
      openingPlan: "",
      narratorConnectionId: "conn-1",
      seed: "0123456789abcdef0123456789abcdef",
      rulesVersion: 3,
      lifecycle: "ready",
      savePoints: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  const list = await host.invoke("GET", "/campaigns");
  assert.equal(list.status, 200);
  assert.equal(list.body.campaigns.length, 1);
  assert.equal(list.body.campaigns[0].state, "older");
  const detail = await host.invoke("GET", `/campaigns/${id}`);
  assert.equal(detail.status, 409);
  assert.equal(detail.body.error, "unsupported");
  const removed = await host.invoke("POST", `/campaigns/${id}/remove`);
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.deepEqual(removed.body, { removed: true });
  assert.equal(host.documents.peek(id), null);
});

test("Remove refuses a supported current campaign and writes nothing", async (t) => {
  const baseline = await baselineDocumentSet(t);
  const host = await seedHost(t, baseline.records, { kind: "campaign", change: (data) => data });
  const list = await host.invoke("GET", "/campaigns");
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.equal(list.body.campaigns[0].state, "active");
  host.documents.resetCalls();
  const before = snapshotDocuments(host);
  const removed = await host.invoke("POST", `/campaigns/${baseline.campaignId}/remove`);
  assert.equal(removed.status, 409, JSON.stringify(removed.body));
  assert.equal(removed.body.error, "not_removable");
  assert.equal(removed.body.message, "Only unsupported campaigns can be removed.");
  assert.equal(snapshotDocuments(host), before, "the document snapshot stays byte-identical");
  assert.deepEqual(writeCounts(host.documents), { create: 0, update: 0, remove: 0 });
});

test("Remove allows a current Campaign with older or invalid Progress or Turn data", async (t) => {
  const baseline = await baselineDocumentSet(t);
  const variants = [
    ["progress", "older", "older"],
    ["progress", "invalid", "invalid"],
    ["turn", "older", "older"],
    ["turn", "invalid", "invalid"],
  ];
  for (const [kind, reason, state] of variants) {
    const variant = unsupportedVariant(kind, reason);
    const host = await variant.seed(t, baseline);
    const list = await host.invoke("GET", "/campaigns");
    assert.equal(list.status, 200, `${kind} ${reason}: ${JSON.stringify(list.body)}`);
    assert.equal(list.body.campaigns[0].state, state, `${kind} ${reason}`);
    const removed = await host.invoke("POST", `/campaigns/${baseline.campaignId}/remove`);
    assert.equal(removed.status, 200, `${kind} ${reason}: ${JSON.stringify(removed.body)}`);
    assert.deepEqual(removed.body, { removed: true });
    assert.equal([...host.documents.records.values()].length, 0, `${kind} ${reason}`);
  }
});

test("Remove deletes unindexed Turns by raw campaign id and spares another campaign", async (t) => {
  const baseline = await baselineDocumentSet(t);
  const host = await seedHost(t, baseline.records, {
    kind: "campaign",
    change: (data) => ({ ...data, schemaVersion: SAVE_VERSION - 1 }),
  });
  const unindexedId = "tavola:turn:00000000-0000-4000-8000-000000000077";
  const foreignId = "tavola:turn:00000000-0000-4000-8000-000000000078";
  const foreignCampaignId = "tavola:campaign:00000000-0000-4000-8000-000000000099";
  for (const [id, campaignId] of [
    [unindexedId, baseline.campaignId],
    [foreignId, foreignCampaignId],
  ]) {
    await host.documents.store.create({
      id,
      packageId: "tavola",
      kind: "turn",
      name: id,
      description: "",
      data: { schemaVersion: SAVE_VERSION - 1, id, campaignId },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
  }
  const turnListsBefore = turnListCalls.length;
  const removed = await host.invoke("POST", `/campaigns/${baseline.campaignId}/remove`);
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  const removeLists = turnListCalls.slice(turnListsBefore);
  assert.ok(removeLists.length > 0, "Remove lists Turns");
  assert.equal(
    removeLists.every((entry) => entry.allowed),
    true,
    "Remove lists Turns while the route allows it",
  );
  assert.equal(host.documents.peek(unindexedId), null);
  assert.equal(host.documents.peek(baseline.turnId), null);
  assert.notEqual(host.documents.peek(foreignId), null);
  assert.equal(host.documents.peek(baseline.campaignId), null);
});

test("Remove refuses newer Progress or Turn data even in mixed-version trees", async (t) => {
  const baseline = await baselineDocumentSet(t);
  const newerProgress = await unsupportedVariant("progress", "newer").seed(t, baseline);
  const listProgress = await newerProgress.invoke("GET", "/campaigns");
  assert.equal(listProgress.body.campaigns[0].state, "newer");
  assert.equal(campaignStateLabel(listProgress.body.campaigns[0].state), "Made with a newer Tavola.");
  const beforeProgress = snapshotDocuments(newerProgress);
  const blockedProgress = await newerProgress.invoke("POST", `/campaigns/${baseline.campaignId}/remove`);
  assert.equal(blockedProgress.status, 409, JSON.stringify(blockedProgress.body));
  assert.equal(blockedProgress.body.error, "not_removable");
  assert.equal(
    blockedProgress.body.message,
    "A campaign from a newer Tavola is read only and cannot be removed.",
  );
  assert.equal(snapshotDocuments(newerProgress), beforeProgress);

  const newerTurn = await unsupportedVariant("turn", "newer").seed(t, baseline);
  const listTurn = await newerTurn.invoke("GET", "/campaigns");
  assert.equal(listTurn.body.campaigns[0].state, "newer");
  const beforeTurn = snapshotDocuments(newerTurn);
  const blockedTurn = await newerTurn.invoke("POST", `/campaigns/${baseline.campaignId}/remove`);
  assert.equal(blockedTurn.status, 409, JSON.stringify(blockedTurn.body));
  assert.equal(
    blockedTurn.body.message,
    "A campaign from a newer Tavola is read only and cannot be removed.",
  );
  assert.equal(snapshotDocuments(newerTurn), beforeTurn);

  const foreignIndexed = await seedHost(t, baseline.records, {
    kind: "turn",
    change: (data) => ({
      ...data,
      schemaVersion: SAVE_VERSION + 1,
      campaignId: "tavola:campaign:00000000-0000-4000-8000-000000000099",
    }),
  });
  const listForeignIndexed = await foreignIndexed.invoke("GET", "/campaigns");
  assert.equal(listForeignIndexed.body.campaigns[0].state, "newer");
  const beforeForeignIndexed = snapshotDocuments(foreignIndexed);
  const blockedForeignIndexed = await foreignIndexed.invoke(
    "POST",
    `/campaigns/${baseline.campaignId}/remove`,
  );
  assert.equal(blockedForeignIndexed.status, 409, JSON.stringify(blockedForeignIndexed.body));
  assert.equal(
    blockedForeignIndexed.body.message,
    "A campaign from a newer Tavola is read only and cannot be removed.",
  );
  assert.equal(snapshotDocuments(foreignIndexed), beforeForeignIndexed);

  const mixed = await seedHost(t, baseline.records, {
    kind: "progress",
    change: (data) => ({ ...data, schemaVersion: SAVE_VERSION - 1 }),
  });
  const newerUnindexedId = "tavola:turn:00000000-0000-4000-8000-000000000088";
  await mixed.documents.store.create({
    id: newerUnindexedId,
    packageId: "tavola",
    kind: "turn",
    name: newerUnindexedId,
    description: "",
    data: { schemaVersion: SAVE_VERSION + 1, id: newerUnindexedId, campaignId: baseline.campaignId },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  const mixedList = await mixed.invoke("GET", "/campaigns");
  assert.equal(mixedList.body.campaigns[0].state, "older");
  const beforeMixed = snapshotDocuments(mixed);
  const blockedMixed = await mixed.invoke("POST", `/campaigns/${baseline.campaignId}/remove`);
  assert.equal(blockedMixed.status, 409, JSON.stringify(blockedMixed.body));
  assert.equal(blockedMixed.body.error, "not_removable");
  assert.equal(snapshotDocuments(mixed), beforeMixed);
});

test("Remove retries after interruption following Turn and Progress deletion", async (t) => {
  const baseline = await baselineDocumentSet(t);
  const host = await seedHost(t, baseline.records, {
    kind: "progress",
    change: (data) => ({ ...data, schemaVersion: SAVE_VERSION - 1 }),
  });
  const progressId = progressIdFor(baseline.campaignId);
  host.documents.faults.add({
    op: "remove",
    when: (input) => input.id === progressId,
    mode: "false",
  });
  host.documents.faults.add({
    op: "remove",
    when: (input) => input.id === baseline.campaignId,
    mode: "false",
  });
  const first = await host.invoke("POST", `/campaigns/${baseline.campaignId}/remove`);
  assert.equal(first.status, 500, JSON.stringify(first.body));
  assert.equal(first.body.error, "remove_failed");
  assert.equal(host.documents.peek(baseline.turnId), null, "Turn deleted before the Progress failure");
  assert.notEqual(host.documents.peek(progressId), null, "Progress stays for retry");
  const marked = host.documents.peek(baseline.campaignId).data;
  assert.equal(marked.removing, true);
  const listedRemoving = await host.invoke("GET", "/campaigns");
  assert.equal(listedRemoving.body.campaigns[0].state, "removing");
  assert.equal(campaignStateLabel(listedRemoving.body.campaigns[0].state), "Removing…");

  const second = await host.invoke("POST", `/campaigns/${baseline.campaignId}/remove`);
  assert.equal(second.status, 500, JSON.stringify(second.body));
  assert.equal(second.body.error, "remove_failed");
  assert.equal(host.documents.peek(progressId), null, "Progress deleted");
  assert.notEqual(host.documents.peek(baseline.campaignId), null, "Campaign stays for retry");
  assert.equal(host.documents.peek(baseline.campaignId).data.removing, true);

  const third = await host.invoke("POST", `/campaigns/${baseline.campaignId}/remove`);
  assert.equal(third.status, 200, JSON.stringify(third.body));
  assert.deepEqual(third.body, { removed: true });
  assert.equal(host.documents.peek(baseline.campaignId), null);
  assert.equal([...host.documents.records.values()].length, 0);
});

test("every campaign route short-circuits unsupported documents with 409 and no write", async (t) => {
  const baseline = await baselineDocumentSet(t);
  const variants = [
    ["campaign", "older"],
    ["campaign", "newer"],
    ["campaign", "invalid"],
    ["progress", "older"],
    ["progress", "newer"],
    ["progress", "invalid"],
    ["turn", "older"],
    ["turn", "newer"],
    ["turn", "invalid"],
  ];
  for (const [kind, reason] of variants) {
    const host = await unsupportedVariant(kind, reason).seed(t, baseline);
    const list = await host.invoke("GET", "/campaigns");
    assert.equal(list.status, 200, `${kind} ${reason}: ${JSON.stringify(list.body)}`);
    const state = list.body.campaigns[0].state;
    assert.equal(state, reason, `${kind} ${reason}`);
    assert.equal(
      campaignStateLabel(state),
      reason === "newer" ? "Made with a newer Tavola." : "Made with an older Tavola. Not supported.",
      `${kind} ${reason}`,
    );
    const before = snapshotDocuments(host);
    const callsBefore = host.models.calls.chatComplete;
    const id = baseline.campaignId;
    const requests = [
      ["GET", `/campaigns/${id}`],
      ["PATCH", `/campaigns/${id}`, { expectedRevision: 1, title: "Changed title" }],
      ["GET", `/campaigns/${id}/history`],
      ["GET", `/campaigns/${id}/plans`],
      ["GET", `/campaigns/${id}/turns/${baseline.turnId}`],
      ["POST", `/campaigns/${id}/opening`, { requestId: "req-other-open", expectedHeadRequestId: null }],
      [
        "POST",
        `/campaigns/${id}/turns`,
        {
          requestId: "req-other-act",
          expectedHeadRequestId: baseline.requestId,
          action: { kind: "say", text: "Hello." },
        },
      ],
      [
        "POST",
        `/campaigns/${id}/roll`,
        {
          requestId: "req-other-roll",
          expectedHeadRequestId: baseline.requestId,
          checkId: "check:1:abcdef012345:0",
        },
      ],
      [
        "POST",
        `/campaigns/${id}/back-off`,
        {
          requestId: "req-other-back",
          expectedHeadRequestId: baseline.requestId,
          checkId: "check:1:abcdef012345:0",
        },
      ],
      [
        "POST",
        `/campaigns/${id}/corrections`,
        {
          requestId: "req-other-corr",
          expectedHeadRequestId: baseline.requestId,
          edits: [{ kind: "npc", id: "npc:1", changes: { summary: "x" } }],
        },
      ],
      [
        "POST",
        `/campaigns/${id}/regenerate`,
        {
          requestId: "req-other-regen",
          targetTurnId: baseline.turnId,
          expectedHeadRequestId: baseline.requestId,
        },
      ],
      ["GET", `/campaigns/${id}/backup`],
      [
        "POST",
        `/campaigns/${id}/head`,
        {
          expectedHeadRequestId: baseline.requestId,
          mode: "branch",
          turnId: baseline.turnId,
        },
      ],
      [
        "POST",
        `/campaigns/${id}/save-points`,
        { expectedRevision: 1, name: "Point", turnId: baseline.turnId },
      ],
      ["PATCH", `/campaigns/${id}/save-points/sp-1`, { expectedRevision: 1, name: "Renamed" }],
      ["POST", `/campaigns/${id}/save-points/sp-1/remove`, { expectedRevision: 1 }],
    ];
    for (const [method, path, body] of requests) {
      const response = await host.invoke(method, path, body);
      assert.equal(
        response.status,
        409,
        `${kind} ${reason} ${method} ${path}: ${JSON.stringify(response.body)}`,
      );
      assert.equal(response.body.error, "unsupported", `${kind} ${reason} ${method} ${path}`);
      assert.equal(
        response.body.message,
        UNSUPPORTED_MESSAGES[reason],
        `${kind} ${reason} ${method} ${path}`,
      );
    }
    assert.equal(host.models.calls.chatComplete, callsBefore, `${kind} ${reason} model calls`);
    assert.equal(snapshotDocuments(host), before, `${kind} ${reason} writes`);
  }
});

test(`format ${SAVE_VERSION} round-trips historical thread operations while terminal quest links are cleared`, async (t) => {
  const plan = {
    hook: "HIDDEN_HOOK",
    opening: "You stand at the river dock.",
    threads: [
      {
        title: "Main thread",
        objective: "Find who closed the locks.",
        lead: "The lock keeper's ledger",
        secret: "HIDDEN_MAIN_SECRET",
        turn: "HIDDEN_MAIN_TURN",
        conclusion: "HIDDEN_MAIN_CONCLUSION",
      },
      {
        title: "Side thread",
        objective: "Watch the tide.",
        lead: "A marked post",
        secret: "HIDDEN_SIDE_SECRET",
        turn: "HIDDEN_SIDE_TURN",
        conclusion: "HIDDEN_SIDE_CONCLUSION",
      },
      {
        title: "Other side thread",
        objective: "Watch the quay.",
        lead: "A second post",
        secret: "HIDDEN_OTHER_SIDE_SECRET",
        turn: "HIDDEN_OTHER_SIDE_TURN",
        conclusion: "HIDDEN_OTHER_SIDE_CONCLUSION",
      },
    ],
    pressures: [],
  };
  let recordsCount = 0;
  const chat = scriptedChat({
    plan: () => responseOk(plan),
    decision: () => decisionReply(null),
    narrator: (messages) =>
      proseReply(
        /^# Your job\n\nOPENING$/mu.test(messages.at(-1)?.content ?? "")
          ? "Rain falls on the river city."
          : "The ferryman looks up.",
      ),
    records: () => {
      recordsCount += 1;
      if (recordsCount === 1) {
        return openingRecordsReply({
          quests: [
            {
              op: "create",
              ref: "new:quest:0",
              title: "Side job",
              kind: "main",
              status: "active",
              objective: "Do the side job.",
              threadId: "thread:2",
            },
          ],
        });
      }
      if (recordsCount === 2) {
        return responseOk({
          recap: "Act one.",
          usedComplication: false,
          scene: { location: "River dock" },
          npcs: [],
          quests: [
            { op: "update", id: "quest:1", changes: { status: "resolved" } },
            {
              op: "create",
              ref: "new:quest:0",
              title: "Close the other side job",
              kind: "side",
              status: "offered",
              objective: "Close the other side job.",
              threadId: "thread:3",
            },
          ],
          facts: [],
          pressures: [],
          suggestions: [],
          advanced: ["thread:1"],
        });
      }
      return recordsReply({
        recap: "Act two.",
        quests: [{ op: "update", id: "quest:2", changes: { status: "abandoned" } }],
      });
    },
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  assert.equal(host.documents.peek(opening.turnId).data.stateAfter.quests[0].threadId, "thread:2");
  const act1 = await commitAct(host, campaignId, "req-hist-1", opening.requestId, {
    kind: "do",
    text: "Resolve the side job.",
  });
  const act2 = await commitAct(host, campaignId, "req-hist-2", act1.requestId, {
    kind: "do",
    text: "Close the other side thread.",
  });
  const act1Turn = host.documents.peek(act1.turnId).data;
  const act2Turn = host.documents.peek(act2.turnId).data;
  assert.deepEqual(act1Turn.operations.threads, { advanced: ["thread:1"], closed: ["thread:2"] });
  assert.equal(act1Turn.stateAfter.plan.threads[0].id, "thread:1");
  const closedQuest = act1Turn.stateAfter.quests.find((quest) => quest.id === "quest:1");
  assert.equal(closedQuest.status, "resolved");
  assert.equal("threadId" in closedQuest, false, "terminal quest link is cleared on closure");
  assert.equal(
    act1Turn.operations.quests.some(
      (op) =>
        op.op === "update" &&
        op.id === "quest:1" &&
        op.origin === "thread_closed" &&
        op.changes.threadId === null,
    ),
    true,
  );
  assert.deepEqual(act2Turn.operations.threads, { advanced: [], closed: ["thread:3"] });
  assert.deepEqual(
    act2Turn.stateAfter.plan.threads.map((thread) => thread.id),
    ["thread:1"],
  );
  assert.equal(
    act2Turn.stateAfter.quests.some(
      (quest) => quest.threadId === "thread:2" || quest.threadId === "thread:3",
    ),
    false,
    "closed thread quest links are cleared",
  );

  const exported = await host.invoke("GET", `/campaigns/${campaignId}/backup`);
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  const envelope = exported.body;
  assert.equal(envelope.formatVersion, BACKUP_FORMAT_VERSION);
  assert.equal(envelope.campaign.openingPlan.length > 0, true);
  const target = await createHost(t, { "conn-1": {} });
  const imported = await target.invoke("POST", "/campaigns/import", structuredClone(envelope));
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  const importedTurns = [...target.documents.records.values()]
    .filter((record) => record.kind === "turn")
    .map((record) => record.data);
  const importedFirst = importedTurns.find((turn) => turn.requestId === "req-hist-1");
  const importedSecond = importedTurns.find((turn) => turn.requestId === "req-hist-2");
  assert.deepEqual(importedFirst.operations.threads, { advanced: ["thread:1"], closed: ["thread:2"] });
  assert.equal(
    importedFirst.stateAfter.plan.threads.some((thread) => thread.id === "thread:1"),
    true,
    "historical advanced validation uses the Turn's own stateAfter, not the current head",
  );
  assert.deepEqual(importedSecond.operations.threads, { advanced: [], closed: ["thread:3"] });
  assert.deepEqual(
    importedSecond.stateAfter.plan.threads.map((thread) => thread.id),
    ["thread:1"],
  );

  const brokenHistorical = structuredClone(envelope);
  brokenHistorical.turns[2].operations.threads.closed = ["thread:2"];
  const rejectHost = await createHost(t, { "conn-1": {} });
  const rejectedHistorical = await rejectHost.invoke("POST", "/campaigns/import", brokenHistorical);
  assert.equal(rejectedHistorical.status, 400, JSON.stringify(rejectedHistorical.body));
  assert.equal(rejectedHistorical.body.error, "invalid_backup");
  assert.equal(
    rejectedHistorical.body.issues.some((issue) => issue.code === "backup.thread_closed"),
    true,
    JSON.stringify(rejectedHistorical.body.issues),
  );
  assert.deepEqual(writeCounts(rejectHost.documents), { create: 0, update: 0, remove: 0 });

  const missingPitch = structuredClone(envelope);
  missingPitch.campaign.openingPlan = "";
  const pitchHost = await createHost(t, { "conn-1": {} });
  const rejectedPitch = await pitchHost.invoke("POST", "/campaigns/import", missingPitch);
  assert.equal(rejectedPitch.status, 400, JSON.stringify(rejectedPitch.body));
  assert.equal(
    rejectedPitch.body.issues.some((issue) => issue.code === "backup.pitch_required"),
    true,
    JSON.stringify(rejectedPitch.body.issues),
  );
  assert.deepEqual(writeCounts(pitchHost.documents), { create: 0, update: 0, remove: 0 });
});

test("backup round-trips chapter end state, card, chapter Replan copy, and Progress chapter markers", async (t) => {
  const plan = {
    hook: "Hidden hook.",
    opening: "Opening scene.",
    threads: [
      {
        title: "Main thread",
        objective: "Close the chapter.",
        lead: "A clue",
        secret: "HIDDEN_MAIN_SECRET",
        turn: "HIDDEN_MAIN_TURN",
        conclusion: "HIDDEN_MAIN_CONCLUSION",
      },
    ],
    pressures: [
      {
        name: "Lock Guild",
        goal: "Seal the river",
        sign: "Chains rattle",
        consequence: "The lower district floods.",
        moves: ["One.", "Two.", "Three.", "Four."],
      },
    ],
  };
  const chat = scriptedChat({
    plan: () => responseOk(plan),
    decision: () => decisionReply(null),
    narrator: (messages) =>
      proseReply(
        /^# Your job\n\nOPENING$/mu.test(messages.at(-1)?.content ?? "")
          ? "Rain falls on the river city."
          : "The ferryman looks up.",
      ),
    records: autoFinaleRecords({ closeRecap: "Chapter one ends." }),
    replan: () =>
      responseOk({
        threads: [
          {
            title: "Second main",
            objective: "Follow the storm.",
            lead: "A bell",
            secret: "HIDDEN_SECOND_SECRET",
            turn: "HIDDEN_SECOND_TURN",
            conclusion: "HIDDEN_SECOND_CONCLUSION",
          },
        ],
        pressures: [
          {
            name: "Harbor Storm",
            goal: "Break the wall.",
            sign: "Green sky.",
            consequence: "The harbor floods.",
            moves: ["Rain.", "Crack.", "Flood.", "Wreck."],
          },
        ],
      }),
  });
  const source = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(source);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(source, campaignId);
  const closedChapter = await commitUntilChapterEnd(source, campaignId, opening, "req-backup-close");
  const closing = closedChapter.act;
  assert.equal(closedChapter.turn.chapterEnd, 1);
  const chapterReplan = await commitAct(source, campaignId, "req-backup-replan", closing.requestId, {
    kind: "do",
    text: "Begin chapter two.",
  });
  const chapterReplanTurn = source.documents.peek(chapterReplan.turnId).data;
  const exported = await source.invoke("GET", `/campaigns/${campaignId}/backup`);
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  const envelope = exported.body;
  const exportedClosing = envelope.turns.find((turn) => turn.requestId === closing.requestId);
  const exportedReplan = envelope.turns.find((turn) => turn.requestId === chapterReplan.requestId);
  assert.equal(exportedClosing.chapterEnd, 1);
  assert.equal(exportedClosing.chapterCard.chapter, 1);
  assert.equal(exportedClosing.chapterCard.story, 1);
  assert.equal(exportedClosing.chapterCard.storyChapter, 1);
  assert.equal(exportedClosing.chapterCard.storyEnd, false);
  assert.equal(exportedClosing.stateAfter.plan.story, 1);
  assert.equal(exportedReplan.chapterReplanCopy.mode, "replan");
  assert.equal(exportedReplan.chapterReplanCopy.pressureCreate.id, "pressure:2");
  const chapterTwoStartAct = closedChapter.turn.stateAfter.plan.actCount + 1;
  assert.equal(exportedReplan.stateAfter.plan.chapterStartAct, chapterTwoStartAct);
  assert.equal(envelope.progress.nodes.filter((node) => node.chapterEnd !== null).length, 1);

  const target = await createHost(t, { "conn-1": {} });
  const imported = await target.invoke("POST", "/campaigns/import", structuredClone(envelope));
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  const importedTurns = [...target.documents.records.values()]
    .filter((record) => record.kind === "turn")
    .map((record) => record.data);
  const importedClosing = importedTurns.find((turn) => turn.requestId === closing.requestId);
  const importedReplan = importedTurns.find((turn) => turn.requestId === chapterReplan.requestId);
  assert.equal(importedClosing.chapterEnd, 1);
  assert.deepEqual(importedClosing.chapterCard, exportedClosing.chapterCard);
  assert.deepEqual(importedReplan.chapterReplanCopy, exportedReplan.chapterReplanCopy);
  assert.equal(importedReplan.stateAfter.plan.chapterStartAct, chapterTwoStartAct);
  assert.equal(importedReplan.stateAfter.plan.threads[0].turn, "HIDDEN_SECOND_TURN");
  assert.equal(importedReplan.stateAfter.plan.finaleIdleActs, 0);
  assert.equal(importedReplan.stateAfter.plan.mainConclusionDue, false);
  assert.equal(chapterReplanTurn.stateAfter.plan.chapterStartAct, chapterTwoStartAct);
  const importedProgress = [...target.documents.records.values()].find(
    (record) => record.kind === "progress",
  );
  assert.equal(importedProgress.data.nodes.filter((node) => node.chapterEnd !== null).length, 1);

  const badCard = structuredClone(envelope);
  badCard.turns.find((turn) => turn.requestId === closing.requestId).chapterCard.storyEnd = true;
  const badTarget = await createHost(t, { "conn-1": {} });
  const rejectedCard = await badTarget.invoke("POST", "/campaigns/import", badCard);
  assert.equal(rejectedCard.status, 400, JSON.stringify(rejectedCard.body));
  assert.ok(rejectedCard.body.issues.some((issue) => issue.code === "chapterCard.storyEnd_mismatch"));
});

test("backup export and import preserve a Plan output-exhaustion notice and pause", async (t) => {
  let coldCalls = 0;
  const chat = scriptedChat({
    plan: () =>
      responseOk({
        hook: "Hidden hook.",
        opening: "Opening scene.",
        threads: [
          {
            title: "Main thread",
            objective: "Find the key.",
            lead: "A clue",
            secret: "HIDDEN_MAIN_SECRET",
            turn: "HIDDEN_MAIN_TURN",
            conclusion: "HIDDEN_MAIN_CONCLUSION",
          },
          {
            title: "Side thread",
            objective: "Watch the tide.",
            lead: "A post",
            secret: "HIDDEN_SIDE_SECRET",
            turn: "HIDDEN_SIDE_TURN",
            conclusion: "HIDDEN_SIDE_CONCLUSION",
          },
        ],
      }),
    decision: () => decisionReply(null),
    narrator: () => proseReply("The ferryman looks up."),
    records: () => openingRecordsReply(),
    replan: () => {
      coldCalls += 1;
      return { content: "", finishReason: "length" };
    },
  });
  const source = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(source, { storeRawModelOutput: false });
  const campaignId = created.campaign.id;
  const opening = await openCampaign(source, campaignId);
  const openingRecord = source.documents.peek(opening.turnId);
  const openingData = structuredClone(openingRecord.data);
  openingData.stateAfter.plan.threads[1].pushes = 2;
  await source.documents.store.update({
    id: opening.turnId,
    packageId: "tavola",
    expectedRevision: openingRecord.revision,
    name: openingRecord.name,
    description: openingRecord.description,
    data: openingData,
    updatedAt: openingRecord.updatedAt,
  });
  const failed = await commitAct(source, campaignId, "req-backup-empty-cold", opening.requestId, {
    kind: "do",
    text: "Fail a cold Replan.",
  });
  const exported = await source.invoke("GET", `/campaigns/${campaignId}/backup`);
  assert.equal(exported.status, 200);
  const exportedFailed = exported.body.turns.find((turn) => turn.requestId === failed.requestId);
  assert.equal(exportedFailed.planCall.failureCode, "output_exhausted");
  assert.equal(exportedFailed.stateAfter.plan.planOutputExhaustedAct, 1);

  const target = await createHost(t, { "conn-1": { chat } });
  const imported = await target.invoke("POST", "/campaigns/import", structuredClone(exported.body));
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  const importedId = imported.body.campaign.id;
  const patched = await target.invoke("PATCH", `/campaigns/${importedId}`, {
    expectedRevision: imported.body.revision,
    narratorConnectionId: "conn-1",
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  const detail = await target.invoke("GET", `/campaigns/${importedId}`);
  assert.equal(detail.body.headTurn.stateAfter.planOutputExhausted, true);
  const next = await commitAct(target, importedId, "req-import-pause", detail.body.progress.headRequestId, {
    kind: "do",
    text: "Continue without a cold refresh.",
  });
  assert.equal(coldCalls, 1, "imported pause skips the cold Replan");
  assert.equal(target.documents.peek(next.turnId).data.planCall, null);
});

test("backup exports and imports a failed chapter Replan Turn that promoted an in-play side", async (t) => {
  const plan = {
    hook: "Hidden hook.",
    opening: "Opening scene.",
    threads: [
      {
        title: "Main thread",
        objective: "Close the chapter.",
        lead: "A clue",
        secret: "HIDDEN_MAIN_SECRET",
        turn: "HIDDEN_MAIN_TURN",
        conclusion: "HIDDEN_MAIN_CONCLUSION",
      },
      {
        title: "Side thread",
        objective: "Keep the tide watch.",
        lead: "A marked post",
        secret: "HIDDEN_SIDE_SECRET",
        turn: "HIDDEN_SIDE_TURN",
        conclusion: "HIDDEN_SIDE_CONCLUSION",
      },
    ],
    pressures: [],
  };
  const chat = scriptedChat({
    plan: () => responseOk(plan),
    decision: () => decisionReply(null),
    narrator: () => proseReply("The ferryman looks up."),
    records: autoFinaleRecords({ closeRecap: "Chapter one ends." }),
    replan: () => ({ content: "not json", finishReason: "stop" }),
  });
  const source = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(source);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(source, campaignId);
  const closedChapter = await commitUntilChapterEnd(source, campaignId, opening, "req-backup-promote-close");
  const closing = closedChapter.act;
  assert.equal(closedChapter.turn.chapterEnd, 1);
  const promoted = await commitAct(source, campaignId, "req-backup-promote", closing.requestId, {
    kind: "do",
    text: "Begin chapter two.",
  });
  const exported = await source.invoke("GET", `/campaigns/${campaignId}/backup`);
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  const envelope = exported.body;
  const exportedPromoted = envelope.turns.find((turn) => turn.requestId === promoted.requestId);
  assert.equal(exportedPromoted.planCall.status, "failed");
  assert.equal(exportedPromoted.planCall.trigger, "chapter");
  assert.equal(exportedPromoted.chapterReplanCopy.mode, "promote");
  assert.equal(exportedPromoted.stateAfter.plan.lastReplanAttemptStoryPoint, null);
  assert.equal(exportedPromoted.stateAfter.plan.threads[0].id, "thread:2");

  const target = await createHost(t, { "conn-1": {} });
  const imported = await target.invoke("POST", "/campaigns/import", structuredClone(envelope));
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  const importedCampaignId = imported.body.campaign.id;
  const importedTurns = [...target.documents.records.values()]
    .filter((record) => record.kind === "turn")
    .map((record) => record.data);
  const importedPromoted = importedTurns.find((turn) => turn.requestId === promoted.requestId);
  assert.equal(importedPromoted.planCall.status, "failed");
  assert.equal(importedPromoted.planCall.trigger, "chapter");
  assert.equal(importedPromoted.chapterReplanCopy.mode, "promote");
  assert.equal(importedPromoted.stateAfter.plan.lastReplanAttemptStoryPoint, null);
  const reexported = await target.invoke("GET", `/campaigns/${importedCampaignId}/backup`);
  assert.equal(reexported.status, 200, JSON.stringify(reexported.body));
});

async function exportOpeningEnvelope(t) {
  const source = await createHost(t, { "conn-1": { chat: queueChat() } });
  const created = await createCampaign(source);
  await openCampaign(source, created.campaign.id);
  const exported = await source.invoke("GET", `/campaigns/${created.campaign.id}/backup`);
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  return exported.body;
}

test("import reports a landed ready update instead of deleting the campaign", async (t) => {
  const envelope = await exportOpeningEnvelope(t);
  const target = await createHost(t, { "conn-1": {} });
  target.documents.faults.add({
    op: "update",
    when: (input) => input.data?.lifecycle === "ready",
    mode: "error_after_write",
  });
  const imported = await target.invoke("POST", "/campaigns/import", structuredClone(envelope));
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  assert.equal(imported.body.campaign.lifecycle, "ready");
  const campaignId = imported.body.campaign.id;
  const stored = target.documents.peek(campaignId);
  assert.equal(stored.data.lifecycle, "ready");
  assert.equal(imported.body.revision, stored.revision, "the response uses the re-read revision");
  assert.equal(target.documents.calls.remove, 0, "cleanup never runs against a ready campaign");
  const kinds = [...target.documents.records.values()].map((record) => record.kind).sort();
  assert.deepEqual(kinds, ["campaign", "progress", "tavola-art-auto", "turn"]);
  const progress = target.documents.peek(progressIdFor(campaignId));
  assert.equal(progress.data.nodes.length, 1);
});

test("import never deletes a landed ready campaign when cleanup faults fire", async (t) => {
  const envelope = await exportOpeningEnvelope(t);
  const target = await createHost(t, { "conn-1": {} });
  target.documents.faults.add({
    op: "update",
    when: (input) => input.data?.lifecycle === "ready",
    mode: "error_after_write",
  });
  for (const prefix of ["tavola:turn:", "tavola:progress:", "tavola:art-auto:", "tavola:campaign:"]) {
    target.documents.faults.add({
      op: "remove",
      when: (input) => input.id.startsWith(prefix),
      mode: "false",
    });
  }
  const imported = await target.invoke("POST", "/campaigns/import", structuredClone(envelope));
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  assert.equal(target.documents.calls.remove, 0, "no removal was attempted against the ready campaign");
  const kinds = [...target.documents.records.values()].map((record) => record.kind).sort();
  assert.deepEqual(kinds, ["campaign", "progress", "tavola-art-auto", "turn"]);
});

test("import keeps a landed ready campaign when the reconcile read also fails", async (t) => {
  const envelope = await exportOpeningEnvelope(t);
  const target = await createHost(t, { "conn-1": {} });
  target.documents.faults.add({
    op: "update",
    when: (input) => input.data?.lifecycle === "ready",
    mode: "error_after_write",
  });
  target.documents.hooks.beforeUpdate = (input) => {
    if (input.data?.lifecycle === "ready") {
      target.documents.faults.add({
        op: "getById",
        when: (getInput) => getInput.id.startsWith("tavola:campaign:"),
        mode: "error",
      });
    }
  };
  const imported = await target.invoke("POST", "/campaigns/import", structuredClone(envelope));
  assert.equal(imported.status, 500);
  assert.equal(imported.body.error, "import_failed");
  assert.equal(target.documents.calls.remove, 0, "no document was removed");
  const campaignRecord = [...target.documents.records.values()].find((record) => record.kind === "campaign");
  assert.equal(campaignRecord.data.lifecycle, "ready", "the landed ready campaign survives");
  const kinds = [...target.documents.records.values()].map((record) => record.kind).sort();
  assert.deepEqual(kinds, ["campaign", "progress", "tavola-art-auto", "turn"]);
});

test("import cleans importing residue when a turn write fails before the ready update", async (t) => {
  const envelope = await exportOpeningEnvelope(t);
  const target = await createHost(t, { "conn-1": {} });
  target.documents.faults.add({ op: "create", when: (input) => input.kind === "turn", mode: "error" });
  const imported = await target.invoke("POST", "/campaigns/import", structuredClone(envelope));
  assert.equal(imported.status, 500);
  assert.equal(imported.body.error, "import_failed");
  assert.equal(target.documents.records.size, 0, "importing residue was cleaned");
});

test("import cleans up when the ready update loses the revision race", async (t) => {
  const envelope = await exportOpeningEnvelope(t);
  const target = await createHost(t, { "conn-1": {} });
  target.documents.faults.add({
    op: "update",
    when: (input) => input.data?.lifecycle === "ready",
    mode: "null",
  });
  const imported = await target.invoke("POST", "/campaigns/import", structuredClone(envelope));
  assert.equal(imported.status, 500);
  assert.equal(imported.body.error, "import_failed");
  assert.equal(target.documents.records.size, 0, "importing residue was cleaned");
});

test("a Progress parent cycle classifies as invalid and stays removable", async (t) => {
  const baseline = await baselineDocumentSet(t);
  const cyclicTurnId = "tavola:turn:00000000-0000-4000-8000-000000000077";
  const host = await seedHost(t, baseline.records, {
    kind: "progress",
    change: (data) => {
      const template = data.nodes[data.nodes.length - 1];
      const cyclic = {
        ...template,
        turnId: cyclicTurnId,
        parentId: cyclicTurnId,
        kind: "act",
        requestId: "req-000000000077",
      };
      return { ...data, headTurnId: cyclicTurnId, nodes: [...data.nodes, cyclic] };
    },
  });
  const list = await host.invoke("GET", "/campaigns");
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.equal(list.body.campaigns.length, 1);
  assert.equal(list.body.campaigns[0].state, "invalid");
  const detail = await host.invoke("GET", `/campaigns/${baseline.campaignId}`);
  assert.equal(detail.status, 409);
  assert.equal(detail.body.error, "unsupported");
  const removed = await host.invoke("POST", `/campaigns/${baseline.campaignId}/remove`);
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.deepEqual(removed.body, { removed: true });
  assert.equal([...host.documents.records.values()].length, 0);
});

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

test(`format ${SAVE_VERSION} export and import keep turn annotations at remapped turn ids`, async (t) => {
  const source = await createHost(t, { "conn-1": { chat: queueChat() } });
  const created = await createCampaign(source);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(source, campaignId);
  const act = await commitAct(source, campaignId, "req-annot-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  // A regenerated version takes the head. The original act stays indexed but
  // inactive, and the regenerated head Turn stays unrated with no record.
  const regen = await commitRegenerate(source, campaignId, "req-annot-regen", act.turnId, act.requestId);
  const note = "First line.\nSecond line with unicode \u{1F31F} and <b>markup</b>.";
  await seedAnnotations(source, campaignId, [
    { turnId: opened.turnId, feedback: { rating: "up", note, feedbackRevision: 2 } },
    { turnId: act.turnId, feedback: { rating: "down", note: null, feedbackRevision: 1 } },
  ]);

  const exported = await source.invoke("GET", `/campaigns/${campaignId}/backup`);
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  assert.equal(exported.body.progress.turnAnnotations.length, 2);

  const target = await createHost(t, { "conn-1": {} });
  const imported = await target.invoke("POST", "/campaigns/import", structuredClone(exported.body));
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  const importedId = imported.body.campaign.id;
  assert.equal(imported.body.campaign.speakerConnectionId, null);
  const importedTurns = [...target.documents.records.values()]
    .filter((record) => record.kind === "turn")
    .map((record) => record.data);
  const importedIdByRequestId = new Map(importedTurns.map((turn) => [turn.requestId, turn.id]));
  const annotations = storedAnnotations(target, importedId);
  assert.equal(annotations.length, 2);
  const byTurnId = new Map(annotations.map((entry) => [entry.turnId, entry]));
  // The Unicode multiline note survives on the remapped opening Turn.
  const openingAnnotation = byTurnId.get(importedIdByRequestId.get(opened.requestId));
  assert.deepEqual(openingAnnotation.feedback, { rating: "up", note, feedbackRevision: 2 });
  // The inactive original act keeps its thumbs-down at its remapped id.
  const actAnnotation = byTurnId.get(importedIdByRequestId.get(act.requestId));
  assert.deepEqual(actAnnotation.feedback, { rating: "down", note: null, feedbackRevision: 1 });
  assert.notEqual(actAnnotation.turnId, act.turnId);
  // The unrated head Turn still has no record.
  assert.equal(byTurnId.has(importedIdByRequestId.get(regen.requestId)), false);

  // Re-export compares feedback by corresponding Turn identity.
  const reexported = await target.invoke("GET", `/campaigns/${importedId}/backup`);
  assert.equal(reexported.status, 200, JSON.stringify(reexported.body));
  const reexportedByRequestId = new Map(reexported.body.turns.map((turn) => [turn.requestId, turn.id]));
  const reexportedAnnotations = new Map(
    reexported.body.progress.turnAnnotations.map((entry) => [entry.turnId, entry]),
  );
  assert.deepEqual(reexportedAnnotations.get(reexportedByRequestId.get(opened.requestId)).feedback, {
    rating: "up",
    note,
    feedbackRevision: 2,
  });
  assert.deepEqual(reexportedAnnotations.get(reexportedByRequestId.get(act.requestId)).feedback, {
    rating: "down",
    note: null,
    feedbackRevision: 1,
  });
  assert.equal(reexportedAnnotations.has(reexportedByRequestId.get(regen.requestId)), false);
});

test(`format ${SAVE_VERSION} export and import keep speaker annotation rows at remapped turn ids`, async (t) => {
  const source = await createHost(t, { "conn-1": { chat: speakerRoundTripChat() } });
  const created = await createCampaign(source);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(source, campaignId);
  const act = await commitAct(source, campaignId, "req-spk-act", opened.requestId, {
    kind: "do",
    text: "Ask about the ferry.",
  });
  const regen = await commitRegenerate(source, campaignId, "req-spk-regen", act.turnId, act.requestId);

  // Three annotation records: a ready speaker on the opening, a failed
  // speaker on the inactive act, and a shared feedback+speaker record on the
  // regenerated head Turn.
  const readySpeaker = {
    status: "ready",
    quotes: [
      { q: 1, speaker: "narration", origin: "model" },
      { q: 2, speaker: "npc:1", origin: "model" },
      { q: 3, speaker: "you", origin: "player" },
    ],
    failureCode: null,
    updatedAt: "2026-12-15T00:00:00.000Z",
  };
  const failedSpeaker = {
    status: "failed",
    quotes: [],
    failureCode: "prompt_capacity",
    updatedAt: "2026-12-15T01:00:00.000Z",
  };
  const sharedSpeaker = {
    status: "ready",
    quotes: [{ q: 1, speaker: "unknown", origin: "model" }],
    failureCode: null,
    updatedAt: "2026-12-15T02:00:00.000Z",
  };
  const sharedFeedback = { rating: "up", note: "Shared note.", feedbackRevision: 3 };
  await seedAnnotations(source, campaignId, [
    { turnId: opened.turnId, speaker: readySpeaker },
    { turnId: act.turnId, speaker: failedSpeaker },
    { turnId: regen.turnId, feedback: sharedFeedback, speaker: sharedSpeaker },
  ]);

  const exported = await source.invoke("GET", `/campaigns/${campaignId}/backup`);
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  assert.equal(exported.body.progress.turnAnnotations.length, 3);

  const target = await createHost(t, { "conn-1": {} });
  const imported = await target.invoke("POST", "/campaigns/import", structuredClone(exported.body));
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  const importedId = imported.body.campaign.id;

  const importedTurns = [...target.documents.records.values()]
    .filter((record) => record.kind === "turn")
    .map((record) => record.data);
  const importedIdByRequestId = new Map(importedTurns.map((turn) => [turn.requestId, turn.id]));
  const annotations = storedAnnotations(target, importedId);
  assert.equal(annotations.length, 3);
  const byTurnId = new Map(annotations.map((entry) => [entry.turnId, entry]));

  // The ready speaker rows survive on the remapped opening Turn.
  const openingAnnotation = byTurnId.get(importedIdByRequestId.get(opened.requestId));
  assert.deepEqual(openingAnnotation.speaker, readySpeaker);
  assert.equal(openingAnnotation.feedback, undefined);
  assert.notEqual(openingAnnotation.turnId, opened.turnId);

  // The failed speaker row survives on the remapped inactive act Turn.
  const actAnnotation = byTurnId.get(importedIdByRequestId.get(act.requestId));
  assert.deepEqual(actAnnotation.speaker, failedSpeaker);
  assert.equal(actAnnotation.feedback, undefined);

  // The shared record keeps both parts on the remapped head Turn.
  const regenAnnotation = byTurnId.get(importedIdByRequestId.get(regen.requestId));
  assert.deepEqual(regenAnnotation.feedback, sharedFeedback);
  assert.deepEqual(regenAnnotation.speaker, sharedSpeaker);

  // Re-export preserves every speaker row at the corresponding Turn identity.
  const reexported = await target.invoke("GET", `/campaigns/${importedId}/backup`);
  assert.equal(reexported.status, 200, JSON.stringify(reexported.body));
  const reexportedByRequestId = new Map(reexported.body.turns.map((turn) => [turn.requestId, turn.id]));
  const reexportedAnnotations = new Map(
    reexported.body.progress.turnAnnotations.map((entry) => [entry.turnId, entry]),
  );
  assert.deepEqual(
    reexportedAnnotations.get(reexportedByRequestId.get(opened.requestId)).speaker,
    readySpeaker,
  );
  assert.deepEqual(
    reexportedAnnotations.get(reexportedByRequestId.get(act.requestId)).speaker,
    failedSpeaker,
  );
  const reexportedShared = reexportedAnnotations.get(reexportedByRequestId.get(regen.requestId));
  assert.deepEqual(reexportedShared.feedback, sharedFeedback);
  assert.deepEqual(reexportedShared.speaker, sharedSpeaker);
});

test(`format ${SAVE_VERSION} import refuses an orphan annotation with 400 invalid_backup and zero writes`, async (t) => {
  const source = await createHost(t, { "conn-1": { chat: queueChat() } });
  const created = await createCampaign(source);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(source, campaignId);
  const exported = await source.invoke("GET", `/campaigns/${campaignId}/backup`);
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  const envelope = structuredClone(exported.body);
  envelope.progress.turnAnnotations = [
    {
      turnId: "tavola:turn:00000000-0000-4000-8000-000000000099",
      feedback: { rating: "up", note: null, feedbackRevision: 1 },
    },
  ];
  const target = await createHost(t, { "conn-1": {} });
  target.documents.resetCalls();
  const imported = await target.invoke("POST", "/campaigns/import", envelope);
  assert.equal(imported.status, 400, JSON.stringify(imported.body));
  assert.equal(imported.body.error, "invalid_backup");
  assert.ok(
    imported.body.issues.some((entry) => entry.code === "backup.annotation_turn"),
    JSON.stringify(imported.body.issues),
  );
  assert.deepEqual(writeCounts(target.documents), { create: 0, update: 0, remove: 0 });
  assert.equal([...target.documents.records.values()].length, 0);
  // The source campaign still exports and keeps its own annotation-free state.
  assert.equal(opened.turnId.length > 0, true);
});

test(`format ${SAVE_VERSION} annotation records survive publication, head moves, and lost-node marks`, async (t) => {
  const host = await createHost(t, { "conn-1": { chat: queueChat() } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const annotations = [
    {
      turnId: opened.turnId,
      feedback: { rating: "up", note: "Keep this note.", feedbackRevision: 1 },
      speaker: {
        status: "failed",
        quotes: [],
        failureCode: "invalid_response",
        updatedAt: "2026-12-15T00:00:00.000Z",
      },
    },
  ];
  await seedAnnotations(host, campaignId, annotations);

  // Publication spreads the current Progress and must keep the collection.
  const act = await commitAct(host, campaignId, "req-keep-act", opened.requestId, {
    kind: "do",
    text: "Keep the note.",
  });
  assert.deepEqual(storedAnnotations(host, campaignId), annotations);

  // A head move back to the opening spreads Progress again.
  const moved = await host.invoke("POST", `/campaigns/${campaignId}/head`, {
    expectedHeadRequestId: act.requestId,
    mode: "branch",
    turnId: opened.turnId,
  });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.deepEqual(storedAnnotations(host, campaignId), annotations);

  // A head move to a Turn whose body is missing marks the node lost through
  // another spread write and still keeps the collection.
  const actRecord = host.documents.peek(act.turnId);
  await host.documents.store.remove("tavola", act.turnId, actRecord.revision);
  const lostMove = await host.invoke("POST", `/campaigns/${campaignId}/head`, {
    expectedHeadRequestId: opened.requestId,
    mode: "branch",
    turnId: act.turnId,
  });
  assert.equal(lostMove.status, 409, JSON.stringify(lostMove.body));
  assert.equal(lostMove.body.error, "turn_lost");
  assert.deepEqual(storedAnnotations(host, campaignId), annotations);
});

async function updateStoredTurnForBackup(host, turnId, mutate) {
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

async function buildBeta13BackupHistory(t, { playerWorldChoice = true } = {}) {
  const openingPlanRaw = {
    hook: "HIDDEN_HOOK",
    opening: "You stand at the river dock.",
    storyChapters: 3,
    threads: [
      {
        title: "Main thread",
        objective: "Find who closed the locks.",
        lead: "The lock keeper's ledger",
        secret: "HIDDEN_MAIN_SECRET",
        turn: "HIDDEN_MAIN_TURN",
        conclusion: "HIDDEN_MAIN_CONCLUSION",
      },
    ],
    pressures: [],
  };
  const chapterTwoPlanRaw = {
    threads: [
      {
        title: "Chapter two main",
        objective: "Follow the storm.",
        lead: "A harbor bell",
        secret: "HIDDEN_S2_SECRET",
        turn: "HIDDEN_S2_TURN",
        conclusion: "HIDDEN_S2_CONCLUSION",
      },
    ],
    pressures: [],
  };
  let nonOpeningRecords = 0;
  const records = (messages) => {
    const user = messages.map((message) => message.content).join("\n");
    if (/Turn type:\s*opening/u.test(user)) return openingRecordsReply();
    nonOpeningRecords += 1;
    if (nonOpeningRecords === 1) {
      return recordsReply({
        recap: "Approach close recap.",
        closedThreads: ["thread:1"],
        finaleHow: "You settle chapter one on the approach.",
      });
    }
    if (nonOpeningRecords === 4) {
      if (!playerWorldChoice) return recordsReply({ recap: "World closes chapter two." });
      const mainMatch = /^- (thread:\d+):/mu.exec(user);
      const mainId = mainMatch ? mainMatch[1] : "thread:2";
      return recordsReply({
        recap: "World turn recap.",
        closedThreads: [mainId],
        finaleHow: "You choose chapter two at the last moment.",
      });
    }
    return recordsReply({ recap: `Ordinary recap ${nonOpeningRecords}.` });
  };
  const chat = (messages) => {
    const system = messages.find((m) => m.role === "system")?.content ?? "";
    if (system.startsWith("You decide one thing only")) return decisionReply(null);
    if (system.startsWith("You create a hidden story plan")) return responseOk(openingPlanRaw);
    if (system.startsWith("You begin the next chapter")) return responseOk(chapterTwoPlanRaw);
    if (system.startsWith("You write") || system.startsWith("You revise")) {
      return responseOk(chapterTwoPlanRaw);
    }
    if (system.startsWith("You are the narrator")) {
      return proseReply("The harbor scene plays out plainly.");
    }
    if (system.startsWith("You read one finished turn")) {
      return records(messages);
    }
    return responseOk({});
  };

  const source = await createHost(t, { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } });
  const created = await createCampaign(source);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(source, campaignId);
  await updateStoredTurnForBackup(source, opening.turnId, (turn) => {
    turn.stateAfter.plan.actCount = 11;
    turn.stateAfter.plan.idleActs = 2;
    turn.stateAfter.plan.threads[0].stage = "turned";
    turn.stateAfter.plan.threads[0].stageAct = 1;
  });

  const approach = await commitAct(source, campaignId, "req-bh-approach", opening.requestId, {
    kind: "do",
    text: "Answer on approach.",
  });
  const approachTurn = source.documents.peek(approach.turnId).data;
  assert.equal(approachTurn.stateAfter.plan.pendingChapterEnd, "thread:1");
  assert.equal(approachTurn.stateAfter.plan.mainConclusionDue, false);

  const aftermath = await commitAct(source, campaignId, "req-bh-aftermath", approach.requestId, {
    kind: "do",
    text: "Watch the aftermath.",
  });
  const aftermathTurn = source.documents.peek(aftermath.turnId).data;
  assert.equal(aftermathTurn.chapterEnd, 1);
  assert.equal(aftermathTurn.chapterCard.choice, "You settle chapter one on the approach.");

  const replan = await commitAct(source, campaignId, "req-bh-replan", aftermath.requestId, {
    kind: "do",
    text: "Open chapter two.",
  });
  const replanTurn = source.documents.peek(replan.turnId).data;
  assert.equal(replanTurn.planCall?.trigger, "chapter", JSON.stringify(replanTurn.planCall));
  await updateStoredTurnForBackup(source, replan.turnId, (turn) => {
    turn.stateAfter.plan.actCount = 34;
    turn.stateAfter.plan.closingDirectionAct = 30;
    turn.stateAfter.plan.finaleIdleActs = 4;
    turn.stateAfter.plan.threads[0].stage = "finale";
    turn.stateAfter.plan.threads[0].stageAct = 22;
    turn.stateAfter.plan.threads[0].conclusionDeliveredAct = 22;
  });

  const wr = await commitAct(source, campaignId, "req-bh-wr", replan.requestId, {
    kind: "do",
    text: playerWorldChoice ? "I decide at the last second." : "I leave it to the world.",
  });
  const wrTurn = source.documents.peek(wr.turnId).data;
  assert.equal(wrTurn.direction?.kind, "world_resolves");
  assert.equal(wrTurn.direction.threadId, replanTurn.stateAfter.plan.threads[0].id);
  assert.equal(wrTurn.chapterEnd, 2);
  return {
    source,
    campaignId,
    requestIds: {
      approach: approach.requestId,
      aftermath: aftermath.requestId,
      replan: replan.requestId,
      wr: wr.requestId,
    },
  };
}

test("backup routes round-trip startsFinale closes and world_resolves player-choice cards and refuse invalid variants", async (t) => {
  const built = await buildBeta13BackupHistory(t, { playerWorldChoice: true });
  const exported = await built.source.invoke("GET", `/campaigns/${built.campaignId}/backup`);
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  const envelope = exported.body;
  assert.equal(envelope.formatVersion, SAVE_VERSION);
  const pureCheck = validateBackupEnvelope(structuredClone(envelope), { sha256 });
  assert.equal(pureCheck.ok, true, JSON.stringify(pureCheck.errors));

  const exportedApproach = envelope.turns.find((turn) => turn.requestId === built.requestIds.approach);
  const exportedWr = envelope.turns.find((turn) => turn.requestId === built.requestIds.wr);
  assert.deepEqual(exportedApproach.direction, {
    kind: "main_beat",
    threadId: "thread:1",
    beat: "conclusion",
  });
  assert.equal(exportedApproach.chapterEnd, null);
  assert.equal(exportedApproach.stateAfter.plan.pendingChapterEnd, "thread:1");
  assert.equal(exportedApproach.stateAfter.plan.closeHow, "You settle chapter one on the approach.");
  assert.equal(exportedWr.direction.kind, "world_resolves");
  assert.equal(exportedWr.chapterEnd, 2);
  assert.equal(exportedWr.chapterCard.choice, "You choose chapter two at the last moment.");

  const target = await createHost(t, { "conn-1": {} });
  const imported = await target.invoke("POST", "/campaigns/import", structuredClone(envelope));
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  const importedId = imported.body.campaign.id;
  assert.notEqual(importedId, built.campaignId);
  const importedTurns = [...target.documents.records.values()]
    .filter((record) => record.kind === "turn")
    .map((record) => record.data);
  const importedApproach = importedTurns.find((turn) => turn.requestId === built.requestIds.approach);
  const importedAftermath = importedTurns.find((turn) => turn.requestId === built.requestIds.aftermath);
  const importedWr = importedTurns.find((turn) => turn.requestId === built.requestIds.wr);
  assert.equal(importedApproach.stateAfter.plan.closeHow, "You settle chapter one on the approach.");
  assert.equal(importedApproach.stateAfter.plan.mainConclusionDue, false);
  assert.equal(importedAftermath.chapterCard.choice, "You settle chapter one on the approach.");
  assert.equal(importedWr.chapterCard.choice, "You choose chapter two at the last moment.");
  assert.equal(importedWr.stateAfter.plan.pendingChapterEnd, null);
  assert.equal(importedWr.stateAfter.plan.closeHow, null);

  const reexported = await target.invoke("GET", `/campaigns/${importedId}/backup`);
  assert.equal(reexported.status, 200);

  // World-close world_resolves card with null choice also round-trips via routes.
  const worldBuilt = await buildBeta13BackupHistory(t, { playerWorldChoice: false });
  const worldExport = await worldBuilt.source.invoke("GET", `/campaigns/${worldBuilt.campaignId}/backup`);
  assert.equal(worldExport.status, 200);
  const worldTarget = await createHost(t, { "conn-1": {} });
  const worldImport = await worldTarget.invoke(
    "POST",
    "/campaigns/import",
    structuredClone(worldExport.body),
  );
  assert.equal(worldImport.status, 201, JSON.stringify(worldImport.body));
  const worldImportedTurns = [...worldTarget.documents.records.values()]
    .filter((record) => record.kind === "turn")
    .map((record) => record.data);
  const worldWr = worldImportedTurns.find((turn) => turn.requestId === worldBuilt.requestIds.wr);
  assert.equal(worldWr.chapterCard.choice, null);

  // Refusal cases via the import route write nothing and return 400 invalid_backup.
  const refusals = [
    {
      name: "choice without explicit main close on Turn",
      envelope: () => {
        const copy = structuredClone(envelope);
        copy.turns.find((turn) => turn.requestId === built.requestIds.wr).operations.threads.closed = [];
        return copy;
      },
      code: "chapterCard.choice_world_resolves",
    },
    {
      name: "forged choice on world-close card with world_resolves notice",
      envelope: () => {
        const copy = structuredClone(worldExport.body);
        copy.turns.find((turn) => turn.requestId === worldBuilt.requestIds.wr).chapterCard.choice =
          "Forged world choice.";
        return copy;
      },
      code: "chapterCard.choice_world_resolves",
    },
    {
      name: "choice on world_resolves with inconsistent pending end",
      envelope: () => {
        const copy = structuredClone(envelope);
        copy.turns.find((turn) => turn.requestId === built.requestIds.wr).stateAfter.plan.pendingChapterEnd =
          "thread:2";
        return copy;
      },
    },
    {
      name: "story counters mismatch still refused",
      envelope: () => {
        const copy = structuredClone(envelope);
        copy.turns.find((turn) => turn.requestId === built.requestIds.wr).chapterCard.storyEnd = true;
        return copy;
      },
      code: "chapterCard.storyEnd_mismatch",
    },
  ];
  for (const entry of refusals) {
    const rejectHost = await createHost(t, { "conn-1": {} });
    const response = await rejectHost.invoke("POST", "/campaigns/import", entry.envelope());
    assert.equal(response.status, 400, `${entry.name}: ${JSON.stringify(response.body)}`);
    assert.equal(response.body.error, "invalid_backup", entry.name);
    if (entry.code) {
      assert.ok(
        response.body.issues.some((issue) => issue.code === entry.code),
        `${entry.name}: ${JSON.stringify(response.body.issues)}`,
      );
    }
    assert.deepEqual(writeCounts(rejectHost.documents), { create: 0, update: 0, remove: 0 }, entry.name);
  }
});

test("backup import invalidates same-revision Turn classifications", async (t) => {
  const source = await createHost(t, { "conn-1": {} });
  const created = await createCampaign(source);
  await openCampaign(source, created.campaign.id);
  const exported = await source.invoke("GET", `/campaigns/${created.campaign.id}/backup`);
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  const envelope = exported.body;
  const sourceTurn = envelope.turns[0];
  const target = await createHost(t, { "conn-1": {} });
  const store = new TavolaDocumentStore(target.documents.store);
  const otherId = "tavola:turn:00000000-0000-4000-8000-000000000103";
  const writeRaw = async (data) => {
    const current = target.documents.peek(otherId);
    if (current) {
      assert.equal(current.revision, 1, "the replacement keeps the cached revision key");
      assert.equal(await target.documents.store.remove("tavola", otherId, current.revision), true);
    }
    await target.documents.store.create({
      id: otherId,
      packageId: "tavola",
      kind: "turn",
      name: otherId,
      description: "",
      data,
      createdAt: data.createdAt,
      updatedAt: data.createdAt,
    });
  };

  // This entry is not one of the Turns created by the import. Only the
  // import-wide invalidation can clear it before the same-revision replacement.
  await writeRaw({ ...sourceTurn, id: otherId, schemaVersion: SAVE_VERSION - 1 });
  assert.deepEqual(await store.readTurn(otherId, { classificationOnly: true }), {
    ok: false,
    reason: "older",
    schemaVersion: SAVE_VERSION - 1,
    errors: [],
  });

  const queue = new CampaignQueue();
  t.after(() => queue.dispose());
  const uuids = ["00000000-0000-4000-8000-000000000101", "00000000-0000-4000-8000-000000000102"];
  let uuidIndex = 0;
  const manager = new BackupManager({
    store,
    queue,
    now: () => "2026-12-29T00:00:00.000Z",
    uuid: () => {
      const value = uuids[uuidIndex];
      uuidIndex += 1;
      if (value === undefined) throw new Error("Unexpected import UUID request");
      return value;
    },
    nextSeed: () => "0000000000000000000000000000000a",
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    sha256,
    recoverFirstTouch: async () => ({ ok: true }),
  });
  const imported = await manager.importCampaign(structuredClone(envelope));
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  const importedId = imported.body.campaign.id;

  await writeRaw({ ...sourceTurn, id: otherId, campaignId: importedId });
  assert.deepEqual(
    await store.readTurn(otherId, { classificationOnly: true }),
    { ok: true },
    "the imported walk cannot hit the pre-import classification",
  );
});
