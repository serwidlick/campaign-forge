import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  LoaderCircle,
  Eye,
  Pencil,
  X,
} from "lucide-react";
import { useId, useRef, useState, type MouseEvent } from "react";
import { PlaylistSelect } from "@/features/scenes/PlaylistSelect";
import { SceneThumbnail } from "@/features/scenes/SceneThumbnail";
import { useRevealRow } from "@/features/scenes/use-reveal-row";
import { cueUnchanged, type QueueEntry } from "@/features/scenes/cue-list";
import { SwitchReview } from "./SwitchReview";
import { toolButton } from "./NowPlayingParts";
import type { PlayOrder } from "./use-play-order";
import { screenNames } from "./now-playing-screens";
import type { ShowCue } from "./use-show-cue";

type OrderControls = {
  order: PlayOrder;
  cue: ShowCue;
  disabled: boolean;
};

/** Why Previous and Next cannot be used, or nothing when they can. */
function stuck(order: PlayOrder, cue: ShowCue) {
  if (!cue.targets)
    return "Choose a playing scene or show one from Scenes first.";
  if (order.position < 0)
    return "The playing scene is not in this play order. Choose a scene from the list.";
}

/** What choosing a cue does, for its title. */
function action(entry: QueueEntry, cue: ShowCue) {
  if (entry.missing) return entry.missing + " · " + entry.name;
  return cue.targets
    ? "Show " + entry.name + " on " + screenNames(cue.targets)
    : "Open " + entry.name + " privately in the editor";
}

/** The second click of a double click lands on the button's next scene
 * once the first show finishes. Only a single click (or a key) shows. */
const once = (event: MouseEvent) => event.detail < 2;

/** Offer the editor only while the refused cue is still available. */
export function CueWarning({ order, cue, disabled }: OrderControls) {
  if (cue.reviewing)
    return <SwitchReview controller={cue.controller} review={cue.reviewing} />;
  if (!cue.refused) return null;
  const { entry, reason } = cue.refused;
  const available = order.queue && cueUnchanged(order.queue, entry);
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-amber-400/40 bg-ink-900 px-3 py-2 text-xs text-amber-200 shadow-lg"
    >
      <p className="min-w-0 flex-1 basis-60">{reason}</p>
      {available && (
        <button
          type="button"
          className={toolButton}
          disabled={disabled}
          onClick={() => order.openInScenes(entry)}
        >
          Open in Scenes
        </button>
      )}
      <button
        type="button"
        className="rounded p-1 hover:bg-ink-700"
        aria-label="Dismiss"
        onClick={cue.dismiss}
      >
        <X size={14} />
      </button>
    </div>
  );
}

export function PlayOrderNav({ order, cue, disabled }: OrderControls) {
  const { queue, position } = order;
  if (!queue?.length && !order.loading) return null;
  const reason = stuck(order, cue);
  function step(direction: -1 | 1) {
    const previous = direction === -1;
    const entry = reason ? undefined : queue?.[position + direction];
    const verb = previous ? "previous" : "next";
    const label = "Show " + verb;
    const title =
      reason ??
      (entry ? action(entry, cue) : "No " + verb + " scene in this play order");
    return (
      <button
        type="button"
        className={
          "h-[29px] min-w-0 truncate rounded-[7px] border px-1.5 sm:px-2.5 disabled:cursor-not-allowed disabled:text-ink-400 " +
          (previous
            ? "border-transparent text-ink-200 enabled:hover:bg-ink-800"
            : "border-ink-700 enabled:border-ember-400/40 enabled:bg-ember-500/10 enabled:text-ember-200 enabled:hover:bg-ember-500/20")
        }
        aria-label={entry ? label + " · " + entry.name : label}
        title={title}
        disabled={disabled || !entry || !!entry.missing}
        onClick={(e) => {
          if (entry && once(e)) void cue.show(entry);
        }}
      >
        {previous ? (
          <ChevronLeft size={16} className="mx-auto min-[24rem]:hidden" />
        ) : (
          <ChevronRight size={16} className="mx-auto min-[24rem]:hidden" />
        )}
        <span className="hidden min-[24rem]:inline sm:hidden">
          {previous ? "Previous" : "Next"}
        </span>
        <span className="hidden sm:inline">
          {label}
          {entry && " · " + entry.name}
        </span>
      </button>
    );
  }
  return (
    <div className="grid min-w-0 max-w-[34rem] flex-1 grid-cols-[1fr_auto_1fr] items-center gap-1 sm:gap-2">
      {step(-1)}
      <span
        className="min-w-16 text-center text-xs whitespace-nowrap tabular-nums text-ink-300 aria-busy:text-ember-300"
        aria-busy={!!cue.showing}
      >
        {reason || !queue ? "—" : position + 1 + " of " + queue.length}
      </span>
      {step(1)}
      <span role="status" className="sr-only">
        {cue.showing &&
          (cue.inspecting ? "Previewing " : "Showing ") +
            cue.showing.name +
            "…"}
      </span>
    </div>
  );
}

