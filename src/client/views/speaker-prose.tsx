import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { SpeakerFace } from "../art/portrait.tsx";
import { speakerFaceQForParagraph, type SpeakerFaceResolution } from "../art/speaker-face.ts";
import {
  SPEAKER_QUOTE_LINK_INSTRUCTION,
  speakerNameLinesForParagraphs,
  speakerPendingFocusAction,
  speakerProseParagraphs,
  speakerProseParagraphQs,
  speakerQuoteKeyAction,
  storyParagraphs,
  type ParagraphNameLine,
  type SpeakerCorrectionChoice,
  type SpeakerCorrectionState,
  type SpeakerNameEntry,
  type SpeakerNamePerson,
  type SpeakerProsePiece,
} from "../pure.ts";

export interface SpeakerProseQuote {
  q: number;
  label: string;
  choices?: readonly SpeakerCorrectionChoice[];
}

export interface SpeakerProseCorrection {
  correction: SpeakerCorrectionState;
  onCorrect: (q: number, speaker: string) => void;
}

export interface SpeakerProseProps {
  prose: string;
  testId?: string;
  colorQuotes?: boolean;
  // Ready quote display rows (q + label, optional choices), in q order. Null
  // or empty renders the plain unlabelled path.
  quotes: readonly SpeakerProseQuote[] | null;
  // People from the same viewed Turn for name-line resolution.
  people: readonly SpeakerNamePerson[];
  // Face candidate resolutions by quote number.
  faceResolutions?: Readonly<Record<number, SpeakerFaceResolution>> | null;
  // Interactive mode wires correction links, name-line buttons, and face
  // lightbox buttons. Read-only mode renders the same book-style layout with
  // plain quote text, static name lines, and decorative faces.
  interactive?: boolean;
  // Correction state and handler (interactive only).
  correction?: SpeakerProseCorrection | null;
  // Name-line activation (interactive only): opens the Person drawer for a
  // known NPC or Here & Now for You.
  onOpenName?: ((entry: SpeakerNameEntry, trigger: HTMLElement) => void) | null;
  // Face activation (interactive only): opens the ArtLightbox in figure mode.
  // shown carries the face's current candidate URL and failed set so the
  // lightbox starts on the candidate the face was already showing.
  onOpenFace?:
    | ((
        resolution: SpeakerFaceResolution,
        q: number,
        shown: { url: string; failed: readonly string[] },
        trigger: HTMLButtonElement,
      ) => void)
    | null;
  afterParagraph?: ((index: number) => ReactNode) | undefined;
}

// Groups consecutive pieces by quote attribution so one quote's words render
// inside a single wrapper element.
interface PieceGroup {
  quoteQ: number | null;
  pieces: SpeakerProsePiece[];
}

function groupPieces(pieces: readonly SpeakerProsePiece[]): PieceGroup[] {
  const groups: PieceGroup[] = [];
  for (const piece of pieces) {
    const last = groups[groups.length - 1];
    if (last !== undefined && last.quoteQ === piece.quoteQ) {
      last.pieces.push(piece);
    } else {
      groups.push({ quoteQ: piece.quoteQ, pieces: [piece] });
    }
  }
  return groups;
}

// Renders one piece's text with its italic flag and optional quote colouring.
function renderPieceText(piece: SpeakerProsePiece, colorQuotes: boolean, key: number): ReactNode {
  const className = colorQuotes && piece.quoteQ !== null ? "q" : undefined;
  return piece.italic ? (
    <em key={key} className={className}>
      {piece.text}
    </em>
  ) : (
    <span key={key} className={className}>
      {piece.text}
    </span>
  );
}

// Stable unique id prefix for the hidden instruction element. The host React
// shim does not export useId, so a module-level counter assigns one id per
// mounted SpeakerProseView instance.
let speakerProseInstanceCounter = 0;

