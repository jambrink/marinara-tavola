import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { SpeakerFace } from "../art/portrait.tsx";
import { speakerFaceQForParagraph, type SpeakerFaceResolution } from "../art/speaker-face.ts";
import { segmentParagraphQuotes } from "../reader/prose-segments.ts";
import { exportCampaignBackup, exportCampaignBackupZip, getConnection, toMappedError } from "../api.ts";
import {
  backupFileName,
  backupZipFileName,
  CAMPAIGN_FIELD_EXAMPLES,
  CAMPAIGN_FIELD_HELP,
  CAMPAIGN_FIELD_LABELS,
  CAMPAIGN_FIELD_LAYOUT,
  campaignFieldLimitState,
  clipText,
  connectionModelLabel,
  connectionValueLabel,
  formatIssue,
  GM_RAW_OUTPUT_LABEL,
  labelledStoryParagraphs,
  normalizeBackupError,
  pitchHistoryRowDisplays,
  highlightSegments,
  recordsModelDisplayLabel,
  storyParagraphs,
  type CampaignTextField,
  type ConnectionLookup,
  type MappedError,
  type ServerIssue,
  type SpeakerCorrectionChoice,
  type SpeakerCorrectionState,
} from "../pure.ts";

export function CampaignFieldInput({
  field,
  inputId,
  testId,
  value,
  onChange,
  readOnly,
  invalid,
  hint,
}: {
  field: CampaignTextField;
  inputId: string;
  testId: string;
  value: string;
  onChange: (value: string) => void;
  readOnly: boolean;
  invalid?: boolean;
  hint?: ReactNode;
}) {
  const layout = CAMPAIGN_FIELD_LAYOUT.find((entry) => entry.field === field);
  if (!layout) return null;
  const label = CAMPAIGN_FIELD_LABELS[field];
  const help = CAMPAIGN_FIELD_HELP[field];
  const example = CAMPAIGN_FIELD_EXAMPLES[field];
  const limit = campaignFieldLimitState(field, value);
  const invalidNow = invalid === true || limit.over;
  return (
    <div className="tavola-field">
      <label htmlFor={inputId}>{label}</label>
      <p className="tavola-muted" data-testid={`field-help-${field}`}>
        {help}
      </p>
      {layout.multiline ? (
        <textarea
          id={inputId}
          name={field}
          data-testid={testId}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          readOnly={readOnly}
          rows={layout.rows}
          required={layout.required}
          placeholder={field === "contentBoundaries" ? example : undefined}
          aria-invalid={invalidNow || undefined}
        />
      ) : (
        <input
          id={inputId}
          name={field}
          data-testid={testId}
          type="text"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          readOnly={readOnly}
          required={layout.required}
          aria-invalid={invalidNow || undefined}
        />
      )}
      {field !== "contentBoundaries" ? (
        <details className="tavola-details" data-testid={`field-example-${field}`}>
          <summary>Example</summary>
          <p>{example}</p>
        </details>
      ) : null}
      {limit.showCounter ? (
        <p className="tavola-muted" data-testid={`field-count-${field}`}>
          {limit.length} / {limit.max}
        </p>
      ) : null}
      {limit.error ? (
        <p className="tavola-error-text" data-testid={`field-over-limit-${field}`}>
          {limit.error}
        </p>
      ) : null}
      {hint}
    </div>
  );
}

