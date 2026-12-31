// Pure face-crop geometry for three-quarter figure portraits. The painted head
// sits in the top band of the image, so the crop scales the image until that
// band fills the face box height (and at least the box width), centred
// horizontally and top-aligned. It is computed from the image's real natural
// size after load, never from the requested aspect ratio, so a painter that
// returns another size still gets a head crop. No DOM and no React.

// Share of the image height the head band occupies in a three-quarter figure.
export const FACE_CROP_HEAD_SHARE = 0.38;

export interface FaceCropBox {
  width: number;
  height: number;
}

export interface FaceCropGeometry {
  widthPx: number;
  heightPx: number;
  leftPx: number;
  topPx: number;
}

export function faceCrop(
  naturalWidth: number,
  naturalHeight: number,
  box: FaceCropBox,
): FaceCropGeometry | null {
  if (
    !Number.isFinite(naturalWidth) ||
    !Number.isFinite(naturalHeight) ||
    !Number.isFinite(box.width) ||
    !Number.isFinite(box.height) ||
    naturalWidth <= 0 ||
    naturalHeight <= 0 ||
    box.width <= 0 ||
    box.height <= 0
  ) {
    return null;
  }
  const scale = Math.max(box.height / (FACE_CROP_HEAD_SHARE * naturalHeight), box.width / naturalWidth);
  const widthPx = naturalWidth * scale;
  const heightPx = naturalHeight * scale;
  return {
    widthPx,
    heightPx,
    leftPx: (box.width - widthPx) / 2,
    topPx: 0,
  };
}

// The three-quarter crop applies only while the leading face candidate (the
// assignment URL) is the one on screen. Once error walking falls back to a
// linked expression sprite or an avatar, the plain cover fit returns; a
// full-body figure is never a face at all.
export function faceCropAppliesTo(
  faceFraming: "portrait" | "three-quarter" | null | undefined,
  candidates: readonly string[],
  activeUrl: string | null,
): boolean {
  return (
    faceFraming === "three-quarter" &&
    candidates.length > 0 &&
    activeUrl !== null &&
    activeUrl === candidates[0]
  );
}
