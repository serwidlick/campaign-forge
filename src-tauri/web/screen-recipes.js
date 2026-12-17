import { leafColor, particleField } from "./screen-particles.js";
import { mistTexture } from "./screen-weather.js";
import { videoPressure } from "./screen-shaders.js";

// No campaign data or drawing instructions beyond this closed set of
// controls. The same validator is used by the editor and the receiver.
export function validRecipe(recipe, settings, editing = false) {
  const { recipe: limits, strength } = settings;
  const within = (value, { min, max } = strength) =>
    Number.isInteger(value) && value >= min && value <= max;
  if (
    !recipe ||
    !Number.isInteger(recipe.version) ||
    recipe.version < 1 ||
    recipe.version > limits.levels ||
    !Array.isArray(recipe.layers) ||
    !recipe.layers.length ||
    recipe.layers.length > limits.maxLayers ||
    Object.keys(recipe).some((k) => k !== "layers" && k !== "version")
  )
    return false;
  const ids = new Set();
  let artwork = false,
    visible = false;
  let required = recipe.layers.length > 1 ? 2 : 1;
  for (const layer of recipe.layers) {
    if (!layer || typeof layer !== "object") return false;
    const keys = ["renderer", "color"];
    if (editing) {
      if (
        typeof layer.id !== "string" ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(layer.id) ||
        ids.has(layer.id) ||
        (layer.hidden !== undefined && typeof layer.hidden !== "boolean")
      )
        return false;
      ids.add(layer.id);
      keys.push("id", "hidden");
    }
    if (!layer.hidden) visible = true;
    if (
      layer.color !== undefined &&
      (typeof layer.color !== "string" || !/^#[a-f0-9]{6}$/i.test(layer.color))
    )
      return false;
    if (layer.renderer === "particles") {
      keys.push("shape", "motion", "density", "size", "speed", "drift");
      if (
        !limits.shapes.includes(layer.shape) ||
        !limits.motions.includes(layer.motion) ||
        !within(layer.density) ||
        !within(layer.size) ||
        !within(layer.speed) ||
        !within(layer.drift, limits.drift)
      )
        return false;
    } else {
      keys.push("opacity");
      if (!within(layer.opacity)) return false;
      if (layer.renderer === "artwork") {
        if (artwork || layer.color !== undefined) return false;
        artwork = true;
        required = 3;
      } else if (layer.renderer === "mist" || layer.renderer === "vignette") {
        required = Math.max(required, 2);
      } else return false;
    }
    if (Object.keys(layer).some((key) => !keys.includes(key))) return false;
  }
  // Public recipes deliberately omit hidden layers, even artwork.
  return (
    visible &&
    recipe.version >= required &&
    (!editing || recipe.version !== 3 || artwork) &&
    new TextEncoder().encode(JSON.stringify(recipe)).length <= limits.maxBytes
  );
}

// The first shadow, translucent texture upload and radial gradient can stall
// video on a cold display. Exercise them once on a small, detached surface.
export function warmCanvas(doc) {
  try {
    const canvas = doc.createElement("canvas");
    canvas.width = 128;
    canvas.height = 72;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const sparks = particleField(
      {
        shape: "glow",
        motion: "rise",
        speed: 40,
        drift: 0,
        size: 30,
        density: 100,
      },
      0,
      10,
      "#ffac4a",
    );
    const mist = mistTexture(doc, "#c6d0d8");
    if (mist) ctx.drawImage(mist.draw(1.75, 50), 0, 0, 128, 72);
    ctx.save();
    const vignette = recipeBrush(
      doc,
      { renderer: "vignette", opacity: 70 },
      0,
      "#061325",
    );
    vignette(ctx, 128, 72);
    ctx.restore();
    sparks.brush(doc)(ctx, 128, 72, 1.75, 0.5);
  } catch {
    // An actual cue can still use the static drawing.
  }
}

// All active parts of a custom effect share the same canvas and clock.
function recipeBrush(doc, layer, index, color, particles, image) {
  if (particles) return particles.brush(doc);
  if (layer.renderer === "artwork") {
    return (ctx, w, h) => {
      const scale = Math.min(w / image.naturalWidth, h / image.naturalHeight);
      const width = image.naturalWidth * scale,
        height = image.naturalHeight * scale;
      ctx.globalAlpha = layer.opacity / 100;
      ctx.drawImage(image, (w - width) / 2, (h - height) / 2, width, height);
    };
  }
  if (layer.renderer === "vignette") {
    let gradient, width, height;
    return (ctx, w, h) => {
      ctx.scale(w, h);
      if (width !== w || height !== h) {
        gradient = ctx.createRadialGradient(0.5, 0.5, 0.21, 0.5, 0.5, 0.71);
        gradient.addColorStop(0, color + "00");
        gradient.addColorStop(0.55, color + "50");
        gradient.addColorStop(1, color);
        width = w;
        height = h;
      }
      ctx.globalAlpha = layer.opacity / 100;
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, 1, 1);
    };
  }
  const mist = mistTexture(doc, color);
  if (!mist) throw Error("Mist canvas unavailable");
  return (ctx, w, h, time, strength) => {
    ctx.globalAlpha = layer.opacity / 100;
    ctx.drawImage(mist.draw(time + index * 17, strength * 100), 0, 0, w, h);
  };
}

