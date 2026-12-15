import { ChevronDown, Search, Upload } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";

import {
  matchesState,
  mediaDetail,
  mediaKind,
  mediaKinds,
  mediaState,
  stateFilters,
  type MediaKind,
  type MediaState,
  type Source,
  type StateFilter,
  type Tone,
} from "./media-list";
import { MediaThumb } from "./MediaThumb";
import { searchByName } from "./model";

const dots: Record<Tone, string> = {
  ready: "bg-emerald-300",
  warning: "bg-amber-300",
  private: "border-[1.5px] border-ink-400",
  prepare: "border-[1.5px] border-ember-400",
};
const words: Record<Tone, string> = {
  ready: "text-ink-300",
  warning: "text-amber-300",
  private: "text-ink-300",
  prepare: "text-ember-300",
};

/** A dot and a word. `strong` turns a ready state green, as copies show it. */
export function StateMark({
  state,
  strong = false,
  className = "",
}: {
  state: MediaState;
  strong?: boolean;
  className?: string;
}) {
  return (
    <span
      className={
        "flex shrink-0 items-center gap-[5px] whitespace-nowrap text-xs " +
        (strong && state.tone === "ready"
          ? "text-emerald-300"
          : words[state.tone]) +
        " " +
        className
      }
    >
      <span
        aria-hidden
        className={
          "box-border size-[7px] shrink-0 rounded-full " + dots[state.tone]
        }
      />
      {state.label}
    </span>
  );
}

