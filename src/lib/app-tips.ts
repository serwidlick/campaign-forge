import { HoverTips } from "@/lib/presence/hover-tip.js";

/** Keeps a tip this far from the window's edges. */
const EDGE = 6;

/**
 * Every `title` in the app shows as an instant, themed tip (the same one
 * the table's bubbles use) instead of the browser's slow tooltip. Called
 * once, before the first render; the look is site/tips.css.
 */
export function installAppTips(): HoverTips {
  return new HoverTips(
    document,
    document.body,
    () => ({
      left: EDGE,
      top: EDGE,
      right: window.innerWidth - EDGE,
      bottom: window.innerHeight - EDGE,
    }),
    { titles: true },
  );
}
