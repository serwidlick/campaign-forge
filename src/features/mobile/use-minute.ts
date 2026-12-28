import { useSyncExternalStore } from "react";

/** The time, once a minute: for "Away for 7 min". */
let now = Date.now();
const watching = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(onChange: () => void) {
  if (watching.size === 0) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      for (const watcher of watching) watcher();
    }, 30_000);
  }
  watching.add(onChange);
  return () => {
    watching.delete(onChange);
    if (watching.size === 0) clearInterval(timer);
  };
}

export function useMinute(): number {
  return useSyncExternalStore(subscribe, () => now);
}
