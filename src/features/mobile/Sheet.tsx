import { X } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useRef,
  type PointerEvent,
  type ReactNode,
} from "react";

import { useRemoteBack } from "@/features/table/use-remote-back";

import { ICON_BUTTON } from "./styles";

/** Dragged down this far, the sheet lets go. */
const DROP = 90;

/**
 * A panel that comes up from the bottom, over whatever is open. Closed by its
 * button, a tap above it, a drag on the handle, Back or Escape; `onClose`
 * comes once it has gone. `children` gets the same way out, for an action
 * that ends the sheet, with what to do afterwards.
 */
export function Sheet({
  title,
  aside,
  onClose,
  children,
}: {
  title: string;
  /** Beside the title. */
  aside?: ReactNode;
  onClose: () => void;
  children: (close: Close) => ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const then = useRef<(() => void) | undefined>(undefined);
  const closed = useEffectEvent(() => {
    onClose();
    then.current?.();
  });

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    let gone = false;
    const leave = () => {
      // The slide out, where there is one.
      const moving = dialog.getAnimations().map((a) => a.finished);
      void Promise.allSettled(moving).then(() => {
        if (!gone) closed();
      });
    };
    dialog.addEventListener("close", leave);
    dialog.showModal();
    return () => {
      gone = true;
      dialog.removeEventListener("close", leave);
      dialog.close();
    };
  }, []);

  // Android asks us only while somebody listens, and leaves the app otherwise.
  useRemoteBack(() => ref.current?.close());

  const close: Close = (after) => {
    then.current = after;
    ref.current?.close();
  };

  const drag = useRef<number | null>(null);
  const moved = (event: PointerEvent) =>
    Math.max(0, event.clientY - (drag.current ?? event.clientY));
  function drop(event: PointerEvent) {
    const dialog = ref.current;
    if (!dialog || drag.current === null) return;
    const far = moved(event) > DROP;
    drag.current = null;
    delete dialog.dataset.dragging;
    if (far && event.type === "pointerup") close();
    dialog.style.removeProperty("--drag");
  }

  return (
    <dialog
      ref={ref}
      aria-label={title}
      closedby="any"
      className="phone-sheet"
      onClick={(event) => {
        // A WebView from before `closedby`: the backdrop is the dialog's own.
        if ("closedBy" in HTMLDialogElement.prototype) return;
        if (event.target !== event.currentTarget) return;
        const box = event.currentTarget.getBoundingClientRect();
        if (event.clientY < box.top) close();
      }}
    >
      <div
        className="-mx-5 flex touch-none justify-center pt-3 pb-2"
        onPointerDown={(event) => {
          drag.current = event.clientY;
          event.currentTarget.setPointerCapture(event.pointerId);
          if (ref.current) ref.current.dataset.dragging = "";
        }}
        onPointerMove={(event) => {
          if (drag.current !== null)
            ref.current?.style.setProperty("--drag", `${moved(event)}px`);
        }}
        onPointerUp={drop}
        onPointerCancel={drop}
      >
        <span aria-hidden className="h-1 w-9 rounded-sm bg-ink-600" />
      </div>
      <div className="mb-1.5 flex items-center gap-2">
        <h2 className="m-0 min-w-0 flex-1 font-serif text-[23px] leading-tight font-semibold [overflow-wrap:anywhere]">
          {title}
        </h2>
        {aside}
        <button
          type="button"
          aria-label="Close"
          onClick={() => close()}
          className={`${ICON_BUTTON} -mr-3 text-ink-300`}
        >
          <X size={22} />
        </button>
      </div>
      <Inside close={close}>{children}</Inside>
    </dialog>
  );
}

type Close = (then?: () => void) => void;

function Inside({
  close,
  children,
}: {
  close: Close;
  children: (close: Close) => ReactNode;
}) {
  return children(close);
}
