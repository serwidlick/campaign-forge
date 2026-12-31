import {
  BookOpen,
  Home,
  Lightbulb,
  Map as MapIcon,
  PenLine,
  Scroll,
  User,
} from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";

import { PLAYER_VIEWS, tabForView, type PlayerView } from "./player-views";

const ICONS: Record<PlayerView, typeof Home> = {
  home: Home,
  character: User,
  map: MapIcon,
  story: Scroll,
  lore: BookOpen,
  notes: PenLine,
  theories: Lightbulb,
};

/** A dot for a page this device has not opened, read out as "New". */
export function NewDot() {
  return (
    <span className="shrink-0">
      <span aria-hidden className="block h-2 w-2 rounded-full bg-ember-500" />
      <span className="sr-only">New</span>
    </span>
  );
}

/** Beside a page that changed since this device opened it. */
export function UpdatedMark() {
  return <span className="shrink-0 text-[11px] text-ember-300">Updated</span>;
}

/** How many pages are new, as a pill beside their area. */
function NewCount({
  count,
  className = "",
}: {
  count: number;
  className?: string;
}) {
  return (
    <span
      className={`min-w-[18px] rounded-full bg-ember-500 px-1.5 text-center text-[11px] font-semibold leading-[18px] text-ink-950 ${className}`}
    >
      {count}
      <span className="sr-only"> new</span>
    </span>
  );
}

/**
 * The player's areas down the left of a wide window: labelled, since
 * players visit rarely and should not have to learn icons. The campaign
 * sits at the top, the table status and the way out at the bottom.
 */
export function PlayerRail({
  view,
  counts,
  unread,
  theories,
  title,
  subtitle,
  status,
  onView,
  children,
}: {
  view: PlayerView;
  /** A short figure beside a view: HP for the character, how many notes. */
  counts: Partial<Record<PlayerView, string>>;
  /** New pages, counted beside "What do we know?" in place of its figure. */
  unread: number;
  /** The GM has the theory board on for players. */
  theories: boolean;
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
      // Above the keyboard of a tablet held sideways there is no room for all
      // of it. Not with the theme menu inside: that opens past the rail and
      // would be cut off.
      className={`relative flex w-[216px] shrink-0 flex-col gap-0.5 border-r border-ink-800 bg-ink-900 px-2 py-3 ${children ? "" : "overflow-y-auto"}`}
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
      {PLAYER_VIEWS.filter((v) => theories || v.id !== "theories").map((v) => {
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
            {v.id === "lore" && unread > 0 ? (
              <NewCount count={unread} />
            ) : (
              counts[v.id] && (
                <span
                  className={`text-[11px] ${active ? "text-ember-300" : "text-ink-500"}`}
                >
                  {counts[v.id]}
                </span>
              )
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

/** How much of the window's bottom the tabs and what is below them take: the
 *  roster bubbles float over the page and stay above that. */
const TABS_INSET = "--table-presence-inset-bottom";

/** The phone's tab bar: the five areas that fit, Story folded into Known. */
export function PlayerTabs({
  view,
  unread,
  onView,
}: {
  view: PlayerView;
  /** New pages, counted on the Known tab. */
  unread: number;
  onView: (view: PlayerView) => void;
}) {
  const current = tabForView(view);
  const bar = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const node = bar.current;
    if (!node) return;
    const root = document.documentElement;
    const measure = () => {
      // Without a height the tabs are away, for the keyboard.
      const taken = node.offsetHeight
        ? root.clientHeight - node.getBoundingClientRect().top
        : 0;
      root.style.setProperty(TABS_INSET, Math.ceil(Math.max(0, taken)) + "px");
    };
    // At once, or the bubbles would jump off the tabs a moment later.
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(node);
    // The bar keeps its size but moves when the screen above it grows shorter.
    if (node.parentElement) resized.observe(node.parentElement);
    return () => {
      resized.disconnect();
      root.style.removeProperty(TABS_INSET);
    };
  }, []);

  return (
    <nav
      ref={bar}
      aria-label="Player areas"
      className="grid shrink-0 grid-cols-5 [html[data-keyboard]_&]:hidden border-t border-ink-800 bg-ink-900 px-1 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))]"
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
            className={`relative flex h-12 flex-col items-center justify-center gap-0.5 rounded-lg text-[10px] font-medium ${
              active ? "text-ember-300" : "text-ink-400"
            }`}
          >
            <Icon size={19} />
            <span>{v.short ?? v.label}</span>
            {v.id === "lore" && unread > 0 && (
              <NewCount
                count={unread}
                className="absolute top-0.5 left-[calc(50%+4px)]"
              />
            )}
          </button>
        );
      })}
    </nav>
  );
}
