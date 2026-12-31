import {
  SPEAKER_PUBLIC_LABEL_NOT_SPOKEN,
  SPEAKER_PUBLIC_LABEL_NOT_SURE,
  SPEAKER_PUBLIC_LABEL_YOU,
} from "../../core/speaker-labels.ts";
import { normalizeImageCandidates } from "./image-candidates.ts";

// Pure resolution of decorative speaker-face portrait URLs beside attributed
// ready speaker labels. Input labels are already-masked display labels (never
// raw speaker tokens), people and portraits both come from the same viewed Turn,
// and only people known at that Turn can resolve. No DOM and no React.

export interface SpeakerFacePerson {
  id: string;
  known: boolean;
  name?: string;
  label: string;
}

export interface SpeakerFacePortraitSource {
  urls: readonly string[];
  faceFraming?: "portrait" | "three-quarter" | null;
  figureUrls?: readonly string[];
}

export interface SpeakerFaceResolution {
  personId: string;
  urls: readonly string[];
  faceFraming: "portrait" | "three-quarter" | null;
  figureUrls: readonly string[];
}

// Maps a displayed speaker label to a person id: "You" to "player", a unique
// known person's display name to their NPC id, and null for Not sure / Not spoken
// / hidden / unknown / ambiguous labels. Never returns an id from a hidden person.
export function speakerFacePersonId(
  label: string | null | undefined,
  people: readonly SpeakerFacePerson[],
): string | null {
  if (typeof label !== "string" || label.length === 0) return null;
  if (label === SPEAKER_PUBLIC_LABEL_NOT_SURE || label === SPEAKER_PUBLIC_LABEL_NOT_SPOKEN) {
    return null;
  }
  if (label === SPEAKER_PUBLIC_LABEL_YOU) return "player";
  const matches = people.filter((person) => {
    if (person.known !== true) return false;
    const name = typeof person.name === "string" && person.name.length > 0 ? person.name : person.label;
    return name === label;
  });
  if (matches.length !== 1) return null;
  const person = matches[0]!;
  if (person.id === "player") return null;
  return person.id;
}

// Builds quote-index -> speaker identity and candidate URL rows for StoryProse.
// Unknown labels and quotes without candidate URLs are absent. The paragraph
// guard below uses identity, never URL equality, to prevent wrong-speaker faces.
export function speakerFaceResolutionsByQuote(
  quotes: readonly { q: number; label: string }[],
  people: readonly SpeakerFacePerson[],
  portraits: Readonly<Record<string, SpeakerFacePortraitSource | undefined>> | undefined,
  artEnabled: boolean,
): Record<number, SpeakerFaceResolution> {
  const out: Record<number, SpeakerFaceResolution> = {};
  if (!artEnabled || !portraits) return out;
  for (const quote of quotes) {
    const personId = speakerFacePersonId(quote.label, people);
    if (!personId) continue;
    const source = portraits[personId];
    const urls = normalizeImageCandidates(source?.urls ?? null, null);
    if (urls.length === 0) continue;
    if (!Object.prototype.hasOwnProperty.call(out, quote.q)) {
      const figureUrls = normalizeImageCandidates(source?.figureUrls ?? null, null);
      out[quote.q] = {
        personId,
        urls,
        faceFraming:
          source?.faceFraming === "portrait" || source?.faceFraming === "three-quarter"
            ? source.faceFraming
            : null,
        figureUrls: figureUrls.length > 0 ? figureUrls : urls,
      };
    }
  }
  return out;
}

// A face is valid only when every labelled quote in one paragraph has the same
// known speaker and a candidate portrait. Mixed, unknown, and unportrait quotes
// suppress the face for the whole paragraph.
export function speakerFaceQForParagraph(
  labelledQs: readonly number[],
  resolutions: Readonly<Record<number, SpeakerFaceResolution>> | null,
): number | null {
  if (!resolutions || labelledQs.length === 0) return null;
  const firstQ = labelledQs[0]!;
  const first = resolutions[firstQ];
  if (!first || first.urls.length === 0) return null;
  for (const q of labelledQs) {
    const candidate = resolutions[q];
    if (!candidate || candidate.personId !== first.personId || candidate.urls.length === 0) return null;
  }
  return firstQ;
}
