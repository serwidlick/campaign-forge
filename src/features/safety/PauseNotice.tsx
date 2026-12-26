import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";

import { Button } from "@/components/Button";
import { EmergencyStop } from "@/features/scenes/EmergencyBlank";
import { makeScreenController } from "@/features/scenes/screen-context";
import { EmergencyWarnings } from "@/features/table/EmergencyWarnings";
import { screenAudience } from "@/features/table/screen-status";
import { safetyWords } from "@/lib/table-safety.js";
import { errorMessage } from "@/lib/tauri";
import { useCaptureStore } from "@/stores/capture-store";
import { useTableStore } from "@/stores/table-store";

const SCREEN_POLL_MS = 3000;

/**
 * The GM's notice that the table is paused, for the hosting window and a
 * joined GM alike. It sits at the root of the app as a native modal dialog,
 * so it covers whatever is up, Now playing included, and folds into a strip
 * so the GM can keep working. It has no way to say who asked: nothing it is
 * given does.
 */
export function PauseNotice() {
  const pause = useTableStore((s) => s.hostSafety?.pause ?? null);
  // Keyed by the pause, so the next one opens afresh however the last was
  // left.
  return pause ? <Notice key={pause.id} id={pause.id} /> : null;
}

function Notice({ id }: { id: string }) {
  const [folded, setFolded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const capturing = useCaptureStore((s) => s.open === "strip");
  const resumeTable = useTableStore((s) => s.resumeTable);

  async function resume() {
    setError(null);
    try {
      await resumeTable(id);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  if (!folded)
    return (
      <NoticeDialog
        error={error}
        onFold={() => setFolded(true)}
        onResume={() => void resume()}
      />
    );
  return (
    // Above the Capture strip, and beside its box.
    <div
      role="status"
      className={`fixed bottom-[calc(2.5rem+var(--table-presence-bottom,0px))] z-[70] flex max-w-[95vw] flex-wrap items-center gap-2 rounded-lg border border-ember-500 bg-ink-900 px-4 py-2 text-sm text-ink-100 shadow-xl ${capturing ? "right-4" : "left-1/2 -translate-x-1/2"}`}
    >
      <strong>{safetyWords.PAUSED_TITLE}</strong>
      {error && <span className="text-red-300">{error}</span>}
      <Button size="sm" variant="ghost" onClick={() => setFolded(false)}>
        Show message
      </Button>
      <Button size="sm" onClick={() => void resume()}>
        Resume
      </Button>
    </div>
  );
}

function NoticeDialog({
  error,
  onFold,
  onResume,
}: {
  error: string | null;
  onFold: () => void;
  onResume: () => void;
}) {
  const dialog = useRef<HTMLDialogElement | null>(null);
  const heading = useRef<HTMLHeadingElement | null>(null);
  const title = useId();

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    node.showModal();
    // Never a button: the GM may be typing as this opens.
    heading.current?.focus();
    return () => node.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={title}
      onCancel={(e) => {
        e.preventDefault();
        onFold();
      }}
      className="m-auto w-[min(560px,calc(100vw-24px))] rounded-xl border border-ember-500 bg-ink-900 p-6 text-ink-100 backdrop:bg-black/65"
    >
      <h2
        id={title}
        ref={heading}
        tabIndex={-1}
        className="font-serif text-2xl font-semibold outline-none"
      >
        {safetyWords.PAUSED_TITLE}
      </h2>
      <p className="mt-2 text-sm leading-relaxed text-ink-200">
        {safetyWords.PAUSED_GM}
      </p>
      <ScreenActions />
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-300">
          {error}
        </p>
      )}
      <div className="mt-6 flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={onFold}>
          Keep working
        </Button>
        <Button onClick={onResume}>Resume</Button>
      </div>
    </dialog>
  );
}

/** Blank and Stop all audio, with a controller of their own: Scenes need
 *  not be open, and its drafts and previews are left alone. */
function ScreenActions() {
  // A phone that is a GM has no table to control, only the pause.
  const hosting = useTableStore((s) => s.hosting?.code);
  const controller = useMemo(
    () => (hosting ? makeScreenController() : null),
    [hosting],
  );
  useEffect(() => {
    if (!controller) return;
    void controller.poll();
    const timer = setInterval(() => void controller.poll(), SCREEN_POLL_MS);
    return () => {
      clearInterval(timer);
      controller.invalidate();
    };
  }, [controller]);
  return controller ? <ScreenButtons controller={controller} /> : null;
}

function ScreenButtons({
  controller,
}: {
  controller: ReturnType<typeof makeScreenController>;
}) {
  const status = useStore(controller.state, (s) => s.status);
  const unreachable = useStore(controller.state, (s) => s.error);
  const { screens } = screenAudience(status);
  if (!status)
    return unreachable ? (
      <p role="alert" className="mt-4 text-sm text-red-300">
        Can’t reach the paired screens. {unreachable}
      </p>
    ) : null;
  if (!screens.length)
    return (
      <p className="mt-4 text-xs text-ink-400">No paired TV or projector.</p>
    );
  return (
    <div className="mt-4 space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <button
          type="button"
          className="rounded-[7px] bg-red-700 px-3 py-[5px] font-semibold text-white hover:bg-red-600"
          onClick={() => void controller.blank(status, 0)}
        >
          Blank all screens
        </button>
        <EmergencyStop controller={controller} compact />
      </div>
      <p className="text-xs text-ink-400">
        TVs and projectors don’t change by themselves. A blanked screen stays
        blank until you show something.
      </p>
      <EmergencyWarnings controller={controller} />
    </div>
  );
}
