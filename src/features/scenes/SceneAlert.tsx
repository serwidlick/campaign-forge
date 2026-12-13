import { X } from "lucide-react";

// Transient failures float beside the controls that raised them. Keep the
// artboard and any pointer capture in place while the GM reads the message.
export function SceneAlert({
  message,
  dismiss,
  above = false,
}: {
  message: string;
  dismiss: () => void;
  above?: boolean;
}) {
  return (
    <div
      role="alert"
      className={
        "absolute right-3 z-10 flex max-h-[30dvh] w-fit max-w-[min(28rem,calc(100%-1.5rem))] items-start gap-2 overflow-auto overscroll-contain rounded-lg border border-red-400/40 bg-ink-900 p-3 text-xs text-red-300 shadow-lg " +
        (above ? "bottom-full mb-2" : "top-3")
      }
    >
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{message}</span>
      <button
        type="button"
        aria-label="Dismiss"
        className="sticky top-0 shrink-0 rounded p-1 hover:bg-ink-700"
        onClick={dismiss}
      >
        <X size={14} />
      </button>
    </div>
  );
}
