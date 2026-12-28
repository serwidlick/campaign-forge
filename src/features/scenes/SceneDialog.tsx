import { X } from "lucide-react";
import { isTv } from "@/lib/platform";
import { EmergencyBlank } from "./EmergencyBlank";
import {
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from "react";

export function SceneDialog({
  title,
  close,
  children,
  emergency = <EmergencyBlank />,
  wide = false,
  width,
  flush = false,
  lead,
  onKeyDown,
  onDismiss,
  tall = false,
  surface = "bg-ink-950",
  titleClassName,
  headerClassName,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  emergency?: ReactNode;
  wide?: boolean;
  /** A width class for a layout that suits neither default. */
  width?: string;
  /** No padding: the children lay out their own zones under a ruled header. */
  flush?: boolean;
  /** Controls beside the title, before the emergency controls. */
  lead?: ReactNode;
  /** Sees every key inside the dialog before it stops at the dialog. */
  onKeyDown?: (event: KeyboardEvent<HTMLDialogElement>) => void;
  /** Native dialog cancellation (including mobile Back). */
  onDismiss?: () => void;
  /** Up to the window's height less a margin, instead of 90%. */
  tall?: boolean;
  /** The flush layout's background. */
  surface?: string;
  /** Replaces the title's type style. */
  titleClassName?: string;
  /** Replaces the flush header's box: height, gaps and padding. */
  headerClassName?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    window.dispatchEvent(new Event("scene-audition"));
    const node = dialog.current!;
    node.showModal();
    // The first button can be Stop all audio or Blank all. A second Enter
    // after opening the dialog should never send an emergency command.
    // A narrow layout can hide the preferred control; never leave focus on
    // whatever showModal chose instead.
    const focus =
      [...node.querySelectorAll<HTMLElement>("[data-scene-focus]")].find(
        (el) => el.checkVisibility?.() ?? true,
      ) ?? closeButton.current;
    focus?.focus({ preventScroll: true });
    return () => node.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-label={title}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        // On a TV the arrows of the remote are handled on the window.
        if (!isTv) event.stopPropagation();
      }}
      onCancel={(event) => {
        // Dismissing a nested preview must leave the underlying dialog open.
        event.stopPropagation();
        // Some platform Back requests cannot be intercepted. Keep React in
        // sync with the dialog that the browser will close in that case.
        if (!event.cancelable) return close();
        event.preventDefault();
        (onDismiss ?? close)();
      }}
      className={
        "m-auto overscroll-contain rounded-xl border border-ink-700 text-ink-200 shadow-xl backdrop:bg-black/60 " +
        (tall ? "max-h-[calc(100dvh-2rem)] " : "max-h-[90dvh] ") +
        (flush
          ? "flex-col overflow-hidden p-0 text-[13px] leading-[1.3] open:flex " +
            surface +
            " "
          : "space-y-4 overflow-auto bg-ink-900 p-5 text-sm ") +
        (width ?? (wide ? "w-[min(92vw,84rem)]" : "w-[min(92vw,30rem)]"))
      }
    >
      <header
        className={
          flush
            ? "flex flex-none flex-wrap items-center border-b border-ink-800 " +
              (headerClassName ?? "min-h-[46px] gap-x-4 gap-y-1.5 px-4 py-2")
            : "sticky -top-5 z-10 -mx-5 -mt-5 flex flex-wrap items-center justify-between gap-2 bg-ink-900 px-5 py-3"
        }
      >
        <h2
          className={
            titleClassName ??
            (flush
              ? "text-sm font-semibold text-ink-100"
              : "text-base font-semibold text-ink-100")
          }
        >
          {title}
        </h2>
        {lead}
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
