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

// Generate samples by stable layer index. No frame-to-frame integration,
// wall-clock randomness or private layer IDs are needed to join in progress.
function recipeRandom(seed) {
  let n = Math.imul(seed ^ (seed >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function recipeParticles(layer, index, budget) {
  const count = Math.max(1, Math.round((budget * layer.density) / 100));
  return Array.from({ length: count }, (_, i) => {
    const seed = (index + 1) * 17389 + i * 7;
    const depth = 0.32 + 0.68 * recipeRandom(seed);
    return {
      x: recipeRandom(seed + 1),
      y: recipeRandom(seed + 2),
      phase: recipeRandom(seed + 3) * Math.PI * 2,
      spin: recipeRandom(seed + 4) * 2 - 1,
      radius: (0.004 + layer.size * 0.00027) * depth,
      velocity: (0.014 + 0.0016 * layer.speed) * depth,
      depth,
    };
  });
}

function recipePoint(p, layer, time) {
  const lift = layer.motion === "rise";
  const across = layer.motion === "drift";
  const t = time * p.velocity;
  const wrap = (n) => (n - Math.floor(n)) * 1.1 - 0.05;
  const flutter = Math.sin(p.phase + t * 17);
  return {
    x: wrap(
      p.x +
        t * (layer.drift / 100 + (across ? 0.65 : 0)) +
        flutter * (across ? 0.04 : 0.012),
    ),
    y: wrap(
      p.y +
        t * (lift ? -1 : across ? 0.45 : 1) +
        0.009 * Math.cos(p.phase + t * 13),
    ),
    angle: p.phase + p.spin * t * 12 + flutter * 0.45,
    alpha: Math.max(0.08, p.depth * (0.8 + flutter * 0.2)),
  };
}

function recipeSprite(doc, shape, color) {
  const sprite = doc.createElement("canvas");
  sprite.width = sprite.height = 64;
  const ctx = sprite.getContext("2d");
  if (!ctx) throw Error("Sprite canvas unavailable");
  ctx.translate(32, 32);
  if (shape === "glow") {
    const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, 32);
    glow.addColorStop(0, "#fff");
    glow.addColorStop(0.12, color);
    glow.addColorStop(0.35, color + "88");
    glow.addColorStop(1, color + "00");
    ctx.fillStyle = glow;
    ctx.fillRect(-32, -32, 64, 64);
  } else if (shape === "leaf") {
    const gradient = ctx.createLinearGradient(-16, 0, 16, 0);
    gradient.addColorStop(0, color + "88");
    gradient.addColorStop(0.48, color);
    gradient.addColorStop(1, color + "bb");
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.moveTo(-2, 25);
    ctx.bezierCurveTo(-25, 5, -13, -14, 10, -30);
    ctx.bezierCurveTo(8, -16, 28, 7, -2, 25);
    ctx.fill();
    ctx.strokeStyle = "#42281299";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-6, 31);
    ctx.quadraticCurveTo(4, 13, 6, -19);
    ctx.stroke();
  } else {
    ctx.strokeStyle = color;
    ctx.lineCap = "round";
    ctx.lineWidth = 4;
    for (let arm = 0; arm < 6; arm++) {
      ctx.rotate(Math.PI / 3);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, 28);
      ctx.moveTo(-7, 21);
      ctx.lineTo(0, 15);
      ctx.lineTo(7, 21);
      ctx.stroke();
    }
  }
  return sprite;
}

