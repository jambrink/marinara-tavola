import { codePointLength } from "./canonical.ts";
import { NOTICE_CODES } from "./codes.ts";
import { isPlainObject, issue, type ValidationIssue } from "./issues.ts";
import { makeNotice, type Notice } from "./notices.ts";

// Code-owned character traits derived from the player description at the
// opening Plan. Models propose labels; code normalizes and verifies them.
export const TRAIT_LIMITS = Object.freeze({
  strengthsMax: 3,
  labelCodePointsMax: 24,
});

export const TRAIT_EDGE_KINDS = ["strength", "weakness"] as const;
export type TraitEdgeKind = (typeof TRAIT_EDGE_KINDS)[number];

export interface CampaignTraits {
  strengths: string[];
  weakness: string | null;
}

export interface TraitEdge {
  label: string;
  kind: TraitEdgeKind;
}

const TRAIT_LABEL_PATTERN = /^[\p{L} '’-]+$/u;

export function normalizeTraitLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (codePointLength(trimmed) > TRAIT_LIMITS.labelCodePointsMax) return null;
  if (!TRAIT_LABEL_PATTERN.test(trimmed)) return null;
  return trimmed;
}

export function cloneCampaignTraits(traits: CampaignTraits): CampaignTraits {
  return { strengths: [...traits.strengths], weakness: traits.weakness };
}

export function sameCampaignTraits(left: CampaignTraits | null, right: CampaignTraits | null): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.weakness === right.weakness &&
    left.strengths.length === right.strengths.length &&
    left.strengths.every((label, index) => label === right.strengths[index])
  );
}

// Stored document validation: null or a normalized object with 0-3 unique
// strengths and an optional weakness that is not one of the strengths.
export function validateCampaignTraits(
  input: unknown,
  path: string,
  errors: ValidationIssue[],
): input is CampaignTraits | null {
  if (input === null) return true;
  if (!isPlainObject(input)) {
    errors.push(issue(path, "traits.type", "Traits must be an object or null."));
    return false;
  }
  let valid = true;
  for (const key of Object.keys(input)) {
    if (key !== "strengths" && key !== "weakness") {
      errors.push(issue(`${path}.${key}`, "traits.unknown_key", "This trait field is not accepted."));
      valid = false;
    }
  }
  const strengths = input.strengths;
  const seen = new Set<string>();
  if (!Array.isArray(strengths)) {
    errors.push(issue(`${path}.strengths`, "traits.strengths.type", "Strengths must be a list."));
    valid = false;
  } else if (strengths.length > TRAIT_LIMITS.strengthsMax) {
    errors.push(
      issue(`${path}.strengths`, "traits.strengths.too_long", "A character can have at most 3 strengths."),
    );
    valid = false;
  } else {
    for (let index = 0; index < strengths.length; index += 1) {
      const raw = strengths[index];
      const label = normalizeTraitLabel(raw);
      if (label === null || label !== raw) {
        errors.push(issue(`${path}.strengths[${index}]`, "traits.label", "A trait label is not valid."));
        valid = false;
        continue;
      }
      const folded = label.toLowerCase();
      if (seen.has(folded)) {
        errors.push(
          issue(`${path}.strengths[${index}]`, "traits.label.duplicate", "A strength label is repeated."),
        );
        valid = false;
        continue;
      }
      seen.add(folded);
    }
  }
  const weakness = input.weakness;
  if (weakness !== null) {
    const label = normalizeTraitLabel(weakness);
    if (label === null || label !== weakness) {
      errors.push(issue(`${path}.weakness`, "traits.label", "A weakness label is not valid."));
      valid = false;
    } else if (seen.has(label.toLowerCase())) {
      errors.push(
        issue(`${path}.weakness`, "traits.label.duplicate", "The weakness repeats a strength label."),
      );
      valid = false;
    }
  }
  return valid;
}

