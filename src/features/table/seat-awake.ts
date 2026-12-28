/**
 * Keeps a seated player's screen on, in the Android app, if they ask for it. A phone that sleeps
 * stops its page, so it could neither buzz for a turn nor show a roll request.
 *
 * `MainActivity.kt` holds the lock while the last message was "on", next to
 * the display mode's own one. A browser at the table cannot do this: the
 * Screen Wake Lock API needs a secure page.
 */
import { create } from "zustand";

import { useTableStore } from "@/stores/table-store";

const KEY = "cf.keepScreenOn";

/** Out of reach for this long, the table is probably gone for the night. */
export const GIVE_UP_MS = 5 * 60_000;

function load(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

/** This device's own choice, off until the player switches it on. */
export const useKeepScreenOn = create<{
  on: boolean;
  set: (on: boolean) => void;
}>((set) => ({
  on: load(),
  set(on) {
    set({ on });
    try {
      localStorage.setItem(KEY, on ? "1" : "0");
    } catch {
      // Without storage the choice lasts until the app closes.
    }
  },
}));

/** Whether this app can keep the screen on at all. */
export const canKeepScreenOn = () => window.campaignForgeAwake !== undefined;

/** Follows the seat and the setting for as long as the page lives. Returns
 *  a way to stop, for tests. */
export function keepSeatAwake(): () => void {
  let sent = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let gaveUp = false;

  function send(message: "on" | "off") {
    if (message === sent) return;
    sent = message;
    window.campaignForgeAwake?.postMessage(message);
  }

  function update() {
    const { session, connection } = useTableStore.getState();
    // A GM's device has no player view on a phone, only a way out.
    const seated = session !== null && !session.gm;
    if (!seated || connection === "connected") {
      clearTimeout(timer);
      timer = undefined;
      gaveUp = false;
    } else {
      timer ??= setTimeout(() => {
        gaveUp = true;
        update();
      }, GIVE_UP_MS);
    }
    send(seated && !gaveUp && useKeepScreenOn.getState().on ? "on" : "off");
  }

  // Sends "off" first: a WebView reload can replace a seated page.
  update();
  const stops = [
    useTableStore.subscribe(update),
    useKeepScreenOn.subscribe(update),
  ];
  return () => {
    clearTimeout(timer);
    for (const stop of stops) stop();
  };
}
