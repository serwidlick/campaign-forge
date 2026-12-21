import { Eye } from "lucide-react";
import {
  memo,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import { Portrait } from "@/features/images/Portrait";
import { portraitOf } from "@/features/images/portrait-model";
import { isShared } from "@/features/player/player-model";
import { displayName } from "@/features/sessions/session-model";
import { storage } from "@/lib/tauri";
import { elementLabel, type ElementSummary } from "@/lib/types";

export type NoteHit = { element: ElementSummary; snippet: string };

/** Rows kept mounted above and below the ones in view. */
const OVERSCAN = 8;
/** Height of one row until the first has been measured. */
const ROW_GUESS = 53;

type Slice = { start: number; end: number; row: number };

/**
 * Which of `count` equal-height rows to mount for the scrolled position of
 * the list in `ref`. A campaign holds hundreds of elements; mounting them
 * all means hundreds of portraits read from disk for a list that shows
 * twenty, and every one of them drawn again whenever the list changes.
 */
function useVisibleRows(
  ref: RefObject<HTMLUListElement | null>,
  count: number,
): Slice {
  const [slice, setSlice] = useState<Slice>({
    start: 0,
    end: OVERSCAN * 2,
    row: ROW_GUESS,
  });
  useLayoutEffect(() => {
    const list = ref.current;
    if (!list) return;
    const measure = () =>
      setSlice((old) => {
        const seen = list
          .querySelector("[data-row]")
          ?.getBoundingClientRect().height;
        const row = seen && seen > 0 ? seen : old.row;
        const start = Math.max(0, Math.floor(list.scrollTop / row) - OVERSCAN);
        const end =
          Math.ceil((list.scrollTop + list.clientHeight) / row) + OVERSCAN;
        return start === old.start && end === old.end && row === old.row
          ? old
          : { start, end, row };
      });
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(list);
    list.addEventListener("scroll", measure, { passive: true });
    return () => {
      resized.disconnect();
      list.removeEventListener("scroll", measure);
    };
    // A shorter list moves the scroll position without a scroll event.
  }, [ref, count]);
  const start = Math.min(slice.start, Math.max(0, count - 1));
  return {
    start,
    end: Math.min(count, Math.max(slice.end, start)),
    row: slice.row,
  };
}

/**
 * The element list in the middle column: everything matching the kind and
 * the search box, then the entries whose notes mention the phrase.
 */
export const ElementList = memo(function ElementList({
  rows,
  noteHits,
  selectedId,
  query,
  campaignEmpty,
  onOpen,
}: {
  rows: ElementSummary[];
  noteHits: NoteHit[];
  selectedId: string | null;
  query: string;
  /** Nothing in the campaign at all, rather than nothing matching. */
  campaignEmpty: boolean;
  onOpen: (id: string, opts: { pane: boolean }) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  const { start, end, row } = useVisibleRows(list, rows.length);
  return (
    <ul ref={list} className="flex-1 overflow-y-auto py-1">
      {rows.length === 0 && noteHits.length === 0 && (
        <li className="px-4 py-6 text-center text-sm text-ink-500">
          {campaignEmpty
            ? "Nothing here yet. Create your first element."
            : "No matches."}
        </li>
      )}
      {start > 0 && <li aria-hidden="true" style={{ height: start * row }} />}
      {rows.slice(start, end).map((e) => (
        <li key={e.id} data-row="">
          <RowButton element={e} selected={e.id === selectedId} onOpen={onOpen}>
            <div className="flex items-center gap-1.5 text-sm text-ink-100">
              <span className="truncate">{displayName(e)}</span>
              {isShared(e) && <SharedMark />}
            </div>
            <div className="truncate text-[11px] text-ink-500">
              {elementLabel(e)}
              {e.tags.length > 0 && <> · {e.tags.join(", ")}</>}
            </div>
          </RowButton>
        </li>
      ))}
      {end < rows.length && (
        <li aria-hidden="true" style={{ height: (rows.length - end) * row }} />
      )}
      {noteHits.length > 0 && (
        <li
          className="mt-2 border-t border-ink-800 px-4 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-ink-600"
          aria-label="Matches in notes"
        >
          In notes
        </li>
      )}
      {noteHits.map(({ element: e, snippet }) => (
        <li key={e.id}>
          <RowButton
            element={e}
            selected={e.id === selectedId}
            onOpen={onOpen}
            top
          >
            <div className="flex items-center gap-1.5 text-sm text-ink-100">
              <span className="truncate">{displayName(e)}</span>
              <span className="shrink-0 text-[11px] text-ink-500">
                {elementLabel(e)}
              </span>
              {isShared(e) && <SharedMark />}
            </div>
            <p className="line-clamp-2 text-[11px] leading-snug text-ink-400">
              {highlight(snippet, query)}
            </p>
          </RowButton>
        </li>
      ))}
    </ul>
  );
});

function RowButton({
  element,
  selected,
  onOpen,
  top = false,
  children,
}: {
  element: ElementSummary;
  selected: boolean;
  onOpen: (id: string, opts: { pane: boolean }) => void;
  /** Align the portrait with the first line of a taller row. */
  top?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={(ev) => onOpen(element.id, { pane: ev.ctrlKey || ev.metaKey })}
      title="Click to open · Ctrl+click to open beside the current element"
      className={`flex w-full gap-3 px-4 py-2 text-left transition-colors ${
        top ? "items-start" : "items-center"
      } ${selected ? "bg-ink-700/60" : "hover:bg-ink-800"}`}
    >
      <Portrait
        path={portraitOf(element)}
        name={element.name}
        kind={element.type}
        size={30}
        scope="thumb"
        load={storage.readThumbnail}
      />
      <div className="min-w-0 flex-1">{children}</div>
    </button>
  );
}

function SharedMark() {
  return (
    <span title="Shared with players" className="shrink-0 text-ember-400/80">
      <Eye size={12} />
    </span>
  );
}

/** The excerpt with every occurrence of the search phrase marked. */
function highlight(text: string, query: string): ReactNode {
  const needle = query.trim().toLowerCase();
  if (!needle) return text;
  const lower = text.toLowerCase();
  const parts: ReactNode[] = [];
  let from = 0;
  for (;;) {
    const at = lower.indexOf(needle, from);
    if (at === -1) break;
    if (at > from) parts.push(text.slice(from, at));
    parts.push(
      <mark key={at} className="rounded-sm bg-ember-500/25 px-0.5 text-ink-100">
        {text.slice(at, at + needle.length)}
      </mark>,
    );
    from = at + needle.length;
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}
