/**
 * <table-rolls>: the card for roll requests, which a page keeps along its
 * bottom edge, clear of the bubbles. It takes room of its own instead of
 * covering the page, and never the keyboard: only a press inside it moves
 * the focus. While it has the focus it sits on top of a phone's keyboard,
 * which would otherwise cover it.
 *
 * Ordinary light DOM like <table-safety>, so a TV's remote reaches it.
 * Labels and names only ever go in as text.
 */

import { el, fill } from "../games/dom.js";
import * as words from "./wording.js";

export const TAG = "table-rolls";

/** How much of the window's bottom the card and the bubbles below it take,
 *  or 0px while nothing is up. */
const INSET = "--table-rolls-inset";

let fields = 0;

/** The store that keeps the logic is also loaded where there is no page. */
const Base = globalThis.HTMLElement ?? class {};

export class TableRollsElement extends Base {
  #control = null;
  #tab;
  #card;
  #list;
  #others;
  #foot;
  /** Not now is beside the only request rather than below them all. */
  #alone = false;
  #news;
  /** The last news written, by the control's count. */
  #told = 0;
  /** Item nodes by target, so a frame never rebuilds one being used. */
  #nodes = new Map();
  #othersKey = "";
  #resized = null;
  /** How far it is moved up, for a keyboard. */
  #up = 0;

