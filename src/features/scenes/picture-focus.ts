import { frameSize, viewport, type Picture } from "./editor-layers";
import { cropCenter, type Scene, type SceneItem } from "./model";

type Dimensions = Pick<Picture, "width" | "height">;
type View = NonNullable<SceneItem["view"]>;
type Frame = Pick<SceneItem, "fit" | "rect">;

// Measure the portion of the original picture inside the frame, using the
// canvas renderer's pixel rounding and the same fit and crop transform.
export function visibleArea(
  canvas: Scene["canvas"],
  frame: Frame,
  picture: Dimensions,
  zoom: number,
) {
  const { width, height } = frameSize(canvas, frame.rect);
  const scaled = viewport(
    { fit: frame.fit, view: { center: [0.5, 0.5], zoom } },
    width,
    height,
    picture,
  );
  // Ignore subpixel rounding errors on the exact-fit axis.
  const extent = (span: number, length: number) =>
    length - span < 1e-6 ? 1 : span / length;
  return {
    width: extent(width, scaled.width),
    height: extent(height, scaled.height),
  };
}

// Never reveal a blank edge when dragging to the corner or zooming out.
// Keep the full picture centred along any letterboxed axis.
export function pictureView(
  [x, y]: View["center"],
  zoom: number,
  area?: Dimensions,
): View | null {
  const cx = cropCenter(x, area?.width ?? 0);
  const cy = cropCenter(y, area?.height ?? 0);
  return zoom === 1 && cx === 0.5 && cy === 0.5
    ? null
    : { zoom, center: [cx, cy] };
}
