import { Eye, Lightbulb, Search } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { Button } from "@/components/Button";
import { Portrait } from "@/features/images/Portrait";
import { portraitOf, usePortraitUrl } from "@/features/images/portrait-model";
import { formatIsoDate } from "@/features/journal/journal-model";
import { MapDrawings } from "@/features/map/MapDrawings";
import { readMap } from "@/features/map/map-model";
import {
  displayName,
  latestPlayedSession,
  readSession,
} from "@/features/sessions/session-model";
import {
  proficiencyBonus,
  readSheet5e,
  sheetSummary,
  signed,
} from "@/features/templates/dnd5e-model";
import { type ElementSummary, type RosterEntry } from "@/lib/types";
import { useTableRoster } from "@/stores/table-store";

import { ownerLabel, ownsCharacter, type PlayerSource } from "./player-model";
import {
  byName,
  greeting,
  hitPoints,
  kindForPlayers,
  ownCharacter,
  partyCharacters,
  sharedMaps,
  sharedQuests,
  snippet,
  type PlayerView,
} from "./player-views";

const CARD =
  "flex flex-col gap-3 rounded-xl border border-ink-800 bg-ink-900 p-4";
const CARD_TITLE =
  "text-[11px] font-semibold uppercase tracking-wider text-ink-500";

/**
 * The first thing a player sees: what the GM is showing right now, their
 * own character's vitals, the map, the party, last session's recap and
 * whatever this device has not opened yet, or not since it changed. Every card opens the thing it
 * shows.
 */
