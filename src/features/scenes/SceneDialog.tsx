import { X } from "lucide-react";
import { EmergencyBlank } from "./EmergencyBlank";
import { useLayoutEffect, useRef, type ReactNode } from "react";

export function SceneDialog({
  title,
  close,
  children,
  emergency = <EmergencyBlank />,
  wide = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  emergency?: ReactNode;
  wide?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    window.dispatchEvent(new Event("scene-audition"));
    const node = dialog.current!;
    node.showModal();
    // The first button can be Stop all audio or Blank all. A second Enter
    // after opening the dialog should never send an emergency command.
    const focus =
      node.querySelector<HTMLElement>("[data-scene-focus]") ??
      closeButton.current;
    focus?.focus({ preventScroll: true });
    return () => node.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-label={title}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      className={
        "m-auto max-h-[90dvh] space-y-4 overflow-auto overscroll-contain rounded-xl border border-ink-700 bg-ink-900 p-5 text-sm text-ink-200 shadow-xl backdrop:bg-black/60 " +
        (wide ? "w-[min(92vw,84rem)]" : "w-[min(92vw,30rem)]")
      }
    >
      <header className="sticky -top-5 z-10 -mx-5 -mt-5 flex flex-wrap items-center justify-between gap-2 bg-ink-900 px-5 py-3">
        <h2 className="text-base font-semibold text-ink-100">{title}</h2>
        {emergency}
        <button
          ref={closeButton}
          aria-label="Close"
          type="button"
          onClick={close}
          className="rounded p-1 hover:bg-ink-700"
        >
          <X size={16} />
        </button>
      </header>
      {children}
    </dialog>
  );
}
