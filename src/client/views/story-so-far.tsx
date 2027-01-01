import type { RefObject } from "react";
import {
  MAX_FIND_QUERY_CHARS,
  findEmptySearchCopy,
  findPartialScopeText,
  findSearchHint,
  shortPlaceLabel,
  storySoFarRecapRows,
  type FindItem,
  type FindSearchResult,
  type FindSourceTurn,
  type ReadLineMark,
} from "../pure.ts";
import { chapterCombinedTitle, placeRunsForTurns, type ReaderChapterPage } from "../reader/model.ts";
import { HighlightedText } from "./shared.tsx";

export function FindBar({
  query,
  onQueryChange,
  onClear,
  inputRef,
  isLiveView,
}: {
  query: string;
  onQueryChange: (next: string) => void;
  onClear: () => void;
  inputRef: RefObject<HTMLInputElement | null>;
  isLiveView: boolean;
}) {
  return (
    <div className="find-bar" role="search" aria-label="Find in Story so far" data-testid="find-bar">
      <div className="find-row">
        <label className="find-label" htmlFor="tavola-find-input">
          Find
        </label>
        <input
          ref={inputRef}
          className="find-input"
          id="tavola-find-input"
          type="text"
          data-testid="find-input"
          autoComplete="off"
          spellCheck={false}
          maxLength={MAX_FIND_QUERY_CHARS}
          placeholder="Name, place or thing"
          aria-describedby="tavola-find-hint"
          value={query}
          onChange={(event) => onQueryChange(event.target.value.slice(0, MAX_FIND_QUERY_CHARS))}
        />
        <button
          type="button"
          className="btn secondary small-btn"
          data-testid="find-clear"
          hidden={!query}
          onClick={onClear}
        >
          Clear
        </button>
      </div>
      <p className="look-hint find-hint" id="tavola-find-hint" data-testid="find-hint">
        {findSearchHint(isLiveView)}
      </p>
    </div>
  );
}

