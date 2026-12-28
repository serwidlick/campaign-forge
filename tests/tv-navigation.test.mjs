import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const { nearest, distance } = await loadModule("/src/lib/tv-navigation.ts");

const box = (left, top, width, height) => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
});

// The TV's first screen: two full-width tables over a row of two buttons.
const tableOne = box(48, 160, 860, 90);
const tableTwo = box(48, 260, 860, 90);
const address = box(48, 460, 170, 52);
const player = box(234, 460, 186, 52);
const home = [tableOne, tableTwo, address, player];
const from = (origin) => home.filter((item) => item !== origin);
const move = (origin, direction) =>
  from(origin)[nearest(origin, from(origin), direction)];

test("a remote walks the TV's first screen in reading order", () => {
  assert.equal(move(tableOne, "down"), tableTwo);
  assert.equal(move(tableTwo, "up"), tableOne);
  // Below a full-width row, the button that starts where the row does.
  assert.equal(move(tableTwo, "down"), address);
  assert.equal(move(address, "right"), player);
  assert.equal(move(player, "left"), address);
  assert.equal(move(player, "up"), tableTwo);
});

test("an arrow with nothing that way stays put", () => {
  assert.equal(move(tableOne, "up"), undefined);
  assert.equal(move(tableOne, "right"), undefined);
  // A row above reaches further right, but it is above, not to the right.
  assert.equal(move(player, "right"), undefined);
  assert.equal(move(address, "down"), undefined);
});

test("a lined-up control beats a nearer one off to the side", () => {
  const origin = box(300, 100, 100, 40);
  const aligned = box(300, 400, 100, 40);
  const aside = box(520, 160, 100, 40);
  assert.equal(nearest(origin, [aside, aligned], "down"), 1);
  // With nothing lined up, the one off to the side is still reachable.
  assert.equal(nearest(origin, [aside], "down"), 0);
});

test("a list of ragged buttons is not mistaken for nesting", () => {
  // Left-aligned rows of different widths, with a rail to their left.
  const long = box(322, 442, 96, 24);
  const short = box(322, 473, 70, 24);
  const rail = box(58, 407, 196, 43);
  assert.equal(distance(long, short, "left"), null);
  assert.equal(nearest(long, [short, rail], "left"), 1);
  assert.equal(nearest(long, [short, rail], "down"), 0);
});

test("a focused container hands focus to what it holds, never the reverse", () => {
  const map = box(100, 100, 600, 400);
  const zoom = box(640, 120, 40, 40);
  assert.equal(nearest(map, [zoom], "right"), 0);
  assert.equal(nearest(map, [zoom], "left"), -1);
  assert.equal(nearest(zoom, [map], "left"), -1);
  assert.equal(nearest(zoom, [map], "right"), -1);
});

// ---- Behaviour, against a page just real enough for the navigation ------

class El {
  constructor(props = {}) {
    Object.assign(this, {
      rect: box(0, 0, 10, 10),
      tabIndex: 0,
      shown: true,
      children: [],
      parentElement: null,
      attributes: new Set(),
      scrolled: [],
      ...props,
    });
    for (const child of this.children) child.parentElement = this;
  }
  get descendants() {
    return this.children.flatMap((child) => [child, ...child.descendants]);
  }
  getClientRects() {
    return this.shown ? [this.rect] : [];
  }
  getBoundingClientRect() {
    return this.rect;
  }
  matches(selector) {
    if (selector === ":disabled") return !!this.disabled;
    if (selector.includes("data-keyboard-pan")) return !!this.pannable;
    if (selector === "dialog[open]") return !!this.modal;
    throw new Error("unexpected selector " + selector);
  }
  closest() {
    for (let node = this; node; node = node.parentElement)
      if (node.inert) return node;
    return null;
  }
  contains(node) {
    for (; node; node = node.parentElement) if (node === this) return true;
    return false;
  }
  querySelectorAll() {
    return this.descendants.filter((item) => item.control);
  }
  querySelector() {
    return this.descendants.find((item) => item.start) ?? null;
  }
  setAttribute(name) {
    this.attributes.add(name);
  }
  removeAttribute(name) {
    this.attributes.delete(name);
  }
  focus() {
    this.page.focus(this);
  }
  scrollIntoView() {}
  scrollBy(step) {
    this.scrolled.push(step);
  }
}
class Input extends El {}
class TextArea extends El {}
globalThis.HTMLElement = El;
globalThis.HTMLInputElement = Input;
globalThis.HTMLTextAreaElement = TextArea;
globalThis.HTMLIFrameElement = class extends El {};
globalThis.getComputedStyle = (item) => ({
  visibility: "visible",
  overflowY: item.overflowY ?? "visible",
});

