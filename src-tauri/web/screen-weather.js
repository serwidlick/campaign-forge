import { createWeatherCanvas } from "./screen-shaders.js";

// Each weather effect draws a static layer and exposes an in-place strength
// update. The shared renderer owns motion preferences, mounting and cleanup.
export const weatherDrawings = {
  rain: withCanvas(visualRain),
  mist: withCanvas(visualMist),
  thunder: withCanvas(visualThunder),
  waves: withCanvas(visualWaves),
};

// The browser keeps compiled shaders, so building the slow ones once in
// advance lets the first real cue start on time. Nothing is shown.
export function warmWeather(document) {
  for (const kind of ["waves", "thunder", "mist"]) {
    try {
      const drawing = createWeatherCanvas(
        document.createElement("span"),
        { kind, color: "#ffffff" },
        () => {},
        () => drawing.dispose(),
      );
    } catch {
      // The cue itself will choose the simpler drawing.
    }
  }
}

// Use the WebGL drawing where the display can draw it. Otherwise, or if it
// fails later, the fallback takes over at the current strength.
// Bound simultaneous WebGL contexts per display, including repeated
// weather kinds and private trials. Extra instances use the fallback.
const shaderCounts = new WeakMap();
function withCanvas(fallback) {
  return (element, cue, mounted) => {
    const doc = element.ownerDocument;
    let shader = false;
    function release() {
      if (!shader) return;
      shader = false;
      shaderCounts.set(doc, shaderCounts.get(doc) - 1);
    }
    let drawing, strength, started;
    function simplify(render = fallback) {
      release();
      const next = render(element, cue, mounted, simplify);
      drawing = next;
      if (strength !== undefined) drawing.setStrength(strength);
      // Setting strength paints the first frame and can itself fail over.
      if (drawing !== next) return;
      if (started !== undefined) {
        // A lost context or slow device must not restart the storm or
        // trigger another flash partway through the same strike.
        const elapsed = (doc.defaultView.performance?.now() ?? 0) - started;
        drawing.animate(elapsed);
        for (const animation of mounted.layer.getAnimations?.({
          subtree: true,
        }) ?? [])
          animation.currentTime = elapsed;
      }
    }
    try {
      const count = shaderCounts.get(doc) ?? 0;
      if (count < 4) {
        drawing = createWeatherCanvas(element, cue, simplify);
        if (drawing) {
          shader = true;
          shaderCounts.set(doc, count + 1);
        }
      }
    } catch {
      // A partly supported WebGL must not stop the cue from appearing.
    }
    if (drawing)
      Object.assign(element.style, { position: "absolute", inset: "0" });
    else simplify();
    return {
      setStrength(percent) {
        strength = percent;
        drawing.setStrength(percent);
      },
      animate(elapsed = 0) {
        started = (doc.defaultView.performance?.now() ?? 0) - elapsed;
        drawing.animate(elapsed);
      },
      dispose() {
        release();
        drawing.dispose?.();
      },
    };
  };
}

// Weather moves pre-painted textures. Only their transforms or opacity
// change per frame. The shared renderer supplies the default strength.
function weatherTint(color, alpha) {
  return color + Math.round(alpha).toString(16).padStart(2, "0");
}

