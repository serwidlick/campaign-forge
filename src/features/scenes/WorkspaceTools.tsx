import { Magnet, Minus, Plus } from "lucide-react";
import { icon } from "./scene-style";

const tool = icon + " p-1";

/** Snap and the workspace zoom, ending with Fit, at the toolbar's right. */
export function WorkspaceTools({
  zoom,
  snap,
  setZoom,
  setSnap,
}: {
  zoom: number;
  snap: boolean;
  setZoom: (zoom: number) => void;
  setSnap: (snap: boolean) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Workspace view"
      className="ml-auto flex shrink-0 items-center gap-0.5 text-[13px] text-ink-300"
    >
      <button
        type="button"
        className={tool + " mr-1"}
        title="Snap frames to guides"
        aria-label="Snap to guides"
        aria-pressed={snap}
        onClick={() => setSnap(!snap)}
      >
        <Magnet size={14} />
      </button>
      <button
        type="button"
        className={tool}
        title="Zoom out workspace"
        aria-label="Zoom out workspace"
        disabled={zoom <= 0.5}
        onClick={() => setZoom(zoom - 0.25)}
      >
        <Minus size={14} />
      </button>
      <button
        type="button"
        className="min-w-9 rounded px-1 py-1 tabular-nums hover:text-ink-100"
        title="Fit canvas to workspace"
        aria-label="Fit canvas"
        onClick={() => setZoom(1)}
      >
        {zoom === 1 ? "Fit" : Math.round(zoom * 100) + "%"}
      </button>
      <button
        type="button"
        className={tool}
        title="Zoom in workspace"
        aria-label="Zoom in workspace"
        disabled={zoom >= 3}
        onClick={() => setZoom(zoom + 0.25)}
      >
        <Plus size={14} />
      </button>
    </div>
  );
}
