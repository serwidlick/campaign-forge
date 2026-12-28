import {
  ChevronLeft,
  ChevronRight,
  Monitor,
  MonitorOff,
  Copy,
  PanelsTopLeft,
  Volume2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";

import { Button } from "@/components/Button";
import { makeScreenController } from "@/features/scenes/screen-context";
import type { HostStatus, ScreenStatus } from "@/lib/types";

import {
  displayLabel,
  pairingScreen,
  soundTestRunning,
  soundTestSelection,
} from "./screen-status";
import { ScreenTargets } from "./ScreenTargets";
import { NowPlaying } from "./NowPlaying";
import { tableAddresses } from "./table-address";
import { TableQr } from "./TableQr";
import { useFreshHostStatus } from "./use-host-status";

type Controller = ReturnType<typeof makeScreenController>;
type ScreenProps = {
  host: HostStatus;
  qrChoice: string | null;
  setQrChoice: (url: string) => void;
};

const field =
  "w-full rounded-md border border-ink-700 bg-ink-950 px-3 py-2 text-sm text-ink-100 focus:border-ember-400";

function screenName(status: ScreenStatus | null) {
  if (!status || status.target == null) return "Screen";
  return status.target === 0 ? "All screens" : `Screen ${status.target}`;
}

/** Keep screen status and emergency Blank available across the GM workspace. */
export function ScreenControls({
  open,
  setOpen,
  onOpenScenes,
  controller: shared,
  embedded = false,
  pairOnOpen = false,
  ...props
}: ScreenProps & {
  controller?: Controller;
  embedded?: boolean;
  pairOnOpen?: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** Opens Scenes through its guards; resolves false if one refuses. */
  onOpenScenes: () => Promise<boolean>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);
  const [local] = useState(() => shared ?? makeScreenController());
  const controller = shared ?? local;
  const {
    status,
    uncertain,
    busy,
    error,
    checkPreviousScreen,
    previousTargets,
  } = useStore(controller.state);
  useEffect(() => {
    const refresh = () => void controller.poll();
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      // A shared controller outlives the bar when the workspace changes.
      if (!shared) controller.invalidate();
      window.removeEventListener("focus", refresh);
    };
  }, [controller, shared]);

  // Keep polling for the first paint even when identical status replies no
  // longer trigger a render. Live edits return a receipt directly.
  const waitingForPaint =
    !busy &&
    !uncertain &&
    status?.screens?.some((screen) => screen.display === "sending");
  const checkingSound =
    open && !busy && !uncertain && status?.screens?.some(soundTestRunning);
  const buffering = status?.screens?.some((s) => s.pendingPlayback);
  const playing = status?.screens?.some((s) => s.playback);
  // Somebody presses Join on the TV and looks at the GM for the phrase.
  const connecting = status?.screens?.some((s) => s.phase === "pairing");
  const pollDelay = waitingForPaint
    ? 120
    : buffering
      ? 250
      : checkingSound || connecting
        ? 500
        : playing
          ? 850
          : 2000;
  useEffect(() => {
    function stop(event: KeyboardEvent) {
      if (
        !event.ctrlKey ||
        !event.shiftKey ||
        event.code !== "KeyM" ||
        event.repeat
      )
        return;
      const current = controller.state.getState().status;
      if (!current) return;
      event.preventDefault();
      void controller.stopAudio(current);
    }
    window.addEventListener("keydown", stop, true);
    return () => window.removeEventListener("keydown", stop, true);
  }, [controller]);
  useEffect(() => {
    const id = window.setInterval(() => void controller.poll(), pollDelay);
    return () => window.clearInterval(id);
  }, [controller, pollDelay]);

  const requested = useRef(false);
  useEffect(() => {
    if (!open || !pairOnOpen) {
      requested.current = false;
    } else if (status && !busy && !uncertain && !requested.current) {
      requested.current = true;
      void controller.connect();
    }
  }, [controller, open, pairOnOpen, status, busy, uncertain]);

  const label = uncertain
    ? "Status unavailable"
    : busy === "select"
      ? "Switching…"
      : busy === "blank"
        ? "Clear unconfirmed"
        : busy === "show" || busy === "page"
          ? "Sending…"
          : status
            ? displayLabel(status)
            : "Checking…";
  const connected = status?.phase === "connected";
  const all = status?.target === 0;
  const hasScreens = !!status?.screens?.length;
  const pending = status?.screens?.find(
    (s) => s.phase === "pending" && s.target !== status.target,
  );
  const pairing = status?.phase === "pairing" || status?.phase === "pending";
  const blocked = !!busy || uncertain;
  const blank = status &&
    (connected || status.screens?.some((s) => s.phase === "connected")) && (
      <Button
        size="sm"
        variant="ghost"
        className="shrink-0 border border-ink-700"
        onClick={() =>
          connected
            ? void controller.run(status, { action: "blank" })
            : void controller.blank(status, 0)
        }
      >
        <MonitorOff size={14} aria-hidden />{" "}
        {all || !connected ? "Blank all" : "Blank"}
      </Button>
    );
  const summary = (
    <span role="status" className="min-w-0 truncate">
      {label}
      {connected &&
        !uncertain &&
        status.title &&
        status.display !== "mixed" && (
          <>
            {" "}
            · {status.title}
            {status.sceneId == null &&
              status.pages > 0 &&
              ` · ${status.page}/${status.pages}`}
          </>
        )}
    </span>
  );

  return (
    <>
      {!embedded && (
        <div className="flex shrink-0 items-center gap-2 border-b border-ink-800 bg-ink-900 px-3 py-1 text-xs text-ink-300">
          <button
            type="button"
            aria-haspopup="dialog"
            title="Manage screens"
            onClick={() => setOpen(true)}
            className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1 hover:bg-ink-800"
          >
            <Monitor
              size={14}
              aria-hidden
              className="shrink-0 text-ember-400"
            />
            <span className="shrink-0 font-medium text-ink-100">
              {screenName(status)}
            </span>
            {summary}
            {pending && (
              <span className="shrink-0 text-amber-200">
                Check Screen {pending.target}
              </span>
            )}
            {checkPreviousScreen && (
              <span className="shrink-0 text-amber-200">Check previous TV</span>
            )}
          </button>
          {error && (
            <span role="alert" className="truncate text-red-300">
              {error}
            </span>
          )}
          <span className="flex-1" />
          <NowPlaying controller={controller} openScenes={onOpenScenes} />
          {blank}
        </div>
      )}
      {open && (
        <dialog
          ref={dialog}
          onKeyDown={(event) => event.stopPropagation()}
          onClose={(event) => {
            if (event.target !== event.currentTarget) return;
            controller.closePanel();
            setOpen(false);
            if (event.currentTarget.returnValue === "scenes")
              void onOpenScenes();
          }}
          aria-labelledby="screen-heading"
          className="m-auto max-h-[90vh] w-[min(38rem,94vw)] rounded-xl border border-ink-700 bg-ink-900 text-sm text-ink-200 shadow-2xl backdrop:bg-black/60"
        >
          <header className="sticky top-0 z-10 flex items-center gap-3 border-b border-ink-800 bg-ink-900 px-5 py-4">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <h2
                id="screen-heading"
                className="font-serif text-xl font-semibold text-ink-100"
              >
                {pairing ? "Connect " + screenName(status) : screenName(status)}
              </h2>
              {summary}
            </div>
            <NowPlaying
              controller={controller}
              openScenes={async () => {
                if (!embedded && !(await onOpenScenes())) return false;
                // When the editor is already mounted the outer dialog
                // must still release it before a draft prompt can open.
                dialog.current?.close();
                return true;
              }}
            />
            {blank}
            <Button
              autoFocus
              size="sm"
              variant="ghost"
              aria-label="Close screen controls"
              onClick={() => dialog.current?.close()}
            >
              <X size={16} />
            </Button>
          </header>
          <div className="space-y-4 p-5">
            {error && (
              <p role="alert" className="text-red-300">
                {error}
              </p>
            )}
            {uncertain && (
              <p role="alert" className="text-amber-200">
                Cannot confirm what the TV is showing. Check the connection and
                host version. Retrying…
              </p>
            )}
            {checkPreviousScreen && (
              <div className="flex items-center gap-3 rounded-md border border-amber-500/40 p-3">
                <p role="alert" className="text-amber-200">
                  Check{" "}
                  {previousTargets
                    .map((target) => `Screen ${target}`)
                    .join(", ")}
                  . The previous display may still show the last frame.
                </p>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    controller.state.setState({ checkPreviousScreen: false })
                  }
                >
                  Dismiss
                </Button>
              </div>
            )}
            {status && (
              <>
                {(!pairing ||
                  (!pairOnOpen &&
                    status.screens?.some((s) => s.phase === "connected"))) &&
                  (hasScreens || all) && (
                    <ScreenTargets
                      controller={controller}
                      disabled={blocked && busy !== "preview"}
                    >
                      {connected && (
                        <Button
                          size="sm"
                          className="ml-auto"
                          disabled={blocked}
                          onClick={() => dialog.current?.close("scenes")}
                        >
                          <PanelsTopLeft size={14} aria-hidden />
                          {embedded
                            ? "Back to scene editor"
                            : "Go to scene editor"}
                        </Button>
                      )}
                    </ScreenTargets>
                  )}
                {connected && status.display === "expired" && (
                  <p className="text-amber-200">
                    Display permission expired. Check the TV in case it froze.
                  </p>
                )}
                {connected ? (
                  <ScreenManagement
                    key={`${status.epoch}-${status.target}`}
                    disabled={blocked}
                    status={status}
                    controller={controller}
                  />
                ) : status.phase === "closing" ? (
                  <p>
                    Waiting for this TV to clear or its permission to expire.
                  </p>
                ) : all || (status.phase === "idle" && hasScreens) ? (
                  <p className="text-sm text-ink-300">
                    {hasScreens
                      ? "Select a screen to manage it."
                      : "Add a screen to start presenting."}
                  </p>
                ) : (
                  <Pairing
                    {...props}
                    finishPairing={
                      pairOnOpen ? () => dialog.current?.close() : undefined
                    }
                    status={status}
                    controller={controller}
                    disabled={blocked}
                  />
                )}
              </>
            )}
          </div>
        </dialog>
      )}
    </>
  );
}

