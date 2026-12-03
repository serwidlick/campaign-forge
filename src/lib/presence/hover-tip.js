/**
 * Tips for buttons, in the same look as the bubbles' name tips: shown at
 * once on hover (a mouse or a pen, never a touch) or keyboard focus, in
 * place of the browser's slow, unstyled `title` tooltip.
 *
 * An element asks for one with `data-tip="words"`; with `data-tip-overflow`
 * as well, only while its own text is cut short. With `titles: true`, any
 * element with a `title` gets one too. Hovered, its title is lifted off
 * until the pointer leaves (so the browser's own tooltip never appears,
 * a click included), standing in as the accessible name meanwhile if
 * nothing else names it. On keyboard focus it stays: browsers show no
 * tooltip for focus, and a screen reader reads it as the description. A
 * title removed outright while lifted comes back on leaving, since its
 * removal left nothing to see.
 *
 * The tip is one node in `layer`, positioned with `position: fixed` (so
 * `layer` must not sit inside a transformed or filtered box), above the
 * element or below it when there is no room, kept inside `area()`. It is
 * `aria-hidden`: the element's own name or title says the same.
 *
 * A tip whose element leaves the page goes with it (checked each frame
 * while one shows), and Escape hides it. The owner may call `refresh()`
 * after repainting, so new words show at once, and `hide()` when what is
 * under the pointer goes away (a card closing, a drag).
 */

const GAP = 8;

export class HoverTips {
  #root;
  #area;
  #node;
  #selector;
  #target = null;
  /** What showed the tip: "pointer" or "focus". */
  #via = null;
  /** The element whose title is lifted off: `{ el, title, label }`. */
  #held = null;
  #watch;
  #frame = 0;
  #abort = new AbortController();

  /** `root` is where to listen (a shadow root or a document), `layer`
   *  where the tip goes, `area()` the `{ left, top, right, bottom }` it
   *  must stay inside. */
  constructor(root, layer, area, { titles = false } = {}) {
    this.#root = root;
    this.#area = area;
    this.#selector = titles ? "[data-tip], [title]" : "[data-tip]";
    // A repaint (React's, say) can put a lifted title back mid-hover.
    this.#watch = new MutationObserver(() => {
      const el = this.#held?.el;
      if (el?.hasAttribute("title")) this.#show(el, { lift: true });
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
    on("focusout", () => this.hide());
    // A press hides the tip but keeps any title lifted until the pointer
    // leaves, or the browser's tooltip would follow the click.
    on("pointerdown", () => this.#conceal(), { capture: true });
    on("scroll", () => this.hide(), { capture: true, passive: true });
    on("keydown", (event) => {
      if (event.key === "Escape") this.hide();
    });
  }

  /** Brings a shown tip up to date, or hides it if its element is gone. */
  refresh() {
    const target = this.#target;
    if (!target) return;
    if (!target.isConnected || !this.#wants(target)) this.hide();
    else this.#show(target, { lift: this.#via === "pointer" });
  }

  hide() {
    this.#conceal();
    this.#target = null;
    this.#via = null;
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
    if (target && target === this.#target && !target.hasAttribute("title")) {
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
    if (target.hasAttribute("title")) return target.getAttribute("title");
    return this.#held?.el === target ? this.#held.title : "";
  }

  #wants(target) {
    if (!this.#textOf(target).trim()) return false;
    if (!("tipOverflow" in target.dataset)) return true;
    return target.scrollWidth > target.clientWidth;
  }

  #show(target, { lift }) {
    const text = this.#textOf(target);
    if (this.#held && this.#held.el !== target) this.#giveBack();
    if (lift && target.hasAttribute("title")) this.#lift(target);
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

  /** Hides the tip node, leaving any lifted title off. */
  #conceal() {
    this.#node.classList.remove("shown");
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
  }

  /** While a tip shows, checks each frame that its element is still on
   *  the page: one removed from under the pointer fires no `pointerout`. */
  #follow() {
    if (this.#frame) return;
    const check = () => {
      this.#frame = 0;
      if (!this.#target) return;
      if (!this.#target.isConnected) this.hide();
      else this.#frame = requestAnimationFrame(check);
    };
    this.#frame = requestAnimationFrame(check);
  }

  /** Takes `el`'s title off while its tip shows. */
  #lift(el) {
    const title = el.getAttribute("title");
    el.removeAttribute("title");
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
    if (!el.hasAttribute("title")) el.setAttribute("title", title);
    if (label !== null && el.getAttribute("aria-label") === label) {
      el.removeAttribute("aria-label");
    }
  }
}
