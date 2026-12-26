import { Inbox } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";

import { Button } from "@/components/Button";
import { isMobile, isTv } from "@/lib/platform";
import {
  unsentCaptures,
  useCaptureStore,
  type CaptureSpot,
} from "@/stores/capture-store";

import {
  CAPTURE_LIMIT,
  lengthOf,
  oneLine,
  plural,
  unsentCount,
  unsentText,
} from "./capture-model";
import { copyText } from "./copy-text";
import { keepFocus } from "./keep-focus";
import { shortcutSpot } from "./shortcut";

function onShortcut(event: globalThis.KeyboardEvent) {
  const spot = shortcutSpot(event);
  if (!spot) return;
  event.preventDefault();
  const { open, setOpen } = useCaptureStore.getState();
  if (open !== spot) setOpen(spot);
  // Already open: back to the box from wherever the focus went.
  else document.querySelector<HTMLElement>("[data-capture-input]")?.focus();
}

/** Only a GM's own screen can capture. */
function useCanCapture(): boolean {
  return (
    useCaptureStore((s) => s.link !== null && !s.hidden) && !isMobile && !isTv
  );
}

/**
 * The strip under a GM's screen: the Capture button, and whatever is not
 * saved yet. Unsent lines stay here after their campaign is closed or the
 * GM's access ends, because this window holds the only copy.
 */
export function CaptureBar() {
  const canCapture = useCanCapture();
  const hidden = useCaptureStore((s) => s.hidden);
  const link = useCaptureStore((s) => s.link);
  const queues = useCaptureStore((s) => s.queues);
  const others = Object.entries(queues).filter(
    ([key, queue]) => key !== link?.key && unsentCount(queue) > 0,
  );

  useEffect(() => {
    if (!canCapture) return;
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, [canCapture]);

  // A browser tab has no close handler of its own to ask first.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (unsentCaptures()) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  if (hidden || (!canCapture && others.length === 0)) return null;
  return (
    <div className="relative flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-ink-800 bg-ink-950 px-2 py-0.5 text-xs text-ink-400">
      {canCapture && <CaptureButton spot="strip" />}
      {others.map(([key]) => (
        <Leftover key={key} id={key} />
      ))}
    </div>
  );
}

/**
 * The button and its box. A modal dialog covers the strip, so one that stays
 * open during play (Now playing) has a button of its own.
 */
export function CaptureButton({ spot }: { spot: CaptureSpot }) {
  const canCapture = useCanCapture();
  const open = useCaptureStore((s) => s.open === spot);
  const setOpen = useCaptureStore((s) => s.setOpen);
  const online = useCaptureStore((s) => s.online);
  const link = useCaptureStore((s) => s.link);
  const waiting = useCaptureStore(
    (s) => (s.link && s.queues[s.link.key]?.lines.length) || 0,
  );
  const outdated = useCaptureStore((s) => s.outdated);
  const button = useRef<HTMLButtonElement>(null);
  // Scene dialogs keep their keys to themselves, so listen on the dialog.
  useEffect(() => {
    const dialog = canCapture && button.current?.closest("dialog");
    if (!dialog) return;
    dialog.addEventListener("keydown", onShortcut);
    return () => dialog.removeEventListener("keydown", onShortcut);
  }, [canCapture]);
  // A dialog that closes takes its box with it. What was typed is kept.
  useEffect(
    () => () => {
      if (useCaptureStore.getState().open === spot) setOpen(null);
    },
    [spot, setOpen],
  );
  if (!canCapture) return null;
  return (
    <div className="relative flex items-center gap-2" data-capture-spot={spot}>
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(open ? null : spot)}
        title="Write down one line without leaving this page (Ctrl+J)"
        className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-ink-200 hover:bg-ink-800"
      >
        <Inbox size={13} /> Capture
        {spot === "strip" && <kbd className="text-ink-500">Ctrl+J</kbd>}
      </button>
      {waiting > 0 && (
        <span role="status" className="text-xs text-amber-200">
          {link?.remote
            ? `${waiting} waiting for the host`
            : `${waiting} not saved yet`}
        </span>
      )}
      {!waiting && !online && (
        <span className="text-xs text-ink-500">
          Host unreachable. Captured lines will wait here.
        </span>
      )}
      {!waiting && outdated && (
        <span className="text-xs text-amber-200">
          The host is too old to save captures.
        </span>
      )}
      {open && <CaptureBox spot={spot} button={button} />}
    </div>
  );
}

