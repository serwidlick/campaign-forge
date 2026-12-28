import type { CaptureSpot } from "@/stores/capture-store";

/**
 * Which box Ctrl+J (or Cmd+J) opens, or null to leave the key alone. Behind
 * a modal dialog the strip cannot be used, so only a dialog with a Capture
 * button of its own takes the shortcut.
 */
export function shortcutSpot(
  event: Pick<
    KeyboardEvent,
    "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "defaultPrevented"
  >,
): CaptureSpot | null {
  if (
    event.defaultPrevented ||
    event.altKey ||
    event.shiftKey ||
    event.ctrlKey === event.metaKey ||
    event.key.toLowerCase() !== "j"
  )
    return null;
  const dialogs = document.querySelectorAll(
    'dialog[open], [aria-modal="true"]',
  );
  const top = dialogs[dialogs.length - 1];
  if (!top) return "strip";
  return top.querySelector("[data-capture-spot]") ? "dialog" : null;
}
