import { ArrowRight, Eye } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { portraitOf, usePortraitUrl } from "@/features/images/portrait-model";
import { MapDrawings } from "@/features/map/MapDrawings";
import { readMap } from "@/features/map/map-model";
import {
  byName,
  hitPoints,
  kindForPlayers,
  partyCharacters,
  sharedMaps,
  snippet,
} from "@/features/player/player-views";
import { ownsCharacter } from "@/features/player/player-model";
import {
  displayName,
  latestPlayedSession,
  readSession,
} from "@/features/sessions/session-model";
import type { ElementSummary } from "@/lib/types";

import { hpColour, isLow } from "./hit-points";
import { KindIcon } from "./KindIcon";
import { NEW, UPDATED, usePhoneApp } from "./phone";
import { SECTION, TEXT_ACTION } from "./styles";
import { Mark, NewDot, PageRow, TabHeader, Tile } from "./ui";

/**
 * The first thing on the phone: the picture the GM is showing, how the party
 * is doing, what is new, and where the story stopped.
 */
export function Home() {
  const phone = usePhoneApp();
  const { source, title, showing, unread, changed, me } = phone;
  const { elements } = source;
  const party = useMemo(() => partyCharacters(elements, me), [elements, me]);
  const map = useMemo(() => sharedMaps(elements)[0] ?? null, [elements]);
  const session = useMemo(() => latestPlayedSession(elements), [elements]);
  const picture = showing ?? map;

  return (
    <>
      <TabHeader title={title} />
      <main className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto pt-1 pb-6">
        {elements.length === 0 && (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-10 text-center text-ink-300">
            <Eye size={34} aria-hidden className="text-ink-500" />
            The GM has not shared anything yet. What they share shows up here.
          </div>
        )}
        {picture && (
          <Picture
            key={picture.id}
            element={picture}
            label={
              showing
                ? `${phone.gm.start} is showing`
                : kindForPlayers(picture.type).label
            }
          />
        )}
        {party.length > 0 && <Party party={party} />}
        <Fresh unread={unread} changed={changed} />
        {session && <LastTime session={session} />}
      </main>
    </>
  );
}

