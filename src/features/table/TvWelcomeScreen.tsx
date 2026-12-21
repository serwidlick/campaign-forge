import { getVersion } from "@tauri-apps/api/app";
import { ArrowLeft, ArrowRight, Keyboard, Monitor, User } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import appIcon from "@/assets/icon.png";
import { useTableStore } from "@/stores/table-store";

import { PlayerWelcomeScreen } from "./PlayerWelcomeScreen";
import type { ScreenTable } from "./ScreenLobby";

const ACTION =
  "inline-flex min-h-11 items-center gap-2 rounded-lg border border-ink-700 bg-ink-850 px-4 text-sm font-medium text-ink-100 disabled:opacity-50";

/**
 * Back on the remote (Escape on a keyboard) while a screen below the TV's
 * first one is open. Without a listener, Android's Back leaves the app,
 * which is right for the first screen only.
 */
function useRemoteBack(onBack: () => void) {
  const back = useEffectEvent(onBack);
  useEffect(() => {
    const display = window.campaignForgeDisplay;
    function key(event: KeyboardEvent) {
      if (event.key !== "Escape" && event.key !== "BrowserBack") return;
      event.preventDefault();
      back();
    }
    window.addEventListener("keydown", key);
    if (display) {
      display.onmessage = () => back();
      display.postMessage("lobby");
    }
    return () => {
      window.removeEventListener("keydown", key);
      if (display) {
        display.onmessage = null;
        display.postMessage("exit");
      }
    };
  }, []);
}

/**
 * The first screen on a TV. A TV at a game table is nearly always the
 * shared display, so the tables on the network are the whole screen and
 * picking one goes straight to pairing it as the table's screen: one press
 * of select, then the room code. Typing an address and sitting down as a
 * player are still there, a step away.
 */
export function TvWelcomeScreen({
  onShowTable,
  onEnterAddress,
}: {
  /** Use this TV as the screen of a table found on the network. */
  onShowTable: (table: ScreenTable) => void;
  /** The screen lobby, which takes a typed address. */
  onEnterAddress: () => void;
}) {
  const rooms = useTableStore((s) => s.found);
  const listenForRooms = useTableStore((s) => s.listenForRooms);
  const [asPlayer, setAsPlayer] = useState(false);
  const [version, setVersion] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const address = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    getVersion()
      .then(setVersion)
      .catch(() => setVersion(null));
  }, []);
  useEffect(() => {
    if (asPlayer) return;
    return listenForRooms();
  }, [asPlayer, listenForRooms]);

  // Select should do the likely thing without any arrows first: the first
  // table once one turns up, the address until then. Focus the user has
  // already moved somewhere else stays where they put it.
  const ready = rooms.some((room) => room.addresses.length > 0);
  useEffect(() => {
    if (asPlayer) return;
    const active = document.activeElement;
    if (active !== document.body && active !== address.current) return;
    (
      list.current?.querySelector<HTMLElement>("button:enabled") ??
      address.current
    )?.focus();
  }, [asPlayer, ready]);

  // A table that stops hosting takes its row away, and one that loses its
  // address has its row switched off. If focus was on it, select would do
  // nothing until an arrow was pressed: move to the row now in its place,
  // else the last one, else the address.
  const held = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (asPlayer || held.current === null) return;
    const active = document.activeElement;
    if (active !== document.body && !active?.matches("button:disabled")) return;
    const rows = Array.from(
      list.current?.querySelectorAll<HTMLElement>("button:enabled") ?? [],
    );
    (rows[Math.min(held.current, rows.length - 1)] ?? address.current)?.focus();
  }, [asPlayer, rooms]);

  if (asPlayer) return <TvPlayerJoin onBack={() => setAsPlayer(false)} />;

  return (
    <div className="flex h-full flex-col gap-4 bg-ink-950 text-ink-100">
      <header className="flex items-center gap-3">
        <img src={appIcon} alt="" className="size-11" />
        <div className="min-w-0 flex-1">
          <h1 className="font-serif text-2xl font-semibold">
            Show a table on this TV
          </h1>
          <p className="text-sm text-ink-300">
            Choose your GM’s table. They read out a room code to pair this
            screen, then send it the scene, the map and the sound.
          </p>
        </div>
      </header>

      <section
        aria-labelledby="tv-tables-title"
        className="flex min-h-0 flex-1 flex-col gap-2"
      >
        <h2
          id="tv-tables-title"
          className="flex items-center gap-2 text-xs font-semibold tracking-[0.12em] text-ink-400 uppercase"
        >
          <span className="relative flex size-2" aria-hidden>
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-ember-400 opacity-60 motion-reduce:hidden" />
            <span className="relative inline-flex size-2 rounded-full bg-ember-400" />
          </span>
          Tables on this network
        </h2>
        {rooms.length ? (
          <ul
            ref={list}
            aria-live="polite"
            className="-m-1 flex min-h-0 flex-col gap-2 overflow-y-auto p-1"
          >
            {rooms.map(
              ({ id, name, system, addresses: [host], endpoints }, row) => (
                <li key={id}>
                  <button
                    type="button"
                    disabled={!host}
                    onFocus={() => (held.current = row)}
                    onClick={() =>
                      host && onShowTable({ address: host, endpoints, name })
                    }
                    className="flex w-full items-center gap-4 rounded-xl border border-ink-700 bg-ink-900 px-5 py-3 text-left focus:border-ember-400 focus:bg-ink-850 disabled:opacity-50"
                  >
                    <Monitor
                      aria-hidden
                      className="size-6 shrink-0 text-ember-400"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-lg font-semibold">
                        {name}
                      </span>
                      <span className="block truncate text-sm text-ink-300">
                        {system ? `${system} · ` : ""}
                        {host ?? "Finding its address…"}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2 text-sm font-medium text-ember-300">
                      Show here <ArrowRight aria-hidden className="size-5" />
                    </span>
                  </button>
                </li>
              ),
            )}
          </ul>
        ) : (
          <p className="rounded-xl border border-dashed border-ink-700 px-5 py-6 text-base text-ink-300">
            Looking for a table… When the GM hosts on this network, their table
            appears here. If it does not, enter the address shown on the GM’s
            screen.
          </p>
        )}
      </section>

      <footer className="flex flex-wrap items-center gap-3">
        <button
          ref={address}
          type="button"
          data-tv-start
          onFocus={() => (held.current = null)}
          onClick={onEnterAddress}
          className={ACTION}
        >
          <Keyboard aria-hidden className="size-4" /> Enter address
        </button>
        <button
          type="button"
          onFocus={() => (held.current = null)}
          onClick={() => setAsPlayer(true)}
          className={ACTION}
        >
          <User aria-hidden className="size-4" /> Join as a player
        </button>
        <span className="ml-auto text-xs text-ink-500">
          Campaign Forge {version ?? ""}
        </span>
      </footer>
    </div>
  );
}

/** The phone's join screen, for the rare player whose device is a TV. */
function TvPlayerJoin({ onBack }: { onBack: () => void }) {
  useRemoteBack(onBack);
  return (
    <div className="flex h-full flex-col bg-ink-950">
      <button
        type="button"
        autoFocus
        onClick={onBack}
        className={`${ACTION} mb-2 self-start`}
      >
        <ArrowLeft aria-hidden className="size-4" /> Back
      </button>
      <div className="min-h-0 flex-1">
        <PlayerWelcomeScreen onJoinScreen={onBack} />
      </div>
    </div>
  );
}
