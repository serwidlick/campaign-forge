import { useEffect, useEffectEvent, useRef } from "react";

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

interface Layer {
  open: boolean;
  back: () => void;
}

/** The screens that take Back, in the order they appeared. */
const layers: Layer[] = [];
let listening = false;

const top = () => layers.filter((layer) => layer.open).at(-1);

function onKey(event: KeyboardEvent) {
  if (event.key !== "Escape" && event.key !== "BrowserBack") return;
  if (event.defaultPrevented) return;
  const dialog = topDialog();
  if (dialog) {
    // The browser cancels it on Escape by itself.
    if (event.key === "BrowserBack") cancel(dialog);
    return;
  }
  event.preventDefault();
  top()?.back();
}

function onMessage() {
  const dialog = topDialog();
  if (dialog) cancel(dialog);
  else top()?.back();
}

/** Listens while a layer is open. Android leaves the app otherwise. */
function update() {
  const wanted = top() !== undefined;
  if (wanted === listening) return;
  listening = wanted;
  const display = window.campaignForgeDisplay;
  if (wanted) window.addEventListener("keydown", onKey);
  else window.removeEventListener("keydown", onKey);
  if (!display) return;
  display.onmessage = wanted ? onMessage : null;
  display.postMessage(wanted ? "lobby" : "exit");
}

/**
 * Back on the remote or the phone (Escape on a keyboard) while a screen
 * below the first one is `open`. Without a listener, Android's Back leaves
 * the app, which is right for the first screen only. Of several screens the
 * one that appeared last goes first, and a dialog that lies over them all,
 * such as the player's Pause, before that.
 */
export function useRemoteBack(onBack: () => void, open = true) {
  const back = useEffectEvent(onBack);
  const mine = useRef<Layer>(null);
  useEffect(() => {
    const layer = { open: false, back: () => back() };
    mine.current = layer;
    layers.push(layer);
    return () => {
      layers.splice(layers.indexOf(layer), 1);
      update();
    };
  }, []);
  useEffect(() => {
    if (mine.current) mine.current.open = open;
    update();
  }, [open]);
}
