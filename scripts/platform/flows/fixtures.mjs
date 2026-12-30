// Campaign fixture builders for flows that need a campaign they do not create
// through the behavior under test. Each builder returns a current-save-version
// backup envelope plus the meta the flow needs; the flow imports the envelope
// through importFixtureEnvelope (fixture-kit.mjs) and reads the remapped ids
// from the imported detail.
//
// Fixtures are input to layout, reader, history, and backup checks only. The
// flows that test campaign creation, model turns, or settings behavior keep
// building their campaigns through the real UI and API.

import { SCRIPTED_MODEL_ID } from "../scripted-provider.mjs";
import {
  FIXTURE_NOW,
  buildFixtureActTurn,
  buildFixtureEnvelope,
  buildFixtureOpeningTurn,
  createFixtureIds,
  fixtureCampaignDoc,
  fixtureLongProse,
  fixtureMainLine,
  fixtureModel,
  fixtureRecordsRaw,
} from "./fixture-kit.mjs";

// --- Pitch-history fixture (history flow) ---
//
// Replaces the story campaign for the GM-notes pitch-history row and the Menu
// navigation acceptance checks. One pitch history version whose pitch equals
// the saved opening plan (the opening-pitch marker), empty notes (rendered as
// "First pitch"), the scripted model name, and a stored raw output. Three
// long-prose turns give the story scroller a real scroll range at desktop.

export const PITCH_HISTORY_FIXTURE_TITLE = "The Lantern Tide";
export const PITCH_HISTORY_FIXTURE_PITCH =
  "A fogbound harbor wakes beneath a dark lantern tower. Follow the harbor warden before the tide floods the lower streets.";

export function buildPitchHistoryFixture() {
  const ids = createFixtureIds();
  const campaignId = ids.campaignId();
  const openingTurnId = ids.turnId();
  const actOneId = ids.turnId();
  const actTwoId = ids.turnId();

  const openingTurn = buildFixtureOpeningTurn({
    campaignId,
    turnId: openingTurnId,
    requestId: "req-pitch-history-open",
    prose: fixtureLongProse("Rain falls on the river city."),
    records: fixtureRecordsRaw({
      recap: "Rain falls on the river city.",
      scene: { location: "The Lantern Tide harbor at low moon", present: [] },
    }),
  });
  const actOne = buildFixtureActTurn({
    campaignId,
    turnId: actOneId,
    parentTurn: openingTurn,
    requestId: "req-pitch-history-act-1",
    prose: fixtureLongProse("You walk the quay while the tide climbs."),
    records: fixtureRecordsRaw({
      recap: "You walk the quay while the tide climbs.",
      scene: { location: "The Lantern Tide quay", present: [], time: { part: "afternoon" } },
    }),
    action: { kind: "do", text: "Walk the quay." },
  });
  const actTwo = buildFixtureActTurn({
    campaignId,
    turnId: actTwoId,
    parentTurn: actOne,
    requestId: "req-pitch-history-act-2",
    prose: fixtureLongProse("The lantern tower door stands open."),
    records: fixtureRecordsRaw({
      recap: "The lantern tower door stands open.",
      scene: { location: "The lantern tower stair", present: [], time: { part: "evening" } },
      suggestions: [
        { kind: "do", text: "Climb the tower stair." },
        { kind: "say", text: "Call up to the warden." },
      ],
    }),
    action: { kind: "do", text: "Enter the tower." },
  });

  const mainLine = fixtureMainLine(ids, openingTurn, actTwo);
  const campaign = fixtureCampaignDoc(campaignId, PITCH_HISTORY_FIXTURE_TITLE, {
    openingPlan: PITCH_HISTORY_FIXTURE_PITCH,
    pitchHistory: [
      {
        at: FIXTURE_NOW,
        notes: "",
        pitch: PITCH_HISTORY_FIXTURE_PITCH,
        model: fixtureModel({ modelName: SCRIPTED_MODEL_ID }),
      },
    ],
  });

  return {
    envelope: buildFixtureEnvelope({
      campaign,
      turns: [openingTurn, actOne, actTwo],
      headTurn: actTwo,
      lines: [mainLine],
      activeLineId: mainLine.id,
    }),
    meta: { title: PITCH_HISTORY_FIXTURE_TITLE, pitch: PITCH_HISTORY_FIXTURE_PITCH },
  };
}

