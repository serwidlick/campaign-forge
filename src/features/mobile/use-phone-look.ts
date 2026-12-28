import "./mobile.css";

import { useEffect } from "react";

/** A keyboard takes at least this much of the screen. */
const KEYBOARD_PX = 150;

/**
 * Marks the page for the phone's styles while its screens are up, and says
 * how much of it the keyboard covers. A WebView that draws edge to edge does
 * not get smaller for the keyboard; only its visual viewport does.
 */
export function usePhoneLook() {
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.phone = "";
    const viewport = window.visualViewport;
    let width = 0;
    let tallest = 0;
    const measure = () => {
      if (!viewport || viewport.scale > 1.01) return;
      if (window.innerWidth !== width) {
        width = window.innerWidth;
        tallest = 0;
      }
      const { height, offsetTop } = viewport;
      tallest = Math.max(tallest, height);
      const covered = Math.max(0, window.innerHeight - height - offsetTop);
      root.style.setProperty("--phone-height", `${height}px`);
      root.style.setProperty("--phone-shift", `${offsetTop}px`);
      root.style.setProperty("--phone-keyboard", `${covered}px`);
      if (tallest - height > KEYBOARD_PX) root.dataset.keyboard = "";
      else delete root.dataset.keyboard;
    };
    measure();
    viewport?.addEventListener("resize", measure);
    viewport?.addEventListener("scroll", measure);
    return () => {
      viewport?.removeEventListener("resize", measure);
      viewport?.removeEventListener("scroll", measure);
      delete root.dataset.phone;
      delete root.dataset.keyboard;
      for (const name of ["height", "shift", "keyboard"])
        root.style.removeProperty(`--phone-${name}`);
    };
  }, []);
}