// Opening Plan traits are lenient: missing or invalid input yields null and
// never fails the Plan. Invalid labels are dropped with debug notices.
export function parsePlanTraits(input: unknown): { traits: CampaignTraits | null; notices: Notice[] } {
  const notices: Notice[] = [];
  if (input === undefined || input === null) return { traits: null, notices };
  if (!isPlainObject(input)) {
    notices.push(
      makeNotice(
        NOTICE_CODES.traitsDropped,
        "traits",
        "Proposed character traits were not an object and were ignored.",
      ),
    );
    return { traits: null, notices };
  }
  const strengths: string[] = [];
  const seen = new Set<string>();
  if (input.strengths !== undefined && input.strengths !== null) {
    if (!Array.isArray(input.strengths)) {
      notices.push(
        makeNotice(
          NOTICE_CODES.traitsDropped,
          "traits.strengths",
          "Proposed strengths were not a list and were ignored.",
        ),
      );
    } else {
      for (let index = 0; index < input.strengths.length; index += 1) {
        const label = normalizeTraitLabel(input.strengths[index]);
        if (label === null) {
          notices.push(
            makeNotice(
              NOTICE_CODES.traitsDropped,
              `traits.strengths[${index}]`,
              "An invalid strength label was dropped.",
            ),
          );
          continue;
        }
        const folded = label.toLowerCase();
        if (seen.has(folded)) {
          notices.push(
            makeNotice(
              NOTICE_CODES.traitsDropped,
              `traits.strengths[${index}]`,
              "A duplicate strength label was dropped.",
            ),
          );
          continue;
        }
        if (strengths.length >= TRAIT_LIMITS.strengthsMax) {
          notices.push(
            makeNotice(
              NOTICE_CODES.traitsDropped,
              `traits.strengths[${index}]`,
              "An extra strength label was dropped.",
            ),
          );
          continue;
        }
        strengths.push(label);
        seen.add(folded);
      }
    }
  }
  let weakness: string | null = null;
  if (input.weakness !== undefined && input.weakness !== null) {
    const label = normalizeTraitLabel(input.weakness);
    if (label === null) {
      notices.push(
        makeNotice(NOTICE_CODES.traitsDropped, "traits.weakness", "An invalid weakness label was dropped."),
      );
    } else if (seen.has(label.toLowerCase())) {
      notices.push(
        makeNotice(
          NOTICE_CODES.traitsDropped,
          "traits.weakness",
          "A weakness label that repeats a strength was dropped.",
        ),
      );
    } else {
      weakness = label;
    }
  }
  if (strengths.length === 0 && weakness === null) return { traits: null, notices };
  return { traits: { strengths, weakness }, notices };
}

// Case-insensitive match of a model-proposed edge label against the current
// Campaign traits. The canonical stored label is returned.
export function matchTraitEdge(
  traits: CampaignTraits | null,
  rawEdge: unknown,
): { edge: TraitEdge | null; dropped: boolean } {
  if (rawEdge === undefined || rawEdge === null) return { edge: null, dropped: false };
  if (typeof rawEdge !== "string") return { edge: null, dropped: true };
  const label = rawEdge.trim();
  if (label.length === 0) return { edge: null, dropped: false };
  if (traits === null) return { edge: null, dropped: true };
  const folded = label.toLowerCase();
  const strength = traits.strengths.find((entry) => entry.toLowerCase() === folded);
  if (strength !== undefined) return { edge: { label: strength, kind: "strength" }, dropped: false };
  if (traits.weakness !== null && traits.weakness.toLowerCase() === folded) {
    return { edge: { label: traits.weakness, kind: "weakness" }, dropped: false };
  }
  return { edge: null, dropped: true };
}

// One World tab line. A null or empty strengths list shows the fallback text.
export function traitsLineText(traits: CampaignTraits | null): string {
  if (traits === null) return "Strengths: not set";
  const strengths =
    traits.strengths.length > 0 ? `Strengths: ${traits.strengths.join(", ")}` : "Strengths: not set";
  return traits.weakness === null ? strengths : `${strengths}. Weakness: ${traits.weakness}`;
}

// One prompt line for the Decision and Story Plan inputs.
export function traitsPromptLine(traits: CampaignTraits | null): string {
  if (traits === null) return "Character traits: none";
  const strengths = traits.strengths.length > 0 ? traits.strengths.join(", ") : "none";
  return `Character traits: strengths: ${strengths}; weakness: ${traits.weakness ?? "none"}`;
}
