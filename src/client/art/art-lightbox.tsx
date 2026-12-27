import { useEffect, useState } from "react";
import { ModalSurface } from "../ui/modal-surface.tsx";

export interface ArtLightboxView {
  key: string;
  title: string;
  location: string;
  imageUrl: string;
  alt: string;
  figure: boolean;
}

// Scene/figure lightbox foundation. Opens only for a real image URL (never for
// placeholder art). Supports figure mode over an open drawer and scene mode
// with real Previous/Next navigation when more than one scene is supplied.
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
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  useEffect(() => {
    setFailedUrl(null);
  }, [view?.key, view?.imageUrl]);

  if (!view || !view.imageUrl) return null;
  const failed = failedUrl === view.imageUrl;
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
        {failed ? (
          <p className="art-lb-missing">Image unavailable.</p>
        ) : (
          <img
            src={view.imageUrl}
            alt={view.alt}
            className={figure ? "is-figure" : undefined}
            data-testid="art-lightbox-img"
            onError={() => setFailedUrl(view.imageUrl)}
          />
        )}
      </div>
    </ModalSurface>
  );
}
