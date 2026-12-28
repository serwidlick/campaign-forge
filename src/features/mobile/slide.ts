import { flushSync } from "react-dom";

/**
 * Changes the screen with the slide a phone makes: forward to something
 * deeper, backward out of it. Where the browser can't, or the person asked
 * for less motion, the change is simply there.
 */
export function slide(direction: "forward" | "backward", update: () => void) {
  if (
    !document.startViewTransition ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  )
    return update();
  let changed = false;
  const change = () => {
    if (changed) return;
    changed = true;
    flushSync(update);
  };
  try {
    const transition = document.startViewTransition({
      update: change,
      types: [direction],
    });
    // Skipped, because the next one started or the app went to the back.
    transition.ready.catch(() => {});
  } catch {
    // An older WebView only takes a function.
    change();
  }
}
