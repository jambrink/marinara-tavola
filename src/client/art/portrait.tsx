import { useState } from "react";
import { nextAvailableImageUrl, normalizeImageCandidates, recordFailedImageUrl } from "./image-candidates.ts";

// Person/speaker portrait. Renders an <img> for the first untried candidate
// URL and advances on <img> error until no candidate remains. When there is no
// URL, every URL failed, or Art Off unmounts it, it renders nothing at all: no
// placeholder box, no initials, and never an empty figure-open button in tab
// order (the whole button unmounts with the image).
export function SpeakerPortrait({
  url,
  urls,
  alt = "",
  onOpen,
  className = "",
  ariaLabel,
  tabIndex,
}: {
  url?: string | null;
  urls?: readonly string[] | null;
  alt?: string;
  onOpen?: ((trigger: HTMLButtonElement) => void) | undefined;
  className?: string;
  ariaLabel?: string;
  tabIndex?: number;
}) {
  const candidates = normalizeImageCandidates(urls, url);
  const signature = candidates.join("\n");
  const [failedState, setFailedState] = useState<{ key: string; failed: string[] }>({
    key: signature,
    failed: [],
  });
  const failed = failedState.key === signature ? failedState.failed : [];
  const activeUrl = nextAvailableImageUrl(candidates, failed);

  if (!activeUrl) return null;

  const image = (
    <img
      src={activeUrl}
      alt={alt}
      loading="lazy"
      data-art-image="portrait"
      onError={() => {
        setFailedState((previous) => {
          const base = previous.key === signature ? previous.failed : [];
          return {
            key: signature,
            failed: recordFailedImageUrl(base, activeUrl, candidates.length),
          };
        });
      }}
    />
  );

  if (onOpen) {
    return (
      <button
        type="button"
        className={`figure-open ${className}`.trim()}
        aria-label={ariaLabel ?? (alt || "Open portrait")}
        aria-haspopup="dialog"
        tabIndex={tabIndex}
        onClick={(event) => onOpen(event.currentTarget)}
      >
        <span className="avatar">{image}</span>
      </button>
    );
  }
  return <span className={`avatar ${className}`.trim()}>{image}</span>;
}