const { installTvNavigation, keepsArrow, scopeOf, scroller } = await loadModule(
  "/src/lib/tv-navigation.ts",
);

const button = (props) => new El({ control: true, ...props });

/** A page of elements with the navigation installed, and a remote for it. */
function page(children) {
  const body = new El({ children });
  const listeners = { true: {}, false: {} };
  const doc = {
    body,
    activeElement: body,
    querySelectorAll: (selector) =>
      body.descendants.filter((item) =>
        selector === "[data-tv-always]" ? item.always : item.layer,
      ),
  };
  const state = {
    doc,
    focus(item) {
      doc.activeElement = item;
      listeners.false.focusin?.({ target: item });
    },
  };
  for (const item of [body, ...body.descendants]) item.page = state;
  const stop = installTvNavigation({
    document: doc,
    addEventListener: (type, fn, capture = false) =>
      (listeners[capture][type] = fn),
    removeEventListener: () => {},
  });
  /** Presses a key; true when the page's own handlers still got it. */
  function press(key) {
    const event = {
      key,
      target: doc.activeElement,
      defaultPrevented: false,
      stopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.stopped = true;
      },
    };
    listeners.true.keydown(event);
    if (!event.stopped) listeners.false.keydown(event);
    return !event.stopped && !event.defaultPrevented;
  }
  return { doc, body, press, stop };
}

test("the first arrow starts on the screen's choice, else the first control in view", () => {
  const above = button({ rect: box(0, -200, 100, 40) });
  const first = button({ rect: box(0, 20, 100, 40) });
  const chosen = button({ rect: box(0, 80, 100, 40), start: true });
  const plain = page([above, first]);
  plain.press("ArrowDown");
  assert.equal(plain.doc.activeElement, first);
  const marked = page([
    button({ rect: box(0, 20, 100, 40) }),
    chosen,
    button({ rect: box(0, 140, 100, 40), disabled: true }),
  ]);
  marked.press("ArrowRight");
  assert.equal(marked.doc.activeElement, chosen);
});

test("focus picks up beside a control that went away", () => {
  const top = button({ rect: box(0, 0, 100, 40) });
  const middle = button({ rect: box(0, 50, 100, 40) });
  const bottom = button({ rect: box(0, 400, 100, 40) });
  const { doc, body, press } = page([top, middle, bottom]);
  middle.focus();
  // Its table stopped hosting: the row is gone and focus fell to the page.
  body.children = [top, bottom];
  doc.activeElement = body;
  press("ArrowDown");
  assert.equal(doc.activeElement, top);
});

test("a layer that is mounted but not showing does not take the arrows", () => {
  const first = button({ rect: box(0, 0, 100, 40) });
  const second = button({ rect: box(0, 50, 100, 40) });
  const inside = button({ rect: box(300, 0, 100, 40) });
  const popover = new El({ layer: true, shown: false, children: [inside] });
  const { doc, body, press } = page([first, second, popover]);
  assert.equal(scopeOf(doc), body);
  first.focus();
  press("ArrowDown");
  assert.equal(doc.activeElement, second);

  // Open, it keeps focus to itself; inert, it is passed over again.
  popover.shown = true;
  assert.equal(scopeOf(doc), popover);
  press("ArrowDown");
  assert.equal(doc.activeElement, inside);
  popover.inert = true;
  assert.equal(scopeOf(doc), body);
});

test("Pause stays in reach over a panel that keeps focus, but not over a dialog", () => {
  const pause = button({ rect: box(300, 0, 100, 40) });
  const bar = new El({ always: true, children: [pause] });
  const under = button({ rect: box(0, 0, 100, 40) });
  const inside = button({ rect: box(300, 80, 100, 40) });
  const panel = new El({ layer: true, children: [inside] });
  const { doc, press } = page([bar, under, panel]);
  inside.focus();
  press("ArrowUp");
  assert.equal(doc.activeElement, pause);
  // Back down into the panel, never to what it covers.
  press("ArrowLeft");
  assert.equal(doc.activeElement, pause);
  press("ArrowDown");
  assert.equal(doc.activeElement, inside);
  panel.modal = true;
  press("ArrowUp");
  assert.equal(doc.activeElement, inside);
});

