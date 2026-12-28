import { getCurrentWindow } from "@tauri-apps/api/window";
import { ArrowLeft, LogOut, Maximize2, Minimize2 } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { Button } from "@/components/Button";
import { isMobile, isTv } from "@/lib/platform";
import markup from "../../../src-tauri/web/screen.html?raw";
import { startScreen, type ScreenView } from "../../../src-tauri/web/screen.js";
import { ScreenLobby, type ScreenTable } from "./ScreenLobby";
import { screenTransport } from "./screen-transport";

export function InstalledScreen({
  table,
  onExit,
}: {
  /** A table chosen before coming here (the TV’s first screen): there is no
   *  lobby to go back to, so Back leaves screen mode. */
  table?: ScreenTable;
  onExit: () => void;
}) {
  const [host, setHost] = useState(table);
  const leave = () => (table ? onExit() : setHost(undefined));
  const back = useEffectEvent(() => (host ? leave() : onExit()));

  // Keep a single Back handler while navigating between the lobby and TV.
  useEffect(() => {
    const display = window.campaignForgeDisplay;
    if (!display) return;
    display.onmessage = () => back();
    return () => {
      display.onmessage = null;
      display.postMessage("exit");
    };
  }, []);

  useEffect(() => {
    if (!host) window.campaignForgeDisplay?.postMessage("lobby");
  }, [host]);
  return host ? (
    <Display host={host} onBack={leave} onExit={onExit} />
  ) : (
    <ScreenLobby onSelect={setHost} onExit={onExit} />
  );
}

// The TV sizes in src/index.css stop at the frame: its document is the
// receiver page, with its own styles. On a TV, give its pairing and waiting
// pages the same ten-foot type, safe margin and focus ring. Only while they
// show: what the GM presents keeps the sizes the GM previewed.
const TV_STYLE = `
  :root[data-tv] { font-size: clamp(18px, 2vw, 40px); }
  :root[data-tv] main { padding: 5vh 5vw; }
  :root[data-tv] :focus { outline: 0.2rem solid var(--gold); outline-offset: 0.2rem; }
`;

function controls(doc: Document) {
  return Array.from(doc.querySelectorAll<HTMLElement>("input,button")).filter(
    (item) => item.getClientRects().length,
  );
}