// A GM-only saved thumbnail. Only the large on-screen picture accepts map gestures.
function UpNext({ order }: { order: PlayOrder }) {
  const next =
    order.position < 0 ? undefined : order.queue?.[order.position + 1];
  if (!next) {
    return (
      <p className="flex h-9 shrink-0 items-center text-xs text-ink-400 @min-[58rem]/now:h-14">
        {order.position >= 0
          ? "End of queue"
          : order.queue?.length
            ? "No scene selected"
            : null}
      </p>
    );
  }
  return (
    <section
      aria-label="Up next"
      className="flex h-9 min-w-0 flex-1 items-center gap-2 @min-[58rem]/now:h-14 @min-[58rem]/now:flex-none"
    >
      {next.scene && !next.missing && (
        <SceneThumbnail
          scene={next.scene}
          revision={order.thumbnailVersion}
          size="flex h-9 w-14 @min-[58rem]/now:h-12 @min-[58rem]/now:w-20"
        />
      )}
      <div className="min-w-0">
        <div
          className={
            "text-[11px] tracking-wide text-ink-300 uppercase" +
            (next.missing && next.missing !== next.name
              ? " @max-[58rem]/now:sr-only"
              : "")
          }
        >
          Up next
        </div>
        <div className="truncate font-medium text-ink-100" title={next.name}>
          {next.name}
        </div>
        {next.missing && next.missing !== next.name && (
          <p className="truncate text-xs text-amber-300" title={next.missing}>
            {next.missing}
          </p>
        )}
      </div>
    </section>
  );
}

/** A visible Show action sends the saved scene. The pencil opens the same
 * occurrence for private editing, including its notes on a repeated visit. */
function OrderRow({
  entry,
  index,
  order,
  cue,
  disabled,
}: OrderControls & { entry: QueueEntry; index: number }) {
  const name = index + 1 + ". " + entry.name;
  const current = index === order.position;
  const sending = cue.showing?.cue.id === entry.cue.id;
  const unavailable = disabled || !!entry.missing;
  const title = action(entry, cue);
  const open = () => order.openInScenes(entry);
  return (
    <li
      className={
        "flex items-center gap-1 rounded-[7px] p-1 " +
        (current ? "bg-ember-500/15 text-ember-300" : "text-ink-200")
      }
    >
      <button
        type="button"
        aria-current={current ? "true" : undefined}
        aria-busy={sending}
        aria-label={name + " · " + title}
        disabled={unavailable}
        title={title}
        className="flex min-h-8 min-w-0 flex-1 items-center justify-between gap-1.5 rounded px-1.5 py-1 text-left enabled:hover:bg-ink-800 disabled:cursor-not-allowed disabled:text-ink-400"
        onClick={(e) => {
          if (!once(e)) return;
          if (cue.targets) void cue.show(entry);
          else open();
        }}
      >
        <span className="min-w-0">
          <span data-cue-name className="block break-words">
            {name}
          </span>
          {entry.missing && entry.missing !== entry.name && (
            <span className="block text-[11px] text-amber-300">
              {entry.missing}
            </span>
          )}
        </span>
        {!entry.missing && (
          <span className="relative shrink-0 text-xs font-medium text-ember-300">
            <span className={sending ? "invisible" : undefined}>
              {cue.targets ? "Show" : "Open"}
            </span>
            {sending && (
              <LoaderCircle
                size={14}
                aria-hidden
                className="absolute inset-0 m-auto motion-safe:animate-spin"
              />
            )}
          </span>
        )}
      </button>
      {cue.targets && !entry.missing && (
        <button
          type="button"
          title="Private preview"
          aria-label={"Private preview · " + name}
          disabled={unavailable}
          className="grid size-8 shrink-0 place-items-center rounded text-ink-300 enabled:hover:bg-ink-800 enabled:hover:text-ink-100 disabled:opacity-40"
          onClick={(e) => {
            if (once(e)) void cue.show(entry, true);
          }}
        >
          <Eye size={15} aria-hidden />
        </button>
      )}
      {cue.targets && !entry.missing && (
        <button
          type="button"
          title="Open in editor"
          aria-label={"Open in editor · " + name}
          disabled={unavailable}
          className="grid size-8 shrink-0 place-items-center rounded text-ink-300 enabled:hover:bg-ink-800 enabled:hover:text-ink-100 disabled:opacity-40"
          onClick={open}
        >
          <Pencil size={14} aria-hidden />
        </button>
      )}
    </li>
  );
}

