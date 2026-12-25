import { useEffect, useEffectEvent } from "react";

/**
 * Back on the remote (Escape on a keyboard) while a screen below the
 * first one is open. Without a listener, Android's Back leaves the app,
 * which is right for the first screen only.
 */
export function useRemoteBack(onBack: () => void) {
  const back = useEffectEvent(onBack);
  useEffect(() => {
    const display = window.campaignForgeDisplay;
    function key(event: KeyboardEvent) {
      if (event.key !== "Escape" && event.key !== "BrowserBack") return;
      if (event.defaultPrevented) return;
      event.preventDefault();
      back();
    }
    window.addEventListener("keydown", key);
    if (display) {
      display.onmessage = () => back();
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
