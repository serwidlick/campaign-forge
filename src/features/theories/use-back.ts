import { useEffect, useEffectEvent } from "react";

/**
 * Back on a TV remote or a phone, and Escape on a keyboard, while the
 * theories are open. Without a listener Android's Back leaves the app.
 */
export function useBack(onBack: () => void) {
  const back = useEffectEvent(onBack);
  useEffect(() => {
    const display = window.campaignForgeDisplay;
    function key(event: KeyboardEvent) {
      if (event.key !== "Escape" && event.key !== "BrowserBack") return;
      // An open dialog closes itself, and so may a chat or a menu on top.
      if (event.defaultPrevented || document.querySelector("dialog[open]"))
        return;
      event.preventDefault();
      back();
    }
    window.addEventListener("keydown", key);
    if (display) {
      display.onmessage = () => {
        const dialogs = document.querySelectorAll("dialog[open]");
        const top = dialogs[dialogs.length - 1];
        // As Escape would: the dialog hears it and closes itself.
        if (top) top.dispatchEvent(new Event("cancel", { cancelable: true }));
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
