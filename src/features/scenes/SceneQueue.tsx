import {
  ArrowLeft,
  ArrowRight,
  Monitor,
  Plus,
  ScanEye,
  Settings2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/Button";
import { onScreens, type DisplayRow } from "./display-status";
import { searchByName } from "./model";
import { PlaylistSelect } from "./PlaylistSelect";
import { choice, field, icon, title } from "./scene-style";
import { useRevealRow } from "./use-reveal-row";
import type { useSceneQueue } from "./use-scene-queue";
import { SceneThumbnail } from "./SceneThumbnail";
import { MediaButton } from "./MediaJobStatus";

type Browser = ReturnType<typeof useSceneQueue>;

export function BrowserSwitch({
  active,
  disabled,
  choose,
}: {
  active?: boolean;
  disabled: boolean;
  choose: (inQueue: boolean) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Scene browser"
      className="flex items-center rounded-lg border border-ink-700 p-0.5"
    >
      {(["Library", "Queue"] as const).map((label) => {
        const queue = label === "Queue";
        return (
          <button
            type="button"
            key={label}
            aria-pressed={active === queue}
            className={choice + " flex-1"}
            disabled={disabled}
            onClick={() => choose(queue)}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

type Props = {
  browser: Browser;
  edit: (fresh: boolean) => void;
};

function QueueNavigation({ browser, edit }: Props) {
  const { queue, index, stage, current, loading, blocked } = browser;
  const prev = queue[index - 1];
  const next = queue[index + 1];
  const previousLabel = prev ? "Open previous · " + prev.name : "Open previous";
  const action = blocked ? "Skip" : "Open next";
  const nextLabel = next ? action + " · " + next.name : action;
  const notes = [current?.session, current?.beat, current?.cue.note].filter(
    Boolean,
  );
  return (
    <>
      <div className="flex shrink-0 items-center justify-between">
        <button
          type="button"
          className={icon}
          aria-label={previousLabel}
          title={previousLabel}
          disabled={loading || !prev}
          onClick={() => void stage(index - 1)}
        >
          <ArrowLeft size={14} />
        </button>
        <span className="text-[11px] tabular-nums text-ink-300">
          {index + 1}/{queue.length}
        </span>
        <button
          type="button"
          className={
            icon +
            " gap-1 enabled:bg-ember-500/10 enabled:text-ember-300 enabled:hover:bg-ember-500/20"
          }
          aria-label={nextLabel}
          title={nextLabel}
          disabled={loading || !next}
          onClick={() => void stage(index + 1)}
        >
          {action}
          <ArrowRight
            size={14}
            className="hidden @max-[56rem]/scenes:block @min-[70rem]/scenes:block"
          />
        </button>
      </div>
      {blocked ? (
        <div
          role="alert"
          className="flex shrink-0 flex-wrap items-center gap-1 text-amber-200"
        >
          {browser.missing
            ? "Playlist missing"
            : (current?.missing ?? "Cue changed")}{" "}
          · The previous draft stays private.
          {browser.playlist ? (
            <Button size="sm" variant="ghost" onClick={() => edit(false)}>
              Repair
            </Button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => browser.select("")}
            >
              Use play order
            </Button>
          )}
        </div>
      ) : (
        notes.length > 0 && (
          <details className="group/cue shrink-0 text-ink-300">
            <summary className="cursor-pointer truncate">
              GM only
              <span className="group-open/cue:hidden">
                {" "}
                · {notes.join(" · ")}
              </span>
            </summary>
            <p className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-words">
              {notes.join("\n")}
            </p>
          </details>
        )
      )}
    </>
  );
}

export function SceneQueue({
  browser,
  rows,
  live,
  edit,
  revision,
  modern,
  media,
}: Props & {
  rows: DisplayRow[];
  live: boolean;
  revision: number;
  modern: boolean;
  media?: () => void;
}) {
  const [search, setSearch] = useState("");
  const { queue, index, stage, playlist, select, loading } = browser;
  // Number cues before filtering so Open and Preview address the same
  // occurrence even if the same scene appears several times.
  const matches = useMemo(
    () =>
      searchByName(
        queue.map((entry, n) => ({ entry, n, name: entry.name })),
        search,
      ),
    [queue, search],
  );
  const playing = new Map<string, DisplayRow[]>();
  for (const row of rows) {
    const entry = browser.onScreen(row);
    if (!entry) continue;
    const id = entry.cue.id;
    const screens = playing.get(id);
    if (screens) screens.push(row);
    else playing.set(id, [row]);
  }
  const list = useRevealRow(
    matches.findIndex(({ n }) => n === index),
    browser.current?.cue.id,
  );
  return (
    <section
      aria-label="Queue"
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2 text-xs [&_input]:text-xs [&_select]:text-xs"
    >
      <div className="flex gap-1">
        <PlaylistSelect
          data={browser}
          label="Playlist"
          onChange={select}
          disabled={loading}
        />
        {modern && (
          <button
            type="button"
            aria-label="New playlist"
            title="New playlist"
            className={icon}
            disabled={loading}
            onClick={() => edit(true)}
          >
            <Plus size={15} />
          </button>
        )}
        {playlist && (
          <button
            type="button"
            aria-label="Edit playlist"
            title="Edit playlist"
            className={icon}
            disabled={loading}
            onClick={() => edit(false)}
          >
            <Settings2 size={15} />
          </button>
        )}
      </div>
      <input
        type="search"
        className={field}
        aria-label="Find cue"
        placeholder="Find cue"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <QueueNavigation browser={browser} edit={edit} />
      <div
        ref={list}
        role="group"
        aria-label="Scene queue"
        className="relative min-h-16 flex-1 space-y-1 overflow-auto overscroll-contain"
      >
        {!queue.length && !browser.missing && (
          <p className="p-1 text-ink-300">
            {playlist
              ? "No scenes in this playlist."
              : "Add saved scenes to prepare a queue."}
          </p>
        )}
        {!!queue.length && !matches.length && (
          <p className="p-1 text-ink-300">No matching cues.</p>
        )}
        {matches.map(({ entry, n }) => {
          const screens = playing.get(entry.cue.id);
          const note =
            entry.missing ?? entry.beat ?? entry.session ?? entry.cue.note;
          const selected = index === n;
          const editing = selected && !browser.blocked;
          return (
            <div
              key={entry.cue.id}
              aria-current={selected ? "step" : undefined}
              className={
                "flex min-w-0 items-center rounded-md pr-1 " +
                (selected
                  ? "bg-ember-500/15 text-ember-300"
                  : "hover:bg-ink-800")
              }
            >
              <button
                type="button"
                disabled={loading}
                aria-pressed={selected}
                title={"Open privately · " + entry.name}
                className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md py-1.5 pl-1.5 text-left"
                onClick={() => void stage(n)}
              >
                {entry.scene && (
                  <SceneThumbnail
                    scene={entry.scene}
                    revision={revision}
                    size="hidden h-[22px] w-10 @min-[70rem]/scenes:flex"
                  />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">
                    {n + 1}. {entry.name}
                  </span>
                  {note && (
                    <span
                      title={note}
                      className={
                        "block truncate text-[11px] " +
                        (entry.missing ? "text-amber-300" : "text-ink-300")
                      }
                    >
                      {note}
                    </span>
                  )}
                  {(editing || screens) && (
                    <span className="flex flex-wrap items-center gap-x-2 text-[11px]">
                      {editing &&
                        (live ? (
                          <span className="text-red-200">Live</span>
                        ) : (
                          <span>Editing privately</span>
                        ))}
                      {screens && (
                        <span
                          className="flex min-w-0 items-center gap-1 text-emerald-300"
                          title={onScreens(screens, entry.cue.sceneId)}
                        >
                          <Monitor size={12} className="shrink-0" />
                          <span className="sr-only">On screen </span>
                          <span className="truncate">
                            {screens.map((s) => s.target).join(", ")}
                          </span>
                        </span>
                      )}
                    </span>
                  )}
                </span>
              </button>
              {!entry.missing && (
                <button
                  type="button"
                  aria-label={"Preview cue " + (n + 1) + " · " + entry.name}
                  title={
                    editing
                      ? "Preview this draft privately"
                      : "Open and preview privately"
                  }
                  disabled={!browser.canPreview || loading}
                  className={icon + " size-8 hover:text-ember-300"}
                  onClick={() => void stage(n, true)}
                >
                  <ScanEye size={15} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <div className="grid max-h-[35%] grid-cols-1 gap-1 overflow-auto border-t border-ink-700 pt-2 @min-[21rem]/scenes:@max-[56rem]/scenes:grid-cols-2">
        <h3 className={title + " col-span-full"}>Displays · {rows.length}</h3>
        {!rows.length && (
          <p className="col-span-full text-ink-400">No paired screens</p>
        )}
        {rows.map((row) => (
          <div
            key={row.key}
            className="rounded-md bg-ink-950 p-2"
            title={
              row.revision !== undefined
                ? "Last confirmed · " + row.revision
                : undefined
            }
          >
            <div className="flex flex-wrap justify-between gap-1">
              <strong className={row.selected ? "text-ember-300" : ""}>
                {row.label}
              </strong>
              <span
                className={row.active ? "text-emerald-300" : "text-ink-300"}
              >
                {row.status}
              </span>
            </div>
            <p className="break-words">
              {row.confirmed}
              {row.state ? " · " + row.state : ""}
            </p>
            {!row.active && row.revision !== undefined && (
              <p className="text-[11px] text-ink-400">
                Last confirmed · {row.revision}
              </p>
            )}
            {row.proposal && (
              <p className="break-words text-amber-200">
                Sending {row.proposal}
              </p>
            )}
            {row.pendingCue && (
              <p role="status" className="break-words text-amber-200">
                {row.pendingCue}
              </p>
            )}
          </div>
        ))}
      </div>
      {media && <MediaButton open={media} />}
    </section>
  );
}
