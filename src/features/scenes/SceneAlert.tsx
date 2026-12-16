import { X } from "lucide-react";
import type { ReactNode } from "react";

// Warnings and errors float beside the controls that raised them. Keep the
// artboard and any pointer capture in place while the GM reads the message.
export function SceneAlert({
  message,
  dismiss,
  dismissLabel = "Dismiss",
  tone = "error",
  inline = false,
}: {
  message: ReactNode;
  dismiss: () => void;
  dismissLabel?: string;
  tone?: "error" | "warning";
  inline?: boolean;
}) {
  return (
    <div
      role="alert"
      className={
        "flex w-fit shrink-0 items-start gap-2 rounded-lg border bg-ink-900 p-3 text-xs shadow-lg " +
        (tone === "warning"
          ? "border-amber-400/40 text-amber-200 "
          : "border-red-400/40 text-red-300 ") +
        (inline
          ? "max-w-full"
          : "absolute top-3 right-3 z-10 max-h-[30dvh] max-w-[min(28rem,calc(100%-1.5rem))] overflow-auto overscroll-contain")
      }
    >
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{message}</span>
      <button
        type="button"
        aria-label={dismissLabel}
        className="sticky top-0 shrink-0 rounded p-1 hover:bg-ink-700"
        onClick={dismiss}
      >
        <X size={14} />
      </button>
    </div>
  );
}
