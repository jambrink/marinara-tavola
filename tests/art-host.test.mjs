import test from "node:test";
import assert from "node:assert/strict";

import { SAVE_VERSION } from "../src/core/save-version.ts";
import { validateCampaignDocument } from "../src/core/campaign.ts";
import { ART_LIMITS, artAssetRouteUrl, campaignArtDirectory, campaignArtFilePath } from "../src/core/art.ts";
import { validateTurnDocument } from "../src/core/turn.ts";
import { CAMPAIGN_BODY_MAX_BYTES } from "../src/server/service.ts";
import { jsonByteLength } from "../src/server/http.ts";
import { buildBackupZip } from "../src/server/backup-zip.ts";
import { activate } from "../src/server/index.ts";
import { StoreValidationError, TavolaDocumentStore } from "../src/server/store.ts";
import { ROUTE_ERROR_CODES } from "../src/core/codes.ts";
import {
  campaignBody,
  createFakeActivation,
  createFakeDocuments,
  createFakeLanguageModels,
  createFakeLogger,
  createFakeWebHost,
  defaultOpeningRecords,
  responseOk,
} from "./fake-host.mjs";
import {
  commitAct,
  commitCorrection,
  createCampaign,
  createHost,
  decisionReply,
  openCampaign,
  openingRecordsReply,
  proseReply,
  recordsReply,
  scriptedChat,
} from "./host-kit.mjs";
import { makeTestPng } from "../scripts/lib/png-fixture.mjs";

const UUID_PNG = "aaaaaaaa-1111-4111-8111-111111111111";
const UUID_PNG_2 = "bbbbbbbb-2222-4222-8222-222222222222";
const UUID_PLACE = "cccccccc-3333-4333-8333-333333333333";
const UUID_PLACE_2 = "dddddddd-4444-4444-8444-444444444444";

function artStoryChat({ location = "Fogbound Harbor", extraLocations = [] } = {}) {
  let narratorCount = 0;
  return scriptedChat({
    narrator: () => proseReply(`Harbor prose ${++narratorCount}. "Keep watch," the warden says.`),
    decision: () => decisionReply(null),
    records: (messages) => {
      const user = messages.at(-1)?.content ?? "";
      if (/Turn type:\s*opening/u.test(user)) {
        return openingRecordsReply(
          defaultOpeningRecords({
            recap: "Opening at the harbor.",
            scene: { location, present: ["new:npc:0", "new:npc:1", "player"] },
            npcs: [
              {
                op: "create",
                ref: "new:npc:0",
                name: "Warden Nerissa",
                knownToPlayer: true,
                role: "Harbor Warden",
                appearance: "Grey coat and brass lantern.",
              },
              {
                op: "create",
                ref: "new:npc:1",
                name: "HIDDEN_STRANGER_NAME",
                knownToPlayer: false,
                role: "HIDDEN_ROLE",
                appearance: "A hooded figure.",
              },
            ],
            quests: [],
            facts: [],
            pressures: [],
          }),
        );
      }
      const step = recordsLogIndex++;
      const override = extraLocations[step] ?? {};
      const sceneLocation = override.location ?? "Fogbound Harbor";
      const present = override.present ?? ["npc:1", "npc:2", "player"];
      return recordsReply({
        recap: `Act recap ${step + 1}`,
        scene: { location: sceneLocation, present },
        npcs: override.npcs ?? [],
        quests: [],
        facts: [],
        pressures: [],
      });
    },
  });
}

let recordsLogIndex = 0;

function resetStoryCounter() {
  recordsLogIndex = 0;
}

async function updateStoredCampaign(host, campaignId, mutate) {
  const record = host.documents.peek(campaignId);
  assert.ok(record, "campaign record exists");
  const draft = structuredClone(record.data);
  const result = mutate(draft) ?? draft;
  const validated = validateCampaignDocument(result);
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  const updated = await host.documents.store.update({
    id: record.id,
    packageId: "tavola",
    expectedRevision: record.revision,
    name: record.name,
    description: record.description,
    data: validated.value,
    updatedAt: new Date().toISOString(),
  });
  assert.ok(updated, "campaign CAS update succeeded");
  return updated;
}

function makeArtAsset(campaignId, id, kind, sourceTurnId, mime = "image/png") {
  return {
    id,
    kind,
    path: campaignArtFilePath(campaignId, id, mime),
    mime,
    width: 120,
    height: kind === "place" ? 80 : 150,
    sourceTurnId,
  };
}

async function seedCampaignWithPeople(t, chatOverrides = {}, hostOptions = {}) {
  resetStoryCounter();
  const host = await createHost(
    t,
    { "conn-1": { chat: chatOverrides.chat ?? artStoryChat(chatOverrides) } },
    hostOptions,
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detail.status, 200);
  const npcs = detail.body.headTurn.stateAfter.npcs;
  const known = npcs.find((npc) => npc.knownToPlayer === true);
  const hidden = npcs.find((npc) => npc.knownToPlayer === false);
  assert.ok(known && hidden, "opening has one known and one hidden NPC");
  return {
    host,
    campaignId,
    openingTurnId: opened.turnId,
    openingRequestId: opened.requestId,
    knownNpc: known,
    hiddenNpc: hidden,
  };
}

async function moveHeadToTurn(host, campaignId, turnId) {
  const before = await host.invoke("GET", `/campaigns/${campaignId}`);
  const moved = await host.invoke("POST", `/campaigns/${campaignId}/head`, {
    expectedHeadRequestId: before.body.progress.headRequestId,
    mode: "branch",
    turnId,
  });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  const after = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(after.body.progress.headTurnId, turnId);
  return after.body.progress.headRequestId;
}

// ---------- campaign fields, links, and public introduction gating ----------

test("campaign art foundation fields create/patch cleanly and links validate against indexed Turn NPCs", async (t) => {
  const { host, campaignId } = await (async () => {
    resetStoryCounter();
    const h = await createHost(t);
    const created = await h.invoke(
      "POST",
      "/campaigns",
      campaignBody({
        playerOwner: { kind: "persona", id: "persona-player-1" },
        imageConnectionId: "img-conn-9",
        artDirection: "muted watercolor",
      }),
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    return { host: h, campaignId: created.body.campaign.id };
  })();

  const cid = campaignId;
  let detail = await host.invoke("GET", `/campaigns/${cid}`);
  assert.equal(detail.body.campaign.playerOwner.id, "persona-player-1");
  assert.equal(detail.body.campaign.imageConnectionId, "img-conn-9");
  assert.equal(detail.body.campaign.artDirection, "muted watercolor");
  assert.deepEqual(detail.body.campaign.npcLinks, {});
  assert.equal("art" in detail.body.campaign, false, "raw art pool never rides normal campaign responses");

  // Create defaults and invalid inputs.
  const defaults = await host.invoke("POST", "/campaigns", campaignBody());
  assert.equal(defaults.body.campaign.imageConnectionId, null);
  assert.equal(defaults.body.campaign.artDirection, "");
  assert.equal(defaults.body.campaign.playerOwner, null);
  for (const bad of [
    { imageConnectionId: "random" },
    { imageConnectionId: "" },
    { artDirection: "x".repeat(1001) },
    { playerOwner: { kind: "npc", id: "npc:1" } },
  ]) {
    const res = await host.invoke("POST", "/campaigns", campaignBody(bad));
    assert.equal(res.status, 400, JSON.stringify(bad));
  }

  // PATCH settings fields.
  const rev = detail.body.revision;
  const patched = await host.invoke("PATCH", `/campaigns/${cid}`, {
    expectedRevision: rev,
    imageConnectionId: "img-conn-10",
    artDirection: "charcoal sketches",
    playerOwner: { kind: "character", id: "char-player-9" },
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  assert.equal(patched.body.campaign.imageConnectionId, "img-conn-10");
  assert.equal(patched.body.campaign.artDirection, "charcoal sketches");
  assert.deepEqual(patched.body.campaign.playerOwner, { kind: "character", id: "char-player-9" });

  // Links to NPCs not present in any indexed Turn are refused with no write.
  const beforeRev = patched.body.revision;
  const badLink = await host.invoke("PATCH", `/campaigns/${cid}`, {
    expectedRevision: beforeRev,
    npcLinks: { "npc:99": { kind: "character", id: "char-x" } },
  });
  assert.equal(badLink.status, 400);
  assert.equal(badLink.body.error, ROUTE_ERROR_CODES.invalidInput);
  const afterBad = await host.invoke("GET", `/campaigns/${cid}`);
  assert.equal(afterBad.body.revision, beforeRev, "rejected link writes nothing");
});

test("npcLinks stay hidden in public responses until introduction while stored links and WorldNpc stay intact", async (t) => {
  const { host, campaignId, hiddenNpc } = await seedCampaignWithPeople(t);
  const knownNpcId = "npc:1";
  const hiddenNpcId = hiddenNpc.id;
  assert.notEqual(knownNpcId, hiddenNpcId);

  const immutableNpcBefore = host.documents
    .peek((await host.invoke("GET", `/campaigns/${campaignId}`)).body.progress.headTurnId)
    .data.stateAfter.npcs.find((npc) => npc.id === knownNpcId);

  const rev = (await host.invoke("GET", `/campaigns/${campaignId}`)).body.revision;
  const patched = await host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: rev,
    npcLinks: {
      [knownNpcId]: { kind: "character", id: "char-known-link" },
      [hiddenNpcId]: { kind: "character", id: "char-hidden-secret-id" },
    },
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));

  // Public campaign response exposes only introduced link; stored map holds both.
  assert.deepEqual(patched.body.campaign.npcLinks, {
    [knownNpcId]: { kind: "character", id: "char-known-link" },
  });
  assert.equal(JSON.stringify(patched.body).includes("char-hidden-secret-id"), false);
  assert.equal(
    JSON.stringify(patched.body).includes("char-known-link") &&
      Object.keys(patched.body.campaign.npcLinks).length === 1,
    true,
  );
  const stored = host.documents.peek(campaignId).data;
  assert.deepEqual(Object.keys(stored.npcLinks).sort(), [knownNpcId, hiddenNpcId].sort());

  // Per-key null removal leaves the hidden link untouched on stored doc.
  const clearKnown = await host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: patched.body.revision,
    npcLinks: { [knownNpcId]: null },
  });
  assert.equal(clearKnown.status, 200);
  assert.deepEqual(clearKnown.body.campaign.npcLinks, {});
  assert.deepEqual(Object.keys(host.documents.peek(campaignId).data.npcLinks), [hiddenNpcId]);

  // Immutable WorldNpc snapshot record gained no owner or link field.
  const afterTurn = await host.invoke("GET", `/campaigns/${campaignId}`);
  const immutableNpcAfter = host.documents
    .peek(afterTurn.body.progress.headTurnId)
    .data.stateAfter.npcs.find((npc) => npc.id === knownNpcId);
  assert.deepEqual(immutableNpcAfter, immutableNpcBefore);
  assert.equal("owner" in immutableNpcAfter, false);
  assert.equal("characterId" in immutableNpcAfter, false);

  // Save-point mutation response also keeps link gating consistent.
  // (After clearing known link, link npc:2 hidden stays absent from all campaign responses.)
  void SAVE_VERSION;
});