test("a text field keeps the arrows that move its caret, and lets go at its ends", () => {
  const field = (start, end = start) =>
    new Input({
      type: "text",
      value: "Priya",
      selectionStart: start,
      selectionEnd: end,
    });
  assert.equal(keepsArrow(field(2), "left"), true);
  assert.equal(keepsArrow(field(0), "left"), false);
  assert.equal(keepsArrow(field(5), "right"), false);
  assert.equal(keepsArrow(field(2), "down"), false);
  assert.equal(keepsArrow(field(1, 4), "up"), true);

  const area = (at) =>
    new TextArea({ value: "one\ntwo", selectionStart: at, selectionEnd: at });
  assert.equal(keepsArrow(area(5), "up"), true);
  assert.equal(keepsArrow(area(0), "up"), false);
  assert.equal(keepsArrow(area(7), "down"), false);

  const box = new Input({
    type: "checkbox",
    selectionStart: null,
    selectionEnd: null,
  });
  assert.equal(keepsArrow(box, "left"), false);
  const slider = new Input({ type: "range" });
  assert.equal(keepsArrow(slider, "right"), true);
  assert.equal(keepsArrow(slider, "down"), false);
  assert.equal(keepsArrow(button(), "down"), false);
});

test("a rich-text field lets a remote out at its first and last character", () => {
  const text = "A note";
  const editor = (at, collapsed = true) => {
    const item = new El({ isContentEditable: true });
    item.ownerDocument = {
      getSelection: () => ({
        isCollapsed: collapsed,
        rangeCount: 1,
        anchorNode: item,
        getRangeAt: () => ({
          startContainer: item,
          startOffset: at,
          endContainer: item,
          endOffset: at,
        }),
      }),
      createRange: () => ({
        from: 0,
        to: text.length,
        selectNodeContents() {},
        setStart(_, offset) {
          this.from = offset;
        },
        setEnd(_, offset) {
          this.to = offset;
        },
        toString() {
          return text.slice(this.from, this.to);
        },
      }),
    };
    return item;
  };
  assert.equal(keepsArrow(editor(3), "up"), true);
  assert.equal(keepsArrow(editor(3), "down"), true);
  assert.equal(keepsArrow(editor(0), "up"), false);
  assert.equal(keepsArrow(editor(0), "left"), false);
  assert.equal(keepsArrow(editor(0), "down"), true);
  assert.equal(keepsArrow(editor(text.length), "down"), false);
  assert.equal(keepsArrow(editor(text.length), "right"), false);
  // A selection is being adjusted, not left.
  assert.equal(keepsArrow(editor(0, false), "up"), true);
});

test("long text scrolls a step at a time before a far control takes focus", () => {
  const top = button({ rect: box(0, 0, 100, 40) });
  const far = button({ rect: box(0, 2000, 100, 40) });
  const pane = new El({
    overflowY: "auto",
    rect: box(0, 0, 900, 500),
    clientHeight: 500,
    scrollHeight: 2100,
    scrollTop: 0,
    children: [top, far],
  });
  const { doc, press } = page([pane]);
  assert.equal(scroller(top, true), pane);
  assert.equal(scroller(top, false), null);
  top.focus();
  press("ArrowDown");
  assert.equal(doc.activeElement, top);
  assert.deepEqual(pane.scrolled, [{ top: 300, behavior: "smooth" }]);

  // Nearly in view now: the next press focuses it.
  far.rect = box(0, 560, 100, 40);
  pane.scrollTop = 1440;
  press("ArrowDown");
  assert.equal(doc.activeElement, far);

  // At the end there is nothing left to scroll.
  pane.scrollTop = 1600;
  assert.equal(scroller(far, true), null);
  // A box that merely overflows without scrolling is not a page.
  pane.overflowY = "hidden";
  assert.equal(scroller(far, false), null);
});

test("a map is passed over until select, then pans until select again", () => {
  const before = button({ rect: box(0, 0, 100, 40) });
  const map = button({ rect: box(0, 60, 600, 300), pannable: true });
  const after = button({ rect: box(0, 380, 100, 40) });
  const { doc, press } = page([before, map, after]);
  before.focus();
  press("ArrowDown");
  assert.equal(doc.activeElement, map);
  // Not panning: the arrow never reaches Leaflet, and focus moves on.
  assert.equal(press("ArrowDown"), false);
  assert.equal(doc.activeElement, after);

  press("ArrowUp");
  press("Enter");
  assert.equal(map.attributes.has("data-tv-panning"), true);
  // Panning: the arrow goes through to Leaflet and focus stays.
  assert.equal(press("ArrowDown"), true);
  assert.equal(doc.activeElement, map);
  press("Enter");
  assert.equal(map.attributes.has("data-tv-panning"), false);
  press("ArrowUp");
  assert.equal(doc.activeElement, before);
});

test("a map whose arrows do not pan is an ordinary control", () => {
  const map = button({ rect: box(0, 0, 600, 300) });
  const after = button({ rect: box(0, 320, 100, 40) });
  const { doc, press } = page([map, after]);
  map.focus();
  // Select is left to the page, and no pan mode starts.
  assert.equal(press("Enter"), true);
  assert.equal(map.attributes.has("data-tv-panning"), false);
  press("ArrowDown");
  assert.equal(doc.activeElement, after);
});