export function StorySoFarDrawerBody({
  page,
  chainTurns,
  readMark,
  readingTurnId,
  isLiveView,
  findQuery,
  findResult,
  findTokens,
  olderLoading,
  olderError,
  hasOlderUnloaded,
  searchedRecaps,
  reachedPageTurnCount,
  oldestSearchedStoryPoint,
  onLoadMoreOlder,
  onRetryOlder,
  jumpError,
  onRetryJump,
  onJumpTurn,
  onSelectFindItem,
  canOpenWelcomeBack,
  onOpenWelcomeBack,
  onCopyChapter,
  onDownloadChapter,
  onDownloadLoaded,
}: {
  page: ReaderChapterPage;
  chainTurns: readonly FindSourceTurn[];
  readMark: ReadLineMark | null;
  readingTurnId: string | null;
  isLiveView: boolean;
  findQuery: string;
  findResult: FindSearchResult;
  findTokens: readonly string[];
  olderLoading: boolean;
  olderError: string | null;
  hasOlderUnloaded: boolean;
  searchedRecaps: number;
  reachedPageTurnCount: number;
  oldestSearchedStoryPoint: number | null;
  onLoadMoreOlder: () => void;
  onRetryOlder: () => void;
  jumpError: string | null;
  onRetryJump: (() => void) | null;
  onJumpTurn: (turnId: string, trigger: HTMLButtonElement | null) => void;
  onSelectFindItem: (item: FindItem, trigger: HTMLButtonElement) => void;
  canOpenWelcomeBack: boolean;
  onOpenWelcomeBack: (trigger: HTMLButtonElement) => void;
  onCopyChapter: () => void;
  onDownloadChapter: () => void;
  onDownloadLoaded: () => void;
}) {
  const searching = findQuery.trim().length > 0;
  const rows = storySoFarRecapRows(chainTurns, page.turns, readMark, readingTurnId);
  // No-spoiler tightening over r20: Places and their jump targets only include
  // Turns the shared read mark says the player has read.
  const readRowIds = new Set(rows.filter((row) => row.read).map((row) => row.turnId));
  const runs = placeRunsForTurns(page.turns.filter((turn) => readRowIds.has(turn.id)));

  const partialOlderNote = olderError ? null : olderLoading ? (
    <p className="drawer-meta" data-testid="find-older-loading">
      Loading earlier chapters… Matches update as chapters load.
    </p>
  ) : hasOlderUnloaded ? (
    <div className="find-older-note">
      <p className="drawer-meta" data-testid="find-partial-note">
        {findPartialScopeText({ searchedRecaps, reachedPageTurnCount, oldestSearchedStoryPoint })} Load
        earlier chapters to search the omitted window.
      </p>
      <button
        type="button"
        className="btn secondary small-btn"
        data-testid="find-load-older"
        onClick={onLoadMoreOlder}
      >
        Load more earlier chapters
      </button>
    </div>
  ) : null;

  return (
    <div data-testid="story-so-far-panel">
      {searching ? (
        <>
          {partialOlderNote}
          {olderError ? (
            <div className="stream-error" data-testid="find-older-error">
              <p>{olderError}</p>
              <p className="drawer-meta">
                Showing matches in the chapters already loaded. Retry to load the remaining chapters.
              </p>
              <button
                type="button"
                className="btn secondary small-btn"
                data-testid="find-older-retry"
                onClick={onRetryOlder}
              >
                Retry
              </button>
            </div>
          ) : null}
          {jumpError ? (
            <div className="stream-error" data-testid="find-jump-error">
              <p>{jumpError}</p>
              {onRetryJump ? (
                <button
                  type="button"
                  className="btn secondary small-btn"
                  data-testid="find-jump-retry"
                  onClick={onRetryJump}
                >
                  Retry
                </button>
              ) : null}
            </div>
          ) : null}
          {findResult.totalMatches === 0 ? (
            <div className="find-empty" data-testid="find-empty">
              <p className="drawer-loc">
                No matches for “{findQuery.trim().slice(0, MAX_FIND_QUERY_CHARS)}”.
              </p>
              <p className="drawer-meta">
                {findEmptySearchCopy(isLiveView)} Try a shorter word, or press Clear to browse Story so far.
              </p>
              {hasOlderUnloaded ? (
                <p className="drawer-meta" data-testid="find-empty-scope">
                  {findPartialScopeText({ searchedRecaps, reachedPageTurnCount, oldestSearchedStoryPoint })}{" "}
                  Not a global no-match until earlier chapters finish loading.
                </p>
              ) : null}
            </div>
          ) : (
            <div data-testid="find-results" data-total-matches={findResult.totalMatches}>
              {findResult.groups.map((group, groupIndex) => (
                <section key={group.key} data-find-group={group.key}>
                  <h3 className={`find-group-h${groupIndex === 0 ? " first" : ""}`}>{group.title}</h3>
                  <ul className="recap-list">
                    {group.items.map((item) => (
                      <li key={item.key}>
                        <button
                          type="button"
                          className="recap-btn find-result-btn"
                          data-testid="find-result"
                          data-find-group={group.key}
                          data-turn-id={item.action.turnId}
                          onClick={(event) => onSelectFindItem(item, event.currentTarget)}
                        >
                          <span className="recap-meta">
                            <HighlightedText text={item.meta} tokens={findTokens} />
                          </span>
                          <span className="recap-text">
                            {item.sub !== undefined && item.sub.length > 0 ? (
                              <>
                                <b>
                                  <HighlightedText text={item.text} tokens={findTokens} />
                                </b>
                                {" · "}
                                <HighlightedText text={item.sub} tokens={findTokens} />
                              </>
                            ) : (
                              <HighlightedText text={item.text} tokens={findTokens} />
                            )}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                  {group.total > group.items.length ? (
                    <p className="drawer-meta" data-testid="find-group-truncated">
                      Showing {group.items.length} of {group.total}. Try a more specific word.
                    </p>
                  ) : null}
                </section>
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          <p className="drawer-meta">{chapterCombinedTitle(page.story, page.chapter)}</p>
          <p className="standing-note">
            Learned and Carrying notes stay pinned at the turn they happened. Scroll up to reread.
          </p>
          {canOpenWelcomeBack ? (
            <div className="back-row">
              <button
                type="button"
                className="drawer-link"
                data-testid="welcome-back-open-button"
                onClick={(event) => onOpenWelcomeBack(event.currentTarget)}
              >
                Welcome back
              </button>
            </div>
          ) : null}
          {jumpError ? (
            <div className="stream-error" data-testid="find-jump-error">
              <p>{jumpError}</p>
              {onRetryJump ? (
                <button
                  type="button"
                  className="btn secondary small-btn"
                  data-testid="find-jump-retry"
                  onClick={onRetryJump}
                >
                  Retry
                </button>
              ) : null}
            </div>
          ) : null}
          {runs.length > 0 ? (
            <>
              <h3>Places</h3>
              <div className="place-row">
                {runs.map((run) => {
                  const runLabel = shortPlaceLabel(run.location);
                  return (
                    <button
                      type="button"
                      className="btn secondary small-btn"
                      key={run.key}
                      title={runLabel === run.location ? undefined : run.location}
                      onClick={(event) => onJumpTurn(run.firstTurnId, event.currentTarget)}
                    >
                      {runLabel}
                    </button>
                  );
                })}
              </div>
            </>
          ) : null}
          <h3>Turn recaps</h3>
          {rows.length === 0 ? (
            <p className="drawer-meta">No turns on this page yet.</p>
          ) : (
            <ul className="recap-list">
              {rows.map((row) => (
                <li key={row.turnId}>
                  <button
                    type="button"
                    className="recap-btn"
                    data-testid="story-so-far-recap"
                    data-turn-id={row.turnId}
                    data-read={row.read ? "true" : "false"}
                    aria-current={row.current ? "true" : undefined}
                    onClick={(event) => onJumpTurn(row.turnId, event.currentTarget)}
                  >
                    <span className="recap-meta">
                      {row.meta}
                      {row.current ? " · Reading here" : ""}
                    </span>
                    <span className="recap-text">
                      {row.recap !== null ? (
                        row.recap
                      ) : (
                        <span className="recap-locked">Read this turn to see its recap.</span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <h3>Save as text</h3>
          <p className="look-hint">
            Markdown with your lines, stored roll lines, and story prose. Notes and hidden GM data are not
            included.
          </p>
          <div className="export-row">
            <button
              type="button"
              className="btn secondary"
              data-testid="copy-chapter-button"
              onClick={onCopyChapter}
            >
              Copy this chapter
            </button>
            <button
              type="button"
              className="btn secondary"
              data-testid="export-chapter-button"
              onClick={onDownloadChapter}
            >
              This chapter (.md)
            </button>
            <button
              type="button"
              className="btn secondary"
              data-testid="export-loaded-button"
              onClick={onDownloadLoaded}
            >
              Loaded pages (.md)
            </button>
          </div>
        </>
      )}
    </div>
  );
}
