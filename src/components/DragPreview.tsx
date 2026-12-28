import type { RefObject } from "react";
import { createPortal } from "react-dom";

/**
 * The copy that follows the pointer during a drag. The drag fills and shows
 * it. It sits above the page, a map's own layers included. Inside a dialog, which covers the page, pass
 * `inline` and render it in that dialog.
 */
export function DragPreview({
  box,
  inline,
}: {
  box: RefObject<HTMLDivElement | null>;
  inline?: boolean;
}) {
  const preview = (
    <div
      ref={box}
      aria-hidden="true"
      hidden
      data-drag-preview
      className="pointer-events-none fixed left-0 top-0 z-[1100] text-xs text-ink-100"
    >
      <div className="rounded-md bg-ink-950 shadow-xl ring-1 ring-ember-400" />
    </div>
  );
  return inline ? preview : createPortal(preview, document.body);
}

/** Shows where a dragged row lands. Its row has to be `relative`. */
export function DropLine({ edge }: { edge?: "before" | "after" }) {
  return (
    edge && (
      <span
        aria-hidden="true"
        className={
          "pointer-events-none absolute inset-x-0 h-0.5 rounded-full bg-ember-400 " +
          (edge === "before" ? "-top-1" : "-bottom-1")
        }
      />
    )
  );
}
