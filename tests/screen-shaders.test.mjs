import assert from "node:assert/strict";
import test from "node:test";
import {
  createVisualCues,
  renderVisualCue,
} from "../src-tauri/web/screen-cues.js";

const cue = { kind: "waves", color: "#8fc4d6", durationMs: 4000, strength: 60 };

// Just enough of a browser to follow the canvas through its whole life.
function display({
  webgl = true,
  linked = true,
  compiled = true,
  renderer,
} = {}) {
  const state = {
    linked,
    compiled,
    released: 0,
    times: [],
    counts: [],
    flashes: [],
  };
  const frames = new Map();
  const canvases = [];
  let frameId = 0;
  const gl = new Proxy(
    {
      LINK_STATUS: "linked",
      COMPILED: "compiled",
      createProgram: () => ({}),
      getProgramParameter: (_, status) => state[status],
      getUniformLocation: (_, name) => name,
      uniform1f(name, value) {
        if (name === "time") state.times.push(value);
        if (name === "flash") state.flashes.push(value);
      },
      drawArrays: (_mode, _first, count) => state.counts.push(count),
      getParameter: (key) => (key === "renderer" ? renderer : null),
      getExtension: (name) =>
        name === "WEBGL_lose_context"
          ? { loseContext: () => ++state.released }
          : name === "WEBGL_debug_renderer_info"
            ? renderer
              ? { UNMASKED_RENDERER_WEBGL: "renderer" }
              : null
            : { COMPLETION_STATUS_KHR: "compiled" },
    },
    { get: (target, name) => target[name] ?? (() => ({})) },
  );
  function element(tag) {
    const listeners = new Map();
    const node = {
      tag,
      style: {},
      dataset: {},
      children: [],
      ownerDocument: document,
      clientWidth: 1280,
      clientHeight: 720,
      setAttribute() {},
      append(...added) {
        for (const child of added) child.parent = node;
        node.children.push(...added);
      },
      remove() {
        const at = node.parent?.children.indexOf(node) ?? -1;
        if (at >= 0) node.parent.children.splice(at, 1);
      },
      animate() {
        node.animated = true;
      },
      addEventListener: (type, fn) => listeners.set(type, fn),
      removeEventListener: (type) => listeners.delete(type),
      emit: (type) => listeners.get(type)?.(),
      getContext: () => (webgl ? gl : null),
    };
    if (tag === "canvas") canvases.push(node);
    return node;
  }
  const document = {
    createElement: element,
    createElementNS: (_ns, tag) => element(tag),
    defaultView: {
      WebGLRenderingContext: class {},
      ResizeObserver: class {
        constructor(resize) {
          state.resize = resize;
        }
        observe() {}
        disconnect() {
          state.resize = undefined;
        }
      },
      requestAnimationFrame(fn) {
        frames.set(++frameId, fn);
        return frameId;
      },
      cancelAnimationFrame: (id) => frames.delete(id),
    },
  };
  const container = element("div");
  return Object.assign(state, {
    container,
    document,
    frames,
    canvases,
    surface: () => container.children[0].children[0],
    frame(now) {
      const due = [...frames.values()];
      frames.clear();
      for (const fn of due) fn(now);
      state.resize?.();
    },
  });
}

const isCss = ({ children }) =>
  children.length === 3 && children.every((c) => c.tag === "svg");

test("a wave plays from its beginning once its shaders are ready", () => {
  const tv = display({ compiled: false });
  const stop = renderVisualCue(tv.container, cue, false);
  tv.frame(1000);
  tv.frame(1500);
  assert.deepEqual(tv.times, [], "Nothing to draw while compiling");
  tv.compiled = true;
  tv.frame(2000);
  tv.frame(2500);
  assert.equal(Math.min(...tv.times), 0);
  assert.equal(Math.max(...tv.times), 0.5);
  stop();
  assert.equal(tv.frames.size, 0);
  assert.equal(tv.released, 1, "Contexts are scarce, so return this one");
  assert.equal(tv.container.children.length, 0);
});

test("reduced motion shows one still wave and redraws it only when changed", () => {
  const tv = display();
  const stop = renderVisualCue(tv.container, cue, true);
  tv.frame(1000);
  assert.equal(tv.frames.size, 0);
  assert.equal(new Set(tv.times).size, 1);
  assert.ok(tv.times[0] > 0);
  const beads = tv.counts.at(-1);
  stop.setStrength(100);
  assert.equal(new Set(tv.times).size, 1);
  assert.ok(tv.counts.at(-1) > beads, "A stronger wave leaves more drops");
  assert.equal(tv.frames.size, 0);
  stop();
});

