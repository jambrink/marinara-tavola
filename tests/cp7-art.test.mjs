import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { SAVE_VERSION } from "../src/core/save-version.ts";
import {
  ART_ASSET_KINDS,
  ART_FRAMINGS,
  ART_LIMITS,
  ART_MIMES,
  ART_REQUEST_COST_COPY,
  artAssetRouteUrl,
  campaignArtDirectory,
  campaignArtFilePath,
  chainTurnIdsForTurn,
  checkArtAppendCapacity,
  cloneCampaignArt,
  eligiblePlaceAssignment,
  eligibleFaceAssignment,
  eligibleFigureAssignment,
  eligiblePortraitReference,
  emptyCampaignArt,
  isFaceAsset,
  isValidArtAssetId,
  isValidOwnerRef,
  knownNpcIdsIn,
  placeKeyForLocation,
  validateCampaignArt,
  validateNpcLinks,
} from "../src/core/art.ts";
import {
  applyCampaignPatch,
  campaignView,
  createCampaignDocument,
  validateCampaignCreateInput,
  validateCampaignDocument,
  validateCampaignPatchInput,
} from "../src/core/campaign.ts";
import { buildBackupEnvelope, remapBackup } from "../src/core/backup.ts";
import { createEmptyWorldSnapshot } from "../src/core/world.ts";
import { progressNodeFromTurn } from "../src/core/progress.ts";
import { canonicalJson } from "../src/core/canonical.ts";
import { isEngineImageUrl, serveArtAssetFile } from "../src/server/art.ts";
import { parseCampaignArtView, parseArtOwnersView } from "../src/client/api.ts";
import {
  artFetchTurnIds,
  focusLostAfterTriggerUnmount,
  lightboxStartingFailedUrls,
  nextAvailableImageUrl,
  normalizeImageCandidates,
  portraitTriggerTabIndex,
  recordFailedImageUrl,
} from "../src/client/art/image-candidates.ts";
import {
  speakerFacePersonId,
  speakerFaceQForParagraph,
  speakerFaceResolutionsByQuote,
} from "../src/client/art/speaker-face.ts";
import { publicSpeakerLabelText } from "../src/core/speaker-labels.ts";
import {
  aliasArtViewsToDisplayIds,
  artSourceTurnIdForRow,
  buildTurnArtPlan,
  correctionArtBindingFor,
  retryCancelledArtFetchIds,
} from "../src/client/art/turn-art-source.ts";
import { CAMPAIGN_BODY_MAX_BYTES } from "../src/server/service.ts";
import { jsonByteLength } from "../src/server/http.ts";
import {
  artFoundationFromCampaign,
  artFoundationOverLimit,
  buildArtCreateFields,
  buildArtSettingsPatch,
  buildArtSetupPatch,
  ownerChoiceOptions,
  ownerOptionValue,
  parseOwnerOptionValue,
  sameOwnerRef,
} from "../src/client/art/owner-draft.ts";
import {
  engineImageGateway,
  generateEngineImage,
  previewEngineImage,
} from "../src/client/art/engine-image.ts";
import { makeTestPng } from "../scripts/lib/png-fixture.mjs";
import { sha256 } from "./hash.mjs";

const NOW = "2026-12-27T00:00:00.000Z";
const CID = "tavola:campaign:00000000-0000-4000-8000-000000000001";
const SEED = "0123456789abcdef0123456789abcdef";
const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";
const UUID_C = "33333333-3333-4333-8333-333333333333";
const UUID_D = "44444444-4444-4444-8444-444444444444";
const TURN_A = `tavola:turn:${UUID_A}`;
const TURN_B = `tavola:turn:${UUID_B}`;
const TURN_C = `tavola:turn:${UUID_C}`;
const TURN_D = `tavola:turn:${UUID_D}`;
const ASSET_1 = "aaaaaaaa-1111-4111-8111-111111111111";
const ASSET_2 = "bbbbbbbb-2222-4222-8222-222222222222";

