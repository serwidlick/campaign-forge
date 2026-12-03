/**
 * A person's card: opens out of their bubble when it is pressed, and holds
 * whatever sections are registered (card-sections.js), the header first.
 * Each section is its own block. Pinned sections (the header) share the
 * top row with the actions and the close button, and stay put while the
 * rest scroll; the conversation scrolls inside its own section, so the
 * card itself seldom does.
 * This file is only the frame: opening, closing and moving it, keeping it
 * placed, focus and keys, the live region, and the sections' life cycle.
 *
 * It is a non-modal dialog. The bubble that opened it gets
 * `aria-expanded`; Escape, the close button or the same bubble close it
 * and return focus to the bubble (or the eye, if the bubble is gone). A
 * press elsewhere closes it and leaves focus where the press put it.
 *
 * Header actions keep their buttons across repaints, so a focused one
 * stays focused while the roster ticks. One that asks first opens a small
 * question at the foot of the card: its choices and Cancel. Escape there
 * cancels the question, not the card.
 */

import {
  actionConfirm,
  actionLabel,
  cardActions,
  cardSections,
} from "./card-sections.js";
import * as motion from "./card-motion.js";
import { icon } from "./icons.js";
import { CARD_GAP, SHEET_BELOW, placeCard } from "./placement.js";

const FOCUSABLE =
  "button:not([disabled]), textarea:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex='-1'])";
