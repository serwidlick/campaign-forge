import { useLayoutEffect, useRef, type MouseEvent } from "react";
import type { QueueEntry } from "@/stores/run-session-store";
import type { PlayOrder } from "./use-play-order";
import { screenNames, type ShowCue } from "./use-show-cue";

/** Why Previous and Next cannot be used, or nothing when they can. */
function stuck(order: PlayOrder, cue: ShowCue) {
  if (!cue.targets)
    return "Nothing is playing here. Show a scene from Scenes first.";
  if (order.position < 0)
    return "The playing scene is not in this play order. Choose a scene from the list.";
}

/** What choosing a cue does, for its title. */
function action(entry: QueueEntry, cue: ShowCue) {
  if (entry.missing) return entry.missing + " · " + entry.name;
  return cue.targets
    ? "Show " + entry.name + " on " + screenNames(cue.targets)
    : "Open " + entry.name + " in Scenes. Nothing is playing here to replace.";
}

/** The second click of a double click lands on the button's next scene
 * once the first show finishes. Only a single click (or a key) shows. */
const once = (event: MouseEvent) => event.detail < 2;

/** Previous, the position and Next, as in the Run session bar. */
export function PlayOrderNav({
  order,
  cue,
  disabled,
}: {
  order: PlayOrder;
  cue: ShowCue;
  disabled: boolean;
}) {
  const { queue, position } = order;
  if (!queue?.length) return null;
  const reason = stuck(order, cue);
  const prev = reason ? undefined : queue[position - 1];
  const next = reason ? undefined : queue[position + 1];
  const busy = disabled || !!cue.showing;
  const title = (verb: string, entry?: QueueEntry) =>
    reason ??
    (entry ? action(entry, cue) : "No " + verb + " scene in this play order");
  return (
    <div className="flex min-w-0 items-center gap-x-4">
      <button
        type="button"
        className="min-w-0 truncate rounded text-ink-200 hover:text-ink-100 disabled:cursor-not-allowed disabled:text-ink-400"
        title={title("previous", prev)}
        disabled={busy || !prev || !!prev.missing}
        onClick={(e) => {
          if (prev && once(e)) void cue.show(prev);
        }}
      >
        Previous{prev ? " · " + prev.name : ""}
      </button>
      {cue.showing ? (
        <span role="status" className="min-w-0 truncate text-xs text-ink-200">
          Showing {cue.showing.name}…
        </span>
      ) : (
        !reason && (
          <span className="shrink-0 text-xs tabular-nums text-ink-300">
            {position + 1} of {queue.length}
          </span>
        )
      )}
      <button
        type="button"
        className="min-w-0 truncate rounded-[7px] border border-ink-700 px-3 py-[5px] text-ink-100 hover:bg-ink-800 disabled:cursor-not-allowed disabled:text-ink-400 disabled:hover:bg-transparent"
        title={title("next", next)}
        disabled={busy || !next || !!next.missing}
        onClick={(e) => {
          if (next && once(e)) void cue.show(next);
        }}
      >
        Next{next ? " · " + next.name : ""}
      </button>
    </div>
  );
}

/** The play order rail, the playing scene highlighted. A row shows its scene. */
export function PlayOrderRail({
  order,
  cue,
  disabled,
}: {
  order: PlayOrder;
  cue: ShowCue;
  disabled: boolean;
}) {
  const { queue, position, playlistName, openInScenes } = order;
  const list = useRef<HTMLOListElement>(null);
  // Keep the playing scene in view when the dialog opens.
  useLayoutEffect(() => {
    list.current
      ?.querySelector("[aria-current]")
      ?.scrollIntoView({ block: "nearest" });
  }, [position]);
  if (!queue) return null;
  return (
    <nav
      aria-label="Play order"
      className="flex min-h-0 flex-col gap-1.5 border-r border-ink-800 p-3"
    >
      <h3 className="truncate pb-1 text-xs text-ink-300" title={playlistName}>
        {playlistName ? "Playlist · " + playlistName : "Play order"}
      </h3>
      {!queue.length && (
        <p className="text-xs text-ink-400">No saved scenes yet.</p>
      )}
      <ol
        ref={list}
        className="-mx-1 flex min-h-0 flex-col gap-1.5 px-1 [overflow-y:auto]"
      >
        {queue.map((entry, n) => {
          const current = n === position;
          const sending = cue.showing?.cue.id === entry.cue.id;
          return (
            <li key={entry.cue.id}>
              <button
                type="button"
                aria-current={current ? "true" : undefined}
                disabled={disabled || !!cue.showing || !!entry.missing}
                title={action(entry, cue)}
                className={
                  "w-full rounded-[7px] p-2 text-left disabled:cursor-not-allowed " +
                  (current
                    ? "bg-ember-500/15 font-semibold text-ember-300"
                    : entry.missing
                      ? "text-ink-400"
                      : "text-ink-200 hover:bg-ink-800 disabled:hover:bg-transparent")
                }
                onClick={(e) => {
                  if (!once(e)) return;
                  if (cue.targets) void cue.show(entry);
                  else openInScenes(entry);
                }}
              >
                <span className="break-words">
                  {n + 1}. {entry.name}
                </span>
                {entry.missing && (
                  <span className="block text-[11px] text-amber-300">
                    {entry.missing}
                  </span>
                )}
                {sending && (
                  <span className="block text-[11px] font-normal text-ink-300">
                    Showing…
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