/** Narrow dialogs fold the same list above the picture. Keep the next
 * thumbnail and the live controls in sight while the list is closed. */
export function PlayOrderRail(props: OrderControls) {
  const { order, cue, disabled } = props;
  const { queue, position, active, missing } = order;
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const rows = useRef<HTMLOListElement>(null);
  const list = useRevealRow(position, queue?.[position]?.cue.id, rows);
  if (!queue) return null;
  return (
    <nav
      aria-label="Play order"
      className="col-span-full flex min-h-0 min-w-0 flex-col gap-2 border-b border-ink-800 bg-ink-900/50 px-3 py-2 @min-[58rem]/now:col-auto @min-[58rem]/now:border-r @min-[58rem]/now:border-b-0 @min-[58rem]/now:py-4"
    >
      <div className="flex min-h-9 min-w-0 items-center gap-3 @min-[58rem]/now:flex-col @min-[58rem]/now:items-stretch">
        <h3 className="hidden font-semibold text-ink-100 @min-[58rem]/now:block">
          Queue
        </h3>
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={listId}
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-[7px] border border-ink-700 px-2.5 hover:bg-ink-800 @min-[58rem]/now:hidden"
          onClick={() => setExpanded(!expanded)}
        >
          Queue{" "}
          <ChevronDown
            size={14}
            aria-hidden
            className={expanded ? "rotate-180" : ""}
          />
        </button>
        <UpNext order={order} />
      </div>
      <div
        id={listId}
        className={
          (expanded ? "flex" : "hidden") +
          " min-h-0 flex-1 flex-col gap-2 @min-[58rem]/now:flex"
        }
      >
        <PlaylistSelect
          data={order}
          label="Scene playlist"
          className="w-full min-w-0 shrink-0 rounded-md border border-ink-700 bg-ink-950 px-2 py-1.5 text-ink-100"
          disabled={disabled || order.loading || !!order.error}
          onChange={(id) => {
            cue.dismiss();
            order.select(id);
          }}
        />
        {order.error ? (
          <p className="text-xs text-amber-200">
            Play order unavailable · {order.error}
          </p>
        ) : order.loading ? (
          <LoaderCircle
            aria-label="Loading queue"
            size={16}
            className="self-center text-ink-400 motion-safe:animate-spin"
          />
        ) : (
          !queue.length && (
            <p className="text-xs text-ink-400">
              {missing
                ? "Choose another playlist."
                : active
                  ? "No scenes in this playlist."
                  : "No saved scenes yet."}
            </p>
          )
        )}
        <div
          ref={list}
          className="relative max-h-[25dvh] min-h-0 overflow-y-auto overscroll-contain @min-[58rem]/now:max-h-none"
        >
          <ol ref={rows} className="space-y-1">
            {queue.map((entry, index) => (
              <OrderRow
                key={entry.cue.id}
                entry={entry}
                index={index}
                {...props}
              />
            ))}
          </ol>
        </div>
      </div>
    </nav>
  );
}
