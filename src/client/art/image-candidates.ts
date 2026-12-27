import { isValidTurnId } from "../../core/ids.ts";
// Pure image-candidate ordering and fallback helpers. Priority order comes
// from the server (assignment, then sprite, then avatar). Client <img> errors
// walk the remaining URLs in order and then return null (no image, no initials,
// no empty trigger left behind). Pure module: no DOM and no React.

export function normalizeImageCandidates(
  urls?: readonly (string | null | undefined)[] | null,
  fallbackUrl?: string | null,
): string[] {
  const out: string[] = [];
  const source = urls && urls.length > 0 ? urls : fallbackUrl ? [fallbackUrl] : [];
  for (const url of source) {
    if (typeof url !== "string" || url.length === 0 || url.startsWith("//")) continue;
    if (!url.startsWith("/")) continue;
    if (!out.includes(url)) out.push(url);
  }
  return out;
}

export function nextAvailableImageUrl(
  candidates: readonly string[],
  failedUrls: readonly string[],
): string | null {
  const failed = new Set(failedUrls);
  for (const url of candidates) {
    if (!failed.has(url)) return url;
  }
  return null;
}

export function recordFailedImageUrl(
  failedUrls: readonly string[],
  failedUrl: string,
  candidateCount: number,
): string[] {
  if (failedUrls.includes(failedUrl)) return failedUrls as string[];
  const next = [...failedUrls, failedUrl];
  const cap = Math.max(1, candidateCount);
  return next.length > cap ? next.slice(next.length - cap) : next;
}

// Only stored Tavola Turn ids can have server-side art. Non-Turn ids (for
// example synthetic reader placeholder rows) are never requested.
export function artFetchTurnIds(turnIds: readonly string[]): string[] {
  return [...new Set(turnIds.filter((id) => isValidTurnId(id)))];
}
