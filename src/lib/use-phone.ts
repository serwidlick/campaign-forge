import { useSyncExternalStore } from "react";

import { isMobile, isTv } from "@/lib/platform";

/** Where Android draws the line between phones and tablets, in dp. */
const TABLET = 600;

function subscribe(onChange: () => void) {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

/** The screen's shorter side, not the window's: turning the phone or opening
 *  the keyboard must not change the layout under someone's hands. */
function isPhone() {
  return (
    isMobile &&
    !isTv &&
    Math.min(window.screen.width, window.screen.height) < TABLET
  );
}

/**
 * The mobile app on a phone, which has screens of its own
 * (src/features/mobile/). Tablets, TVs, the desktop app and a narrow desktop
 * window all keep the shared player view. A folding phone changes size.
 */
export function usePhone(): boolean {
  return useSyncExternalStore(subscribe, isPhone, () => false);
}
