import { useEffect, useEffectEvent } from "react";

/** The modal dialog on top, if one is open: Back belongs to it. */
function topDialog(): HTMLDialogElement | undefined {
  // The one on top took the focus when it opened, wherever it is in the page.
  return (
    document.activeElement?.closest<HTMLDialogElement>("dialog[open]") ??
    [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].at(-1)
  );
}

/** Asks a dialog to close, as Escape would. */
function cancel(dialog: HTMLDialogElement) {
  if (dialog.dispatchEvent(new Event("cancel", { cancelable: true })))
    dialog.close();
}

/**
 * Back on the remote (Escape on a keyboard) while a screen below the
 * first one is open. Without a listener, Android's Back leaves the app,
 * which is right for the first screen only. A dialog that lies over the
 * screen, such as the player's Pause, goes first.
 */
export function useRemoteBack(onBack: () => void) {
  const back = useEffectEvent(onBack);
  useEffect(() => {
    const display = window.campaignForgeDisplay;
    function key(event: KeyboardEvent) {
      if (event.key !== "Escape" && event.key !== "BrowserBack") return;
      if (event.defaultPrevented) return;
      const dialog = topDialog();
      if (dialog) {
        // The browser cancels it on Escape by itself.
        if (event.key === "BrowserBack") cancel(dialog);
        return;
      }
      event.preventDefault();
      back();
    }
    window.addEventListener("keydown", key);
    if (display) {
      display.onmessage = () => {
        const dialog = topDialog();
        if (dialog) cancel(dialog);
        else back();
      };
      display.postMessage("lobby");
    }
    return () => {
      window.removeEventListener("keydown", key);
      if (display) {
        display.onmessage = null;
        display.postMessage("exit");
      }
    };
  }, []);
}