// --- Backup source fixture (backup flow) ---
//
// Replaces the history campaign as the export/import source. Carries the
// properties the backup assertions pin: a typed Story pitch, character
// traits, four turns with world time in every snapshot, an opening plan call,
// positive prompt metrics with a stored raw output, one pitch history row,
// one save point at the opening turn, and a Main line whose id is the active
// line. Debug (storeRawModelOutput) stays on so the defaults-fill import must
// preserve the campaign's own value against the defaults.

export const BACKUP_SOURCE_TITLE = "The Lantern Tower History";
export const BACKUP_SOURCE_PITCH =
  "A fogbound harbor waits beneath a dark lantern tower while the tide climbs the quay. Follow the harbor warden, the lock keeper, or the red lamp under the quay.";
export const BACKUP_SOURCE_TRAITS = {
  strengths: ["charm", "stealth", "trickery"],
  weakness: "brawling",
};
export const BACKUP_SOURCE_SAVE_POINT = { id: "fixture-save-point-0001", name: "Opening checkpoint" };

export function buildBackupSourceFixture() {
  const ids = createFixtureIds();
  const campaignId = ids.campaignId();
  const openingTurnId = ids.turnId();
  const actOneId = ids.turnId();
  const actTwoId = ids.turnId();
  const actThreeId = ids.turnId();

  const openingTurn = buildFixtureOpeningTurn({
    campaignId,
    turnId: openingTurnId,
    requestId: "req-backup-source-open",
    prose: fixtureLongProse("Rain falls on the river city.", 4),
    records: fixtureRecordsRaw({
      recap: "Rain falls on the river city.",
      scene: { location: "The Lantern Tower harbor", present: [] },
    }),
  });
  const actOne = buildFixtureActTurn({
    campaignId,
    turnId: actOneId,
    parentTurn: openingTurn,
    requestId: "req-backup-source-act-1",
    prose: fixtureLongProse("You search the tower stair.", 4),
    records: fixtureRecordsRaw({
      recap: "You search the tower stair.",
      scene: { location: "The lantern tower stair", present: [], time: { part: "afternoon" } },
    }),
    action: { kind: "do", text: "Search the tower stair." },
  });
  const actTwo = buildFixtureActTurn({
    campaignId,
    turnId: actTwoId,
    parentTurn: actOne,
    requestId: "req-backup-source-act-2",
    prose: fixtureLongProse("The lock keeper looks up.", 4),
    records: fixtureRecordsRaw({
      recap: "The lock keeper looks up.",
      scene: { location: "The lock house", present: [], time: { part: "evening" } },
    }),
    action: { kind: "do", text: "Question the lock keeper." },
  });
  const actThree = buildFixtureActTurn({
    campaignId,
    turnId: actThreeId,
    parentTurn: actTwo,
    requestId: "req-backup-source-act-3",
    prose: fixtureLongProse("The red lamp gutters under the quay.", 4),
    records: fixtureRecordsRaw({
      recap: "The red lamp gutters under the quay.",
      scene: { location: "Under the quay", present: [], time: { part: "night" } },
      suggestions: [{ kind: "do", text: "Follow the red lamp." }],
    }),
    action: { kind: "do", text: "Descend under the quay." },
  });

  const mainLine = fixtureMainLine(ids, openingTurn, actThree);
  const campaign = fixtureCampaignDoc(campaignId, BACKUP_SOURCE_TITLE, {
    openingPlan: BACKUP_SOURCE_PITCH,
    traits: BACKUP_SOURCE_TRAITS,
    storeRawModelOutput: true,
    pitchHistory: [
      {
        at: FIXTURE_NOW,
        notes: "",
        pitch: BACKUP_SOURCE_PITCH,
        model: fixtureModel({ modelName: SCRIPTED_MODEL_ID }),
      },
    ],
    savePoints: [
      {
        id: BACKUP_SOURCE_SAVE_POINT.id,
        name: BACKUP_SOURCE_SAVE_POINT.name,
        // The save point sits at the head turn, matching a campaign that rests
        // on its save-point head, so the import remap assertion (the imported
        // save point turn id differs from the source head turn id) is real.
        turnId: actThreeId,
        createdAt: FIXTURE_NOW,
      },
    ],
  });

  return {
    envelope: buildFixtureEnvelope({
      campaign,
      turns: [openingTurn, actOne, actTwo, actThree],
      headTurn: actThree,
      lines: [mainLine],
      activeLineId: mainLine.id,
    }),
    meta: {
      title: BACKUP_SOURCE_TITLE,
      pitch: BACKUP_SOURCE_PITCH,
      traits: BACKUP_SOURCE_TRAITS,
      savePoint: { id: BACKUP_SOURCE_SAVE_POINT.id, name: BACKUP_SOURCE_SAVE_POINT.name },
    },
  };
}

