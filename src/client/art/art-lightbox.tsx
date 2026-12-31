import { useState } from "react";
import { ModalSurface } from "../ui/modal-surface.tsx";
import {
  lightboxStartingFailedUrls,
  nextAvailableImageUrl,
  normalizeImageCandidates,
  recordFailedImageUrl,
} from "./image-candidates.ts";

export interface ArtLightboxView {
  key: string;
  title: string;
  location: string;
  imageUrl: string;
  imageUrls?: readonly string[];
  // Candidate the opening trigger was already showing (after its own failures).
  startUrl?: string | null;
  // Candidate URLs the opening trigger had already seen fail.
  failedUrls?: readonly string[];
  // Precomputed starting failed set (figure-first person lightboxes). When
  // present it is used verbatim instead of deriving one from startUrl.
  initialFailedUrls?: readonly string[];
  alt: string;
  figure: boolean;
}

// Scene/figure lightbox foundation. Opens only for a real image URL (never for
// placeholder art). Tries imageUrls in order on load error before showing its
// bounded unavailable line. Supports figure mode over an open drawer and scene
// mode with real Previous/Next navigation when more than one scene is supplied.
export function ArtLightbox({
  view,
  isTop,
  onClose,
  onStep,
  previousLabel,
  nextLabel,
  dialogRef,
}: {
  view: ArtLightboxView | null;
  isTop: boolean;
  onClose: () => void;
  onStep?: ((delta: -1 | 1) => void) | undefined;
  previousLabel?: string;
  nextLabel?: string;
  dialogRef?: (node: HTMLElement | null) => void;
}) {
  const candidates = view ? normalizeImageCandidates(view.imageUrls ?? null, view.imageUrl) : [];
  const signature = view ? `${view.key}\n${view.startUrl ?? ""}\n${candidates.join("\n")}` : "";
  const initialFailed = view
    ? view.initialFailedUrls !== undefined
      ? [...view.initialFailedUrls]
      : lightboxStartingFailedUrls(candidates, view.startUrl ?? view.imageUrl, view.failedUrls)
    : [];
  const [failedState, setFailedState] = useState<{ key: string; failed: string[] }>({
    key: signature,
    failed: initialFailed,
  });
  const failed = failedState.key === signature ? failedState.failed : initialFailed;

  if (!view) return null;
  const activeUrl = nextAvailableImageUrl(candidates, failed);
  if (candidates.length === 0) return null;
  const figure = view.figure;
  const step =
    !figure && onStep
      ? (delta: -1 | 1) => {
          onStep(delta);
        }
      : undefined;

  return (
    <ModalSurface
      kind="lightbox"
      title={view.title}
      isTop={isTop}
      onClose={onClose}
      className={figure ? "is-figure-mode" : ""}
      testId="art-lightbox"
      closeTestId="art-lightbox-close"
      dialogRef={dialogRef}
      onStep={step}
      footer={
        <div className="art-lb-foot">
          <p className="drawer-loc" data-testid="art-lightbox-location">
            {view.location}
          </p>
          {!figure && onStep ? (
            <div className="art-lb-nav">
              <button
                type="button"
                className="btn secondary"
                data-testid="art-lightbox-prev"
                aria-label={previousLabel ?? "Previous scene painting"}
                onClick={() => onStep(-1)}
              >
                ← Previous scene
              </button>
              <button
                type="button"
                className="btn secondary"
                data-testid="art-lightbox-next"
                aria-label={nextLabel ?? "Next scene painting"}
                onClick={() => onStep(1)}
              >
                Next scene →
              </button>
            </div>
          ) : null}
        </div>
      }
    >
      <div
        className="art-lb-stage"
        data-testid="art-lightbox-stage"
        onClick={(event) => {
          if (event.target === event.currentTarget && isTop) onClose();
        }}
      >
        {activeUrl ? (
          <img
            src={activeUrl}
            alt={view.alt}
            className={figure ? "is-figure" : undefined}
            data-testid="art-lightbox-img"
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
        ) : (
          <p className="art-lb-missing" data-testid="art-lightbox-missing">
            Image unavailable.
          </p>
        )}
      </div>
    </ModalSurface>
  );
}
