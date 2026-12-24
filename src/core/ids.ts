export const TURN_ID_PREFIX = "tavola:turn:";
export const PROGRESS_ID_PREFIX = "tavola:progress:";
export const CAMPAIGN_ID_PREFIX = "tavola:campaign:";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const TURN_ID_PATTERN = /^tavola:turn:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
export const CAMPAIGN_ID_PATTERN =
  /^tavola:campaign:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function isValidTurnId(value: unknown): value is string {
  return typeof value === "string" && TURN_ID_PATTERN.test(value);
}

export function isValidCampaignDocumentId(value: unknown): value is string {
  return typeof value === "string" && CAMPAIGN_ID_PATTERN.test(value);
}

export function progressDocumentIdForCampaign(campaignId: string): string {
  if (!isValidCampaignDocumentId(campaignId)) throw new Error("Campaign id is not valid.");
  return `${PROGRESS_ID_PREFIX}${campaignId.slice(CAMPAIGN_ID_PREFIX.length)}`;
}

export function campaignIdFromProgressId(progressId: string): string | null {
  if (!progressId.startsWith(PROGRESS_ID_PREFIX)) return null;
  const suffix = progressId.slice(PROGRESS_ID_PREFIX.length);
  if (!UUID_PATTERN.test(suffix)) return null;
  return `${CAMPAIGN_ID_PREFIX}${suffix}`;
}