  constructor() {
    super();
    this.#news = el("p", { class: "cfr-news", role: "status" });
    this.#tab = el("button", {
      type: "button",
      class: "cfr-btn cfr-tab",
      hidden: true,
      onclick: () => {
        this.#control?.unfold();
        this.#card.querySelector("button, input")?.focus();
      },
    });
    this.#list = el("div", { class: "cfr-items" });
    this.#others = el("div", { class: "cfr-others" });
    this.#foot = el("div", { class: "cfr-foot" }, this.#notNow());
    this.#card = el(
      "section",
      { class: "cfr-card", "aria-label": "Rolls", hidden: true },
      this.#list,
      this.#others,
      this.#foot,
    );
  }

  connectedCallback() {
    this.setAttribute("data-tv-always", "");
    if (!this.#card.isConnected) this.append(this.#news, this.#tab, this.#card);
    this.#resized ??= new ResizeObserver(() => {
      this.#measure();
      this.#reveal();
    });
    this.#resized.observe(this);
    this.#resized.observe(this.#card);
    this.addEventListener("focusin", this.#lift);
    this.addEventListener("focusout", this.#lift);
    globalThis.visualViewport?.addEventListener("resize", this.#lift);
    globalThis.visualViewport?.addEventListener("scroll", this.#lift);
    this.paint();
  }

  disconnectedCallback() {
    this.#resized?.disconnect();
    this.removeEventListener("focusin", this.#lift);
    this.removeEventListener("focusout", this.#lift);
    globalThis.visualViewport?.removeEventListener("resize", this.#lift);
    globalThis.visualViewport?.removeEventListener("scroll", this.#lift);
    document.documentElement.style.removeProperty(INSET);
  }

  /** Android lays its keyboard over the page without making the page any
   *  shorter, so the card moves up by what is covered of it: nothing in a
   *  layout that makes way by itself, as the app has on a phone. A page zoomed in with
   *  two fingers is left alone, and so is a field outside the card. A press
   *  on a button takes the focus before it counts as a click, so the card must
   *  not move for that: only a field brings it up. */
  #lift = (event) => {
    const view = globalThis.visualViewport;
    if (!view) return;
    if (this.contains(event.relatedTarget ?? null)) return this.#reveal();
    const field = document.activeElement;
    const covered =
      this.contains(field) &&
      (this.#up || field.matches("input")) &&
      view.scale < 1.05
        ? this.getBoundingClientRect().bottom +
          this.#up -
          view.offsetTop -
          view.height
        : 0;
    const up = Math.max(0, Math.round(covered));
    this.#up = up;
    this.style.transform = up ? `translateY(${-up}px)` : "";
    this.#card.style.maxHeight = up ? `min(50dvh, ${view.height}px)` : "";
    this.#measure();
    this.#reveal();
  };

  /** Scrolls the card to the field being typed in, with its buttons, which
   *  come before the title when not all of it fits. The phone app makes the card shorter for the keyboard instead of
   *  moving it, and no browser scrolls to the field for that. */
  #reveal() {
    const field = document.activeElement;
    if (!field?.matches("input") || !this.#card.contains(field)) return;
    // The last one counts most.
    for (const part of [field.closest(".cfr-item"), field]) {
      const { top, bottom } = part.getBoundingClientRect();
      const card = this.#card.getBoundingClientRect();
      // Not now lies over the end of the card, or is further down.
      const end = this.#foot.hidden
        ? card.bottom
        : Math.min(card.bottom, this.#foot.getBoundingClientRect().top);
      const spare = end - card.top - (bottom - top);
      // More air than there is room for would push the other end out.
      const air = Math.max(0, Math.min(10, spare));
      if (bottom > end) this.#card.scrollTop += bottom - end + air;
      else if (top < card.top && spare >= 0)
        this.#card.scrollTop -= card.top - top + air;
    }
  }

  #measure() {
    const root = document.documentElement;
    const { top, height } = this.getBoundingClientRect();
    const taken = height ? Math.max(0, root.clientHeight - top) : 0;
    root.style.setProperty(INSET, Math.ceil(taken) + "px");
  }

  setControl(control) {
    this.#control = control;
    this.paint();
  }

  paint() {
    if (!this.isConnected) return;
    const c = this.#control;
    const items = c?.ready ? c.items : [];
    const shared = c?.ready ? c.shared : [];
    const { folded = false, waiting = 0 } = c ?? {};
    // Results of others still come up beside a card that was put away.
    const shown = folded ? [] : items;
    this.#alone = shown.length === 1;
    const leaving = document.activeElement?.matches(`${TAG} .cfr-not-now`);
    this.#paintItems(shown);
    this.#paintOthers(shared);
    this.#foot.hidden = this.#alone || !shown.some((i) => !i.roll.answered);
    this.#card.hidden = !shown.length && !shared.length;
    // There is one Not now at a time, and the focus goes with it.
    if (leaving)
      this.#card
        .querySelector(".cfr-not-now:not([hidden], [hidden] *)")
        ?.focus({ preventScroll: true });
    let tab = "";
    if (folded && waiting)
      tab = waiting === 1 ? "Roll waiting" : `${waiting} rolls waiting`;
    else if (c?.correctable && !shown.length) tab = "Your roll";
    this.#tab.hidden = !tab;
    if (this.#tab.textContent !== tab) this.#tab.textContent = tab;
    const news = c?.news ?? "";
    const told = c?.told ?? 0;
    if (this.#told !== told || this.#news.textContent !== news)
      this.#news.textContent = news;
    this.#told = told;
  }

  #paintItems(items) {
    const kept = new Set(items.map((i) => i.roll.target));
    for (const [target, held] of this.#nodes) {
      if (kept.has(target)) continue;
      held.node.remove();
      this.#nodes.delete(target);
    }
    items.forEach((item, n) => {
      const { target } = item.roll;
      let held = this.#nodes.get(target);
      if (!held) {
        held = {
          node: el("div", {
            class: "cfr-item",
            role: "group",
            tabindex: "-1",
          }),
          key: "",
        };
        this.#nodes.set(target, held);
      }
      if (this.#list.children[n] !== held.node)
        this.#list.insertBefore(held.node, this.#list.children[n] ?? null);
      // Not part of the key: a second request must not rebuild the first
      // under someone's fingers.
      const notNow = held.node.querySelector(".cfr-not-now");
      if (notNow) notNow.hidden = !this.#alone;
      const key = JSON.stringify([
        item.roll,
        item.mode,
        item.typing,
        item.error,
        item.pending && (this.#control.online ? "sending" : "offline"),
      ]);
      if (key === held.key) return;
      held.key = key;
      const refocus = held.node.contains(document.activeElement);
      const { textContent: label, dataset } = document.activeElement ?? {};
      const field = refocus && dataset.cfrField;
      const { selectionStart: from, selectionEnd: to } =
        document.activeElement ?? {};
      fill(held.node, this.#item(item));
      if (!refocus) return;
      const controls = [
        ...held.node.querySelectorAll("button:not([hidden]), input"),
      ];
      const next =
        controls.find((b) => field && b.dataset.cfrField === field) ??
        held.node.querySelector("[data-cfr-focus]") ??
        controls.find((b) => b.textContent && b.textContent === label) ??
        held.node.querySelector(".cfr-primary") ??
        controls[0] ??
        held.node;
      next.focus({ preventScroll: true });
      // Someone typing goes on where they were.
      if (field && next.dataset.cfrField === field)
        next.setSelectionRange(from, to);
    });
  }

  #item(item) {
    const c = this.#control;
    const { roll } = item;
    const { target } = roll;
    fields += 1;
    const title = el("p", { class: "cfr-title", dir: "auto" });
    const name = () => {
      const modifier = c.modifierOf(item) ?? 0;
      title.textContent =
        `${words.askedFor(roll)} · ${roll.dice}` + words.signedPart(modifier);
    };
    name();
    const error =
      item.error && el("p", { class: "cfr-error", role: "alert" }, item.error);
    if (item.pending) {
      return [
        title,
        el(
          "p",
          { class: "cfr-muted" },
          c.online
            ? "Sending…"
            : "The table can’t be reached. Your answer goes out when it is back.",
        ),
      ];
    }
    if (item.typing) {
      const input = el("input", {
        id: `cfr-total-${fields}`,
        class: "cfr-input",
        type: "text",
        inputmode: "numeric",
        autocomplete: "off",
        maxlength: 7,
        "data-cfr-focus": true,
        oninput: (e) => c.draft(target, { total: e.target.value }),
      });
      input.value = item.total;
      return [
        title,
        error,
        el(
          "form",
          {
            class: "cfr-row",
            onsubmit: (e) => {
              e.preventDefault();
              c.submit(target);
            },
          },
          el("label", { for: input.id }, "Your total, with the modifier in it"),
          input,
          el("button", { class: "cfr-btn cfr-primary" }, "Send"),
          this.#button("Back", () => c.type(target, false)),
        ),
      ];
    }
    if (roll.answered) return [title, error, this.#result(item)];
    const modifier = el("input", {
      id: `cfr-modifier-${fields}`,
      class: "cfr-input cfr-small",
      type: "text",
      inputmode: "numeric",
      autocomplete: "off",
      maxlength: 4,
      "data-cfr-field": "modifier",
      oninput: (e) => {
        c.draft(target, { modifier: e.target.value });
        name();
      },
    });
    modifier.value = item.modifier;
    // The first tap takes the number, so typing replaces it. Not for every
    // focus: a redraw gives that back to someone in the middle of a number.
    // The card may scroll under the press, so the click can land beside it.
    let first = false;
    const pressed = () => {
      if (first && document.activeElement === modifier) modifier.select();
      first = false;
    };
    modifier.addEventListener("pointerdown", () => {
      first = document.activeElement !== modifier;
      if (first)
        document.addEventListener("click", pressed, {
          capture: true,
          once: true,
        });
    });
    const step = (by) => {
      modifier.value = c.step(target, by);
      name();
    };
    const mode = (id, label) =>
      el(
        "button",
        {
          type: "button",
          class: "cfr-btn",
          "aria-pressed": String(item.mode === id),
          onclick: () => c.setMode(target, id),
        },
        label,
      );
    return [
      title,
      el("p", { class: "cfr-muted" }, words.whoSees(roll.sees)),
      error,
      el(
        "div",
        { class: "cfr-row" },
        el("label", { for: modifier.id }, "Modifier"),
        this.#button("−", () => step(-1), {
          "aria-label": "Lower the modifier",
        }),
        modifier,
        this.#button("+", () => step(1), {
          "aria-label": "Raise the modifier",
        }),
        roll.dice === "d20" && [
          mode("advantage", "Advantage"),
          mode("disadvantage", "Disadvantage"),
        ],
      ),
      el(
        "div",
        { class: "cfr-row" },
        this.#button("Roll for me", () => c.roll(target), {
          class: "cfr-btn cfr-primary",
        }),
        roll.sees !== "hidden" &&
          this.#button("Type my total", () => c.type(target)),
        this.#notNow(!this.#alone),
      ),
    ];
  }

  #result({ roll }) {
    const c = this.#control;
    const { result, target } = roll;
    const how = result ? words.workings(result) : "";
    return el(
      "div",
      { class: "cfr-row" },
      result
        ? [
            el("strong", { class: "cfr-total" }, result.total),
            el(
              "span",
              { class: "cfr-muted" },
              result.typed ? "Typed" : how || "Rolled",
            ),
          ]
        : el("span", {}, words.SENT_TO_GM),
      el("span", { class: "cfr-gap" }),
      !roll.fixed && this.#button("Change", () => c.type(target)),
      this.#button("Done", () => c.finish(target)),
    );
  }

  #paintOthers(shared) {
    const key = JSON.stringify(shared);
    if (key === this.#othersKey) return;
    this.#othersKey = key;
    fill(
      this.#others,
      shared.length > 0 && [
        el(
          "ul",
          {},
          shared.map((r) =>
            el(
              "li",
              { dir: "auto" },
              `${r.name} · ${r.label} `,
              el("strong", {}, r.total),
              r.typed ? " typed" : " rolled in the app",
            ),
          ),
        ),
        this.#button("Clear results", () => this.#control.putAwayShared()),
      ],
    );
  }

  #notNow(hidden = false) {
    return this.#button(
      "Not now",
      () => {
        this.#control?.notNow();
        this.#tab.focus();
      },
      { class: "cfr-btn cfr-not-now", hidden },
    );
  }

  #button(label, onclick, attrs = {}) {
    return el(
      "button",
      { type: "button", class: "cfr-btn", onclick, ...attrs },
      label,
    );
  }
}

/** Mounts the element in `parent`, with its stylesheet once per page. */
export function mountTableRolls({ stylesheet = "/table-rolls.css", parent }) {
  if (!customElements.get(TAG)) customElements.define(TAG, TableRollsElement);
  if (!document.querySelector("link[data-table-rolls]")) {
    document.head.append(
      el("link", {
        rel: "stylesheet",
        href: stylesheet,
        "data-table-rolls": true,
      }),
    );
  }
  const node = document.createElement(TAG);
  parent.append(node);
  return node;
}