/** How long "X has left" shows before the card folds away. */
const LEFT_NOTICE_MS = 1400;
/** How long an action's outcome stays on the card. */
const NOTE_MS = 6000;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export class Card {
  #host;
  #card = null;
  #pinned = null;
  #body = null;
  #actions = null;
  #live = null;
  #name = null;
  #entry = null;
  /** Section instances for the person shown, by section id. */
  #sections = new Map();
  /** Header action buttons by action id, kept across repaints. */
  #buttons = new Map();
  /** The question an action is asking: `{ id, panel }`, or null. */
  #asking = null;
  #note = null;
  #noteTimer = 0;
  #closing = null;
  #leaving = 0;

  /**
   * `host` is what the element lends the card: `layer` (where it goes),
   * `element` (where its events are dispatched), `tips` (hover-tip.js),
   * `area()`, `side()`,
   * `bubbleFor(key)`, `context(entry)`, `state(id)`,
   * `focusNext(key)` and `focusEye()`.
   */
  constructor(host) {
    this.#host = host;
  }

  /** The key of the person whose card is open, or null. */
  get key() {
    return this.#card ? this.#entry.key : null;
  }

  /** Whether `node` is inside the open card. */
  contains(node) {
    return Boolean(this.#card && node && this.#card.contains(node));
  }

  /** Opens `entry`'s card, or moves the open card to them. */
  open(entry, { focusComposer = false } = {}) {
    if (this.key === entry.key) return;
    this.#clearLeaving();
    if (this.#card) {
      const before = this.#card.getBoundingClientRect();
      this.#host.tips?.hide();
      this.#setExpanded(false);
      this.#unmountAll();
      this.#stopAsking({ focus: false });
      this.#clearNote();
      this.#entry = entry;
      this.#render();
      this.#body.scrollTop = 0;
      this.#place();
      motion.glide(this.#card, before, [this.#pinned, this.#body]);
      this.#setExpanded(true);
      this.#focusFirst(focusComposer);
      return;
    }
    // A card still folding away goes at once.
    this.#closing?.remove();
    this.#closing = null;
    this.#entry = entry;
    this.#build();
    this.#render();
    const origin = this.#place();
    motion.grow(this.#card, origin, [
      ...this.#pinned.children,
      ...this.#body.children,
    ]);
    this.#setExpanded(true);
    this.#focusFirst(focusComposer);
  }

  /** Closes the card. `focus` is "bubble" (keyboard and close button),
   *  or "none" (a press elsewhere keeps its own focus). */
  close({ focus = "bubble" } = {}) {
    if (!this.#card) return;
    this.#host.tips?.hide();
    clearTimeout(this.#leaving);
    this.#leaving = 0;
    const bubble = this.#host.bubbleFor(this.#entry.key);
    const card = this.#card;
    // Focus never drops to the page: a card closing with focus inside it
    // hands it back to the bubble (or the eye), however it was closed.
    if (focus === "none" && card.contains(card.getRootNode().activeElement)) {
      focus = "bubble";
    }
    this.#setExpanded(false);
    this.#unmountAll();
    clearTimeout(this.#noteTimer);
    this.#asking = null;
    this.#buttons.clear();
    const origin = bubble ? this.#originOf(bubble) : null;
    this.#card = null;
    this.#closing = card;
    motion.fold(card, origin, () => {
      card.remove();
      if (this.#closing === card) this.#closing = null;
    });
    if (focus === "bubble") this.#focusBubble(bubble);
  }

  /** Undoes "has left": the card moved to someone else, or they are back. */
  #clearLeaving() {
    clearTimeout(this.#leaving);
    this.#leaving = 0;
    if (!this.#body) return;
    for (const part of [this.#pinned, this.#body]) {
      part.inert = false;
      part.classList.remove("card-gone");
    }
    for (const note of this.#body.querySelectorAll(".card-left")) note.remove();
  }

  /** Brings the open card up to date: `entry` is the person as the roster
   *  now has them, or null if they left (the card says so, then folds). */
  refresh(entry) {
    if (!this.#card) return;
    if (entry && this.#leaving) this.#clearLeaving();
    if (!entry) {
      if (this.#leaving) return;
      this.#stopAsking({ focus: false });
      const name = this.#entry.name;
      // Inert drops focus to the page; keep it in the bubbles instead.
      if (this.#card.contains(this.#card.getRootNode().activeElement)) {
        this.#host.focusEye();
      }
      for (const part of [this.#pinned, this.#body]) {
        part.classList.add("card-gone");
        part.inert = true;
      }
      const note = el("p", "card-left", name + " has left the table.");
      this.#body.appendChild(note);
      this.announce(name + " has left the table.");
      this.#leaving = setTimeout(() => {
        this.#leaving = 0;
        this.close({ focus: "none" });
      }, LEFT_NOTICE_MS);
      return;
    }
    const active = this.#card.getRootNode().activeElement;
    const hadFocus = this.contains(active);
    this.#entry = entry;
    this.#render();
    this.#place();
    if (hadFocus && !this.contains(this.#card.getRootNode().activeElement)) {
      this.#focusFirst(false);
    }
    // A repaint of the bubble clears its card attributes; set them again.
    this.#setExpanded(true);
  }

  /** Keeps the card beside its bubble (after a resize, say). */
  reposition() {
    if (!this.#card) return;
    this.#place();
    this.#keepComposerVisible();
  }

  /** Says something through the card's polite live region. */
  announce(text) {
    if (!this.#live) return;
    this.#live.textContent = "";
    // A fresh node each time, so the same words are announced again.
    this.#live.appendChild(el("span", "", text));
  }

  /** Shows a short line at the foot of the card for a while (an action's
   *  outcome, say) and announces it. */
  note(text) {
    if (!this.#note || typeof text !== "string" || !text) return;
    clearTimeout(this.#noteTimer);
    this.#note.textContent = text;
    this.#note.hidden = false;
    this.announce(text);
    this.#noteTimer = setTimeout(() => this.#clearNote(), NOTE_MS);
  }

  #clearNote() {
    clearTimeout(this.#noteTimer);
    this.#noteTimer = 0;
    if (!this.#note) return;
    this.#note.hidden = true;
    this.#note.textContent = "";
  }

  #build() {
    const card = el("div", "card");
    card.id = "tp-card";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "false");
    card.setAttribute("aria-labelledby", "tp-card-name");
    const name = el("span", "sr-only");
    name.id = "tp-card-name";
    const top = el("div", "card-top");
    const actions = el("div", "card-actions");
    const close = el("button", "card-close");
    close.type = "button";
    close.setAttribute("aria-label", "Close");
    close.dataset.tip = "Close";
    close.appendChild(icon("x"));
    close.addEventListener("click", () => this.close());
    top.append(actions, close);
    const pinned = el("div", "card-pinned");
    const head = el("div", "card-head");
    head.append(pinned, top);
    const body = el("div", "card-body");
    // An action's outcome; the live region says it too.
    const note = el("p", "card-note");
    note.hidden = true;
    const live = el("div", "sr-only");
    live.setAttribute("aria-live", "polite");
    card.append(name, head, body, note, live);
    card.addEventListener("keydown", this.#onKey);
    this.#host.layer.appendChild(card);
    this.#card = card;
    this.#pinned = pinned;
    this.#body = body;
    this.#actions = actions;
    this.#note = note;
    this.#live = live;
    this.#name = name;
    this.#buttons.clear();
    this.#asking = null;
  }

  #render() {
    const entry = this.#entry;
    const ctx = this.#host.context(entry);
    this.#name.textContent = entry.self ? entry.name + " (you)" : entry.name;
    this.#renderActions(entry, ctx);
    // Sections, keyed by (section, person): a new person mounts afresh.
    const wanted = cardSections(entry, ctx);
    const ids = new Set(wanted.map((s) => s.id));
    for (const [id, instance] of this.#sections) {
      if (!ids.has(id)) this.#unmount(id, instance);
    }
    const placed = new Map([
      [this.#pinned, 0],
      [this.#body, 0],
    ]);
    wanted.forEach((def) => {
      let instance = this.#sections.get(def.id);
      if (!instance) {
        const root = el("section", "card-section section-" + def.id);
        const abort = new AbortController();
        instance = { def, root, abort, handle: null };
        try {
          instance.handle = def.mount(
            root,
            entry,
            this.#api(def.id, abort.signal),
          );
        } catch {
          return;
        }
        this.#sections.set(def.id, instance);
      }
      const parent = def.pinned ? this.#pinned : this.#body;
      const index = placed.get(parent);
      placed.set(parent, index + 1);
      if (parent.children[index] !== instance.root) {
        parent.insertBefore(instance.root, parent.children[index] ?? null);
      }
      try {
        def.update(instance.handle, entry, ctx);
      } catch {
        // One section's trouble never takes the card down.
      }
    });
  }

  /**
   * The header's buttons, one per action that applies, in registry order.
   * A button is kept (with its focus) while its action still applies; one
   * whose action no longer does takes any question it was asking with it.
   */
  #renderActions(entry, ctx) {
    const wanted = cardActions(entry, ctx);
    const ids = new Set(wanted.map((a) => a.id));
    for (const [id, button] of this.#buttons) {
      if (ids.has(id)) continue;
      const hadFocus = this.#card.getRootNode().activeElement === button;
      button.remove();
      this.#buttons.delete(id);
      if (this.#asking?.id === id) this.#stopAsking({ focus: false });
      if (hadFocus) this.#focusFirst();
    }
    wanted.forEach((action, index) => {
      let button = this.#buttons.get(action.id);
      if (!button) {
        button = el("button", "card-action");
        button.type = "button";
        button.dataset.action = action.id;
        if (action.icon) button.appendChild(icon(action.icon));
        button.addEventListener("click", () => this.#press(action.id));
        this.#buttons.set(action.id, button);
      }
      const label = actionLabel(action, entry, ctx);
      button.setAttribute("aria-label", label);
      button.dataset.tip = label;
      if (this.#actions.children[index] !== button) {
        this.#actions.insertBefore(
          button,
          this.#actions.children[index] ?? null,
        );
      }
    });
  }

  /** An action's button was pressed: ask first if it wants that. */
  #press(id) {
    const entry = this.#entry;
    if (!entry || this.#leaving) return;
    const ctx = this.#host.context(entry);
    const action = cardActions(entry, ctx).find((a) => a.id === id);
    if (!action) return;
    this.#clearNote();
    if (this.#asking) {
      const same = this.#asking.id === id;
      this.#stopAsking({ focus: false });
      if (same) return;
    }
    const ask = actionConfirm(action, entry, ctx);
    if (!ask) {
      this.#run(action, entry, null);
      return;
    }
    this.#ask(action, entry, ask);
  }

  #run(action, entry, choice) {
    try {
      action.run(entry, this.#api(action.id, null), choice);
    } catch {
      this.note("That did not work.");
    }
  }

  /** Opens the question at the foot of the card for `action`. */
  #ask(action, entry, ask) {
    const panel = el("div", "card-confirm");
    panel.setAttribute("role", "group");
    const text = el("p", "card-confirm-text", ask.text);
    text.id = "tp-card-confirm";
    panel.setAttribute("aria-labelledby", text.id);
    const row = el("div", "card-confirm-choices");
    const buttons = ask.choices.map((choice) => {
      const b = el(
        "button",
        "card-choice" + (choice.danger ? " danger" : ""),
        choice.label,
      );
      b.type = "button";
      b.addEventListener("click", () => {
        this.#stopAsking({ focus: true });
        if (this.#entry?.key === entry.key) this.#run(action, entry, choice);
      });
      return b;
    });
    const cancel = el("button", "card-choice", "Cancel");
    cancel.type = "button";
    cancel.addEventListener("click", () => this.#stopAsking({ focus: true }));
    row.append(...buttons, cancel);
    panel.append(text, row);
    this.#card.insertBefore(panel, this.#note);
    this.#asking = { id: action.id, panel };
    this.#place();
    // Cancel first whenever a choice cannot be undone.
    const safe = ask.choices.some((c) => c.danger) ? cancel : buttons[0];
    (safe ?? cancel).focus({ preventScroll: true });
    this.announce(ask.text);
  }

  /** Closes the question; with `focus`, back to the button that asked. */
  #stopAsking({ focus }) {
    const asking = this.#asking;
    if (!asking) return;
    this.#asking = null;
    const hadFocus = asking.panel.contains(
      this.#card?.getRootNode().activeElement ?? null,
    );
    asking.panel.remove();
    if (this.#card) this.#place();
    if (focus || hadFocus) {
      const button = this.#buttons.get(asking.id);
      if (button?.isConnected) button.focus({ preventScroll: true });
      else this.#focusFirst();
    }
  }

  #api(id, signal) {
    const element = this.#host.element;
    const key = this.#entry?.key;
    // An answer for a card that has since moved on is not shown.
    const reply = (text) => {
      if (this.#card && this.#entry?.key === key) this.note(text);
    };
    return {
      signal,
      motion,
      body: this.#body,
      state: (sid) => this.#host.state(sid),
      announce: (text) => this.announce(text),
      note: reply,
      emit: (name, detail) =>
        element.dispatchEvent(
          new CustomEvent("table-presence:" + name, {
            detail: { ...detail, section: id, reply },
            bubbles: true,
            composed: true,
          }),
        ),
    };
  }

  #unmount(id, instance) {
    instance.abort.abort();
    try {
      instance.def.unmount(instance.handle);
    } catch {
      // Leaving anyway.
    }
    instance.root.remove();
    this.#sections.delete(id);
  }

  #unmountAll() {
    for (const [id, instance] of [...this.#sections]) {
      this.#unmount(id, instance);
    }
  }

  #originOf(bubble) {
    const card = this.#card.getBoundingClientRect();
    const b = bubble.getBoundingClientRect();
    return {
      x: b.left + b.width / 2 - card.left,
      y: b.top + b.height / 2 - card.top,
    };
  }

  /** Places the card beside its bubble; returns the point it grows from. */
  #place() {
    const card = this.#card;
    const bubble = this.#host.bubbleFor(this.#entry.key);
    const area = this.#host.area();
    // Take the final shape first (a sheet on a narrow screen, never taller
    // than what is on screen, a phone's keyboard included), then measure:
    // the conversation scrolls inside whatever is left.
    const sheet = area.width < SHEET_BELOW;
    card.classList.toggle("sheet", sheet);
    card.style.width = sheet
      ? Math.max(0, area.width - 2 * CARD_GAP) + "px"
      : "";
    card.style.setProperty(
      "--tp-card-max-height",
      Math.max(0, area.height - 2 * CARD_GAP) + "px",
    );
    const size = { width: card.offsetWidth, height: card.offsetHeight };
    // Where the bubble is laid out, not where an animation shows it this
    // frame: a slide that has just started would put the card a step off.
    const rect = bubble
      ? (this.#host.rectOf?.(bubble) ?? bubble.getBoundingClientRect())
      : {
          left: area.left + area.width / 2,
          top: area.top + area.height / 2,
          width: 0,
          height: 0,
        };
    const spot = placeCard(area, rect, this.#host.side(), size);
    card.style.left = Math.round(spot.x) + "px";
    card.style.top = Math.round(spot.y) + "px";
    // Once the card has settled: a shown tip's words may have changed
    // (make GM, revoke GM), its button moved with the card, or gone.
    this.#host.tips?.refresh();
    return bubble ? spot.origin : null;
  }

  #setExpanded(open) {
    const bubble = this.#entry && this.#host.bubbleFor(this.#entry.key);
    if (!bubble) return;
    if (open) {
      bubble.setAttribute("aria-expanded", "true");
      bubble.setAttribute("aria-controls", "tp-card");
    } else {
      bubble.removeAttribute("aria-expanded");
      bubble.removeAttribute("aria-controls");
    }
  }

  #focusables() {
    return [...this.#card.querySelectorAll(FOCUSABLE)].filter(
      (n) => !n.closest("[inert]"),
    );
  }

  #focusFirst(focusComposer) {
    const preferred = focusComposer
      ? this.#card.querySelector("[data-autofocus]:not([disabled])")
      : null;
    (preferred ?? this.#card.querySelector(".card-close"))?.focus({
      preventScroll: true,
    });
    // The card put focus there, often while it is still growing into
    // place: no tip, which would be measured mid-flight and left behind.
    this.#host.tips?.hide();
    if (preferred) this.#keepComposerVisible();
  }

  #focusBubble(bubble) {
    if (bubble?.isConnected) bubble.focus();
    else this.#host.focusEye();
  }

  #keepComposerVisible() {
    const active = this.#card.getRootNode().activeElement;
    const composer = this.contains(active) && active.closest(".composer");
    if (!composer) return;
    const body = this.#body.getBoundingClientRect();
    const box = composer.getBoundingClientRect();
    if (box.top < body.top) this.#body.scrollTop += box.top - body.top;
    else if (box.bottom > body.bottom)
      this.#body.scrollTop += box.bottom - body.bottom;
  }

  #onKey = (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      event.preventDefault();
      if (this.#asking) this.#stopAsking({ focus: true });
      else this.close();
      return;
    }
    if (event.key !== "Tab") return;
    const all = this.#focusables();
    if (!all.length) return;
    const active = this.#card.getRootNode().activeElement;
    if (event.shiftKey && active === all[0]) {
      event.preventDefault();
      this.#focusBubble(this.#host.bubbleFor(this.#entry.key));
    } else if (!event.shiftKey && active === all.at(-1)) {
      // On to the next bubble if there is one; past the last, Tab leaves
      // the bubbles altogether (a non-modal card traps nothing).
      if (this.#host.focusNext(this.#entry.key)) event.preventDefault();
    }
  };
}