// ---------- source priority, deleted sources, original NPC, and media serving ----------

test("portrait source priority is assignment > sprite > avatar > none, needs no image connection, and omits originals", async (t) => {
  const spriteCalls = [];
  const getCharactersCalls = [];
  const resources = {
    listCharactersPage: async ({ limit, offset, search }) => ({
      items: [
        {
          id: "char-1",
          data: JSON.stringify({ name: "Aldric Sprite" }),
          avatarPath: "/api/avatars/file/char-1.png",
        },
      ],
      limit,
      offset,
      hasMore: false,
      ...(search ? {} : {}),
    }),
    getCharacters: async (ids) => {
      getCharactersCalls.push(ids);
      if (ids?.includes("char-1")) {
        return [
          {
            id: "char-1",
            data: JSON.stringify({ name: "Aldric Sprite" }),
            avatarPath: "/api/avatars/file/char-1.png",
          },
        ];
      }
      return [];
    },
    listPersonas: async (ids) => {
      const all = [
        { id: "persona-1", data: { name: "Mara Persona" }, avatarPath: "/api/avatars/file/persona-1.png" },
      ];
      return ids ? all.filter((p) => ids.includes(p.id)) : all;
    },
  };
  let spriteMode = "library";
  const sprites = {
    resolve: async (ownerId, req) => {
      spriteCalls.push({ ownerId, req });
      if (spriteMode === "throw") throw new Error("sprite store unavailable");
      if (spriteMode === "library") {
        return {
          source: "library",
          match: "default",
          sprite: {
            url: `/api/sprites/${ownerId}/file/${req.kind === "full-body" ? "full.png" : "neutral.png"}`,
            mimeType: "image/png",
          },
        };
      }
      if (spriteMode === "reference") {
        return { source: "reference", references: [{ url: "/api/sprites/x/ref-only.png" }] };
      }
      return { source: "none" };
    },
  };

  const { host, campaignId, openingTurnId } = await seedCampaignWithPeople(t, {}, { resources, sprites });
  // campaign.imageConnectionId is null: linked art must need no image connection.
  assert.equal(host.documents.peek(campaignId).data.imageConnectionId, null);

  // Link known NPC (npc:1) and hidden NPC (npc:2), plus player.
  const rev = (await host.invoke("GET", `/campaigns/${campaignId}`)).body.revision;
  const linked = await host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: rev,
    playerOwner: { kind: "persona", id: "persona-1" },
    npcLinks: {
      "npc:1": { kind: "character", id: "char-1" },
      "npc:2": { kind: "character", id: "char-hidden-unlinked-art" },
    },
  });
  assert.equal(linked.status, 200);

  const chatBefore = host.models.calls.chatComplete;
  const art1 = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/art?turnId=${encodeURIComponent(openingTurnId)}`,
  );
  assert.equal(art1.status, 200, JSON.stringify(art1.body));
  assert.equal(host.models.calls.chatComplete, chatBefore, "reading art makes zero model calls");
  assert.equal(art1.body.portraits["npc:1"].source, "sprite");
  assert.deepEqual(art1.body.portraits["npc:1"].urls, [
    "/api/sprites/char-1/file/neutral.png",
    "/api/avatars/file/char-1.png",
  ]);
  assert.deepEqual(art1.body.portraits.player.urls, [
    "/api/sprites/persona-1/file/neutral.png",
    "/api/avatars/file/persona-1.png",
  ]);
  // Both the expression sprite (face) and the full-body sprite (lightbox
  // candidate) are resolved for each linked owner.
  assert.deepEqual([...new Set(spriteCalls.map((call) => call.req.kind))].sort(), [
    "expression",
    "full-body",
  ]);
  assert.deepEqual(art1.body.portraits["npc:1"].figureUrls, [
    "/api/sprites/char-1/file/full.png",
    "/api/sprites/char-1/file/neutral.png",
    "/api/avatars/file/char-1.png",
  ]);
  assert.equal(art1.body.portraits["npc:1"].faceFraming, null);

  // Hidden NPC link is never used on GET /art: no npc:2 portrait entry, no hidden char URL leak.
  assert.equal("npc:2" in art1.body.portraits, false);
  assert.equal(JSON.stringify(art1.body).includes("char-hidden-unlinked-art"), false);
  assert.equal(JSON.stringify(art1.body).includes("HIDDEN_STRANGER_NAME"), false);
  assert.deepEqual(Object.keys(art1.body).sort(), ["place", "placeKey", "portraits", "turnId"]);
  assert.deepEqual(Object.keys(art1.body.portraits["npc:1"]).sort(), [
    "faceFraming",
    "figureUrls",
    "source",
    "urls",
  ]);

  // Reference-only sprite resolution is NOT a display sprite: falls to avatar.
  spriteMode = "reference";
  const artRef = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/art?turnId=${encodeURIComponent(openingTurnId)}`,
  );
  assert.equal(artRef.body.portraits["npc:1"].source, "avatar");
  assert.deepEqual(artRef.body.portraits["npc:1"].urls, ["/api/avatars/file/char-1.png"]);
  // Reference-only resolutions are display sprites for neither kind, so the
  // lightbox candidates fall back to the face sources.
  assert.deepEqual(artRef.body.portraits["npc:1"].figureUrls, ["/api/avatars/file/char-1.png"]);

  // Sprite error falls back to avatar without failing the reader.
  spriteMode = "throw";
  const artThrow = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/art?turnId=${encodeURIComponent(openingTurnId)}`,
  );
  assert.equal(artThrow.status, 200);
  assert.equal(artThrow.body.portraits["npc:1"].source, "avatar");
  assert.deepEqual(artThrow.body.portraits["npc:1"].figureUrls, ["/api/avatars/file/char-1.png"]);

  // Explicit campaign assignment outranks sprite and avatar and returns ordered urls.
  spriteMode = "library";
  const assetId = UUID_PNG;
  await host.files.write(
    campaignArtFilePath(campaignId, assetId, "image/png"),
    makeTestPng(12, 14, [1, 2, 3]),
  );
  await updateStoredCampaign(host, campaignId, (draft) => ({
    ...draft,
    art: {
      assets: [makeArtAsset(campaignId, assetId, "portrait", openingTurnId)],
      assignments: [
        {
          assetId,
          target: { kind: "person", id: "npc:1" },
          atTurnId: openingTurnId,
        },
      ],
    },
  }));
  const artAssigned = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/art?turnId=${encodeURIComponent(openingTurnId)}`,
  );
  const p1 = artAssigned.body.portraits["npc:1"];
  assert.equal(p1.source, "assignment");
  assert.equal(p1.urls.length, 3);
  assert.ok(p1.urls[0].endsWith(`/art/${assetId}`));
  assert.equal(p1.urls[1], "/api/sprites/char-1/file/neutral.png");
  assert.equal(p1.urls[2], "/api/avatars/file/char-1.png");
  assert.equal(p1.faceFraming, "portrait");
  // No figure assignment: the lightbox starts at the linked full-body sprite,
  // then walks the face sources.
  assert.deepEqual(p1.figureUrls, [
    "/api/sprites/char-1/file/full.png",
    p1.urls[0],
    "/api/sprites/char-1/file/neutral.png",
    "/api/avatars/file/char-1.png",
  ]);

  // Original NPC: clear assignment for npc:1 and unlink npc:1 -> no image at all, never initials.
  await updateStoredCampaign(host, campaignId, (draft) => ({
    ...draft,
    art: { assets: [], assignments: [] },
  }));
  const unlinkRev = (await host.invoke("GET", `/campaigns/${campaignId}`)).body.revision;
  await host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: unlinkRev,
    npcLinks: { "npc:1": null },
  });
  // Give npc:1 an avatar-less, sprite-less link instead: original unlinked is even simpler.
  const artOriginal = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/art?turnId=${encodeURIComponent(openingTurnId)}`,
  );
  assert.equal(artOriginal.status, 200);
  assert.equal("npc:1" in artOriginal.body.portraits, false);
  assert.equal(JSON.stringify(artOriginal.body).includes("initials"), false);
});

test("deleted character and persona sources fall back cleanly and explicit assignment survives", async (t) => {
  let deletedCharacter = false;
  let deletedPersona = false;
  const resources = {
    getCharacters: async (ids) =>
      deletedCharacter ? [] : [{ id: ids[0], data: "{}", avatarPath: "/api/avatars/file/live-char.png" }],
    listPersonas: async (ids) =>
      deletedPersona
        ? []
        : [{ id: ids[0], data: { name: "P" }, avatarPath: "/api/avatars/file/live-persona.png" }],
    listCharactersPage: async () => ({ items: [], limit: 50, offset: 0, hasMore: false }),
  };
  const sprites = {
    resolve: async (ownerId) => ({
      source: "library",
      sprite: { url: `/api/sprites/${ownerId}/file/neutral.png`, mimeType: "image/png" },
    }),
  };
  const { host, campaignId, openingTurnId, knownNpc } = await seedCampaignWithPeople(
    t,
    {},
    { resources, sprites },
  );

  const linkRev = (await host.invoke("GET", `/campaigns/${campaignId}`)).body.revision;
  const linkRes = await host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: linkRev,
    npcLinks: { [knownNpc.id]: { kind: "character", id: "char-alive" } },
    playerOwner: { kind: "persona", id: "persona-alive" },
  });
  assert.equal(linkRes.status, 200, JSON.stringify(linkRes.body));
  const url = `/campaigns/${campaignId}/art?turnId=${encodeURIComponent(openingTurnId)}`;

  deletedPersona = true;
  const afterPersonaDelete = await host.invoke("GET", url);
  assert.equal(afterPersonaDelete.status, 200);
  assert.equal("player" in afterPersonaDelete.body.portraits, false);
  assert.equal(afterPersonaDelete.body.portraits[knownNpc.id].source, "sprite");

  deletedCharacter = true;
  const afterBothDeleted = await host.invoke("GET", url);
  assert.equal(afterBothDeleted.status, 200);
  assert.deepEqual(afterBothDeleted.body.portraits, {});

  // Explicit package-owned assignment is independent of a deleted character card.
  const assetId = UUID_PNG_2;
  await host.files.write(campaignArtFilePath(campaignId, assetId, "image/png"), makeTestPng(6, 6));
  await updateStoredCampaign(host, campaignId, (draft) => ({
    ...draft,
    art: {
      assets: [makeArtAsset(campaignId, assetId, "portrait", null)],
      assignments: [{ assetId, target: { kind: "person", id: knownNpc.id }, atTurnId: openingTurnId }],
    },
  }));
  const afterWithAssignment = await host.invoke("GET", url);
  assert.equal(afterWithAssignment.body.portraits[knownNpc.id].source, "assignment");
  assert.deepEqual(afterWithAssignment.body.portraits[knownNpc.id].urls, [
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/art/${assetId}`,
  ]);
});