/** A page as one large picture. */
function Picture({
  element,
  label,
}: {
  element: ElementSummary;
  label: string;
}) {
  const { source, open, showing } = usePhoneApp();
  const map = useMemo(
    () => (element.type === "map" ? readMap(element) : null),
    [element],
  );
  const url = usePortraitUrl(
    portraitOf(element) ?? map?.image,
    "player",
    source.readAsset,
  );
  return (
    <button
      type="button"
      onClick={() => open(element.id)}
      className="relative mx-3 flex h-[292px] max-h-[calc(var(--phone-height,100vh)*0.5)] shrink-0 flex-col justify-end overflow-hidden rounded-[28px] bg-[#2a2430] text-left text-white"
    >
      {url ? (
        <img
          src={url}
          alt=""
          draggable={false}
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : (
        <span
          aria-hidden
          className="absolute inset-0 grid place-items-center pb-16 text-[#f6cda6]/70"
        >
          <KindIcon kind={element.type} size={92} strokeWidth={1.25} />
        </span>
      )}
      {url && map && !portraitOf(element) && <MapDrawings map={map} />}
      <span className="relative flex items-end gap-3 bg-linear-to-t from-[rgba(10,10,16,0.92)] from-35% to-transparent px-5 pt-14 pb-[18px]">
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 text-sm font-medium text-[#f6cda6]">
            {showing?.id === element.id && <Eye size={17} aria-hidden />}
            {label}
          </span>
          <span className="mt-0.5 line-clamp-3 font-serif text-[28px] leading-[1.2] font-semibold [overflow-wrap:anywhere]">
            {displayName(element)}
          </span>
        </span>
        <span
          aria-hidden
          className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-ember-500 text-ink-950"
        >
          <ArrowRight size={22} />
        </span>
      </span>
    </button>
  );
}

function Party({ party }: { party: ElementSummary[] }) {
  const { me, open } = usePhoneApp();
  const anyMine = party.some((pc) =>
    ownsCharacter(pc, me.playerName, me.playerId),
  );
  return (
    <section className="flex flex-col gap-3.5 px-4">
      <h2 className={`${SECTION} px-1`}>The party</h2>
      <ul className="grid grid-cols-4 gap-x-1 gap-y-3">
        {party.map((pc) => {
          const hp = hitPoints(pc);
          const low = !!hp && isLow(hp.current, hp.max);
          const mine = ownsCharacter(pc, me.playerName, me.playerId);
          return (
            <li key={pc.id}>
              <button
                type="button"
                onClick={() => open(pc.id)}
                className="flex w-full flex-col items-center gap-0.5 text-center"
              >
                <span className="relative mb-1 grid h-16 w-16 place-items-center">
                  {hp && <Ring current={hp.current} max={hp.max} />}
                  <Tile element={pc} size={50} round />
                </span>
                <span className="line-clamp-2 max-w-full text-sm leading-tight font-medium [overflow-wrap:anywhere]">
                  {mine ? "You" : pc.name}
                </span>
                {hp && (
                  <span
                    className={`text-[13px] ${low ? "font-bold" : "text-ink-300"}`}
                    style={low ? { color: "var(--phone-low)" } : undefined}
                  >
                    <span className="sr-only">Hit points </span>
                    {hp.current ?? "—"}/{hp.max}
                    {low && " low"}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {!anyMine && (
        <p className="px-1 text-sm text-ink-300">
          None of the shared characters is yours yet. Ask the GM to hand you
          your sheet, and it will appear here with its vitals.
        </p>
      )}
    </section>
  );
}

/** Hit points as a ring around a face. */
function Ring({ current, max }: { current: number | null; max: number }) {
  const r = 29.5;
  const round = 2 * Math.PI * r;
  const left =
    current === null || max <= 0
      ? 0
      : Math.max(0, Math.min(1, current / max)) * round;
  return (
    <svg
      aria-hidden
      viewBox="0 0 64 64"
      className="absolute inset-0 -rotate-90"
      fill="none"
      strokeWidth={4}
    >
      <circle cx={32} cy={32} r={r} stroke="var(--color-ink-700)" />
      {left > 0 && (
        <circle
          cx={32}
          cy={32}
          r={r}
          stroke={hpColour(current, max)}
          strokeLinecap="round"
          strokeDasharray={`${left} ${round}`}
        />
      )}
    </svg>
  );
}

/** What this device has not opened, or not since it changed. */
function Fresh({
  unread,
  changed,
}: {
  unread: ElementSummary[];
  changed: ElementSummary[];
}) {
  const { source, open, list } = usePhoneApp();
  const marked = [...unread, ...changed];
  const all = marked.length > 0 ? marked : byName(source.elements);
  if (all.length === 0) return null;
  const [heading, more, filter] =
    unread.length > 0
      ? ["New to you", `See all ${unread.length}`, NEW]
      : changed.length > 0
        ? ["Updated since you read it", `See all ${changed.length}`, UPDATED]
        : ["Shared with you", `See all ${all.length}`, null];
  return (
    <section className="px-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className={SECTION}>{heading}</h2>
        <button
          type="button"
          onClick={() => list(filter)}
          className={`${TEXT_ACTION} shrink-0`}
        >
          {more}
        </button>
      </div>
      <ul>
        {all.slice(0, 3).map((e) => (
          <li key={e.id}>
            <PageRow
              element={e}
              sub={[kindForPlayers(e.type).label, e.tags.join(", ")]
                .filter(Boolean)
                .join(" · ")}
              end={
                unread.includes(e) ? (
                  <NewDot />
                ) : (
                  changed.includes(e) && <Mark>Updated</Mark>
                )
              }
              onOpen={() => open(e.id)}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Where the story stopped, in the first lines of the session's page. */
function LastTime({ session }: { session: ElementSummary }) {
  const { source, open } = usePhoneApp();
  const [recap, setRecap] = useState<{ id: string; text: string }>();
  useEffect(() => {
    let cancelled = false;
    source
      .readElement(session.id)
      .then((page) => {
        if (!cancelled)
          setRecap({ id: session.id, text: page ? snippet(page.body) : "" });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [session.id, source]);
  const { number } = readSession(session);
  const text = recap?.id === session.id ? recap.text : "";
  return (
    <section className="flex flex-col gap-1.5 px-5">
      <h2 className={SECTION}>Last time</h2>
      {text && <p className="leading-[1.55] text-ink-200">{text}</p>}
      <button
        type="button"
        onClick={() => open(session.id)}
        className={TEXT_ACTION}
      >
        {number === null ? `Read ${session.name}` : `Read session ${number}`}
      </button>
    </section>
  );
}
