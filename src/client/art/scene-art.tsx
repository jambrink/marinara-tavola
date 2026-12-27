import { useState } from "react";
import type { ArtPlaceView } from "../../core/art.ts";
import { OpenBadge } from "./portrait.tsx";

// Featured people-free place painting in a scene heading (r20 wide banner).
// Opens the clean painting in ArtLightbox on click. If the file fails to load,
// the whole trigger unmounts so no broken frame or empty button remains.
export function SceneArtFeature({
  place,
  location,
  onOpen,
}: {
  place: ArtPlaceView;
  location: string;
  onOpen: (trigger: HTMLButtonElement) => void;
}) {
  const [failedState, setFailedState] = useState<{ url: string; failed: boolean }>({
    url: place.url,
    failed: false,
  });
  const failed = failedState.url === place.url && failedState.failed;
  if (failed) return null;

  return (
    <button
      type="button"
      className="scene-art-feature"
      data-testid="scene-art-feature"
      data-asset-id={place.assetId}
      aria-haspopup="dialog"
      aria-label={`View scene painting of ${location}`}
      title="View scene art full-screen"
      onClick={(event) => onOpen(event.currentTarget)}
    >
      <img
        src={place.url}
        alt={`Scene painting of ${location}`}
        width={place.width}
        height={place.height}
        loading="lazy"
        data-art-image="place"
        onError={() => setFailedState({ url: place.url, failed: true })}
      />
      <OpenBadge />
    </button>
  );
}