// --- Story layout fixture (responsive flow) ---
//
// Replaces the story campaign for the 390px Play checks, the phone bar proof,
// the Here & Now and Menu drawer checks, the look-turn follow proof, and the
// 200% text zoom proof. Four turns carry four distinct clock parts (morning
// through night) and changing locations, so article aria-labels expose
// distinct hour parts and scene headings render. The head turn carries Ideas
// suggestions for the phone bar Ideas lifecycle.

export const STORY_LAYOUT_TITLE = "The Lantern Tide";

export function buildStoryLayoutFixture() {
  const ids = createFixtureIds();
  const campaignId = ids.campaignId();
  const openingTurnId = ids.turnId();
  const actOneId = ids.turnId();
  const actTwoId = ids.turnId();
  const actThreeId = ids.turnId();

  const openingTurn = buildFixtureOpeningTurn({
    campaignId,
    turnId: openingTurnId,
    requestId: "req-story-layout-open",
    prose: fixtureLongProse("Rain falls on the river city."),
    records: fixtureRecordsRaw({
      recap: "Rain falls on the river city.",
      scene: { location: "The Lantern Tide harbor at low moon", present: [] },
    }),
  });
  const actOne = buildFixtureActTurn({
    campaignId,
    turnId: actOneId,
    parentTurn: openingTurn,
    requestId: "req-story-layout-act-1",
    prose: fixtureLongProse("You ask Nerissa what she saw at the tower."),
    records: fixtureRecordsRaw({
      recap: "You ask Nerissa what she saw at the tower.",
      scene: { location: "The fish market", present: [], time: { part: "afternoon" } },
      suggestions: [{ kind: "do", text: "Search the market stalls." }],
    }),
    action: { kind: "say", text: "Ask Nerissa what she saw." },
  });
  const actTwo = buildFixtureActTurn({
    campaignId,
    turnId: actTwoId,
    parentTurn: actOne,
    requestId: "req-story-layout-act-2",
    prose: fixtureLongProse("The harbor warden bars the tower door."),
    records: fixtureRecordsRaw({
      recap: "The harbor warden bars the tower door.",
      scene: { location: "The lantern tower door", present: [], time: { part: "evening" } },
      suggestions: [{ kind: "say", text: "Show the brass harbor key." }],
    }),
    action: { kind: "do", text: "Approach the tower door." },
  });
  const actThree = buildFixtureActTurn({
    campaignId,
    turnId: actThreeId,
    parentTurn: actTwo,
    requestId: "req-story-layout-act-3",
    prose: fixtureLongProse("The tide floods the lower streets."),
    records: fixtureRecordsRaw({
      recap: "The tide floods the lower streets.",
      scene: { location: "The flooded lower streets", present: [], time: { part: "night" } },
      suggestions: [
        { kind: "do", text: "Wade to the lock house." },
        { kind: "say", text: "Call for the ferry pilot." },
      ],
    }),
    action: { kind: "do", text: "Enter the flooded streets." },
  });

  const mainLine = fixtureMainLine(ids, openingTurn, actThree);
  const campaign = fixtureCampaignDoc(campaignId, STORY_LAYOUT_TITLE, {
    openingPlan:
      "A fogbound harbor wakes beneath a dark lantern tower. Follow the harbor warden before the tide floods the lower streets.",
  });

  return {
    envelope: buildFixtureEnvelope({
      campaign,
      turns: [openingTurn, actOne, actTwo, actThree],
      headTurn: actThree,
      lines: [mainLine],
      activeLineId: mainLine.id,
    }),
    meta: { title: STORY_LAYOUT_TITLE },
  };
}

// --- Finite lines fixture (responsive flow) ---
//
// Replaces the finite_story campaign for the CP4 story-lines proof, the touch
// focus sites proof, and the earlier-chapter navigation proof. Two chapters:
// chapter 1 runs opening -> act -> a Records close of the main thread (which
// waits for the aftermath turn) -> the aftermath act that ends chapter 1 and
// carries its chapter card; chapter 2 holds one further act as the head. The
// Main line forks at the opening turn and tips at the head, matching a
// normally played campaign before any branch.
//
// The main thread starts at the finale stage so the Records close applies
// (early closes at open or turned are ignored by the production reducer).

