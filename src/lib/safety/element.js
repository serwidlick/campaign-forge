/**
 * <table-safety>: a slim bar with **Safety** and **Pause**, which a page
 * keeps above everything the player opens, and the dialogs behind them.
 *
 * It is ordinary light DOM, unlike the games: a TV's remote moves between
 * the page's own controls (`tv-navigation.ts`) and can't see into a shadow
 * root. Dialogs are native and modal, moved to the end of the page as they
 * open, so they lie over anything already up. Names and entries only ever
 * go in as text, and nothing sets a style attribute, which the phone page's
 * content policy forbids.
 */

import { el, fill } from "../games/dom.js";
import { roundForm } from "./round-form.js";
import * as words from "./wording.js";

export const TAG = "table-safety";

/** How far down the page the bar reaches, for whatever fills the rest. */
const BOTTOM = "--table-safety-bottom";

let titles = 0;

/** The store that keeps the logic is also loaded where there is no page. */
const Base = globalThis.HTMLElement ?? class {};

export class TableSafetyElement extends Base {
  #control = null;
  #bar;
  #status;
  #buttons;
  #dialog;
  #barKey = "";
  #dialogKey = "";
  /** Where Back closes the dialog: a history entry stands for it. */
  #entry = false;
  #skipPop = false;
  #resized = null;

  /** A TV seated as a player: the confirmation says who can see it. */
  tv = false;
  /** Whether the device's Back should close a dialog (the Android app). */
  back = false;

