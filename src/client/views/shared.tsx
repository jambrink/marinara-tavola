import type { ReactNode } from "react";
import { clipText, formatIssue, type MappedError, type ServerIssue } from "../pure.ts";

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