test("a TV prepares the slow shaders once, after its first picture and out of sight", () => {
  const tv = display();
  const window = Object.assign(tv.document.defaultView, {
    document: tv.document,
    performance,
    CSS: { supports: () => true },
  });
  const cues = createVisualCues(window, tv.container, () => true);
  cues.receive(undefined, 0, false);
  assert.equal(tv.canvases.length, 0);
  cues.receive(undefined, 0, true);
  cues.receive(undefined, 1, true);
  const prepared = tv.canvases.length;
  assert.ok(prepared > 0);
  tv.frame(1000);
  cues.receive(undefined, 2, true);
  assert.equal(tv.canvases.length, prepared);
  assert.equal(tv.released, prepared);
  assert.equal(tv.frames.size, 0);
  assert.equal(tv.container.children.length, 0);
});

test("software WebGL falls back once on its own screen and preserves motion settings", () => {
  const software = display({
    renderer: "ANGLE (Vulkan, SwiftShader Device (Subzero))",
  });
  for (const reduced of [true, false]) {
    const stop = renderVisualCue(software.container, cue, reduced);
    assert.ok(isCss(software.surface()));
    assert.ok(
      software
        .surface()
        .children.every((sheet) => !!sheet.animated === !reduced),
    );
    stop();
  }
  assert.equal(software.canvases.length, 1);
  assert.equal(software.released, 1);
  assert.equal(software.frames.size, 0);
  const accelerated = display({ renderer: "ANGLE (Vulkan, GPU)" });
  const stop = renderVisualCue(accelerated.container, cue, false);
  accelerated.frame(1000);
  assert.ok(accelerated.counts.length);
  stop();
});

test("displays without working WebGL use the simpler waves", () => {
  const none = display({ webgl: false });
  renderVisualCue(none.container, cue, false);
  assert.ok(isCss(none.surface()));
  assert.ok(none.surface().children.every((sheet) => sheet.animated));

  const broken = display({ linked: false });
  renderVisualCue(broken.container, cue, false);
  broken.frame(1000);
  assert.ok(isCss(broken.surface()));
  assert.equal(broken.frames.size, 0);
});

test("a lost context keeps the current strength and the motion preference", () => {
  for (const reduced of [true, false]) {
    const tv = display();
    const stop = renderVisualCue(tv.container, cue, reduced);
    tv.frame(1000);
    stop.setStrength(100);
    tv.canvases[0].emit("webglcontextlost");
    const surface = tv.surface();
    assert.ok(isCss(surface));
    const top = () => Math.round(parseFloat(surface.style.inset));
    assert.equal(top(), 0);
    assert.ok(surface.children.every((c) => !!c.animated === !reduced));
    assert.equal(tv.frames.size, 0);
    stop.setStrength(50);
    assert.equal(top(), 25);
    stop();
    assert.equal(tv.container.children.length, 0);
  }
});

test("a slow display draws fewer pixels, then falls back if that is not enough", () => {
  const tv = display();
  renderVisualCue(tv.container, cue, false);
  let now = 1000;
  tv.frame(now);
  const [canvas] = tv.canvases;
  const { width } = canvas;
  // One long gap, such as returning to a hidden tab, is not a slow display.
  tv.frame((now += 9000));
  for (let i = 0; i < 60; ++i) tv.frame((now += 17));
  assert.equal(canvas.width, width);
  for (let i = 0; i < 25; ++i) tv.frame((now += 80));
  assert.ok(canvas.width < width);
  for (let i = 0; i < 100; ++i) tv.frame((now += 80));
  assert.ok(isCss(tv.surface()));
});

test("a display that stalls on every frame still gets a lighter picture", () => {
  const tv = display();
  renderVisualCue(tv.container, cue, false);
  let now = 1000;
  tv.frame(now);
  const [canvas] = tv.canvases;
  const { width } = canvas;
  for (let i = 0; i < 4; ++i) tv.frame((now += 700));
  assert.ok(canvas.width < width);
  for (let i = 0; i < 12; ++i) tv.frame((now += 700));
  assert.ok(isCss(tv.surface()));
});

test("only moving thunder with Screen flash on lights the whole scene", () => {
  const strike = { ...cue, kind: "thunder" };
  for (const [flash, reduced, expected] of [
    [undefined, false, 1],
    [true, false, 1],
    [false, false, 0],
    [true, true, 0],
  ]) {
    const tv = display();
    const stop = renderVisualCue(tv.container, { ...strike, flash }, reduced);
    tv.frame(1000);
    assert.deepEqual([...new Set(tv.flashes)], [expected]);
    stop();
  }
});

test("every weather effect draws on a canvas and returns it", () => {
  for (const kind of ["rain", "mist", "thunder", "waves"]) {
    const tv = display();
    const stop = renderVisualCue(tv.container, { ...cue, kind }, false);
    tv.frame(1000);
    assert.equal(tv.canvases.length, 1, kind);
    assert.ok(tv.counts.length > 0, kind);
    stop();
    assert.equal(tv.released, 1, kind);
  }
});