function CaptureBox({
  spot,
  button,
}: {
  spot: CaptureSpot;
  button: RefObject<HTMLButtonElement | null>;
}) {
  const link = useCaptureStore((s) => s.link);
  const queue = useCaptureStore((s) => s.link && s.queues[s.link.key]);
  const { online, sending, problem, outdated, saved } = useCaptureStore();
  const { setDraft, setOpen, capture, retry, forget } =
    useCaptureStore.getState();
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const restore = useRef<(() => boolean) | null>(null);

  useEffect(() => {
    restore.current ??= keepFocus();
    input.current?.focus();
    // The box can stay open while the GM works somewhere else. A key or a
    // press comes before the focus it moves, so the last one outside the box
    // tells where they came from.
    const remember = () => {
      if (!box.current?.contains(document.activeElement))
        restore.current = keepFocus();
    };
    window.addEventListener("keydown", remember, true);
    window.addEventListener("pointerdown", remember, true);
    return () => {
      window.removeEventListener("keydown", remember, true);
      window.removeEventListener("pointerdown", remember, true);
    };
  }, []);

  const draft = queue?.draft ?? "";
  const lines = queue?.lines ?? [];
  const over = lengthOf(draft.trim()) - CAPTURE_LIMIT;

  function close() {
    const back = restore.current;
    setOpen(null);
    if (!back?.()) button.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    // Nothing typed here may reach a map tool, an editor or a dialog. The
    // shortcut itself has to, to bring the focus back.
    const { nativeEvent } = event;
    if (!(event.ctrlKey || event.metaKey)) event.stopPropagation();
    // An input method uses Enter and Escape to pick or drop a word.
    if (nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      nativeEvent.stopImmediatePropagation();
      close();
    } else if (event.key === "Enter" && event.target === input.current) {
      event.preventDefault();
      event.stopPropagation();
      nativeEvent.stopImmediatePropagation();
      if (!event.repeat) capture();
    }
  }

  function onPaste(event: ClipboardEvent<HTMLInputElement>) {
    const text = event.clipboardData.getData("text/plain");
    if (!/[\r\n]/.test(text)) return;
    // An input would join the lines with nothing between them.
    event.preventDefault();
    const field = event.currentTarget;
    const line = oneLine(text);
    if (document.execCommand?.("insertText", false, line)) return;
    field.setRangeText(
      line,
      field.selectionStart ?? field.value.length,
      field.selectionEnd ?? field.value.length,
      "end",
    );
    setDraft(field.value);
  }

  return (
    <div
      ref={box}
      role="group"
      aria-label="Capture a line"
      onKeyDown={onKeyDown}
      className={`absolute z-[1100] w-[min(36rem,calc(100vw-1rem))] space-y-2 rounded-lg border border-ink-700 bg-ink-900 p-3 text-xs text-ink-300 shadow-xl ${
        spot === "strip"
          ? "bottom-full left-0 mb-1.5"
          : "top-full right-0 mt-1.5"
      }`}
    >
      {lines.length > 0 && link && (
        <div className="space-y-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-amber-100">
          <p>
            <strong>Not saved yet.</strong>{" "}
            {link.remote ? "Waiting for the host. " : ""}These lines are only in
            this window. A crash or a reload loses them.
          </p>
          <ul className="max-h-40 space-y-1 overflow-y-auto">
            {lines.map((line) => (
              <li key={line.id} className="flex items-baseline gap-2">
                <span className="font-mono text-ink-400">
                  {line.time.slice(11, 16)}
                </span>
                <span className="min-w-0 flex-1 break-words text-ink-100">
                  {line.text}
                  {line.refused && (
                    <span className="block text-red-300">{line.refused}</span>
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => forget(link.key, line.id)}
                  title="Remove it from this window. If its answer was lost, it may already be in the campaign."
                  className="shrink-0 text-ink-400 hover:text-ink-200 hover:underline"
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="ghost"
              disabled={sending || !online}
              onClick={() => void retry()}
            >
              {sending ? "Saving…" : "Retry"}
            </Button>
            <CopyAll text={unsentText({ ...queue!, draft: "" })} />
          </div>
        </div>
      )}
      <input
        ref={input}
        data-capture-input
        aria-label="Captured line"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onPaste={onPaste}
        placeholder="One line, then Enter"
        autoComplete="off"
        className="w-full rounded-md border border-ink-700 bg-ink-950 px-2.5 py-1.5 text-sm text-ink-100 outline-none focus:border-ember-500"
      />
      <p role="status" className="min-h-4 break-words">
        {over > 0 ? (
          <span className="text-red-300">
            {plural(over, "character")} too long. A line can hold 2,000.
          </span>
        ) : outdated || (problem && lines.length > 0) ? (
          <span className="text-amber-200">{problem}</span>
        ) : !online ? (
          "The host can’t be reached. Lines wait here until it is back."
        ) : sending ? (
          "Saving…"
        ) : saved && saved.key === link?.key && lines.length === 0 ? (
          <span className="text-emerald-300">Saved</span>
        ) : (
          "Enter saves the line and keeps this open. Escape goes back. Only GMs see these."
        )}
      </p>
    </div>
  );
}

/** Lines that belong to a campaign this window no longer has open as a GM. */
function Leftover({ id }: { id: string }) {
  const queue = useCaptureStore((s) => s.queues[id]);
  const forget = useCaptureStore((s) => s.forget);
  const [shown, setShown] = useState(false);
  const [asking, setAsking] = useState(false);
  if (!queue) return null;
  const count = unsentCount(queue);
  const text = unsentText(queue);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-amber-200">
      <span role="status">
        {plural(count, "captured line")} from {queue.campaignName} not saved.
        Open that campaign as a GM to save {count === 1 ? "it" : "them"}.
      </span>
      <Button
        size="sm"
        variant="ghost"
        aria-expanded={shown}
        onClick={() => setShown((v) => !v)}
      >
        {shown ? "Hide" : "Show"}
      </Button>
      <CopyAll text={text} />
      {asking ? (
        <>
          <Button size="sm" variant="danger" onClick={() => forget(id)}>
            Discard {count === 1 ? "it" : `all ${count}`}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>
            Keep
          </Button>
        </>
      ) : (
        <Button size="sm" variant="ghost" onClick={() => setAsking(true)}>
          Discard…
        </Button>
      )}
      {shown && (
        <pre className="max-h-40 basis-full overflow-y-auto whitespace-pre-wrap break-words font-sans text-ink-200">
          {text}
        </pre>
      )}
    </div>
  );
}

function CopyAll({ text }: { text: string }) {
  const [result, setResult] = useState<"copied" | "failed" | null>(null);
  return (
    <Button
      size="sm"
      variant="ghost"
      onClick={() =>
        void copyText(text).then((ok) => setResult(ok ? "copied" : "failed"))
      }
    >
      {result === "copied"
        ? "Copied"
        : result === "failed"
          ? "Couldn’t copy"
          : "Copy all"}
    </Button>
  );
}