// Book-style speaker prose: a quiet uppercase name line above each paragraph
// that has known speakers, the quote words themselves as silent correction
// links (interactive) or plain text (read-only), and an optional floated
// face when every attributed quote in the paragraph resolves to one speaker.
// With no quotes the DOM is byte-for-byte the unlabelled structure.
export function SpeakerProseView({
  prose,
  testId,
  colorQuotes = false,
  quotes,
  people,
  faceResolutions = null,
  interactive = false,
  correction = null,
  onOpenName = null,
  onOpenFace = null,
  afterParagraph,
}: SpeakerProseProps) {
  const [openQ, setOpenQ] = useState<number | null>(null);
  const activeQuotes = quotes !== null && quotes.length > 0 ? quotes : null;
  const instructionIdRef = useRef<string | null>(null);
  if (instructionIdRef.current === null) {
    speakerProseInstanceCounter += 1;
    instructionIdRef.current = `speaker-quote-instruction-${speakerProseInstanceCounter}`;
  }
  const instructionId = instructionIdRef.current;

  // Focus restore for corrections. Choosing a choice removes the focused
  // choice button, and saving disables the quote link, so focus can drop to
  // the document body. When that correction settles, focus returns to the
  // corrected quote link, but only when focus was lost; a player who
  // deliberately moved focus elsewhere keeps it.
  const quoteLinkRefs = useRef(new Map<number, HTMLSpanElement>());
  const dialogRefs = useRef(new Map<number, HTMLSpanElement>());
  const restoreFocusQRef = useRef<number | null>(null);
  // Pending focus move after a dialog open/close state change. Set by the key
  // handler, kept by the effect below until the target exists and holds focus.
  const pendingFocusRef = useRef<{ q: number; target: "quote" | "first-choice" } | null>(null);

  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (pending === null) return;
    if (!interactive || correction === null) {
      pendingFocusRef.current = null;
      return;
    }
    const quoteLink = quoteLinkRefs.current.get(pending.q);
    if (quoteLink === undefined) {
      pendingFocusRef.current = null;
      return;
    }
    const dialog = dialogRefs.current.get(pending.q);
    const target =
      pending.target === "quote"
        ? quoteLink
        : dialog?.querySelector<HTMLButtonElement>("button.tavola-speaker-choice:not(:disabled)");
    const root = quoteLink.getRootNode();
    const shadowRoot = root instanceof ShadowRoot ? root : null;
    const host = shadowRoot?.host ?? null;
    const active = shadowRoot !== null ? shadowRoot.activeElement : document.activeElement;
    const focusIsLost =
      active === null
        ? document.activeElement === null ||
          document.activeElement === document.body ||
          document.activeElement === document.documentElement ||
          document.activeElement === host
        : active === document.body || active === host || !active.isConnected;
    // Focus is still at its starting point when it never left the quote link or
    // was lost. For a quote return it can also still sit inside the open dialog
    // when an earlier commit's effect runs before the close commit.
    const activeIsOrigin =
      focusIsLost ||
      active === quoteLink ||
      (pending.target === "quote" && dialog !== undefined && active !== null && dialog.contains(active));
    const action = speakerPendingFocusAction({
      targetReady: target != null && target.isConnected && target.closest("[inert]") === null,
      activeIsTarget: target != null && active === target,
      activeIsOrigin,
    });
    if (action === "wait") return;
    if (action === "clear" || target == null) {
      pendingFocusRef.current = null;
      return;
    }
    target.focus();
    const afterActive = shadowRoot !== null ? shadowRoot.activeElement : document.activeElement;
    if (afterActive === target) {
      pendingFocusRef.current = null;
    }
  });

  useEffect(() => {
    const q = restoreFocusQRef.current;
    if (q === null) return;
    if (!interactive || correction === null) {
      restoreFocusQRef.current = null;
      return;
    }
    if (correction.correction.savingQs.includes(q)) return;
    restoreFocusQRef.current = null;
    const link = quoteLinkRefs.current.get(q);
    if (link === undefined) return;
    const root = link.getRootNode();
    const shadowActive = root instanceof ShadowRoot ? root.activeElement : null;
    const host = root instanceof ShadowRoot ? root.host : null;
    const documentActive = document.activeElement;
    const focusLost =
      shadowActive === null &&
      (documentActive === null || documentActive === document.body || documentActive === host);
    if (focusLost) link.focus();
  });

  // Applies one key result from the pure speakerQuoteKeyAction helper: updates
  // the open dialog and queues or clears the focus move after the DOM commits.
  const applyKeyResult = (result: ReturnType<typeof speakerQuoteKeyAction>, q: number): boolean => {
    if (!result.handled) return false;
    setOpenQ(result.openQ);
    pendingFocusRef.current = result.focusTarget === null ? null : { q, target: result.focusTarget };
    return true;
  };

  // Unlabelled fast path: byte-for-byte the plain prose structure.
  if (activeQuotes === null) {
    const paragraphs = storyParagraphs(prose);
    return (
      <div className="tavola-story" data-testid={testId}>
        {paragraphs.map((paragraph, index) => (
          <p key={index}>
            {paragraph.segments.map((segment, segmentIndex) =>
              segment.italic ? (
                <em key={segmentIndex}>{segment.text}</em>
              ) : (
                <span key={segmentIndex}>{segment.text}</span>
              ),
            )}
          </p>
        ))}
      </div>
    );
  }

  const labelByQ = new Map(activeQuotes.map((quote) => [quote.q, quote.label]));
  const quoteByQ = new Map(activeQuotes.map((quote) => [quote.q, quote]));
  const paragraphs = speakerProseParagraphs(
    prose,
    activeQuotes.map((quote) => quote.q),
  );
  const paragraphQuotes = paragraphs.map((paragraph) =>
    speakerProseParagraphQs(paragraph).flatMap((q) => {
      const label = labelByQ.get(q);
      return label === undefined ? [] : [{ q, label }];
    }),
  );
  const nameLines = speakerNameLinesForParagraphs(paragraphQuotes, people);

  const renderNameLine = (line: ParagraphNameLine, paragraphIndex: number): ReactNode => {
    if (line.names.length === 0) return null;
    // A continuing speaker's name line is screen-reader-only text with no
    // focusable descendants: the visible repeat is dropped but the name stays
    // available to assistive technology. Interactive name buttons render only
    // on visible name lines.
    if (line.continuing) {
      return (
        <span className="speaker sr-only" data-testid={`speaker-nameline-p${paragraphIndex}`}>
          {line.names.map((entry) => entry.label).join(" · ")}
        </span>
      );
    }
    const content = line.names.map((entry, entryIndex) => (
      <Fragment key={entry.personId}>
        {entryIndex > 0 ? <span className="speaker-sep"> · </span> : null}
        {interactive && onOpenName !== null ? (
          <button
            type="button"
            className="speaker-name"
            data-testid={`speaker-name-p${paragraphIndex}-${entry.personId}`}
            onClick={(event) => onOpenName(entry, event.currentTarget)}
          >
            {entry.label}
          </button>
        ) : (
          <span className="speaker-name">{entry.label}</span>
        )}
      </Fragment>
    ));
    return (
      <span className="speaker" data-testid={`speaker-nameline-p${paragraphIndex}`}>
        {content}
      </span>
    );
  };

  const renderQuoteGroup = (group: PieceGroup, groupIndex: number): ReactNode => {
    const pieces = group.pieces.map((piece, pieceIndex) => renderPieceText(piece, colorQuotes, pieceIndex));
    if (group.quoteQ === null) {
      return <Fragment key={groupIndex}>{pieces}</Fragment>;
    }
    const q = group.quoteQ;
    const quote = quoteByQ.get(q);
    if (!interactive || quote === undefined || correction === null) {
      // Read-only: plain quote text, no correction link.
      return <Fragment key={groupIndex}>{pieces}</Fragment>;
    }
    const saving = correction.correction.savingQs.includes(q);
    const error = correction.correction.errors[q] ?? null;
    const dialogOpen = openQ === q;
    return (
      <Fragment key={groupIndex}>
        <span
          role="button"
          tabIndex={saving ? -1 : 0}
          aria-haspopup="dialog"
          aria-expanded={dialogOpen}
          aria-describedby={instructionId}
          className="speaker-quote-link"
          data-testid={`speaker-label-q${q}`}
          ref={(element) => {
            if (element !== null) quoteLinkRefs.current.set(q, element);
            else quoteLinkRefs.current.delete(q);
          }}
          onClick={() => {
            pendingFocusRef.current = null;
            setOpenQ(dialogOpen ? null : q);
          }}
          onKeyDown={(event) => {
            const result = speakerQuoteKeyAction({
              key: event.key,
              q,
              openQ,
              insideDialog: false,
            });
            if (applyKeyResult(result, q)) event.preventDefault();
          }}
        >
          {pieces}
        </span>
        {dialogOpen ? (
          <span
            className="tavola-speaker-choices"
            role="dialog"
            aria-label="Who said this?"
            data-testid={`speaker-choices-q${q}`}
            ref={(element) => {
              if (element !== null) dialogRefs.current.set(q, element);
              else dialogRefs.current.delete(q);
            }}
            onKeyDown={(event) => {
              const result = speakerQuoteKeyAction({
                key: event.key,
                q,
                openQ,
                insideDialog: true,
              });
              if (applyKeyResult(result, q)) {
                event.preventDefault();
                event.stopPropagation();
              }
            }}
          >
            {(quote.choices ?? []).map((choice) => (
              <button
                key={choice.speaker}
                type="button"
                className="tavola-speaker-choice"
                data-testid={`speaker-choice-q${q}-${choice.speaker}`}
                disabled={saving}
                onClick={() => {
                  pendingFocusRef.current = null;
                  restoreFocusQRef.current = q;
                  setOpenQ(null);
                  correction.onCorrect(q, choice.speaker);
                }}
              >
                {choice.label}
              </button>
            ))}
          </span>
        ) : null}
        {error !== null ? (
          <span className="tavola-error-text" data-testid={`speaker-error-q${q}`}>
            {" "}
            {error}
          </span>
        ) : null}
      </Fragment>
    );
  };

  return (
    <div className="tavola-story" data-testid={testId}>
      {interactive ? (
        <span id={instructionId} className="sr-only">
          {SPEAKER_QUOTE_LINK_INSTRUCTION}
        </span>
      ) : null}
      {paragraphs.map((paragraph, index) => {
        const line = nameLines[index] ?? { names: [], continuing: false };
        const paragraphQs = speakerProseParagraphQs(paragraph);
        const faceQ =
          faceResolutions !== null ? speakerFaceQForParagraph(paragraphQs, faceResolutions) : null;
        const faceResolution = faceQ !== null ? faceResolutions?.[faceQ] : null;
        const hasNameLine = line.names.length > 0;
        const hasFace = faceQ !== null && faceResolution != null;
        const groups = groupPieces(paragraph.pieces);
        const paragraphBody = <p>{groups.map((group, groupIndex) => renderQuoteGroup(group, groupIndex))}</p>;
        if (!hasNameLine && !hasFace) {
          return (
            <Fragment key={index}>
              {paragraphBody}
              {afterParagraph ? afterParagraph(index) : null}
            </Fragment>
          );
        }
        return (
          <Fragment key={index}>
            <div className="voice">
              {hasNameLine ? renderNameLine(line, index) : null}
              {hasFace && faceResolution != null && faceQ !== null ? (
                onOpenFace !== null ? (
                  <SpeakerFace
                    urls={faceResolution.urls}
                    q={faceQ}
                    interactive
                    personName={line.names.length === 1 ? line.names[0]!.label : null}
                    faceFraming={faceResolution.faceFraming}
                    onOpen={(trigger, shown) => onOpenFace(faceResolution, faceQ, shown, trigger)}
                  />
                ) : (
                  <SpeakerFace
                    urls={faceResolution.urls}
                    q={faceQ}
                    faceFraming={faceResolution.faceFraming}
                  />
                )
              ) : null}
              {paragraphBody}
            </div>
            {afterParagraph ? afterParagraph(index) : null}
          </Fragment>
        );
      })}
    </div>
  );
}
