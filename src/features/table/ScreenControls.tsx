import {
  ChevronLeft,
  ChevronRight,
  Monitor,
  MonitorOff,
  Plus,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";

import { Button } from "@/components/Button";
import { table } from "@/lib/tauri";
import type { HostStatus, ScreenSource, ScreenStatus } from "@/lib/types";
import { flushCampaignSaves, useCampaignStore } from "@/stores/campaign-store";

import {
  createScreenController,
  displayLabel,
  maxScreens,
  nextScreen,
  publicHandout,
} from "./screen-controller";
import { tableAddresses } from "./table-address";
import { TableQr } from "./TableQr";

type Controller = ReturnType<typeof createScreenController>;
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

function commitEdits() {
  const focused = document.activeElement;
  if (focused instanceof HTMLElement) focused.blur();
  return flushCampaignSaves();
}

/** Keep polling outside the Table panel. The GM can prepare the next handout
 * without unmounting the editor or changing what players see. */
export function ScreenControls({
  open,
  setOpen,
  ...props
}: ScreenProps & { open: boolean; setOpen: (open: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);
  const [controller] = useState(() =>
    createScreenController(table.screen, commitEdits),
  );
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
    const id = window.setInterval(refresh, 2000);
    window.addEventListener("focus", refresh);
    return () => {
      controller.invalidate();
      window.clearInterval(id);
      window.removeEventListener("focus", refresh);
    };
  }, [controller]);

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
  const blocked = !!busy || uncertain;
  const blank = connected && (
    <Button
      size="sm"
      variant="ghost"
      className="shrink-0 border border-ink-700"
      onClick={() => void controller.run(status, { action: "blank" })}
    >
      <MonitorOff size={14} aria-hidden /> {all ? "Blank all" : "Blank"}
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
            {status.pages > 0 && ` · ${status.page}/${status.pages}`}
          </>
        )}
    </span>
  );

  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b border-ink-800 bg-ink-900 px-3 py-1 text-xs text-ink-300">
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
          className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1 hover:bg-ink-800"
        >
          <Monitor size={14} aria-hidden className="shrink-0 text-ember-400" />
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
        {blank}
      </div>
      {open && (
        <dialog
          ref={dialog}
          onKeyDown={(event) => event.stopPropagation()}
          onClose={() => {
            controller.closePanel();
            setOpen(false);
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
                {screenName(status)}
              </h2>
              {summary}
            </div>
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
                {(hasScreens || all) && (
                  <ScreenTargets
                    status={status}
                    controller={controller}
                    disabled={blocked && busy !== "preview"}
                  />
                )}
                {connected && status.display === "expired" && (
                  <p className="text-amber-200">
                    Display permission expired. Check the TV in case it froze.
                  </p>
                )}
                {connected ? (
                  <Presentation
                    key={`${status.epoch}-${status.target}`}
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

function ScreenTargets({
  status,
  controller,
  disabled,
}: {
  status: ScreenStatus;
  controller: Controller;
  disabled: boolean;
}) {
  const screens = status.screens ?? [];
  const approved = screens.filter((s) => s.phase === "connected");
  const targetButton =
    "min-w-0 rounded-lg border border-ink-700 bg-ink-950 px-3 py-2 text-left enabled:hover:border-ink-500 aria-pressed:border-ember-400 aria-pressed:bg-ember-500/10";
  const select = (target: number | "add") =>
    void controller.select(status, target);
  return (
    <section
      aria-label="Screen controls"
      className="space-y-2 border-b border-ink-800 pb-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-medium text-ink-300">Choose a screen</h3>
        <Button
          variant="ghost"
          size="sm"
          disabled={disabled || nextScreen(status) === null}
          onClick={() => select("add")}
        >
          <Plus size={14} aria-hidden /> Add screen
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {screens.map((screen) => (
          <button
            key={screen.target}
            type="button"
            aria-pressed={status.target === screen.target}
            className={targetButton}
            onClick={() => select(screen.target)}
            disabled={disabled || status.target === screen.target}
          >
            <span className="block font-medium text-ink-100">
              Screen {screen.target}
            </span>
            <span
              className={
                screen.phase === "pending" || screen.display === "expired"
                  ? "block text-xs text-amber-200"
                  : "block truncate text-xs text-ink-300"
              }
            >
              {displayLabel(screen)}
            </span>
            {screen.title && (
              <span
                className="block truncate text-xs text-ink-300"
                title={screen.title}
              >
                {screen.title}
              </span>
            )}
          </button>
        ))}
        {approved.length > 0 && (
          <button
            type="button"
            aria-pressed={status.target === 0}
            className={targetButton}
            onClick={() => select(0)}
            disabled={disabled || status.target === 0}
          >
            <span className="block font-medium text-ink-100">All screens</span>
            <span className="block text-xs text-ink-300">
              {approved.length} connected
            </span>
          </button>
        )}
      </div>
      {screens.length === maxScreens && (
        <p className="text-xs text-ink-300">
          All screens are in use. Disconnect one to add another.
        </p>
      )}
    </section>
  );
}

function Pairing({
  host,
  qrChoice,
  setQrChoice,
  status,
  controller,
  disabled,
}: ScreenProps & {
  status: ScreenStatus;
  controller: Controller;
  disabled: boolean;
}) {
  const { browserUrl, browserUrls, screenUrl } = tableAddresses(host, qrChoice);
  if (status.phase === "pending") {
    return (
      <>
        <p>Allow only if the TV shows this exact phrase.</p>
        <p className="rounded-lg border border-ember-500/40 bg-ember-500/10 p-4 text-center font-mono text-2xl font-semibold text-ember-200">
          {status.phrase}
        </p>
        <div className="flex gap-2">
          <Button
            disabled={disabled || !status.phrase}
            onClick={() => void controller.run(status, { action: "allow" })}
          >
            Allow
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
        Connect a TV or projector on this network. Only a message or public
        handout you approve will appear there.
      </p>
      {screenUrl ? (
        <div className="flex flex-wrap items-center gap-4">
          <TableQr url={screenUrl} alt="QR code for the screen address" />
          <div className="min-w-[13rem] flex-1 space-y-3">
            <label className="block text-xs text-ink-300">
              Open on the TV
              <input
                readOnly
                value={screenUrl}
                onFocus={(e) => e.target.select()}
                className={`${field} mt-1 font-mono`}
              />
            </label>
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
      )}
      {pairing ? (
        <>
          <p>Enter the room code on the TV within two minutes.</p>
          <p className="font-mono text-3xl tracking-widest text-ember-200">
            {host.code}
          </p>
          <Button
            variant="ghost"
            disabled={disabled}
            onClick={() => void controller.run(status, { action: "cancel" })}
          >
            Cancel pairing
          </Button>
        </>
      ) : (
        <Button
          disabled={disabled}
          onClick={() => void controller.run(status, { action: "open" })}
        >
          Connect a screen
        </Button>
      )}
    </>
  );
}

function Presentation({
  status,
  controller,
}: {
  status: ScreenStatus;
  controller: Controller;
}) {
  const { busy, uncertain, preview, draft } = useStore(controller.state);
  const selected = useCampaignStore((s) => s.selected);
  const elements = useCampaignStore((s) => s.elements);
  const source =
    draft ??
    (selected && publicHandout(selected)
      ? { id: selected.id }
      : { message: "" });
  const setSource = (draft: ScreenSource) =>
    controller.state.setState({ draft });
  const pages = elements.filter(publicHandout);
  const valid =
    source.message !== undefined
      ? !!source.message.trim()
      : pages.some((page) => page.id === source.id);
  const disabled = !!busy || uncertain;
  const all = status.target === 0;
  const destination = all ? "all screens" : screenName(status);
  const pairing = status.screens?.some(
    (s) => s.phase === "pairing" || s.phase === "pending",
  );
  const changePage = (page: number) =>
    void controller.run(status, { action: "page", page });
  return (
    <>
      {all && (
        <p className="text-sm text-ink-200">
          Showing or blanking affects{" "}
          {status.screens
            ?.filter((s) => s.phase === "connected")
            .map((s) => `Screen ${s.target}`)
            .join(", ")}
          . Select an individual screen to turn pages or disconnect it.
        </p>
      )}
      {!all && status.display === "showing" && status.pages > 1 && (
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
      {preview ? (
        <>
          <h3 className="font-semibold">Private preview</h3>
          {preview.wholeBody && (
            <p className="text-amber-200">
              This page has no Players know section. The whole body below will
              be visible.
            </p>
          )}
          <div
            tabIndex={0}
            role="region"
            aria-label="Text for the screen"
            className="max-h-[38vh] space-y-3 overflow-auto rounded-lg border border-ink-700 bg-ink-950 p-5 break-words text-ink-100"
          >
            {preview.source.id !== undefined && (
              <h4 className="font-serif text-2xl font-semibold">
                {preview.title}
              </h4>
            )}
            <p className="whitespace-pre-wrap text-base leading-relaxed">
              {preview.text}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={disabled || !valid}
              onClick={() => void controller.run(status, { action: "show" })}
            >
              {status.title ? "Replace" : "Show"} on {destination}
            </Button>
            <Button
              variant="ghost"
              onClick={() => controller.state.setState({ preview: null })}
            >
              Back
            </Button>
          </div>
        </>
      ) : (
        <>
          <label className="block">
            Prepare for the screen
            <select
              className={`${field} mt-1`}
              disabled={disabled}
              value={source.id ?? ""}
              onChange={(event) =>
                setSource(
                  event.target.value
                    ? { id: event.target.value }
                    : { message: "" },
                )
              }
            >
              <option value="">Quick message</option>
              {source.id && !valid && (
                <option value={source.id} disabled>
                  Handout unavailable
                </option>
              )}
              {pages.length > 0 && (
                <optgroup label="Shared with everyone">
                  {pages.map((el) => (
                    <option key={el.id} value={el.id}>
                      {el.name} · {el.type}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </label>
          {source.message !== undefined ? (
            <label className="block">
              Quick message
              <textarea
                rows={4}
                className={`${field} mt-1`}
                value={source.message}
                maxLength={2000}
                disabled={disabled}
                placeholder="The bell rings twice"
                onChange={(e) => setSource({ message: e.target.value })}
              />
              <span className="text-xs text-ink-300">
                Plain text only. No page or chat message is created.
              </span>
            </label>
          ) : (
            <p className="text-xs text-ink-300">
              Only pages shared with everyone are eligible. The host checks the
              saved text before you show it.
            </p>
          )}
          <Button
            disabled={disabled || !valid}
            onClick={() =>
              void controller.run(status, { action: "preview", source })
            }
          >
            {busy === "preview"
              ? "Preparing preview…"
              : all
                ? "Preview for all screens"
                : "Preview for screen"}
          </Button>
        </>
      )}
      {!all && (
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-ink-800 pt-3">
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
        </footer>
      )}
    </>
  );
}