// All layers share a single bounded canvas. Cache the little sprites and
// fog texture and only move them at paint time.
function recipeBrush(doc, layer, index, color, particles, image) {
  if (layer.renderer === "particles") {
    const stamp = recipeSprite(doc, layer.shape, color);
    return (ctx, w, h, time) => {
      const size = Math.min(w, h);
      for (const p of particles) {
        const { x, y, angle, alpha } = recipePoint(p, layer, time);
        const r = size * p.radius * (layer.shape === "glow" ? 1.6 : 1);
        ctx.globalAlpha = alpha;
        // A round glow needs no rotation or per-particle matrix stack.
        if (layer.shape === "glow") {
          ctx.drawImage(stamp, x * w - r, y * h - r, r * 2, r * 2);
          continue;
        }
        ctx.save();
        ctx.translate(x * w, y * h);
        ctx.rotate(angle);
        if (layer.shape === "leaf")
          ctx.scale(0.4 + 0.6 * Math.abs(Math.cos(angle * 1.5)), 1);
        ctx.drawImage(stamp, -r, -r, r * 2, r * 2);
        ctx.restore();
      }
    };
  }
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
  const veil = doc.createElement("canvas");
  veil.width = 384;
  veil.height = 160;
  const fog = veil.getContext("2d");
  if (!fog) throw Error("Mist canvas unavailable");
  // Scale one soft brush to form the clouds, including only the copies
  // crossing an edge of this seamless texture.
  const cloud = fog.createRadialGradient(0, 0, 0, 0, 0, 1);
  cloud.addColorStop(0, color + "5c");
  cloud.addColorStop(1, color + "00");
  fog.fillStyle = cloud;
  for (let i = 0; i < 30; i++) {
    const seed = (index + 1) * 300 + i * 3;
    const x = recipeRandom(seed) * veil.width,
      y = 48 + recipeRandom(seed + 1) * 120;
    const radius = 30 + recipeRandom(seed + 2) * 62;
    for (const cx of [x - veil.width, x, x + veil.width]) {
      if (cx + radius <= 0 || cx - radius >= veil.width) continue;
      fog.setTransform(radius, 0, 0, radius, cx, y);
      fog.fillRect(-1, -1, 2, 2);
    }
  }
  return (ctx, w, h, time) => {
    ctx.globalAlpha = layer.opacity / 100;
    const x = Math.floor(((time / 76) % 1) * w);
    ctx.drawImage(veil, x - w, 0, w, h);
    ctx.drawImage(veil, x, 0, w, h);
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
      for (const p of particles.slice(0, 60)) {
        const mark = doc.createElement("span");
        const { x, y, angle, alpha } = recipePoint(p, layer, 1.75);
        const leaf = layer.shape === "leaf";
        Object.assign(mark.style, {
          position: "absolute",
          left: x * 100 + "%",
          top: y * 100 + "%",
          width: p.radius * (leaf ? 110 : 92) + "cqmin",
          height: p.radius * (leaf ? 190 : 92) + "cqmin",
          transform: "rotate(" + angle + "rad)",
          opacity: String(alpha),
          background: color,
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
  const layers = cue.recipe.layers.map((layer, index) => ({
    layer,
    color: layer.color ?? cue.color,
    particles:
      layer.renderer === "particles"
        ? recipeParticles(layer, index, Math.floor(240 / particleLayers))
        : [],
  }));
  let frame,
    canvas,
    resize,
    neighbours,
    disposed = false,
    fallback = false;
  const current = () => !disposed && (!receipt || receipt.current());
  const release = () => {
    if (frame != null) view.cancelAnimationFrame(frame);
    frame = undefined;
    resize?.disconnect();
    neighbours?.disconnect();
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
    )
      node.style.opacity = String(value / 100);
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
        brush(ctx, w, h, time);
        ctx.restore();
      }
      if (ctx.isContextLost?.()) throw Error("Lost canvas");
    }
    function measure() {
      if (!current() || fallback) return;
      const width = container.clientWidth || 640,
        height = container.clientHeight || 360;
      // Share the overlay's raster budget across simultaneous atmospheres.
      // Existing cues can resize without replacing nodes or restarting.
      const limit = Math.min(
        reduced ? 220000 : crowded ? 360000 : 800000,
        800000 / count,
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
      try {
        paint();
      } catch {
        recover();
      }
    }
    function tick(now) {
      if (!current() || fallback) return;
      const interval = 1000 / (reduced ? 15 : crowded ? 20 : 30);
      if (now - last >= interval - 1) {
        const started = view.performance.now();
        try {
          paint();
        } catch {
          recover();
          return;
        }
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