function baseCampaign(overrides = {}) {
  return {
    schemaVersion: SAVE_VERSION,
    id: CID,
    title: "Harbor Art",
    premise: "A harbor town with old secrets.",
    tone: "quiet",
    writingDirections: "",
    playerName: "Mara",
    playerDescription: "A pilot.",
    contentBoundaries: "",
    recordsConnectionId: null,
    planConnectionId: null,
    speakerConnectionId: null,
    openingPlan: "Start at the harbor.",
    storeRawModelOutput: true,
    traits: null,
    narratorConnectionId: null,
    seed: SEED,
    rulesVersion: SAVE_VERSION,
    lifecycle: "ready",
    savePoints: [],
    chapterSavePointSkips: [],
    pitchHistory: [],
    playerOwner: null,
    npcLinks: {},
    imageConnectionId: null,
    artDirection: "",
    art: emptyCampaignArt(),
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function asset(overrides = {}) {
  const mime = overrides.mime ?? "image/png";
  const id = overrides.id ?? ASSET_1;
  return {
    id,
    kind: "portrait",
    path: campaignArtFilePath(CID, id, mime),
    mime,
    width: 96,
    height: 120,
    sourceTurnId: TURN_A,
    ...overrides,
  };
}

function assignment(overrides = {}) {
  return {
    assetId: ASSET_1,
    target: { kind: "person", id: "npc:1" },
    atTurnId: TURN_A,
    ...overrides,
  };
}

// ---------- placeKey, limits, and validators ----------

test("placeKey normalizes NFC, case, and whitespace and bounds length; paths use only safe MIMEs", () => {
  assert.equal(placeKeyForLocation("  The   DROWNED\n\tLantern  "), "the drowned lantern");
  assert.equal(placeKeyForLocation("Caf\u0065\u0301  de la Paix"), placeKeyForLocation("CAFÉ DE LA PAIX"));
  assert.equal(placeKeyForLocation("Caf\u0065\u0301"), "café");
  assert.equal(placeKeyForLocation(42), "");
  assert.equal(placeKeyForLocation(null), "");
  const long = placeKeyForLocation("  a".repeat(600));
  assert.ok([...long].length <= ART_LIMITS.placeKeyMax);

  assert.deepEqual([...ART_MIMES], ["image/png", "image/jpeg", "image/webp"]);
  assert.deepEqual([...ART_ASSET_KINDS], ["portrait", "place", "figure"]);
  assert.ok(!ART_MIMES.includes("image/svg+xml"));
  assert.equal(artMimeExtCheck("image/png"), "png");
  assert.equal(artMimeExtCheck("image/jpeg"), "jpg");
  assert.equal(artMimeExtCheck("image/webp"), "webp");
  const cidFolder = CID.slice(CID.lastIndexOf(":") + 1);
  assert.equal(campaignArtDirectory(CID), `campaigns/${cidFolder}/art`);
  assert.equal(campaignArtFilePath(CID, ASSET_1, "image/jpeg"), `campaigns/${cidFolder}/art/${ASSET_1}.jpg`);
  for (const segment of campaignArtFilePath(CID, ASSET_1, "image/png").split("/")) {
    assert.match(segment, /^[^/\\:\0]+$/u);
    assert.notEqual(segment, ".");
    assert.notEqual(segment, "..");
  }
  assert.equal(
    artAssetRouteUrl(CID, ASSET_1),
    `/api/tavola/campaigns/${encodeURIComponent(CID)}/art/${ASSET_1}`,
  );
  assert.equal(isValidArtAssetId(ASSET_1), true);
  assert.equal(isValidArtAssetId("../evil"), false);
  assert.equal(isValidArtAssetId("npc:1"), false);
});

function artMimeExtCheck(mime) {
  const a = asset({ mime });
  return a.path.split(".").pop();
}

test("Campaign art foundation fields validate without migration and WorldNpc is untouched", () => {
  const created = createCampaignDocument({
    id: CID,
    data: {
      title: "Art test",
      premise: "Premise",
      tone: "Calm",
      writingDirections: "",
      playerName: "Mara",
      playerDescription: "Pilot",
      contentBoundaries: "",
      narratorConnectionId: null,
      playerOwner: { kind: "persona", id: "persona-1" },
      imageConnectionId: "img-conn-1",
      artDirection: "soft ink",
    },
    now: NOW,
    seed: SEED,
  });
  assert.equal(validateCampaignDocument(created).ok, true);
  assert.deepEqual(created.playerOwner, { kind: "persona", id: "persona-1" });
  assert.deepEqual(created.npcLinks, {});
  assert.equal(created.imageConnectionId, "img-conn-1");
  assert.equal(created.artDirection, "soft ink");
  assert.deepEqual(created.art, { assets: [], assignments: [] });

  // Every new field is required on stored v16 documents (no silent defaults on read).
  for (const key of ["playerOwner", "npcLinks", "imageConnectionId", "artDirection", "art"]) {
    const copy = { ...created };
    delete copy[key];
    const read = validateCampaignDocument(copy);
    assert.equal(read.ok, false, `${key} must be required`);
  }

  // Create input validation.
  assert.equal(
    validateCampaignCreateInput({
      title: "T",
      premise: "P",
      playerName: "M",
      playerDescription: "D",
      narratorConnectionId: null,
      imageConnectionId: "random",
    }).ok,
    false,
  );
  assert.equal(
    validateCampaignCreateInput({
      title: "T",
      premise: "P",
      playerName: "M",
      playerDescription: "D",
      narratorConnectionId: null,
      artDirection: "x".repeat(1001),
    }).ok,
    false,
  );
  assert.equal(
    validateCampaignCreateInput({
      title: "T",
      premise: "P",
      playerName: "M",
      playerDescription: "D",
      narratorConnectionId: null,
      playerOwner: { kind: "npc", id: "npc:1" },
    }).ok,
    false,
  );

  // Patch merge: npcLinks null removes one key and never clobbers other keys.
  const withLinks = {
    ...created,
    npcLinks: { "npc:1": { kind: "character", id: "c1" }, "npc:2": { kind: "character", id: "c2" } },
  };
  const patchInput = validateCampaignPatchInput({
    expectedRevision: 2,
    npcLinks: { "npc:1": null, "npc:3": { kind: "persona", id: "p3" } },
    imageConnectionId: null,
    artDirection: "charcoal",
  });
  assert.equal(patchInput.ok, true);
  const patched = applyCampaignPatch(withLinks, patchInput.value.changes, NOW);
  assert.deepEqual(patched.npcLinks, {
    "npc:2": { kind: "character", id: "c2" },
    "npc:3": { kind: "persona", id: "p3" },
  });
  assert.equal(patched.imageConnectionId, null);
  assert.equal(patched.artDirection, "charcoal");
  // Input links not mutated by patch merge.
  assert.equal(Object.keys(withLinks.npcLinks).length, 2);

  assert.equal(validateCampaignPatchInput({ expectedRevision: 1, npcLinks: { bad: null } }).ok, false);
  assert.equal(
    validateCampaignPatchInput({ expectedRevision: 1, npcLinks: { "npc:1": { kind: "character", id: "" } } })
      .ok,
    false,
  );
});

test("validateNpcLinks and isValidOwnerRef reject bad kinds, keys, prototypes, and count overflow", () => {
  assert.equal(isValidOwnerRef({ kind: "character", id: "c1" }), true);
  assert.equal(isValidOwnerRef({ kind: "persona", id: "p1", extra: 1 }), false);
  assert.equal(isValidOwnerRef({ kind: "worldnpc", id: "npc:1" }), false);
  assert.equal(isValidOwnerRef({ kind: "character", id: "   " }), false);
  assert.equal(isValidOwnerRef({ kind: "character", id: "x".repeat(201) }), false);

  const polluted = Object.create({ "npc:1": { kind: "character", id: "c1" } });
  polluted["npc:2"] = { kind: "character", id: "c2" };
  const errors = [];
  assert.equal(validateNpcLinks(polluted, "npcLinks", errors), false);

  const tooMany = {};
  for (let i = 1; i <= ART_LIMITS.npcLinksMax + 1; i += 1) {
    tooMany[`npc:${i}`] = { kind: "character", id: `c${i}` };
  }
  assert.equal(validateNpcLinks(tooMany, "npcLinks", []), false);
});

test("validateCampaignArt enforces canonical paths, MIME allow-list, no SVG, and kind/target matching", () => {
  const base = { assets: [asset()], assignments: [assignment()] };
  assert.equal(validateCampaignArt(base, CID, "art", []), true);

  // SVG and arbitrary paths refused.
  assert.equal(
    validateCampaignArt({ assets: [{ ...asset(), mime: "image/svg+xml" }], assignments: [] }, CID, "art", []),
    false,
  );
  assert.equal(
    validateCampaignArt(
      { assets: [{ ...asset(), path: `${campaignArtDirectory(CID)}/../../escape.png` }], assignments: [] },
      CID,
      "art",
      [],
    ),
    false,
  );
  assert.equal(
    validateCampaignArt(
      {
        assets: [
          {
            ...asset(),
            path: campaignArtFilePath(
              "tavola:campaign:99999999-9999-4999-8999-999999999999",
              ASSET_1,
              "image/png",
            ),
          },
        ],
        assignments: [],
      },
      CID,
      "art",
      [],
    ),
    false,
  );

  // Dangling asset reference.
  assert.equal(
    validateCampaignArt(
      { assets: [asset()], assignments: [assignment({ assetId: UUID_B })] },
      CID,
      "art",
      [],
    ),
    false,
  );

  // Target/asset kind mismatches (portrait never used as place, place never used as portrait).
  assert.equal(
    validateCampaignArt(
      {
        assets: [asset({ kind: "portrait" })],
        assignments: [assignment({ target: { kind: "place", placeKey: "the inn" } })],
      },
      CID,
      "art",
      [],
    ),
    false,
  );
  assert.equal(
    validateCampaignArt(
      {
        assets: [asset({ kind: "place" })],
        assignments: [assignment({ target: { kind: "person", id: "npc:1" } })],
      },
      CID,
      "art",
      [],
    ),
    false,
  );

  // Non-canonical placeKey and non-player/non-npc person target refused.
  assert.equal(
    validateCampaignArt(
      {
        assets: [asset({ kind: "place" })],
        assignments: [assignment({ target: { kind: "place", placeKey: "The  Inn" } })],
      },
      CID,
      "art",
      [],
    ),
    false,
  );
  assert.equal(
    validateCampaignArt(
      {
        assets: [asset()],
        assignments: [assignment({ target: { kind: "person", id: "char-library-id" } })],
      },
      CID,
      "art",
      [],
    ),
    false,
  );

  // Prompt/provider diagnostic keys refused (only planned fields stored).
  assert.equal(
    validateCampaignArt(
      {
        assets: [{ ...asset(), prompt: "secret prompt" }],
        assignments: [],
      },
      CID,
      "art",
      [],
    ),
    false,
  );

  // Canonical size budget enforced.
  const bigAssets = [];
  for (let i = 0; i < 2; i += 1) {
    const id = i === 0 ? ASSET_1 : ASSET_2;
    bigAssets.push(asset({ id, kind: "place" }));
  }
  const hugeAssignments = [];
  for (let i = 0; i < 450; i += 1) {
    hugeAssignments.push(
      assignment({
        assetId: i % 2 === 0 ? ASSET_1 : ASSET_2,
        atTurnId: TURN_A,
        target: { kind: "place", placeKey: `place ${"x".repeat(150)} ${i}` },
      }),
    );
  }
  const huge = { assets: bigAssets, assignments: hugeAssignments };
  assert.ok(hugeAssignments.length < ART_LIMITS.assignmentsMax);
  const errors = [];
  assert.equal(validateCampaignArt(huge, CID, "art", errors), false);
  assert.ok(errors.some((entry) => entry.code === "art.too_large"));
});

test("checkArtAppendCapacity refuses at count and size caps before write and never prunes history", () => {
  // Fill assets to exact count cap with small entries (size still below canonical cap).
  const manyAssets = [];
  for (let i = 0; i < ART_LIMITS.assetsMax; i += 1) {
    const hex = i.toString(16).padStart(12, "0");
    const id = `00000000-0000-4000-8000-${hex}`;
    manyAssets.push(asset({ id }));
  }
  const atAssetCap = { assets: manyAssets, assignments: [] };
  const newAsset = asset({ id: ASSET_2 });
  const refusedAsset = checkArtAppendCapacity(atAssetCap, {
    asset: newAsset,
    assignment: assignment({ assetId: ASSET_2 }),
  });
  assert.equal(refusedAsset.ok, false);
  assert.equal(refusedAsset.code, "art_assets_full");
  assert.match(refusedAsset.message, /Existing art stays unchanged/);

  // At the asset count cap, assigning an existing registered asset is still allowed.
  const attachExisting = checkArtAppendCapacity(atAssetCap, {
    assignment: assignment({ assetId: ASSET_1 }),
  });
  assert.equal(attachExisting.ok, true);

  // Assignment count cap refuses new assignments and never prunes old ones.
  const manyAssignments = [];
  for (let i = 0; i < ART_LIMITS.assignmentsMax; i += 1) {
    manyAssignments.push(assignment({ assetId: manyAssets[i % manyAssets.length].id, atTurnId: TURN_A }));
  }
  const atAssignmentCap = { assets: [manyAssets[0]], assignments: manyAssignments };
  const beforeCount = atAssignmentCap.assignments.length;
  const refusedAssignment = checkArtAppendCapacity(atAssignmentCap, { assignment: assignment() });
  assert.equal(refusedAssignment.ok, false);
  assert.equal(refusedAssignment.code, "art_assignments_full");
  assert.equal(atAssignmentCap.assignments.length, beforeCount);

  // Canonical size cap refuses before count caps when place keys are long.
  const fillerAssignments = [];
  for (let i = 0; i < 480; i += 1) {
    fillerAssignments.push(
      assignment({
        assetId: ASSET_1,
        target: { kind: "place", placeKey: `key-${i}-${"z".repeat(170)}` },
      }),
    );
  }
  let current = { assets: [asset({ kind: "place" })], assignments: [] };
  let refused = null;
  for (const entry of fillerAssignments) {
    const check = checkArtAppendCapacity(current, { assignment: entry });
    if (!check.ok) {
      refused = check;
      break;
    }
    current = { assets: current.assets, assignments: [...current.assignments, entry] };
  }
  assert.ok(refused, "canonical size cap must be reachable before count caps");
  assert.equal(refused.code, "art_too_large");
  assert.ok(current.assignments.length < ART_LIMITS.assignmentsMax);
  assert.equal(validateCampaignArt(current, CID, "art", []), true);
});

// ---------- ancestry and priority pure helpers ----------

function graphNodes() {
  // A -> B -> C (line 1), A -> D (sibling line 2), plus lost node chain A -> lost -> C2.
  return [
    { turnId: TURN_A, parentId: null, kind: "opening" },
    { turnId: TURN_B, parentId: TURN_A, kind: "act" },
    { turnId: TURN_C, parentId: TURN_B, kind: "act" },
    { turnId: TURN_D, parentId: TURN_A, kind: "act" },
  ];
}

test("chainTurnIdsForTurn is inclusive, excludes siblings, and skips lost nodes", () => {
  const nodes = graphNodes();
  const chainC = chainTurnIdsForTurn(nodes, TURN_C);
  assert.deepEqual([...chainC].sort(), [TURN_A, TURN_B, TURN_C].sort());
  assert.equal(chainC.has(TURN_D), false);
  assert.deepEqual([...chainTurnIdsForTurn(nodes, TURN_A)], [TURN_A]);
  const lostGraph = [
    { turnId: TURN_A, parentId: null },
    { turnId: TURN_B, parentId: TURN_A, lost: true },
    { turnId: TURN_C, parentId: TURN_B },
  ];
  const chain = chainTurnIdsForTurn(lostGraph, TURN_C);
  assert.equal(chain.has(TURN_C), true);
  assert.equal(chain.has(TURN_B), false, "lost node is not collectable");
  assert.equal(chain.has(TURN_A), true, "walk continues past lost node to parent");
});

test("portrait eligibility gates atTurnId and sourceTurnId on ancestry; place reuses across lines by exact placeKey", () => {
  const art = {
    assets: [
      asset({ id: ASSET_1, kind: "portrait", sourceTurnId: TURN_B }),
      asset({ id: ASSET_2, kind: "place", sourceTurnId: TURN_B }),
    ],
    assignments: [
      { assetId: ASSET_1, target: { kind: "person", id: "npc:1" }, atTurnId: TURN_B },
      { assetId: ASSET_2, target: { kind: "place", placeKey: "the drowned lantern" }, atTurnId: TURN_B },
    ],
  };
  const chainB = chainTurnIdsForTurn(graphNodes(), TURN_B);
  const chainA = chainTurnIdsForTurn(graphNodes(), TURN_A);
  const chainD = chainTurnIdsForTurn(graphNodes(), TURN_D);
  const chainC = chainTurnIdsForTurn(graphNodes(), TURN_C);

  assert.ok(eligibleFaceAssignment(art, "npc:1", chainB));
  assert.ok(eligibleFaceAssignment(art, "npc:1", chainC), "descendant of source/assignment sees portrait");
  assert.equal(
    eligibleFaceAssignment(art, "npc:1", chainA),
    null,
    "earlier Turn does not see later assignment",
  );
  assert.equal(
    eligibleFaceAssignment(art, "npc:1", chainD),
    null,
    "sibling branch does not see later assignment",
  );

  // sourceTurnId on sibling branch not on viewed Turn's chain even when atTurnId is.
  const sourceMismatch = {
    assets: [asset({ id: ASSET_1, sourceTurnId: TURN_D })],
    assignments: [assignment({ atTurnId: TURN_A, target: { kind: "person", id: "npc:1" } })],
  };
  assert.equal(eligibleFaceAssignment(sourceMismatch, "npc:1", chainA), null);
  assert.ok(
    eligibleFaceAssignment(
      sourceMismatch,
      "npc:1",
      chainTurnIdsForTurn(
        [
          { turnId: TURN_A, parentId: null },
          { turnId: TURN_B, parentId: TURN_A },
          { turnId: TURN_D, parentId: TURN_A },
        ],
        TURN_D,
      ),
    ),
  );

  // Place painting on TURN_B shows on sibling line TURN_D when placeKey matches.
  assert.ok(eligiblePlaceAssignment(art, "the drowned lantern"));
  assert.equal(placeKeyForLocation("THE DROWNED LANTERN"), "the drowned lantern");
  assert.notEqual(placeKeyForLocation("Drowned Lantern, back booth"), "the drowned lantern");
  assert.equal(eligiblePlaceAssignment(art, "drowned lantern, back booth"), null);

  // Newest eligible assignment wins, skipping newer sibling-only assignment.
  const twoAssignments = {
    assets: [
      asset({ id: ASSET_1, sourceTurnId: TURN_A }),
      asset({ id: ASSET_2, kind: "portrait", sourceTurnId: TURN_D }),
    ],
    assignments: [
      { assetId: ASSET_1, target: { kind: "person", id: "npc:1" }, atTurnId: TURN_A },
      { assetId: ASSET_2, target: { kind: "person", id: "npc:1" }, atTurnId: TURN_D },
    ],
  };
  assert.equal(eligibleFaceAssignment(twoAssignments, "npc:1", chainA)?.asset.id, ASSET_1);
  assert.equal(eligibleFaceAssignment(twoAssignments, "npc:1", chainD)?.asset.id, ASSET_2);

  assert.deepEqual(
    knownNpcIdsIn([
      { id: "npc:1", knownToPlayer: true },
      { id: "npc:2", knownToPlayer: false },
      { id: "bad", knownToPlayer: true },
    ]),
    new Set(["npc:1"]),
  );
});

test("campaignView omits art, seed, pitchHistory and unintroduced npcLinks", () => {
  const campaign = baseCampaign({
    playerOwner: { kind: "character", id: "char-player" },
    npcLinks: {
      "npc:1": { kind: "character", id: "char-npc1" },
      "npc:2": { kind: "character", id: "char-hidden-npc2" },
    },
    art: { assets: [asset()], assignments: [assignment()] },
  });
  const defaultView = campaignView(campaign);
  assert.deepEqual(defaultView.npcLinks, {});
  assert.equal("art" in defaultView, false);
  assert.equal("seed" in defaultView, false);
  assert.equal("pitchHistory" in defaultView, false);
  assert.equal(JSON.stringify(defaultView).includes("char-hidden-npc2"), false);

  const introducedView = campaignView(campaign, { introducedNpcIds: new Set(["npc:1"]) });
  assert.deepEqual(introducedView.npcLinks, { "npc:1": { kind: "character", id: "char-npc1" } });
  assert.equal(introducedView.playerOwner.id, "char-player");
  assert.equal(JSON.stringify(introducedView).includes("char-hidden-npc2"), false);
});

// ---------- server URL validation and media defense-in-depth ----------

test("isEngineImageUrl accepts same-origin Engine media URLs and rejects external, traversal, and SVG URLs", () => {
  for (const ok of [
    "/api/avatars/file/char.png",
    "/api/avatars/file/char.png?v=123",
    "/api/sprites/owner/file/neutral.webp",
    "/sprites/mari/Mari_profile.png",
  ]) {
    assert.equal(isEngineImageUrl(ok), true, ok);
  }
  for (const bad of [
    "https://example.com/x.png",
    "//example.com/x.png",
    "javascript:alert(1)",
    "data:image/png;base64,AAAA",
    "/api/avatars/file/icon.svg",
    "/api/avatars/file/icon.svg?x=1",
    "/api/characters/a/card.png",
    "/../secret",
    "/api/../../secret",
    "/api/avatars/file/has space.png",
    "/api/avatars/file/a\\b.png",
  ]) {
    assert.equal(isEngineImageUrl(bad), false, bad);
  }
});

test("serveArtAssetFile serves only registered package assets with derived paths and never SVG or caller paths", async () => {
  const pngBytes = makeTestPng(8, 10, [10, 20, 30]);
  const servedPaths = [];
  const goodAsset = asset({ id: ASSET_1, path: campaignArtFilePath(CID, ASSET_1, "image/png") });
  const hostFor = (assets) => ({
    queue: { run: (_id, fn) => fn() },
    loadCampaign: async () => ({ ok: true, campaign: { art: { assets, assignments: [] } } }),
    files: {
      serve: async (path, _request, options) => {
        servedPaths.push({ path, options });
        return new Response(pngBytes, { status: 200, headers: { "content-type": options.contentType } });
      },
    },
  });

  const okHost = hostFor([goodAsset]);
  const okRes = await serveArtAssetFile(okHost, CID, ASSET_1, new Request("http://localhost/"));
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("content-type"), "image/png");
  assert.equal((await okRes.arrayBuffer()).byteLength, pngBytes.length);
  assert.equal(servedPaths.length, 1);
  assert.equal(servedPaths[0].path, campaignArtFilePath(CID, ASSET_1, "image/png"));

  // SVG MIME in stored row never reaches files.serve even if a row bypassed validation.
  servedPaths.length = 0;
  const svgHost = hostFor([{ ...goodAsset, mime: "image/svg+xml" }]);
  const svgRes = await serveArtAssetFile(svgHost, CID, ASSET_1, new Request("http://localhost/"));
  assert.equal(svgRes.status, 404);
  assert.equal(servedPaths.length, 0);

  // Wrong path row never reaches files.serve.
  const badPathHost = hostFor([{ ...goodAsset, path: "campaigns/other/secret.png" }]);
  const badPathRes = await serveArtAssetFile(badPathHost, CID, ASSET_1, new Request("http://localhost/"));
  assert.equal(badPathRes.status, 404);
  assert.equal(servedPaths.length, 0);

  // Unregistered id and traversal ids never reach files.serve.
  assert.equal((await serveArtAssetFile(okHost, CID, ASSET_2, new Request("http://localhost/"))).status, 404);
  for (const badId of ["..", "..%2Fsecret", "abc.svg", "a/b", "a\\b"]) {
    const res = await serveArtAssetFile(okHost, CID, badId, new Request("http://localhost/"));
    assert.ok(res.status === 400 || res.status === 404, badId);
  }
  assert.equal(servedPaths.length, 0);
});

// ---------- client fallback, parsers, draft helpers ----------

test("artFetchTurnIds requests only stored Tavola Turn ids and deduplicates them", () => {
  const bareUuid = "123e4567-e89b-12d3-a456-426614174000";
  assert.deepEqual(artFetchTurnIds([TURN_A, bareUuid, "npc:1", "", TURN_A, TURN_B]), [TURN_A, TURN_B]);
});

test("speakerFacePersonId and speakerFaceResolutionsByQuote resolve known same-Turn people only", () => {
  const people = [
    { id: "npc:1", known: true, name: "Nerissa Vale", label: "Nerissa Vale" },
    { id: "npc:2", known: true, name: "Bram Ostrin", label: "Bram Ostrin" },
    { id: "npc:3", known: false, label: "Unknown watcher" },
    { id: "npc:4", known: true, name: "Twin", label: "Twin" },
    { id: "npc:5", known: true, name: "Twin", label: "Twin" },
  ];
  assert.equal(speakerFacePersonId("Nerissa Vale", people), "npc:1");
  assert.equal(speakerFacePersonId("You", people), "player");
  assert.equal(speakerFacePersonId("Not sure", people), null);
  assert.equal(speakerFacePersonId("Not spoken", people), null);
  assert.equal(speakerFacePersonId("Unknown watcher", people), null, "unknown label never resolves a person");
  assert.equal(speakerFacePersonId("Twin", people), null, "ambiguous duplicate names resolve no face");
  assert.equal(speakerFacePersonId("", people), null);
  assert.equal(speakerFacePersonId(null, people), null);

  // Even if someone tried to pass a hidden id or raw token, it is not a label and resolves nothing.
  assert.equal(speakerFacePersonId("npc:3", people), null);
  // End-to-end label mask chain: raw hidden speaker token -> public "Not sure" label -> no face and no name leak.
  const npcsForMask = [
    { id: "npc:1", name: "Nerissa Vale", knownToPlayer: true },
    { id: "npc:3", name: "Hooded Secret Name", knownToPlayer: false },
  ];
  const maskedHiddenLabel = publicSpeakerLabelText("npc:npc3", npcsForMask);
  assert.equal(publicSpeakerLabelText("npc:3", npcsForMask), "Not sure");
  assert.equal(maskedHiddenLabel, "Not sure");
  const maskedPeople = [
    { id: "npc:1", known: true, name: "Nerissa Vale", label: "Nerissa Vale" },
    { id: "npc:3", known: false, label: "Unknown watcher" },
  ];
  assert.equal(speakerFacePersonId(maskedHiddenLabel, maskedPeople), null);
  assert.deepEqual(
    speakerFaceResolutionsByQuote(
      [{ q: 1, label: maskedHiddenLabel }],
      maskedPeople,
      { "npc:3": { urls: ["/api/avatars/file/secret.png"] } },
      true,
    ),
    {},
  );

  const portraits = {
    player: { urls: ["/api/avatars/file/player.png"] },
    "npc:1": { urls: ["/api/sprites/c1/neutral.png", "/api/avatars/file/c1.png"] },
    "npc:2": { urls: [] },
    "npc:3": { urls: ["/api/avatars/file/should-never-be-used.png"] },
  };
  const quotes = [
    { q: 1, label: "Nerissa Vale" },
    { q: 2, label: "You" },
    { q: 3, label: "Not sure" },
    { q: 4, label: "Bram Ostrin" },
    { q: 5, label: "Unknown watcher" },
    { q: 6, label: "Not spoken" },
  ];
  const resolutions = speakerFaceResolutionsByQuote(quotes, people, portraits, true);
  assert.deepEqual(resolutions, {
    1: {
      personId: "npc:1",
      urls: ["/api/sprites/c1/neutral.png", "/api/avatars/file/c1.png"],
    },
    2: { personId: "player", urls: ["/api/avatars/file/player.png"] },
  });
  assert.deepEqual(
    speakerFaceResolutionsByQuote(quotes, people, portraits, false),
    {},
    "Art Off produces zero speaker face URLs",
  );
  assert.deepEqual(speakerFaceResolutionsByQuote(quotes, people, undefined, true), {});
  // Only relative non-protocol-relative URLs pass normalization.
  assert.deepEqual(
    speakerFaceResolutionsByQuote(
      [{ q: 1, label: "Nerissa Vale" }],
      people,
      { "npc:1": { urls: ["https://evil.invalid/x.png", "//cdn.invalid/x.png", "/ok.png"] } },
      true,
    ),
    { 1: { personId: "npc:1", urls: ["/ok.png"] } },
  );
});

test("speaker faces require one known person across every labelled quote in the paragraph", () => {
  const people = [
    { id: "npc:1", known: true, name: "Nerissa Vale", label: "Nerissa Vale" },
    { id: "npc:2", known: true, name: "Bram Ostrin", label: "Bram Ostrin" },
  ];
  const portraits = {
    "npc:1": { urls: ["/shared-portrait.png"] },
    "npc:2": { urls: ["/shared-portrait.png"] },
    player: { urls: ["/player.png"] },
  };
  const resolve = (quotes) => speakerFaceResolutionsByQuote(quotes, people, portraits, true);

  const mixed = resolve([
    { q: 1, label: "Nerissa Vale" },
    { q: 2, label: "Bram Ostrin" },
  ]);
  assert.equal(
    speakerFaceQForParagraph([1, 2], mixed),
    null,
    "different people suppress the face even when their portrait URLs are identical",
  );
  assert.equal(speakerFaceQForParagraph([1], mixed), 1, "a one-speaker paragraph keeps its face");
  assert.equal(
    speakerFaceQForParagraph([1, 3], mixed),
    null,
    "an unknown labelled quote suppresses the face",
  );

  const correctedToSameSpeaker = resolve([
    { q: 1, label: "Bram Ostrin" },
    { q: 2, label: "Bram Ostrin" },
  ]);
  assert.equal(
    speakerFaceQForParagraph([1, 2], correctedToSameSpeaker),
    1,
    "q1 correction can restore a face only when q2 has the same known speaker",
  );
  const correctedToUnknown = resolve([
    { q: 1, label: "Not sure" },
    { q: 2, label: "Bram Ostrin" },
  ]);
  assert.equal(
    speakerFaceQForParagraph([1, 2], correctedToUnknown),
    null,
    "q1 correction to an unknown speaker removes the paragraph face",
  );

  const sameSpeaker = resolve([
    { q: 1, label: "Nerissa Vale" },
    { q: 2, label: "Nerissa Vale" },
  ]);
  assert.equal(speakerFaceQForParagraph([1, 2], sameSpeaker), 1);
  assert.equal(speakerFaceQForParagraph([], sameSpeaker), null);
  assert.equal(speakerFaceQForParagraph([1, 2], null), null);
});

test("lightboxStartingFailedUrls starts lightbox on trigger active candidate and falls back honestly", () => {
  const candidates = ["/art/sprite.png", "/art/avatar.png"];
  // Trigger failed sprite and is showing avatar:
  const failedOnTrigger = recordFailedImageUrl([], candidates[0], candidates.length);
  const activeOnTrigger = nextAvailableImageUrl(candidates, failedOnTrigger);
  assert.equal(activeOnTrigger, "/art/avatar.png");

  const lbStartFailed = lightboxStartingFailedUrls(candidates, activeOnTrigger, failedOnTrigger);
  assert.equal(
    nextAvailableImageUrl(candidates, lbStartFailed),
    "/art/avatar.png",
    "lightbox starts on avatar, not dead sprite",
  );
  // If avatar also fails in the lightbox, remaining candidates reach no-image fallback (null -> Image unavailable line).
  const lbAfterAvatarError = recordFailedImageUrl(lbStartFailed, "/art/avatar.png", candidates.length);
  assert.equal(nextAvailableImageUrl(candidates, lbAfterAvatarError), null);

  // Default start with no startUrl and no failed list uses first candidate.
  assert.deepEqual(lightboxStartingFailedUrls(candidates, null, null), []);
  assert.equal(nextAvailableImageUrl(candidates, lightboxStartingFailedUrls(candidates)), "/art/sprite.png");
  // Unknown startUrl keeps explicit failed list.
  assert.deepEqual(lightboxStartingFailedUrls(candidates, "/other.png", ["/art/sprite.png"]), [
    "/art/sprite.png",
  ]);
});

test("portrait trigger tab order and unmount focus fallback helpers keep focus inside the drawer", () => {
  assert.equal(portraitTriggerTabIndex(false), -1);
  assert.equal(portraitTriggerTabIndex(false, 0), -1, "never tabbable before image load");
  assert.equal(portraitTriggerTabIndex(true), 0);
  assert.equal(portraitTriggerTabIndex(true, -1), -1);

  const host = { host: true };
  const body = { body: true };
  const other = { other: true };
  assert.equal(focusLostAfterTriggerUnmount({ shadowActive: null, documentActive: body, body, host }), true);
  assert.equal(focusLostAfterTriggerUnmount({ shadowActive: null, documentActive: null, body, host }), true);
  assert.equal(
    focusLostAfterTriggerUnmount({ shadowActive: other, documentActive: body, body, host }),
    false,
    "deliberate focus move to another element in shadow root never overridden",
  );
  assert.equal(
    focusLostAfterTriggerUnmount({ shadowActive: null, documentActive: other, body, host }),
    false,
    "focus outside host never stolen",
  );
});

test("honest copy, lightbox fallback wiring, non-tabbable portrait focus, and r20 badge/size source pins", () => {
  const foundation = readFileSync(new URL("../src/client/art/art-foundation.tsx", import.meta.url), "utf8");
  assert.equal(
    foundation.includes("art you choose"),
    false,
    "Settings never promises an art picker that is absent",
  );
  assert.equal(foundation.includes('data-testid="settings-art-intro-copy"'), true);

  const ownerDraftSource = readFileSync(new URL("../src/client/art/owner-draft.ts", import.meta.url), "utf8");
  assert.equal(ownerDraftSource.includes("not on loaded page"), false);
  assert.equal(ownerDraftSource.includes("not on loaded list"), false);

  const lightboxSource = readFileSync(new URL("../src/client/art/art-lightbox.tsx", import.meta.url), "utf8");
  assert.ok(lightboxSource.includes("lightboxStartingFailedUrls"));
  assert.ok(lightboxSource.includes("art-lightbox-missing"), "lightbox keeps honest no-image fallback text");

  const portraitSource = readFileSync(new URL("../src/client/art/portrait.tsx", import.meta.url), "utf8");
  assert.ok(portraitSource.includes("portraitTriggerTabIndex(isLoaded, tabIndex)"));
  assert.ok(portraitSource.includes("focusFallbackRef"));
  assert.ok(portraitSource.includes('data-image-loaded={isLoaded ? "true" : "false"}'));
  assert.ok(portraitSource.includes('<span className="voice-face" aria-hidden="true" tabIndex={-1}'));
  assert.ok(portraitSource.includes('className="art-open-badge" aria-hidden="true"'));

  const sceneSource = readFileSync(new URL("../src/client/art/scene-art.tsx", import.meta.url), "utf8");
  assert.ok(sceneSource.includes("<OpenBadge />"), "scene painting carries open badge");

  const stylesSource = readFileSync(new URL("../src/client/play-styles.ts", import.meta.url), "utf8");
  assert.ok(
    stylesSource.includes(".play-ui .who-row .avatar { width: 60px; height: 60px; border-radius: 50%; }"),
  );
  assert.equal(stylesSource.includes(".play-ui .who-row .avatar { width: 40px; height: 50px;"), false);
  assert.ok(stylesSource.includes('.play-ui[data-art="off"] .art-open-badge'));
  assert.ok(stylesSource.includes('.play-ui[data-art="off"] .voice-face'));

  const readerSource = readFileSync(new URL("../src/client/views/play-reader.tsx", import.meta.url), "utf8");
  assert.ok(readerSource.includes("speakerFaceResolutionsByQuote("));
  assert.ok(readerSource.includes("speakerFaceResolutions={speakerFaceResolutions}"));
  const speakerProseSource = readFileSync(
    new URL("../src/client/views/speaker-prose.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(speakerProseSource.includes("speakerFaceQForParagraph(paragraphQs, faceResolutions)"));
  const sharedSource = readFileSync(new URL("../src/client/views/shared.tsx", import.meta.url), "utf8");
  assert.equal(sharedSource.includes("speakerFaceUrls="), false);
});

test("component wiring pins separate art-source IDs and explicit NPC link intent map", () => {
  const reader = readFileSync(new URL("../src/client/views/play-reader.tsx", import.meta.url), "utf8");
  assert.ok(reader.includes("correctionArtBindingFor("));
  assert.ok(reader.includes("buildTurnArtPlan("));
  assert.ok(
    reader.includes("usesCorrectionProjection: correctionArtBinding?.projectedBaseTurnId === turn.id"),
  );
  assert.ok(
    reader.includes("turnId: artSourceTurnIdForRow({"),
    "Paint target uses correction-head art-source Turn ID",
  );
  assert.ok(reader.includes("useTurnArt(campaignId, artPlan.fetchTurnIds, artEnabled, detail.revision)"));
  assert.ok(reader.includes("aliasArtViewsToDisplayIds(artPlan.rows, fetchedArtBySource)"));
  assert.ok(
    reader.includes("portraits={drawerArtView(turn, true)?.portraits ?? {}}"),
    "Person drawer reads drawerArtView art source",
  );

  const foundation = readFileSync(new URL("../src/client/art/art-foundation.tsx", import.meta.url), "utf8");
  assert.ok(foundation.includes("const [npcLinkEdits, setNpcLinkEdits]"));
  assert.ok(foundation.includes("buildArtSettingsPatch(campaign, revision, draft, { npcLinkEdits })"));
  assert.ok(foundation.includes("onNpcLinkIntent={(npcId, owner) => {"));
  assert.ok(foundation.includes("if (!dirtyRef.current && !savingRef.current) {"));
  assert.ok(
    foundation.includes("editSeqRef.current === seqAtStart"),
    "in-flight save never clobbers newer edits",
  );
  const cleanEffectIdx = foundation.indexOf("if (!dirtyRef.current && !savingRef.current) {");
  const cleanResetIdx = foundation.indexOf("setNpcLinkEdits({});", cleanEffectIdx);
  const nextEffectIdx = foundation.indexOf("}, [campaign]);", cleanEffectIdx);
  assert.ok(
    cleanEffectIdx > 0 && cleanResetIdx > cleanEffectIdx && cleanResetIdx < nextEffectIdx,
    "intent map cleared only when clean",
  );
});

test("client image-error fallback walks ordered URLs then no image and never leaves failed URLs", () => {
  const urls = normalizeImageCandidates(
    ["/api/tavola/a", "/api/a", "/api/tavola/a", null, "//evil"],
    "/fallback",
  );
  assert.deepEqual(urls, ["/api/tavola/a", "/api/a"]);
  assert.deepEqual(normalizeImageCandidates(null, "/only"), ["/only"]);
  assert.deepEqual(normalizeImageCandidates([], null), []);

  let failed = [];
  assert.equal(nextAvailableImageUrl(urls, failed), "/api/tavola/a");
  failed = recordFailedImageUrl(failed, "/api/tavola/a", urls.length);
  assert.equal(nextAvailableImageUrl(urls, failed), "/api/a");
  failed = recordFailedImageUrl(failed, "/api/a", urls.length);
  assert.equal(nextAvailableImageUrl(urls, failed), null);
  // Repeating same failure keeps bounded array and null result.
  failed = recordFailedImageUrl(failed, "/api/a", urls.length);
  assert.ok(failed.length <= urls.length);
  assert.equal(nextAvailableImageUrl(urls, failed), null);
  // Candidate list change finds a fresh URL again.
  const urls2 = normalizeImageCandidates(["/api/new-first", "/api/a"], null);
  assert.equal(nextAvailableImageUrl(urls2, failed), "/api/new-first");
});

test("client wire parsers accept valid art/owner responses and reject malformed or non-local URLs", () => {
  const valid = parseCampaignArtView({
    turnId: TURN_A,
    placeKey: "harbor",
    place: { assetId: ASSET_1, url: `/api/tavola/campaigns/${CID}/art/${ASSET_1}`, width: 100, height: 50 },
    portraits: {
      "npc:1": {
        urls: ["/api/sprites/x/y.png", "https://evil/x.png", "//evil/y.png", "/api/avatars/file/a.png"],
        source: "sprite",
      },
      "npc:2": { urls: [], source: "avatar" },
    },
  });
  assert.ok(valid);
  assert.deepEqual(valid.portraits["npc:1"].urls, ["/api/sprites/x/y.png", "/api/avatars/file/a.png"]);
  assert.equal("npc:2" in valid.portraits, false);
  assert.equal(parseCampaignArtView({ turnId: 3 }), null);
  assert.equal(parseCampaignArtView(null), null);

  const owners = parseArtOwnersView({
    characters: { items: [{ id: "c1", name: "Aldric" }], offset: 0, limit: 50, hasMore: false },
    personas: [{ id: "p1", name: "Mara" }],
  });
  assert.ok(owners);
  assert.equal(owners.characters.items[0].name, "Aldric");
  assert.equal(parseArtOwnersView({ characters: {}, personas: [] }), null);
});

test("owner-draft helpers build clean create/setup/settings patches and owner option values", () => {
  assert.equal(
    ART_REQUEST_COST_COPY,
    "one requested image; the configured fallback connection may be tried once",
  );
  const source = {
    imageConnectionId: "img-1",
    artDirection: "ink",
    playerOwner: { kind: "character", id: "c:1/x" },
    npcLinks: { "npc:1": { kind: "persona", id: "p 1" } },
  };
  const draft = artFoundationFromCampaign(source);
  assert.deepEqual(buildArtCreateFields(draft), {
    playerOwner: { kind: "character", id: "c:1/x" },
    imageConnectionId: "img-1",
    artDirection: "ink",
  });
  assert.equal(buildArtSetupPatch(source, draft).changeCount, 0);
  assert.equal(artFoundationOverLimit({ artDirection: "a".repeat(1000) }), false);
  assert.equal(artFoundationOverLimit({ artDirection: "a".repeat(1001) }), true);
  assert.equal(
    artFoundationOverLimit({ artDirection: "🌊".repeat(1000) }),
    false,
    "code points not UTF-16 units",
  );

  const edited = {
    ...draft,
    artDirection: "ink wash",
    playerOwner: null,
    npcLinks: { "npc:2": { kind: "character", id: "c2" } },
  };
  const settings = buildArtSettingsPatch(source, 4, edited);
  assert.equal(settings.patch.expectedRevision, 4);
  assert.deepEqual(settings.patch.npcLinks, { "npc:1": null, "npc:2": { kind: "character", id: "c2" } });
  assert.equal(settings.patch.playerOwner, null);
  assert.equal(settings.patch.artDirection, "ink wash");
  assert.equal("imageConnectionId" in settings.patch, false);

  assert.equal(sameOwnerRef(draft.playerOwner, { kind: "character", id: "c:1/x" }), true);
  assert.equal(sameOwnerRef(draft.playerOwner, { kind: "persona", id: "c:1/x" }), false);
  assert.equal(sameOwnerRef(null, undefined), true);

  for (const owner of [
    { kind: "character", id: "c:1/x" },
    { kind: "persona", id: "p 1 ü" },
  ]) {
    const encoded = ownerOptionValue(owner);
    assert.deepEqual(parseOwnerOptionValue(encoded), owner);
  }
  assert.equal(ownerOptionValue(null), "");
  assert.equal(parseOwnerOptionValue(""), null);
  assert.equal(parseOwnerOptionValue("world:npc:1"), null);
  assert.equal(parseOwnerOptionValue("character:"), null);

  const opts = ownerChoiceOptions([{ id: "c1", name: "Aldric" }], [{ id: "p1", name: "Mara" }], {
    kind: "character",
    id: "off-page",
  });
  assert.equal(opts.characters.length, 1);
  assert.equal(opts.personas.length, 1);
  assert.equal(opts.extra?.label, "Linked character (not in the current list)");
  assert.equal(opts.extra?.label.includes("not on loaded page"), false);

  const partialChar = ownerChoiceOptions(
    [],
    [],
    { kind: "character", id: "c-missing" },
    { characters: false },
  );
  assert.equal(partialChar.extra?.label, "Linked character (not in the current list)");
  const allChar = ownerChoiceOptions([], [], { kind: "character", id: "c-missing" }, { characters: true });
  assert.equal(allChar.extra?.label, "Linked character (no longer in your library)");
  const missingPersona = ownerChoiceOptions([], [], { kind: "persona", id: "p-missing" }, { personas: true });
  assert.equal(missingPersona.extra?.label, "Linked persona (no longer in your library)");
  const loadingPersona = ownerChoiceOptions(
    [],
    [],
    { kind: "persona", id: "p-missing" },
    { personas: false },
  );
  assert.equal(loadingPersona.extra?.label, "Linked persona (not in the current list)");
});

// ---------- deterministic engine-image gateway seam ----------

test("buildArtSettingsPatch explicit NPC link intent survives filtered maps and never infers deletes", () => {
  const storedOwner = { kind: "character", id: "char-warden" };
  const npcOwnerB = { kind: "persona", id: "persona-b" };
  // Edit started while npc:1 was introduced; user staged unlink of npc:1.
  const draftAfterUnlink = {
    imageConnectionId: null,
    artDirection: "keep my art direction",
    playerOwner: null,
    npcLinks: {},
  };
  // While dirty, head moved or a correction hid npc:1: latest public campaign omits npc:1 too.
  const latestFilteredCampaign = {
    npcLinks: {},
    imageConnectionId: null,
    artDirection: "keep my art direction",
    playerOwner: null,
  };
  const { patch, changeCount } = buildArtSettingsPatch(latestFilteredCampaign, 17, draftAfterUnlink, {
    npcLinkEdits: { "npc:1": null },
  });
  assert.deepEqual(patch, { expectedRevision: 17, npcLinks: { "npc:1": null } });
  assert.equal(changeCount, 1);
  void storedOwner;

  // Untouched link keys are never sent, even when draft.npcLinks differs from stored due to filtering:
  // hidden NPC links are never inferred and never deleted.
  const untouched = buildArtSettingsPatch(latestFilteredCampaign, 18, draftAfterUnlink, { npcLinkEdits: {} });
  assert.equal("npcLinks" in untouched.patch, false, "no explicit link intent sends no npcLinks patch");
  assert.equal(untouched.changeCount, 0);

  // Explicit link addition for a key filtered out of latest public map still submits the chosen owner.
  const addWhileDirty = buildArtSettingsPatch(latestFilteredCampaign, 19, draftAfterUnlink, {
    npcLinkEdits: { "npc:3": npcOwnerB },
  });
  assert.deepEqual(addWhileDirty.patch.npcLinks, { "npc:3": { kind: "persona", id: npcOwnerB.id } });

  // Explicit unlink + explicit link merge per key against latest revision, never touching other keys.
  const mixed = buildArtSettingsPatch(
    { ...latestFilteredCampaign, npcLinks: { "npc:1": { kind: "character", id: "char-other" } } },
    20,
    draftAfterUnlink,
    { npcLinkEdits: { "npc:1": null, "npc:3": npcOwnerB } },
  );
  assert.deepEqual(mixed.patch.npcLinks, { "npc:1": null, "npc:3": npcOwnerB });
  assert.equal("npc:2" in mixed.patch.npcLinks, false);
});

test("turn-art-source separates correction art-source Turn ID from base display Turn ID and aliases views", () => {
  const baseScene = { location: "Dock" };
  const baseHere = { people: [] };
  const corrScene = { location: "Dock" };
  const corrHere = { people: [{ id: "npc:2", known: true }] };
  const baseTurn = { id: TURN_A, scene: baseScene, hereNow: baseHere };
  const corrTurn = { id: TURN_B, scene: corrScene, hereNow: corrHere };

  assert.equal(
    correctionArtBindingFor({
      isLiveView: true,
      latestBaseTurn: baseTurn,
      headKind: "act",
      liveCurrentTurn: corrTurn,
    }),
    null,
  );
  assert.equal(
    correctionArtBindingFor({
      isLiveView: false,
      latestBaseTurn: baseTurn,
      headKind: "correction",
      liveCurrentTurn: corrTurn,
    }),
    null,
  );
  assert.equal(
    correctionArtBindingFor({
      isLiveView: true,
      latestBaseTurn: baseTurn,
      headKind: "correction",
      liveCurrentTurn: { ...baseTurn },
    }),
    null,
    "no projection change -> no correction binding",
  );

  const binding = correctionArtBindingFor({
    isLiveView: true,
    latestBaseTurn: baseTurn,
    headKind: "correction",
    liveCurrentTurn: corrTurn,
  });
  assert.deepEqual(binding, { projectedBaseTurnId: TURN_A, correctionHeadTurnId: TURN_B });

  // Stream raw base row uses its own Turn ID; projected row with base display ID uses correction head art source.
  assert.equal(artSourceTurnIdForRow({ turnId: TURN_A, usesCorrectionProjection: false, binding }), TURN_A);
  assert.equal(artSourceTurnIdForRow({ turnId: TURN_A, usesCorrectionProjection: true, binding }), TURN_B);
  assert.equal(artSourceTurnIdForRow({ turnId: TURN_B, usesCorrectionProjection: true, binding }), TURN_B);

  // Projected display row plan aliases correction art view under base display ID.
  const projectedPlan = buildTurnArtPlan([{ turnId: TURN_A, usesCorrectionProjection: true }], binding);
  assert.deepEqual(projectedPlan.fetchTurnIds, [TURN_B]);
  const baseView = { turnId: TURN_A, placeKey: "dock", place: null, portraits: {} };
  const corrView = {
    turnId: TURN_B,
    placeKey: "dock",
    place: null,
    portraits: { "npc:2": { source: "assignment", urls: ["/api/tavola/campaigns/c/art/a"] } },
  };
  const aliased = aliasArtViewsToDisplayIds(projectedPlan.rows, { [TURN_A]: baseView, [TURN_B]: corrView });
  assert.equal(
    aliased[TURN_A],
    corrView,
    "base display ID aliases to correction-head art view, never unprojected base view",
  );
  assert.equal(aliased[TURN_A].portraits["npc:2"].source, "assignment");
  assert.equal(aliased[TURN_B], undefined);

  // Mixed page plan fetches both base (for unprojected stream rows) and correction (for projected rows) once.
  const mixedPlan = buildTurnArtPlan(
    [
      { turnId: TURN_A, usesCorrectionProjection: false },
      { turnId: TURN_A, usesCorrectionProjection: true },
      { turnId: TURN_B, usesCorrectionProjection: true },
    ],
    binding,
  );
  assert.deepEqual(mixedPlan.fetchTurnIds.sort(), [TURN_A, TURN_B].sort());
});

test("cancelled art reads are retryable while settled failures stay attempted", () => {
  const attempted = new Set([TURN_A, TURN_B]);
  const pending = new Set([TURN_B]);
  retryCancelledArtFetchIds(attempted, pending);
  assert.deepEqual([...attempted], [TURN_A], "only the unsettled read becomes eligible for retry");

  attempted.add(TURN_B);
  pending.clear();
  retryCancelledArtFetchIds(attempted, pending);
  assert.deepEqual(
    [...attempted].sort(),
    [TURN_A, TURN_B].sort(),
    "settled outcomes stay attempted and do not create a retry loop",
  );

  const hook = readFileSync(new URL("../src/client/art/use-turn-art.ts", import.meta.url), "utf8");
  assert.ok(hook.includes("const pending = new Set(batch);"));
  assert.ok(hook.includes("pending.delete(turnId);"));
  assert.ok(hook.includes("retryCancelledArtFetchIds(attempted, pending);"));
});

test("Campaign body byte cap covers complete schema Unicode worst case and stays bounded", () => {
  assert.ok(CAMPAIGN_BODY_MAX_BYTES % 4096 === 0, "cap rounded to 4 KiB blocks");
  assert.ok(CAMPAIGN_BODY_MAX_BYTES >= 160 * 1024, "cap fits max NPC link Unicode patch");
  assert.ok(
    CAMPAIGN_BODY_MAX_BYTES < 512 * 1024,
    "cap remains bounded and small relative to Engine body limit",
  );

  const maxEmojiLinks = {};
  for (let i = 1; i <= ART_LIMITS.npcLinksMax; i += 1) {
    maxEmojiLinks[`npc:${i}`] = { kind: "character", id: "\u{1F600}".repeat(ART_LIMITS.ownerIdMax) };
  }
  const emojiBody = {
    expectedRevision: 7,
    npcLinks: maxEmojiLinks,
    artDirection: "\u0001".repeat(ART_LIMITS.artDirectionMax),
  };
  const emojiBytes = jsonByteLength(emojiBody);
  assert.ok(emojiBytes > 32 * 1024, "worst-case UTF-8 NPC links exceed old 32 KiB cap");
  assert.ok(emojiBytes <= CAMPAIGN_BODY_MAX_BYTES, "worst-case UTF-8 NPC links fit new cap");

  const maxEscapedLinks = {};
  for (let i = 1; i <= ART_LIMITS.npcLinksMax; i += 1) {
    maxEscapedLinks[`npc:${i}`] = { kind: "persona", id: "\u0001".repeat(ART_LIMITS.ownerIdMax) };
  }
  const escapedBytes = jsonByteLength({ expectedRevision: 7, npcLinks: maxEscapedLinks });
  assert.ok(escapedBytes > 80 * 1024 && escapedBytes <= CAMPAIGN_BODY_MAX_BYTES);
});

test("isEngineImageUrl canonicalizes once and rejects encoded SVG, dot, slash, backslash, and malformed escapes", () => {
  for (const ok of [
    "/api/avatars/file/char.png",
    "/api/sprites/owner/file/neutral.webp?v=2",
    "/api/avatars/npc/npc1/neutral.png",
    "/api/global-gallery/file/pic.jpg",
  ]) {
    assert.equal(isEngineImageUrl(ok), true, ok);
  }
  for (const bad of [
    "/api/avatars/file/pic%2esvg",
    "/api/avatars/file/pic%2ESVG",
    "/api/avatars/file/pic.svg%3F1",
    "/api/avatars/file/%2e%2e%2fsecret.png",
    "/api/avatars/file/%2E%2E%2Fsecret.png",
    "/sprites/owner/file/%2e%2e%2fother.png",
    "/api/avatars/file/%2e%2e%5csecret.png",
    "/api/avatars/file/..%5csecret.png",
    "/api/avatars/file/a%5cb.png",
    "/api/avatars/file/%2e%2finside.png",
    "/api/avatars/file/%252e%252e%2f.png",
    "/api/avatars/file/bad%zz.png",
    "/api/avatars/file/bad%.png",
    "/api/avatars/file/bad%2.png",
    "/api/avatars/file/bad%FF.png",
    "/api/avatars/file/bad%E0%A0.png",
    "/api/avatars/file/a%00b.png",
    "/api/avatars/file/a%0Ab.png",
    "/api/avatars/file/a%1Fb.png",
    "/api/avatars/file//double.png",
  ]) {
    assert.equal(isEngineImageUrl(bad), false, bad);
  }
});

test("engine-image seam calls avatar-generation with purpose avatar/background and no provider branches", async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    if (url === "/api/health") return Response.json({ status: "ok", version: "2.5.4" });
    const body = JSON.parse(init.body);
    calls.push({ url, init, body });
    if (url.endsWith("/preview")) {
      return Response.json({
        items: [{ id: "background:tavola-scene", prompt: "FINAL_PROMPT_OK", width: 1024, height: 1024 }],
      });
    }
    return Response.json({
      image: "data:image/png;base64,AAAA",
      prompt: body.appearance,
      model: "m",
      provider: "p",
    });
  };

  const avatarReq = {
    connectionId: "img-conn",
    name: "Mara",
    appearance: "A pilot in a blue coat.",
    purpose: "avatar",
    referenceImages: ["r1", "r2", "r3", "r4", "r5"],
  };
  const generated = await generateEngineImage(avatarReq, { fetchImpl: fakeFetch });
  assert.equal(generated.image, "data:image/png;base64,AAAA");
  assert.equal(calls[0].url, "/api/characters/avatar-generation");
  assert.equal(calls[0].body.purpose, "avatar");
  assert.equal(calls[0].body.referenceImages.length, 4, "references capped at 4");
  assert.equal(calls[0].init.headers["x-marinara-csrf"], "1");
  assert.equal(calls[0].init.credentials, "same-origin");

  const bgReq = {
    connectionId: "img-conn",
    name: "Lantern place",
    appearance: "A lantern on a stone quay in neutral light, no people.",
    purpose: "background",
    promptOverrides: [{ id: "background:tavola-scene", prompt: "OWN_SCENE_PROMPT" }],
  };
  const preview = await previewEngineImage(bgReq, { fetchImpl: fakeFetch });
  assert.equal(preview.prompt, "FINAL_PROMPT_OK");
  assert.equal(calls[1].url, "/api/characters/avatar-generation/preview");
  assert.equal(calls[1].body.purpose, "background");
  assert.deepEqual(calls[1].body.promptOverrides, [
    { id: "background:tavola-scene", prompt: "OWN_SCENE_PROMPT" },
  ]);

  // Deterministic fake can replace the shared gateway object methods (the test seam).
  const originalGenerate = engineImageGateway.generate;
  try {
    let fakeCalled = 0;
    engineImageGateway.generate = async (req) => {
      fakeCalled += 1;
      return { image: "data:image/png;base64,FAKE", prompt: req.appearance };
    };
    const stubbed = await engineImageGateway.generate(bgReq);
    assert.equal(fakeCalled, 1);
    assert.equal(stubbed.image, "data:image/png;base64,FAKE");
  } finally {
    engineImageGateway.generate = originalGenerate;
  }

  await assert.rejects(() => generateEngineImage({ ...bgReq, purpose: "outfit" }, { fetchImpl: fakeFetch }));
  const failFetch = async (url) =>
    url === "/api/health"
      ? Response.json({ status: "ok", version: "2.5.4" })
      : Response.json({ error: "Engine rejected request" }, { status: 400 });
  await assert.rejects(() => generateEngineImage(bgReq, { fetchImpl: failFetch }), /Engine rejected request/);
  const badDataFetch = async (url) =>
    url === "/api/health"
      ? Response.json({ status: "ok", version: "2.5.4" })
      : Response.json({ image: "data:image/gif;base64,AAAA" });
  const gifResult = await generateEngineImage(bgReq, { fetchImpl: badDataFetch });
  assert.ok(
    gifResult.image.startsWith("data:image/"),
    "transport seam accepts image data URLs before commit validation",
  );

  const source = readFileSync(new URL("../src/client/art/engine-image.ts", import.meta.url), "utf8");
  assert.equal(
    /["'](?:stable_horde|stable-horde|aihorde|comfyui|swarmui|automatic1111|novelai)["']/iu.test(source),
    false,
    "no provider-specific branches or provider ids in seam",
  );
  assert.equal(source.includes("stable-horde.key"), false);
  assert.equal(source.includes("aihorde"), false);
});

// ---------- source-level boundary pins ----------

test("art source priority, real painting routes, and no private card REST in product sources", () => {
  const coreArtSource = readFileSync(new URL("../src/core/art.ts", import.meta.url), "utf8");
  assert.ok(coreArtSource.includes("1. Campaign explicit assignment"));
  assert.ok(coreArtSource.includes("2. Sprite resolver"));
  assert.ok(coreArtSource.includes("3. Character or persona avatar"));
  assert.ok(coreArtSource.includes("4. No image"));

  const serverArtSource = readFileSync(new URL("../src/server/art.ts", import.meta.url), "utf8");
  assert.ok(serverArtSource.includes("Art source priority"));
  assert.equal(
    /\bfetch\s*\(/u.test(serverArtSource),
    false,
    "server art uses facades only, never REST fetch",
  );
  assert.equal(serverArtSource.includes("/api/characters"), false, "no private card REST");

  const portraitSource = readFileSync(new URL("../src/client/art/portrait.tsx", import.meta.url), "utf8");
  assert.ok(portraitSource.includes("if (!activeUrl) return null;"));
  assert.equal(portraitSource.includes("mono"), false, "never initials");

  const drawersSource = readFileSync(
    new URL("../src/client/views/play-drawers.tsx", import.meta.url),
    "utf8",
  );
  assert.equal(drawersSource.includes("<SpeakerPortrait url={null}"), false);
  assert.equal(drawersSource.includes("initials"), false);

  // CP8 adds explicit reservation/commit and assignment routes; the existing
  // linked-art read route and source priority stay unchanged.
  const routesSource = readFileSync(new URL("../src/server/routes.ts", import.meta.url), "utf8");
  assert.equal(routesSource.includes("/campaigns/:id/art/jobs"), true);
  assert.equal(routesSource.includes("/campaigns/:id/art/assignments"), true);
  const artJobsSource = readFileSync(new URL("../src/server/art-jobs.ts", import.meta.url), "utf8");
  assert.equal(/\bfetch\s*\(/u.test(artJobsSource), false, "painting routes use host facades only");

  // avatar-generation URL is isolated to engine-image.ts only.
  const walk = (dir) => {
    const out = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.(ts|tsx)$/u.test(entry.name)) out.push(full);
    }
    return out;
  };
  const srcRoot = path.resolve(new URL("../src", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/u, "$1"));
  for (const file of walk(srcRoot)) {
    const text = readFileSync(file, "utf8");
    if (text.includes("/api/characters/avatar-generation")) {
      assert.ok(file.endsWith("engine-image.ts"), `${file} must not call avatar-generation outside seam`);
    }
  }
});

// ---------- backup core remap and cross-document validation ----------

function buildTurnFixture(turnId, parentTurnId, rngChar, location = "River dock") {
  const snapshot = createEmptyWorldSnapshot({
    rngKey: rngChar.repeat(32),
    storyPoint: 1,
    rulesVersion: SAVE_VERSION,
  });
  snapshot.scene = { location, presentIds: ["npc:1", "npc:2"] };
  snapshot.npcs = [
    { id: "npc:1", name: "Known Warden", knownToPlayer: true, status: "active" },
    { id: "npc:2", name: "Hidden Stranger", knownToPlayer: false, status: "active" },
  ];
  const request =
    turnId === TURN_A
      ? { kind: "opening", parentRequestId: null, expectedHeadRequestId: null }
      : {
          kind: "act",
          action: { kind: "say", text: "Look around." },
          parentRequestId: "req-open",
          expectedHeadRequestId: "req-open",
        };
  const turn = {
    schemaVersion: SAVE_VERSION,
    rulesVersion: SAVE_VERSION,
    id: turnId,
    campaignId: CID,
    parentId: parentTurnId,
    kind: turnId === TURN_A ? "opening" : "act",
    requestId: turnId === TURN_A ? "req-open" : `req-${turnId.slice(-4)}`,
    requestHash: "",
    storyPoint: turnId === TURN_A ? 1 : 2,
    createdAt: NOW,
    request,
    response: { prose: "Prose here.", recap: "Recap here.", suggestions: [] },
    roll: null,
    backOff: null,
    move: null,
    push: null,
    direction: null,
    checkDecision: null,
    records: null,
    planCall: null,
    chapterReplanCopy: null,
    model: null,
    chapterEnd: null,
    chapterCard: null,
    operations: { npcs: [], quests: [], facts: [], pressures: [], threads: { advanced: [], closed: [] } },
    stateAfter: snapshot,
    timing: { requestedAt: NOW, startedAt: NOW, proseReadyAt: NOW },
    notices: [],
  };
  if (turn.kind === "act") {
    // Parent request linkage built after parent below.
  }
  return turn;
}

test("remapBackup carries owner links/art direction, clears image connection, and remaps art Turn refs and paths", () => {
  // Build real valid Turns via existing reducer helpers would be heavy; use simple
  // schema-valid synthetic turns from test helper validated by buildBackupEnvelope's sibling tests.
  const t1 = buildTurnFixture(TURN_A, null, "1");
  const t2 = buildTurnFixture(TURN_B, TURN_A, "2", "Lantern Inn");
  t2.stateAfter.storyPoint = 2;
  t2.requestHash = sha256(canonicalJson(t2.request));
  t1.requestHash = sha256(canonicalJson(t1.request));

  const campaign = baseCampaign({
    narratorConnectionId: "conn-narr",
    imageConnectionId: "img-conn-secret",
    artDirection: "gouache",
    playerOwner: { kind: "persona", id: "persona-me" },
    npcLinks: {
      "npc:1": { kind: "character", id: "char-warden" },
      "npc:2": { kind: "persona", id: "persona-hidden" },
    },
    art: {
      assets: [
        asset({
          id: ASSET_1,
          kind: "place",
          sourceTurnId: TURN_B,
          path: campaignArtFilePath(CID, ASSET_1, "image/png"),
        }),
      ],
      assignments: [
        { assetId: ASSET_1, target: { kind: "place", placeKey: "lantern inn" }, atTurnId: TURN_B },
      ],
    },
  });

  const nodes = [progressNodeFromTurn(t1), progressNodeFromTurn(t2)];
  const progress = {
    schemaVersion: SAVE_VERSION,
    campaignId: CID,
    headTurnId: TURN_B,
    nodes,
    inflight: null,
    interrupted: [],
    turnLost: null,
    turnAnnotations: [],
    lines: [{ id: UUID_C, name: "Main line", forkTurnId: TURN_A, tipTurnId: TURN_B }],
    activeLineId: UUID_C,
  };

  // Story-only JSON envelope strips art assets/assignments and connection id, keeps owner links and art direction.
  const envelope = buildBackupEnvelope({ campaign, progress, turns: [t1, t2], exportedAt: NOW });
  assert.equal(envelope.campaign.imageConnectionId, null);
  assert.equal(envelope.campaign.artDirection, "gouache");
  assert.deepEqual(envelope.campaign.playerOwner, { kind: "persona", id: "persona-me" });
  assert.deepEqual(Object.keys(envelope.campaign.npcLinks).sort(), ["npc:1", "npc:2"]);
  assert.deepEqual(envelope.campaign.art, { assets: [], assignments: [] });

  // remapBackup on a full-art envelope remaps asset paths and source/at Turn references.
  const fullEnvelope = {
    ...envelope,
    campaign: {
      ...structuredClone(campaign),
      imageConnectionId: null,
      npcLinks: {
        ...campaign.npcLinks,
      },
    },
  };
  const remapped = remapBackup(fullEnvelope, {
    newCampaignId: "tavola:campaign:99999999-9999-4999-8999-999999999999",
    newTurnId: (() => {
      let n = 0;
      return () =>
        `tavola:turn:${["00000000-0000-4000-8000-0000000000aa", "00000000-0000-4000-8000-0000000000bb"][n++]}`;
    })(),
    now: NOW,
  });
  assert.equal(remapped.campaign.imageConnectionId, null);
  assert.equal(remapped.campaign.artDirection, "gouache");
  assert.deepEqual(remapped.campaign.playerOwner, { kind: "persona", id: "persona-me" });
  assert.deepEqual(Object.keys(remapped.campaign.npcLinks).sort(), ["npc:1", "npc:2"]);
  assert.notEqual(remapped.campaign.npcLinks["npc:1"], fullEnvelope.campaign.npcLinks["npc:1"]);
  assert.equal(remapped.campaign.art.assets[0].sourceTurnId, remapped.turns[1].id);
  assert.equal(remapped.campaign.art.assignments[0].atTurnId, remapped.turns[1].id);
  assert.equal(
    remapped.campaign.art.assets[0].path,
    campaignArtFilePath(remapped.campaign.id, ASSET_1, "image/png"),
  );
  assert.equal(remapped.campaign.art.assignments[0].assetId, remapped.campaign.art.assets[0].id);
  assert.equal(validateCampaignDocument(remapped.campaign).ok, true);
});

// ---------- item 9 checkpoint A: figure kind, framing, eligibility, backup ----------

const FIG_TQ = "cccccccc-3333-4333-8333-333333333333";
const FIG_FB = "dddddddd-4444-4444-8444-444444444444";

function artCheck(art) {
  const errors = [];
  const ok = validateCampaignArt(art, CID, "art", errors);
  return { ok, codes: errors.map((entry) => entry.code) };
}

function personAssignmentFor(assetId, atTurnId = TURN_A, id = "npc:1") {
  return { assetId, target: { kind: "person", id }, atTurnId };
}

test("figure assets require a valid framing and only figures carry one", () => {
  assert.deepEqual([...ART_FRAMINGS], ["three-quarter", "full-body"]);
  // A figure with either framing assigned to a person is valid.
  for (const framing of ART_FRAMINGS) {
    const result = artCheck({
      assets: [asset({ id: ASSET_1, kind: "figure", framing })],
      assignments: [personAssignmentFor(ASSET_1)],
    });
    assert.equal(result.ok, true, `${framing}: ${JSON.stringify(result.codes)}`);
  }
  // A figure without a framing, or with an unknown framing, is invalid.
  assert.deepEqual(
    artCheck({
      assets: [asset({ id: ASSET_1, kind: "figure" })],
      assignments: [personAssignmentFor(ASSET_1)],
    }).codes,
    ["art.asset.framing.invalid"],
  );
  assert.deepEqual(
    artCheck({
      assets: [asset({ id: ASSET_1, kind: "figure", framing: "portrait" })],
      assignments: [personAssignmentFor(ASSET_1)],
    }).codes,
    ["art.asset.framing.invalid"],
  );
  // Portrait and place assets never carry a framing.
  for (const kind of ["portrait", "place"]) {
    const result = artCheck({
      assets: [asset({ id: ASSET_1, kind, framing: "three-quarter" })],
      assignments: [],
    });
    assert.equal(result.ok, false, kind);
    assert.ok(result.codes.includes("art.asset.framing.invalid"), kind);
  }
  // An unknown kind stays invalid.
  assert.ok(
    artCheck({ assets: [asset({ id: ASSET_1, kind: "sprite" })], assignments: [] }).codes.includes(
      "art.asset.kind.invalid",
    ),
  );
  // Cloning keeps the framing.
  const cloned = cloneCampaignArt({
    assets: [asset({ id: ASSET_1, kind: "figure", framing: "full-body" })],
    assignments: [personAssignmentFor(ASSET_1)],
  });
  assert.equal(cloned.assets[0].framing, "full-body");
});

test("assignment compatibility: person targets accept portraits and figures, place targets refuse figures", () => {
  const placeTarget = { kind: "place", placeKey: "the drowned lantern" };
  // Existing portrait-to-person and place-to-place pairings stay valid.
  assert.equal(
    artCheck({
      assets: [asset({ id: ASSET_1, kind: "portrait" })],
      assignments: [personAssignmentFor(ASSET_1)],
    }).ok,
    true,
  );
  assert.equal(
    artCheck({
      assets: [asset({ id: ASSET_1, kind: "place" })],
      assignments: [{ assetId: ASSET_1, target: placeTarget, atTurnId: TURN_A }],
    }).ok,
    true,
  );
  // A figure assigned to a person target is valid for both framings.
  for (const framing of ART_FRAMINGS) {
    assert.equal(
      artCheck({
        assets: [asset({ id: ASSET_1, kind: "figure", framing })],
        assignments: [personAssignmentFor(ASSET_1)],
      }).ok,
      true,
      framing,
    );
  }
  // A figure assigned to a place target is refused.
  const figureToPlace = artCheck({
    assets: [asset({ id: ASSET_1, kind: "figure", framing: "full-body" })],
    assignments: [{ assetId: ASSET_1, target: placeTarget, atTurnId: TURN_A }],
  });
  assert.equal(figureToPlace.ok, false);
  assert.ok(figureToPlace.codes.includes("art.assignment.kind.invalid"));
  // A place asset assigned to a person stays refused.
  const placeToPerson = artCheck({
    assets: [asset({ id: ASSET_1, kind: "place" })],
    assignments: [personAssignmentFor(ASSET_1)],
  });
  assert.equal(placeToPerson.ok, false);
  assert.ok(placeToPerson.codes.includes("art.assignment.kind.invalid"));
});

test("face eligibility takes the newest portrait or three-quarter figure; a full-body figure is never a face", () => {
  const nodes = graphNodes();
  const chainA = chainTurnIdsForTurn(nodes, TURN_A);
  const chainC = chainTurnIdsForTurn(nodes, TURN_C);
  const chainD = chainTurnIdsForTurn(nodes, TURN_D);
  const art = {
    assets: [
      asset({ id: ASSET_1, kind: "portrait", sourceTurnId: TURN_A }),
      asset({ id: ASSET_2, kind: "figure", framing: "three-quarter", sourceTurnId: TURN_B }),
      asset({ id: FIG_FB, kind: "figure", framing: "full-body", sourceTurnId: TURN_C }),
    ],
    assignments: [
      personAssignmentFor(ASSET_1, TURN_A),
      personAssignmentFor(ASSET_2, TURN_B),
      personAssignmentFor(FIG_FB, TURN_C),
    ],
  };
  // isFaceAsset: portraits and three-quarter figures are faces; full-body is not.
  assert.equal(isFaceAsset(art.assets[0]), true);
  assert.equal(isFaceAsset(art.assets[1]), true);
  assert.equal(isFaceAsset(art.assets[2]), false);

  // On chain C the newest face-eligible assignment is the three-quarter figure,
  // even though the full-body figure assigned later is newer.
  assert.equal(eligibleFaceAssignment(art, "npc:1", chainC).asset.id, ASSET_2);
  // The newest eligible figure for the lightbox is the full-body figure.
  assert.equal(eligibleFigureAssignment(art, "npc:1", chainC).asset.id, FIG_FB);
  // On the root chain A and the sibling chain D, only the TURN_A portrait
  // assignment is on-chain; the later figure assignments are not.
  for (const chain of [chainA, chainD]) {
    assert.equal(eligibleFaceAssignment(art, "npc:1", chain).asset.id, ASSET_1);
    assert.equal(eligibleFigureAssignment(art, "npc:1", chain), null);
  }

  // A full-body-only person has no face assignment but keeps a figure candidate.
  const fullOnly = {
    assets: [asset({ id: FIG_FB, kind: "figure", framing: "full-body", sourceTurnId: TURN_A })],
    assignments: [personAssignmentFor(FIG_FB, TURN_A)],
  };
  assert.equal(eligibleFaceAssignment(fullOnly, "npc:1", chainA), null);
  assert.equal(eligibleFigureAssignment(fullOnly, "npc:1", chainA).asset.id, FIG_FB);
});

test("eligiblePortraitReference requires a registered portrait assigned to the same person on the viewed chain", () => {
  const nodes = graphNodes();
  const chainA = chainTurnIdsForTurn(nodes, TURN_A);
  const chainC = chainTurnIdsForTurn(nodes, TURN_C);
  const art = {
    assets: [
      asset({ id: ASSET_1, kind: "portrait", sourceTurnId: TURN_A }),
      asset({ id: ASSET_2, kind: "figure", framing: "three-quarter", sourceTurnId: TURN_A }),
    ],
    assignments: [personAssignmentFor(ASSET_1, TURN_A), personAssignmentFor(ASSET_2, TURN_A)],
  };
  // A registered portrait assigned to the same person on the chain resolves.
  assert.equal(eligiblePortraitReference(art, ASSET_1, "npc:1", chainA).asset.id, ASSET_1);
  // A figure is not a valid head reference, and neither is an unregistered id.
  assert.equal(eligiblePortraitReference(art, ASSET_2, "npc:1", chainA), null);
  assert.equal(eligiblePortraitReference(art, FIG_TQ, "npc:1", chainA), null);
  // Wrong target: the portrait is assigned to a different person.
  assert.equal(eligiblePortraitReference(art, ASSET_1, "npc:2", chainA), null);
  assert.equal(eligiblePortraitReference(art, ASSET_1, "player", chainA), null);
  // Off-chain: the assignment sits on a descendant Turn, not on the viewed chain.
  const offChain = {
    assets: [asset({ id: ASSET_1, kind: "portrait", sourceTurnId: TURN_B })],
    assignments: [personAssignmentFor(ASSET_1, TURN_B)],
  };
  assert.equal(eligiblePortraitReference(offChain, ASSET_1, "npc:1", chainA), null);
  assert.equal(eligiblePortraitReference(offChain, ASSET_1, "npc:1", chainC).asset.id, ASSET_1);
});

test("backup envelope build and remap carry figure framing; campaign validation refuses invalid framing", () => {
  const t1 = buildTurnFixture(TURN_A, null, "1");
  const t2 = buildTurnFixture(TURN_B, TURN_A, "2", "Lantern Inn");
  t2.stateAfter.storyPoint = 2;
  t2.requestHash = sha256(canonicalJson(t2.request));
  t1.requestHash = sha256(canonicalJson(t1.request));
  const nodes = [progressNodeFromTurn(t1), progressNodeFromTurn(t2)];
  const progress = {
    schemaVersion: SAVE_VERSION,
    campaignId: CID,
    headTurnId: TURN_B,
    nodes,
    inflight: null,
    interrupted: [],
    turnLost: null,
    turnAnnotations: [],
    lines: [{ id: UUID_C, name: "Main line", forkTurnId: TURN_A, tipTurnId: TURN_B }],
    activeLineId: UUID_C,
  };
  const figureArt = {
    assets: [
      asset({ id: ASSET_1, kind: "portrait", sourceTurnId: TURN_B }),
      asset({ id: ASSET_2, kind: "figure", framing: "full-body", sourceTurnId: TURN_B }),
    ],
    assignments: [personAssignmentFor(ASSET_1, TURN_B), personAssignmentFor(ASSET_2, TURN_B)],
  };
  const campaign = baseCampaign({ art: figureArt });

  // A story + art envelope carries the figure assets with their framing, and the
  // envelope campaign passes the same campaign validation backup import runs.
  const envelope = buildBackupEnvelope({
    campaign,
    progress,
    turns: [t1, t2],
    exportedAt: NOW,
    includeArt: true,
  });
  assert.equal(envelope.campaign.art.assets.length, 2);
  assert.equal(envelope.campaign.art.assets[1].framing, "full-body");
  assert.equal(validateCampaignDocument(envelope.campaign).ok, true);

  // A figure without a framing fails the campaign validation backup import runs.
  const badCampaign = {
    ...structuredClone(envelope.campaign),
    art: {
      assets: [asset({ id: ASSET_1, kind: "figure" })],
      assignments: [personAssignmentFor(ASSET_1, TURN_B)],
    },
  };
  assert.equal(validateCampaignDocument(badCampaign).ok, false);

  // remapBackup preserves framing and remaps paths and Turn references.
  const remapped = remapBackup(envelope, {
    newCampaignId: "tavola:campaign:99999999-9999-4999-8999-999999999999",
    newTurnId: (() => {
      let n = 0;
      return () =>
        `tavola:turn:${["00000000-0000-4000-8000-0000000000aa", "00000000-0000-4000-8000-0000000000bb"][n++]}`;
    })(),
    now: NOW,
  });
  const remappedFigure = remapped.campaign.art.assets.find((entry) => entry.id === ASSET_2);
  assert.equal(remappedFigure.kind, "figure");
  assert.equal(remappedFigure.framing, "full-body");
  assert.equal(remappedFigure.sourceTurnId, remapped.turns[1].id);
  assert.equal(remappedFigure.path, campaignArtFilePath(remapped.campaign.id, ASSET_2, "image/png"));
  const remappedAssignment = remapped.campaign.art.assignments.find((entry) => entry.assetId === ASSET_2);
  assert.equal(remappedAssignment.atTurnId, remapped.turns[1].id);
  assert.deepEqual(remappedAssignment.target, { kind: "person", id: "npc:1" });
  assert.equal(validateCampaignDocument(remapped.campaign).ok, true);
});
