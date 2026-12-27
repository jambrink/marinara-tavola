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

// Candidate URLs the lightbox treats as already failed when it opens from a
// trigger that already walked past some URLs. Guarantees the lightbox starts on
// the trigger's current candidate (startUrl) rather than a dead earlier URL.
export function lightboxStartingFailedUrls(
  candidates: readonly string[],
  startUrl?: string | null,
  failedUrls?: readonly string[] | null,
): string[] {
  const out: string[] = [];
  for (const url of failedUrls ?? []) {
    if (candidates.includes(url) && url !== startUrl && !out.includes(url)) out.push(url);
  }
  if (startUrl) {
    const startIndex = candidates.indexOf(startUrl);
    if (startIndex > 0) {
      for (let index = 0; index < startIndex; index += 1) {
        const earlier = candidates[index]!;
        if (earlier !== startUrl && !out.includes(earlier)) out.push(earlier);
      }
    }
  }
  return out;
}

// A portrait trigger stays out of sequential Tab order until its current image
// has actually loaded, so slow images never offer an empty tabbable button.
export function portraitTriggerTabIndex(loaded: boolean, preferred?: number): number {
  if (!loaded) return -1;
  return preferred ?? 0;
}

// True when focus dropped to the shadow root host or document body after a
// focused trigger unmounted. False when the player or UI already moved focus to
// another live element (so deliberate focus moves are never overridden).
export function focusLostAfterTriggerUnmount(input: {
  shadowActive: unknown;
  documentActive: unknown;
  body: unknown;
  host: unknown;
}): boolean {
  if (input.shadowActive !== null && input.shadowActive !== undefined) return false;
  const active = input.documentActive;
  return active === null || active === undefined || active === input.body || active === input.host;
}
