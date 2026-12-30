import { ArrowLeft, ChevronRight, Hand } from "lucide-react";
import type { ReactNode, Ref } from "react";

import { portraitOf, usePortraitUrl } from "@/features/images/portrait-model";
import { displayName } from "@/features/sessions/session-model";
import { rosterColour, rosterInitials } from "@/lib/table-live.js";
import type { ElementSummary, RosterEntry } from "@/lib/types";
import {
  useRosterYou,
  useTableRoster,
  useTableStore,
} from "@/stores/table-store";

import { KindIcon } from "./KindIcon";
import { usePhoneApp } from "./phone";
import { ICON_BUTTON, OVER_PICTURE, TITLE } from "./styles";

/** A page's picture, or the icon of its kind, as a rounded tile. */
export function Tile({
  element,
  size = 48,
  active = false,
  round = false,
}: {
  element: Pick<ElementSummary, "type"> & Record<string, unknown>;
  size?: number;
  active?: boolean;
  round?: boolean;
}) {
  const { source } = usePhoneApp();
  const url = usePortraitUrl(portraitOf(element), "player", source.readAsset);
  const box = {
    width: size,
    height: size,
    borderRadius: round ? "50%" : Math.round(size * 0.29),
  };
  if (url)
    return (
      <img
        src={url}
        alt=""
        draggable={false}
        style={box}
        className={`shrink-0 object-cover ${active ? "ring-2 ring-ember-500" : ""}`}
      />
    );
  return (
    <span
      aria-hidden
      style={box}
      className={`grid shrink-0 place-items-center ${
        active ? "bg-ember-500 text-ink-950" : "bg-ink-800 text-ink-200"
      }`}
    >
      <KindIcon kind={element.type} size={Math.round(size * 0.46)} />
    </span>
  );
}

/** Someone at the table: their initials on their colour. */
export function Face({
  person,
  size = 42,
  className = "",
}: {
  person: Pick<RosterEntry, "key" | "name">;
  size?: number;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      style={{
        width: size,
        height: size,
        background: rosterColour(person.key),
        fontSize: Math.round(size * 0.38),
      }}
      className={`grid shrink-0 place-items-center rounded-full leading-none font-medium text-white ${className}`}
    >
      {rosterInitials(person.name)}
    </span>
  );
}

/** One page in a list. */
export function PageRow({
  element,
  sub,
  end = <ChevronRight size={20} aria-hidden className="text-ink-300" />,
  onOpen,
}: {
  element: ElementSummary;
  sub?: ReactNode;
  end?: ReactNode;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-h-[68px] w-full items-center gap-3.5 py-1.5 text-left"
    >
      <Tile element={element} />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 font-medium text-ink-100">
          {displayName(element)}
        </span>
        {sub && (
          <span className="line-clamp-2 text-sm text-ink-300">{sub}</span>
        )}
      </span>
      {end}
    </button>
  );
}

export function NewDot() {
  return (
    <span
      role="img"
      aria-label="New"
      className="h-2.5 w-2.5 shrink-0 rounded-full bg-ember-500"
    />
  );
}

export function Mark({ children }: { children: string }) {
  return (
    <span className="shrink-0 rounded-xl bg-ember-500/20 px-2.5 text-[13px] leading-6 font-medium text-ember-200">
      {children}
    </span>
  );
}

