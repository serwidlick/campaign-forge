// Use the same canvas-relative styles in the GM's private preview and on a TV.
// Only explicit display fields are read, even when passed a full GM definition.
const visualSymbols = {
  alert: "M12 5v9m0 4v1",
  bell: "M5 10a7 7 0 0 1 14 0c0 4 2 5 2 7H3c0-2 2-3 2-7M10 21h4",
  star: "m12 2 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1Z",
};

// The host sends a scaled, metadata-free PNG only for an active card.
const maxVisualBytes = 1_100_000;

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
    case "rain":
    case "mist":
      return true;
    case "image":
    case "portrait":
      return (
        ["left", "middle", "right"].includes(cue.placement) &&
        typeof cue.data === "string" &&
        cue.data.length <= 4 * Math.ceil(maxVisualBytes / 3) &&
        cue.data.startsWith("iVBORw0KGgoAAAANSUhEUg")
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

// Weather uses a single moving texture. Translate the pre-painted surface
// rather than updating particles or repainting a gradient on every frame.
function visualWeather(element, { kind, color }) {
  if (kind === "mist") {
    Object.assign(element.style, {
      position: "absolute",
      inset: "12% -18% 0",
      background: [
        `radial-gradient(ellipse 41% 45% at 23% 82%, ${color}66, transparent)`,
        `radial-gradient(ellipse 36% 55% at 76% 90%, ${color}80, transparent)`,
        `linear-gradient(transparent 35%, ${color}55)`,
      ].join(","),
    });
    return;
  }
  // Repeat a sparse tile. The animation travels exactly one tile height,
  // including the sideways drift, so the loop has no visible seam.
  const drops = [
    [6, 32, 1.6],
    [10, 84, 1],
    [24, 15, 1.2],
    [28, 67, 1.6],
    [37, 45, 1.1],
    [45, 81, 1.2],
    [53, 19, 1.8],
    [56, 70, 1.3],
    [66, 39, 1.2],
    [75, 88, 1.1],
    [82, 12, 1.7],
    [90, 55, 1.5],
  ];
  Object.assign(element.style, {
    position: "absolute",
    inset: "0 -16cqh -26cqmin",
    transform: "skewX(-10deg)",
    backgroundImage: drops
      .map(
        ([x, y, length]) =>
          `radial-gradient(ellipse max(0.14cqmin, 1px) ${length}cqmin at ${x}% ${y}%, ${color}bd, transparent)`,
      )
      .join(","),
    backgroundSize: "32cqmin 26cqmin",
  });
}

function visualCard(element, { color, kind, placement }, image) {
  const middle = placement === "middle";
  const width = middle ? (kind === "portrait" ? 52 : 80) : 42;
  const widthAtMaxHeight = 76 * (image.naturalWidth / image.naturalHeight);
  Object.assign(element.style, {
    position: "absolute",
    top: "50%",
    left: middle ? "50%" : placement === "left" ? "5%" : "auto",
    right: placement === "right" ? "5%" : "auto",
    transform: middle ? "translate(-50%, -50%)" : "translateY(-50%)",
    width: `min(${width}cqw, ${widthAtMaxHeight}cqh)`,
    border: "max(1px, 0.5cqmin) solid " + color,
    borderRadius: "1.4cqmin",
    overflow: "hidden",
    boxShadow: "0 0.8cqmin 4cqmin #000a",
    background: "#101116",
  });
  Object.assign(image.style, {
    display: "block",
    width: "100%",
    height: "auto",
  });
  element.append(image);
}

// Screen CSP permits blob images only. Never treat a cue field as a URL.
// Bound the allocation before giving even a valid-looking PNG to a decoder.
function visualPng(data) {
  const raw = atob(data);
  if (raw.length > maxVisualBytes || raw.length < 33) return;
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = raw.charCodeAt(i);
  const header = new DataView(bytes.buffer);
  for (const dimension of [header.getUint32(16), header.getUint32(20)]) {
    if (dimension < 1 || dimension > 512) return;
  }
  return new Blob([bytes], { type: "image/png" });
}

function mountVisual(container, cue, reducedMotion, image, weather) {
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
  else if (image) visualCard(effect, cue, image);
  else if (cue.kind === "rain" || cue.kind === "mist")
    visualWeather(effect, cue);
  else visualEdge(effect, cue);
  layer.append(effect);
  // One sustained weather layer stays beneath every timed visual, even
  // when the GM starts or replaces weather while a card is on screen.
  if (weather) container.prepend(layer);
  else container.append(layer);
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
      else if (cue.kind === "rain")
        effect.animate(
          ["-26cqmin", "0px"].map((distance) => ({
            transform: "skewX(-10deg) translateY(" + distance + ")",
          })),
          { duration: 470, iterations: Infinity },
        );
      else if (cue.kind === "mist")
        effect.animate(
          [{ transform: "translateX(-10%)" }, { transform: "translateX(10%)" }],
          {
            duration: 6000,
            iterations: Infinity,
            direction: "alternate",
            easing: "ease-in-out",
          },
        );
      else
        effect.animate([{ opacity: 0.25 }, { opacity: 1 }], { duration: 150 });
    } catch {
      // Retain the static effect on older WebViews.
    }
  }
  return () => {
    for (const animation of effect.getAnimations?.() ?? []) animation.cancel();
    layer.remove();
  };
}