function Display({
  host,
  onBack,
  onExit,
}: {
  host: ScreenTable;
  onBack: () => void;
  onExit: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const [screen, setScreen] = useState<ScreenView>("join");
  const [awake, setAwake] = useState(false);
  const stop = useRef<() => void>(undefined);
  // Choosing the table asks the GM once. After that, somebody presses Join.
  const asked = useRef(false);
  const presenting = screen === "picture" || screen === "display";

  // Stay immersive at the code form, but only keep a joining or paired TV awake.
  const mode = screen === "join" ? "pairing" : "display";
  useEffect(() => {
    window.campaignForgeDisplay?.postMessage(mode);
  }, [mode]);

  // Only the bundled markup goes into this frame. The GM supplies data and
  // approved pixels, never the page or script running in the installed app.
  function attach() {
    const view = frame.current?.contentWindow;
    if (!view || !view.document.getElementById("code")) return;
    const doc = view.document;
    stop.current?.();
    if (isTv) {
      const style = doc.createElement("style");
      style.textContent = TV_STYLE;
      doc.head.append(style);
      doc.documentElement.toggleAttribute("data-tv", !presenting);
    }
    const ask = !asked.current;
    asked.current = true;
    const dispose = startScreen(view, screenTransport(host), setScreen, ask);
    let timer: number;
    function wake() {
      setAwake(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setAwake(false), 3000);
    }
    function navigate(event: KeyboardEvent) {
      if (event.key === "Escape" || event.key === "BrowserBack") {
        event.preventDefault();
        onBack();
        return;
      }
      if (event.key !== "Enter" && !event.key.startsWith("Arrow")) return;
      const inputs = controls(doc);
      if (!inputs.length) {
        event.preventDefault();
        wake();
        toolbar.current?.querySelector("button")?.focus();
      } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        const index = inputs.indexOf(doc.activeElement as HTMLElement);
        const next = inputs[index + (event.key === "ArrowDown" ? 1 : -1)];
        (next ?? toolbar.current?.querySelector("button"))?.focus();
      }
    }
    view.addEventListener("pointermove", wake);
    view.addEventListener("pointerdown", wake);
    view.addEventListener("keydown", navigate);
    stop.current = () => {
      window.clearTimeout(timer);
      view.removeEventListener("pointermove", wake);
      view.removeEventListener("pointerdown", wake);
      view.removeEventListener("keydown", navigate);
      dispose();
    };
  }

  useLayoutEffect(() => {
    return () => stop.current?.();
  }, []);

  useEffect(() => {
    if (presenting) frame.current?.contentWindow?.focus();
    if (isTv)
      frame.current?.contentDocument?.documentElement.toggleAttribute(
        "data-tv",
        !presenting,
      );
  }, [presenting]);

  return (
    <main className="relative h-full bg-black">
      <iframe
        ref={frame}
        srcDoc={markup}
        className="block h-full w-full border-0"
        title="Campaign Forge screen"
        onLoad={attach}
      />
      <div
        ref={toolbar}
        role="group"
        aria-label="Screen controls"
        onKeyDown={(event) => {
          if (event.key === "Escape") onBack();
          if (event.key === "ArrowDown") {
            event.preventDefault();
            const view = frame.current?.contentWindow;
            if (view) (controls(view.document)[0] ?? view).focus();
          }
          if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
            const button = event.target as HTMLButtonElement;
            const next =
              event.key === "ArrowRight"
                ? button.nextElementSibling
                : button.previousElementSibling;
            if (next instanceof HTMLButtonElement) next.focus();
          }
        }}
        className={`absolute inset-x-0 top-[env(safe-area-inset-top)] flex flex-wrap items-center justify-end gap-1 bg-linear-to-b from-black/90 to-transparent p-3 pb-6 transition-opacity focus-within:pointer-events-auto focus-within:opacity-100 [&>button]:min-h-9 [&>button]:text-white [&>button:hover]:bg-white/15 ${isTv ? "px-[5vw] pt-[5vh]" : ""} ${presenting && !awake ? "pointer-events-none opacity-0" : ""}`}
      >
        {!presenting && (
          <Button
            size="sm"
            variant="ghost"
            onClick={onBack}
            className="mr-auto max-w-[50%]"
          >
            <ArrowLeft size={16} aria-hidden className="shrink-0" />
            <span className="truncate">{host.name || host.address}</span>
          </Button>
        )}
        {!isMobile && (
          <FullscreenButton
            onToggle={() => frame.current?.contentWindow?.focus()}
          />
        )}
        <Button size="sm" variant="ghost" onClick={onExit}>
          <LogOut size={16} aria-hidden /> Leave screen
        </Button>
      </div>
    </main>
  );
}

/** Restore the desktop window only if the display changed its original mode. */
function FullscreenButton({ onToggle }: { onToggle: () => void }) {
  const [full, setFull] = useState<boolean>();
  const restore = useRef<boolean>(undefined);

  useEffect(() => {
    const app = getCurrentWindow();
    void app
      .isFullscreen()
      .then(setFull)
      .catch(() => {});
    return () => {
      if (restore.current !== undefined)
        void app.setFullscreen(restore.current).catch(() => {});
    };
  }, []);

  if (full === undefined) return null;
  async function toggle(current: boolean) {
    restore.current ??= current;
    const next = !current;
    try {
      await getCurrentWindow().setFullscreen(next);
      if (restore.current === next) restore.current = undefined;
      setFull(next);
      onToggle();
    } catch {
      setFull(undefined);
    }
  }

  const Icon = full ? Minimize2 : Maximize2;
  return (
    <Button size="sm" variant="ghost" onClick={() => void toggle(full)}>
      <Icon size={16} aria-hidden />
      {full ? "Exit full screen" : "Full screen"}
    </Button>
  );
}
