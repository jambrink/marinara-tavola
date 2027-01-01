import { useRef, type ReactNode } from "react";
import type { ThemePreference, ResolvedTheme } from "../reader/tone.ts";
import {
  PAINT_HINT_TEXT,
  type LookPreferences,
  type PaintPreference,
  type TextSizePreference,
  type MotionPreference,
} from "../preferences.ts";
import { motionHintStatusText } from "../motion.ts";
import {
  chapterCombinedTitle,
  factKindLabel,
  learnedOnlyFacts,
  newlyLearnedFacts,
  owedFacts,
  partLabel,
  placeRunsForTurns,
  readerDueLine,
  timeLabel,
  turnChapterRef,
  type RailModel,
} from "../reader/model.ts";
import type { ReaderTurnView } from "../reader/types.ts";
import type { LineSummaryView } from "../api.ts";
import { otherLineChapterCaption } from "../reader/lines.ts";
import { playerQuestStatusLabel, shortPlaceLabel } from "../pure.ts";
import { SpeakerPortrait } from "../art/portrait.tsx";
import { SceneArtFeature } from "../art/scene-art.tsx";
import type { ArtPlaceView, ArtPortraitView } from "../../core/art.ts";

export interface PortraitLightboxRequest {
  key: string;
  title: string;
  location: string;
  alt: string;
  urls: string[];
  /** Figure-first lightbox candidates (newest whole figure, then face sources). */
  figureUrls?: string[];
  startUrl?: string | null;
  failedUrls?: readonly string[];
  figure: boolean;
}

type PersonRow = ReaderTurnView["hereNow"]["people"][number];

// Fade props for one portrait view under an automatic-painting completion:
// only the asset identities that completion installed fade in, keyed by the
// portrait's first candidate URL. Null keys mean no fade.
function autoPortraitFadeProps(
  view: ArtPortraitView | undefined,
  autoFadeKeys: ReadonlySet<string> | null | undefined,
  onAutoFadeDone: ((key: string) => void) | undefined,
): { insertedFade: boolean; onInsertedFadeDone: (() => void) | undefined } {
  const key = view?.urls[0] ?? null;
  return {
    insertedFade: key !== null && (autoFadeKeys?.has(key) ?? false),
    onInsertedFadeDone: key !== null && onAutoFadeDone ? () => onAutoFadeDone(key) : undefined,
  };
}

function TextList({ items, empty }: { items: readonly string[]; empty: string }) {
  if (items.length === 0) return <p className="drawer-meta">{empty}</p>;
  return (
    <ul className="plain-list">
      {items.map((item, index) => (
        <li key={`${index}:${item.slice(0, 24)}`}>{item}</li>
      ))}
    </ul>
  );
}