// Private trials and TV cues share the renderer. A cancelled or expired
// card must never be inserted, even if the image decoder finishes later.
export function renderVisualCue(container, cue, reducedMotion, receipt) {
  if (!validVisualCue(cue)) return () => {};
  if (cue.kind !== "image" && cue.kind !== "portrait") {
    const remove = mountVisual(
      container,
      cue,
      reducedMotion,
      undefined,
      receipt?.weather,
    );
    receipt?.drawn();
    return remove;
  }
  const view = container.ownerDocument.defaultView;
  let url, remove;
  function clear() {
    if (url) view.URL.revokeObjectURL(url);
    url = undefined;
    remove?.();
  }
  try {
    const blob = visualPng(cue.data);
    if (!blob) return clear;
    const image = new view.Image();
    image.alt = "";
    image.draggable = false;
    url = view.URL.createObjectURL(blob);
    image.src = url;
    void image
      .decode()
      .then(() => {
        if (!url || (receipt && !receipt.current())) return clear();
        remove = mountVisual(container, cue, reducedMotion, image);
        receipt?.drawn();
      })
      .catch(clear);
  } catch {
    // A damaged image cannot interrupt the base picture or earn a receipt.
    clear();
  }
  return clear;
}

// Each slot has its own sequence, start, clear and paint receipt. Consume a
// sequence even when the picture cannot be painted, so a stale poll after
// a disconnect or redraw cannot bring back the old effect.
function createVisualSlot(window, container, pictureReady, weather) {
  const { performance, document } = window;
  let seq = 0,
    active;

  function clear() {
    if (!active) return;
    window.clearTimeout(active.start);
    window.clearTimeout(active.expiry);
    if (active.frame != null) window.cancelAnimationFrame(active.frame);
    active.remove?.();
    active = undefined;
  }

  function receive(state, hostNow, offset, confirmed) {
    if (!Number.isSafeInteger(state?.seq) || state.seq < seq) return;
    const { startMs, endMs, cue } = state;
    if (state.seq === seq) {
      if (active && hostNow >= active.endMs) clear();
      else if (active && offset > active.offset) active.schedule(offset);
      return;
    }
    clear();
    seq = state.seq;
    if (
      !confirmed ||
      !validVisualCue(cue) ||
      !Number.isSafeInteger(startMs) ||
      startMs < 0 ||
      startMs - hostNow > 1000 ||
      (weather
        ? !["rain", "mist"].includes(cue.kind)
        : !Number.isSafeInteger(endMs) ||
          endMs - startMs < 1000 ||
          endMs - startMs > 30000)
    )
      return;
    // The host abandons a weather start if it cannot be confirmed in
    // five seconds. A delayed first packet must not flash a missed start.
    const run = { endMs: weather ? startMs + 5000 : endMs, schedule };
    active = run;
    const now = () => performance.now() + run.offset;
    const expired = () =>
      document.hidden || !pictureReady() || now() >= run.endMs;
    function draw() {
      if (active !== run || run.remove) return;
      if (expired()) return clear();
      run.remove = renderVisualCue(container, cue, undefined, {
        weather,
        current: () => active === run && !expired(),
        drawn,
      });
    }
    function drawn() {
      // Two frames allow the browser to paint before we report the sequence.
      run.frame = window.requestAnimationFrame(() => {
        if (active !== run) return;
        run.frame = window.requestAnimationFrame(() => {
          if (active !== run) return;
          if (expired()) return clear();
          run.painted = seq;
          if (weather) {
            window.clearTimeout(run.expiry);
            run.endMs = Infinity;
          }
        });
      });
    }
    // A faster reply may bring either deadline forward. Never extend an
    // effect, replace an existing node or restart its animation.
    function schedule(sample) {
      run.offset = sample;
      if (expired()) return clear();
      if (Number.isFinite(run.endMs)) {
        window.clearTimeout(run.expiry);
        run.expiry = window.setTimeout(() => {
          if (active === run) clear();
        }, run.endMs - now());
      }
      if (run.remove) return;
      window.clearTimeout(run.start);
      const delay = startMs - now();
      if (delay > 0) run.start = window.setTimeout(draw, delay);
      else draw();
    }
    schedule(offset);
  }

  return {
    receive,
    clear,
    reset() {
      clear();
      seq = 0;
    },
    get seq() {
      return seq;
    },
    get painted() {
      if (
        active &&
        (document.hidden ||
          !pictureReady() ||
          performance.now() + active.offset >= active.endMs)
      )
        clear();
      return active?.painted;
    },
  };
}

export function createVisualCues(window, container, pictureReady) {
  // Some older TV WebViews can paint the base image but cannot place
  // canvas-relative effects. Keep those TVs eligible for ordinary Shows.
  const supported = window.CSS?.supports?.("width", "1cqmin") === true;
  const timed = createVisualSlot(window, container, pictureReady, false);
  const weather = createVisualSlot(window, container, pictureReady, true);
  let offset = -Infinity,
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
    timed.clear();
    weather.clear();
  }

  return {
    clear,
    reset() {
      timed.reset();
      weather.reset();
      offset = recentBest = -Infinity;
      windowStart = undefined;
    },
    receive(state, receivedAt, confirmed) {
      if (!supported) return;
      if (!confirmed) clear();
      if (!state) return;
      if (!Number.isSafeInteger(state.nowMs) || state.nowMs < 0) return clear();
      observeClock(state.nowMs, receivedAt);
      timed.receive(state, state.nowMs, offset, confirmed);
      weather.receive(state.weather, state.nowMs, offset, confirmed);
    },
    report() {
      if (!supported) return {};
      return {
        visualSeq: timed.seq,
        visualPainted: timed.painted,
        visualV2: true,
        weatherSeq: weather.seq,
        weatherPainted: weather.painted,
      };
    },
  };
}