function recipeStill(doc, layers, image) {
  const still = doc.createElement("span");
  Object.assign(still.style, {
    position: "absolute",
    inset: "0",
    containerType: "size",
  });
  for (const { layer, color, particles } of layers) {
    const part = doc.createElement("span");
    Object.assign(part.style, {
      position: "absolute",
      inset: "0",
      opacity: String((layer.opacity ?? 100) / 100),
    });
    if (layer.renderer === "particles") {
      for (const p of particles.still()) {
        const mark = doc.createElement("span");
        const { x, y, angle, alpha } = p;
        const leaf = layer.shape === "leaf";
        Object.assign(mark.style, {
          position: "absolute",
          left: x * 100 + "%",
          top: y * 100 + "%",
          width: p.radius * (leaf ? 110 : 92) + "cqmin",
          height: p.radius * (leaf ? 190 : 92) + "cqmin",
          transform: "translate(-50%, -50%) rotate(" + angle + "rad)",
          opacity: String(alpha),
          background: leaf
            ? leafColor(color, Math.floor(p.variant / 3))
            : color,
          borderRadius: leaf ? "90% 5%" : "50%",
          boxShadow: layer.shape === "glow" ? "0 0 1cqmin " + color : "none",
        });
        part.append(mark);
      }
    } else if (layer.renderer === "artwork") {
      const copy = image.cloneNode();
      Object.assign(copy.style, {
        width: "100%",
        height: "100%",
        objectFit: "contain",
      });
      part.append(copy);
    } else {
      part.style.background =
        layer.renderer === "mist"
          ? "radial-gradient(ellipse at 40% 80%, " +
            color +
            "99, transparent 75%)"
          : "radial-gradient(ellipse, transparent 30%, " + color + ")";
    }
    still.append(part);
  }
  return still;
}

