import visualCatalogue from "../visual-presets.json" with { type: "json" };
import { warmWeather, weatherDrawings } from "./screen-weather.js";
import { drawAtmosphere, validRecipe, warmCanvas } from "./screen-recipes.js";

const { settings: visualSettings, families: visualFamilies } = visualCatalogue;

// Use the same canvas-relative styles in the GM's private preview and on a TV.
// Only explicit display fields are read, even when passed a full GM definition.
const visualSymbols = {
  alert: "M12 5v9m0 4v1",
  bell: "M5 10a7 7 0 0 1 14 0c0 4 2 5 2 7H3c0-2 2-3 2-7M10 21h4",
  star: "m12 2 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1Z",
};

// The host sends a scaled, metadata-free PNG only for an active card.
const maxVisualBytes = 1_100_000;

// Only projected public effects belong here. The host turns a map highlight
// into a focus ring, and checks the artwork before sending a card. A draw
// function builds a static effect and can return measure, animate and
// setStrength hooks. All effects share motion preferences and cancellation.
function validVisualImage({ data, visualSeq }) {
  if (visualSeq !== undefined)
    return (
      data === undefined && Number.isSafeInteger(visualSeq) && visualSeq > 0
    );
  return data instanceof Uint8Array
    ? data.length <= maxVisualBytes
    : typeof data === "string" &&
        data.length <= 4 * Math.ceil(maxVisualBytes / 3) &&
        data.startsWith("iVBORw0KGgoAAAANSUhEUg");
}
const cardEffect = {
  valid: (cue) =>
    ["left", "middle", "right"].includes(cue.placement) &&
    validVisualImage(cue),
  decode: decodeVisualCard,
  draw: visualCard,
};

const visualEffects = {
  title: {
    valid: ({ placement, text }) =>
      ["top", "middle", "bottom"].includes(placement) &&
      typeof text === "string" &&
      text.length <= 200 &&
      text.trim().length > 0 &&
      Array.from(text).length <= 100 &&
      text.split("\n").length <= 2 &&
      !/[\p{Cc}\u2028\u2029]/u.test(text.replaceAll("\n", "")),
    draw: visualTitle,
  },
  focus: {
    valid: ({ center, radius }) =>
      Array.isArray(center) &&
      center.length === 2 &&
      center.every((n) => Number.isFinite(n) && n >= 0 && n <= 1) &&
      Number.isFinite(radius) &&
      radius >= visualSettings.radius.min &&
      radius <= visualSettings.radius.max,
    draw: visualRing,
  },
  edge: {
    valid: ({ icon }) =>
      typeof icon === "string" && Object.hasOwn(visualSymbols, icon),
    draw: visualEdge,
  },
  image: cardEffect,
  portrait: cardEffect,
  atmosphere: {
    valid: (cue) => {
      if (!validRecipe(cue.recipe, visualSettings)) return false;
      const hasArt = cue.recipe.layers.some(
        (layer) => layer.renderer === "artwork",
      );
      return hasArt
        ? validVisualImage(cue)
        : cue.data === undefined && cue.visualSeq === undefined;
    },
  },
  ...Object.fromEntries(
    Object.entries(weatherDrawings).map(([kind, draw]) => [kind, { draw }]),
  ),
};

function validStrength(strength) {
  const { min, max } = visualSettings.strength;
  return Number.isInteger(strength) && strength >= min && strength <= max;
}

// Resolve once per new occurrence. Repeated polls and clock corrections
// reuse the original mounted effect without decoding or validating again.
function prepareVisualEffect(cue) {
  if (
    typeof cue?.kind !== "string" ||
    !Object.hasOwn(visualEffects, cue.kind) ||
    typeof cue.color !== "string" ||
    !/^#[0-9a-f]{6}$/i.test(cue.color) ||
    !Number.isInteger(cue.durationMs) ||
    cue.durationMs < visualSettings.durationMs.min ||
    cue.durationMs > visualSettings.durationMs.max
  )
    return;
  const effect = visualEffects[cue.kind];
  const weather = visualFamilies.weather[cue.kind];
  if (
    (cue.visualSeq !== undefined &&
      !effect.decode &&
      cue.kind !== "atmosphere") ||
    (cue.kind !== "atmosphere" && cue.recipe !== undefined) ||
    (cue.flash !== undefined &&
      (!weather?.flash || typeof cue.flash !== "boolean")) ||
    (cue.strength !== undefined &&
      (!weather || !validStrength(cue.strength))) ||
    (effect.valid && !effect.valid(cue))
  )
    return;
  return (container, reducedMotion, receipt, imageBytes) => {
    // The live renderer supplies the approved bytes from the occurrence.
    // Private drafts can already have a projected image from the editor.
    const imageCue =
      cue.visualSeq === undefined ? cue : { kind: cue.kind, data: imageBytes };
    if (cue.kind === "atmosphere") {
      const draw = (image) =>
        drawAtmosphere(
          container,
          cue,
          reducedMotion,
          receipt,
          visualSettings,
          image,
        );
      if (cue.data === undefined && cue.visualSeq === undefined) return draw();
      return decodeVisualCard(container, imageCue, draw, receipt);
    }
    function mount(image) {
      const remove = mountVisual(container, cue, effect.draw, {
        reducedMotion,
        image,
        insert: receipt?.insert,
        elapsed: receipt?.elapsed?.() ?? 0,
      });
      receipt?.drawn();
      return remove;
    }
    return effect.decode
      ? effect.decode(container, imageCue, mount, receipt)
      : mount();
  };
}

