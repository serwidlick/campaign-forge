import "./mobile.css";

import { useEffect } from "react";

/** A keyboard takes at least this much of the screen. */
const KEYBOARD_PX = 150;
/** Less than this above it, and a screen's header and what is being typed
 *  don't fit together: a phone held sideways. */
const LOW_PX = 240;

/** Keys that move the focus. Typing and Back don't. */
const MOVES = /^(Tab|Arrow(Up|Down|Left|Right))$/;

/**
 * Marks the page for the phone's styles while its screens are up, and says
 * how much of it the keyboard covers, and whether somebody moves around with
 * keys: `:focus-visible` alone also frames a button after a swipe or Back. A WebView that draws edge to edge does
 * not get smaller for the keyboard; only its visual viewport does.
 */
export function usePhoneLook() {
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.phone = "";
    const viewport = window.visualViewport;
    let width = 0;
    let tallest = 0;
    let last = 0;
    let upright = false;
    const measure = () => {
      if (!viewport || viewport.scale > 1.01) return;
      if (window.innerWidth !== width) {
        // Turned with the keyboard open: what was its width is its height.
        const portrait = screen.width < screen.height;
        tallest = portrait === upright ? 0 : width;
        upright = portrait;
        width = window.innerWidth;
      }
      const { height, offsetTop } = viewport;
      tallest = Math.max(tallest, height);
      const covered = Math.max(0, window.innerHeight - height - offsetTop);
      root.style.setProperty("--phone-height", `${height}px`);
      root.style.setProperty("--phone-shift", `${offsetTop}px`);
      root.style.setProperty("--phone-keyboard", `${covered}px`);
      const keyboard = tallest - height > KEYBOARD_PX;
      root.toggleAttribute("data-keyboard", keyboard);
      root.toggleAttribute("data-low", keyboard && height < LOW_PX);
      if (height === last) return;
      last = height;
      // The browser stops at the caret, with half of the field cut off.
      const field = document.activeElement;
      if (field?.matches("[data-low] input"))
        field.scrollIntoView({ block: "nearest" });
    };
    const onKey = ({ key }: KeyboardEvent) => {
      if (MOVES.test(key)) root.dataset.keys = "";
    };
    const onPointer = () => delete root.dataset.keys;
    measure();
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPointer, true);
    viewport?.addEventListener("resize", measure);
    viewport?.addEventListener("scroll", measure);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPointer, true);
      viewport?.removeEventListener("resize", measure);
      viewport?.removeEventListener("scroll", measure);
      delete root.dataset.phone;
      delete root.dataset.keyboard;
      delete root.dataset.low;
      delete root.dataset.keys;
      for (const name of ["height", "shift", "keyboard"])
        root.style.removeProperty(`--phone-${name}`);
    };
  }, []);
}
