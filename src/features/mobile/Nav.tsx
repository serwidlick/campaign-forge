import { BookOpen, House, Map as MapIcon, PenLine, User } from "lucide-react";

import { usePhoneApp, type Tab } from "./phone";
import { Badge } from "./ui";

const TABS = [
  ["home", "Home", House],
  ["character", "Character", User],
  ["map", "Map", MapIcon],
  ["known", "Known", BookOpen],
  ["notes", "Notes", PenLine],
] as const satisfies readonly (readonly [Tab, string, typeof House])[];

/** The five places, under the thumb. */
export function Nav({ tab }: { tab: Tab }) {
  const { unread, go } = usePhoneApp();
  return (
    <nav
      aria-label="Main"
      className="relative grid shrink-0 grid-cols-5 bg-ink-900 px-1.5 pt-2.5 pb-[var(--phone-bottom)]"
    >
      {TABS.map(([id, label, Icon]) => {
        const on = id === tab;
        const count = id === "known" ? unread.length : 0;
        return (
          <button
            key={id}
            type="button"
            aria-current={on ? "page" : undefined}
            onClick={() => go(id)}
            className={`flex min-h-[52px] flex-col items-center gap-1 text-xs ${
              on ? "font-bold text-ink-100" : "font-medium text-ink-300"
            }`}
          >
            <span
              className={`relative grid h-8 w-[60px] place-items-center rounded-2xl ${
                on ? "bg-ember-500/20 text-ember-300" : ""
              }`}
            >
              <Icon size={23} aria-hidden />
              <Badge count={count} className="absolute top-0 right-2" />
            </span>
            {label}
            {count > 0 && <span className="sr-only">, {count} new</span>}
          </button>
        );
      })}
    </nav>
  );
}
