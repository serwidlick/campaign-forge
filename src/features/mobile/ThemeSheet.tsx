import { THEMES } from "@/lib/theme";
import { useThemeStore } from "@/stores/theme-store";

import { Sheet } from "./Sheet";

/** The default theme is the page's own, so nothing sets it on a part of it. */
const EMBER = {
  "--color-ink-950": "#0e0f13",
  "--color-ember-500": "#d9833b",
} as React.CSSProperties;

export function ThemeSheet({ onClose }: { onClose: () => void }) {
  const theme = useThemeStore((s) => s.theme);
  const setTheme = useThemeStore((s) => s.setTheme);
  return (
    <Sheet title="Theme" onClose={onClose}>
      {() => (
        <div className="flex flex-col gap-1">
          {THEMES.map((t) => {
            const on = t.id === theme;
            return (
              <button
                key={t.id}
                type="button"
                aria-pressed={on}
                onClick={() => setTheme(t.id)}
                className={`flex min-h-16 items-center gap-3.5 rounded-[20px] px-3 text-left ${on ? "bg-ink-700" : ""}`}
              >
                {/* Its own colours, whichever theme is on. */}
                <span
                  aria-hidden
                  data-theme={t.id}
                  style={t.id === "ember" ? EMBER : undefined}
                  className="grid h-10 w-10 shrink-0 place-items-center rounded-full border-2 border-ink-600 bg-ink-950"
                >
                  <span className="h-4 w-4 rounded-full bg-ember-500" />
                </span>
                <span className="min-w-0">
                  <span className="block font-medium">{t.label}</span>
                  <span className="block text-sm text-ink-300">
                    {t.description}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </Sheet>
  );
}