  constructor() {
    super();
    this.#status = el("span", { class: "cfs-status", role: "status" });
    this.#buttons = el("span", { class: "cfs-buttons" });
    this.#bar = el(
      "div",
      { class: "cfs-bar", hidden: true },
      this.#status,
      this.#buttons,
    );
    this.#dialog = el("dialog", { class: "cfs-dialog" });
    this.#dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      this.#dismiss();
    });
    // A browser may close it without asking (a second Escape). The event
    // comes late: by then the next thing to say may be up, and must stay.
    this.#dialog.addEventListener("close", () => {
      if (this.#dialogKey && !this.#dialog.open) this.#dismiss();
    });
  }

  connectedCallback() {
    // The remote reaches the bar even while a panel keeps focus to itself.
    this.setAttribute("data-tv-always", "");
    if (!this.#bar.isConnected) this.append(this.#bar);
    window.addEventListener("popstate", this.#onPop);
    // A viewer that fills the window leaves the bar in reach: it starts
    // where the bar ends (`PdfViewer.tsx`).
    this.#resized ??= new ResizeObserver(() => this.#measure());
    this.#resized.observe(this);
    this.paint();
  }

  disconnectedCallback() {
    window.removeEventListener("popstate", this.#onPop);
    this.#resized?.disconnect();
    document.documentElement.style.removeProperty(BOTTOM);
    this.#close();
    this.#dialog.remove();
  }

  #measure() {
    const bottom = this.hidden ? 0 : this.getBoundingClientRect().bottom;
    document.documentElement.style.setProperty(
      BOTTOM,
      Math.max(0, bottom) + "px",
    );
  }

  /** The `TableSafety` to show; null hides everything. */
  setControl(control) {
    this.#control = control;
    this.paint();
  }

  paint() {
    if (!this.isConnected) return;
    this.#paintBar();
    this.#paintDialog();
  }

  #paintBar() {
    const c = this.#control;
    const frame = c?.pause.frame;
    this.#bar.hidden = !frame;
    this.hidden = !frame;
    if (!frame) return;
    const { pause, round } = c;
    const folded = pause.paused;
    this.#bar.classList.toggle("cfs-is-paused", folded);
    let status = "";
    if (folded) status = words.PAUSED_TITLE;
    else if (!frame.pauseEnabled) status = words.OFF_TEXT;
    else if (pause.resumed) status = words.RESUMED;
    else if (round.error && !round.id) status = round.error;
    if (this.#status.textContent !== status) this.#status.textContent = status;
    const asks = round.id !== null && round.phase !== "sent";
    const key = JSON.stringify([folded, frame.pauseEnabled, asks]);
    if (key === this.#barKey) return;
    this.#barKey = key;
    const button = (label, onclick, primary) =>
      el(
        "button",
        {
          type: "button",
          class: primary ? "cfs-btn cfs-pause" : "cfs-btn",
          onclick,
        },
        label,
      );
    // Repainted only when the set of buttons changes, so a remote's focus
    // isn't lost to a frame that changes nothing here.
    const refocus = this.#buttons.contains(document.activeElement);
    fill(
      this.#buttons,
      asks && button("Answer the GM", () => round.show(true)),
      button("Safety", () => pause.showList()),
      (folded || frame.pauseEnabled) &&
        button(folded ? "Show message" : "Pause", () => pause.press(), true),
    );
    if (refocus) this.#buttons.lastElementChild?.focus();
  }

  /** What the dialog shows, the pause before anything else. */
  #content() {
    const c = this.#control;
    if (!c?.pause.frame) return null;
    const { pause, round } = c;
    const frame = pause.frame;
    const people = frame.canPause;
    switch (pause.panel) {
      case "confirm":
        return {
          key: `confirm:${Math.min(people, 3)}`,
          paint: () => [
            this.#heading(words.CONFIRM_TITLE),
            words.confirmText(people, this.tv).map((t) => el("p", {}, t)),
            el(
              "details",
              {},
              el("summary", {}, words.PRIVACY_TITLE),
              el("p", {}, words.PRIVACY_TEXT),
            ),
            this.#actions(
              ["Cancel", () => pause.dismiss()],
              ["Pause for everyone", () => pause.confirm(), true],
            ),
          ],
        };
      case "paused":
        return this.#message(
          `paused:${frame.pause?.id}`,
          words.PAUSED_TITLE,
          words.PAUSED_PLAYER,
          "Keep reading",
        );
      case "offline":
        return this.#message(
          "offline",
          words.OFFLINE_TITLE,
          words.OFFLINE_TEXT,
        );
      case "unsure":
        return this.#message("unsure", words.UNSURE_TITLE, words.UNSURE_TEXT);
      case "off":
        return this.#message("off", words.OFF_TITLE, words.OFF_TEXT);
    }
    if (round.shown && round.id) {
      return {
        key: `round:${round.id}:${round.phase}:${round.error}:${people <= 1}`,
        paint: () => roundForm(round, people, (t) => this.#heading(t)),
      };
    }
    if (pause.panel === "list") {
      return {
        key: `list:${JSON.stringify([frame.listed, frame.lines, frame.veils, frame.pauseEnabled])}`,
        paint: () => [
          this.#heading("Safety"),
          frame.listed
            ? [
                this.#entries("Lines", words.LINES_HELP, frame.lines),
                this.#entries("Veils", words.VEILS_HELP, frame.veils),
              ]
            : el("p", {}, words.NOT_LISTED),
          !frame.pauseEnabled && el("p", {}, words.OFF_TEXT),
          this.#actions(["Close", () => pause.dismiss()]),
        ],
      };
    }
    return null;
  }

  #paintDialog() {
    const content = this.#content();
    if (!content) {
      this.#close();
      return;
    }
    if (content.key === this.#dialogKey) return;
    // The same form in its next state keeps the caret where it is.
    this.#dialogKey = content.key;
    // For stylesheets: "confirm", "paused", "list", "round"…
    this.#dialog.dataset.panel = content.key.split(":")[0];
    fill(this.#dialog, content.paint());
    const heading = this.#dialog.querySelector("h2");
    if (heading) this.#dialog.setAttribute("aria-labelledby", heading.id);
    if (!this.#dialog.open) {
      document.body.append(this.#dialog);
      this.#dialog.showModal();
      this.#addEntry();
    }
    this.#dialog.scrollTop = 0;
    // The heading, never a button: a dialog that opens while someone is
    // typing must not take their next key as an answer.
    heading?.focus({ preventScroll: true });
  }

  /** Not while the last dialog's entry is still on its way out: going
   *  back takes a moment, and would take this one instead. */
  #addEntry() {
    if (!this.back || this.#entry || this.#skipPop) return;
    this.#entry = true;
    history.pushState({ cfSafety: true }, "");
  }

  #close() {
    this.#dialogKey = "";
    if (this.#dialog.open) this.#dialog.close();
    if (this.#entry) {
      this.#entry = false;
      this.#skipPop = true;
      history.back();
    }
  }

  #onPop = () => {
    if (this.#skipPop) {
      this.#skipPop = false;
      if (this.#dialog.open) this.#addEntry();
      return;
    }
    if (!this.#entry) return;
    this.#entry = false;
    this.#dismiss();
  };

  #dismiss() {
    const c = this.#control;
    if (!c) return;
    // The round's form may be waiting under the pause.
    if (c.pause.panel && !(c.pause.panel === "list" && c.round.shown))
      c.pause.dismiss();
    else c.round.show(false);
    // Still something to show, under a dialog the browser closed.
    if (this.#dialogKey && !this.#dialog.open) {
      this.#dialogKey = "";
      this.paint();
    }
  }

  #heading(text) {
    titles += 1;
    return el("h2", { id: `cfs-title-${titles}`, tabindex: "-1" }, text);
  }

  #message(key, title, text, done = "Close") {
    return {
      key,
      paint: () => [
        this.#heading(title),
        el("p", {}, text),
        this.#actions([done, () => this.#control?.pause.dismiss()]),
      ],
    };
  }

  #actions(...buttons) {
    return el(
      "div",
      { class: "cfs-actions" },
      buttons.map(([label, onclick, primary]) =>
        el(
          "button",
          {
            type: "button",
            class: primary ? "cfs-btn cfs-primary" : "cfs-btn",
            onclick,
          },
          label,
        ),
      ),
    );
  }

  #entries(title, help, entries) {
    return el(
      "section",
      {},
      el("h3", {}, title),
      el("p", { class: "cfs-muted" }, help),
      entries.length
        ? el(
            "ul",
            {},
            entries.map((text) => el("li", { dir: "auto" }, text)),
          )
        : el("p", {}, words.LIST_EMPTY),
    );
  }
}

/** Mounts the element in `parent`, with its stylesheet once per page. */
export function mountTableSafety({
  stylesheet = "/table-safety.css",
  parent,
  tv = false,
  back = false,
  docked = false,
}) {
  if (!customElements.get(TAG)) customElements.define(TAG, TableSafetyElement);
  if (!document.querySelector("link[data-table-safety]")) {
    document.head.append(
      el("link", {
        rel: "stylesheet",
        href: stylesheet,
        "data-table-safety": true,
      }),
    );
  }
  const node = document.createElement(TAG);
  node.tv = tv;
  node.back = back;
  // A strip of its own across the window, rather than a row in a header.
  node.classList.toggle("cfs-docked", docked);
  parent.append(node);
  return node;
}
