import { Check, Settings } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { canKeepScreenOn, useKeepScreenOn } from "./seat-awake";
import { useRemoteBack } from "./use-remote-back";

/** The player's own settings for the device in their hand. Only the Android
 *  app has any. */
export function DeviceSettings() {
  return canKeepScreenOn() ? <DeviceMenu /> : null;
}

/** Back on the phone or the remote, and Escape. Mounted with the open menu,
 *  since the screen that appeared last goes first: the page around the gear
 *  would otherwise take it. */
function MenuBack({ onBack }: { onBack: () => void }) {
  useRemoteBack(onBack);
  return null;
}

function DeviceMenu() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const on = useKeepScreenOn((s) => s.on);
  const set = useKeepScreenOn((s) => s.set);

  useEffect(() => {
    if (!open) return;
    function outside(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  return (
    <div ref={root} className="relative inline-block">
      <button
        ref={button}
        type="button"
        onClick={() => setOpen(!open)}
        aria-label="Settings for this device"
        aria-expanded={open}
        aria-controls={id}
        className={`rounded-md p-1 transition-colors ${
          open
            ? "bg-ink-700/60 text-ink-100"
            : "text-ink-400 hover:bg-ink-800 hover:text-ink-200"
        }`}
      >
        <Settings size={14} aria-hidden />
      </button>
      {open && (
        <div
          id={id}
          className="absolute top-full right-0 z-50 mt-1 w-64 rounded-lg border border-ink-700 bg-ink-850 p-1 shadow-xl shadow-ink-950/60"
        >
          <MenuBack
            onBack={() => {
              setOpen(false);
              button.current?.focus();
            }}
          />
          {/* A button, not a checkbox: a TV remote's OK sends Enter. */}
          <button
            type="button"
            role="switch"
            aria-checked={on}
            onClick={() => set(!on)}
            className="flex w-full items-start gap-2 rounded-md p-2 text-left text-sm text-ink-100 hover:bg-ink-800"
          >
            <span
              aria-hidden
              className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                on
                  ? "border-ember-400 bg-ember-400 text-ink-950"
                  : "border-ink-500"
              }`}
            >
              {on && <Check size={12} />}
            </span>
            <span className="min-w-0 flex-1">
              Keep the screen on at the table
              <span className="mt-0.5 block text-xs text-ink-400">
                Uses more battery. Otherwise your phone sleeps as usual, and
                can’t show you anything until you wake it.
              </span>
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