export function RailBook({
  rail,
  pageTurns,
  activeTurnId,
  onSelectChapter,
  onJumpTurn,
  otherLines = [],
  labelTurns,
  onSelectLine,
  idPrefix = "rail",
}: {
  rail: RailModel;
  pageTurns: readonly ReaderTurnView[];
  activeTurnId: string | null;
  onSelectChapter: (key: string, trigger: HTMLButtonElement) => void;
  onJumpTurn: (turnId: string, trigger: HTMLButtonElement | null) => void;
  otherLines?: readonly LineSummaryView[];
  labelTurns?: readonly ReaderTurnView[];
  onSelectLine?: (lineId: string) => void;
  idPrefix?: string;
}) {
  const runs = placeRunsForTurns(pageTurns);
  const labelSource = labelTurns ?? pageTurns;
  return (
    <div className="rail-book" data-testid={idPrefix === "rail" ? "rail-book" : undefined}>
      {otherLines.length > 0 && onSelectLine ? (
        <div className="rail-lines" data-testid={idPrefix === "rail" ? "rail-other-lines" : undefined}>
          <p className="rail-lines-k">Your other lines</p>
          {otherLines.map((line) => (
            <button
              type="button"
              className="rail-line"
              key={line.id}
              data-line-id={line.id}
              data-testid="rail-other-line"
              onClick={() => onSelectLine(line.id)}
            >
              {line.name}
              <small>{otherLineChapterCaption(line, labelSource)}</small>
            </button>
          ))}
        </div>
      ) : null}
      {rail.stories.map((story) => (
        <section className="rail-story" key={story.story} data-story={story.story}>
          <span className="rail-story-title">{story.label}</span>
          <span className="rail-story-sub">
            {story.chapters.length === 1 ? "1 chapter" : `${story.chapters.length} chapters`} loaded
          </span>
          <ol className="rail-chapters">
            {story.chapters.map((chapter) => (
              <li key={chapter.key}>
                <button
                  type="button"
                  className="chap-btn"
                  data-chapter-key={chapter.key}
                  aria-current={chapter.current ? "page" : undefined}
                  onClick={(event) => onSelectChapter(chapter.key, event.currentTarget)}
                >
                  <small>{chapter.current ? `${chapter.label} · reading` : chapter.label}</small>
                </button>
                {chapter.current ? (
                  <ol className="path" data-testid={idPrefix === "rail" ? "place-path" : undefined}>
                    {runs.map((run) => {
                      const active = activeTurnId !== null && run.turnIds.includes(activeTurnId);
                      const runLabel = shortPlaceLabel(run.location);
                      return (
                        <li key={run.key}>
                          <button
                            type="button"
                            className="place-btn"
                            aria-current={active ? "true" : undefined}
                            onClick={(event) => onJumpTurn(run.firstTurnId, event.currentTarget)}
                          >
                            <span title={runLabel === run.location ? undefined : run.location}>
                              {runLabel}
                            </span>
                            <small>{run.sub}</small>
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                ) : null}
              </li>
            ))}
          </ol>
        </section>
      ))}
      {rail.onEarlierPage ? (
        <p className="rail-hidden-note">Later pages stay hidden while you read here.</p>
      ) : null}
    </div>
  );
}

export function HereNowDrawerBody({
  turn,
  isNow,
  playerName,
  onOpenPerson,
  onBranchFromTurn,
  branchDisabled = false,
  branchDisabledReason = null,
  artEnabled = false,
  portraits = {},
  onOpenPortrait,
  onPaintPerson,
  onCorrectScene,
  onCorrectQuest,
  onCorrectFact,
  onCorrectPerson,
  autoStatusFor,
  autoFadeKeys = null,
  onAutoFadeDone,
}: {
  turn: ReaderTurnView;
  isNow: boolean;
  playerName: string;
  onOpenPerson: (personId: string, trigger: HTMLButtonElement) => void;
  onBranchFromTurn?: (turnId: string, trigger: HTMLButtonElement) => void;
  branchDisabled?: boolean;
  branchDisabledReason?: string | null;
  artEnabled?: boolean;
  portraits?: Record<string, ArtPortraitView>;
  onOpenPortrait?: (entry: PortraitLightboxRequest, trigger: HTMLButtonElement) => void;
  onPaintPerson?: (personId: string, label: string, trigger: HTMLButtonElement) => void;
  onCorrectScene?: (trigger: HTMLElement) => void;
  onCorrectQuest?: (questId: string, label: string, trigger: HTMLElement) => void;
  onCorrectFact?: (factId: string, label: string, trigger: HTMLElement) => void;
  onCorrectPerson?: (personId: string, label: string, trigger: HTMLElement) => void;
  /** Automatic-painting status lines keyed by person id ("player" for you). */
  autoStatusFor?: (personId: string) => ReactNode;
  /** Asset identities the last automatic completion installed (fade-in set). */
  autoFadeKeys?: ReadonlySet<string> | null;
  onAutoFadeDone?: (key: string) => void;
}) {
  const people = turn.hereNow.people;
  const learned = learnedOnlyFacts(turn);
  const owed = owedFacts(turn);
  const dueLine = readerDueLine(turn);
  const ref = turnChapterRef(turn);
  const unknownNote = playerName.trim() ? `Name not known to ${playerName}` : "Name not known";
  const playerPortrait = artEnabled ? portraits["player"] : undefined;
  const playerUrls = playerPortrait?.urls ?? [];
  const locationLabel = shortPlaceLabel(turn.scene.location);

  return (
    <div className="here-now-panel" data-turn-id={turn.id} data-testid="here-now-panel">
      <p
        className="drawer-loc"
        title={locationLabel === turn.scene.location ? undefined : turn.scene.location}
      >
        {locationLabel}
      </p>
      <p className="drawer-meta">
        {timeLabel(turn.scene.time)} · {chapterCombinedTitle(ref.story, ref.chapter)}
      </p>
      {onCorrectScene ? (
        <button
          type="button"
          className="btn secondary small-btn drawer-inline-btn"
          data-testid="correct-scene"
          onClick={(event) => onCorrectScene(event.currentTarget)}
        >
          Correct the scene
        </button>
      ) : null}

      {playerUrls.length > 0 ? (
        <div className="here-player-row" data-testid="here-player-portrait">
          <SpeakerPortrait
            urls={playerUrls}
            alt=""
            ariaLabel="View your portrait"
            faceFraming={playerPortrait?.faceFraming ?? null}
            {...autoPortraitFadeProps(playerPortrait, autoFadeKeys, onAutoFadeDone)}
            onOpen={
              onOpenPortrait
                ? (trigger, shown) =>
                    onOpenPortrait(
                      {
                        key: `player:${turn.id}`,
                        title: playerName.trim() || "You",
                        location: turn.scene.location,
                        alt: "Your portrait",
                        urls: playerUrls,
                        figureUrls: playerPortrait?.figureUrls ?? playerUrls,
                        startUrl: shown.url,
                        failedUrls: shown.failed,
                        figure: true,
                      },
                      trigger,
                    )
                : undefined
            }
          />
          <span className="who-name">You</span>
        </div>
      ) : null}
      {artEnabled && onPaintPerson ? (
        <button
          type="button"
          className="btn secondary small-btn drawer-inline-btn paint-person-button"
          data-testid="paint-player"
          onClick={(event) => onPaintPerson("player", playerName.trim() || "You", event.currentTarget)}
        >
          Paint your portrait
        </button>
      ) : null}
      {autoStatusFor?.("player")}

      <h3>{isNow ? "With you" : `With you at ${timeLabel(turn.scene.time)}`}</h3>
      {people.length === 0 ? (
        <p className="alone-note">Only you here.</p>
      ) : (
        people.map((person) => (
          <HereNowPersonBlock
            key={person.id}
            turn={turn}
            person={person}
            unknownNote={unknownNote}
            portrait={artEnabled && person.known ? portraits[person.id] : undefined}
            onOpenPerson={onOpenPerson}
            onOpenPortrait={onOpenPortrait}
            onPaintPerson={onPaintPerson}
            onCorrectPerson={onCorrectPerson}
            autoStatusFor={autoStatusFor}
            autoFadeKeys={autoFadeKeys}
            onAutoFadeDone={onAutoFadeDone}
          />
        ))
      )}

      {turn.hereNow.quests.map((quest) => (
        <div key={quest.id} className="quest-drawer-block">
          <h3>Quest · {playerQuestStatusLabel(quest.status)}</h3>
          <p className="person-summary">
            <strong>{quest.title}.</strong> {quest.objective}
          </p>
          {quest.stakes ? <p className="drawer-meta">{quest.stakes}</p> : null}
          {quest.due ? <p className="drawer-meta">Due: {timeLabel(quest.due)}</p> : null}
          {onCorrectQuest ? (
            <button
              type="button"
              className="btn secondary small-btn drawer-inline-btn"
              data-testid={`correct-quest-${quest.id}`}
              onClick={(event) => onCorrectQuest(quest.id, quest.title, event.currentTarget)}
            >
              Correct this quest
            </button>
          ) : null}
        </div>
      ))}

      {dueLine ? (
        <>
          <h3>Due</h3>
          <p className="person-summary" data-testid="here-due-line">
            {dueLine.replace(/^Due:\s*/, "")}
          </p>
        </>
      ) : null}

      <h3>Learned</h3>
      {learned.length === 0 ? (
        <p className="drawer-meta">Nothing new learned is noted here.</p>
      ) : (
        <ul className="plain-list">
          {learned.map((fact) => (
            <li key={fact.id} className="fact-row-with-action">
              <span>{fact.text}</span>
              {onCorrectFact ? (
                <button
                  type="button"
                  className="btn secondary small-btn drawer-inline-btn"
                  data-testid={`correct-fact-${fact.id}`}
                  onClick={(event) => onCorrectFact(fact.id, fact.text, event.currentTarget)}
                >
                  Correct
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <h3>Promised and owed</h3>
      {owed.length === 0 ? (
        <p className="drawer-meta">Nothing promised or owed is noted here.</p>
      ) : (
        <ul className="plain-list">
          {owed.map((fact) => (
            <li key={fact.id} className="fact-row-with-action">
              <span>
                {fact.kind === "promise" ? "Promise: " : "Owed: "}
                {fact.text}
                {fact.due ? ` (due ${timeLabel(fact.due)})` : ""}
              </span>
              {onCorrectFact ? (
                <button
                  type="button"
                  className="btn secondary small-btn drawer-inline-btn"
                  data-testid={`correct-fact-${fact.id}`}
                  onClick={(event) => onCorrectFact(fact.id, fact.text, event.currentTarget)}
                >
                  Correct
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <h3>Carrying</h3>
      <TextList items={turn.hereNow.carrying} empty="Nothing noted." />
      {onBranchFromTurn ? (
        <div className="back-row branch-from-row">
          <button
            type="button"
            className="btn secondary"
            data-testid="branch-from-turn-button"
            disabled={branchDisabled}
            onClick={(event) => onBranchFromTurn(turn.id, event.currentTarget)}
          >
            Branch from this turn
          </button>
          {branchDisabled && branchDisabledReason ? (
            <p className="drawer-meta" data-testid="branch-button-reason">
              {branchDisabledReason}
            </p>
          ) : null}
        </div>
      ) : null}
      <p className="sr-only">{chapterCombinedTitle(ref.story, ref.chapter)}</p>
    </div>
  );
}

function HereNowPersonBlock({
  turn,
  person,
  unknownNote,
  portrait,
  onOpenPerson,
  onOpenPortrait,
  onPaintPerson,
  onCorrectPerson,
  autoStatusFor,
  autoFadeKeys = null,
  onAutoFadeDone,
}: {
  turn: ReaderTurnView;
  person: PersonRow;
  unknownNote: string;
  portrait: ArtPortraitView | undefined;
  onOpenPerson: (personId: string, trigger: HTMLButtonElement) => void;
  onOpenPortrait?: (entry: PortraitLightboxRequest, trigger: HTMLButtonElement) => void;
  onPaintPerson?: (personId: string, label: string, trigger: HTMLButtonElement) => void;
  onCorrectPerson?: (personId: string, label: string, trigger: HTMLElement) => void;
  autoStatusFor?: (personId: string) => ReactNode;
  autoFadeKeys?: ReadonlySet<string> | null;
  onAutoFadeDone?: (key: string) => void;
}) {
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const personUrls = portrait?.urls ?? [];
  return (
    <div className="person-block" data-person-id={person.id}>
      <div className="person-big">
        {person.known && personUrls.length > 0 ? (
          <SpeakerPortrait
            urls={personUrls}
            alt=""
            ariaLabel={`View portrait of ${person.label}`}
            faceFraming={portrait?.faceFraming ?? null}
            focusFallbackRef={headingRef}
            {...autoPortraitFadeProps(portrait, autoFadeKeys, onAutoFadeDone)}
            onOpen={
              onOpenPortrait
                ? (trigger, shown) =>
                    onOpenPortrait(
                      {
                        key: `person:${person.id}:${turn.id}`,
                        title: person.label,
                        location: turn.scene.location,
                        alt: `Portrait of ${person.label}`,
                        urls: personUrls,
                        figureUrls: portrait?.figureUrls ?? personUrls,
                        startUrl: shown.url,
                        failedUrls: shown.failed,
                        figure: true,
                      },
                      trigger,
                    )
                : undefined
            }
          />
        ) : null}
        <div>
          <h4 ref={headingRef} tabIndex={-1}>
            {person.label}
          </h4>
          {person.known && person.role ? <span className="person-role">{person.role}</span> : null}
          {!person.known ? <span className="not-known">{unknownNote}</span> : null}
        </div>
      </div>
      {person.known && person.appearance ? <p className="person-summary">{person.appearance}</p> : null}
      {person.notes.length > 0 ? (
        <ul className="plain-list">
          {person.notes.map((note, index) => (
            <li key={index}>{note}</li>
          ))}
        </ul>
      ) : null}
      <button
        type="button"
        className="btn secondary small-btn drawer-inline-btn"
        onClick={(event) => onOpenPerson(person.id, event.currentTarget)}
      >
        Notes about {person.label} →
      </button>
      {person.known && onPaintPerson ? (
        <button
          type="button"
          className="btn secondary small-btn drawer-inline-btn paint-person-button"
          data-testid={`paint-person-${person.id}`}
          onClick={(event) => onPaintPerson(person.id, person.label, event.currentTarget)}
        >
          Paint {person.label}
        </button>
      ) : null}
      {person.known ? autoStatusFor?.(person.id) : null}
      {person.known && onCorrectPerson ? (
        <button
          type="button"
          className="btn secondary small-btn drawer-inline-btn"
          data-testid={`correct-person-${person.id}`}
          onClick={(event) => onCorrectPerson(person.id, person.label, event.currentTarget)}
        >
          Correct this person
        </button>
      ) : null}
    </div>
  );
}

export function PersonDrawerBody({
  turn,
  person,
  personId,
  playerName,
  onOpenPerson,
  artEnabled = false,
  portraits = {},
  onOpenPortrait,
  onPaintPerson,
  onCorrectPerson,
  autoStatusFor,
  autoFadeKeys = null,
  onAutoFadeDone,
}: {
  turn: ReaderTurnView;
  person: PersonRow | null;
  personId: string;
  playerName: string;
  onOpenPerson: (id: string, trigger: HTMLButtonElement) => void;
  artEnabled?: boolean;
  portraits?: Record<string, ArtPortraitView>;
  onOpenPortrait?: (entry: PortraitLightboxRequest, trigger: HTMLButtonElement) => void;
  onPaintPerson?: (personId: string, label: string, trigger: HTMLButtonElement) => void;
  onCorrectPerson?: (personId: string, label: string, trigger: HTMLElement) => void;
  autoStatusFor?: (personId: string) => ReactNode;
  autoFadeKeys?: ReadonlySet<string> | null;
  onAutoFadeDone?: (key: string) => void;
}) {
  const label = person?.label ?? turn.introductions.find((p) => p.npcId === personId)?.label ?? "Person";
  const known = person?.known === true;
  const unknownNote = playerName.trim() ? `Name not known to ${playerName}` : "Name not known";
  const othersHere = turn.hereNow.people.filter((entry) => entry.id !== personId);
  const notes = person?.notes ?? [];
  const personPortrait = artEnabled && known ? portraits[personId] : undefined;
  const personUrls = personPortrait?.urls ?? [];
  const headingRef = useRef<HTMLHeadingElement | null>(null);

  return (
    <div
      className="person-drawer-panel"
      data-turn-id={turn.id}
      data-person-id={personId}
      data-testid="person-drawer-panel"
    >
      <p className="drawer-meta">
        {turn.hereNow.people.some((entry) => entry.id === personId)
          ? "Here at this turn"
          : "Not listed as here"}{" "}
        · {timeLabel(turn.scene.time)}
      </p>
      <div className="person-big">
        {known && personUrls.length > 0 ? (
          <SpeakerPortrait
            urls={personUrls}
            alt=""
            ariaLabel={`View portrait of ${label}`}
            faceFraming={personPortrait?.faceFraming ?? null}
            focusFallbackRef={headingRef}
            {...autoPortraitFadeProps(personPortrait, autoFadeKeys, onAutoFadeDone)}
            onOpen={
              onOpenPortrait
                ? (trigger, shown) =>
                    onOpenPortrait(
                      {
                        key: `person:${personId}:${turn.id}`,
                        title: label,
                        location: turn.scene.location,
                        alt: `Portrait of ${label}`,
                        urls: personUrls,
                        figureUrls: personPortrait?.figureUrls ?? personUrls,
                        startUrl: shown.url,
                        failedUrls: shown.failed,
                        figure: true,
                      },
                      trigger,
                    )
                : undefined
            }
          />
        ) : null}
        <div>
          <h4 ref={headingRef} tabIndex={-1}>
            {label}
          </h4>
          {known && person?.role ? <span className="person-role">{person.role}</span> : null}
          {!known ? <span className="not-known">{unknownNote}</span> : null}
        </div>
      </div>
      {known && person?.appearance ? <p className="person-summary">{person.appearance}</p> : null}
      {known && onPaintPerson ? (
        <button
          type="button"
          className="btn secondary small-btn drawer-inline-btn paint-person-button"
          data-testid={`paint-person-${personId}`}
          onClick={(event) => onPaintPerson(personId, label, event.currentTarget)}
        >
          Paint {label}
        </button>
      ) : null}
      {known ? autoStatusFor?.(personId) : null}
      {known && onCorrectPerson ? (
        <button
          type="button"
          className="btn secondary small-btn drawer-inline-btn"
          data-testid={`correct-person-${personId}`}
          onClick={(event) => onCorrectPerson(personId, label, event.currentTarget)}
        >
          Correct this person
        </button>
      ) : null}
      <h3>Notes from public facts</h3>
      <TextList items={notes} empty="No public notes about this person at this turn." />
      {othersHere.length > 0 ? (
        <>
          <h3>Also here at this turn</h3>
          <div className="here-chips">
            {othersHere.map((other) => (
              <button
                type="button"
                className="chip"
                key={other.id}
                onClick={(event) => onOpenPerson(other.id, event.currentTarget)}
              >
                <span>{other.label}</span>
              </button>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}

function LookSegmentGroup<T extends string>({
  label,
  testId,
  value,
  options,
  onSelect,
}: {
  label: string;
  testId: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string; testId: string }>;
  onSelect: (value: T) => void;
}) {
  return (
    <div className="seg" role="group" aria-label={label} data-testid={testId}>
      {options.map((option) => (
        <button
          type="button"
          key={option.value}
          data-testid={option.testId}
          aria-pressed={option.value === value}
          onClick={() => onSelect(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function LookDrawerBody({
  prefs,
  resolvedTheme,
  hostReduce,
  deviceReduce,
  onChange,
}: {
  prefs: LookPreferences;
  resolvedTheme: ResolvedTheme;
  hostReduce: boolean | null;
  deviceReduce: boolean;
  onChange: (patch: Partial<LookPreferences>) => void;
}) {
  const themeOptions: { value: ThemePreference; label: string; testId: string }[] = [
    { value: "dark", label: "Dark", testId: "theme-dark" },
    { value: "light", label: "Light", testId: "theme-light" },
    { value: "auto", label: "Auto", testId: "theme-auto" },
  ];
  const motionOptions: { value: MotionPreference; label: string; testId: string }[] = [
    { value: "match", label: "Match Marinara", testId: "motion-match" },
    { value: "on", label: "On", testId: "motion-on" },
  ];
  const paintOptions: { value: PaintPreference; label: string; testId: string }[] = [
    { value: "off", label: "Off", testId: "paint-off" },
    { value: "sharp", label: "Sharp", testId: "paint-sharp" },
    { value: "light", label: "Soft", testId: "paint-light" },
    { value: "medium", label: "Blurred", testId: "paint-medium" },
    { value: "heavy", label: "Haze", testId: "paint-heavy" },
  ];
  const textSizeOptions: { value: TextSizePreference; label: string; testId: string }[] = [
    { value: "standard", label: "Standard", testId: "size-standard" },
    { value: "large", label: "Larger", testId: "size-large" },
  ];

  return (
    <div data-testid="look-panel">
      <p className="look-intro">How the story looks on this device.</p>
      <fieldset className="look-group">
        <legend>Theme</legend>
        <LookSegmentGroup
          label="Theme"
          testId="theme-seg"
          value={prefs.theme}
          options={themeOptions}
          onSelect={(theme) => onChange({ theme })}
        />
        <p className="look-hint">
          Auto follows your system light or dark setting. Currently{" "}
          {resolvedTheme === "dark" ? "Dark" : "Light"}.
        </p>
      </fieldset>

      <fieldset className="look-group">
        <legend>Pictures</legend>
        <LookSegmentGroup
          label="Pictures"
          testId="art-seg"
          value={prefs.art ? "on" : "off"}
          options={[
            { value: "on", label: "Show", testId: "art-on" },
            { value: "off", label: "Hide", testId: "art-off" },
          ]}
          onSelect={(value) => onChange({ art: value === "on" })}
        />
        <p className="look-hint">
          Portraits and scene paintings. Hidden, the story is words only. A story without art looks the same.
        </p>
      </fieldset>

      {prefs.art ? (
        <fieldset className="look-group" data-testid="paint-group">
          <legend>Painting behind the words</legend>
          <LookSegmentGroup
            label="Painting behind the words"
            testId="paint-seg"
            value={prefs.paint}
            options={paintOptions}
            onSelect={(paint) => onChange({ paint })}
          />
          <p className="look-hint" data-testid="paint-hint">
            {PAINT_HINT_TEXT[prefs.paint]}
          </p>
        </fieldset>
      ) : null}

      <fieldset className="look-group">
        <legend>Story text</legend>
        <LookSegmentGroup
          label="Story text size"
          testId="size-seg"
          value={prefs.textSize}
          options={textSizeOptions}
          onSelect={(textSize) => onChange({ textSize })}
        />
        <p className="look-sample" data-testid="look-sample">
          “Lamp one was tonight, and it went out quiet.”
        </p>
      </fieldset>

      <fieldset className="look-group">
        <legend>Ideas</legend>
        <LookSegmentGroup
          label="Ideas hidden preference"
          testId="ideas-pref-seg"
          value={prefs.ideasHidden ? "hidden" : "show"}
          options={[
            { value: "show", label: "Shown", testId: "ideas-shown" },
            { value: "hidden", label: "Hidden", testId: "ideas-hidden" },
          ]}
          onSelect={(value) => onChange({ ideasHidden: value === "hidden" })}
        />
        <p className="look-hint">
          Shown restores the Ideas button above the box, collapsed. Hidden removes that button from the
          writing bar on this device. Only these buttons change this setting.
        </p>
      </fieldset>

      <fieldset className="look-group">
        <legend>Play notes</legend>
        <LookSegmentGroup
          label="Play notes"
          testId="playnotes-seg"
          value={prefs.playNotes ? "on" : "off"}
          options={[
            { value: "on", label: "On", testId: "playnotes-on" },
            { value: "off", label: "Off", testId: "playnotes-off" },
          ]}
          onSelect={(value) => onChange({ playNotes: value === "on" })}
        />
        <p className="look-hint">
          Show rating and note controls on Play. Notes and ratings stay saved by turn while hidden.
        </p>
      </fieldset>

      <fieldset className="look-group">
        <legend>First-time hints</legend>
        <LookSegmentGroup
          label="First-time hints"
          testId="hints-seg"
          value={prefs.hints ? "on" : "off"}
          options={[
            { value: "on", label: "On", testId: "hints-on" },
            { value: "off", label: "Off", testId: "hints-off" },
          ]}
          onSelect={(value) => onChange({ hints: value === "on" })}
        />
        <p className="look-hint">
          Show short tips when a feature is on screen. Using the feature or pressing Got it hides that tip for
          good.
        </p>
      </fieldset>

      <fieldset className="look-group">
        <legend>Reduce motion and effects</legend>
        <LookSegmentGroup
          label="Reduce motion and effects"
          testId="motion-seg"
          value={prefs.motion}
          options={motionOptions}
          onSelect={(motion) => onChange({ motion })}
        />
        <p className="look-hint" data-testid="motion-hint">
          {motionHintStatusText(prefs.motion, hostReduce, deviceReduce)}
        </p>
        <p className="look-hint dim">
          On: places and pages change at once, and Ideas and dice do not animate.
        </p>
      </fieldset>
    </div>
  );
}

export function DrawerScaffoldNote({ children }: { children: ReactNode }) {
  return <p className="drawer-meta">{children}</p>;
}

export function PinnedNotesForTurn({
  turn,
  allTurns,
  hasOlderUnloaded,
}: {
  turn: ReaderTurnView;
  allTurns: readonly ReaderTurnView[];
  hasOlderUnloaded: boolean;
}) {
  const facts = newlyLearnedFacts(turn, allTurns, hasOlderUnloaded).filter(
    (fact) => fact.kind !== "promise" && fact.kind !== "debt",
  );
  const body: ReactNode = facts.map((fact) => (
    <div className="note" key={fact.id}>
      <span className="note-kicker">{factKindLabel(fact.kind)}</span>
      <p>{fact.text}</p>
    </div>
  ));
  return (
    <>
      <div className="turn-notes-margin">{body}</div>
      {facts.length > 0 ? (
        <details className="notes-fold">
          <summary>+ {facts.length} noted here</summary>
          {body}
        </details>
      ) : null}
    </>
  );
}

export function SceneHeadingView({
  turn,
  onOpenHereThen,
  artEnabled = false,
  place = null,
  onOpenSceneArt,
  onPaintPlace,
  autoStatus = null,
  autoFadeKeys = null,
  onAutoFadeDone,
}: {
  turn: ReaderTurnView;
  onOpenHereThen: (turnId: string, trigger: HTMLButtonElement) => void;
  artEnabled?: boolean;
  place?: ArtPlaceView | null;
  onOpenSceneArt?: (place: ArtPlaceView, trigger: HTMLButtonElement) => void;
  onPaintPlace?: (trigger: HTMLButtonElement) => void;
  /** The automatic-painting status line for this place's Paint control. */
  autoStatus?: ReactNode;
  /** Asset identities the last automatic completion installed (fade-in set). */
  autoFadeKeys?: ReadonlySet<string> | null;
  onAutoFadeDone?: (key: string) => void;
}) {
  const ref = turnChapterRef(turn);
  const locationLabel = shortPlaceLabel(turn.scene.location);
  return (
    <header className="scene-head" data-turn-id={turn.id}>
      <p className="scene-time">
        <button
          type="button"
          className="scene-time-link"
          tabIndex={-1}
          aria-hidden="true"
          title="Here & Now as it was then"
          data-testid="scene-time-target"
          onClick={(event) => onOpenHereThen(turn.id, event.currentTarget)}
        >
          Day {turn.scene.time.day} · {partLabel(turn.scene.time.part)}
        </button>
      </p>
      <h2
        className="scene-title"
        title={locationLabel === turn.scene.location ? undefined : turn.scene.location}
      >
        {locationLabel}
      </h2>
      <p className="scene-loc">{chapterCombinedTitle(ref.story, ref.chapter)}</p>
      {artEnabled && place && onOpenSceneArt ? (
        <SceneArtFeature
          place={place}
          location={turn.scene.location}
          onOpen={(trigger) => onOpenSceneArt(place, trigger)}
          insertedFade={autoFadeKeys?.has(place.assetId) ?? false}
          onInsertedFadeDone={onAutoFadeDone ? () => onAutoFadeDone(place.assetId) : undefined}
        />
      ) : null}
      {artEnabled && onPaintPlace ? (
        <button
          type="button"
          className="scene-paint-link"
          data-testid="paint-place"
          onClick={(event) => onPaintPlace(event.currentTarget)}
        >
          {place ? "Reuse or paint place" : "Paint place"}
        </button>
      ) : null}
      {autoStatus}
    </header>
  );
}
