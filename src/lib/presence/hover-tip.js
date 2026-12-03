/**
 * Tips for buttons, in the same look as the bubbles' name tips: shown at
 * once on hover (a mouse or a pen, never a touch) or keyboard focus, in
 * place of the browser's slow, unstyled `title` tooltip.
 *
 * An element asks for one with `data-tip="words"`; with `data-tip-overflow`
 * as well, only while its own text is cut short. With `titles: true`, any
 * element with a `title` gets one too (not a frame's: browsers never show
 * those). Hovered, its title is emptied until the pointer leaves (so the
 * browser's own tooltip never appears, a click included), standing in as
 * the accessible name meanwhile if nothing else names it. On keyboard
 * focus it stays: browsers show no tooltip for focus, and a screen reader
 * reads it as the description. Emptied rather than removed, so a page
 * that removes the title meanwhile is seen, and it stays gone.
 *
 * The tip is one node in `layer`, positioned with `position: fixed` (so
 * `layer` must not sit inside a transformed or filtered box), above the
 * element or below it when there is no room, kept inside `area()`. It is
 * `aria-hidden`: the element's own name or title says the same.
 *
 * A press hides the tip until the pointer leaves and comes back. A tip
 * whose element leaves the page goes with it (checked a few times a second
 * while one shows), as does one whose element is scrolled, and Escape
 * hides it. The owner may call `refresh()` after repainting, so new words
 * or a new place show at once, and `hide()` when what is under the
 * pointer goes away (a card closing, a drag).
 */

const GAP = 8;
/** How often a shown tip checks that its element is still on the page. */
const CHECK_MS = 250;

export class HoverTips {
  #root;
  #area;
  #node;
  #selector;
  #target = null;
  /** What showed the tip: "pointer" or "focus". */
  #via = null;
  /** Hidden by a press: stays hidden until the pointer leaves. */
  #pressed = false;
  /** The element whose title is lifted off: `{ el, title, label }`, with
   *  `title` null once the page has removed it meanwhile. */
  #held = null;
  #watch;
  #timer = 0;
  #abort = new AbortController();