/** Search, filters and every file, with the selected one marked. */
export function MediaList({
  campaignId,
  files,
  selected,
  video,
  manage,
  hover,
  select,
}: {
  campaignId: string;
  files: Source[];
  selected?: string;
  /** Set while a picker needs a recording (false) or a video (true). */
  video?: boolean;
  manage: boolean;
  hover: boolean;
  select: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<"All" | MediaKind>("All");
  const [filter, setFilter] = useState<StateFilter>("any");
  const [active, setActive] = useState<string>();
  const search = useRef<HTMLInputElement>(null);
  const listbox = useRef<HTMLDivElement>(null);
  const kinds = manage ? mediaKinds : [];
  // Kind counts follow the search and state filter, so they say what a
  // tab would show.
  const found = searchByName(files, query)
    .map((file) => ({ file, state: mediaState(file, video) }))
    .filter(({ state }) => matchesState(state, filter));
  const rows = found.filter(
    ({ file }) => kind === "All" || mediaKind(file) === kind,
  );
  const ids = rows.map(({ file }) => file.id);
  const tabStop =
    [active, selected].find((id) => id && ids.includes(id)) ?? ids[0];

  function focusRow(id: string | undefined) {
    if (!id) return;
    setActive(id);
    listbox.current
      ?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)
      ?.focus();
  }

  function onListKey(event: KeyboardEvent<HTMLDivElement>) {
    const index = ids.indexOf(tabStop ?? "");
    const step = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      Home: 0,
      End: ids.length - 1,
      PageDown: index + 8,
      PageUp: index - 8,
    }[event.key];
    if (step !== undefined) {
      event.preventDefault();
      focusRow(ids[Math.max(0, Math.min(ids.length - 1, step))]);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (tabStop) select(tabStop);
    } else if (
      event.key.length === 1 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      // Typing in the list searches by filename.
      event.preventDefault();
      setQuery((q) => q + event.key);
      search.current?.focus();
    }
  }

  const filtered = query.trim() || filter !== "any" || kind !== "All";
  return (
    <>
      <div className="flex gap-2">
        <label className="flex h-[30px] min-w-0 flex-1 items-center gap-[7px] rounded-[7px] border border-ink-700 px-2.5 text-ink-400 focus-within:border-ember-400">
          <Search size={14} aria-hidden className="shrink-0" />
          <input
            ref={search}
            type="search"
            data-scene-focus
            className="min-w-0 flex-1 bg-transparent text-ink-100 outline-none placeholder:text-ink-400"
            value={query}
            aria-label="Search by filename"
            placeholder="Search by filename"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter" && ids.length === 1) {
                event.preventDefault();
                select(ids[0]!);
              } else if (event.key === "ArrowDown" && ids.length) {
                event.preventDefault();
                focusRow(tabStop);
              } else if (event.key === "Escape" && query) {
                // Clear the search before Escape closes Media.
                event.preventDefault();
                setQuery("");
              }
            }}
          />
        </label>
        <span className="relative flex shrink-0">
          <select
            aria-label="State"
            className="h-[30px] appearance-none rounded-[7px] border border-ink-700 bg-transparent pr-7 pl-2.5 text-ink-200 hover:bg-ink-850 focus:border-ember-400 focus:outline-none [&>option]:bg-ink-900"
            value={filter}
            onChange={(e) => setFilter(e.target.value as StateFilter)}
          >
            {Object.entries(stateFilters)
              .filter(
                ([value]) =>
                  manage ||
                  value === "any" ||
                  value === "ready" ||
                  value === "private",
              )
              .map(([value, label]) => (
                <option key={value} value={value}>
                  {!manage && value === "ready" ? "Available" : label}
                </option>
              ))}
          </select>
          <ChevronDown
            size={12}
            aria-hidden
            className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-ink-300"
          />
        </span>
      </div>
      {kinds.length > 0 && (
        <div
          role="group"
          aria-label="Kind"
          className="grid grid-cols-4 rounded-lg border border-ink-700 p-[3px]"
        >
          {(["All", ...kinds] as const).map((name) => (
            <button
              type="button"
              key={name}
              aria-pressed={kind === name}
              className="min-w-0 truncate rounded-[5px] py-1 text-ink-300 hover:text-ink-100 aria-pressed:bg-ember-500/15 aria-pressed:font-semibold aria-pressed:text-ember-300"
              onClick={() => setKind(name)}
            >
              {name}{" "}
              <span className="tabular-nums">
                {name === "All"
                  ? found.length
                  : found.filter(({ file }) => mediaKind(file) === name).length}
              </span>
            </button>
          ))}
        </div>
      )}
      <div
        ref={listbox}
        role="listbox"
        aria-label={manage ? "Media files" : "Pictures"}
        className="-mr-1.5 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto pr-1.5"
        onKeyDown={onListKey}
      >
        {rows.map(({ file, state }) => {
          const chosen = file.id === selected;
          return (
            <div
              key={file.id}
              role="option"
              data-id={file.id}
              aria-selected={chosen}
              tabIndex={file.id === tabStop ? 0 : -1}
              title={file.name}
              onFocus={() => setActive(file.id)}
              onClick={() => {
                setActive(file.id);
                select(file.id);
              }}
              className={
                "grid min-h-[38px] shrink-0 cursor-pointer grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-x-2.5 rounded-[7px] px-2 [contain-intrinsic-size:auto_38px] [content-visibility:auto] outline-none focus-visible:ring-2 focus-visible:ring-ember-400 " +
                (chosen
                  ? "bg-ember-500/15 shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-ember-400)_50%,transparent)]"
                  : "hover:bg-ink-850")
              }
            >
              <MediaThumb campaignId={campaignId} source={file} />
              <span className="flex min-w-0 flex-col">
                <span
                  className={
                    "truncate " +
                    (chosen ? "font-semibold text-ember-300" : "text-ink-100")
                  }
                >
                  {file.name}
                </span>
                <span
                  className={
                    "truncate text-[11px] tabular-nums " +
                    (chosen ? "text-ink-300" : "text-ink-400")
                  }
                >
                  {mediaDetail(file)}
                </span>
              </span>
              <StateMark
                state={state}
                className={
                  chosen && state.tone !== "warning" ? "text-ink-200" : ""
                }
              />
            </div>
          );
        })}
        {!rows.length && (
          <div
            role="status"
            className="space-y-2 px-2 py-6 text-center text-ink-300"
          >
            <p className="font-medium text-ink-200">No matching files</p>
            <p className="text-xs">
              {query.trim()
                ? "No file name here contains “" + query.trim() + "”."
                : filter !== "any"
                  ? "No file here is in that state."
                  : kind === "All"
                    ? "Nothing here yet."
                    : "No " + kind.toLowerCase() + " yet."}
            </p>
            {filtered && (
              <button
                type="button"
                className="rounded-md px-2 py-1 text-xs text-ember-300 hover:bg-ink-850"
                onClick={() => {
                  setQuery("");
                  setFilter("any");
                  setKind("All");
                  search.current?.focus();
                }}
              >
                Show all files
              </button>
            )}
          </div>
        )}
      </div>
      <div
        className={
          "flex flex-none items-center gap-2.5 rounded-lg border border-dashed px-3 py-[9px] text-xs " +
          (hover
            ? "border-ember-400 bg-ember-500/10 text-ember-200"
            : "border-ink-700 text-ink-300")
        }
      >
        <Upload size={16} aria-hidden className="shrink-0 text-ink-400" />
        <span
          className="min-w-0 truncate"
          title={manage ? "Pictures up to 16 MB" : undefined}
        >
          {manage
            ? "Drop files anywhere · PNG, JPEG, MP3, WAV, MP4"
            : "PNG or JPEG · up to 16 MB · imported pictures start private"}
        </span>
      </div>
    </>
  );
}
