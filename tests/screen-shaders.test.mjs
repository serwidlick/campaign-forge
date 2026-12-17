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
  caveat = false,
  restricted = false,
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
      getParameter: (key) => {
        if (restricted) throw new Error("Restricted renderer information");
        return key === "renderer" ? renderer : null;
      },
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
      getContext: (_, options) =>
        webgl && !(caveat && options.failIfMajorPerformanceCaveat) ? gl : null,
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

test("a display prepares shaders and canvas brushes once, after its first picture and out of sight", () => {
  const tv = display();
  const idle = [];
  const window = Object.assign(tv.document.defaultView, {
    document: tv.document,
    performance,
    requestIdleCallback: (job) => idle.push(job),
    CSS: { supports: () => true },
  });
  const cues = createVisualCues(window, tv.container, () => true);
  cues.receive(undefined, 0, false);
  assert.equal(tv.canvases.length, 0);
  assert.equal(idle.length, 0);
  cues.receive(undefined, 0, true);
  cues.receive(undefined, 1, true);
  const prepared = tv.canvases.length;
  assert.ok(prepared > 0);
  tv.frame(1000);
  cues.receive(undefined, 2, true);
  // The Cues workspace can remount its trial surface between plays.
  const next = createVisualCues(window, tv.container, () => true);
  next.receive(undefined, 3, true);
  assert.equal(tv.canvases.length, prepared);
  assert.equal(idle.length, 1);
  idle[0]();
  assert.ok(tv.canvases.length > prepared);
  assert.equal(tv.released, prepared);
  assert.equal(tv.frames.size, 0);
  assert.equal(tv.container.children.length, 0);
});

test("limited WebGL retains every weather pass, with fewer pixels and a bounded draw rate", () => {
  for (const [kind, passes] of Object.entries({
    waves: 4,
    rain: 3,
    thunder: 1,
    mist: 1,
  })) {
    for (const options of [
      { renderer: "ANGLE (Vulkan, SwiftShader Device (Subzero))" },
      { caveat: true },
    ]) {
      const tv = display(options);
      for (const reduced of [true, false]) {
        const stop = renderVisualCue(tv.container, { ...cue, kind }, reduced);
        tv.frame(1000);
        const canvas = tv.canvases.at(-1);
        assert.equal(canvas.dataset.weatherRenderer, "webgl-limited");
        assert.ok(canvas.width * canvas.height < 410_000);
        assert.ok(canvas.height > 200);
        assert.equal(tv.counts.length, passes, kind);
        tv.frame(1017);
        assert.equal(tv.counts.length, passes);
        tv.frame(1034);
        assert.equal(tv.counts.length, passes * (reduced ? 1 : 2));
        assert.equal(tv.frames.size, reduced ? 0 : 1);
        if (reduced) assert.ok(tv.flashes.every((n) => n === 0));
        else assert.equal(tv.times.at(-1), 0.034);
        stop();
        assert.equal(tv.frames.size, 0);
        tv.counts.length = 0;
      }
      assert.equal(tv.released, 2);
    }
  }
});

test("weather responds to decoder pressure without redrawing twice or resetting the clock", () => {
  const tv = display();
  let now = 0;
  const video = {
    getVideoPlaybackQuality: () => ({
      totalVideoFrames: Math.floor(now / 33),
      droppedVideoFrames: now < 500 ? 0 : 7,
    }),
  };
  const film = { querySelectorAll: () => [video] };
  tv.document.getElementById = (id) => (id === "film" ? film : undefined);
  tv.document.defaultView.performance = { now: () => now };
  const stop = renderVisualCue(tv.container, cue, false);
  tv.frame(now);
  const canvas = tv.canvases[0];
  const width = canvas.width;
  assert.equal(width, 1280, "playing video alone keeps full resolution");
  for (now = 20; now < 500; now += 20) tv.frame(now);
  const before = tv.counts.length;
  assert.equal(before, 25 * 4, "healthy GPU keeps drawing every frame");
  tv.frame(now);
  assert.ok(canvas.width < width);
  assert.equal(
    tv.counts.length,
    before + 4,
    "one draw including all four passes",
  );
  assert.equal(tv.times.at(-1), 0.5);
  for (now = 520; now <= 560; now += 20) tv.frame(now);
  assert.equal(tv.counts.length, before + 4);
  tv.frame(580);
  assert.equal(tv.times.at(-1), 0.58);
  video.paused = true;
  now = 1000;
  tv.frame(now);
  assert.equal(canvas.width, 1280);
  assert.equal(tv.times.at(-1), 1);
  assert.equal(tv.canvases.length, 1);
  stop();
  assert.equal(tv.frames.size, 0);
});

test("missing or restricted renderer details preserve full resolution on a working display", () => {
  for (const options of [
    {},
    { renderer: "GPU", restricted: true },
    { renderer: "ANGLE (Vulkan, GPU)" },
  ]) {
    const tv = display(options);
    const stop = renderVisualCue(tv.container, cue, false);
    tv.frame(1000);
    tv.frame(1017);
    assert.equal(tv.canvases[0].dataset.weatherRenderer, "webgl");
    assert.equal(tv.canvases[0].width, 1280);
    assert.equal(tv.counts.length, 8);
    stop();
  }
});

test("displays without working WebGL animate the water, spray and droplets", () => {
  const none = display({ webgl: false });
  renderVisualCue(none.container, cue, false);
  assert.ok(isCss(none.surface()));
  assert.ok(none.surface().children.every((sheet) => sheet.animated));
  for (const sheet of none.surface().children) {
    assert.ok(sheet.children.length > 3);
    assert.ok(sheet.children.every((path) => path.animated));
  }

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
    assert.equal(surface.style.inset, "-30% 0 -10%");
    assert.ok(surface.children.every((sheet) => sheet.style.width === "140%"));
    assert.ok(surface.children.every((c) => !!c.animated === !reduced));
    assert.equal(tv.frames.size, 0);
    stop.setStrength(50);
    assert.equal(surface.style.inset, "0% 0 0%");
    assert.ok(surface.children.every((sheet) => sheet.style.width === "100%"));
    stop();
    assert.equal(tv.container.children.length, 0);
  }
});

test("losing WebGL mid-strike keeps the elapsed time and flash preference", () => {
  for (const flash of [true, false]) {
    const tv = display();
    let now = 1000;
    tv.document.defaultView.performance = { now: () => now };
    const stop = renderVisualCue(
      tv.container,
      { ...cue, kind: "thunder", flash },
      false,
      {
        elapsed: () => 650,
        drawn() {},
      },
    );
    tv.frame(now);
    const [layer] = tv.container.children;
    const clock = { cancel() {} };
    layer.getAnimations = ({ subtree }) => (subtree ? [clock] : []);
    now += 1200;
    tv.canvases[0].emit("webglcontextlost");
    assert.equal(clock.currentTime, 1850);
    assert.equal(layer.children.length, flash ? 2 : 1);
    assert.equal(tv.surface().children.length, 2, "Alternating bolts");
    stop();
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
