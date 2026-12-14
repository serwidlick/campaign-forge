import { Maximize, Minus, Plus, Magnet } from "lucide-react";
import { choice, icon } from "./scene-style";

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
      className="flex shrink-0 items-center gap-0.5 text-xs text-ink-300"
    >
      <button
        type="button"
        className={choice}
        title="Snap frames to guides"
        aria-label="Snap to guides"
        aria-pressed={snap}
        onClick={() => setSnap(!snap)}
      >
        <Magnet size={13} />
      </button>
      <button
        type="button"
        className={icon}
        title="Zoom out workspace"
        aria-label="Zoom out workspace"
        disabled={zoom <= 0.5}
        onClick={() => setZoom(zoom - 0.25)}
      >
        <Minus size={13} />
      </button>
      <button
        type="button"
        className={choice + " min-w-14 justify-center tabular-nums"}
        title="Fit canvas to workspace"
        aria-label="Fit canvas"
        onClick={() => setZoom(1)}
      >
        {zoom === 1 ? (
          <>
            <Maximize size={12} /> Fit
          </>
        ) : (
          Math.round(zoom * 100) + "%"
        )}
      </button>
      <button
        type="button"
        className={icon}
        title="Zoom in workspace"
        aria-label="Zoom in workspace"
        disabled={zoom >= 3}
        onClick={() => setZoom(zoom + 0.25)}
      >
        <Plus size={13} />
      </button>
    </div>
  );
}