export function drawAtmosphere(
  container,
  cue,
  reducedMotion,
  receipt,
  settings,
  image,
) {
  const doc = container.ownerDocument;
  const view = doc.defaultView;
  const still =
    reducedMotion ??
    view?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  const node = doc.createElement("span");
  node.setAttribute("data-effect", "atmosphere");
  Object.assign(node.style, {
    position: "absolute",
    inset: "0",
    overflow: "hidden",
    pointerEvents: "none",
  });
  const particleLayers = cue.recipe.layers.filter(
    (l) => l.renderer === "particles",
  ).length;
  const layers = cue.recipe.layers.map((layer, index) => {
    const color = layer.color ?? cue.color;
    const particles =
      layer.renderer === "particles"
        ? particleField(layer, index, Math.floor(240 / particleLayers), color)
        : null;
    return { layer, color, particles };
  });
  let frame,
    canvas,
    resize,
    neighbours,
    strength,
    redraw,
    disposed = false,
    fallback = false;
  const current = () => !disposed && (!receipt || receipt.current());
  const release = () => {
    if (frame != null) view.cancelAnimationFrame(frame);
    frame = undefined;
    resize?.disconnect();
    neighbours?.disconnect();
    resize = neighbours = redraw = undefined;
    canvas?.removeEventListener?.("contextlost", recover);
    canvas?.remove?.();
    canvas = undefined;
  };
  function remove() {
    disposed = true;
    release();
    node.remove();
  }
  function recover() {
    if (fallback || !current()) return;
    fallback = true;
    try {
      const drawing = recipeStill(doc, layers, image);
      release();
      node.append(drawing);
    } catch {
      remove();
      receipt?.failed?.();
    }
  }
  remove.setStrength = (value) => {
    if (
      Number.isInteger(value) &&
      value >= settings.strength.min &&
      value <= settings.strength.max
    ) {
      strength = value / 100;
      node.style.opacity = String(strength);
      if (still && current() && !fallback) redraw?.();
    }
  };
  remove.setStrength(cue.strength ?? settings.strength.default);
  try {
    canvas = doc.createElement("canvas");
    canvas.setAttribute("data-moving", String(!still));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error("Canvas unavailable");
    Object.assign(canvas.style, {
      width: "100%",
      height: "100%",
      display: "block",
    });
    const brushes = layers.map(({ layer, color, particles }, i) =>
      recipeBrush(doc, layer, i, color, particles, image),
    );
    const start = view.performance.now();
    // Reserve room for the existing shaders. A weather change must never
    // restart the composition, its elapsed time or its linked voice.
    function occupants() {
      const siblings = container.querySelectorAll?.(
        '[data-effect="atmosphere"]',
      );
      return (siblings?.length ?? 0) + (node.parentNode === container ? 0 : 1);
    }
    const hasWeather = () =>
      !!container.querySelector?.("[data-weather-drawing]");
    let pressure = videoPressure(doc);
    let count = occupants(),
      crowded = count > 1 || hasWeather(),
      reduced = false;
    let last = start,
      slow = 0;
    let sized = false;
    function paint() {
      const w = canvas.width,
        h = canvas.height;
      const time = still
        ? 1.75
        : (receipt?.elapsed?.() ?? view.performance.now() - start) / 1000;
      ctx.clearRect(0, 0, w, h);
      for (const brush of brushes) {
        ctx.save();
        brush(ctx, w, h, time, strength);
        ctx.restore();
      }
      if (ctx.isContextLost?.()) throw Error("Lost canvas");
    }
    redraw = () => {
      try {
        paint();
      } catch {
        recover();
      }
    };
    function measure() {
      if (!current() || fallback) return;
      const width = container.clientWidth || 640,
        height = container.clientHeight || 360;
      // Share the overlay's raster budget across simultaneous atmospheres.
      // Existing cues can resize without replacing nodes or restarting.
      const limit = Math.min(
        reduced ? 220000 : crowded ? 360000 : 800000,
        [800000, 520000, 290000, 160000][pressure] / count,
      );
      const scale = Math.min(
        2,
        1600 / Math.max(width, height),
        Math.sqrt(limit / (width * height)),
      );
      // ResizeObserver also calls us once at registration. Reassigning
      // the same canvas dimensions clears the backing store and redraws
      // the entire composition during the first video frame.
      const w = Math.max(1, Math.floor(width * scale));
      const h = Math.max(1, Math.floor(height * scale));
      if (sized && canvas.width === w && canvas.height === h) return;
      canvas.width = w;
      canvas.height = h;
      sized = true;
      redraw();
      return true;
    }
    function tick(now) {
      if (!current() || fallback) return;
      const next = videoPressure(doc);
      if (pressure !== next) {
        pressure = next;
        if (measure()) last = now;
        if (fallback) return;
      }
      const fps = Math.min(
        reduced ? 15 : crowded ? 20 : 30,
        [30, 24, 18, 15][pressure],
      );
      const interval = 1000 / fps;
      if (now - last >= interval - 1) {
        const started = view.performance.now();
        redraw();
        if (fallback) return;
        const gap = now - last;
        if (
          (last > 0 && gap > Math.max(75, interval * 1.6) && gap < 500) ||
          view.performance.now() - started > 18
        )
          slow++;
        else slow = Math.max(0, slow - 1);
        if (slow >= 4) {
          if (reduced) return recover();
          reduced = true;
          measure();
          slow = 0;
        }
        last = now;
      }
      if (!fallback) frame = view.requestAnimationFrame(tick);
    }
    node.append(canvas);
    canvas.addEventListener("contextlost", recover);
    measure();
    if (!fallback && view.ResizeObserver) {
      resize = new view.ResizeObserver(measure);
      resize.observe(container);
    }
    if (!fallback && view.MutationObserver) {
      neighbours = new view.MutationObserver(() => {
        count = occupants();
        crowded = count > 1 || hasWeather();
        measure();
      });
      neighbours.observe(container, { childList: true });
    }
    if (!still && !fallback) frame = view.requestAnimationFrame(tick);
  } catch {
    recover();
  }
  if (current()) {
    if (receipt?.insert) receipt.insert(node);
    else container.append(node);
    receipt?.drawn();
  }
  return remove;
}
