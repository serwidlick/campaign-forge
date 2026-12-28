import {
  Bell,
  Crown,
  Dices,
  Lightbulb,
  LogOut,
  MessageCircle,
  Palette,
  Shield,
  Users,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useState, useSyncExternalStore } from "react";

import { surfaceOf } from "@/features/plugins/surfaces";
import { canKeepScreenOn, useKeepScreenOn } from "@/features/table/seat-awake";
import { useTheories } from "@/features/theories/use-theories";
import { readSheet5e } from "@/features/templates/dnd5e-model";
import { canInvite } from "@/lib/games/lobby.js";
import { GENERAL } from "@/lib/presence/conversation.js";
import { messagingRefused } from "@/lib/presence/messages.js";
import { formatDuration } from "@/lib/presence/time.js";
import { viewRoster, type ShownPerson } from "@/lib/presence/view.js";
import { THEMES } from "@/lib/theme";
import type { TurnAlerts, TurnPrefs } from "@/lib/turn-alert.js";
import {
  useRosterOffset,
  useRosterYou,
  useTableOffline,
  useTableRoster,
  useTableStore,
} from "@/stores/table-store";
import { useThemeStore } from "@/stores/theme-store";

import { usePhoneApp } from "./phone";
import { Sheet } from "./Sheet";
import { Badge, Face, SwitchRow } from "./ui";
import { useMinute } from "./use-minute";

