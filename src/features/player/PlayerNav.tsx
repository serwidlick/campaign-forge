import {
  BookOpen,
  Home,
  Map as MapIcon,
  PenLine,
  Scroll,
  User,
} from "lucide-react";
import type { ReactNode } from "react";

import { PLAYER_VIEWS, tabForView, type PlayerView } from "./player-views";

const ICONS: Record<PlayerView, typeof Home> = {
  home: Home,
  character: User,
  map: MapIcon,
  story: Scroll,
  lore: BookOpen,
  notes: PenLine,
};

/**
 * The player's areas down the left of a wide window: labelled, since
 * players visit rarely and should not have to learn icons. The campaign
 * sits at the top, the table status and the way out at the bottom.
 */
export function PlayerRail({
  view,
  counts,
  title,
  subtitle,
  status,
  onView,
  children,
}: {
  view: PlayerView;
  /** A short figure beside a view: HP for the character, a count for Lore. */
  counts: Partial<Record<PlayerView, string>>;
  title: string;
  subtitle?: string;
  /** "At the table as Priya", when sitting at one. */
  status?: ReactNode;
  onView: (view: PlayerView) => void;
  /** Theme and exit controls, when the banner does not carry them. */
  children?: ReactNode;
}) {
  return (
    <nav
      aria-label="Player areas"
      className="flex w-[216px] shrink-0 flex-col gap-0.5 border-r border-ink-800 bg-ink-900 px-2 py-3"
    >
      <header className="px-2 pt-1 pb-3">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">
          Player view
        </div>
        <h1 className="mt-0.5 truncate font-serif text-lg font-semibold">
          {title}
        </h1>
        {subtitle && (
          <p className="truncate text-xs text-ink-400">{subtitle}</p>
        )}
      </header>
      {PLAYER_VIEWS.map((v) => {
        const Icon = ICONS[v.id];
        const active = v.id === view;
        return (
          <button
            key={v.id}
            type="button"
            aria-current={active ? "page" : undefined}
            onClick={() => onView(v.id)}
            className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm transition-colors ${
              active
                ? "bg-ink-700/60 font-medium text-ink-100"
                : "text-ink-300 hover:bg-ink-800"
            }`}
          >
            <Icon size={15} className={active ? "text-ember-300" : ""} />
            <span className="flex-1">{v.label}</span>
            {counts[v.id] && (
              <span
                className={`text-[11px] ${active ? "text-ember-300" : "text-ink-500"}`}
              >
                {counts[v.id]}
              </span>
            )}
          </button>
        );
      })}
      <span className="flex-1" />
      {status && (
        <div className="mx-0.5 rounded-md border border-ink-800 bg-ink-850 px-2.5 py-2 text-[11px] text-ink-400">
          {status}
        </div>
      )}
      {children && (
        <div className="mt-1.5 flex items-center gap-1 px-0.5">{children}</div>
      )}
    </nav>
  );
}

/** The phone's tab bar: the five areas that fit, Story folded into Lore. */
export function PlayerTabs({
  view,
  onView,
}: {
  view: PlayerView;
  onView: (view: PlayerView) => void;
}) {
  const current = tabForView(view);
  return (
    <nav
      aria-label="Player areas"
      className="grid shrink-0 grid-cols-5 border-t border-ink-800 bg-ink-900 px-1 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))]"
    >
      {PLAYER_VIEWS.filter((v) => v.tab).map((v) => {
        const Icon = ICONS[v.id];
        const active = v.id === current;
        return (
          <button
            key={v.id}
            type="button"
            aria-current={active ? "page" : undefined}
            onClick={() => onView(v.id)}
            className={`flex h-12 flex-col items-center justify-center gap-0.5 rounded-lg text-[10px] font-medium ${
              active ? "text-ember-300" : "text-ink-400"
            }`}
          >
            <Icon size={19} />
            {v.id === "character" ? "Character" : v.label}
          </button>
        );
      })}
    </nav>
  );
}
