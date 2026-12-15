export const REF_SHAPES = [
  "new_ref_in_range",
  "new_ref_out_of_range",
  "fixture_id",
  "id_like_unknown",
  "player_keyword",
  "name_like",
  "empty",
  "other",
] as const;
export type RefShape = (typeof REF_SHAPES)[number];

const NEW_REF_PATTERN = /^new:(?:npc|quest|pressure):(?:0|[1-9]\d{0,5})$/u;
const NEW_REF_PREFIX = /^new:/iu;
const FIXTURE_ID_PATTERN = /^(?:npc|quest|pressure|fact):\d{1,6}$/u;
const ID_LIKE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/u;

// Classifies the shape of a reference value only. It never returns the value.
export function classifyRefShape(value: unknown): RefShape {
  if (typeof value !== "string") return "other";
  const trimmed = value.trim();
  if (trimmed.length === 0) return "empty";
  if (trimmed.toLowerCase() === "player") return "player_keyword";
  if (NEW_REF_PATTERN.test(trimmed)) return "new_ref_in_range";
  if (NEW_REF_PREFIX.test(trimmed)) return "new_ref_out_of_range";
  if (FIXTURE_ID_PATTERN.test(trimmed)) return "fixture_id";
  if (ID_LIKE_PATTERN.test(trimmed)) {
    return /[:._-]/u.test(trimmed) || /\d/u.test(trimmed) ? "id_like_unknown" : "name_like";
  }
  if (/\s/u.test(trimmed) || /^[A-Za-z][A-Za-z' ]*$/u.test(trimmed)) return "name_like";
  return "other";
}
