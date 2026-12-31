import { X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { ErrorBanner } from "@/components/ErrorBanner";
import { ownsCharacter, remoteSource } from "@/features/player/player-model";
import { afterPlayerSaves } from "@/features/player/player-saves";
import {
  changedPages,
  inView,
  sharedMaps,
  unreadPages,
} from "@/features/player/player-views";
import { useReadMarks } from "@/features/player/use-read-marks";
import { hasPanel } from "@/features/plugins/surfaces";
import { useTableRolls } from "@/features/rolls/use-table-rolls";
import { StashLinks } from "@/features/stash/stash-links";
import { useRemoteBack } from "@/features/table/use-remote-back";
import { useTheories } from "@/features/theories/use-theories";
import { readCalendar } from "@/features/timeline/calendar-model";
import { releasePlayerAssets } from "@/lib/asset-cache";
import type { TablePresence } from "@/lib/table-presence.js";
import { table } from "@/lib/tauri";
import type { TurnAlert, TurnAlerts } from "@/lib/turn-alert.js";
import { useCampaignStore } from "@/stores/campaign-store";
import { useTableStore } from "@/stores/table-store";

import { CharacterTab } from "./Character";
import { Chat } from "./Chat";
import { Home } from "./Home";
import { Known } from "./Known";
import { MapTab } from "./MapScreen";
import { Nav } from "./Nav";
import { Notes } from "./Notes";
import { Games, Plugin, Theories, WholeSheet } from "./OverScreens";
import { PhoneContext, type Over, type Phone, type Tab } from "./phone";
import { PhonePresence } from "./phone-presence";
import { pictureKey } from "./phone-source";
import { PageScreen } from "./Reader";
import { slide } from "./slide";
import { Spotlight } from "./Spotlight";
import { ICON_BUTTON } from "./styles";
import { AlertsSheet, TableSheet } from "./TableSheet";
import { ThemeSheet } from "./ThemeSheet";
import { usePhoneLook } from "./use-phone-look";
import { useCodeCheck } from "./use-code-check";
import { usePhoneSafety } from "./use-phone-safety";
import { YourTurn } from "./YourTurn";

const SAY_MS = 5000;
/** Pages kept under the one being read, for the way back. */
const DEEP = 12;

type Pile = (Over & { key: number })[];

/**
 * The pile with one more screen on top. The games show on one screen at a time
 * (`TableGames.attach`), so opening them again brings them up from below.
 */
function onTop(pile: Pile, over: Pile[number]): Pile {
  const rest =
    over.at === "games" ? pile.filter(({ at }) => at !== "games") : pile;
  return [...rest.slice(-DEEP), over];
}

/** Reads pictures for as long as `key` stands (phone-source.ts). */
function pictureReader(key: string) {
  const read = (path: string) => table.fetchAsset(path);
  return Object.assign(read, { key });
}

function typing() {
  return !!document.activeElement?.matches("input, textarea");
}

const noTurn = () => null;

function useTurn(turns: TurnAlerts | null): TurnAlert | null {
  return useSyncExternalStore(
    useCallback(
      (onChange: () => void) => turns?.onChange(onChange) ?? (() => {}),
      [turns],
    ),
    turns ? () => turns.alert : noTurn,
  );
}

/**
 * A player at a table, on a phone: five places under the thumb, pages that
 * lie over them, and the table itself one tap away. Fed by the same store and
 * the same `PlayerSource` as the desktop's `TableScreen`; only the mobile app
 * on a phone shows it.
 */
export function MobileTable() {
  usePhoneLook();
  const session = useTableStore((s) => s.session);
  const elements = useTableStore((s) => s.elements);
  const connection = useTableStore((s) => s.connection);
  const spotlight = useTableStore((s) => s.spotlight);
  const roster = useTableStore((s) => s.roster);
  const chat = useTableStore((s) => s.chat);
  const games = useTableStore((s) => s.games);
  const gamesEnabled = useTableStore((s) => s.gamesEnabled);
  const gamesShow = useTableStore((s) => s.gamesShow);
  const turns = useTableStore((s) => s.turns);
  const plugins = useTableStore((s) => s.plugins);
  const readMarks = useTableStore((s) => s.readMarks);
  const links = useTableStore((s) => s.stash?.links);
  const theories = useTableStore((s) => s.theories);
  const safetyTools = useTableStore((s) => s.safety);
  const leaveSeat = useTableStore((s) => s.leave);

  const [tab, setTab] = useState<Tab>("home");
  const [stack, setStack] = useState<Pile>([]);
  const [filter, setFilter] = useState<string | null>(null);
  const [mapId, setMapId] = useState<string | null>(null);
  const [panel, setPanel] = useState<"table" | "alerts" | "theme" | null>(null);
  const keys = useRef(0);

  // ---- What the player sees ----------------------------------------------

  const { playerName = "", playerId = null, info } = session ?? {};
  const pictures = useMemo(() => pictureKey(elements), [elements]);
  const readAsset = useMemo(() => pictureReader(pictures), [pictures]);
  useEffect(() => () => releasePlayerAssets(readAsset), [readAsset]);
  const source = useMemo(
    () => ({
      ...remoteSource(
        elements,
        playerName,
        playerId,
        info?.players ?? [],
        readMarks ?? undefined,
        info?.searchV1,
        theories ?? undefined,
      ),
      readAsset,
    }),
    [elements, playerName, playerId, info, readMarks, theories, readAsset],
  );
  const me = useMemo(() => ({ playerName, playerId }), [playerName, playerId]);
  const byId = useMemo(
    () => new Map(elements.map((e) => [e.id, e])),
    [elements],
  );
  const calendar = useMemo(
    () => readCalendar({ calendar: info?.calendar ?? undefined }),
    [info?.calendar],
  );
  const { read, updated } = useReadMarks(source.readMarks);
  const unread = useMemo(
    () => unreadPages(elements, read, me),
    [elements, read, me],
  );
  const changed = useMemo(
    () => changedPages(elements, updated, me),
    [elements, updated, me],
  );
  const host = roster.find((person) => person.role === "host")?.name;
  const gm = useMemo(
    () =>
      host && host !== "GM"
        ? { name: host, start: host }
        : { name: "the GM", start: "The GM" },
    [host],
  );
  const showing = spotlight ? (byId.get(spotlight.id) ?? null) : null;

  // ---- What just happened ------------------------------------------------

  const [said, setSaid] = useState<{
    text: string;
    undo?: () => void;
    /** It is about a save that failed, and goes once that is settled. */
    unsaved?: boolean;
  }>();
  const quiet = useRef<ReturnType<typeof setTimeout>>(undefined);
  const say = useCallback(
    (text: string, undo?: () => void, unsaved?: boolean) => {
      clearTimeout(quiet.current);
      setSaid({ text, undo, unsaved });
      quiet.current = setTimeout(() => setSaid(undefined), SAY_MS);
    },
    [],
  );
  const settled = useCallback(
    () => setSaid((now) => (now?.unsaved ? undefined : now)),
    [],
  );
  useEffect(() => () => clearTimeout(quiet.current), []);
  // Nothing written is left behind: a change the GM hasn't got keeps the
  // player where it can be sorted out.
  const leave = useCallback(
    async (action: () => void) => {
      if (!(await afterPlayerSaves(action)))
        say(
          "Your last change isn’t saved yet. Sort that out first.",
          undefined,
          true,
        );
    },
    [say],
  );

  // ---- What lies over the tabs -------------------------------------------

  const board = useTheories(theories) !== null;
  // The GM switched it off while it was open: closed for good.
  const allowed = (over: Over) =>
    over.at === "games"
      ? gamesEnabled && games !== null
      : over.at === "plugin"
        ? hasPanel(over.id) && plugins.some((p) => p.id === over.id)
        : over.at !== "theories" || board;
  if (!stack.every(allowed)) setStack(stack.filter(allowed));

  // The GM showing something brings the player back from a game or a plugin.
  // Adopted during render, once each time, so it never fights their taps.
  const [spotlightSeen, setSpotlightSeen] = useState(spotlight?.seq ?? null);
  const [waved, setWaved] = useState<number | null>(null);
  if ((spotlight?.seq ?? null) !== spotlightSeen) {
    setSpotlightSeen(spotlight?.seq ?? null);
    if (spotlight)
      setStack((all) =>
        all.filter((over) => over.at !== "games" && over.at !== "plugin"),
      );
  }

  // On Home the picture itself says so: seen there, it isn't offered again.
  if (
    spotlight &&
    tab === "home" &&
    stack.length === 0 &&
    waved !== spotlight.seq
  )
    setWaved(spotlight.seq);

  // An Undo belongs to the open sheet, and goes with it.
  const sheetOpen = stack.some((over) => over.at === "sheet");
  if (said?.undo && (tab !== "character" || sheetOpen)) setSaid(undefined);

  const top = stack.at(-1);
  const push = useCallback(
    (over: Over) => {
      void leave(() =>
        slide("forward", () =>
          setStack((all) => onTop(all, { ...over, key: ++keys.current })),
        ),
      );
    },
    [leave],
  );

  // Taking up an invitation to a game brings the games up.
  const [gamesSeen, setGamesSeen] = useState(gamesShow);
  if (gamesShow !== gamesSeen) {
    setGamesSeen(gamesShow);
    if (top?.at !== "games")
      setStack((all) => onTop(all, { at: "games", key: -gamesShow }));
  }

  const go = useCallback(
    (next: Tab) => {
      void leave(() => {
        setStack([]);
        setTab(next);
        if (next === "known") setFilter(null);
        if (next === "map") setMapId(null);
      });
    },
    [leave],
  );
  // The Map tab opens on the newest map and stays there, also when the GM
  // changes another one. While the connection is down there are no maps.
  const newest = useMemo(() => sharedMaps(elements)[0], [elements]);
  const kept = mapId ? byId.get(mapId)?.type === "map" : false;
  if (tab === "map" && newest && !kept) setMapId(newest.id);

  const deep = stack.length > 0;
  const back = useCallback(() => {
    if (!deep) return go("home");
    void leave(() =>
      slide("backward", () => setStack((all) => all.slice(0, -1))),
    );
  }, [deep, go, leave]);
  const open = useCallback(
    (id: string) => {
      const page = byId.get(id);
      // Your own sheet and a map have a place of their own. From a page a map
      // opens on top, so Back returns to the page.
      if (
        page &&
        inView("character", page) &&
        ownsCharacter(page, playerName, playerId)
      )
        return go("character");
      if (page?.type === "map" && !deep)
        return void leave(() => {
          setTab("map");
          setMapId(id);
        });
      if (top?.at === "page" && top.id === id) return;
      push({ at: "page", id });
    },
    [byId, playerName, playerId, deep, top, go, push, leave],
  );
  const list = useCallback(
    (next: string | null) => {
      void leave(() => {
        setStack([]);
        setTab("known");
        setFilter(next);
      });
    },
    [leave],
  );
  // Android's Back goes the way the buttons do. Only on Home does it leave.
  useRemoteBack(back, deep || tab !== "home");

  // ---- People, messages and safety ---------------------------------------

  const [port] = useState(() => new PhonePresence());
  const presence = useSyncExternalStore(port.subscribe, port.state);
  useEffect(() => port.seat(roster), [port, roster]);
  useEffect(() => {
    if (!chat) return;
    chat.attach(port as unknown as TablePresence);
    return () => chat.detach();
  }, [chat, port]);
  useEffect(() => {
    if (!games) return;
    games.bindPresence(port as unknown as HTMLElement);
    return () => games.unbindPresence();
  }, [games, port]);
  const safetyHost = useRef<HTMLDivElement>(null);
  const safety = usePhoneSafety(safetyTools, safetyHost);
  const code = useCodeCheck(info, safety?.listed);
  // What the GM asks to have rolled, in room of its own below every screen.
  // Mounted after usePhoneLook, which makes way for the keyboard first.
  const rollsBar = useRef<HTMLDivElement>(null);
  useTableRolls(rollsBar);

  // ---- Whose turn it is --------------------------------------------------

  const latest = useTurn(turns);
  // What the player put away stays away until the turn moves on. Kept here:
  // the shared alerts forget it when the connection drops, and that is what a
  // phone does each time its screen goes off.
  const latestKey = latest?.keys.join("\n") ?? null;
  const [away, setAway] = useState<string | null>(null);
  const known = connection !== "reconnecting" && !safety?.paused;
  if (away !== null && away !== latestKey && (latestKey !== null || known))
    setAway(null);
  const alert = latestKey === away ? null : latest;
  const putAway = () => setAway(latestKey);
  // It takes the screen, except from someone who is writing: they get a line.
  const upKey = alert?.kind === "up" ? alert.keys.join("\n") : null;
  const [up, setUp] = useState<{ key: string | null; full: boolean }>({
    key: null,
    full: false,
  });
  if (upKey !== up.key) setUp({ key: upKey, full: !!upKey && !typing() });
  const turnUp = alert !== null && up.full;

  const title = info?.name ?? "";
  const phone = useMemo<Phone>(
    () => ({
      title,
      source,
      calendar,
      me,
      byId,
      gm,
      unread,
      changed,
      marked: read !== null,
      presence,
      port,
      safety,
      showing,
      mapId,
      open,
      go,
      push,
      back,
      list,
      leaveTable: () => void leave(leaveSeat),
      openTable: () => setPanel("table"),
      say,
      settled,
    }),
    [
      title,
      source,
      calendar,
      me,
      byId,
      gm,
      unread,
      changed,
      read,
      presence,
      port,
      safety,
      showing,
      mapId,
      open,
      go,
      push,
      back,
      list,
      leave,
      leaveSeat,
      say,
      settled,
    ],
  );
  const stashLinks = useMemo(
    () => ({ links: links ?? [], open }),
    [links, open],
  );

  if (!session) return null;

  const offered =
    showing &&
    spotlight?.seq !== waved &&
    !(top?.at === "page" && top.id === showing.id) &&
    !(tab === "map" && !deep && mapId === showing.id);

  return (
    <PhoneContext.Provider value={phone}>
      <StashLinks.Provider value={stashLinks}>
        <div className="phone">
          <Notices
            lines={[
              connection === "reconnecting" && {
                text: "Lost the GM. Trying to reconnect…",
              },
              code.wrong && {
                text: "The table didn’t take that code, so its lines and veils are hidden.",
                action: { label: "Join again", run: phone.leaveTable },
                dismiss: code.dismiss,
              },
              !!safety?.notice && {
                text: safety.notice,
                action: safety.paused
                  ? { label: "Read", run: safety.press }
                  : undefined,
              },
              !!safety?.asked && {
                text: `${gm.start} asked the table something`,
                action: { label: "Answer", run: safety.answer },
              },
              !!alert &&
                !turnUp && {
                  text: alert.text,
                  action: {
                    label: "Look",
                    run: () => {
                      if (alert.kind === "up")
                        setUp({ key: upKey, full: true });
                      else {
                        putAway();
                        open(alert.encounter);
                      }
                    },
                  },
                  dismiss: putAway,
                },
            ]}
          />
          <div className="phone-body relative min-h-0 flex-1">
            <Layer covered={deep} blocked={turnUp}>
              {tab === "home" && <Home />}
              {/* Two editors of one sheet would save over each other. */}
              {tab === "character" && !sheetOpen && (
                <CharacterTab active={!deep} />
              )}
              {tab === "map" && <MapTab active={!deep} />}
              {tab === "known" && (
                <Known filter={filter} onFilter={setFilter} />
              )}
              {tab === "notes" && <Notes />}
              <Nav tab={tab} />
            </Layer>
            {stack.map((over, i) => {
              const active = i === stack.length - 1;
              return (
                <Layer key={over.key} covered={!active} blocked={turnUp} over>
                  {over.at === "page" && !(sheetOpen && !active) && (
                    <PageScreen id={over.id} made={over.made} active={active} />
                  )}
                  {over.at === "sheet" && (
                    <WholeSheet id={over.id} active={active} />
                  )}
                  {over.at === "chat" && (
                    <Chat person={over.person} active={active && !turnUp} />
                  )}
                  {over.at === "plugin" && (
                    <Plugin plugin={plugins.find((p) => p.id === over.id)!} />
                  )}
                  {over.at === "games" && games && <Games games={games} />}
                  {over.at === "theories" && <Theories active={active} />}
                </Layer>
              );
            })}
            {offered && (
              <Spotlight
                key={spotlight?.seq}
                element={showing}
                onDone={() => setWaved(spotlight?.seq ?? null)}
              />
            )}
            {said && (
              <div
                role="status"
                className={`phone-rise absolute inset-x-3 z-20 flex min-h-[52px] items-center justify-between gap-2 rounded-2xl bg-ink-100 pr-2 pl-5 text-[15px] text-ink-950 ${
                  deep
                    ? "bottom-[calc(var(--phone-bottom)+12px)]"
                    : "bottom-[calc(var(--phone-nav)+12px)]"
                }`}
              >
                <span className="py-2">{said.text}</span>
                <button
                  type="button"
                  onClick={() => {
                    said.undo?.();
                    setSaid(undefined);
                  }}
                  className="h-12 shrink-0 px-3.5 font-bold"
                >
                  {said.undo ? "Undo" : "OK"}
                </button>
              </div>
            )}
            {alert && turnUp && (
              <YourTurn key={upKey} alert={alert} onClose={putAway} />
            )}
          </div>
          <div ref={rollsBar} className="phone-rolls" />
          <div ref={safetyHost} />
        </div>
        {panel === "table" && (
          <TableSheet
            onClose={() => setPanel(null)}
            onAlerts={() => setPanel("alerts")}
            onTheme={() => setPanel("theme")}
          />
        )}
        {panel === "alerts" && turns && (
          <AlertsSheet turns={turns} onClose={() => setPanel(null)} />
        )}
        {panel === "theme" && <ThemeSheet onClose={() => setPanel(null)} />}
      </StashLinks.Provider>
    </PhoneContext.Provider>
  );
}

/** One screen of the pile. What is covered stays as it was, out of reach, and
 *  clipped: what sticks out of it would let the page slide for the keyboard. */
function Layer({
  covered,
  blocked,
  over = false,
  children,
}: {
  covered: boolean;
  /** Something else has the whole screen. */
  blocked: boolean;
  over?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Whoever reads by ear or keyboard starts at the top of the new screen.
    if (over && !ref.current?.contains(document.activeElement))
      ref.current?.focus({ preventScroll: true });
  }, [over]);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      inert={covered || blocked}
      className={`absolute inset-0 flex flex-col bg-ink-950 ${covered ? "invisible overflow-clip" : ""}`}
    >
      {children}
    </div>
  );
}

