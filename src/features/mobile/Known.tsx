import { ChevronRight, Lightbulb, Search, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";

import { Highlight } from "@/components/Highlight";
import { rowSubtitle } from "@/features/player/page-details";
import { clueGroups, kindForPlayers } from "@/features/player/player-views";
import { useTextSearch } from "@/features/player/use-text-search";
import { displayName, sortForList } from "@/features/sessions/session-model";
import { useTheories } from "@/features/theories/use-theories";
import { ELEMENT_KINDS, type ElementSummary } from "@/lib/types";

import { NEW, UPDATED, usePhoneApp } from "./phone";
import { ICON_BUTTON } from "./styles";
import { Mark, PageRow, TabHeader } from "./ui";

/** "What do we know?": everything shared, to search or narrow down. */
export function Known({
  filter,
  onFilter,
}: {
  /** A kind, NEW, UPDATED, or everything. */
  filter: string | null;
  onFilter: (filter: string | null) => void;
}) {
  const { source, unread, changed, marked, open, push } = usePhoneApp();
  const { elements } = source;
  const [query, setQuery] = useState("");
  const box = useRef<HTMLInputElement>(null);
  const theories = useTheories(source.theories) !== null;
  // Reading a page takes its mark away. Its row stays where it was until the
  // player moves on, so the list doesn't jump on the way back.
  const [opened, setOpened] = useState<readonly string[]>([]);

  const newIds = useMemo(() => new Set(unread.map((e) => e.id)), [unread]);
  const changedIds = useMemo(
    () => new Set(changed.map((e) => e.id)),
    [changed],
  );
  const only =
    marked && filter === NEW
      ? newIds
      : marked && filter === UPDATED
        ? changedIds
        : null;
  const kind = filter === NEW || filter === UPDATED ? null : filter;
  const filtered = useMemo(
    () =>
      elements.filter(
        (e) =>
          (!kind || e.type === kind) &&
          (!only || only.has(e.id) || opened.includes(e.id)),
      ),
    [elements, kind, only, opened],
  );
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sorted = sortForList(
      filtered.filter(
        (e) =>
          !q ||
          e.name.toLowerCase().includes(q) ||
          e.tags.some((t) => t.toLowerCase().includes(q)),
      ),
      kind,
    );
    // What is new comes first in the list of everything.
    if (kind || q) return sorted;
    const rank = (e: ElementSummary) =>
      newIds.has(e.id) || opened.includes(e.id)
        ? 0
        : changedIds.has(e.id)
          ? 1
          : 2;
    return sorted.sort((a, b) => rank(a) - rank(b));
  }, [filtered, kind, query, newIds, changedIds, opened]);
  const inText = useTextSearch(source, query);
  const hits = inText.matches.flatMap(({ id, excerpt }) => {
    const element = filtered.find((e) => e.id === id);
    return element && !visible.includes(element) ? [{ element, excerpt }] : [];
  });

  const chips = useMemo(() => {
    const kinds = new Set(elements.map((e) => e.type));
    return [
      { id: null, label: "Everything" },
      ...(marked ? [{ id: NEW, label: "New" }] : []),
      ...(changed.length > 0 || filter === UPDATED
        ? [{ id: UPDATED, label: "Updated" }]
        : []),
      ...ELEMENT_KINDS.filter((k) => kinds.has(k.id)).map((k) => ({
        id: k.id as string,
        label: kindForPlayers(k.id).plural,
      })),
    ];
  }, [elements, marked, changed, filter]);

  function pick(next: string | null) {
    setOpened([]);
    onFilter(next);
  }
  function read(id: string) {
    if (newIds.has(id) || changedIds.has(id)) setOpened((ids) => [...ids, id]);
    open(id);
  }

  const row = (e: ElementSummary) => (
    <li key={e.id}>
      <PageRow
        element={e}
        sub={rowSubtitle(e, source)}
        end={
          newIds.has(e.id) ? (
            <Mark>New</Mark>
          ) : (
            changedIds.has(e.id) && <Mark>Updated</Mark>
          )
        }
        onOpen={() => read(e.id)}
      />
    </li>
  );
  const groups = kind === "secret" ? clueGroups(visible, elements) : [];
  const label = source.search
    ? "Search everything shared"
    : "Search names and tags";
  const marks = [
    unread.length > 0 && `${unread.length} new`,
    changed.length > 0 && `${changed.length} updated`,
  ].filter(Boolean);
  const none =
    elements.length === 0
      ? "Nothing has been shared yet."
      : filter === NEW && filtered.length === 0
        ? "Nothing new. You have opened everything here."
        : filter === UPDATED && filtered.length === 0
          ? "Nothing has changed since you read it."
          : inText.status === "idle"
            ? "No matches."
            : "No names or tags match.";

  return (
    <>
      <TabHeader title="What do we know?" />
      <div className="phone-search shrink-0 px-4 pt-1">
        <label className="flex h-[52px] items-center gap-3 rounded-[26px] bg-ink-800 pl-[18px] text-ink-300 focus-within:ring-2 focus-within:ring-ember-500">
          <Search size={21} aria-hidden className="shrink-0" />
          <input
            ref={box}
            type="search"
            enterKeyHint="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              // The keyboard goes, and the matches have the screen.
              if (event.key === "Enter") box.current?.blur();
            }}
            placeholder={label}
            aria-label={label}
            className="h-full min-w-0 flex-1 bg-transparent pr-4 text-ink-100 placeholder:text-ink-300 [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setQuery("");
                box.current?.focus();
              }}
              className={ICON_BUTTON}
            >
              <X size={20} />
            </button>
          )}
        </label>
      </div>
      <nav
        aria-label="Kinds"
        className="phone-chips phone-spare flex shrink-0 gap-2 overflow-x-auto px-4 py-2"
      >
        {chips.map((chip) => {
          const on = chip.id === filter;
          return (
            <button
              key={chip.id ?? ""}
              type="button"
              aria-pressed={on}
              onClick={() => pick(chip.id)}
              className="flex h-12 shrink-0 items-center"
            >
              <span
                className={`flex h-[38px] items-center rounded-[19px] px-4 text-[15px] font-medium whitespace-nowrap ${
                  on ? "bg-ember-500 text-ink-950" : "bg-ink-800 text-ink-200"
                }`}
              >
                {chip.label}
              </span>
            </button>
          );
        })}
      </nav>
      <main className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
        {!query && filter === null && theories && (
          <button
            type="button"
            onClick={() => push({ at: "theories" })}
            className="mb-1 flex min-h-16 w-full items-center gap-3.5 rounded-[20px] bg-ink-900 px-4 text-left"
          >
            <Lightbulb size={22} aria-hidden className="text-ember-300" />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">Theories</span>
              <span className="block text-sm text-ink-300">
                What the party thinks is going on
              </span>
            </span>
            <ChevronRight size={20} aria-hidden className="text-ink-300" />
          </button>
        )}
        {!query && marks.length > 0 && (filter === null || only) && (
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-ink-300">{marks.join(" · ")}</span>
            <button
              type="button"
              onClick={() =>
                source.readMarks?.open([...unread, ...changed].map((e) => e.id))
              }
              className="min-h-12 text-sm font-medium text-ember-300"
            >
              Mark all as read
            </button>
          </div>
        )}
        {visible.length === 0 && (
          <p role="status" className="my-12 text-center text-ink-300">
            {none}
          </p>
        )}
        {/* One unnamed group would only say that nothing is known of it. */}
        {groups.some((g) => g.session) ? (
          groups.map(({ session, clues }) => (
            <section key={session?.id ?? ""}>
              <h2 className="m-0 pt-3 text-sm font-medium text-ink-300">
                {session ? displayName(session) : "No session"}
              </h2>
              <ul>{clues.map(row)}</ul>
            </section>
          ))
        ) : (
          <ul>{visible.map(row)}</ul>
        )}
        {inText.status !== "idle" && (
          <section aria-label="Matches in the text">
            <p
              role="status"
              className="mt-2 border-t border-ink-800 pt-3 pb-1 text-sm text-ink-300"
            >
              {inText.status === "searching"
                ? "Searching the text…"
                : inText.status === "failed"
                  ? "Could not search the text of the pages."
                  : hits.length === 0
                    ? "Nothing more in the text."
                    : "In the text"}
            </p>
            <ul>
              {hits.map(({ element, excerpt }) => (
                <li key={element.id}>
                  <PageRow
                    element={element}
                    sub={<Highlight text={excerpt} query={query} />}
                    end={null}
                    onOpen={() => read(element.id)}
                  />
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>
    </>
  );
}
