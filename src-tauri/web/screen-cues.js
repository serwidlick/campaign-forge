// Use the same canvas-relative styles in the GM's private preview and on a TV.
// Only explicit display fields are read, even when passed a full GM definition.
const visualSymbols = {
  alert: "M12 5v9m0 4v1",
  bell: "M5 10a7 7 0 0 1 14 0c0 4 2 5 2 7H3c0-2 2-3 2-7M10 21h4",
  star: "m12 2 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1Z",
};

function validVisualCue(cue) {
  if (typeof cue?.color !== "string" || !/^#[0-9a-f]{6}$/i.test(cue.color))
    return false;
  switch (cue.kind) {
    case "title":
      return (
        ["top", "middle", "bottom"].includes(cue.placement) &&
        typeof cue.text === "string" &&
        cue.text.trim().length > 0 &&
        Array.from(cue.text).length <= 100 &&
        cue.text.split("\n").length <= 2
      );
    case "focus":
      return (
        Array.isArray(cue.center) &&
        cue.center.length === 2 &&
        cue.center.every((n) => Number.isFinite(n) && n >= 0 && n <= 1) &&
        Number.isFinite(cue.radius) &&
        cue.radius >= 0.03 &&
        cue.radius <= 0.5
      );
    case "edge":
      return (
        typeof cue.icon === "string" && Object.hasOwn(visualSymbols, cue.icon)
      );
    default:
      return false;
  }
}

function visualTitle(element, { text, color, placement }) {
  element.textContent = text;
  element.dir = "auto";
  const top = placement === "top";
  const bottom = placement === "bottom";
  Object.assign(element.style, {
    position: "absolute",
    left: "50%",
    top: bottom ? "auto" : top ? "6%" : "50%",
    bottom: bottom ? "6%" : "auto",
    transform: top || bottom ? "translateX(-50%)" : "translate(-50%, -50%)",
    width: "max-content",
    maxWidth: "90%",
    textAlign: "center",
    overflowWrap: "anywhere",
    whiteSpace: "pre-wrap",
    textWrap: "balance",
    font: "600 6cqmin/1.18 Georgia, serif",
    color: "#fffaf0",
    background: "#101116f2",
    padding: "1.8cqmin 3.6cqmin",
    borderBottom: "0.6cqmin solid " + color,
    borderRadius: "1cqmin",
    boxShadow: "0 0.5cqmin 2cqmin #0007",
  });
}

// Long titles may wrap differently in portrait and landscape. Measure only
// this contained caption, keeping the result proportional on later resizes.
function fitVisualTitle(element) {
  const view = element.ownerDocument.defaultView;
  const style = view.getComputedStyle?.(element);
  if (!style) return;
  const fits = () =>
    element.clientHeight <=
    Math.ceil(
      parseFloat(style.lineHeight) * 2 +
        parseFloat(style.paddingTop) +
        parseFloat(style.paddingBottom),
    );
  if (fits()) return;
  let low = 0.6,
    high = 6;
  for (let i = 0; i < 5; ++i) {
    const mid = (low + high) / 2;
    element.style.fontSize = mid + "cqmin";
    if (fits()) low = mid;
    else high = mid;
  }
  element.style.fontSize = low + "cqmin";
}

function visualRing(element, { color, center, radius }) {
  Object.assign(element.style, {
    position: "absolute",
    left: center[0] * 100 + "%",
    top: center[1] * 100 + "%",
    transform: "translate(-50%, -50%)",
    width: radius * 200 + "cqmin",
    aspectRatio: "1",
    borderRadius: "50%",
    border: "max(1px, 0.65cqmin) solid " + color,
    boxShadow:
      "0 0 0 0.2cqmin #000a, inset 0 0 0 0.2cqmin #000a, 0 0 2cqmin " + color,
  });
}

function visualEdge(element, { color, icon }) {
  const doc = element.ownerDocument;
  const ns = "http://www.w3.org/2000/svg";
  const symbol = doc.createElementNS(ns, "svg");
  symbol.setAttribute("viewBox", "0 0 24 24");
  const path = doc.createElementNS(ns, "path");
  path.setAttribute("d", visualSymbols[icon]);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "#fffaf0");
  path.setAttribute("stroke-width", icon === "alert" ? "3.2" : "1.8");
  path.setAttribute("stroke-linejoin", "round");
  path.setAttribute("stroke-linecap", "round");
  symbol.append(path);
  Object.assign(symbol.style, {
    position: "absolute",
    right: "3cqmin",
    top: "3cqmin",
    width: "10cqmin",
    padding: "1.6cqmin",
    borderRadius: "50%",
    background: "#101116f2",
    border: "0.4cqmin solid " + color,
    boxShadow: "0 0.5cqmin 2cqmin #0007",
  });
  element.append(symbol);
  Object.assign(element.style, {
    position: "absolute",
    inset: "0",
    boxShadow: "inset 0 0 0 0.9cqmin " + color + ", inset 0 0 8cqmin " + color,
  });
}