interface Line {
  text: string;
  action?: { label: string; run: () => void };
  dismiss?: () => void;
}

/** What everyone should read, along the top of every screen. */
function Notices({ lines }: { lines: (Line | false)[] }) {
  const failed = useCampaignStore(
    (s) => s.error !== null || s.unsavedSettings.length > 0,
  );
  const shown = lines.filter((line): line is Line => line !== false);
  if (shown.length === 0 && !failed) return null;
  return (
    <div className="phone-notice shrink-0 bg-ember-500 text-ink-950">
      {failed && (
        <div className="bg-ink-950">
          <ErrorBanner />
        </div>
      )}
      <div role="status">
        {shown.map(({ text, action, dismiss }) => (
          <div
            key={text}
            className="flex min-h-11 items-center gap-1 pr-2 pl-5"
          >
            <span className="min-w-0 flex-1 py-1.5 text-[15px] leading-snug font-medium">
              {text}
            </span>
            {action && (
              <button
                type="button"
                onClick={action.run}
                className="h-11 shrink-0 px-3 text-[15px] font-bold underline underline-offset-4"
              >
                {action.label}
              </button>
            )}
            {dismiss && (
              <button
                type="button"
                aria-label="Hide this alert"
                onClick={dismiss}
                className={ICON_BUTTON}
              >
                <X size={20} />
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