/** "At the table": who is here, and everything that isn't a page. */
export function TableSheet({
  onClose,
  onAlerts,
  onTheme,
}: {
  onClose: () => void;
  onAlerts: () => void;
  onTheme: () => void;
}) {
  const { source, presence, port, safety, push, leaveTable } = usePhoneApp();
  const { chat, invites } = presence;
  const roster = useTableRoster();
  const you = useRosterYou();
  const offline = useTableOffline();
  const people = viewRoster(roster, { you, offline });
  const me = roster.find((person) => person.key === you) ?? null;
  const gamesEnabled = useTableStore((s) => s.gamesEnabled);
  const gamesTurns = useTableStore((s) => s.gamesTurns);
  const plugins = useTableStore((s) => s.plugins);
  const stash = useTableStore((s) => s.stash);
  const turns = useTableStore((s) => s.turns);
  const theme = useThemeStore((s) => s.theme);
  const theories = useTheories(source.theories) !== null;
  const [said, setSaid] = useState("");
  const things = stash?.entries.length ?? 0;
  const general = chat?.general ? chat.view(GENERAL) : null;
  const last = general?.items.at(-1);

  return (
    <Sheet title="At the table" onClose={onClose}>
      {(close) => {
        const show = (at: Parameters<typeof push>[0]) => close(() => push(at));
        return (
          <>
            {general && chat && (
              <button
                type="button"
                onClick={() => show({ at: "chat", person: GENERAL })}
                className="flex min-h-[58px] w-full items-center gap-3.5 py-1 text-left"
              >
                <span
                  aria-hidden
                  className="grid h-[42px] w-[42px] shrink-0 place-items-center rounded-full bg-ink-700"
                >
                  <Users size={21} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">Everyone</span>
                  <span className="block truncate text-sm text-ink-200">
                    {last
                      ? `${last.mine ? "You" : chat.nameOf(last.from)}: ${last.text}`
                      : "Say something to everyone at the table"}
                  </span>
                </span>
                <Unread count={presence.unread[GENERAL] ?? 0} />
              </button>
            )}
            <ul>
              {people.map((person) => {
                const refused = messagingRefused(me, person, chat?.rules);
                const talk =
                  !person.self &&
                  !!chat &&
                  (!refused || chat.view(person.key).items.length > 0);
                const ask =
                  invites?.room &&
                  canInvite(person, invites.room, {
                    me,
                    rules: invites.rules,
                  });
                return (
                  <li key={person.key} className="flex items-center gap-2">
                    <Person
                      person={person}
                      onOpen={
                        talk
                          ? () => show({ at: "chat", person: person.key })
                          : undefined
                      }
                      unread={presence.unread[person.key] ?? 0}
                    />
                    {ask && (
                      <button
                        type="button"
                        onClick={() =>
                          port.emit("game-invite", {
                            key: person.key,
                            name: person.name,
                            reply: (text: string) =>
                              setSaid(`${person.name}: ${text}`),
                          })
                        }
                        aria-label={`Invite ${person.name} to your game`}
                        className="h-11 shrink-0 rounded-[22px] bg-ink-700 px-4 text-sm font-medium"
                      >
                        Invite
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
            <p role="status" className="text-sm text-ink-300">
              {said}
            </p>
            <div className="mt-3.5 grid grid-cols-2 gap-2">
              {gamesEnabled && (
                <Door
                  icon={Dices}
                  name="Games"
                  sub={
                    gamesTurns > 0
                      ? `${gamesTurns} waiting for you`
                      : "While you wait"
                  }
                  onClick={() => show({ at: "games" })}
                />
              )}
              {plugins.map((plugin) => {
                const surface = surfaceOf(plugin.id);
                if (!surface?.Surface) return null;
                return (
                  <Door
                    key={plugin.id}
                    icon={surface.icon}
                    name={plugin.name}
                    sub={
                      plugin.id === "party-stash" && things > 0
                        ? `${things} ${things === 1 ? "thing" : "things"} in it`
                        : undefined
                    }
                    onClick={() => show({ at: "plugin", id: plugin.id })}
                  />
                );
              })}
              {theories && (
                <Door
                  icon={Lightbulb}
                  name="Theories"
                  sub="What is going on?"
                  onClick={() => show({ at: "theories" })}
                />
              )}
              {turns && (
                <AlertsDoor turns={turns} onClick={() => close(onAlerts)} />
              )}
              <Door
                icon={Palette}
                name="Theme"
                sub={THEMES.find((t) => t.id === theme)?.label}
                onClick={() => close(onTheme)}
              />
              {safety && (
                <Door
                  icon={Shield}
                  name="Lines and veils"
                  sub="What we agreed"
                  onClick={() => close(safety.showList)}
                />
              )}
              <Door
                icon={LogOut}
                name="Leave table"
                onClick={() => close(leaveTable)}
              />
            </div>
            {canKeepScreenOn() && <KeepScreenOn />}
          </>
        );
      }}
    </Sheet>
  );
}

function Unread({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <>
      <span className="sr-only">
        {count} unread {count === 1 ? "message" : "messages"}
      </span>
      <Badge count={count} className="mr-2" />
    </>
  );
}

function Person({
  person,
  unread,
  onOpen,
}: {
  person: ShownPerson;
  unread: number;
  onOpen?: () => void;
}) {
  const { source } = usePhoneApp();
  const now = useMinute();
  const offset = useRosterOffset();
  const gm = person.role === "host" || person.role === "gm";
  const id = person.key.startsWith("player:") ? person.key.slice(7) : null;
  const plays = source.elements.find((e) => {
    if (e.type !== "character") return false;
    const owner = readSheet5e(e.sheet)?.owner;
    return !!owner && (owner === id || owner === person.name);
  });
  const here = person.state === "active" && !person.stale;
  const state = person.stale
    ? "Not reachable"
    : person.state === "away"
      ? person.awaySince
        ? `Away for ${formatDuration(now - (person.awaySince + offset))}`
        : "Away"
      : person.state === "disconnected"
        ? "Disconnected"
        : person.state === "active"
          ? null
          : person.state;
  const about = [
    gm
      ? "Running the game"
      : plays
        ? `Playing ${plays.name}`
        : person.role === "guest"
          ? "Guest"
          : "At the table",
    state,
  ]
    .filter(Boolean)
    .join(". ");
  const inside = (
    <>
      <span className="relative shrink-0">
        <Face person={person} className={here ? "" : "opacity-55"} />
        <span
          aria-hidden
          className="absolute -right-0.5 -bottom-0.5 h-[15px] w-[15px] rounded-full border-[3px] border-ink-850"
          style={{
            background: here ? "var(--phone-here)" : "var(--color-ink-400)",
          }}
        />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 font-medium">
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {person.name}
            {person.self && ", you"}
          </span>
          {gm && (
            <Crown size={16} aria-hidden className="shrink-0 text-ember-300" />
          )}
        </span>
        <span className="block text-sm text-ink-300">{about}</span>
      </span>
      <Unread count={unread} />
      {onOpen && (
        <MessageCircle
          size={22}
          aria-hidden
          className="mr-2 shrink-0 text-ink-300"
        />
      )}
    </>
  );
  const look =
    "flex min-h-[58px] min-w-0 flex-1 items-center gap-3.5 py-1 text-left";
  return onOpen ? (
    <button type="button" onClick={onOpen} className={look}>
      <span className="sr-only">Message </span>
      {inside}
    </button>
  ) : (
    <div className={look}>{inside}</div>
  );
}

function Door({
  icon: Icon,
  name,
  sub,
  onClick,
}: {
  icon: LucideIcon;
  name: string;
  sub?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-16 items-center gap-3 rounded-[20px] bg-ink-800 px-3.5 py-2 text-left text-[15px]"
    >
      <Icon size={22} aria-hidden className="shrink-0 text-ember-300" />
      <span className="min-w-0">
        <span className="block font-medium">{name}</span>
        {sub && <span className="block text-[13px] text-ink-300">{sub}</span>}
      </span>
    </button>
  );
}

/** The phone's own choice. Tablets have it under a gear (DeviceSettings). */
function KeepScreenOn() {
  const { on, set } = useKeepScreenOn();
  return (
    <SwitchRow
      label="Keep the screen on at the table"
      hint="Uses more battery. Otherwise your phone sleeps as usual, and can’t show you anything until you wake it."
      on={on}
      onChange={set}
      className="mt-3.5"
    />
  );
}

function useTurnPrefs(turns: TurnAlerts): TurnPrefs {
  return useSyncExternalStore(
    useCallback((onChange) => turns.onChange(onChange), [turns]),
    () => turns.prefs,
  );
}

function AlertsDoor({
  turns,
  onClick,
}: {
  turns: TurnAlerts;
  onClick: () => void;
}) {
  const { show, buzz } = useTurnPrefs(turns);
  return (
    <Door
      icon={Bell}
      name="Turn alerts"
      sub={show ? (buzz ? "On, with a buzz" : "On, no buzz") : "Off"}
      onClick={onClick}
    />
  );
}

export function AlertsSheet({
  turns,
  onClose,
}: {
  turns: TurnAlerts;
  onClose: () => void;
}) {
  const prefs = useTurnPrefs(turns);
  return (
    <Sheet title="Turn alerts" onClose={onClose}>
      {() => (
        <>
          <SwitchRow
            label="Tell me when it’s my turn"
            hint="On every screen, when your character is up or next."
            on={prefs.show}
            onChange={(show) => turns.setPrefs({ show })}
          />
          <SwitchRow
            label="Buzz this device"
            hint="For turns, messages and games."
            on={prefs.buzz}
            onChange={(buzz) => turns.setPrefs({ buzz })}
          />
        </>
      )}
    </Sheet>
  );
}
