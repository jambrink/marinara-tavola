export const TURN_ID_PREFIX = "tavola:turn:";
export const PROGRESS_ID_PREFIX = "tavola:progress:";
export const CAMPAIGN_ID_PREFIX = "tavola:campaign:";
export const ART_AUTO_ID_PREFIX = "tavola:art-auto:";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const TURN_ID_PATTERN = /^tavola:turn:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
export const CAMPAIGN_ID_PATTERN =
  /^tavola:campaign:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function isValidTurnId(value: unknown): value is string {
  return typeof value === "string" && TURN_ID_PATTERN.test(value);
}

const LINE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function isValidLineId(value: unknown): value is string {
  return typeof value === "string" && LINE_ID_PATTERN.test(value);
}

export function isValidCampaignDocumentId(value: unknown): value is string {
  return typeof value === "string" && CAMPAIGN_ID_PATTERN.test(value);
}

export function progressDocumentIdForCampaign(campaignId: string): string {
  if (!isValidCampaignDocumentId(campaignId)) throw new Error("Campaign id is not valid.");
  return `${PROGRESS_ID_PREFIX}${campaignId.slice(CAMPAIGN_ID_PREFIX.length)}`;
}

export function artAutoDocumentIdForCampaign(campaignId: string): string {
  if (!isValidCampaignDocumentId(campaignId)) throw new Error("Campaign id is not valid.");
  return `${ART_AUTO_ID_PREFIX}${campaignId.slice(CAMPAIGN_ID_PREFIX.length)}`;
}

export function campaignIdFromProgressId(progressId: string): string | null {
  if (!progressId.startsWith(PROGRESS_ID_PREFIX)) return null;
  const suffix = progressId.slice(PROGRESS_ID_PREFIX.length);
  if (!UUID_PATTERN.test(suffix)) return null;
  return `${CAMPAIGN_ID_PREFIX}${suffix}`;
}

// Numeric suffix after the last colon, or 0 when the id or suffix is missing
// or non-finite. Used to order prompt record ids.
export function numericIdSuffix(id: string | undefined): number {
  if (id === undefined) return 0;
  const value = Number(id.slice(id.lastIndexOf(":") + 1));
  return Number.isFinite(value) ? value : 0;
}