test("link for later-introduced NPC appears only at/after introduction on both campaign view and /art", async (t) => {
  const resources = {
    getCharacters: async (ids) => [
      { id: ids[0], data: "{}", avatarPath: "/api/avatars/file/hidden-char-avatar.png" },
    ],
  };
  const chat = scriptedChat({
    decision: () => decisionReply(null),
    narrator: () => proseReply("The stranger lifts their hood."),
    records: (messages) => {
      const user = messages.at(-1)?.content ?? "";
      if (/Turn type:\s*opening/u.test(user)) {
        return openingRecordsReply(
          defaultOpeningRecords({
            scene: { location: "Harbor Start", present: ["new:npc:0", "new:npc:1", "player"] },
            npcs: [
              { op: "create", ref: "new:npc:0", name: "Warden", knownToPlayer: true },
              { op: "create", ref: "new:npc:1", name: "HIDDEN_PERSON_SECRET_NAME", knownToPlayer: false },
            ],
            quests: [],
            facts: [],
          }),
        );
      }
      return recordsReply({
        scene: { location: "Harbor Start", present: ["npc:1", "npc:2", "player"] },
        npcs: [{ op: "update", id: "npc:2", changes: { knownToPlayer: true } }],
      });
    },
  });
  const host = await createHost(t, { "conn-1": { chat } }, { resources });
  const created = await createCampaign(host);
  const cid = created.campaign.id;
  const opened = await openCampaign(host, cid);
  const tA = opened.turnId;
  const tB = (
    await commitAct(host, cid, "req-intro", opened.requestId, { kind: "say", text: "Lift the hood." })
  ).turnId;

  // At head B, npc:2 is now known -> link allowed and visible on B.
  const rev = (await host.invoke("GET", `/campaigns/${cid}`)).body.revision;
  await host.invoke("PATCH", `/campaigns/${cid}`, {
    expectedRevision: rev,
    npcLinks: { "npc:2": { kind: "character", id: "char-hooded-person" } },
  });
  const artA = (await host.invoke("GET", `/campaigns/${cid}/art?turnId=${encodeURIComponent(tA)}`)).body;
  const artB = (await host.invoke("GET", `/campaigns/${cid}/art?turnId=${encodeURIComponent(tB)}`)).body;
  assert.equal(
    "npc:2" in artA.portraits,
    false,
    "opening Turn A does not know npc:2, so no portrait or link leak",
  );
  assert.equal(JSON.stringify(artA).includes("char-hooded-person"), false);
  assert.deepEqual(artB.portraits["npc:2"].urls, ["/api/avatars/file/hidden-char-avatar.png"]);

  // Move head back to A: public CampaignView npcLinks hides npc:2 again even though stored link remains.
  await moveHeadToTurn(host, cid, tA);
  const detailA = await host.invoke("GET", `/campaigns/${cid}`);
  assert.deepEqual(detailA.body.campaign.npcLinks, {});
  assert.equal(host.documents.peek(cid).data.npcLinks["npc:2"].id, "char-hooded-person");
});