// Every display gets the same scatter, including a display joining mid-cue.
function weatherScatter(n) {
  const x = Math.sin(n * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

function weatherPath(svg, d, fill) {
  const path = svg.ownerDocument.createElementNS(
    "http://www.w3.org/2000/svg",
    "path",
  );
  path.setAttribute("d", d);
  path.setAttribute("fill", fill);
  svg.append(path);
  return path;
}

// The same three pre-painted splashes serve every occurrence. Keep the paths
// independent of cue colour, strength and display size.
const waveTextures = [];
function waveTexture(slosh) {
  const right = slosh === 1;
  let seed = slosh * 100000;
  const scatter = () => weatherScatter(++seed);
  const at = (x, y) => Math.round(right ? 760 - x : x) + " " + Math.round(y);
  const atDelta = (x, y) => Math.round(right ? -x : x) + " " + Math.round(y);

  const fleck = (x, y, r, dy) =>
    `M${at(x, y)}q${atDelta(r, (dy + 1.65) * r)} ${atDelta(2 * r, 2 * r * dy)}Z`;
  // Three depths of water, three of foam and the light and shade of the spray.
  const layers = Array(8).fill("");

  // Light comes through the sheet in broken ridges, with little knots of
  // white foam following the same direction as each ridge.
  const mouth = [335, 365, 310][slosh];
  for (let i = 0; i < 16; i++) {
    const lean = ((i + scatter()) / 16 - 0.58) * 1.27;
    const reach = 130 + 155 * scatter();
    const origin = mouth + 100 * lean;
    for (let j = 0; j < 11; j++) {
      const t = (j + scatter()) / 11;
      const x = t * reach;
      const y = origin + lean * x + Math.sin(t * 6 + i) * 15;
      const size = 12 + scatter() * 35 * (1 - 0.5 * t);
      for (let k = 0; k < 3; k++) {
        const r = size * (0.85 - k * 0.18),
          v = y + (scatter() - 0.5) * size;
        for (let n = 0; n < 24; n++) {
          const a = (n * Math.PI) / 12,
            dx = Math.cos(a) * r * (scatter() + 0.75);
          layers[k] +=
            (n ? " " : "M") +
            at(x + dx, v + lean * dx + Math.sin(a) * r * (scatter() - 0.12));
        }
        layers[k] += "Z";
      }
      for (let b = 0; b < 10; b++) {
        const bx = x + (scatter() - 0.5) * size * 2.9;
        const by = y + lean * (bx - x) + (scatter() - 0.5) * size * 1.45;
        for (let k = 0; k < 5; k++) {
          const x1 = bx + (scatter() - 0.5) * 28;
          const y1 = by + (x1 - bx) * lean + (scatter() - 0.5) * 15;
          const r = 0.72 + scatter() ** 3 * 1.68;
          layers[3 + Math.floor(scatter() * 3)] += fleck(x1, y1, r, lean);
        }
      }
    }
  }
  // Fast drops catch light on their rims. Most are only flecks.
  for (let i = 0; i < 1300; i++) {
    const lean = (scatter() - 0.62) * 1.38;
    const x = scatter() ** 2.5 * 470 + 85;
    const y = mouth + (x + 90) * lean + scatter() * 48 - 24;
    const r = 0.32 + scatter() ** 16 * 2.35;
    if (r < 0.8) layers[6] += fleck(x, y, r * 3, lean);
    else {
      const tilt = Math.round(
        ((right ? -1 : 1) * Math.atan(lean) * 180) / Math.PI,
      );
      layers[6] += `M${at(x, y)}a${Math.round(r * 2.9)} ${Math.round(r)} ${tilt} 1 1 .1 0`;
      layers[7] += fleck(x, y, r, lean);
    }
  }

  // Left on the glass. Heavier drops slide further than the small beads.
  const glass = [0, 1, 2].map((i) => {
    let body = "",
      glints = "";
    for (let n = 0; n < 24 - 6 * i; n++) {
      const x = 15 + scatter() ** 1.4 * 520;
      const y = mouth + (scatter() - 0.73) * 335;
      const r = 1 + i + Math.round(scatter() * (1 + i));
      body += `M${at(x, y - 2 * r)}q${-2 * r} ${3 * r} 0 ${3 * r}q${2 * r} 0 0 ${-3 * r}Z`;
      glints +=
        `M${at(x + (right ? 0.5 : -0.5) * r, y)}q${r * 0.5} ${r} ${r} 0q${-r * 0.5} ${r * 1.7} ${-r} 0Z` +
        fleck(x - 0.3 * r, y - 0.8 * r, 0.45, 0);
    }
    return [body, glints];
  });
  return { layers, glass };
}

function visualWaves(element, { color }) {
  element.style.position = "absolute";
  const doc = element.ownerDocument;
  const sloshes = [0, 1, 2].map((slosh) => {
    const right = slosh === 1;
    const sheet = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
    sheet.setAttribute("viewBox", "0 0 760 520");
    sheet.setAttribute(
      "preserveAspectRatio",
      right ? "xMaxYMid meet" : "xMinYMid meet",
    );
    Object.assign(sheet.style, {
      position: "absolute",
      overflow: "visible",
      [right ? "right" : "left"]: "0",
      top: "0",
      height: "100%",
      transformOrigin: right ? "100% 75%" : "0% 75%",
      opacity: slosh ? "0" : "1",
    });

    const { layers, glass } = (waveTextures[slosh] ??= waveTexture(slosh));
    const fills = [
      weatherTint(color, 95),
      "#dfedff65",
      "#eff6ff8c",
      "#16355b85",
      "#f4fbffb0",
      "#ffffffcc",
      "#e7f9ffcc",
      "#1b314ea0",
    ];
    const paths = layers.map((d, i) => weatherPath(sheet, d, fills[i]));
    for (let j = 0; j < 3; j++) paths[j].style.filter = `blur(${3 - j}px)`;
    const runs = glass.map(([body, glints]) => [
      weatherPath(sheet, body, "#0b233e57"),
      weatherPath(sheet, glints, "#f4fbffaf"),
    ]);
    element.append(sheet);
    return { sheet, paths, runs };
  });
  return {
    setStrength(strength) {
      const size = 60 + 0.8 * strength;
      // Keep the launch point three quarters of the way down either edge.
      element.style.inset = `${(100 - size) * 0.75}% 0 ${(100 - size) * 0.25}%`;
      for (const { sheet } of sloshes) sheet.style.width = size + "%";
    },
    animate() {
      sloshes.forEach(({ sheet, paths, runs }, i) => {
        const duration = 11400;
        const start = [0, 3700, 7800][i];
        const play = (el, frames) =>
          el.animate(
            [
              { offset: 0, opacity: 0 },
              ...frames.map(([ms, opacity, transform, easing = "linear"]) => ({
                offset: (start + ms) / duration,
                opacity,
                ...(transform ? { transform } : {}),
                easing,
              })),
              { offset: 1, opacity: 0 },
            ],
            { duration, iterations: Infinity },
          );
        play(sheet, [
          [0, 0],
          [100, 1],
          [3200, 1],
          [3500, 0],
        ]);
        // Separate flights let the spray pull free as the sheet falls.
        paths.forEach((p, j) => {
          const flight = Math.min(j, 6);
          p.style.transformOrigin = sheet.style.transformOrigin;
          play(p, [
            [0, 0, "scale(.07)"],
            [150, 1, "scale(.24)", "ease-out"],
            [850 + flight * 30, 1, "scale(1)", "ease-in"],
            [
              1800 + flight * 110,
              0,
              `translateY(80%) scale(${1.2 + flight * 0.1})`,
            ],
          ]);
        });
        runs.forEach((group, j) => {
          const land = 720 + 220 * j;
          for (const p of group)
            play(p, [
              [land, 0, "translateY(0)", "ease-in"],
              [land + 120, 1],
              [land + 2080, 0, `translateY(${12 + 14 * j}%)`],
            ]);
        });
      });
    },
  };
}

function visualRain(element, { color }) {
  const doc = element.ownerDocument;
  Object.assign(element.style, {
    position: "absolute",
    inset: "0",
    backgroundImage: [
      `radial-gradient(ellipse 35% 95% at 30% 30%, ${color}13, transparent)`,
      `repeating-linear-gradient(81deg, transparent, ${color}05 1cqh, transparent 2cqh, ${color}08 2.6cqh, transparent 4cqh)`,
    ].join(","),
  });
  function surface(width, height) {
    const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("preserveAspectRatio", "none");
    Object.assign(svg.style, {
      position: "absolute",
      inset: "0",
      width: "100%",
      height: "100%",
    });
    element.append(svg);
    return svg;
  }

  // Paint each depth once. The sheets travel exactly one repeat along
  // their own slant. Include the tails that straddle the upper seam.
  function sheet(period, count, length, slant, duration) {
    const svg = surface(1000, 1000 + period);
    const skew = `skewX(-${slant}deg)`;
    Object.assign(svg.style, {
      left: "-18cqh",
      width: "calc(100% + 36cqh)",
      height: `${100 + period / 10}%`,
      transform: skew,
    });
    const streaks = ["", "", ""];
    for (let i = 0; i < count; i++) {
      const n = period * 10 + i * 4;
      const x = Math.floor(weatherScatter(n) * 1000);
      const y = Math.floor(weatherScatter(n + 1) * period);
      const size = Math.round(length * (0.45 + weatherScatter(n + 2)));
      const width = (0.18 + weatherScatter(n + 3) * 0.42).toFixed(2);
      for (let top = y - period; top < 1000 + period; top += period) {
        if (top + size > 0)
          streaks[i % streaks.length] +=
            `M${x} ${top}l-${width} ${size}h${width}Z`;
      }
    }
    const bands = streaks.map((d) => {
      const edge = weatherPath(svg, d, "#03111d88");
      edge.setAttribute("transform", "translate(0.65 0)");
      return [
        edge,
        weatherPath(svg, d, color),
        weatherPath(svg, d, "#ffffff99"),
      ];
    });
    return {
      density(strength, opacity) {
        svg.style.opacity = String(opacity);
        bands.forEach((paths, i) => {
          const shown = Math.max(0, Math.min(1, 0.55 + strength * 0.0245 - i));
          for (const path of paths) path.style.opacity = String(shown);
        });
      },
      fall() {
        svg.animate(
          [
            { transform: `${skew} translateY(-${period / 10}cqh)` },
            { transform: skew },
          ],
          { duration, iterations: Infinity },
        );
      },
    };
  }
  const far = sheet(630, 395, 52, 9, 520);
  const near = sheet(500, 135, 97, 12, 205);

  // A dark rim, a bright underside and a pinprick reflection per bead.
  const glass = surface(1000, 560);
  let rims = "",
    glints = "";
  for (let i = 0; i < 96; i++) {
    const x = Math.round(1000 * weatherScatter(i * 3 + 1));
    const y = Math.round(560 * weatherScatter(i * 3 + 2));
    const r = Math.round(1 + 3 * weatherScatter(i * 3 + 3) ** 3);
    rims += `M${x - r} ${y}a${r} ${r} 0 1 1 ${2 * r} 0q-${r} ${r * 2} -${2 * r} 0Z`;
    glints += `M${x - r} ${y}q${r} ${r * 2} ${r * 2} 0q-${r} ${r * 2 + 1.5} -${2 * r} 0M${x - 1} ${y - r / 2}h1v1h-1Z`;
  }
  weatherPath(glass, rims, "#020b192d");
  weatherPath(glass, glints, "#f1fbffac");

  // A few heavy drops let go, catch, then dart again. Their smaller
  // beads stay behind on the glass instead of moving with the head.
  const runs = Array.from({ length: 8 }, (_, i) => {
    const drop = doc.createElement("span");
    const trail = doc.createElement("span");
    const at = {
      position: "absolute",
      left: `${(i + weatherScatter(i + 1)) * 12.5}%`,
      top: `${weatherScatter(i + 13) * 87}%`,
    };
    Object.assign(drop.style, at, {
      width: "1.45cqh",
      height: "1.65cqh",
      borderRadius: "58% 48% 55% 45%",
      background:
        "radial-gradient(circle at 30% 28%, white 3%, transparent 13%),linear-gradient(#061127aa, #06112712 55%, #f1fbff99)",
    });
    Object.assign(trail.style, at, {
      width: "0.35cqh",
      height: "0.35cqh",
      borderRadius: "50%",
      boxShadow:
        "0.6cqh 1cqh #fbfdff77, 0.4cqh 3.2cqh #fbfdff55, 0.8cqh 6cqh #fbfdff66, 0.5cqh 8cqh #fbfdff44",
      opacity: "0",
    });
    element.append(drop);
    element.append(trail);
    return () => {
      const duration = 4400 + weatherScatter(i + 27) * 4700;
      const timing = {
        duration,
        delay: -duration * weatherScatter(i + 55),
        iterations: Infinity,
      };
      drop.animate(
        [
          { offset: 0, transform: "none", opacity: 0 },
          { offset: 0.04, transform: "none", opacity: 1 },
          {
            offset: 0.36,
            transform: "none",
            opacity: 1,
            easing: "ease-in-out",
          },
          { offset: 0.43, transform: "translateY(11cqh)", opacity: 1 },
          {
            offset: 0.58,
            transform: "translateY(11cqh)",
            opacity: 1,
            easing: "ease-in-out",
          },
          { offset: 0.66, transform: "translate(-0.5cqh, 25cqh)", opacity: 1 },
          { offset: 1, transform: "translate(-0.5cqh, 26cqh)", opacity: 0 },
        ],
        timing,
      );
      trail.animate(
        [
          { offset: 0.4, opacity: 0 },
          { offset: 0.44, opacity: 1 },
          { offset: 0.8, opacity: 0 },
        ],
        timing,
      );
    };
  });
  return {
    setStrength(strength) {
      element.style.backgroundSize = `${135 - strength * 0.7}% 100%, 100% 100%`;
      far.density(strength, 0.25 + strength * 0.0009);
      near.density(strength, 0.45 + strength * 0.0019);
      glass.style.opacity = String(0.35 + strength * 0.006);
    },
    animate() {
      // Fade in once. Keeping opacity on the entire moving stack would
      // make software renderers composite another full picture every frame.
      element.animate([{ opacity: 0.5 }, { opacity: 1 }], { duration: 220 });
      far.fall();
      near.fall();
      for (const run of runs) run();
    },
  };
}

// Bake a band of curling vapour once, then move several depths of it.
// Wrap each octave horizontally so the banks never meet a hard edge.
const mistWidth = 288,
  mistHeight = 128;
let mistField;
function buildMistField() {
  const grid = Float32Array.from({ length: 64 * 64 }, (_, i) =>
    weatherScatter(i),
  );
  function noise(x, y, period) {
    x *= period;
    y *= period;
    const col = Math.floor(x),
      row = Math.floor(y);
    const left = col & (period - 1),
      right = (col + 1) & (period - 1);
    const top = (row & 63) * 64,
      bottom = ((row + 1) & 63) * 64;
    const u = smooth(x - col),
      v = smooth(y - row);
    const a = grid[top + left] * (1 - u) + grid[top + right] * u;
    const b = grid[bottom + left] * (1 - u) + grid[bottom + right] * u;
    return a * (1 - v) + b * v;
  }
  function smooth(x) {
    const t = Math.max(0, Math.min(1, x));
    return t * t * (3 - 2 * t);
  }
  const density = new Float32Array(mistWidth * mistHeight);
  for (let i = 0; i < density.length; i++) {
    const x = (i % mistWidth) / mistWidth;
    const y = Math.floor(i / mistWidth) / mistHeight;
    const u = x + noise(x, y + 4, 2) * 0.28 + noise(x, y, 8) * 0.105;
    const curl = noise(x, y + 9, 2) * 0.31 + noise(x, y + 2, 8) * 0.1;
    const v = y * 0.6 + curl + 0.24;
    const cloud =
      noise(u, v, 4) * 0.5 +
      noise(u, v + 2, 8) * 0.26 +
      noise(u, v + 3, 16) * 0.15 +
      noise(u, v + 1, 32) * 0.09;
    // As in the shader, the top fades over three quarters of the screen.
    // Strength raises the whole bank, keeping that falloff constant.
    const bank = smooth(y * 2 + curl - 0.205) * smooth(y * 8);
    density[i] = smooth((cloud + bank * 0.16 - 0.3) * 2.1) * bank;
  }
  return density;
}

// The same small texture serves both the built-in fallback and the
// effect creator. Each frame samples three moving windows of a double tile.
export function mistTexture(doc, color) {
  const strip = doc.createElement("canvas");
  strip.width = mistWidth * 2;
  strip.height = mistHeight;
  const ctx = strip.getContext?.("2d");
  if (!ctx?.createImageData || !ctx.putImageData) return null;
  const image = ctx.createImageData(mistWidth, mistHeight);
  const rgb = [1, 3, 5].map((n) => parseInt(color.slice(n, n + 2), 16));
  const field = (mistField ??= buildMistField());
  for (let i = 0; i < field.length; i++) {
    // A dense patch catches light if there is less fog above and to its left.
    const x = i % mistWidth;
    const other =
      Math.max(0, i - x - 8 * mistWidth) + ((x + mistWidth - 14) % mistWidth);
    const lit = Math.max(
      0,
      Math.min(1, 0.41 + (field[i] - field[other]) * 1.95),
    );
    for (let j = 0; j < 3; j++)
      image.data[i * 4 + j] = rgb[j] * (0.6 - 0.02 * lit) + 107 * lit;
    image.data[i * 4 + 3] = field[i] * 162;
  }
  ctx.putImageData(image, 0, 0);
  ctx.putImageData(image, mistWidth, 0);
  // Composite once so a recipe's opacity applies to the entire fog layer.
  // The standalone fallback can show this canvas directly.
  const canvas = doc.createElement("canvas");
  canvas.width = 384;
  canvas.height = 216;
  const target = canvas.getContext?.("2d");
  if (!target?.drawImage) return null;
  let lost = false;
  strip.addEventListener?.("contextlost", () => {
    lost = true;
  });
  function draw(time, strength) {
    if (lost || target.isContextLost?.() || ctx.isContextLost?.())
      throw Error("Mist canvas unavailable");
    const { width: w, height: h } = canvas;
    target.clearRect(0, 0, w, h);
    target.globalAlpha = 0.52 + strength * 0.0048;
    for (let i = 0; i < 3; i++) {
      const phase = (i * 0.37 + time * (0.022 + 0.024 * i)) % 1;
      const rise = Math.sin(time * (0.43 + i * 0.19) + i * 2.3);
      const reach = 0.54 + strength * 0.009 - i * 0.13 + 0.06 * rise;
      target.drawImage(
        strip,
        (1 - phase) * mistWidth,
        0,
        mistWidth - i * 55,
        mistHeight,
        0,
        h * (1 - reach),
        w,
        1.5 * h,
      );
    }
    return canvas;
  }
  return { canvas, draw };
}

function visualMist(element, { color }, _mounted, simplify) {
  const doc = element.ownerDocument;
  const view = doc.defaultView;
  let mist;
  try {
    mist = mistTexture(doc, color);
  } catch {
    // A display low on memory can refuse to allocate the texture.
  }
  if (!mist) return gradientMist(element, color);
  const { canvas } = mist;
  Object.assign(element.style, { position: "absolute", inset: "0" });
  Object.assign(canvas.style, {
    width: "100%",
    height: "100%",
    display: "block",
  });
  canvas.addEventListener?.("contextlost", lost);
  element.append(canvas);
  let frame,
    strength,
    time = 6;
  function draw() {
    try {
      mist.draw(time, strength);
      return true;
    } catch {
      lost();
      return false;
    }
  }
  function dispose() {
    canvas.removeEventListener?.("contextlost", lost);
    if (frame !== undefined) view.cancelAnimationFrame(frame);
    canvas.remove();
  }
  function lost() {
    dispose();
    simplify(() => gradientMist(element, color));
  }
  return {
    setStrength(value) {
      strength = value;
      draw();
    },
    animate(elapsed = 0) {
      const start = view.performance.now() - elapsed;
      canvas.dataset.moving = "true";
      let last = -Infinity;
      function tick(now) {
        if (now - last >= 49) {
          time = (now - start) / 1000;
          if (!draw()) return;
          last = now;
        }
        frame = view.requestAnimationFrame(tick);
      }
      tick(view.performance.now());
    },
    dispose,
  };
}

function gradientMist(element, color) {
  // A drifting low bank and a separately rolling band of smaller wisps.
  // Their different periods avoid a visible seam or a single sliding sheet.
  element.style.position = "absolute";
  element.style.backgroundImage = [
    `radial-gradient(ellipse 41% 45% at 23% 82%, ${weatherTint(color, 172)}, transparent)`,
    `radial-gradient(ellipse 36% 55% at 76% 90%, ${weatherTint(color, 214)}, transparent)`,
    `linear-gradient(transparent 35%, ${weatherTint(color, 141)})`,
  ].join(",");
  const wisps = element.ownerDocument.createElement("span");
  Object.assign(wisps.style, {
    position: "absolute",
    inset: "0",
    maskImage:
      "linear-gradient(to right, transparent, black 12% 88%, transparent)",
  });
  wisps.style.backgroundImage = Array.from({ length: 18 }, (_, i) => {
    const x = 9 + i * 5;
    const y = 51 + 13 * Math.sin(i * 0.8) + 12 * weatherScatter(i);
    const width = 9 + 10 * weatherScatter(i + 30);
    const height = 4 + 11 * weatherScatter(i + 60);
    const tint = weatherTint(color, 36 + 45 * weatherScatter(i + 90));
    return `radial-gradient(ellipse ${width}% ${height}% at ${x}% ${y}%, ${tint}, transparent)`;
  }).join(",");
  element.append(wisps);
  return {
    setStrength(strength) {
      element.style.opacity = String(0.18 + strength * 0.0082);
      element.style.inset = `${37 - strength / 2}% -18% 0`;
    },
    animate() {
      element.animate(
        [{ transform: "translateX(-10%)" }, { transform: "translateX(10%)" }],
        {
          duration: 6000,
          iterations: Infinity,
          direction: "alternate",
          easing: "ease-in-out",
        },
      );
      wisps.animate(
        [
          { transform: "translate(13%, 6%) scaleY(0.82)", opacity: 0.65 },
          { transform: "translate(1%, -4%) scaleY(1.16)", opacity: 1 },
          { transform: "translate(-12%, 3%) scaleY(0.98)", opacity: 0.78 },
        ],
        {
          duration: 9100,
          iterations: Infinity,
          direction: "alternate",
          easing: "ease-in-out",
        },
      );
    },
  };
}

// Subdivide each reach down to the fine kinks. Forks start on a real
// vertex of the channel and get thinner towards their tips.
function lightning(element, color, seed) {
  const bolt = element.ownerDocument.createElementNS(
    "http://www.w3.org/2000/svg",
    "svg",
  );
  bolt.setAttribute("viewBox", "0 0 120 160");
  Object.assign(bolt.style, {
    position: "absolute",
    inset: "0",
    overflow: "visible",
    width: "100%",
    height: "100%",
  });
  element.append(bolt);
  const random = () => weatherScatter(seed++);
  function channel(start, end) {
    const points = [start];
    function divide(a, b) {
      const dy = b[1] - a[1];
      if (dy <= 2.6) {
        points.push(b);
        return;
      }
      const mid = [
        (a[0] + b[0]) / 2 + (random() - 0.5) * Math.min(30, dy * 0.6),
        (a[1] + b[1]) / 2,
      ];
      divide(a, mid);
      divide(mid, b);
    }
    divide(start, end);
    return points;
  }
  function line(points, width = 0, fade = 1) {
    return points.map(([x, y], i) => {
      const taper = Math.min(1, (1 - i / (points.length - 1)) * fade);
      return `${(x + width * taper).toFixed(2)} ${y.toFixed(2)}`;
    });
  }
  function core(points, width, fade) {
    const left = line(points, -width, fade);
    const right = line(points, width, fade);
    return `M${left.join(" ")} ${right.reverse().join(" ")}Z`;
  }
  function stroke(d, weight, shade) {
    const path = weatherPath(bolt, d, "none");
    path.setAttribute("stroke", shade);
    path.setAttribute("stroke-width", String(weight));
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
  }
  const trunk = channel([60, -1], [27 + random() * 18, 159]);
  const d = "M" + line(trunk).join(" ");
  let forks = "";
  for (let i = 0; i < 6; i++) {
    const from = trunk[4 + i * 8 + Math.floor(random() * 8)];
    const reach = 18 + random() * 34;
    const drift = (i % 2 ? 1 : -1) * reach * (0.42 + random() * 0.5);
    const fork = channel(from, [from[0] + drift, from[1] + reach]);
    forks += core(fork, 0.4);
  }
  // Concentric translucent strokes approximate a falloff without a
  // blur filter on a full-height surface.
  stroke(d, 5, "#09152833");
  for (let width = 34; width > 1.4; width *= 0.8)
    stroke(d, width, weatherTint(color, 52 / width));
  weatherPath(bolt, forks, "#f5fbffdf");
  weatherPath(bolt, core(trunk, 0.65, 6), "#f7faff");
  return bolt;
}

function visualThunder(element, cue, { layer }) {
  const { color } = cue;
  // Clouds remain between strikes. Only the channel and the nearby
  // cloud glow move to the opposite side.
  layer.style.backgroundImage = [
    "radial-gradient(ellipse 50% 54% at 24% -3%, #080c1cad, transparent)",
    "radial-gradient(ellipse 41% 70% at 73% -25%, #070d2099, transparent)",
    "radial-gradient(ellipse 20% 46% at 94% -5%, #06091777, transparent)",
    "linear-gradient(#0c101e44, #0c101e22)",
  ].join(",");
  Object.assign(element.style, {
    position: "absolute",
    inset: "0 auto auto 30%",
    aspectRatio: "3 / 4",
    transform: "translateX(-50%)",
    backgroundImage: [
      `radial-gradient(ellipse 32% 43% at 48% -4%, ${color}62, transparent)`,
      `radial-gradient(ellipse 42% 20% at 65% 8%, ${color}24, transparent)`,
      `radial-gradient(ellipse 26% 20% at 35% 13%, ${color}1e, transparent)`,
    ].join(","),
  });
  const first = lightning(element, color, 211);
  return {
    setStrength(strength) {
      element.style.height = `${70 + strength * 0.28}%`;
      layer.style.opacity = String(0.55 + strength * 0.0045);
    },
    animate() {
      const second = lightning(element, color, 641);
      const timing = { duration: 8200, iterations: Infinity };
      for (const [bolt, on] of [
        [first, 1],
        [second, 0],
      ])
        bolt.animate(
          [
            { opacity: on, offset: 0 },
            { opacity: on, offset: 0.5 },
            { opacity: 1 - on, offset: 0.5 },
            { opacity: 1 - on, offset: 1 },
          ],
          timing,
        );
      animateThunder(element, layer, cue, timing);
    },
  };
}

function animateThunder(effect, layer, { flash = true }, timing) {
  // Alternate sides while the bolt is invisible. The glow and the much
  // shorter light across the scene peak together with the first stroke.
  const strikes = [
    { offset: 0, transform: "translateX(-50%)" },
    { offset: 0.5, transform: "translateX(calc(40cqw - 50%)) scaleX(-1)" },
  ];
  const peak = 0.013;
  effect.animate(
    [
      ...strikes.flatMap(({ offset, transform }) => [
        { transform, opacity: 0, offset, easing: "ease-out" },
        { transform, opacity: 1, offset: offset + peak, easing: "ease-in" },
        { transform, opacity: 0.52, offset: offset + 0.07, easing: "ease-out" },
        { transform, opacity: 0, offset: offset + 0.2 },
      ]),
      { transform: strikes[0].transform, opacity: 0, offset: 1 },
    ],
    timing,
  );
  if (!flash) return;
  // The parent layer controls strength for both elements. Limit the wash
  // to 14% even at full power and leave it invisible without animation.
  const wash = layer.ownerDocument.createElement("span");
  wash.setAttribute("data-weather-flash", "");
  Object.assign(wash.style, {
    position: "absolute",
    inset: "0",
    opacity: "0",
    background: "linear-gradient(#f4f9ff, #cbdeff)",
  });
  layer.append(wash);
  wash.animate(
    [
      ...strikes.flatMap(({ offset }) => [
        { offset, opacity: 0, easing: "ease-out" },
        { offset: offset + peak, opacity: 0.14, easing: "ease-out" },
        { offset: offset + 0.085, opacity: 0 },
      ]),
      { offset: 1, opacity: 0 },
    ],
    timing,
  );
}
