import { choice } from "@/features/scenes/scene-style";
import type { SceneItem } from "@/features/scenes/model";
import type { SceneStep } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import type { RunningScene } from "./use-running-scene";

/** Only the host knows the running turn, including anonymous and hidden rows.
 * Send an intent for one visible layer. No editor state participates in play. */
export function ShowActions({
  items,
  run,
  disabled,
  supported,
}: {
  items: SceneItem[];
  run: RunningScene;
  disabled: boolean;
  supported: boolean;
}) {
  const pages = useCampaignStore((s) => s.elements);
  const boards = new Map<string, string>();
  for (const item of items) {
    if (
      !item.locked &&
      (item.kind === "initiative" || item.kind === "battle") &&
      item.sourceId &&
      !boards.has(item.sourceId)
    )
      boards.set(item.sourceId, item.id);
  }
  const date = items.find((i) => !i.locked && i.kind === "date");
  if (!date && !boards.size) return null;
  if (!supported)
    return (
      <p className="text-ink-400">
        Update the host to run turns or dates temporarily.
      </p>
    );
  const tv = run.screens[0];
  const step = (id: string, kind: SceneStep["kind"]) =>
    run.map.submit({ kind: "step", step: { id, kind } });
  return (
    <>
      {[...boards].map(([source, id]) => {
        const board = tv?.turnRosters?.[source];
        if (!board) return null;
        const current =
          board.current != null ? board.names[board.current] : undefined;
        return (
          <div key={id} className="rounded-md bg-ink-950 p-2">
            <p className="truncate font-medium">
              {pages.find((e) => e.id === source)?.name ?? "Encounter"}
            </p>
            <p className="text-ink-300">
              {current ? "Now · " + current : "No public turn"}
            </p>
            <div className="mt-1 flex flex-wrap gap-1">
              {board.running && (
                <button
                  type="button"
                  className={choice}
                  disabled={disabled || !board.canPrevious}
                  onClick={() => step(id, "previous")}
                >
                  Previous turn
                </button>
              )}
              {(board.running || board.canStart) && (
                <button
                  type="button"
                  className={choice + " bg-ember-500/15 text-ember-300"}
                  disabled={
                    disabled ||
                    (board.running
                      ? !board.canNext
                      : run.map.hasPending(id, "start"))
                  }
                  onClick={() => step(id, board.running ? "next" : "start")}
                >
                  {board.running ? "Next turn" : "Start encounter"}
                </button>
              )}
            </div>
          </div>
        );
      })}
      {date && tv?.canAdvanceDay && (
        <button
          type="button"
          className={choice + " self-start border border-ink-700"}
          disabled={disabled}
          onClick={() => step(date.id, "day")}
        >
          Advance day
        </button>
      )}
    </>
  );
}