export function PlayerHome({
  source,
  title,
  subtitle,
  showing,
  unread,
  updated,
  theories,
  narrow,
  onOpen,
  onView,
  onNew,
  onUpdated,
  onSearch,
}: {
  source: PlayerSource;
  title: string;
  subtitle?: string;
  /** What the GM is showing now, when it is shared. */
  showing: ElementSummary | null;
  /** Pages this device has not opened, by name. */
  unread: ElementSummary[];
  /** Pages that changed since this device opened them, by name. */
  updated: ElementSummary[];
  /** The GM has the theory board on for players. */
  theories: boolean;
  narrow: boolean;
  onOpen: (id: string) => void;
  onView: (view: PlayerView) => void;
  /** The list of everything, narrowed to what is new. */
  onNew: () => void;
  /** The same list, narrowed to what changed. */
  onUpdated: () => void;
  /** Typing here carries the words into the search of "What do we know?". */
  onSearch: (query: string) => void;
}) {
  const elements = source.elements;
  const me = { playerName: source.playerName, playerId: source.playerId };
  const mine = ownCharacter(elements, me);
  const party = partyCharacters(elements, me);
  const map = sharedMaps(elements)[0] ?? null;
  const session = latestPlayedSession(elements);
  const quests = sharedQuests(elements).slice(0, 4);
  const marked = [...unread, ...updated];
  const shared = (marked.length > 0 ? marked : byName(elements)).slice(0, 5);
  const searchLabel = source.search
    ? "Search everything shared"
    : "Search names and tags";

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div
        className={`mx-auto flex w-full max-w-5xl flex-col gap-4 ${
          narrow ? "px-4 pt-4 pb-18" : "px-8 py-7"
        }`}
      >
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            {narrow && (
              <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">
                {title}
              </div>
            )}
            <h1
              className={`font-serif font-semibold ${narrow ? "text-[22px]" : "text-[28px]"}`}
            >
              {greeting(source.playerName)}
            </h1>
            {!narrow && (
              <p className="mt-0.5 text-sm text-ink-400">
                {title}
                {subtitle ? ` · ${subtitle}` : ""}
              </p>
            )}
          </div>
          <label
            className={`flex items-center gap-2 rounded-md border border-ink-700 bg-ink-900 px-3 py-2 text-ink-500 ${
              narrow ? "w-full" : "w-72"
            }`}
          >
            <Search size={14} />
            <input
              type="search"
              placeholder={searchLabel}
              aria-label={searchLabel}
              onChange={(e) => {
                if (e.target.value.trim()) onSearch(e.target.value);
              }}
              className="w-full bg-transparent text-sm text-ink-100 outline-none placeholder:text-ink-600"
            />
          </label>
        </header>

        {elements.length === 0 && (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-ink-800 bg-ink-900 px-4 py-10 text-center text-sm text-ink-500">
            <Eye size={26} className="text-ink-700" />
            The GM has not shared anything yet. What they share shows up here.
          </div>
        )}

        {showing && (
          <section
            aria-label="Now showing"
            className="flex flex-wrap gap-4 rounded-xl border border-ember-500/40 bg-ink-850 p-4"
          >
            <Portrait
              path={portraitOf(showing)}
              name={showing.name}
              kind={showing.type}
              size={narrow ? 64 : 96}
              scope="player"
              load={source.readAsset}
            />
            <div className="flex min-w-0 flex-1 basis-56 flex-col gap-1">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-ember-300">
                <Eye size={13} /> The GM is showing
              </div>
              <h2 className="font-serif text-xl font-semibold">
                {showing.name}
              </h2>
              <p className="text-xs text-ink-400">
                {kindForPlayers(showing.type).label}
                {showing.tags.length > 0 ? ` · ${showing.tags.join(", ")}` : ""}
              </p>
              <div className="mt-1">
                <Button size="sm" onClick={() => onOpen(showing.id)}>
                  Look
                </Button>
              </div>
            </div>
          </section>
        )}

        <div className={`grid gap-4 ${narrow ? "grid-cols-1" : "grid-cols-3"}`}>
          <CharacterCard
            character={mine}
            party={party}
            source={source}
            onOpen={onOpen}
            onView={onView}
          />

          <div className={narrow ? "grid grid-cols-2 gap-3" : "contents"}>
            <MapCard
              key={String(map?.image ?? "none")}
              map={map}
              load={source.readAsset}
              onOpen={onOpen}
            />
            <PartyCard party={party} source={source} onOpen={onOpen} />
          </div>

          {(session || quests.length > 0) && (
            <section className={`${CARD} ${narrow ? "" : "col-span-2"}`}>
              <CardHeader
                title="Last time"
                action={
                  session && (
                    <button
                      type="button"
                      onClick={() => onOpen(session.id)}
                      className="text-xs text-ember-300 hover:underline"
                    >
                      {displayName(session)}
                      {readSession(session).date
                        ? ` · ${formatIsoDate(readSession(session).date!)}`
                        : ""}
                    </button>
                  )
                }
              />
              {session && (
                <Recap key={session.id} id={session.id} source={source} />
              )}
              {quests.length > 0 && (
                <ul className="flex flex-wrap gap-1.5">
                  {quests.map((q) => (
                    <li key={q.id}>
                      <button
                        type="button"
                        onClick={() => onOpen(q.id)}
                        className="rounded-full border border-ink-700 px-2.5 py-1 text-xs text-ink-200 hover:bg-ink-800"
                      >
                        {q.name}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {theories && (
            <section className={CARD}>
              <CardHeader title="Theories" />
              <p className="text-sm text-ink-400">
                What the party thinks is going on.
              </p>
              <Button
                size="sm"
                variant="ghost"
                className="mt-auto self-start"
                onClick={() => onView("theories")}
              >
                <Lightbulb size={13} /> Open theories
              </Button>
            </section>
          )}

          {shared.length > 0 && (
            <section className={CARD}>
              <CardHeader
                title={
                  unread.length > 0
                    ? "New to you"
                    : updated.length > 0
                      ? "Updated since you read it"
                      : "Shared with you"
                }
                action={
                  <button
                    type="button"
                    onClick={() =>
                      unread.length > 0
                        ? onNew()
                        : updated.length > 0
                          ? onUpdated()
                          : onView("lore")
                    }
                    className="text-xs text-ember-300 hover:underline"
                  >
                    {unread.length > 0
                      ? `All ${unread.length} new`
                      : updated.length > 0
                        ? `All ${updated.length} updated`
                        : `All ${elements.length}`}
                  </button>
                }
              />
              <ul className="flex flex-col gap-1.5 text-sm">
                {shared.map((e) => (
                  <li
                    key={e.id}
                    className="flex items-center justify-between gap-2"
                  >
                    <button
                      type="button"
                      onClick={() => onOpen(e.id)}
                      className="min-w-0 truncate text-left text-ink-100 hover:underline"
                    >
                      {displayName(e)}
                    </button>
                    <span className="shrink-0 text-xs text-ink-500">
                      {updated.includes(e) && "Updated · "}
                      {kindForPlayers(e.type).label}
                    </span>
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

function CardHeader({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <h3 className={CARD_TITLE}>{title}</h3>
      {action}
    </div>
  );
}

/** Your character's vitals, or how to get one if the GM has not handed one over. */
function CharacterCard({
  character,
  party,
  source,
  onOpen,
  onView,
}: {
  character: ElementSummary | null;
  party: ElementSummary[];
  source: PlayerSource;
  onOpen: (id: string) => void;
  onView: (view: PlayerView) => void;
}) {
  if (!character) {
    return (
      <section className={CARD}>
        <CardHeader title="My character" />
        <p className="text-sm text-ink-400">
          {party.length > 0
            ? "None of the shared characters is yours yet. Ask the GM to hand you your sheet, and it will appear here with its vitals."
            : "No character sheet has been shared with you yet."}
        </p>
        {party.length > 0 && (
          <Button
            size="sm"
            variant="ghost"
            className="mt-auto self-start"
            onClick={() => onView("character")}
          >
            See the party
          </Button>
        )}
      </section>
    );
  }
  const sheet = readSheet5e(character.sheet);
  const hp = hitPoints(character);
  const slots = sheet
    ? Object.entries(sheet.spellcasting.slots)
        .map(([level, row]) => ({ level: Number(level), ...row }))
        .filter((s) => s.max > 0)
        .sort((a, b) => a.level - b.level)
    : [];
  return (
    <section className={CARD}>
      <div className="flex items-center gap-3">
        <Portrait
          path={portraitOf(character)}
          name={character.name}
          kind={character.type}
          size={48}
          scope="player"
          load={source.readAsset}
        />
        <div className="min-w-0 flex-1">
          <div className="truncate font-serif text-[17px] font-semibold">
            {character.name}
          </div>
          <div className="break-words text-xs text-ink-400">
            {sheet ? sheetSummary(sheet) || "Your character" : "Your character"}
          </div>
        </div>
      </div>
      {hp && (
        <div>
          <div className="flex justify-between text-xs text-ink-400">
            <span>Hit points</span>
            <span className="font-semibold text-ink-100">
              {hp.current ?? "—"} / {hp.max}
            </span>
          </div>
          {hp.current !== null && (
            <HpBar current={hp.current} max={hp.max} className="mt-1.5 h-2" />
          )}
        </div>
      )}
      {sheet && (
        <div className="grid grid-cols-3 gap-2 text-center">
          <Stat label="AC" value={sheet.ac !== null ? String(sheet.ac) : "—"} />
          <Stat label="Speed" value={sheet.speed.trim() || "—"} />
          <Stat label="Prof." value={signed(proficiencyBonus(sheet.level))} />
        </div>
      )}
      {slots.length > 0 && (
        <div className="flex items-center justify-between gap-3 text-xs text-ink-400">
          <span>Spell slots</span>
          <span
            className="flex flex-wrap justify-end gap-x-3 gap-y-1"
            aria-label={slots
              .map((s) => `Level ${s.level}: ${s.max - s.used} of ${s.max}`)
              .join(". ")}
          >
            {slots.map((s) => (
              <span key={s.level} className="flex gap-1">
                {Array.from({ length: s.max }, (_, i) => (
                  <span
                    key={i}
                    className={`h-2 w-2 rounded-full ${
                      i < s.max - s.used
                        ? "bg-ember-300"
                        : "border border-ink-500"
                    }`}
                  />
                ))}
              </span>
            ))}
          </span>
        </div>
      )}
      <Button
        size="sm"
        variant="ghost"
        className="mt-auto justify-center border border-ink-700"
        onClick={() => onOpen(character.id)}
      >
        Open sheet
      </Button>
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-ink-850 py-2">
      <div className="text-lg font-semibold leading-tight">{value}</div>
      <div className="text-[11px] text-ink-400">{label}</div>
    </div>
  );
}

function HpBar({
  current,
  max,
  className = "",
}: {
  current: number;
  max: number;
  className?: string;
}) {
  const ratio = max > 0 ? Math.max(0, Math.min(1, current / max)) : 0;
  return (
    <div
      role="meter"
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={current}
      aria-label="Hit points"
      className={`overflow-hidden rounded-full bg-ink-800 ${className}`}
    >
      <div
        className={`h-full ${ratio <= 0.25 ? "bg-red-400" : "bg-ember-500"}`}
        style={{ width: `${ratio * 100}%` }}
      />
    </div>
  );
}

/** The newest shared map, with its picture when the GM shared one. */
function MapCard({
  map,
  load,
  onOpen,
}: {
  map: ElementSummary | null;
  load: PlayerSource["readAsset"];
  onOpen: (id: string) => void;
}) {
  const data = useMemo(() => (map ? readMap(map) : null), [map]);
  const url = usePortraitUrl(data?.image, "player", load);
  return (
    <section className={CARD}>
      <CardHeader
        title="Map"
        action={
          map && (
            <button
              type="button"
              onClick={() => onOpen(map.id)}
              className="min-w-0 truncate text-xs text-ember-300 hover:underline"
            >
              {map.name}
            </button>
          )
        }
      />
      {map ? (
        <>
          <button
            type="button"
            onClick={() => onOpen(map.id)}
            aria-label={`Open the map ${map.name}`}
            className="relative flex aspect-[16/10] w-full items-center justify-center overflow-hidden rounded-lg bg-ink-800 text-xs text-ink-500"
          >
            {url && data ? (
              <>
                <img src={url} alt="" className="h-full w-full object-cover" />
                <MapDrawings map={data} />
              </>
            ) : (
              "No picture"
            )}
          </button>
          {data && (
            <div className="text-xs text-ink-400">
              {count(data.pins.length, "pin")}
              {data.routes.length > 0
                ? ` · ${count(data.routes.length, "route")}`
                : ""}
              {data.territories.length > 0
                ? ` · ${count(data.territories.length, "territory", "territories")}`
                : ""}
            </div>
          )}
        </>
      ) : (
        <p className="text-sm text-ink-400">No map has been shared yet.</p>
      )}
    </section>
  );
}

/** The player characters, with whose they are and how they are doing. */
function PartyCard({
  party,
  source,
  onOpen,
}: {
  party: ElementSummary[];
  source: PlayerSource;
  onOpen: (id: string) => void;
}) {
  const roster = useTableRoster();
  const players = source.players ?? [];
  return (
    <section className={CARD}>
      <CardHeader
        title="Party"
        action={
          roster.length > 0 && (
            <span className="text-xs text-ink-500">
              {count(roster.length, "person", "people")} at the table
            </span>
          )
        }
      />
      {party.length === 0 ? (
        <p className="text-sm text-ink-400">No player characters shared yet.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {party.map((pc) => {
            const sheet = readSheet5e(pc.sheet);
            const owner = sheet?.owner
              ? ownerLabel(sheet.owner, players)
              : null;
            const seat = seatOf(sheet?.owner, roster, players);
            const hp = hitPoints(pc);
            const mine = ownsCharacter(pc, source.playerName, source.playerId);
            return (
              <li key={pc.id}>
                <button
                  type="button"
                  onClick={() => onOpen(pc.id)}
                  className="flex w-full items-center gap-2.5 rounded-md text-left hover:bg-ink-800"
                >
                  <Portrait
                    path={portraitOf(pc)}
                    name={pc.name}
                    kind={pc.type}
                    size={30}
                    scope="player"
                    load={source.readAsset}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{pc.name}</span>
                    <span className="block break-words text-[11px] text-ink-500">
                      {[
                        sheet ? sheetSummary(sheet) : null,
                        mine ? "you" : owner,
                        seat === "away"
                          ? "away"
                          : seat === "disconnected"
                            ? "dropped"
                            : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                  {hp && (
                    <span
                      className={`shrink-0 text-xs ${
                        hp.current === null
                          ? "text-ink-500"
                          : hp.current <= hp.max / 4
                            ? "text-red-300"
                            : hp.current < hp.max
                              ? "text-ember-300"
                              : "text-green-300"
                      }`}
                    >
                      {hp.current ?? "—"}/{hp.max}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** The roster state of the person who owns a sheet, if they are at the table. */
function seatOf(
  owner: string | undefined,
  roster: RosterEntry[],
  players: { id: string; name: string }[],
): RosterEntry["state"] | null {
  if (!owner) return null;
  const id = players.some((p) => p.id === owner) ? owner : null;
  const entry = roster.find(
    (r) =>
      (id && r.key === `player:${id}`) ||
      r.name.toLowerCase() === owner.toLowerCase(),
  );
  return entry?.state ?? null;
}

/** The session's body, read once, as a few plain lines. */
function Recap({ id, source }: { id: string; source: PlayerSource }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    source
      .readElement(id)
      .then((e) => {
        if (!cancelled) setText(e ? snippet(e.body) : "");
      })
      .catch(() => {
        if (!cancelled) setText("");
      });
    return () => {
      cancelled = true;
    };
  }, [id, source]);
  if (text === null) return <p className="text-sm text-ink-600">Loading…</p>;
  if (!text) {
    return (
      <p className="text-sm text-ink-500">Nothing written about it yet.</p>
    );
  }
  return <p className="text-sm text-ink-200">{text}</p>;
}

function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
