import { ArrowLeft, Eye, Lightbulb, Plus, Search, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { releasePlayerAssets } from "@/lib/asset-cache";
import { Button } from "@/components/Button";
import { ThemePicker } from "@/components/ThemePicker";
import {
  formatIsoDate,
  readJournal,
  scopeLabel,
} from "@/features/journal/journal-model";
import { readMap } from "@/features/map/map-model";
import {
  displayName,
  readArc,
  readSession,
  sortForList,
} from "@/features/sessions/session-model";
import {
  compareDates,
  formatWorldDate,
  readWorldDate,
  type Calendar,
} from "@/features/timeline/calendar-model";
import {
  ELEMENT_FAMILIES,
  ELEMENT_KINDS,
  characterRoleOf,
  elementIdFromHref,
  roleById,
  type Element,
  type ElementSummary,
  type PlayerName,
} from "@/lib/types";

import { Portrait } from "@/features/images/Portrait";
import { portraitOf } from "@/features/images/portrait-model";
import { imageAsText } from "@/lib/markdown-image";
import { pageUrlTransform } from "@/lib/markdown-urls";
import { hiddenTurn } from "@/lib/turn-alert.js";
import { isMobile, openExternal } from "@/lib/platform";
import { useNarrow } from "@/lib/use-media-query";

import { documentFileOf } from "@/features/documents/document-model";
import {
  encounterSummary,
  readEncounter,
} from "@/features/encounters/encounter-model";
import { EncounterOrderView } from "@/features/encounters/EncounterOrderView";
import { PlayerBoard } from "@/features/battle/PlayerBoard";
import { editorPatch } from "@/features/templates/sheet-save";
import { readSheet5e, sheetSummary } from "@/features/templates/dnd5e-model";
import { PdfViewer } from "@/features/documents/PdfViewer";

import { CharacterSheet5e } from "@/features/templates/CharacterSheet5e";
import { readStatBlock5e } from "@/features/templates/dnd5e-statblock";
import { StatBlockView } from "@/features/templates/StatBlockView";
import { useTableCharacterShortcuts } from "@/features/table/table-character-shortcuts";
import { useRemoteBack } from "@/features/table/use-remote-back";

import {
  PinToTheories,
  PlayerTheories,
} from "@/features/theories/PlayerTheories";
import { useTheories } from "@/features/theories/use-theories";

import { PlayerHome } from "./PlayerHome";
import { PlayerMap } from "./PlayerMap";
import { NewDot, PlayerRail, PlayerTabs, UpdatedMark } from "./PlayerNav";
import { PlayerNoteEditor } from "./PlayerNoteEditor";
import { PlayerRelations } from "./PlayerRelations";
import {
  noteAuthorLabel,
  ownerLabel,
  ownsCharacter,
  ownsNote,
} from "./player-model";
import type { PlayerSource } from "./player-model";
import { afterPlayerSaves, flushPlayerEditors } from "./player-saves";
import { TextMatches } from "./TextMatches";
import { useReadMarks } from "./use-read-marks";
import { useTextSearch } from "./use-text-search";
import {
  PLAYER_VIEWS,
  changedPages,
  clueGroups,
  defaultSelection,
  hitPoints,
  inView,
  kindForPlayers,
  kindsOfView,
  ownCharacter,
  unreadPages,
  viewForElement,
  type PlayerView,
} from "./player-views";

/** Picked in place of a kind: only the pages this device has not opened. */
const NEW = "new";
/** The same, for pages that changed since it opened them. */
const UPDATED = "updated";

interface Props {
  source: PlayerSource;
  calendar: Calendar;
  title: string;
  subtitle?: string;
  /** Shown across the top, e.g. "Previewing as a player". */
  banner?: string;
  exitLabel: string;
  onExit: () => void;
  /** Something the GM wants on screen now; a new nonce opens it again. */
  focus?: { id: string; nonce: number };
  /** A page the player asked for from outside this screen; a new nonce asks
   *  again. */
  page?: { id: string; nonce: number };
  /** Extra controls in the banner, e.g. a preview-as selector. */
  bannerExtra?: React.ReactNode;
  /** A strip above every page, under what the GM is showing. */
  alert?: React.ReactNode;
  /** Only a joined player may open a sheet from the table roster. */
  tableCharacterShortcuts?: boolean;
}

/**
 * What a player sees. Fed by a `PlayerSource`, so the same screen serves
 * the GM's preview and a table joined over the network.
 *
 * Home comes first: what the GM is showing, your character, the map, the
 * party and last session. The other areas each list part of what is
 * shared beside a reader; "What do we know?" (`lore`) is all of it, with the
 * kinds down the side.
 * Wide screens show the areas as a labelled rail with list and reader
 * beside it. A phone shows one pane at a time over a tab bar: the list
 * with the kinds as a strip of chips above it, and the reader in its place
 * once something is picked, with a way back.
 */
export function PlayerScreen({
  source,
  calendar,
  title,
  subtitle,
  banner,
  exitLabel,
  onExit,
  focus,
  page,
  bannerExtra,
  alert,
  tableCharacterShortcuts = false,
}: Props) {
  const [view, setView] = useState<PlayerView>("home");
  // A kind, NEW, UPDATED, or everything.
  const [filter, setFilter] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  // Typing on Home carries the words into the search box of everything
  // shared, which then takes the focus so the next keystroke lands there.
  const [searchFocus, setSearchFocus] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // The GM's spotlight: adopt it once per nonce, during render, so it does
  // not fight the player's own clicks afterwards.
  const [focusSeen, setFocusSeen] = useState<number | null>(null);
  // Offered, not forced: a new spotlight raises a bar the player can accept
  // or wave away. Adopted during render so it never fights their clicks.
  const [offer, setOffer] = useState<{ id: string; nonce: number } | null>(
    null,
  );
  if (!focus && focusSeen !== null) {
    setFocusSeen(null);
    setOffer(null);
  }
  if (focus && focus.nonce !== focusSeen) {
    setFocusSeen(focus.nonce);
    setOffer(focus.id === selectedId ? null : focus);
  }
  const offered = offer
    ? (source.elements.find((e) => e.id === offer.id) ?? null)
    : null;
  const showing = focus
    ? (source.elements.find((e) => e.id === focus.id) ?? null)
    : null;
  useEffect(
    () => () => releasePlayerAssets(source.readAsset),
    [source.readAsset],
  );
  const [opened, setOpened] = useState<{
    id: string;
    reader?: PlayerSource["readAsset"];
    element: Element | null;
  } | null>(null);
  // Writing a note: the title is asked for first, since it names the file
  // the GM gets.
  const [noteTitle, setNoteTitle] = useState<string | null>(null);
  const [creatingNote, setCreatingNote] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);

  const theories = useTheories(source.theories) !== null;
  // The GM switched the board off while it was open.
  if (view === "theories" && !theories) setView("home");

  const elements = source.elements;
  const me = useMemo(
    () => ({ playerName: source.playerName, playerId: source.playerId }),
    [source.playerName, source.playerId],
  );

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of elements) map.set(e.type, (map.get(e.type) ?? 0) + 1);
    return map;
  }, [elements]);

  const readMarks = source.readMarks;
  const { read, updated } = useReadMarks(readMarks);
  const unread = useMemo(
    () => unreadPages(elements, read, me),
    [elements, read, me],
  );
  const unreadIds = useMemo(() => new Set(unread.map((e) => e.id)), [unread]);
  const changed = useMemo(
    () => changedPages(elements, updated, me),
    [elements, updated, me],
  );
  const changedIds = useMemo(
    () => new Set(changed.map((e) => e.id)),
    [changed],
  );
  // Reading a page takes its mark away. Under these filters its row stays
  // until the player moves on, or it would vanish from under their focus.
  const [pickedNew, setPickedNew] = useState<string | null>(null);
  const kindFilter = filter === NEW || filter === UPDATED ? null : filter;
  const onlyNew = filter === NEW && read !== null;
  const onlyUpdated = filter === UPDATED && read !== null;
  const onlyMarked = onlyNew ? unreadIds : onlyUpdated ? changedIds : null;
  const newFilterRef = useRef<HTMLButtonElement>(null);
  const updatedFilterRef = useRef<HTMLButtonElement>(null);

  const inScope = useMemo(
    () => elements.filter((e) => inView(view, e)),
    [elements, view],
  );

  const filtered = useMemo(
    () =>
      inScope.filter(
        (e) =>
          (!kindFilter || e.type === kindFilter) &&
          (!onlyMarked ||
            onlyMarked.has(e.id) ||
            (e.id === pickedNew && e.id === selectedId)),
      ),
    [inScope, kindFilter, onlyMarked, pickedNew, selectedId],
  );
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const named = filtered.filter(
      (e) =>
        !q ||
        e.name.toLowerCase().includes(q) ||
        e.tags.some((t) => t.toLowerCase().includes(q)),
    );
    return sortForList(named, kindFilter);
  }, [filtered, kindFilter, query]);

  // Below the names: pages with the words in their text, as the host finds
  // them, held to the same filters and to what is listed right now.
  const inText = useTextSearch(source, query);
  const textHits = useMemo(
    () =>
      inText.matches.flatMap(({ id, excerpt }) => {
        const element = filtered.find((e) => e.id === id);
        return element && !visible.includes(element)
          ? [{ element, excerpt }]
          : [];
      }),
    [inText, filtered, visible],
  );

  // Re-read whenever the source changes too, so a GM un-sharing something
  // while previewing sees it vanish.
  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    source
      .readElement(selectedId)
      .then((element) => {
        if (!cancelled)
          setOpened({ id: selectedId, element, reader: source.readAsset });
      })
      .catch(() => {
        // The host is out of reach, which says nothing about sharing: a page
        // that is still listed stays open, with whatever is being typed.
        if (!cancelled)
          setOpened((last) =>
            last?.id === selectedId && last.element
              ? last
              : { id: selectedId, element: null },
          );
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, source]);

  /** Go to an area: its default selection, the filters cleared. */
  const go = useCallback(
    (next: PlayerView) =>
      afterPlayerSaves(() => {
        setView(next);
        setFilter(null);
        setQuery("");
        setSearchFocus(false);
        setSelectedId(defaultSelection(next, elements, me));
      }),
    [elements, me],
  );

  /** Open an element wherever it lives, switching area when needed. */
  const open = useCallback(
    (id: string) =>
      afterPlayerSaves(() => {
        const e = elements.find((item) => item.id === id);
        // Working through what is new stays in the list of what is new.
        const stay = !e || (onlyMarked !== null && inView(view, e));
        const target = stay ? view : viewForElement(e);
        if (onlyMarked?.has(id)) setPickedNew(id);
        if (target !== view) {
          setView(target);
          setFilter(null);
          setQuery("");
        }
        setSelectedId(id);
      }),
    [elements, view, onlyMarked],
  );

  const showMarked = useCallback(
    (filter: typeof NEW | typeof UPDATED) =>
      afterPlayerSaves(() => {
        setView("lore");
        setFilter(filter);
        setSelectedId(null);
        setQuery("");
        setSearchFocus(false);
      }),
    [],
  );

  const search = useCallback(
    (q: string) =>
      afterPlayerSaves(() => {
        setView("lore");
        setFilter(null);
        setSelectedId(null);
        setQuery(q);
        setSearchFocus(true);
      }),
    [],
  );

  const readerRef = useTableCharacterShortcuts<HTMLElement>(
    tableCharacterShortcuts ? "player" : null,
    open,
  );
  const listed = elements.find((item) => item.id === selectedId);
  const staleMap =
    opened?.element?.type === "map" &&
    (opened.reader !== source.readAsset ||
      opened.element.image !== listed?.image);
  const element = listed
    ? opened?.id === selectedId && !staleMap
      ? opened?.element
      : undefined
    : null;
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  });
  useEffect(() => {
    if (page) void openRef.current(page.id);
  }, [page]);
  // Read once its body is on screen, however the player got there: not when
  // it is picked, nor when a load ends after they have gone elsewhere.
  const shownId = element?.id;
  const shownVersion = element?.version;
  useEffect(() => {
    if (shownId && read) readMarks?.open([shownId], shownVersion);
  }, [shownId, shownVersion, read, updated, readMarks]);
  const narrow = useNarrow();
  // Android's Back goes the way the buttons do, one step at a time: from a
  // page to its list, then Home. Only there does it leave the app.
  useRemoteBack(
    () => {
      if (noteTitle !== null) setNoteTitle(null);
      else if (narrow && selectedId)
        void afterPlayerSaves(() => setSelectedId(null));
      else void go("home");
    },
    isMobile && view !== "home",
  );
  const kinds = kindsOfView(view);

  const createNote = source.createNote;
  const canWriteNote = !!createNote && (view === "notes" || view === "lore");
  async function submitNote() {
    if (!createNote || creatingNote) return;
    const name = (noteTitle ?? "").trim();
    if (!name) return;
    setCreatingNote(true);
    setNoteError(null);
    try {
      if (!(await flushPlayerEditors())) return;
      const created = await createNote({ name, body: "" });
      setNoteTitle(null);
      // The player might have continued typing while the host created it.
      if (!(await flushPlayerEditors())) return;
      // Open it at once; the list catches up with the next refresh.
      setOpened({ id: created.id, element: created });
      setSelectedId(created.id);
      if (filter !== null && filter !== "note") setFilter("note");
    } catch (err) {
      setNoteError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingNote(false);
    }
  }

  const exitControls = (
    <>
      <ThemePicker
        variant="icon"
        placement={narrow || banner ? "below-end" : "above-start"}
      />
      <Button
        size="sm"
        variant="ghost"
        onClick={onExit}
        className={narrow || banner ? "" : "flex-1"}
      >
        <ArrowLeft size={13} /> {exitLabel}
      </Button>
    </>
  );

  const searchBox = (
    <div className="border-b border-ink-800 px-3 py-2">
      <div className="flex items-center gap-2">
        <div className="flex flex-1 items-center gap-2 rounded-md border border-ink-700 bg-ink-900 px-2 py-1">
          <Search size={13} className="text-ink-500" />
          <input
            value={query}
            autoFocus={searchFocus}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              source.search ? "Search names and text" : "Search names and tags"
            }
            aria-label={
              source.search ? "Search names and text" : "Search names and tags"
            }
            className="w-full bg-transparent text-sm outline-none placeholder:text-ink-600"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear search"
              className="text-ink-500 hover:text-ink-200"
            >
              <X size={13} />
            </button>
          )}
        </div>
        {canWriteNote && noteTitle === null && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setNoteTitle("")}
            title="Write a note in the GM's campaign folder. Other players can't open it by default. The GM can show it on TV."
          >
            <Plus size={13} /> Note
          </Button>
        )}
      </div>
      {canWriteNote && noteTitle !== null && (
        <form
          className="mt-2 flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void submitNote();
          }}
        >
          <input
            autoFocus
            value={noteTitle}
            onChange={(e) => setNoteTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.preventDefault();
              setNoteTitle(null);
            }}
            placeholder="Title of your note"
            aria-label="Title of your note"
            className="w-full rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm outline-none placeholder:text-ink-600 focus:border-ember-500"
          />
          <Button
            size="sm"
            type="submit"
            disabled={creatingNote || !noteTitle.trim()}
          >
            Create
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setNoteTitle(null)}>
            Cancel
          </Button>
        </form>
      )}
      {noteError && (
        <p className="mt-1 text-xs text-red-300">
          Could not create: {noteError}
        </p>
      )}
    </div>
  );

  const emptyList =
    elements.length === 0
      ? "Nothing has been shared yet."
      : inScope.length === 0
        ? view === "notes"
          ? "No notes yet. Write one with the button above."
          : view === "character"
            ? "No player characters have been shared."
            : view === "map"
              ? "No map has been shared."
              : "Nothing here yet."
        : onlyNew && unread.length === 0
          ? "Nothing new. You have opened everything here."
          : onlyUpdated && changed.length === 0
            ? "Nothing has changed since you read it."
            : inText.status === "idle"
              ? "No matches."
              : "No names or tags match.";

  function markAllRead() {
    readMarks?.open([...unread, ...changed].map((e) => e.id));
    // The button goes with the marks; keep a keyboard or remote in place.
    (onlyUpdated ? updatedFilterRef : newFilterRef).current?.focus();
  }

  const marks = [
    unread.length > 0 && `${unread.length} new`,
    changed.length > 0 && `${changed.length} updated`,
  ].filter(Boolean);
  // The Updated filter is only there while it lists something, or is on.
  const canFilterUpdated = changed.length > 0 || onlyUpdated;
  const newBar = view === "lore" && marks.length > 0 && (
    <div className="flex items-center justify-between gap-2 border-b border-ink-800 px-3 py-1">
      <span className="text-xs text-ink-400">{marks.join(" · ")}</span>
      <Button size="sm" variant="ghost" onClick={markAllRead}>
        Mark all as read
      </Button>
    </div>
  );

  const row = (e: ElementSummary) => (
    <li key={e.id}>
      <button
        type="button"
        onClick={() => open(e.id)}
        className={`flex w-full items-center gap-3 px-4 py-2 text-left transition-colors ${
          e.id === selectedId ? "bg-ink-700/60" : "hover:bg-ink-800"
        }`}
      >
        <Portrait
          path={portraitOf(e)}
          name={e.name}
          kind={e.type}
          size={30}
          scope="player"
          load={source.readAsset}
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm text-ink-100">{displayName(e)}</div>
          <div className="truncate text-[11px] text-ink-500">
            {rowSubtitle(e, source)}
          </div>
        </div>
        {unreadIds.has(e.id) ? (
          <NewDot />
        ) : (
          changedIds.has(e.id) && <UpdatedMark />
        )}
      </button>
    </li>
  );
  const groups = kindFilter === "secret" ? clueGroups(visible, elements) : [];
  const theoryArea = view === "theories" && (
    <PlayerTheories
      source={source}
      onOpen={(id) => void open(id)}
      onBack={() => void go("home")}
    />
  );

  const list = (
    <ul className="flex-1 overflow-y-auto py-1">
      {visible.length === 0 && (
        <li className="px-4 py-6 text-center text-sm text-ink-500">
          {emptyList}
        </li>
      )}
      {/* One unnamed group would only say that nothing is known of it. */}
      {groups.some((g) => g.session)
        ? groups.map(({ session, clues }) => (
            <li key={session?.id ?? ""}>
              <h2 className="px-4 pt-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-ink-500">
                {session ? displayName(session) : "No session"}
              </h2>
              <ul>{clues.map(row)}</ul>
            </li>
          ))
        : visible.map(row)}
      {inText.status !== "idle" && (
        <TextMatches
          hits={textHits}
          status={inText.status}
          query={query}
          selectedId={selectedId}
          load={source.readAsset}
          onOpen={open}
        />
      )}
    </ul>
  );

  const reader = !selectedId ? (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-sm text-ink-500">
      <Eye size={28} className="text-ink-700" />
      <p>
        {inScope.length === 0
          ? emptyList
          : `${inScope.length} shared ${inScope.length === 1 ? "thing" : "things"}. Pick one from the list.`}
      </p>
    </div>
  ) : element === undefined ? (
    <div className="flex flex-1 items-center justify-center text-sm text-ink-600">
      Loading…
    </div>
  ) : element === null ? (
    <div className="flex flex-1 items-center justify-center text-sm text-ink-500">
      This is no longer shared.
    </div>
  ) : (
    <PlayerElementView
      key={element.id}
      element={element}
      source={source}
      calendar={calendar}
      onOpen={open}
      onClose={() => setSelectedId(null)}
    />
  );

  /** The kinds with something in them, for the sidebar or the chip strip. */
  const families = ELEMENT_FAMILIES.map((family) => ({
    family,
    kinds: ELEMENT_KINDS.filter(
      (k) =>
        k.family === family.id &&
        (kinds === null || kinds.includes(k.id)) &&
        (counts.get(k.id) ?? 0) > 0,
    ).map((k) => kindForPlayers(k.id)),
  })).filter(({ kinds }) => kinds.length > 0);
  // One kind needs no filter strip; "What do we know?" has its own column.
  const chips = view !== "lore" && families.flatMap((f) => f.kinds).length > 1;

  const home = (
    <PlayerHome
      source={source}
      title={title}
      subtitle={subtitle}
      showing={showing}
      unread={unread}
      updated={changed}
      theories={theories}
      narrow={narrow}
      onOpen={open}
      onView={go}
      onNew={() => showMarked(NEW)}
      onUpdated={() => showMarked(UPDATED)}
      onSearch={search}
    />
  );

  const viewLabel =
    PLAYER_VIEWS.find((v) => v.id === view)?.label ?? "Player view";
  const myHp = useMemo(() => {
    const mine = ownCharacter(elements, me);
    const hp = mine ? hitPoints(mine) : null;
    return hp ? `${hp.current ?? "—"}/${hp.max}` : undefined;
  }, [elements, me]);
  const railCounts: Partial<Record<PlayerView, string>> = {
    character: myHp,
    lore: elements.length > 0 ? String(elements.length) : undefined,
    notes:
      (counts.get("note") ?? 0) > 0 ? String(counts.get("note")) : undefined,
  };

  const offerBar = offer && offered && view !== "home" && (
    <div className="flex items-center gap-3 border-b border-amber-500/40 bg-amber-500/10 px-4 py-2 text-sm text-amber-100">
      <Eye size={14} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">
        The GM is showing <strong>{offered.name}</strong>
        <span className="text-amber-200/70">
          {" "}
          · {kindForPlayers(offered.type).label}
        </span>
      </span>
      <Button
        size="sm"
        onClick={async () => {
          if (await open(offer.id)) setOffer(null);
        }}
      >
        Look
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setOffer(null)}>
        Not now
      </Button>
    </div>
  );

  const kindChips = (
    <nav
      aria-label="Kinds"
      className="flex gap-1.5 overflow-x-auto border-b border-ink-800 bg-ink-900 px-3 py-2"
    >
      <KindChip
        label="Everything"
        count={inScope.length}
        active={!onlyMarked && kindFilter === null}
        onClick={() => setFilter(null)}
      />
      {view === "lore" && read && (
        <KindChip
          label="New"
          count={unread.length}
          active={onlyNew}
          onClick={() => setFilter(NEW)}
          buttonRef={newFilterRef}
        />
      )}
      {view === "lore" && canFilterUpdated && (
        <KindChip
          label="Updated"
          count={changed.length}
          active={onlyUpdated}
          onClick={() => setFilter(UPDATED)}
          buttonRef={updatedFilterRef}
        />
      )}
      {families.flatMap(({ kinds }) =>
        kinds.map((k) => (
          <KindChip
            key={k.id}
            label={k.plural}
            count={counts.get(k.id) ?? 0}
            active={kindFilter === k.id}
            onClick={() => setFilter(k.id)}
          />
        )),
      )}
    </nav>
  );

  return (
    <div className="flex h-full flex-col">
      {banner && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-ember-500/40 bg-ember-500/10 px-4 py-1.5 text-xs text-ember-200">
          <Eye size={13} />
          <span className="min-w-0 flex-1 basis-40">{banner}</span>
          {bannerExtra}
          {exitControls}
        </div>
      )}
      {offerBar}
      {alert}
      {narrow ? (
        <>
          {view === "home" ? (
            <div className="flex min-h-0 flex-1 flex-col bg-ink-950">
              {!banner && (
                <div className="flex items-center justify-end gap-1 border-b border-ink-800 bg-ink-900 px-2 py-1">
                  {exitControls}
                </div>
              )}
              {home}
            </div>
          ) : theoryArea ? (
            theoryArea
          ) : selectedId ? (
            /* Phone, reading: the reader fills the screen, with a way back. */
            <main
              ref={readerRef}
              aria-label="Shared element reader"
              tabIndex={-1}
              className="flex min-h-0 min-w-0 flex-1 flex-col bg-ink-950"
            >
              <div className="flex items-center gap-2 border-b border-ink-800 bg-ink-900 px-2 py-1.5">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    void afterPlayerSaves(() => setSelectedId(null))
                  }
                >
                  <ArrowLeft size={13} /> {viewLabel}
                </Button>
                <span className="min-w-0 flex-1 truncate text-sm text-ink-400">
                  {title}
                </span>
              </div>
              {reader}
            </main>
          ) : (
            /* Phone, browsing: the area's name, kind chips, search and the list. */
            <div className="flex min-h-0 flex-1 flex-col bg-ink-850">
              <header className="flex items-center gap-2 border-b border-ink-800 bg-ink-900 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">
                    {title}
                  </div>
                  <h1 className="truncate font-serif text-lg font-semibold">
                    {viewLabel}
                  </h1>
                </div>
                {theories && view === "lore" && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void go("theories")}
                  >
                    <Lightbulb size={13} /> Theories
                  </Button>
                )}
                {!banner && exitControls}
              </header>
              {(chips || view === "lore") && kindChips}
              {newBar}
              {searchBox}
              {list}
            </div>
          )}
          <PlayerTabs view={view} unread={unread.length} onView={go} />
        </>
      ) : (
        <div className="flex min-h-0 flex-1">
          <PlayerRail
            view={view}
            counts={railCounts}
            unread={unread.length}
            theories={theories}
            title={title}
            subtitle={subtitle}
            status={
              source.playerName && !banner ? (
                <span className="flex items-center gap-2">
                  <span
                    aria-hidden
                    className="h-2 w-2 shrink-0 rounded-full bg-green-400"
                  />
                  <span className="min-w-0 truncate">
                    At the table as{" "}
                    <span className="text-ink-200">{source.playerName}</span>
                  </span>
                </span>
              ) : undefined
            }
            onView={go}
          >
            {!banner && exitControls}
          </PlayerRail>

          {view === "home" ? (
            <main
              aria-label="Home"
              className="flex min-w-0 flex-1 flex-col bg-ink-950"
            >
              {home}
            </main>
          ) : theoryArea ? (
            theoryArea
          ) : (
            <>
              {view === "lore" && (
                <aside className="flex w-[180px] shrink-0 flex-col border-r border-ink-800 bg-ink-900">
                  <nav
                    aria-label="Kinds"
                    className="flex-1 overflow-y-auto px-2 py-2"
                  >
                    <KindRow
                      label="Everything"
                      count={inScope.length}
                      active={!onlyMarked && kindFilter === null}
                      onClick={() => setFilter(null)}
                    />
                    {read && (
                      <KindRow
                        label="New"
                        count={unread.length}
                        active={onlyNew}
                        onClick={() => setFilter(NEW)}
                        buttonRef={newFilterRef}
                      />
                    )}
                    {canFilterUpdated && (
                      <KindRow
                        label="Updated"
                        count={changed.length}
                        active={onlyUpdated}
                        onClick={() => setFilter(UPDATED)}
                        buttonRef={updatedFilterRef}
                      />
                    )}
                    {families.map(({ family, kinds }) => (
                      <div key={family.id} className="mt-3">
                        <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-ink-600">
                          {family.label}
                        </div>
                        {kinds.map((k) => (
                          <KindRow
                            key={k.id}
                            label={k.plural}
                            count={counts.get(k.id) ?? 0}
                            active={kindFilter === k.id}
                            onClick={() => setFilter(k.id)}
                          />
                        ))}
                      </div>
                    ))}
                  </nav>
                </aside>
              )}

              {/* List */}
              <section className="flex w-[300px] shrink-0 flex-col border-r border-ink-800 bg-ink-850">
                {chips && kindChips}
                {newBar}
                {searchBox}
                {list}
              </section>

              {/* Reader */}
              <main
                ref={readerRef}
                aria-label="Shared element reader"
                tabIndex={-1}
                className="flex min-w-0 flex-1 flex-col bg-ink-950"
              >
                {reader}
              </main>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The line under a name in the list. A character with a sheet shows what
 * it is ("Level 3 Half-elf Bard (College of Lore)"), so a change the GM
 * makes to the sheet is visible without opening it, and whose it is when
 * another player plays it; anything else shows its kind. Tags follow either.
 */
function rowSubtitle(e: ElementSummary, source: PlayerSource): string {
  const sheet = e.type === "character" ? readSheet5e(e.sheet) : null;
  const what =
    sheet && (sheet.class || sheet.species)
      ? sheetSummary(sheet)
      : kindForPlayers(e.type).label;
  const parts = [what];
  if (sheet?.owner && characterRoleOf(e) === "pc") {
    parts.push(
      ownsCharacter(e, source.playerName, source.playerId)
        ? "yours"
        : ownerLabel(sheet.owner, source.players ?? []),
    );
  }
  if (e.tags.length > 0) parts.push(e.tags.join(", "));
  return parts.join(" · ");
}

/** A kind filter in the phone layout's strip: "Characters 4". */
function KindChip({
  label,
  count,
  active,
  onClick,
  buttonRef,
}: {
  label: string;
  count: number;
  active: boolean;
  onClick: () => void;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs whitespace-nowrap transition-colors ${
        active
          ? "border-ember-500/60 bg-ember-500/15 text-ink-100"
          : "border-ink-700 text-ink-300 hover:bg-ink-800"
      }`}
    >
      <span>{label}</span>
      <span className={active ? "text-ember-300" : "text-ink-500"}>
        {count}
      </span>
    </button>
  );
}

function KindRow({
  label,
  count,
  active,
  onClick,
  buttonRef,
}: {
  label: string;
  count: number;
  active: boolean;
  onClick: () => void;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-sm transition-colors ${
        active ? "bg-ink-700/60 text-ink-100" : "text-ink-300 hover:bg-ink-800"
      }`}
    >
      <span>{label}</span>
      <span className="text-xs text-ink-500">{count}</span>
    </button>
  );
}

/** One shared element, read-only except your own character and notes. */
function PlayerElementView({
  element,
  source,
  calendar,
  onOpen,
  onClose,
}: {
  element: Element;
  source: PlayerSource;
  calendar: Calendar;
  onOpen: (id: string) => void;
  /** Leave this element's page (it was deleted). */
  onClose: () => void;
}) {
  // A note's title as typed in its editor, ahead of the save and refresh.
  const [typedName, setTypedName] = useState<string | null>(null);
  const elements = source.elements;
  const byId = useMemo(
    () => new Map(elements.map((e) => [e.id, e])),
    [elements],
  );
  const mentionedIn = useMemo(
    () => elements.filter((e) => e.links.includes(element.id)),
    [elements, element.id],
  );
  const details = detailsFor(element, byId, calendar, source.players ?? []);
  const map = element.type === "map" ? readMap(element) : null;
  const pdf = element.type === "document" ? documentFileOf(element) : null;
  const mine = ownsCharacter(element, source.playerName, source.playerId);
  // Every shared player character shows its whole sheet; only your own one
  // takes edits. NPC sheets stay the GM's business beyond the summary line.
  const pc = element.type === "character" && characterRoleOf(element) === "pc";
  const sheet =
    element.type === "character" ? readSheet5e(element.sheet) : null;
  const statblock =
    element.type === "creature" ? readStatBlock5e(element.statblock) : null;
  const encounter = useMemo(
    () => (element.type === "encounter" ? readEncounter(element) : null),
    [element],
  );
  // The table sends no turn when it is a hidden combatant's.
  const encounterShown = useMemo(
    () =>
      encounter && hiddenTurn(element) ? { ...encounter, turn: -1 } : encounter,
    [encounter, element],
  );
  const saveSheet = source.updateSheet;
  const myNote =
    ownsNote(element, source.playerName, source.playerId) &&
    source.updateNote &&
    source.deleteNote
      ? { save: source.updateNote, remove: source.deleteNote }
      : null;

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-start gap-4 border-b border-ink-800 px-4 py-4 md:px-6">
        <Portrait
          path={portraitOf(element)}
          name={element.name}
          kind={element.type}
          size={72}
          scope="player"
          load={source.readAsset}
        />
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">
            {kindForPlayers(element.type).label}
          </div>
          <h2 className="mt-0.5 font-serif text-2xl font-semibold text-ink-100">
            {typedName ?? element.name}
          </h2>
          {element.tags.length > 0 && (
            <p className="mt-1 text-xs text-ink-400">
              {element.tags.join(", ")}
            </p>
          )}
          {details.length > 0 && (
            <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-xs">
              {details.map((d) => (
                <div key={d.label} className="flex gap-1.5">
                  <dt className="text-ink-500">{d.label}</dt>
                  <dd className="text-ink-200">
                    {d.link ? (
                      <button
                        type="button"
                        onClick={() => onOpen(d.link!)}
                        className="text-ember-300 hover:underline"
                      >
                        {d.value}
                      </button>
                    ) : (
                      d.value
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </div>
        <PinToTheories source={source} pageId={element.id} />
      </header>

      <div className="flex-1 overflow-y-auto px-4 py-5 md:px-8 md:py-6">
        <div className="mx-auto max-w-3xl space-y-6">
          {statblock && <StatBlockView name={element.name} sb={statblock} />}
          {encounterShown && (
            <PlayerBoard
              encounterId={element.id}
              data={encounterShown}
              board={element.board}
              byId={byId}
              source={source}
            />
          )}
          {encounterShown && (
            <EncounterOrderView
              data={encounterShown}
              byId={byId}
              onOpen={onOpen}
            />
          )}

          {mine && saveSheet ? (
            <>
              <p className="text-xs text-ember-300">
                This is your character. Edits here go to the GM's copy.
              </p>
              <CharacterSheet5e
                element={element}
                onReadLatest={() => source.readElement(element.id)}
                onSave={(sheet, baseVersion, base) =>
                  saveSheet(element.id, editorPatch(base, sheet), baseVersion)
                }
              />
            </>
          ) : (
            sheet &&
            pc && (
              <>
                <p className="text-xs text-ink-400">
                  {sheet.owner
                    ? `${ownerLabel(sheet.owner, source.players ?? [])}'s character.`
                    : "A player character."}{" "}
                  You can read the sheet but not change it; if it is yours, ask
                  the GM to hand it to you.
                </p>
                <CharacterSheet5e element={element} readOnly />
              </>
            )
          )}

          {pdf && (
            <PdfViewer
              path={pdf}
              scope="player"
              load={source.readAsset}
              title={element.name}
            />
          )}

          {map && (
            <>
              <PlayerMap
                key={map.image}
                data={map}
                elements={elements}
                readAsset={source.readAsset}
                onOpen={onOpen}
              />
              {map.pins.length > 0 && (
                <ul className="flex flex-wrap gap-1.5">
                  {map.pins.map((p) => {
                    const linked = p.element ? byId.get(p.element) : undefined;
                    const label = p.label.trim() || linked?.name || "Pin";
                    return linked ? (
                      <li key={p.id}>
                        <button
                          type="button"
                          onClick={() => onOpen(linked.id)}
                          className="element-chip"
                        >
                          {label}
                        </button>
                      </li>
                    ) : (
                      <li
                        key={p.id}
                        className="rounded-full border border-ink-800 px-2 py-0.5 text-[11px] text-ink-400"
                      >
                        {label}
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}

          {myNote ? (
            <PlayerNoteEditor
              element={element}
              onSave={(input) => myNote.save(element.id, input)}
              onDelete={() => myNote.remove(element.id)}
              onDeleted={onClose}
              onNameChange={setTypedName}
            />
          ) : element.body.trim() ? (
            <div className="chat-md text-[15px] text-ink-200">
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                urlTransform={pageUrlTransform}
                components={{
                  img: imageAsText,
                  a: ({ href, children }) => {
                    const id = elementIdFromHref(href);
                    if (id) {
                      return byId.has(id) ? (
                        <button
                          type="button"
                          onClick={() => onOpen(id)}
                          className="element-chip"
                        >
                          {children}
                        </button>
                      ) : (
                        <span>{children}</span>
                      );
                    }
                    return (
                      <a
                        href={href}
                        onClick={(e) => {
                          e.preventDefault();
                          if (href) openExternal(href);
                        }}
                      >
                        {children}
                      </a>
                    );
                  },
                }}
              >
                {element.body}
              </ReactMarkdown>
            </div>
          ) : (
            !map && (
              <p className="text-sm text-ink-600">Nothing written here yet.</p>
            )
          )}

          <PlayerRelations
            id={element.id}
            elements={elements}
            onOpen={onOpen}
          />

          {mentionedIn.length > 0 && (
            <section>
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-500">
                Mentioned in
              </div>
              <ul className="flex flex-wrap gap-1.5">
                {mentionedIn.map((e) => (
                  <li key={e.id}>
                    <button
                      type="button"
                      onClick={() => onOpen(e.id)}
                      className="element-chip"
                    >
                      {displayName(e)}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

interface Detail {
  label: string;
  value: string;
  link?: string;
}

/** Kind-specific facts worth a line under the title. */
function detailsFor(
  element: Element,
  byId: Map<string, ElementSummary>,
  calendar: Calendar,
  players: PlayerName[],
): Detail[] {
  const out: Detail[] = [];
  switch (element.type) {
    case "session": {
      const s = readSession(element);
      if (s.number !== null) {
        out.push({ label: "Session", value: String(s.number) });
      }
      if (s.date) out.push({ label: "Played", value: formatIsoDate(s.date) });
      out.push({ label: "Status", value: s.status });
      const arc = s.arc ? byId.get(s.arc) : undefined;
      if (arc) out.push({ label: "Arc", value: arc.name, link: arc.id });
      const world = readWorldDate(element.worldDate);
      if (world) {
        out.push({
          label: "In-world",
          value: formatWorldDate(calendar, world),
        });
      }
      break;
    }
    case "arc":
      out.push({ label: "Status", value: readArc(element).status });
      break;
    case "secret": {
      const session = byId.get(String(element.learnedIn));
      if (session?.type === "session")
        out.push({
          label: "Learned in",
          value: displayName(session),
          link: session.id,
        });
      break;
    }
    case "note": {
      const by = noteAuthorLabel(element, players);
      if (by) out.push({ label: "By", value: by });
      break;
    }
    case "encounter":
      out.push({
        label: "Status",
        value: encounterSummary(readEncounter(element)),
      });
      break;
    case "character": {
      out.push({
        label: "Role",
        value: roleById(characterRoleOf(element)).label,
      });
      const sheet = readSheet5e(element.sheet);
      if (!sheet) break;
      if (sheet.owner) {
        out.push({
          label: "Played by",
          value: ownerLabel(sheet.owner, players),
        });
      }
      const summary = sheetSummary(sheet);
      if (summary) out.push({ label: "Sheet", value: summary });
      if (sheet.ac !== null) out.push({ label: "AC", value: String(sheet.ac) });
      if (sheet.hp.max !== null) {
        out.push({
          label: "HP",
          value:
            sheet.hp.current !== null
              ? `${sheet.hp.current} / ${sheet.hp.max}`
              : `— / ${sheet.hp.max}`,
        });
      }
      break;
    }
    case "event": {
      const when = readWorldDate(element.when);
      const until = readWorldDate(element.until);
      if (when)
        out.push({ label: "When", value: formatWorldDate(calendar, when) });
      if (when && until && compareDates(calendar, until, when) > 0) {
        out.push({ label: "Until", value: formatWorldDate(calendar, until) });
      }
      break;
    }
    case "journal": {
      const j = readJournal(element);
      if (j.date) out.push({ label: "Written", value: formatIsoDate(j.date) });
      if (j.worldDate) {
        out.push({
          label: "In-world",
          value: formatWorldDate(calendar, j.worldDate),
        });
      }
      if (j.scope.type !== "campaign") {
        out.push({
          label: "About",
          value: scopeLabel(j.scope, Array.from(byId.values())),
          link: byId.has(j.scope.id) ? j.scope.id : undefined,
        });
      }
      break;
    }
    default:
      break;
  }
  return out;
}