function Pairing({
  finishPairing,
  host,
  qrChoice,
  setQrChoice,
  status,
  controller,
  disabled,
}: ScreenProps & {
  finishPairing?: () => void;
  status: ScreenStatus;
  controller: Controller;
  disabled: boolean;
}) {
  // The Table panel may be closed, and this shows the address too.
  useFreshHostStatus();
  const { browserUrl, browserUrls, screenUrl } = tableAddresses(host, qrChoice);
  const [copied, setCopied] = useState("");
  async function copyAddress(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(url);
    } catch {
      setCopied("manual");
    }
  }
  if (status.phase === "pending") {
    return (
      <>
        <p>
          A screen wants to connect. Does this phrase match the one on the TV?
        </p>
        <p className="rounded-lg border border-ember-500/40 bg-ember-500/10 p-4 text-center font-mono text-2xl font-semibold text-ember-200">
          {status.phrase}
        </p>
        <div className="flex gap-2">
          <Button
            disabled={disabled || !status.phrase}
            onClick={async () => {
              const result = await controller.run(status, { action: "allow" });
              if (result?.phase === "connected") finishPairing?.();
            }}
          >
            Allow screen
          </Button>
          <Button
            variant="ghost"
            disabled={disabled}
            onClick={() => void controller.run(status, { action: "deny" })}
          >
            Deny
          </Button>
        </div>
      </>
    );
  }
  const pairing = status.phase === "pairing";
  return (
    <>
      <p>
        On the TV, choose <strong>Join as screen</strong> in Campaign Forge or
        open the screen address in a browser.
      </p>
      {pairing &&
        (screenUrl ? (
          <div className="flex flex-wrap items-center gap-4 rounded-xl border border-ink-700 bg-ink-950 p-4">
            <TableQr url={screenUrl} alt="QR code for the screen address" />
            <div className="min-w-[13rem] flex-1 space-y-3">
              <label className="block text-xs text-ink-300">
                1. Choose this table in the list, or enter its address
                <input
                  readOnly
                  value={screenUrl}
                  onFocus={(e) => e.target.select()}
                  className={`${field} mt-1 font-mono`}
                />
              </label>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void copyAddress(screenUrl)}
              >
                <Copy size={13} />
                {copied === screenUrl
                  ? "Copied"
                  : copied === "manual"
                    ? "Select the address to copy it manually"
                    : "Copy address"}
              </Button>
              <div>
                <p className="text-xs text-ink-300">
                  2. Press <strong>Join</strong> on the TV within two minutes,
                  or enter the room code
                </p>
                <strong className="font-mono text-3xl tracking-widest text-ember-200">
                  {host.code}
                </strong>
              </div>
              {browserUrls.length > 1 && (
                <label className="block text-xs text-ink-300">
                  Table address
                  <select
                    value={browserUrl ?? ""}
                    className={`${field} mt-1`}
                    onChange={(e) => setQrChoice(e.target.value)}
                  >
                    {browserUrls.map((url) => (
                      <option key={url} value={url}>
                        {url}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          </div>
        ) : (
          <p className="text-amber-200">
            No network address found. Check the host’s network or add /screen to
            the table address.
          </p>
        ))}
      {pairing ? (
        <>
          <p role="status" className="text-xs text-ink-300">
            Waiting for the TV. You’ll confirm a matching phrase here.
          </p>
          {!screenUrl && (
            <p className="font-mono text-3xl tracking-widest text-ember-200">
              {host.code}
            </p>
          )}
          <Button
            variant="ghost"
            disabled={disabled}
            onClick={async () => {
              const result = await controller.run(status, { action: "cancel" });
              if (result) finishPairing?.();
            }}
          >
            Cancel pairing
          </Button>
        </>
      ) : (
        <Button disabled={disabled} onClick={() => void controller.connect()}>
          Connect a screen
        </Button>
      )}
    </>
  );
}

function ScreenManagement({
  status,
  controller,
  disabled,
}: {
  status: ScreenStatus;
  controller: Controller;
  disabled: boolean;
}) {
  const all = status.target === 0;
  const pairing = !!pairingScreen(status);
  const sound = soundTestSelection(status);
  const changePage = (page: number) =>
    void controller.run(status, { action: "page", page });
  return (
    <>
      {all && (
        <p className="text-sm text-ink-200">
          Blank all clears{" "}
          {status.screens
            ?.filter((s) => s.phase === "connected")
            .map((s) => `Screen ${s.target}`)
            .join(", ")}
          . Select a screen to manage it individually.
        </p>
      )}
      {sound && (
        <div className="flex min-h-8 items-center gap-3">
          <Button
            size="sm"
            variant="ghost"
            className="shrink-0 border border-ink-700"
            disabled={disabled || !sound.canStart}
            onClick={() => void controller.run(status, { action: "testSound" })}
          >
            <Volume2 size={14} aria-hidden /> Test sound
          </Button>
          <span role="status" className="text-xs text-ink-300">
            {sound.hint}
          </span>
        </div>
      )}
      {!all &&
        status.display === "showing" &&
        status.sceneId == null &&
        status.pages > 1 && (
          <div className="flex items-center justify-between rounded-md bg-ink-950 p-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={disabled || status.page <= 1}
              onClick={() => changePage(status.page - 1)}
            >
              <ChevronLeft size={14} /> Previous
            </Button>
            <span className="text-xs">
              Page {status.page} of {status.pages}
            </span>
            <Button
              variant="ghost"
              size="sm"
              disabled={disabled || status.page >= status.pages}
              onClick={() => changePage(status.page + 1)}
            >
              Next <ChevronRight size={14} />
            </Button>
          </div>
        )}
      {!all && (
        <div
          role="group"
          aria-label={screenName(status) + " connection controls"}
          className="flex flex-wrap items-center justify-between gap-2 border-t border-ink-800 pt-3"
        >
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled || pairing}
            onClick={() =>
              void controller.run(status, {
                action: "disconnect",
                replace: true,
              })
            }
          >
            Replace screen
          </Button>
          <Button
            variant="danger"
            size="sm"
            disabled={disabled}
            onClick={() =>
              void controller.run(status, { action: "disconnect" })
            }
          >
            Disconnect
          </Button>
        </div>
      )}
    </>
  );
}
