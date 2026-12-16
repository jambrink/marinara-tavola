import { useState, type ReactNode } from "react";
import { exportCampaignBackup, toMappedError } from "../api.ts";
import {
  backupFileName,
  CAMPAIGN_FIELD_LABELS,
  CAMPAIGN_FIELD_LAYOUT,
  CAMPAIGN_FIELD_LIMITS,
  clipText,
  formatIssue,
  normalizeBackupError,
  type CampaignTextField,
  type MappedError,
  type ServerIssue,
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
  return (
    <div className="tavola-field">
      <label htmlFor={inputId}>{label}</label>
      {layout.multiline ? (
        <textarea
          id={inputId}
          name={field}
          data-testid={testId}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          readOnly={readOnly}
          maxLength={CAMPAIGN_FIELD_LIMITS[field]}
          rows={layout.rows}
          required={layout.required}
          aria-invalid={invalid}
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
          maxLength={CAMPAIGN_FIELD_LIMITS[field]}
          required={layout.required}
          aria-invalid={invalid}
        />
      )}
      {!layout.required ? <p className="tavola-muted">Optional.</p> : null}
      {hint}
    </div>
  );
}

function downloadBackup(text: string, fileName: string): void {
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = "noopener";
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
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
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<MappedError | null>(null);
  const [exportDone, setExportDone] = useState<string | null>(null);
  const exportTestId = testIdPrefix ? `${testIdPrefix}-export` : "export";
  const exportBackup = async () => {
    if (exporting) return;
    setExporting(true);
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
      setExporting(false);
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
          disabled={exporting}
        >
          {exporting ? "Exporting..." : "Export backup"}
        </button>
      </div>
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