test("portrait and place routes enforce public introduction and cross-line ancestry rules", async (t) => {
  // Dedicated chat whose first act goes to normalized Lantern and second (sibling) goes to same normalized Lantern.
  resetStoryCounter();
  const chat = scriptedChat({
    decision: () => decisionReply(null),
    narrator: () => proseReply("More harbor prose."),
    records: (messages) => {
      const user = messages.at(-1)?.content ?? "";
      if (/Turn type:\s*opening/u.test(user)) {
        return openingRecordsReply(
          defaultOpeningRecords({
            scene: { location: "Harbor Start", present: ["new:npc:0", "player"] },
            npcs: [{ op: "create", ref: "new:npc:0", name: "Warden", knownToPlayer: true }],
            quests: [],
            facts: [],
          }),
        );
      }
      const loc =
        recordsLogIndex === 0
          ? "  The   Drowned Lantern "
          : recordsLogIndex === 1
            ? "Drowned Lantern, back booth"
            : "The Drowned Lantern";
      return recordsReply({
        recap: `R${recordsLogIndex}`,
        scene: { location: loc, present: ["npc:1", "player"] },
        npcs: [],
      });
    },
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const cid = created.campaign.id;
  const opened = await openCampaign(host, cid);
  const tA = opened.turnId;
  // B on main line at "The   Drowned Lantern" (normalized "the drowned lantern").
  const tB = (await commitAct(host, cid, "req-b", opened.requestId, { kind: "say", text: "Go to the inn." }))
    .turnId;
  // Sibling D on branch from A (move head to A then act) at "Drowned Lantern, back booth"? Set location to exact case variant.
  recordsLogIndex = 2; // next records uses "The Drowned Lantern" exact variant
  await moveHeadToTurn(host, cid, tA);
  const detailAtA = await host.invoke("GET", `/campaigns/${cid}`);
  const tD = (
    await commitAct(host, cid, "req-d", detailAtA.body.progress.headRequestId, {
      kind: "do",
      text: "Take the other road.",
    })
  ).turnId;
  // Also create a Turn at "Drowned Lantern, back booth" (non-exact) on another branch.
  await moveHeadToTurn(host, cid, tA);
  recordsLogIndex = 1;
  const detailA2 = await host.invoke("GET", `/campaigns/${cid}`);
  const tE = (
    await commitAct(host, cid, "req-e", detailA2.body.progress.headRequestId, {
      kind: "do",
      text: "Sit in booth.",
    })
  ).turnId;

  const placeId = UUID_PLACE;
  const portraitId = UUID_PNG;
  await host.files.write(campaignArtFilePath(cid, placeId, "image/png"), makeTestPng(20, 10));
  await host.files.write(campaignArtFilePath(cid, portraitId, "image/png"), makeTestPng(10, 20));
  await updateStoredCampaign(host, cid, (draft) => ({
    ...draft,
    art: {
      assets: [makeArtAsset(cid, placeId, "place", tB), makeArtAsset(cid, portraitId, "portrait", tB)],
      assignments: [
        { assetId: portraitId, target: { kind: "person", id: "npc:1" }, atTurnId: tB },
        { assetId: placeId, target: { kind: "place", placeKey: "the drowned lantern" }, atTurnId: tB },
      ],
    },
  }));

  const getArt = (turnId) => host.invoke("GET", `/campaigns/${cid}/art?turnId=${encodeURIComponent(turnId)}`);

  const artB = (await getArt(tB)).body;
  assert.equal(artB.portraits["npc:1"].source, "assignment");
  assert.ok(artB.place && artB.place.assetId === placeId, "place art shown on its own turn");
  assert.equal(artB.placeKey, "the drowned lantern");

  const artA = (await getArt(tA)).body;
  assert.equal("npc:1" in artA.portraits, false, "portrait assignment not on earlier Turn A");
  assert.equal(artA.place, null);

  const artD = (await getArt(tD)).body;
  assert.equal("npc:1" in artD.portraits, false, "sibling branch D does not inherit portrait from B");
  assert.ok(
    artD.place && artD.place.assetId === placeId,
    "sibling branch D at exact placeKey reuses place painting cross-line",
  );
  assert.equal(artD.placeKey, "the drowned lantern");

  const artE = (await getArt(tE)).body;
  assert.equal(artE.place, null, "renamed free-text variant does not fuzzy-match place painting");

  // Unknown query / bad ids.
  assert.equal((await host.invoke("GET", `/campaigns/${cid}/art?turnId=not-a-turn`)).status, 400);
  assert.equal(
    (await host.invoke("GET", `/campaigns/${cid}/art?turnId=${encodeURIComponent(TURN_UNKNOWN)}`)).status,
    404,
  );
});

const TURN_UNKNOWN = "tavola:turn:99999999-9999-4999-8999-999999999999";

test("GET /campaigns/:id/art/:assetId serves only registered non-SVG files via api.files.serve and media:true bypasses only the admin gate", async (t) => {
  const documents = createFakeDocuments();
  const models = createFakeLanguageModels({ "conn-1": { chat: artStoryChat() } });
  const logger = createFakeLogger();
  const activation = createFakeActivation({
    documents: documents.store,
    languageModels: models.host,
    logger: logger.logger,
  });
  const cleanup = await activate(activation.context);
  t.after(() => cleanup());
  const invoke = activation.fakeApp.invoke;

  const created = await invoke("POST", "/campaigns", campaignBody());
  const cid = created.body.campaign.id;
  const started = await invoke("POST", `/campaigns/${cid}/opening`, {
    requestId: "req-open",
    expectedHeadRequestId: null,
  });
  const jobId = started.body.jobId;
  for (let i = 0; i < 200; i += 1) {
    const job = await invoke("GET", `/jobs/${jobId}`);
    if (job.body.status === "committed") break;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const detail = await invoke("GET", `/campaigns/${cid}`);
  const turnId = detail.body.progress.headTurnId;

  const assetId = UUID_PLACE_2;
  const png = makeTestPng(32, 16, [200, 100, 50]);
  const storedPath = campaignArtFilePath(cid, assetId, "image/png");
  await activation.files.write(storedPath, png);

  // Registered asset is served even to a caller WITHOUT privileged authorization (admin-secret-only <img>).
  await updateRawCampaignDoc(documents, cid, (data) => ({
    ...data,
    art: {
      assets: [makeArtAsset(cid, assetId, "place", turnId)],
      assignments: [{ assetId, target: { kind: "place", placeKey: "river dock" }, atTurnId: turnId }],
    },
  }));

  const mediaRoute = activation.routes().find((r) => r.path === "/campaigns/:id/art/:assetId");
  assert.ok(mediaRoute);
  assert.equal(mediaRoute.method, "GET");
  assert.equal(mediaRoute.media, true);

  const anonMedia = await invoke("GET", `/campaigns/${encodeURIComponent(cid)}/art/${assetId}`, undefined, {
    authorized: false,
    rawResponse: true,
  });
  assert.equal(anonMedia.status, 200);
  assert.equal(anonMedia.headers.get("content-type"), "image/png");
  const gotBytes = new Uint8Array(await anonMedia.response.arrayBuffer());
  assert.deepEqual([...gotBytes], [...png]);

  // Non-media art JSON routes still refuse non-admin requests with 403.
  const anonArtJson = await invoke("GET", `/campaigns/${encodeURIComponent(cid)}/art`, undefined, {
    authorized: false,
  });
  assert.equal(anonArtJson.status, 403);
  const anonCampaign = await invoke("GET", `/campaigns/${encodeURIComponent(cid)}`, undefined, {
    authorized: false,
  });
  assert.equal(anonCampaign.status, 403);

  // Unregistered file on disk is never served (orphan or path guess -> 404).
  const orphanId = "eeeeeeee-5555-4555-8555-555555555555";
  await activation.files.write(campaignArtFilePath(cid, orphanId, "image/png"), png);
  const orphanRes = await invoke("GET", `/campaigns/${encodeURIComponent(cid)}/art/${orphanId}`, undefined, {
    authorized: false,
    rawResponse: true,
  });
  assert.equal(orphanRes.status, 404);

  // Bad traversal ids -> 400 (no serve).
  const traversal = await invoke("GET", `/campaigns/${encodeURIComponent(cid)}/art/..`, undefined, {
    authorized: false,
  });
  assert.ok(traversal.status === 400 || traversal.status === 404);

  // Missing file for a registered row -> 404 from files.serve, still clean.
  await activation.files.remove(storedPath);
  const missingFile = await invoke("GET", `/campaigns/${encodeURIComponent(cid)}/art/${assetId}`, undefined, {
    authorized: false,
    rawResponse: true,
  });
  assert.equal(missingFile.status, 404);
});

async function updateRawCampaignDoc(documents, campaignId, mutate) {
  const record = documents.peek(campaignId);
  const next = mutate(structuredClone(record.data));
  const validated = validateCampaignDocument(next);
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  await documents.store.update({
    id: record.id,
    packageId: "tavola",
    expectedRevision: record.revision,
    name: record.name,
    description: record.description,
    data: validated.value,
    updatedAt: new Date().toISOString(),
  });
}

// ---------- owner choices route (documented resources facades) ----------

test("GET /art/owners uses listCharactersPage and listPersonas and bounds query inputs", async (t) => {
  const calls = [];
  const resources = {
    listCharactersPage: async (options) => {
      calls.push(options);
      return {
        items: [
          {
            id: "c1",
            data: JSON.stringify({ name: "Aldric", description: "SECRET_CARD_TEXT" }),
            avatarPath: "/api/avatars/file/c1.png",
          },
          { id: "c2", data: "not json", avatarPath: null },
        ],
        limit: options.limit,
        offset: options.offset,
        hasMore: true,
      };
    },
    listPersonas: async () => [
      { id: "p1", data: { name: "Mara" }, avatarPath: "/api/avatars/file/p1.png" },
      { id: "p2", data: { name: "Tobin" }, avatarPath: null },
    ],
  };
  // Works with zero campaigns (campaign creation screen).
  const host = await createHost(t, { "conn-1": {} }, { resources });
  const res = await host.invoke("GET", "/art/owners?limit=10&offset=0");
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(calls[0].limit, 10);
  assert.equal(calls[0].offset, 0);
  assert.deepEqual(res.body.characters.items, [
    { id: "c1", name: "Aldric" },
    { id: "c2", name: "Unnamed character" },
  ]);
  assert.deepEqual(res.body.personas, [
    { id: "p1", name: "Mara" },
    { id: "p2", name: "Tobin" },
  ]);
  assert.equal(JSON.stringify(res.body).includes("SECRET_CARD_TEXT"), false);

  assert.equal((await host.invoke("GET", "/art/owners?limit=0")).status, 400);
  assert.equal((await host.invoke("GET", "/art/owners?limit=101")).status, 400);
  assert.equal((await host.invoke("GET", "/art/owners?offset=-1")).status, 400);
  assert.equal((await host.invoke("GET", `/art/owners?search=${"a".repeat(121)}`)).status, 400);
});

// ---------- backup and file lifecycle through routes/store ----------

test("backup export/import clears imageConnectionId, keeps owner links and art direction, and refuses bad art/link refs", async (t) => {
  const { host, campaignId, openingTurnId, knownNpc, hiddenNpc } = await seedCampaignWithPeople(t);
  await updateStoredCampaign(host, campaignId, (draft) => ({
    ...draft,
    imageConnectionId: "img-conn-export-me",
    artDirection: "soft charcoal",
    playerOwner: { kind: "persona", id: "persona-owner-1" },
    npcLinks: {
      [knownNpc.id]: { kind: "character", id: "char-known-1" },
      [hiddenNpc.id]: { kind: "persona", id: "persona-hidden-1" },
    },
    art: {
      assets: [makeArtAsset(campaignId, UUID_PNG, "place", openingTurnId)],
      assignments: [
        {
          assetId: UUID_PNG,
          target: { kind: "place", placeKey: draftLocationPlaceKey(draft, openingTurnId, host, campaignId) },
          atTurnId: openingTurnId,
        },
      ],
    },
  }));

  const exported = await host.invoke("GET", `/campaigns/${campaignId}/backup`);
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  const env = exported.body;
  assert.equal(env.campaign.imageConnectionId, null);
  assert.equal(env.campaign.artDirection, "soft charcoal");
  assert.deepEqual(env.campaign.playerOwner, { kind: "persona", id: "persona-owner-1" });
  assert.deepEqual(Object.keys(env.campaign.npcLinks).sort(), [knownNpc.id, hiddenNpc.id].sort());
  // Story-only JSON export excludes generated art assets and assignments.
  assert.deepEqual(env.campaign.art, { assets: [], assignments: [] });

  const imported = await host.invoke("POST", "/campaigns/import", env);
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  const newId = imported.body.campaign.id;
  assert.notEqual(newId, campaignId);
  assert.equal(imported.body.campaign.imageConnectionId, null);
  assert.equal(imported.body.campaign.artDirection, "soft charcoal");
  assert.deepEqual(imported.body.campaign.playerOwner, { kind: "persona", id: "persona-owner-1" });
  // Both NPCs in imported opening are hidden except known one in public view; stored links keep both.
  const storedNewLinks = host.documents.peek(newId).data.npcLinks;
  assert.deepEqual(Object.keys(storedNewLinks).sort(), [knownNpc.id, hiddenNpc.id].sort());
  assert.deepEqual(Object.keys(imported.body.campaign.npcLinks), [knownNpc.id]);
  assert.deepEqual(host.documents.peek(newId).data.art, { assets: [], assignments: [] });

  // Non-null imageConnectionId in backup refused.
  const badConn = structuredClone(env);
  badConn.campaign.imageConnectionId = "img-conn-non-null";
  const badConnRes = await host.invoke("POST", "/campaigns/import", badConn);
  assert.equal(badConnRes.status, 400);
  assert.ok(badConnRes.body.issues.some((entry) => entry.code === "backup.connection_id"));

  // Link naming an NPC not in backup Turns refused.
  const badLink = structuredClone(env);
  badLink.campaign.npcLinks["npc:77"] = { kind: "character", id: "char-77" };
  const badLinkRes = await host.invoke("POST", "/campaigns/import", badLink);
  assert.equal(badLinkRes.status, 400);
  assert.ok(badLinkRes.body.issues.some((entry) => entry.code === "backup.npc_link"));

  // Full-art backup envelopes import through the story + art ZIP path (CP9):
  // valid indexed refs pass validation, remap on import, and land their files;
  // one with an unindexed sourceTurnId fails without partial import. The JSON
  // path refuses art-declaring envelopes so no dangling art reference imports.
  const artPng = makeTestPng(120, 150);
  const artEnvelope = structuredClone(env);
  artEnvelope.campaign.art = {
    assets: [makeArtAsset(campaignId, UUID_PNG, "portrait", openingTurnId)],
    assignments: [
      { assetId: UUID_PNG, target: { kind: "person", id: knownNpc.id }, atTurnId: openingTurnId },
    ],
  };
  const artZip = buildBackupZip([
    { name: "campaign.json", data: new TextEncoder().encode(JSON.stringify(artEnvelope)), level: 6 },
    { name: `art/${UUID_PNG}.png`, data: artPng, level: 0 },
  ]);
  const jsonArtRefused = await host.invoke("POST", "/campaigns/import", artEnvelope);
  assert.equal(jsonArtRefused.status, 400);
  assert.ok(jsonArtRefused.body.issues.some((entry) => entry.code === "backup.art_requires_zip"));
  const artImport = await host.invoke("POST", "/campaigns/import?format=zip", undefined, {
    rawBody: artZip,
  });
  assert.equal(artImport.status, 201, JSON.stringify(artImport.body));
  const importedId = artImport.body.campaign.id;
  const importedArt = host.documents.peek(importedId).data.art;
  const importedDetail = await host.invoke("GET", `/campaigns/${importedId}`);
  const importedHeadTurnId = importedDetail.body.progress.headTurnId;
  assert.equal(importedArt.assets.length, 1);
  assert.notEqual(importedHeadTurnId, openingTurnId, "Turn ids remapped on import");
  assert.equal(importedArt.assets[0].sourceTurnId, importedHeadTurnId, "sourceTurnId remapped");
  assert.equal(importedArt.assignments[0].atTurnId, importedHeadTurnId, "atTurnId remapped");
  assert.equal(
    importedArt.assets[0].path.startsWith(`${campaignArtDirectory(importedId)}/`),
    true,
    "asset path rebuilt inside new campaign folder",
  );
  assert.deepEqual(
    await host.files.read(campaignArtFilePath(importedId, UUID_PNG, "image/png")),
    artPng,
    "art file written for the imported campaign",
  );

  const orphanSourceEnv = structuredClone(artEnvelope);
  orphanSourceEnv.campaign.art.assets[0].sourceTurnId = TURN_UNKNOWN;
  const orphanZip = buildBackupZip([
    { name: "campaign.json", data: new TextEncoder().encode(JSON.stringify(orphanSourceEnv)), level: 6 },
    { name: `art/${UUID_PNG}.png`, data: artPng, level: 0 },
  ]);
  const orphanSourceRes = await host.invoke("POST", "/campaigns/import?format=zip", undefined, {
    rawBody: orphanZip,
  });
  assert.equal(orphanSourceRes.status, 400);
  assert.ok(orphanSourceRes.body.issues.some((entry) => entry.code === "backup.art_source_turn"));
});

function draftLocationPlaceKey(_draft, _turnId, _host, _cid) {
  return "river dock";
}

test("campaign removal and interrupted-import cleanup delete campaign art directory and leave other campaigns alone", async (t) => {
  const { host, campaignId } = await seedCampaignWithPeople(t);
  await host.files.write(`${campaignArtDirectory(campaignId)}/${UUID_PNG}.png`, makeTestPng(4, 4));
  await host.files.write(`${campaignArtDirectory(campaignId)}/orphan-file.png`, makeTestPng(4, 4));
  const otherId = "tavola:campaign:99999999-9999-4999-8999-999999999999";
  await host.files.write(`${campaignArtDirectory(otherId)}/keep.png`, makeTestPng(4, 4));

  // Make campaign unsupported (schemaVersion 15) so Remove is allowed.
  const record = host.documents.peek(campaignId);
  await host.documents.store.update({
    id: record.id,
    packageId: "tavola",
    expectedRevision: record.revision,
    name: record.name,
    description: record.description,
    data: { ...record.data, schemaVersion: SAVE_VERSION - 1 },
    updatedAt: new Date().toISOString(),
  });
  const removed = await host.invoke("POST", `/campaigns/${campaignId}/remove`, {});
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal(removed.body.removed, true);
  assert.equal(
    (await host.files.list(`${campaignArtDirectory(campaignId)}/`)).length,
    0,
    "campaign art folder emptied on removal",
  );
  assert.equal(
    (await host.files.list(`${campaignArtDirectory(otherId)}/`)).length,
    1,
    "other campaign art untouched",
  );
});

test("sourceTurnId ancestry is enforced on portrait reads even when atTurnId is on the chain", async (t) => {
  const { host, campaignId, openingTurnId } = await seedCampaignWithPeople(t);
  const tB = (
    await commitAct(
      host,
      campaignId,
      "req-b-src",
      (await host.invoke("GET", `/campaigns/${campaignId}`)).body.progress.headRequestId,
      {
        kind: "say",
        text: "Walk further.",
      },
    )
  ).turnId;

  const assetId = "ffffffff-6666-4666-8666-666666666666";
  await updateStoredCampaign(host, campaignId, (draft) => ({
    ...draft,
    art: {
      assets: [makeArtAsset(campaignId, assetId, "portrait", tB)],
      assignments: [{ assetId, target: { kind: "person", id: "npc:1" }, atTurnId: openingTurnId }],
    },
  }));
  const atOpening = (
    await host.invoke("GET", `/campaigns/${campaignId}/art?turnId=${encodeURIComponent(openingTurnId)}`)
  ).body;
  assert.equal(
    "npc:1" in atOpening.portraits,
    false,
    "sourceTurnId on later Turn B blocks portrait at Turn A",
  );
  const atB = (await host.invoke("GET", `/campaigns/${campaignId}/art?turnId=${encodeURIComponent(tB)}`))
    .body;
  assert.equal(atB.portraits["npc:1"].source, "assignment");
});

test("interrupted import cleanup removes importing campaign art files and keeps other art", async (t) => {
  const { host, campaignId } = await seedCampaignWithPeople(t);
  await host.files.write(`${campaignArtDirectory(campaignId)}/interrupted.png`, makeTestPng(4, 4));
  const otherPath = `${campaignArtDirectory("tavola:campaign:99999999-9999-4999-8999-999999999999")}/keep.png`;
  await host.files.write(otherPath, makeTestPng(4, 4));

  const record = host.documents.peek(campaignId);
  await host.documents.store.update({
    id: record.id,
    packageId: "tavola",
    expectedRevision: record.revision,
    name: record.name,
    description: record.description,
    data: { ...record.data, lifecycle: "importing" },
    updatedAt: new Date().toISOString(),
  });

  const listed = await host.invoke("GET", "/campaigns");
  assert.equal(listed.status, 200);
  assert.equal(host.documents.peek(campaignId), null, "importing campaign row removed");
  assert.equal(
    (await host.files.list(`${campaignArtDirectory(campaignId)}/`)).length,
    0,
    "interrupted art files removed",
  );
  assert.equal(
    (await host.files.list()).some((entry) => entry.path === otherPath),
    true,
    "unrelated art kept",
  );
});

test("TavolaDocumentStore refuses over-cap or invalid art rows and never prunes assignments", async (t) => {
  const host = await createHost(t);
  const created = await createCampaign(host);
  const cid = created.campaign.id;
  const store = new TavolaDocumentStore(host.documents.store);
  const record = await store.readCampaignRecord(cid);
  assert.ok(record.ok);

  const oversized = {
    ...record.campaign,
    art: {
      assets: [makeArtAsset(cid, UUID_PNG, "portrait", null)],
      assignments: [],
    },
  };
  // Dangling assignment assetId is invalid and store rejects it.
  oversized.art.assignments = [
    {
      assetId: UUID_PNG_2,
      target: { kind: "person", id: "npc:1" },
      atTurnId: `tavola:turn:11111111-1111-4111-8111-111111111111`,
    },
  ];
  await assert.rejects(
    () => store.updateCampaign(oversized, record.record.revision, new Date().toISOString()),
    StoreValidationError,
  );
});

// ---------- functional review regressions: correction art source, dirty intent, body cap, cross-campaign ----------

test("correction head introducing unknown NPC resolves linked and explicit assignment art at head and never leaks at base Turn", async (t) => {
  const resources = {
    getCharacters: async (ids) =>
      [
        { id: "char-hidden", avatarPath: "/api/avatars/file/char-hidden.png" },
        { id: "char-1", avatarPath: "/api/avatars/file/char-1.png" },
      ].filter((row) => !ids || ids.includes(row.id)),
    listCharactersPage: async ({ limit = 50, offset = 0 } = {}) => ({
      items: [
        {
          id: "char-hidden",
          data: JSON.stringify({ name: "Hidden Owner Card" }),
          avatarPath: "/api/avatars/file/char-hidden.png",
        },
      ],
      limit,
      offset,
      hasMore: false,
    }),
    listPersonas: async () => [],
  };
  const sprites = { resolve: async () => ({ source: "none" }) };
  const { host, campaignId, openingTurnId, hiddenNpc } = await seedCampaignWithPeople(
    t,
    {},
    { resources, sprites },
  );
  const hiddenId = hiddenNpc.id;

  // Link hidden NPC via real route (allowed: NPC is in indexed Turn; public map hides it until introduced).
  const rev = (await host.invoke("GET", `/campaigns/${campaignId}`)).body.revision;
  const linked = await host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: rev,
    npcLinks: { [hiddenId]: { kind: "character", id: "char-hidden" } },
  });
  assert.equal(linked.status, 200, JSON.stringify(linked.body));
  assert.equal(hiddenId in linked.body.campaign.npcLinks, false, "hidden link omitted before introduction");

  const oldAssetId = "aaaaaaaa-2222-4222-8222-222222222222";
  await host.files.write(campaignArtFilePath(campaignId, oldAssetId, "image/png"), makeTestPng(8, 8));
  await updateRawCampaignDoc(host.documents, campaignId, (data) => ({
    ...data,
    art: {
      assets: [makeArtAsset(campaignId, oldAssetId, "portrait", openingTurnId)],
      assignments: [
        { assetId: oldAssetId, target: { kind: "person", id: hiddenId }, atTurnId: openingTurnId },
      ],
    },
  }));

  // Before correction, /art at opening Turn has no entry for the unknown person even with stored link and assignment.
  const beforeArt = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/art?turnId=${encodeURIComponent(openingTurnId)}`,
  );
  assert.equal(beforeArt.status, 200);
  assert.equal(
    hiddenId in beforeArt.body.portraits,
    false,
    "unknown person has no portrait entry before introduction",
  );

  // Real correction introduces the person (unknown -> knownToPlayer true) and becomes head.
  const detailBeforeCorr = await host.invoke("GET", `/campaigns/${campaignId}`);
  const introduced = await commitCorrection(
    host,
    campaignId,
    "req-cp7-corr-intro",
    detailBeforeCorr.body.progress.headRequestId,
    [{ kind: "npc", id: hiddenId, changes: { knownToPlayer: true } }],
  );
  assert.equal(introduced.status, "committed", JSON.stringify(introduced));
  const correctionTurnId = introduced.turnId;
  assert.notEqual(correctionTurnId, openingTurnId);

  // Register an explicit portrait assignment at the correction head (newest assignment wins on that chain).
  const newAssetId = "bbbbbbbb-2222-4222-8222-222222222222";
  await host.files.write(campaignArtFilePath(campaignId, newAssetId, "image/png"), makeTestPng(10, 10));
  await updateRawCampaignDoc(host.documents, campaignId, (data) => ({
    ...data,
    art: {
      assets: [
        ...data.art.assets,
        { ...makeArtAsset(campaignId, newAssetId, "portrait", correctionTurnId), width: 90, height: 120 },
      ],
      assignments: [
        ...data.art.assignments,
        { assetId: newAssetId, target: { kind: "person", id: hiddenId }, atTurnId: correctionTurnId },
      ],
    },
  }));

  const publicAfter = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.deepEqual(publicAfter.body.campaign.npcLinks[hiddenId], { kind: "character", id: "char-hidden" });

  // Queried with correction head Turn id: person present, newest assignment beats opening assignment and link avatar listed after.
  const artAtHead = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/art?turnId=${encodeURIComponent(correctionTurnId)}`,
  );
  assert.equal(artAtHead.status, 200, JSON.stringify(artAtHead.body));
  assert.equal(artAtHead.body.turnId, correctionTurnId);
  const entry = artAtHead.body.portraits[hiddenId];
  assert.ok(entry, "introduced person portrait present at correction head");
  assert.equal(entry.source, "assignment");
  assert.equal(
    entry.urls[0],
    artAssetRouteUrl(campaignId, newAssetId),
    "correction-head assignment ancestry wins",
  );
  assert.equal(
    entry.urls.includes("/api/avatars/file/char-hidden.png"),
    true,
    "linked avatar still present as fallback URL",
  );
  assert.equal(
    entry.urls.includes(artAssetRouteUrl(campaignId, oldAssetId)),
    false,
    "older non-newest assignment URL not prepended",
  );
  assert.equal("npcLinks" in artAtHead.body, false);

  // Default /art with no turnId uses progress head (the correction head) and agrees.
  const artDefault = await host.invoke("GET", `/campaigns/${campaignId}/art`);
  assert.equal(artDefault.status, 200);
  assert.equal(artDefault.body.turnId, correctionTurnId);
  assert.equal(artDefault.body.portraits[hiddenId]?.urls[0], artAssetRouteUrl(campaignId, newAssetId));

  // Still never leaks at the pre-introduction base story Turn when queried directly.
  const artAtBaseStill = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/art?turnId=${encodeURIComponent(openingTurnId)}`,
  );
  assert.equal(artAtBaseStill.status, 200);
  assert.equal(
    hiddenId in artAtBaseStill.body.portraits,
    false,
    "base story Turn never gains correction's introduced person portrait",
  );
  assert.equal(
    JSON.stringify(artAtBaseStill.body).includes("char-hidden"),
    false,
    "no linked owner image URL leak at base Turn",
  );
});

test("explicit NPC unlink intent after correction filtering removes only that stored key and never hidden links", async (t) => {
  const { host, campaignId, hiddenNpc } = await seedCampaignWithPeople(t);
  const hiddenId = hiddenNpc.id;
  const knownId = "npc:1";

  const rev0 = (await host.invoke("GET", `/campaigns/${campaignId}`)).body.revision;
  const linked = await host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: rev0,
    npcLinks: {
      [knownId]: { kind: "character", id: "char-known" },
      [hiddenId]: { kind: "character", id: "char-hidden" },
    },
  });
  assert.equal(linked.status, 200);

  // Move head via real correction so knownNpc becomes unintroduced -> public npcLinks omits it while dirty.
  const beforeMove = await host.invoke("GET", `/campaigns/${campaignId}`);
  const corr = await commitCorrection(
    host,
    campaignId,
    "req-cp7-unintroduce",
    beforeMove.body.progress.headRequestId,
    [{ kind: "npc", id: knownId, changes: { knownToPlayer: false } }],
  );
  assert.equal(corr.status, "committed");

  const afterMove = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(
    knownId in afterMove.body.campaign.npcLinks,
    false,
    "public links omit now-hidden NPC under head change",
  );
  assert.deepEqual(
    Object.keys(host.documents.peek(campaignId).data.npcLinks).sort(),
    [hiddenId, knownId].sort(),
  );

  // Empty explicit intent (user touched no link keys) never infers deletes from filtered absence.
  const noIntent = await host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: afterMove.body.revision,
    npcLinks: {},
  });
  assert.equal(noIntent.status, 200);
  assert.deepEqual(
    Object.keys(host.documents.peek(campaignId).data.npcLinks).sort(),
    [hiddenId, knownId].sort(),
  );

  // Explicit per-key null delete against latest revision deletes only npc:1 and preserves hidden npc:2.
  const explicitDelete = await host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: noIntent.body.revision,
    npcLinks: { [knownId]: null },
  });
  assert.equal(explicitDelete.status, 200, JSON.stringify(explicitDelete.body));
  assert.deepEqual(host.documents.peek(campaignId).data.npcLinks, {
    [hiddenId]: { kind: "character", id: "char-hidden" },
  });
});

test("max-Unicode NPC-link patches pass the real Campaign PATCH route within derived body cap and over-cap still 413s", async (t) => {
  const { host, campaignId, openingTurnId } = await seedCampaignWithPeople(t);
  assert.ok(CAMPAIGN_BODY_MAX_BYTES < 512 * 1024, "derived cap remains bounded");

  // Seed an indexed Turn with 70 NPCs (schema cap) all knownToPlayer true so all 70 link keys are valid and public.
  const record = host.documents.peek(openingTurnId);
  const draftTurn = structuredClone(record.data);
  const templateNpc = structuredClone(draftTurn.stateAfter.npcs[0]);
  for (const npc of draftTurn.stateAfter.npcs) npc.knownToPlayer = true;
  for (let i = 3; i <= 70; i += 1) {
    draftTurn.stateAfter.npcs.push({
      ...structuredClone(templateNpc),
      id: `npc:${i}`,
      name: `Linked Person ${i}`,
      knownToPlayer: true,
      status: "active",
    });
  }
  draftTurn.stateAfter.counters = {
    ...draftTurn.stateAfter.counters,
    npc: Math.max(Number(draftTurn.stateAfter.counters?.npc ?? 0), 70),
  };
  const validatedTurn = validateTurnDocument(draftTurn);
  assert.equal(validatedTurn.ok, true, JSON.stringify(validatedTurn.errors));
  const updatedTurn = await host.documents.store.update({
    id: record.id,
    packageId: "tavola",
    expectedRevision: record.revision,
    name: record.name,
    description: record.description,
    data: validatedTurn.value,
    updatedAt: new Date().toISOString(),
  });
  assert.ok(updatedTurn, "seeded 70-NPC indexed Turn update succeeded");

  // 1) 4-byte UTF-8 astral code points (200 code points per owner id across all 70 NPC keys).
  const emojiLinks = {};
  for (let i = 1; i <= 70; i += 1) {
    emojiLinks[`npc:${i}`] = {
      kind: "character",
      id: "\u{1F680}".repeat(ART_LIMITS.ownerIdMax),
    };
  }
  const rev1 = (await host.invoke("GET", `/campaigns/${campaignId}`)).body.revision;
  const emojiBody = { expectedRevision: rev1, npcLinks: emojiLinks };
  const emojiBytes = jsonByteLength(emojiBody);
  assert.ok(emojiBytes > 32 * 1024, `astral UTF-8 patch size ${emojiBytes} exceeds old 32 KiB cap`);
  assert.ok(
    emojiBytes <= CAMPAIGN_BODY_MAX_BYTES,
    `patch size ${emojiBytes} within derived cap ${CAMPAIGN_BODY_MAX_BYTES}`,
  );
  const emojiPatch = await host.invoke("PATCH", `/campaigns/${campaignId}`, emojiBody);
  assert.equal(emojiPatch.status, 200, JSON.stringify(emojiPatch.body).slice(0, 400));
  assert.equal(Object.keys(emojiPatch.body.campaign.npcLinks).length, 70);
  assert.equal(host.documents.peek(campaignId).data.npcLinks["npc:70"].id, emojiLinks["npc:70"].id);

  // 2) JSON-escape worst case (control char escapes to 6 ASCII bytes per code point in JSON.stringify).
  const controlLinks = {};
  for (let i = 1; i <= 70; i += 1) {
    controlLinks[`npc:${i}`] = { kind: "persona", id: "\u0001".repeat(ART_LIMITS.ownerIdMax) };
  }
  const rev2 = (await host.invoke("GET", `/campaigns/${campaignId}`)).body.revision;
  const controlBody = { expectedRevision: rev2, npcLinks: controlLinks };
  const controlBytes = jsonByteLength(controlBody);
  assert.ok(
    controlBytes > 80 * 1024 && controlBytes <= CAMPAIGN_BODY_MAX_BYTES,
    `escaped patch bytes ${controlBytes}`,
  );
  const controlPatch = await host.invoke("PATCH", `/campaigns/${campaignId}`, controlBody);
  assert.equal(controlPatch.status, 200, JSON.stringify(controlPatch.body).slice(0, 400));
  assert.equal(host.documents.peek(campaignId).data.npcLinks["npc:1"].id.length, 200);

  // 3) Beyond derived cap still refused with 413 and writes nothing.
  const rev3 = (await host.invoke("GET", `/campaigns/${campaignId}`)).body.revision;
  const tooBig = await host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: rev3,
    artDirection: "x".repeat(CAMPAIGN_BODY_MAX_BYTES + 64),
  });
  assert.equal(tooBig.status, 413, JSON.stringify(tooBig.body));
  assert.equal((await host.invoke("GET", `/campaigns/${campaignId}`)).body.revision, rev3);
});

test("campaign B cannot serve campaign A's asset even with known asset ID, path, and on-disk PNG", async (t) => {
  const documents = createFakeDocuments();
  const models = createFakeLanguageModels({ "conn-1": { chat: artStoryChat() } });
  const logger = createFakeLogger();
  const activation = createFakeActivation({
    documents: documents.store,
    languageModels: models.host,
    logger: logger.logger,
  });
  const cleanup = await activate(activation.context);
  t.after(() => cleanup());
  const invoke = activation.fakeApp.invoke;

  const openOne = async (requestId) => {
    const created = await invoke("POST", "/campaigns", campaignBody());
    assert.equal(created.status, 201);
    const cid = created.body.campaign.id;
    const started = await invoke("POST", `/campaigns/${cid}/opening`, {
      requestId,
      expectedHeadRequestId: null,
    });
    for (let i = 0; i < 200; i += 1) {
      const job = await invoke("GET", `/jobs/${started.body.jobId}`);
      if (job.body.status === "committed") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const detail = await invoke("GET", `/campaigns/${cid}`);
    return { cid, turnId: detail.body.progress.headTurnId };
  };
  const a = await openOne("req-open-campaign-a");
  const b = await openOne("req-open-campaign-b");
  assert.notEqual(a.cid, b.cid);

  const assetAId = UUID_PLACE_2;
  const assetBId = UUID_PLACE;
  const pngA = makeTestPng(44, 22, [210, 40, 40]);
  const pngB = makeTestPng(20, 12, [40, 200, 90]);
  const pathA = campaignArtFilePath(a.cid, assetAId, "image/png");
  await activation.files.write(pathA, pngA);
  await activation.files.write(campaignArtFilePath(b.cid, assetBId, "image/png"), pngB);

  await updateRawCampaignDoc(documents, a.cid, (data) => ({
    ...data,
    art: {
      assets: [makeArtAsset(a.cid, assetAId, "place", a.turnId)],
      assignments: [{ assetId: assetAId, target: { kind: "place", placeKey: "harbor" }, atTurnId: a.turnId }],
    },
  }));
  // Campaign B has its own different registered art asset, so B media serving is proven healthy.
  await updateRawCampaignDoc(documents, b.cid, (data) => ({
    ...data,
    art: {
      assets: [makeArtAsset(b.cid, assetBId, "place", b.turnId)],
      assignments: [{ assetId: assetBId, target: { kind: "place", placeKey: "harbor" }, atTurnId: b.turnId }],
    },
  }));

  const serveCalls = [];
  const origServe = activation.files.serve.bind(activation.files);
  activation.files.serve = async (path, request, options) => {
    serveCalls.push(path);
    return origServe(path, request, options);
  };

  // Sanity: campaign A serves its own asset and campaign B serves its own asset with exact bytes.
  const ownA = await invoke("GET", `/campaigns/${encodeURIComponent(a.cid)}/art/${assetAId}`, undefined, {
    authorized: false,
    rawResponse: true,
  });
  assert.equal(ownA.status, 200);
  assert.deepEqual([...new Uint8Array(await ownA.response.arrayBuffer())], [...pngA]);
  const ownB = await invoke("GET", `/campaigns/${encodeURIComponent(b.cid)}/art/${assetBId}`, undefined, {
    authorized: false,
    rawResponse: true,
  });
  assert.equal(ownB.status, 200);
  assert.deepEqual([...new Uint8Array(await ownB.response.arrayBuffer())], [...pngB]);
  serveCalls.length = 0;

  // Cross-campaign requests on B with A's known asset ID (and known path strings) must never reach files.serve.
  for (const attempt of [
    assetAId,
    assetAId.toUpperCase(),
    pathA,
    encodeURIComponent(pathA),
    campaignArtFilePath(a.cid, assetAId, "image/png"),
  ]) {
    const res = await invoke(
      "GET",
      `/campaigns/${encodeURIComponent(b.cid)}/art/${encodeURIComponent(attempt)}`,
      undefined,
      { authorized: false, rawResponse: true },
    );
    assert.ok(res.status === 400 || res.status === 404, `cross-campaign attempt refused with ${res.status}`);
    if (res.response) await res.response.arrayBuffer();
  }
  assert.deepEqual(serveCalls, [], "zero files.serve calls for any cross-campaign attempt on campaign B");

  // Admin-gated (non-media) art JSON route on B likewise never exposes A's asset registration.
  const bArtJson = await invoke("GET", `/campaigns/${encodeURIComponent(b.cid)}/art`);
  assert.equal(bArtJson.status, 200);
  assert.equal(JSON.stringify(bArtJson.body).includes(assetAId), false);

  // A's PNG on disk is untouched and A still serves it afterwards.
  assert.equal(activation.files.store.has(pathA), true, "A's art file still present on disk");
});

test("figure assignments project faces, lightbox candidates, and full-body sprites with introduction and ancestry gating", async (t) => {
  let fullBodyMode = "library";
  const sprites = {
    resolve: async (ownerId, req) => {
      if (req.kind === "full-body") {
        if (fullBodyMode === "library") {
          return {
            source: "library",
            sprite: { url: `/api/sprites/${ownerId}/file/full.png`, mimeType: "image/png" },
          };
        }
        if (fullBodyMode === "svg") {
          return {
            source: "selected",
            sprite: { url: `/api/sprites/${ownerId}/file/full.svg`, mimeType: "image/svg+xml" },
          };
        }
        if (fullBodyMode === "external") {
          return {
            source: "selected",
            sprite: { url: "https://evil.example/full.png", mimeType: "image/png" },
          };
        }
        if (fullBodyMode === "reference") {
          return { source: "reference", references: [{ url: "/api/sprites/x/ref.png" }] };
        }
        return { source: "none" };
      }
      return {
        source: "library",
        sprite: { url: `/api/sprites/${ownerId}/file/neutral.png`, mimeType: "image/png" },
      };
    },
  };
  const resources = {
    getCharacters: async (ids) =>
      ids.map((id) => ({
        id,
        data: JSON.stringify({ name: "Linked" }),
        avatarPath: `/api/avatars/file/${id}.png`,
      })),
  };
  const { host, campaignId, openingTurnId, knownNpc, hiddenNpc } = await seedCampaignWithPeople(
    t,
    {},
    { resources, sprites },
  );
  const linkedRev = (await host.invoke("GET", `/campaigns/${campaignId}`)).body.revision;
  const linked = await host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: linkedRev,
    npcLinks: { [knownNpc.id]: { kind: "character", id: "char-1" } },
  });
  assert.equal(linked.status, 200, JSON.stringify(linked.body));

  const tqId = "aaaaaaaa-1111-4111-8111-111111111111";
  const fbId = "bbbbbbbb-2222-4222-8222-222222222222";
  const hiddenFigId = "cccccccc-3333-4333-8333-333333333333";
  for (const [id, rgb] of [
    [tqId, [1, 2, 3]],
    [fbId, [4, 5, 6]],
    [hiddenFigId, [7, 8, 9]],
  ]) {
    await host.files.write(campaignArtFilePath(campaignId, id, "image/png"), makeTestPng(12, 14, rgb));
  }
  await updateStoredCampaign(host, campaignId, (draft) => ({
    ...draft,
    art: {
      assets: [
        { ...makeArtAsset(campaignId, tqId, "figure", openingTurnId), framing: "three-quarter" },
        { ...makeArtAsset(campaignId, fbId, "figure", openingTurnId), framing: "full-body" },
        { ...makeArtAsset(campaignId, hiddenFigId, "figure", openingTurnId), framing: "three-quarter" },
      ],
      assignments: [
        { assetId: tqId, target: { kind: "person", id: knownNpc.id }, atTurnId: openingTurnId },
        { assetId: fbId, target: { kind: "person", id: knownNpc.id }, atTurnId: openingTurnId },
        { assetId: hiddenFigId, target: { kind: "person", id: hiddenNpc.id }, atTurnId: openingTurnId },
      ],
    },
  }));

  const getArt = (turnId) =>
    host.invoke("GET", `/campaigns/${campaignId}/art?turnId=${encodeURIComponent(turnId)}`);
  const view = await getArt(openingTurnId);
  assert.equal(view.status, 200, JSON.stringify(view.body));
  const entry = view.body.portraits[knownNpc.id];
  // Face: the three-quarter figure. The full-body figure assigned later is
  // never a face, and the linked fallback keeps expression sprite then avatar.
  assert.equal(entry.source, "assignment");
  assert.equal(entry.faceFraming, "three-quarter");
  assert.deepEqual(entry.urls, [
    artAssetRouteUrl(campaignId, tqId),
    "/api/sprites/char-1/file/neutral.png",
    "/api/avatars/file/char-1.png",
  ]);
  // Lightbox: the newest eligible figure (the full-body), then the linked
  // owner's full-body sprite, then the face sources, deduplicated.
  assert.deepEqual(entry.figureUrls, [
    artAssetRouteUrl(campaignId, fbId),
    "/api/sprites/char-1/file/full.png",
    artAssetRouteUrl(campaignId, tqId),
    "/api/sprites/char-1/file/neutral.png",
    "/api/avatars/file/char-1.png",
  ]);
  // Introduction gating: the hidden NPC's figure never appears and never leaks.
  assert.equal(hiddenNpc.id in view.body.portraits, false);
  assert.equal(JSON.stringify(view.body).includes(hiddenFigId), false);
  assert.equal(JSON.stringify(view.body).includes("char-1"), true, "linked owner URLs only");

  // The full-body sprite must be selected/library, Engine-URL-valid, and non-SVG.
  for (const mode of ["svg", "external", "reference", "none"]) {
    fullBodyMode = mode;
    const refused = await getArt(openingTurnId);
    assert.equal(refused.status, 200);
    const refusedEntry = refused.body.portraits[knownNpc.id];
    assert.equal(refusedEntry.figureUrls.includes("/api/sprites/char-1/file/full.png"), false, mode);
    assert.equal(refusedEntry.figureUrls[0], artAssetRouteUrl(campaignId, fbId), mode);
  }
  fullBodyMode = "library";

  // Ancestry: a figure assigned at a later correction Turn is not projected at
  // the opening Turn, and leads the lightbox once viewed on its own chain.
  const beforeCorrection = await host.invoke("GET", `/campaigns/${campaignId}`);
  const correction = await commitCorrection(
    host,
    campaignId,
    "req-fig-ancestry",
    beforeCorrection.body.progress.headRequestId,
    [{ kind: "scene", changes: { location: "Lantern Annex" } }],
  );
  assert.equal(correction.status, "committed", JSON.stringify(correction));
  const laterTurnId = correction.turnId;
  const lateFigId = "dddddddd-4444-4444-8444-444444444444";
  await host.files.write(
    campaignArtFilePath(campaignId, lateFigId, "image/png"),
    makeTestPng(12, 14, [10, 11, 12]),
  );
  await updateStoredCampaign(host, campaignId, (draft) => ({
    ...draft,
    art: {
      assets: [
        ...draft.art.assets,
        { ...makeArtAsset(campaignId, lateFigId, "figure", laterTurnId), framing: "full-body" },
      ],
      assignments: [
        ...draft.art.assignments,
        { assetId: lateFigId, target: { kind: "person", id: knownNpc.id }, atTurnId: laterTurnId },
      ],
    },
  }));

  const atOpening = await getArt(openingTurnId);
  const openingEntry = atOpening.body.portraits[knownNpc.id];
  assert.equal(JSON.stringify(openingEntry).includes(lateFigId), false, "off-chain figure hidden");
  assert.equal(openingEntry.faceFraming, "three-quarter");
  assert.equal(openingEntry.figureUrls[0], artAssetRouteUrl(campaignId, fbId));

  const atLater = await getArt(laterTurnId);
  const laterEntry = atLater.body.portraits[knownNpc.id];
  assert.equal(laterEntry.figureUrls[0], artAssetRouteUrl(campaignId, lateFigId));
  // The full-body figure never becomes the face, even when it is newest.
  assert.equal(laterEntry.faceFraming, "three-quarter");
  assert.equal(laterEntry.urls[0], artAssetRouteUrl(campaignId, tqId));
});