/** A count on top of an icon. */
export function Badge({
  count,
  className = "",
}: {
  count: number;
  className?: string;
}) {
  if (count <= 0) return null;
  return (
    <span
      aria-hidden
      className={`h-[18px] min-w-[18px] rounded-full bg-ember-500 px-1 text-center text-xs leading-[18px] font-bold text-ink-950 ${className}`}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

/** Pause, for a header that has room for nothing more. */
export function PauseIcon({ className = "" }: { className?: string }) {
  const { safety } = usePhoneApp();
  if (!safety?.pausable) return null;
  return (
    <button
      type="button"
      onClick={safety.press}
      aria-label={safety.paused ? "Paused. Read the message" : "Pause the game"}
      className={`${ICON_BUTTON} ${safety.paused ? "text-ember-300" : ""} ${className}`}
    >
      <Hand size={23} />
    </button>
  );
}

/** Pause, then who is at the table: all there is beside a title. */
export function Tools({ over = false }: { over?: boolean }) {
  const { safety, presence, openTable } = usePhoneApp();
  const roster = useTableRoster();
  const you = useRosterYou();
  const turns = useTableStore((s) => s.gamesTurns);
  const others = roster.filter((person) => person.key !== you);
  const faces = (others.length ? others : roster).slice(0, 2);
  const waiting = presence.total + turns;
  const label = [
    `At the table: ${roster.length} ${roster.length === 1 ? "person" : "people"}`,
    presence.total > 0 &&
      `${presence.total} unread ${presence.total === 1 ? "message" : "messages"}`,
    turns > 0 &&
      `${turns} ${turns === 1 ? "game" : "games"} waiting for your move`,
  ].filter(Boolean);
  return (
    <>
      {safety?.pausable && (
        <button
          type="button"
          onClick={safety.press}
          aria-label={safety.paused ? "Paused" : "Pause"}
          className="flex h-12 min-w-12 shrink-0 items-center justify-center"
        >
          <span
            className={`flex h-10 items-center gap-1.5 rounded-[20px] pr-3.5 pl-[11px] text-sm font-medium ${
              safety.paused
                ? "bg-ember-500 text-ink-950"
                : over
                  ? OVER_PICTURE
                  : "bg-ink-800 text-ink-100"
            }`}
          >
            <Hand size={18} aria-hidden />
            <span className="phone-wide">
              {safety.paused ? "Paused" : "Pause"}
            </span>
          </span>
        </button>
      )}
      <button
        type="button"
        onClick={openTable}
        aria-label={label.join(", ")}
        className="phone-wide relative flex h-12 w-14 shrink-0 items-center justify-center"
      >
        {faces.map((person, i) => (
          <Face
            key={person.key}
            person={person}
            size={30}
            className={`ring-2 ${over ? "ring-[#0e0f13]" : "ring-ink-950"} ${i > 0 ? "-ml-2.5" : ""}`}
          />
        ))}
        <Badge count={waiting} className="absolute top-[3px] right-0" />
      </button>
    </>
  );
}

/** The top of a tab: its name, Pause and the table. */
export function TabHeader({
  title,
  eyebrow,
  children,
}: {
  title: string;
  eyebrow?: string;
  children?: ReactNode;
}) {
  return (
    <header className="flex shrink-0 items-center gap-1 pt-[var(--phone-top)] pr-3 pb-2 pl-5">
      <div className="min-w-0 flex-1">
        <h1 className={TITLE}>{title}</h1>
        {eyebrow && <p className="mt-0.5 text-sm text-ink-300">{eyebrow}</p>}
      </div>
      {children}
      <Tools />
    </header>
  );
}

/** The top of a screen that lies over the tabs. */
export function OverHeader({
  title,
  sub,
  focus,
  children = <Tools />,
}: {
  title: string;
  sub?: string;
  focus?: Ref<HTMLHeadingElement>;
  children?: ReactNode;
}) {
  const { back } = usePhoneApp();
  return (
    <header className="flex shrink-0 items-center gap-1 pt-[var(--phone-top)] pr-3 pb-2 pl-2">
      <button
        type="button"
        aria-label="Back"
        onClick={back}
        className={ICON_BUTTON}
      >
        <ArrowLeft size={24} />
      </button>
      <div className="min-w-0 flex-1">
        <h1
          ref={focus}
          tabIndex={-1}
          className="m-0 text-lg leading-tight font-bold [overflow-wrap:anywhere]"
        >
          {title}
        </h1>
        {sub && <p className="text-sm text-ink-300">{sub}</p>}
      </div>
      {children}
    </header>
  );
}

/** A switch with what it does beside it. */
export function SwitchRow({
  label,
  hint,
  on,
  disabled,
  onChange,
  className = "",
}: {
  label: string;
  hint?: string;
  on: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={`flex min-h-16 w-full items-center gap-3.5 text-left disabled:opacity-60 ${className}`}
    >
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{label}</span>
        {hint && <span className="block text-sm text-ink-300">{hint}</span>}
      </span>
      <span
        aria-hidden
        className={`relative h-8 w-[52px] shrink-0 rounded-2xl transition-colors ${on ? "bg-ember-500" : "bg-ink-600"}`}
      >
        <span
          className={`absolute top-1 h-6 w-6 rounded-full transition-[left] ${
            on ? "left-6 bg-ink-950" : "left-1 bg-ink-100"
          }`}
        />
      </span>
    </button>
  );
}
