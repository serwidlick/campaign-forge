import { useLayoutEffect, useRef } from "react";
import type { PlayOrder } from "./use-play-order";

const stageHint = "Stages it privately in Run session. Show it from Scenes.";

/** Why Previous and Next cannot be used, or nothing when they can. */
function stuck(order: PlayOrder, playing: boolean) {
  if (!playing) return "Nothing is playing. Choose a scene in the play order.";
  if (order.position < 0)
    return "The playing scene is not in this play order. Choose a scene from the list.";
}

/** Previous, the position and Next, as in the Run session bar. */
export function PlayOrderNav({
  order,
  playing,
  disabled,
}: {
  order: PlayOrder;
  playing: boolean;
  disabled: boolean;
}) {
  const { queue, position, choose } = order;
  if (!queue?.length) return null;
  const reason = stuck(order, playing);
  const prev = reason ? undefined : queue[position - 1];
  const next = reason ? undefined : queue[position + 1];
  const title = (verb: string, entry?: (typeof queue)[number]) =>
    reason ??
    (!entry
      ? "No " + verb + " scene in this play order"
      : entry.missing
        ? entry.missing + " · " + entry.name
        : "Stage " + verb + " scene · " + entry.name + ". " + stageHint);
  return (
    <div className="flex min-w-0 items-center gap-x-4">
      <button
        type="button"
        className="min-w-0 truncate rounded text-ink-200 hover:text-ink-100 disabled:cursor-not-allowed disabled:text-ink-400"
        title={title("previous", prev)}
        disabled={disabled || !prev || !!prev.missing}
        onClick={() => prev && choose(prev)}
      >
        Previous{prev ? " · " + prev.name : ""}
      </button>
      {!reason && (
        <span className="shrink-0 text-xs tabular-nums text-ink-300">
          {position + 1} of {queue.length}
        </span>
      )}
      <button
        type="button"
        className="min-w-0 truncate rounded-[7px] border border-ink-700 px-3 py-[5px] text-ink-100 hover:bg-ink-800 disabled:cursor-not-allowed disabled:text-ink-400 disabled:hover:bg-transparent"
        title={title("next", next)}
        disabled={disabled || !next || !!next.missing}
        onClick={() => next && choose(next)}
      >
        Next{next ? " · " + next.name : ""}
      </button>
    </div>
  );
}

/** The play order rail: the playing scene highlighted, any staged cue marked. */
export function PlayOrderRail({
  order,
  disabled,
}: {
  order: PlayOrder;
  disabled: boolean;
}) {
  const { queue, position, staged, playlistName, choose } = order;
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
          const isStaged = !!staged && entry.cue.id === staged && !current;
          return (
            <li key={entry.cue.id}>
              <button
                type="button"
                aria-current={current ? "true" : undefined}
                disabled={disabled || !!entry.missing}
                title={
                  entry.missing
                    ? entry.missing + " · " + entry.name
                    : "Stage " + entry.name + ". " + stageHint
                }
                className={
                  "w-full rounded-[7px] p-2 text-left disabled:cursor-not-allowed " +
                  (current
                    ? "bg-ember-500/15 font-semibold text-ember-300"
                    : entry.missing
                      ? "text-ink-400"
                      : "text-ink-200 hover:bg-ink-800 disabled:hover:bg-transparent")
                }
                onClick={() => choose(entry)}
              >
                <span className="break-words">
                  {n + 1}. {entry.name}
                </span>
                {entry.missing && (
                  <span className="block text-[11px] text-amber-300">
                    {entry.missing}
                  </span>
                )}
                {isStaged && (
                  <span className="block text-[11px] font-normal text-ink-400">
                    Staged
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