export const FINITE_LINES_TITLE = "The Lantern Ledger Ending";

export function buildFiniteLinesFixture() {
  const ids = createFixtureIds();
  const campaignId = ids.campaignId();
  const openingTurnId = ids.turnId();
  const actOneId = ids.turnId();
  const closeTurnId = ids.turnId();
  const aftermathTurnId = ids.turnId();
  const chapterTwoTurnId = ids.turnId();

  const openingTurn = buildFixtureOpeningTurn({
    campaignId,
    turnId: openingTurnId,
    requestId: "req-finite-lines-open",
    prose: fixtureLongProse("Rain falls on the river city.", 4),
    records: fixtureRecordsRaw({
      recap: "Rain falls on the river city.",
      scene: { location: "The river dock", present: [] },
    }),
    mutateSnapshot: (snapshot) => ({
      ...snapshot,
      plan: {
        ...snapshot.plan,
        threads: snapshot.plan.threads.map((thread, index) =>
          index === 0 ? { ...thread, stage: "finale" } : thread,
        ),
      },
    }),
  });
  const actOne = buildFixtureActTurn({
    campaignId,
    turnId: actOneId,
    parentTurn: openingTurn,
    requestId: "req-finite-lines-act-1",
    prose: fixtureLongProse("You follow the ledger clue to the lock house.", 4),
    records: fixtureRecordsRaw({
      recap: "You follow the ledger clue to the lock house.",
      scene: { location: "The lock house", present: [], time: { part: "afternoon" } },
    }),
    action: { kind: "do", text: "Follow the ledger clue." },
  });
  // Records closes the main thread. The production reducer defers the chapter
  // end: this turn keeps chapterEnd null and sets pendingChapterEnd.
  const closeTurn = buildFixtureActTurn({
    campaignId,
    turnId: closeTurnId,
    parentTurn: actOne,
    requestId: "req-finite-lines-close",
    prose: fixtureLongProse("The main thread is resolved.", 4),
    records: fixtureRecordsRaw({
      recap: "The main thread is resolved.",
      scene: { location: "The lock house", present: [], time: { part: "evening" } },
      closedThreads: ["thread:1"],
    }),
    action: { kind: "do", text: "Resolve the main thread." },
  });
  // The aftermath direction ends chapter 1 on this turn and carries the
  // chapter card. The reducer increments the plan chapter to 2.
  const aftermathTurn = buildFixtureActTurn({
    campaignId,
    turnId: aftermathTurnId,
    parentTurn: closeTurn,
    requestId: "req-finite-lines-aftermath",
    prose: fixtureLongProse("The world answers the close.", 4),
    records: fixtureRecordsRaw({
      recap: "The world answers the close.",
      scene: { location: "The old lighthouse", present: [], time: { part: "night" } },
    }),
    action: { kind: "do", text: "Answer the close." },
    direction: { kind: "aftermath" },
    chapterCard: {
      chapter: 1,
      story: 1,
      storyChapter: 1,
      storyEnd: false,
      recaps: ["Rain falls on the river city.", "The main thread is resolved."],
      choice: null,
    },
  });
  const chapterTwoTurn = buildFixtureActTurn({
    campaignId,
    turnId: chapterTwoTurnId,
    parentTurn: aftermathTurn,
    requestId: "req-finite-lines-ch2",
    prose: fixtureLongProse("Chapter two opens under the old lighthouse.", 4),
    records: fixtureRecordsRaw({
      recap: "Chapter two opens under the old lighthouse.",
      scene: { location: "The old lighthouse", present: [], time: { part: "morning" }, days: 1 },
      suggestions: [{ kind: "do", text: "Climb the lighthouse stair." }],
    }),
    action: { kind: "do", text: "Begin chapter two." },
  });

  const mainLine = fixtureMainLine(ids, openingTurn, chapterTwoTurn);
  const campaign = fixtureCampaignDoc(campaignId, FINITE_LINES_TITLE, {
    openingPlan: "A finite harbor story that ends before dawn.",
  });

  return {
    envelope: buildFixtureEnvelope({
      campaign,
      turns: [openingTurn, actOne, closeTurn, aftermathTurn, chapterTwoTurn],
      headTurn: chapterTwoTurn,
      lines: [mainLine],
      activeLineId: mainLine.id,
    }),
    meta: { title: FINITE_LINES_TITLE },
  };
}
