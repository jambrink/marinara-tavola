export interface Notice {
  code: string;
  path: string;
  message: string;
}

export const NOTICE_LIMITS = Object.freeze({
  countMax: 64,
  codeMax: 80,
  pathMax: 120,
  messageMax: 300,
});

export function makeNotice(code: string, path: string, message: string): Notice {
  return {
    code: code.slice(0, NOTICE_LIMITS.codeMax),
    path: path.slice(0, NOTICE_LIMITS.pathMax),
    message: message.slice(0, NOTICE_LIMITS.messageMax),
  };
}

export function boundNotices(notices: readonly Notice[]): Notice[] {
  return notices
    .slice(0, NOTICE_LIMITS.countMax)
    .map((entry) => makeNotice(entry.code, entry.path, entry.message));
}

export function isNotice(value: unknown): value is Notice {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.code === "string" &&
    record.code.length > 0 &&
    record.code.length <= NOTICE_LIMITS.codeMax &&
    typeof record.path === "string" &&
    record.path.length <= NOTICE_LIMITS.pathMax &&
    typeof record.message === "string" &&
    record.message.length > 0 &&
    record.message.length <= NOTICE_LIMITS.messageMax
  );
}