export function useConnectionModel(connectionId: string | null): {
  lookup: ConnectionLookup;
  revalidate: () => void;
} {
  const [lookup, setLookup] = useState<ConnectionLookup>(
    connectionId ? { status: "loading" } : { status: "resolved", model: null, available: false },
  );
  const [revalidateKey, setRevalidateKey] = useState(0);
  useEffect(() => {
    if (!connectionId) {
      setLookup({ status: "resolved", model: null, available: false });
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setLookup({ status: "loading" });
    getConnection(connectionId, controller.signal)
      .then((result) => {
        if (cancelled) return;
        setLookup({
          status: "resolved",
          model: typeof result?.model === "string" ? result.model : null,
          available: result?.available === true,
        });
      })
      .catch(() => {
        if (cancelled) return;
        // A lookup error is not a confirmed unavailability. The row shows a
        // lookup-failed state with an explicit Revalidate action instead of
        // latching available: false.
        setLookup({ status: "error" });
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [connectionId, revalidateKey]);
  const revalidate = useCallback(() => {
    setRevalidateKey((value) => value + 1);
  }, []);
  return { lookup, revalidate };
}

export function ConnectionModelLines({
  connectionId,
  lookup,
  testIdPrefix,
  connectionLabel = "Connection",
  planConnectionId = null,
  planLookup = { status: "resolved", model: null, available: false },
  recordsConnectionId = null,
  recordsLookup = { status: "resolved", model: null, available: false },
}: {
  connectionId: string | null;
  lookup: ConnectionLookup;
  testIdPrefix: string;
  connectionLabel?: string;
  planConnectionId?: string | null;
  planLookup?: ConnectionLookup;
  recordsConnectionId?: string | null;
  recordsLookup?: ConnectionLookup;
}) {
  const narrator = connectionModelLabel(lookup, connectionId) ?? "No connection selected.";
  const connectionValue = connectionValueLabel(lookup, connectionId);
  const planning = recordsModelDisplayLabel(planLookup, planConnectionId, "planning");
  const records = recordsModelDisplayLabel(recordsLookup, recordsConnectionId);
  return (
    <div data-testid={`${testIdPrefix}-models`}>
      <p>
        <span className="tavola-label">{connectionLabel}: </span>
        <span data-testid={`${testIdPrefix}-connection-value`}>{connectionValue}</span>
      </p>
      <p>
        <span className="tavola-label">Narrator: </span>
        <span data-testid={`${testIdPrefix}-narrator-model`}>{narrator}</span>
      </p>
      <p>
        <span className="tavola-label">Planning: </span>
        <span data-testid={`${testIdPrefix}-planning-model`}>{planning}</span>
      </p>
      <p>
        <span className="tavola-label">Records: </span>
        <span data-testid={`${testIdPrefix}-records-model`}>{records}</span>
      </p>
    </div>
  );
}

export function PitchHistorySection({
  entries,
  openingPlan = null,
  testIdPrefix,
}: {
  entries: unknown;
  openingPlan?: string | null;
  testIdPrefix: string;
}) {
  const rows = pitchHistoryRowDisplays(entries, openingPlan);
  return (
    <details className="tavola-details" data-testid={`${testIdPrefix}-pitch-history`}>
      <summary>Pitch history</summary>
      {rows.length === 0 ? (
        <p className="tavola-muted" data-testid={`${testIdPrefix}-pitch-history-empty`}>
          No pitch history is recorded.
        </p>
      ) : (
        <div className="tavola-stack">
          {rows.map((row) => (
            <details
              className="tavola-details"
              key={row.version}
              data-testid={`${testIdPrefix}-pitch-history-version-${row.version}`}
            >
              <summary>
                Version {row.version}
                {row.marksOpening ? (
                  <span
                    className="tavola-label"
                    data-testid={`${testIdPrefix}-pitch-history-opening-${row.version}`}
                  >
                    {" "}
                    — Opening pitch
                  </span>
                ) : null}
              </summary>
              <dl className="tavola-dl">
                <div>
                  <dt>Time</dt>
                  <dd data-testid={`${testIdPrefix}-pitch-history-time-${row.version}`}>{row.atText}</dd>
                </div>
                <div>
                  <dt>Model</dt>
                  <dd data-testid={`${testIdPrefix}-pitch-history-model-${row.version}`}>{row.modelText}</dd>
                </div>
                <div>
                  <dt>Elapsed time</dt>
                  <dd data-testid={`${testIdPrefix}-pitch-history-elapsed-${row.version}`}>
                    {row.elapsedText}
                  </dd>
                </div>
                <div>
                  <dt>Tokens</dt>
                  <dd data-testid={`${testIdPrefix}-pitch-history-tokens-${row.version}`}>
                    {row.tokensText}
                  </dd>
                </div>
                <div>
                  <dt>Notes</dt>
                  <dd data-testid={`${testIdPrefix}-pitch-history-notes-${row.version}`}>{row.notesText}</dd>
                </div>
              </dl>
              <pre
                className="tavola-pitch"
                data-testid={`${testIdPrefix}-pitch-history-pitch-${row.version}`}
              >
                {row.pitch}
              </pre>
              {row.rawOutputs.length > 0 ? (
                <details
                  className="tavola-details"
                  data-testid={`${testIdPrefix}-pitch-history-raw-${row.version}`}
                >
                  <summary>{GM_RAW_OUTPUT_LABEL}</summary>
                  <dl className="tavola-dl">
                    {row.rawOutputs.map((entry, index) => (
                      <div key={`${entry.label}:${index}`}>
                        <dt>
                          {entry.label}
                          {entry.truncated ? " (truncated)" : ""}
                        </dt>
                        <dd data-testid={`${testIdPrefix}-pitch-history-raw-text-${row.version}-${index}`}>
                          {entry.text}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </details>
              ) : null}
            </details>
          ))}
        </div>
      )}
    </details>
  );
}

export interface StoryProseSpeakerQuote {
  q: number;
  label: string;
  choices: readonly SpeakerCorrectionChoice[];
}

export interface StoryProseSpeakerLabels {
  quotes: readonly StoryProseSpeakerQuote[];
  correction: SpeakerCorrectionState;
  onCorrect: (q: number, speaker: string) => void;
}

function firstSpeakerFaceQ(
  pieces: readonly { labelAfterQ: number | null }[],
  resolutions: Readonly<Record<number, SpeakerFaceResolution>> | null,
): number | null {
  const labelledQs = pieces.flatMap((piece) => (piece.labelAfterQ === null ? [] : [piece.labelAfterQ]));
  return speakerFaceQForParagraph(labelledQs, resolutions);
}

// Story prose with optional quiet inline speaker labels and optional large
// decorative speaker faces. With no labels and no faces the DOM is byte-for-byte
// the unlabelled structure. With labels, the prose text and italics stay
// identical. Labels and correction elements stay immediately after the quote;
// a known speaker's face floats at the paragraph edge as in r20 instead of
// becoming an inline circle. A face appears only when every labelled quote in
// that paragraph has the same known speaker.
export function StoryProse({
  prose,
  testId,
  speakerLabels,
  colorQuotes = false,
  staticLabels = null,
  speakerFaceResolutions = null,
  afterParagraph,
}: {
  prose: string;
  testId?: string;
  speakerLabels?: StoryProseSpeakerLabels | null;
  colorQuotes?: boolean;
  staticLabels?: readonly { q: number; label: string }[] | null;
  speakerFaceResolutions?: Readonly<Record<number, SpeakerFaceResolution>> | null;
  afterParagraph?: ((index: number) => ReactNode) | undefined;
}) {
  const [openQ, setOpenQ] = useState<number | null>(null);
  const labels = speakerLabels ?? null;
  const active = labels !== null && labels.quotes.length > 0 ? labels : null;
  const staticRows =
    active === null && staticLabels !== null && staticLabels.length > 0 ? staticLabels : null;
  // Focus restore for corrections. Choosing a choice removes the focused
  // choice button, and saving disables the label button, so focus can drop to
  // the document body. When that correction settles, focus returns to the
  // corrected label, but only when focus was lost; a player who deliberately
  // moved focus elsewhere keeps it.
  const labelButtonRefs = useRef(new Map<number, HTMLButtonElement>());
  const restoreFocusQRef = useRef<number | null>(null);
  useEffect(() => {
    const q = restoreFocusQRef.current;
    if (q === null) return;
    if (active === null) {
      restoreFocusQRef.current = null;
      return;
    }
    if (active.correction.savingQs.includes(q)) return;
    restoreFocusQRef.current = null;
    const label = labelButtonRefs.current.get(q);
    if (label === undefined) return;
    const root = label.getRootNode();
    const shadowActive = root instanceof ShadowRoot ? root.activeElement : null;
    const host = root instanceof ShadowRoot ? root.host : null;
    const documentActive = document.activeElement;
    // Focus was lost when the choice button unmounted or the label disabled.
    // A player who deliberately focused another control keeps it.
    const focusLost =
      shadowActive === null &&
      (documentActive === null || documentActive === document.body || documentActive === host);
    if (focusLost) label.focus();
  });
  if (active === null && staticRows === null && !colorQuotes && !afterParagraph) {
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
  if (active === null) {
    const rawLists = labelledStoryParagraphs(
      prose,
      staticRows === null ? [] : staticRows.map((row) => row.q),
    ).map((paragraph) => paragraph.pieces);
    const segmented = segmentParagraphQuotes(rawLists);
    const staticByQ = new Map((staticRows ?? []).map((row) => [row.q, row.label]));
    return (
      <div className="tavola-story" data-testid={testId}>
        {segmented.map((pieces, index) => {
          const faceQ = firstSpeakerFaceQ(pieces, speakerFaceResolutions);
          const paragraph = (
            <p>
              {pieces.map((piece, pieceIndex) => (
                <Fragment key={pieceIndex}>
                  {piece.italic ? (
                    <em className={colorQuotes && piece.quoted ? "q" : undefined}>{piece.text}</em>
                  ) : (
                    <span className={colorQuotes && piece.quoted ? "q" : undefined}>{piece.text}</span>
                  )}
                  {piece.labelAfterQ !== null && staticByQ.has(piece.labelAfterQ) ? (
                    <>
                      {" "}
                      <span className="tavola-speaker-static">{staticByQ.get(piece.labelAfterQ)}</span>
                    </>
                  ) : null}
                </Fragment>
              ))}
            </p>
          );
          return (
            <Fragment key={index}>
              {faceQ !== null ? (
                <div className="voice">
                  <SpeakerFace urls={speakerFaceResolutions?.[faceQ]?.urls} q={faceQ} />
                  {paragraph}
                </div>
              ) : (
                paragraph
              )}
              {afterParagraph ? afterParagraph(index) : null}
            </Fragment>
          );
        })}
      </div>
    );
  }
  const quoteByQ = new Map(active.quotes.map((quote) => [quote.q, quote]));
  const paragraphs = labelledStoryParagraphs(
    prose,
    active.quotes.map((quote) => quote.q),
  );
  const renderLabel = (q: number) => {
    const quote = quoteByQ.get(q);
    if (quote === undefined) return null;
    const saving = active.correction.savingQs.includes(q);
    const error = active.correction.errors[q] ?? null;
    return (
      <span className="tavola-speaker-label-wrap">
        {" "}
        <button
          type="button"
          className="tavola-speaker-label"
          data-testid={`speaker-label-q${q}`}
          aria-label={`Change speaker for quote ${q}. Current label: ${quote.label}`}
          aria-expanded={openQ === q}
          disabled={saving}
          ref={(element) => {
            if (element !== null) labelButtonRefs.current.set(q, element);
            else labelButtonRefs.current.delete(q);
          }}
          onClick={() => setOpenQ(openQ === q ? null : q)}
        >
          {quote.label}
        </button>
        {openQ === q ? (
          <span
            className="tavola-speaker-choices"
            role="group"
            aria-label={`Speaker choices for quote ${q}`}
            data-testid={`speaker-choices-q${q}`}
          >
            {quote.choices.map((choice) => (
              <button
                key={choice.speaker}
                type="button"
                className="tavola-speaker-choice"
                data-testid={`speaker-choice-q${q}-${choice.speaker}`}
                disabled={saving}
                onClick={() => {
                  restoreFocusQRef.current = q;
                  setOpenQ(null);
                  active.onCorrect(q, choice.speaker);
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
      </span>
    );
  };
  const interactiveLists = colorQuotes
    ? segmentParagraphQuotes(paragraphs.map((paragraph) => paragraph.pieces)).map((pieces) =>
        pieces.map((piece) => ({
          text: piece.text,
          italic: piece.italic,
          labelAfterQ: piece.labelAfterQ,
          quoted: piece.quoted,
        })),
      )
    : paragraphs.map((paragraph) => paragraph.pieces.map((piece) => ({ ...piece, quoted: false })));
  return (
    <div className="tavola-story" data-testid={testId}>
      {interactiveLists.map((pieces, index) => {
        const faceQ = firstSpeakerFaceQ(pieces, speakerFaceResolutions);
        const paragraph = (
          <p>
            {pieces.map((piece, pieceIndex) => (
              <Fragment key={pieceIndex}>
                {piece.italic ? (
                  <em className={colorQuotes && piece.quoted ? "q" : undefined}>{piece.text}</em>
                ) : (
                  <span className={colorQuotes && piece.quoted ? "q" : undefined}>{piece.text}</span>
                )}
                {piece.labelAfterQ !== null ? renderLabel(piece.labelAfterQ) : null}
              </Fragment>
            ))}
          </p>
        );
        return (
          <Fragment key={index}>
            {faceQ !== null ? (
              <div className="voice">
                <SpeakerFace urls={speakerFaceResolutions?.[faceQ]?.urls} q={faceQ} />
                {paragraph}
              </div>
            ) : (
              paragraph
            )}
            {afterParagraph ? afterParagraph(index) : null}
          </Fragment>
        );
      })}
    </div>
  );
}

// Status chrome beside the prose for speaker labels: a bounded note and the
// Check again and Retry speaker labels recovery commands. Renders nothing
// when the view keeps plain prose.
export function SpeakerLabelStatus({
  note,
  offersRetry,
  offersCheckAgain,
  onRetry,
  onCheckAgain,
  testIdPrefix,
}: {
  note: string | null;
  offersRetry: boolean;
  offersCheckAgain: boolean;
  onRetry: () => void;
  onCheckAgain: () => void;
  testIdPrefix: string;
}) {
  if (note === null && !offersRetry && !offersCheckAgain) return null;
  return (
    <div className="tavola-speaker-status" data-testid={`${testIdPrefix}-speaker-status`}>
      {note !== null ? (
        <p className="tavola-muted" data-testid={`${testIdPrefix}-speaker-note`}>
          {note}
        </p>
      ) : null}
      {offersRetry || offersCheckAgain ? (
        <div className="tavola-actions">
          {offersCheckAgain ? (
            <button type="button" data-testid={`${testIdPrefix}-speaker-check-again`} onClick={onCheckAgain}>
              Check again
            </button>
          ) : null}
          {offersRetry ? (
            <button type="button" data-testid={`${testIdPrefix}-speaker-retry`} onClick={onRetry}>
              Retry speaker labels
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function clickAttachedAnchor(anchor: HTMLAnchorElement): void {
  document.body.append(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
  }
}

function downloadBackup(text: string, fileName: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const anchor = Object.assign(document.createElement("a"), {
    href: url,
    download: fileName,
    rel: "noopener",
  });
  anchor.style.display = "none";
  try {
    clickAttachedAnchor(anchor);
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function downloadBackupZip(bytes: Uint8Array, fileName: string): void {
  const url = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: "application/zip" }));
  const anchor = Object.assign(document.createElement("a"), {
    href: url,
    download: fileName,
    rel: "noopener",
  });
  anchor.style.display = "none";
  try {
    clickAttachedAnchor(anchor);
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function ExportBackupSection({
  campaignId,
  campaignTitle,
  onAnnounce,
  testIdPrefix,
}: {
  campaignId: string;
  campaignTitle: string;
  onAnnounce: (message: string) => void;
  testIdPrefix?: string;
}) {
  const [exporting, setExporting] = useState<"json" | "zip" | null>(null);
  const [exportError, setExportError] = useState<MappedError | null>(null);
  const [exportDone, setExportDone] = useState<string | null>(null);
  const exportTestId = testIdPrefix ? `${testIdPrefix}-export` : "export";
  const exportBackup = async () => {
    if (exporting !== null) return;
    setExporting("json");
    setExportError(null);
    setExportDone(null);
    try {
      const text = await exportCampaignBackup(campaignId);
      const fileName = backupFileName(campaignTitle, new Date());
      downloadBackup(text, fileName);
      setExportDone(`Backup downloaded: ${fileName}`);
      onAnnounce(`Backup downloaded: ${fileName}`);
    } catch (error: unknown) {
      const mapped = normalizeBackupError(toMappedError(error));
      setExportError(mapped);
      onAnnounce(`The backup was not exported. ${clipText(mapped.message)}`);
    } finally {
      setExporting(null);
    }
  };
  const exportBackupZip = async () => {
    if (exporting !== null) return;
    setExporting("zip");
    setExportError(null);
    setExportDone(null);
    try {
      const bytes = await exportCampaignBackupZip(campaignId);
      const fileName = backupZipFileName(campaignTitle, new Date());
      downloadBackupZip(bytes, fileName);
      setExportDone(`Backup with art downloaded: ${fileName}`);
      onAnnounce(`Backup with art downloaded: ${fileName}`);
    } catch (error: unknown) {
      const mapped = normalizeBackupError(toMappedError(error));
      setExportError(mapped);
      onAnnounce(`The backup was not exported. ${clipText(mapped.message)}`);
    } finally {
      setExporting(null);
    }
  };
  return (
    <>
      {exportError ? (
        <ErrorBox
          title="Could not export the backup"
          error={exportError}
          testId={`${exportTestId}-error`}
          reason={exportError.code ?? exportError.kind}
        />
      ) : null}
      {exportDone ? (
        <p className="tavola-muted" data-testid={`${exportTestId}-done`}>
          {exportDone}
        </p>
      ) : null}
      <div className="tavola-actions">
        <button
          type="button"
          data-testid={`${exportTestId}-backup`}
          onClick={() => void exportBackup()}
          disabled={exporting !== null}
        >
          {exporting === "json" ? "Exporting..." : "Export story only (.json)"}
        </button>
        <button
          type="button"
          data-testid={`${exportTestId}-backup-zip`}
          onClick={() => void exportBackupZip()}
          disabled={exporting !== null}
        >
          {exporting === "zip" ? "Exporting..." : "Export story + art (.zip)"}
        </button>
      </div>
      <p className="tavola-muted" data-testid={`${exportTestId}-hint`}>
        Story only keeps the story and your linked art choices but excludes generated art files. Story + art
        also carries the generated art files.
      </p>
    </>
  );
}

export function HighlightedText({ text, tokens }: { text: string; tokens: readonly string[] }) {
  const segments = highlightSegments(text, tokens);
  return (
    <>
      {segments.map((segment, index) =>
        segment.match ? (
          <mark className="find-mark" key={index}>
            {segment.text}
          </mark>
        ) : (
          <Fragment key={index}>{segment.text}</Fragment>
        ),
      )}
    </>
  );
}

export function IssueList({ issues }: { issues: ServerIssue[] }) {
  if (issues.length === 0) return null;
  return (
    <ul className="tavola-issue-list">
      {issues.map((issue, index) => (
        <li key={`${issue.path}:${issue.code}:${index}`}>{formatIssue(issue)}</li>
      ))}
    </ul>
  );
}

export function ErrorBox({
  title,
  error,
  children,
  testId,
  reason,
}: {
  title: string;
  error: MappedError;
  children?: ReactNode;
  testId?: string;
  reason?: string;
}) {
  return (
    <div className="tavola-notice tavola-error-box" data-testid={testId} data-reason={reason}>
      <p className="tavola-error-title">{title}</p>
      <p className="tavola-error-text" data-testid={testId ? `${testId}-message` : undefined}>
        {clipText(error.message)}
      </p>
      <IssueList issues={error.issues} />
      {children}
    </div>
  );
}
