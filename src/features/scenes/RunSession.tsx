import {
  ArrowLeft,
  ArrowRight,
  ListMusic,
  Plus,
  Settings2,
} from "lucide-react";
import { useContext, useState } from "react";
import { Button } from "@/components/Button";
import { NowPlaying } from "@/features/table/NowPlaying";
import { SceneScreens } from "./screen-context";
import { field, icon, title } from "./scene-style";
import type { DisplayRow } from "./display-status";
import type { useRunSession } from "./use-run-session";
import { SceneThumbnail } from "./SceneThumbnail";
import { MediaButton } from "./MediaJobStatus";

type Run = ReturnType<typeof useRunSession>;
type Props = { run: Run; edit: (fresh: boolean) => void };

export function RunBar({ run, edit }: Props) {
  const connection = useContext(SceneScreens);
  const { queue, index, stage, current, loading, blocked } = run;
  const prev = queue[index - 1];
  const next = queue[index + 1];
  return (
    <section
      aria-label="Run session"
      className="shrink-0 border-b border-ink-700 bg-ink-900 px-2 py-1 text-xs"
    >
      <div className="flex min-w-0 flex-col gap-1 @min-[56rem]:flex-row @min-[56rem]:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            disabled={loading}
            onClick={() => run.mode(false)}
          >
            Prepare
          </Button>
          <button
            type="button"
            className={icon + " min-w-0 flex-1 gap-1"}
            disabled={loading || !prev}
            onClick={() => void stage(index - 1)}
          >
            <ArrowLeft size={13} className="hidden @min-[23rem]:block" />
            <span className="truncate">
              Previous{prev ? " · " + prev.name : ""}
            </span>
          </button>
          <span className="shrink-0 tabular-nums text-ink-300">
            {index + 1} / {queue.length}
          </span>
          <button
            type="button"
            className={icon + " min-w-0 flex-1 gap-1"}
            disabled={loading || !next}
            onClick={() => void stage(index + 1)}
          >
            <span className="truncate">
              {blocked ? "Skip" : "Next"}
              {next ? " · " + next.name : ""}
            </span>
            <ArrowRight size={13} className="hidden @min-[23rem]:block" />
          </button>
        </div>
        {connection?.hosting && !connection.offline && (
          <div className="flex h-7 min-w-0 items-center border-ink-700 @min-[56rem]:w-[62%] @min-[56rem]:max-w-2xl @min-[56rem]:border-l @min-[56rem]:pl-2">
            <NowPlaying controller={connection.controller} inline />
          </div>
        )}
      </div>
      {blocked ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 text-amber-200"
        >
          {run.missing
            ? "Playlist missing"
            : (current?.missing ?? "Cue changed")}{" "}
          · The previous draft stays private.
          {run.playlist ? (
            <Button size="sm" variant="ghost" onClick={() => edit(false)}>
              Repair
            </Button>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => run.select("")}>
              Use play order
            </Button>
          )}
        </div>
      ) : (
        current &&
        (current.cue.note || current.session) && (
          <details className="py-1 text-ink-300">
            <summary className="cursor-pointer truncate">
              GM only ·{" "}
              {[current.session, current.beat, current.cue.note]
                .filter(Boolean)
                .join(" · ")}
            </summary>
            <p className="max-h-24 overflow-auto whitespace-pre-wrap break-words">
              {current.cue.note}
            </p>
          </details>
        )
      )}
    </section>
  );
}

export function RunQueue({
  run,
  edit,
  rows,
  revision,
  modern,
  media,
}: Props & {
  rows: DisplayRow[];
  revision: number;
  modern: boolean;
  media?: () => void;
}) {
  const [search, setSearch] = useState("");
  const { queue, index, stage, playlist, playlists, select, active, loading } =
    run;
  return (
    <div className="flex h-full min-h-0 flex-col gap-2 p-2 text-xs">
      <h2 className="flex items-center gap-1 font-semibold">
        <ListMusic size={16} className="text-ember-400" />
        Run session
      </h2>
      <div className="flex gap-1">
        <select
          className={field}
          aria-label="Playlist"
          value={active}
          onChange={(e) => select(e.target.value)}
          disabled={loading}
        >
          <option value="">Play order</option>
          {playlists.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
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
      <div className="min-h-16 flex-1 space-y-1 overflow-auto">
        {!queue.length && (
          <p className="p-1 text-ink-300">
            Add saved scenes to prepare a queue.
          </p>
        )}
        {queue.map(
          (entry, n) =>
            entry.name.toLowerCase().includes(search.trim().toLowerCase()) && (
              <button
                key={entry.cue.id}
                type="button"
                disabled={loading}
                aria-pressed={index === n}
                className="flex w-full min-w-0 items-center gap-1.5 rounded-md p-1 text-left hover:bg-ink-800 aria-pressed:bg-ember-500/15 aria-pressed:text-ember-300"
                onClick={() => void stage(n)}
              >
                {entry.scene && (
                  <SceneThumbnail scene={entry.scene} revision={revision} />
                )}
                <span className="min-w-0">
                  <span className="block truncate">
                    {n + 1}. {entry.name}
                  </span>
                  <span
                    className={
                      "block truncate text-[11px] " +
                      (entry.missing ? "text-amber-300" : "text-ink-300")
                    }
                  >
                    {entry.missing ??
                      entry.beat ??
                      entry.session ??
                      entry.cue.note}
                  </span>
                </span>
              </button>
            ),
        )}
      </div>
      <div className="max-h-[40%] space-y-1 overflow-auto border-t border-ink-700 pt-2">
        <h3 className={title}>Displays</h3>
        {!rows.length && <p className="text-ink-400">No paired screens</p>}
        {rows.map((row) => (
          <div key={row.key} className="rounded-md bg-ink-950 p-2">
            <div className="flex flex-wrap justify-between gap-1">
              <strong className={row.selected ? "text-ember-300" : ""}>
                {row.label}
              </strong>
              {row.status}
            </div>
            <p className="break-words">
              {row.confirmed}
              {row.state ? " · " + row.state : ""}
            </p>
            {row.revision !== undefined && (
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
    </div>
  );
}