  /** `root` is where to listen (a shadow root or a document), `layer`
   *  where the tip goes, `area()` the `{ left, top, right, bottom }` it
   *  must stay inside. */
  constructor(root, layer, area, { titles = false } = {}) {
    this.#root = root;
    this.#area = area;
    this.#selector = titles
      ? "[data-tip], [title]:not(iframe, object, embed)"
      : "[data-tip]";
    // A repaint (React's, say) can change a lifted title mid-hover, or
    // remove it.
    this.#watch = new MutationObserver(() => {
      const held = this.#held;
      if (!held) return;
      const title = held.el.getAttribute("title");
      if (title === null) {
        held.title = null;
        this.#watch.disconnect();
        if (this.#target === held.el && !this.#wants(held.el)) this.hide();
      } else if (title) {
        this.#lift(held.el);
        if (!this.#pressed) this.#show(held.el, { lift: true });
      }
    });
    const node = document.createElement("div");
    node.className = "hover-tip";
    node.setAttribute("aria-hidden", "true");
    layer.appendChild(node);
    this.#node = node;
    const on = (type, fn, options = {}) =>
      root.addEventListener(type, fn, {
        ...options,
        signal: this.#abort.signal,
      });
    on("pointerover", this.#onOver);
    on("pointerout", this.#onOut);
    on("focusin", this.#onFocus);
    // Only a focus tip's own element losing focus: focus leaving an input
    // as a tipped button is clicked must not put its title back.
    on("focusout", (event) => {
      const target = this.#target;
      if (this.#via === "focus" && target?.contains(event.target)) {
        this.hide();
      }
    });
    // A press hides the tip but keeps any title lifted until the pointer
    // leaves, or the browser's tooltip would follow the click.
    on(
      "pointerdown",
      () => {
        this.#pressed = true;
        this.#node.classList.remove("shown");
      },
      { capture: true },
    );
    // Only a scroll that moves the tipped element (a conversation growing
    // under the card's close button leaves it be).
    on(
      "scroll",
      (event) => {
        const target = this.#target;
        if (
          target &&
          event.target instanceof Node &&
          event.target.contains(target)
        ) {
          this.hide();
        }
      },
      { capture: true, passive: true },
    );
    on("keydown", (event) => {
      if (event.key === "Escape") this.hide();
    });
  }

  /** Brings a shown tip up to date, or hides it if its element is gone. */
  refresh() {
    const target = this.#target;
    if (!target) return;
    if (!target.isConnected || !this.#wants(target)) this.hide();
    else if (!this.#pressed) {
      this.#show(target, { lift: this.#via === "pointer" });
    }
  }

  hide() {
    this.#node.classList.remove("shown");
    clearInterval(this.#timer);
    this.#timer = 0;
    this.#target = null;
    this.#via = null;
    this.#pressed = false;
    this.#giveBack();
  }

  destroy() {
    this.hide();
    this.#abort.abort();
    this.#node.remove();
  }

  #onOver = (event) => {
    if (event.pointerType === "touch") return;
    const target = this.#tipped(event.target);
    // Already showing, its title lifted (or none to lift): nothing to do.
    // A tip shown by focus still needs its title lifted for the pointer.
    if (target && target === this.#target && !target.getAttribute("title")) {
      return;
    }
    if (target) this.#show(target, { lift: true });
    else if (this.#via === "pointer") this.hide();
  };

  #onOut = (event) => {
    const target = this.#target;
    // Only the pointer leaving the element it tipped: a focus tip stays
    // while the mouse moves about elsewhere.
    if (!target || this.#via !== "pointer") return;
    if (!(event.target instanceof Node) || !target.contains(event.target)) {
      return;
    }
    const to = event.relatedTarget;
    if (to instanceof Node && target.contains(to)) return;
    this.hide();
  };

  #onFocus = (event) => {
    const target = this.#tipped(event.target);
    if (target && target.matches(":focus-visible")) {
      this.#show(target, { lift: false });
    }
  };

  /** The element whose tip `node` should show, or null. */
  #tipped(node) {
    if (!(node instanceof Element)) return null;
    let target = node.closest(this.#selector);
    // Its title is lifted off while its tip shows: still the one, unless
    // something inside it has a tip of its own.
    const held = this.#held?.el;
    if (held?.contains(node) && (!target || target.contains(held))) {
      target = held;
    }
    return target && this.#root.contains(target) && this.#wants(target)
      ? target
      : null;
  }

  #textOf(target) {
    if (target.dataset.tip) return target.dataset.tip;
    const title = target.getAttribute("title");
    if (title) return title;
    return (this.#held?.el === target && this.#held.title) || "";
  }

  #wants(target) {
    if (!this.#textOf(target).trim()) return false;
    if (!("tipOverflow" in target.dataset)) return true;
    return target.scrollWidth > target.clientWidth;
  }

  #show(target, { lift }) {
    const text = this.#textOf(target);
    if (this.#held && this.#held.el !== target) this.#giveBack();
    if (lift && target.getAttribute("title")) this.#lift(target);
    if (target !== this.#target) this.#pressed = false;
    this.#target = target;
    this.#via = lift ? "pointer" : "focus";
    const node = this.#node;
    if (node.textContent !== text) node.textContent = text;
    node.classList.add("shown");
    this.#follow();
    const r = target.getBoundingClientRect();
    const area = this.#area();
    const w = node.offsetWidth;
    const h = node.offsetHeight;
    let top = r.top - GAP - h;
    if (top < area.top) top = r.bottom + GAP;
    if (top + h > area.bottom) top = Math.max(area.top, area.bottom - h);
    const left = Math.max(
      area.left,
      Math.min(r.left + r.width / 2 - w / 2, area.right - w),
    );
    node.style.left = Math.round(left) + "px";
    node.style.top = Math.round(top) + "px";
  }

  /** While a tip shows, checks now and then that its element is still on
   *  the page: one removed from under the pointer fires no `pointerout`,
   *  and one removed while focused may fire no `focusout`. */
  #follow() {
    if (this.#timer) return;
    this.#timer = setInterval(() => {
      if (!this.#target?.isConnected) this.hide();
    }, CHECK_MS);
  }

  /** Empties `el`'s title while its tip shows. */
  #lift(el) {
    const title = el.getAttribute("title");
    el.setAttribute("title", "");
    if (this.#held) {
      // Put back while showing: take the new words, the name too.
      this.#held.title = title;
      if (this.#held.label !== null) {
        el.setAttribute("aria-label", title);
        this.#held.label = title;
      }
      return;
    }
    const named =
      el.hasAttribute("aria-label") ||
      el.hasAttribute("aria-labelledby") ||
      el.textContent.trim() !== "";
    if (!named) el.setAttribute("aria-label", title);
    this.#held = { el, title, label: named ? null : title };
    this.#watch.observe(el, { attributes: true, attributeFilter: ["title"] });
  }

  /** Puts a lifted title back. */
  #giveBack() {
    const held = this.#held;
    if (!held) return;
    this.#held = null;
    this.#watch.disconnect();
    const { el, title, label } = held;
    // Still emptied (not removed or rewritten by the page meanwhile).
    if (title !== null && el.getAttribute("title") === "") {
      el.setAttribute("title", title);
    }
    if (label !== null && el.getAttribute("aria-label") === label) {
      el.removeAttribute("aria-label");
    }
  }
}
