import { useEffect, useState } from "react";

// Speaker/person portrait foundation. When there is no image URL, or an image
// fails to load, it renders nothing at all: no placeholder box and no initials
// (binding art-off and original-NPC rules). CP7 supplies real resolved URLs.
export function SpeakerPortrait({
  url,
  alt = "",
  onOpen,
  className = "",
}: {
  url?: string | null;
  alt?: string;
  onOpen?: ((trigger: HTMLButtonElement) => void) | undefined;
  className?: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  useEffect(() => {
    setFailedUrl(null);
  }, [url]);
  if (!url || failedUrl === url) return null;

  const image = <img src={url} alt={alt} loading="lazy" onError={() => setFailedUrl(url)} />;
  if (onOpen) {
    return (
      <button
        type="button"
        className={`figure-open ${className}`.trim()}
        onClick={(e) => onOpen(e.currentTarget)}
      >
        <span className="avatar">{image}</span>
      </button>
    );
  }
  return <span className={`avatar ${className}`.trim()}>{image}</span>;
}