const effectKinds = Object.freeze(Object.keys(visualEffects));
// Trial surfaces can remount many times in a single GM document.
const preparedDisplays = new WeakSet();
export const screenEffects = Object.freeze({
  kinds: effectKinds,
  weatherKinds: Object.freeze([...Object.keys(weatherDrawings), "atmosphere"]),
  durationMs: visualSettings.durationMs,
  prepare: prepareVisualEffect,
  warm(doc) {
    if (preparedDisplays.has(doc)) return;
    preparedDisplays.add(doc);
    warmWeather(doc);
    doc.defaultView?.requestIdleCallback?.(() => warmCanvas(doc));
  },
});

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
  return { measure: () => fitVisualTitle(element) };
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
  function setCenter(point) {
    element.style.visibility = point ? "" : "hidden";
    if (!point) return;
    const [x, y] = point;
    element.style.left = x * 100 + "%";
    element.style.top = y * 100 + "%";
  }
  setCenter(center);
  Object.assign(element.style, {
    position: "absolute",
    transform: "translate(-50%, -50%)",
    width: radius * 200 + "cqmin",
    aspectRatio: "1",
    borderRadius: "50%",
    border: "max(1px, 0.65cqmin) solid " + color,
    boxShadow:
      "0 0 0 0.2cqmin #000a, inset 0 0 0 0.2cqmin #000a, 0 0 2cqmin " + color,
  });
  return {
    setCenter,
    animate() {
      element.animate(
        [1, 1.08, 1].map((scale) => ({
          transform: "translate(-50%, -50%) scale(" + scale + ")",
        })),
        { duration: 600, easing: "ease-in-out" },
      );
    },
  };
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

function visualCard(element, { color, kind, placement }, { image }) {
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
function decodePng(data) {
  const raw = atob(data);
  if (raw.length > maxVisualBytes || raw.length < 33) return;
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
function visualPng(data) {
  const bytes = data instanceof Uint8Array ? data : decodePng(data);
  if (!bytes || bytes.length < 33 || bytes.length > maxVisualBytes) return;
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (
    header.getUint32(0) !== 0x89504e47 ||
    header.getUint32(4) !== 0x0d0a1a0a ||
    header.getUint32(12) !== 0x49484452
  )
    return;
  for (const dimension of [header.getUint32(16), header.getUint32(20)]) {
    if (dimension < 1 || dimension > 512) return;
  }
  return new Blob([bytes], { type: "image/png" });
}

// Overlapping lightning bolts keep their own animation and clock. Only the
// first enabled strike gets a full-screen flash, so their brightness and
// flash rates cannot add together. This also applies to private previews.
const flashing = new WeakSet();

function mountVisual(
  container,
  cue,
  draw,
  { reducedMotion, image, insert, elapsed },
) {
  const doc = container.ownerDocument;
  const layer = doc.createElement("span");
  Object.assign(layer.style, {
    position: "absolute",
    inset: "0",
    pointerEvents: "none",
    overflow: "hidden",
    containerType: "size",
  });
  layer.setAttribute("data-effect", cue.kind);
  if (cue.kind === "thunder" && cue.flash !== false) {
    if (Array.from(container.children).some((node) => flashing.has(node)))
      cue = { ...cue, flash: false };
    else flashing.add(layer);
  }
  if (Object.hasOwn(weatherDrawings, cue.kind))
    layer.setAttribute("data-weather-drawing", "true");
  const effect = doc.createElement("span");
  const { setStrength, setCenter, measure, animate, dispose } =
    draw(effect, cue, { layer, image }) ?? {};
  setStrength?.(cue.strength ?? visualSettings.strength.default);
  layer.append(effect);
  if (insert) insert(layer);
  else container.append(layer);
  measure?.();
  const reduce =
    reducedMotion ??
    doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  if (!reduce && effect.animate) {
    try {
      if (animate) animate(elapsed);
      else
        effect.animate([{ opacity: 0.25 }, { opacity: 1 }], { duration: 150 });
      if (elapsed > 0)
        for (const a of layer.getAnimations?.({ subtree: true }) ?? [])
          a.currentTime = elapsed;
    } catch {
      // Retain the static effect on older WebViews.
    }
  }
  const remove = () => {
    for (const animation of layer.getAnimations?.({ subtree: true }) ?? [])
      animation.cancel();
    dispose?.();
    layer.remove();
  };
  if (setCenter) remove.setCenter = setCenter;
  if (setStrength)
    remove.setStrength = (strength) => {
      if (validStrength(strength)) setStrength(strength);
    };
  return remove;
}

// Late image decodes must never insert a cancelled or expired card.
function decodeVisualCard(container, cue, mount, receipt) {
  const view = container.ownerDocument.defaultView;
  let url, remove, strength;
  function clear() {
    if (url) view.URL.revokeObjectURL(url);
    url = undefined;
    remove?.();
    remove = undefined;
  }
  // Artwork previews can change while the PNG is still decoding.
  if (cue.kind === "atmosphere")
    clear.setStrength = (value) => {
      if (!validStrength(value)) return;
      strength = value;
      remove?.setStrength?.(value);
    };
  function failed() {
    clear();
    if (receipt?.current()) receipt.failed?.();
  }
  try {
    const blob = visualPng(cue.data);
    if (!blob) {
      failed();
      return clear;
    }
    const image = new view.Image();
    image.alt = "";
    image.draggable = false;
    url = view.URL.createObjectURL(blob);
    image.src = url;
    void image
      .decode()
      .then(() => {
        if (!url || (receipt && !receipt.current())) return clear();
        remove = mount(image);
        if (strength !== undefined) remove?.setStrength?.(strength);
      })
      .catch(failed);
  } catch {
    // A damaged image cannot interrupt the base picture or earn a receipt.
    failed();
  }
  return clear;
}
