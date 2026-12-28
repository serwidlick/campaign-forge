import { ArrowLeft, ArrowRight, Monitor } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";

import { Button } from "@/components/Button";
import { useTableStore } from "@/stores/table-store";
import { useReadyTables } from "./use-ready-tables";

export type ScreenTable = {
  address: string;
  endpoints?: string[];
  name?: string;
};

// Accept either the table address or the screen link shown by the GM.
function screenOrigin(value: string) {
  const address = value.trim();
  const host = /^(?:https?:\/\/)?([a-z0-9.:[\]-]+)(?:\/screen)?\/?$/i.exec(
    address,
  )?.[1];
  if (!host || /^\d+$/.test(host)) return null;
  try {
    const url = new URL(
      address.includes("://") ? address : "http://" + address,
    );
    return url.port === "0" ? null : url.origin;
  } catch {
    return null;
  }
}

const focus =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ember-400";

/** Choose the host only. Joining and the room code belong to the TV receiver. */
export function ScreenLobby({
  onSelect,
  onExit,
}: {
  onSelect: (table: ScreenTable) => void;
  onExit: () => void;
}) {
  const rooms = useTableStore((s) => s.found);
  const listenForRooms = useTableStore((s) => s.listenForRooms);
  const ready = useReadyTables(rooms);
  const [invalid, setInvalid] = useState(false);
  const lobby = useRef<HTMLElement>(null);
  useEffect(() => listenForRooms(), [listenForRooms]);
  useLayoutEffect(() => {
    // A departing table can remove the focused row. Keep the D-pad in the lobby.
    if (document.activeElement === document.body)
      lobby.current?.querySelector("button")?.focus();
  }, [rooms]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const address = screenOrigin(
      String(new FormData(event.currentTarget).get("address") ?? ""),
    );
    if (!address) return setInvalid(true);
    onSelect({ address });
  }

  function navigate(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape") return onExit();
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    // Keep a TV remote usable in WebViews without directional navigation.
    const controls = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(
        "button:enabled, input",
      ),
    );
    const index = controls.indexOf(event.target as HTMLElement);
    const next = controls[index + (event.key === "ArrowDown" ? 1 : -1)];
    if (!next) return;
    event.preventDefault();
    next.focus();
  }

  return (
    <main
      ref={lobby}
      className="mobile-safe-area h-full overflow-y-auto bg-ink-950 text-ink-100"
      onKeyDown={navigate}
    >
      <div className="mx-auto flex min-h-full w-full max-w-lg flex-col justify-center gap-3 px-5 py-8">
        <Button
          autoFocus
          variant="ghost"
          onClick={onExit}
          className={`min-h-10 self-start ${focus}`}
        >
          <ArrowLeft size={16} aria-hidden /> Back
        </Button>
        <section className="space-y-5 rounded-xl border border-ink-800 bg-ink-900 p-5 sm:p-7">
          <header className="space-y-2">
            <h1 className="flex items-center gap-3 font-serif text-2xl font-semibold">
              <Monitor size={22} aria-hidden className="text-ember-400" />
              Join as screen
            </h1>
            <p className="text-sm text-ink-300">
              Choose your GM’s table. The GM then allows this display.
            </p>
          </header>
          <div aria-live="polite">
            {rooms.length ? (
              <ul aria-label="Tables on this network" className="space-y-2">
                {rooms.map(({ id, name, addresses: [address], endpoints }) => (
                  <li key={id}>
                    <button
                      type="button"
                      disabled={!address}
                      onClick={() =>
                        address && onSelect({ address, endpoints, name })
                      }
                      className={`flex w-full items-center gap-3 rounded-lg border border-ink-700 bg-ink-850 px-4 py-3 text-left hover:border-ember-400 disabled:opacity-50 ${focus}`}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">
                          {name}
                        </span>
                        <span className="block truncate text-sm text-ink-300">
                          {ready.has(id) ? (
                            <span className="font-medium text-ember-300">
                              Ready to connect a screen
                            </span>
                          ) : (
                            (address ?? "Finding address…")
                          )}
                        </span>
                      </span>
                      {ready.has(id) && (
                        <span className="text-sm font-medium text-ember-300">
                          Join
                        </span>
                      )}
                      <ArrowRight
                        size={18}
                        aria-hidden
                        className="text-ember-400"
                      />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-ink-400">
                Looking for tables on this network… Yours appears when the GM
                chooses Connect a screen. If it does not, enter their address
                below.
              </p>
            )}
          </div>
          <form
            onSubmit={submit}
            className="space-y-2 border-t border-ink-800 pt-4"
          >
            <label htmlFor="screen-address" className="text-sm font-medium">
              GM’s address
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                id="screen-address"
                name="address"
                inputMode="url"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                required
                placeholder="forge.local/screen"
                aria-invalid={invalid}
                aria-describedby={invalid ? "screen-address-error" : undefined}
                onChange={() => setInvalid(false)}
                className={`min-h-11 min-w-0 flex-[1_1_12rem] rounded-md border border-ink-700 bg-ink-950 px-3 py-2 text-sm placeholder:text-ink-400 ${focus}`}
              />
              <Button type="submit" className={`min-h-11 ${focus}`}>
                Continue <ArrowRight size={16} aria-hidden />
              </Button>
            </div>
            {invalid && (
              <p
                id="screen-address-error"
                role="alert"
                className="text-sm text-red-300"
              >
                Enter the table address or screen link shown by the GM.
              </p>
            )}
          </form>
        </section>
      </div>
    </main>
  );
}