export function renderVisualCue(container, cue, reducedMotion) {
  if (!validVisualCue(cue)) return () => {};
  const doc = container.ownerDocument;
  const layer = doc.createElement("span");
  Object.assign(layer.style, {
    position: "absolute",
    inset: "0",
    pointerEvents: "none",
    overflow: "hidden",
    containerType: "size",
  });
  const effect = doc.createElement("span");
  if (cue.kind === "title") visualTitle(effect, cue);
  else if (cue.kind === "focus") visualRing(effect, cue);
  else visualEdge(effect, cue);
  layer.append(effect);
  container.append(layer);
  if (cue.kind === "title") fitVisualTitle(effect);
  const reduce =
    reducedMotion ??
    doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  if (!reduce && effect.animate) {
    try {
      if (cue.kind === "focus")
        effect.animate(
          [1, 1.08, 1].map((scale) => ({
            transform: "translate(-50%, -50%) scale(" + scale + ")",
          })),
          { duration: 600, easing: "ease-in-out" },
        );
      else
        effect.animate([{ opacity: 0.25 }, { opacity: 1 }], { duration: 150 });
    } catch {
      // Retain the static effect on older WebViews.
    }
  }
  return () => layer.remove();
}

// A sequence is consumed even if its picture is no longer paintable. In
// particular a disconnect, redraw or hidden tab can never replay a late cue.
export function createVisualCues(window, container, pictureReady) {
  const { performance, document } = window;
  // Some older TV WebViews can paint the base image but cannot place
  // canvas-relative effects. Keep those TVs eligible for ordinary Shows.
  const supported = window.CSS?.supports?.("width", "1cqmin") === true;
  let seq = 0,
    active,
    offset = -Infinity,
    recentBest = -Infinity,
    windowStart;

  // A long poll can wait seconds before the host samples its clock. Keep
  // the least delayed sample across adjacent windows so one slow reply on
  // a boundary cannot roll back time and resurrect an expired effect.
  function observeClock(hostTime, receivedAt) {
    const period = 30000;
    windowStart ??= receivedAt;
    if (receivedAt - windowStart >= period) {
      offset = receivedAt - windowStart < 2 * period ? recentBest : -Infinity;
      recentBest = -Infinity;
      windowStart = receivedAt;
    }
    recentBest = Math.max(recentBest, hostTime - receivedAt);
    offset = Math.max(offset, recentBest);
  }

  function clear() {
    if (!active) return;
    window.clearTimeout(active.start);
    window.clearTimeout(active.expiry);
    if (active.frame != null) window.cancelAnimationFrame(active.frame);
    active.remove?.();
    active = undefined;
  }

  function receive(state, receivedAt, confirmed) {
    if (!supported) return;
    if (!confirmed) clear();
    if (!Number.isSafeInteger(state?.seq) || state.seq < seq) return;
    if (!Number.isSafeInteger(state.nowMs) || state.nowMs < 0) return clear();
    observeClock(state.nowMs, receivedAt);
    const { startMs, endMs, cue } = state;
    if (state.seq === seq) {
      if (!cue || state.nowMs >= endMs) clear();
      else if (active && offset > active.offset) active.schedule();
      return;
    }
    clear();
    seq = state.seq;
    if (
      !confirmed ||
      !validVisualCue(cue) ||
      !Number.isSafeInteger(startMs) ||
      !Number.isSafeInteger(endMs) ||
      endMs - startMs < 1000 ||
      endMs - startMs > 30000 ||
      startMs - state.nowMs > 1000
    )
      return;
    const run = { endMs, schedule };
    active = run;
    const now = () => performance.now() + run.offset;
    const expired = () => document.hidden || !pictureReady() || now() >= endMs;
    function draw() {
      if (active !== run || run.remove) return;
      if (expired()) return clear();
      run.remove = renderVisualCue(container, cue);
      // Two frames allow the browser to paint before we report the sequence.
      run.frame = window.requestAnimationFrame(() => {
        if (active !== run) return;
        run.frame = window.requestAnimationFrame(() => {
          if (active !== run) return;
          if (expired()) return clear();
          run.painted = seq;
        });
      });
    }
    // A faster reply may bring either deadline forward. Never extend an
    // effect, replace an existing node or restart its animation.
    function schedule() {
      run.offset = offset;
      if (expired()) return clear();
      window.clearTimeout(run.expiry);
      run.expiry = window.setTimeout(() => {
        if (active === run) clear();
      }, endMs - now());
      if (run.remove) return;
      window.clearTimeout(run.start);
      const delay = startMs - now();
      if (delay > 0) run.start = window.setTimeout(draw, delay);
      else draw();
    }
    schedule();
  }

  return {
    receive,
    clear,
    reset() {
      clear();
      seq = 0;
      offset = recentBest = -Infinity;
      windowStart = undefined;
    },
    report() {
      if (!supported) return {};
      if (
        active &&
        (!pictureReady() || performance.now() + active.offset >= active.endMs)
      )
        clear();
      return { visualSeq: seq, visualPainted: active?.painted };
    },
  };
}
