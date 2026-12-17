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
// fails later, the CSS drawing takes over at the current strength.
// Bound simultaneous WebGL contexts per display, including repeated
// weather kinds and private trials. Extra instances use the CSS drawing.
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
    let drawing,
      strength,
      moving = false;
    function simplify() {
      release();
      drawing = fallback(element, cue, mounted);
      if (strength !== undefined) drawing.setStrength(strength);
      if (moving) drawing.animate();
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
      animate(elapsed) {
        moving = true;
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

function visualWaves(element, { color }) {
  // Three sloshes, from the left, the right and the left again. Each is a fan
  // of white water heaved in from the edge, with drops flying off its strands.
  Object.assign(element.style, {
    position: "absolute",
    overflow: "hidden",
  });
  const doc = element.ownerDocument;
  const ns = "http://www.w3.org/2000/svg";
  // Repeatable scatter, so every display draws the same slosh.
  const scatter = (n) => {
    const x = Math.sin(n * 12.9898) * 43758.5453;
    return x - Math.floor(x);
  };
  const sloshes = [0, 1, 2].map((slosh) => {
    const right = slosh === 1;
    const at = (x, y) => `${(right ? 160 - x : x).toFixed(1)} ${y.toFixed(1)}`;
    // A strand leaves the edge, curves over and ends in a point.
    const strands = (count, width, reach, salt) =>
      Array.from({ length: count }, (_, i) => {
        const n = slosh * 500 + salt + i * 4;
        const lean = (i + scatter(n)) / count;
        const far = reach * (0.45 + 0.55 * scatter(n + 1));
        const wide = width * (0.4 + scatter(n + 2));
        const foot = 92 - 46 * lean;
        const x = far * (1 - 0.35 * lean);
        const y = foot + 14 - far * (0.1 + 0.75 * lean);
        const bend = foot - far * (0.25 + 0.6 * lean);
        return (
          `M${at(-8, foot - wide)}Q${at(x * 0.55, bend - wide)} ${at(x, y)}` +
          `Q${at(x * 0.5, bend + wide)} ${at(-8, foot + wide)}Z`
        );
      }).join("");
    const drops = Array.from({ length: 110 }, (_, i) => {
      const n = slosh * 500 + 300 + i * 4;
      const far = 25 + 75 * scatter(n);
      const lean = scatter(n + 1);
      const r = 0.25 + 1.1 * scatter(n + 2) ** 4;
      const x = far * (1.05 - 0.4 * lean);
      const y = 90 - 40 * lean - far * (0.05 + 0.6 * lean);
      return (
        `M${at(x - r, y)}a${r} ${r} 0 1 0 ${right ? -2 * r : 2 * r} 0` +
        `a${r} ${r} 0 1 0 ${right ? 2 * r : -2 * r} 0`
      );
    }).join("");
    const sheet = doc.createElementNS(ns, "svg");
    sheet.setAttribute("viewBox", "0 0 160 100");
    sheet.setAttribute(
      "preserveAspectRatio",
      right ? "xMaxYMax meet" : "xMinYMax meet",
    );
    Object.assign(sheet.style, {
      position: "absolute",
      inset: "0",
      width: "100%",
      height: "100%",
      transformOrigin: right ? "100% 75%" : "0% 75%",
    });
    for (const [d, fill] of [
      [strands(12, 8, 66, 0), weatherTint(color, 70)],
      [strands(15, 4, 76, 100), "#f4fbff8c"],
      [drops, "#f4fbffcc"],
    ]) {
      const water = doc.createElementNS(ns, "path");
      water.setAttribute("d", d);
      water.setAttribute("fill", fill);
      sheet.append(water);
    }
    element.append(sheet);
    return sheet;
  });
  return {
    setStrength(strength) {
      element.style.inset = `${50 - strength * 0.5}% 0 0`;
    },
    animate() {
      sloshes.forEach((sheet, i) => {
        const start = [0, 0.325, 0.684][i];
        const small = "scale(0.1)";
        const spent = "translateY(38%) scale(1.3)";
        sheet.animate(
          [
            { offset: 0, transform: small, opacity: 0 },
            { offset: start + 0.001, transform: small, opacity: 0 },
            {
              offset: start + 0.012,
              transform: "scale(0.3)",
              opacity: 1,
              easing: "ease-out",
            },
            {
              offset: start + 0.09,
              transform: "scale(1)",
              opacity: 0.9,
              easing: "ease-in",
            },
            { offset: start + 0.21, transform: spent, opacity: 0 },
            { offset: 1, transform: spent, opacity: 0 },
          ],
          { duration: 11400, iterations: Infinity },
        );
      });
    },
  };
}

function visualRain(element, { color }) {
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
  });
  return {
    setStrength(strength) {
      const tint = weatherTint(color, 130 + strength * 1.18);
      const scale = 0.6 + strength / 125;
      element.style.backgroundImage = drops
        .map(
          ([x, y, length]) =>
            `radial-gradient(ellipse max(0.14cqmin, 1px) ${length * scale}cqmin at ${x}% ${y}%, ${tint}, transparent)`,
        )
        .join(",");
      element.style.backgroundSize = `${32 / (0.5 + strength / 100)}cqmin 26cqmin`;
    },
    animate() {
      element.animate(
        ["-26cqmin", "0px"].map((distance) => ({
          transform: "skewX(-10deg) translateY(" + distance + ")",
        })),
        { duration: 470, iterations: Infinity },
      );
    },
  };
}

function visualMist(element, { color }) {
  // A drifting low bank and a separately rolling band of smaller wisps.
  // Their different periods avoid a visible seam or a single sliding sheet.
  element.style.position = "absolute";
  const wisps = element.ownerDocument.createElement("span");
  Object.assign(wisps.style, { position: "absolute", inset: "0" });
  element.append(wisps);
  return {
    setStrength(strength) {
      const tint = (alpha) =>
        weatherTint(color, alpha * (0.3 + strength * 0.014));
      element.style.inset = `${37 - strength / 2}% -18% 0`;
      element.style.backgroundImage = [
        `radial-gradient(ellipse 41% 45% at 23% 82%, ${tint(102)}, transparent)`,
        `radial-gradient(ellipse 36% 55% at 76% 90%, ${tint(128)}, transparent)`,
        `linear-gradient(transparent 35%, ${tint(85)})`,
      ].join(",");
      wisps.style.backgroundImage = [
        `radial-gradient(ellipse 26% 11% at 28% 53%, ${tint(52)}, transparent)`,
        `radial-gradient(ellipse 20% 18% at 49% 64%, ${tint(62)}, transparent)`,
        `radial-gradient(ellipse 21% 10% at 68% 42%, ${tint(44)}, transparent)`,
        `radial-gradient(ellipse 22% 15% at 81% 46%, ${tint(56)}, transparent)`,
      ].join(",");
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

function visualThunder(element, cue, { layer }) {
  const { color } = cue;
  // The fork is also the complete static illustration in reduced motion.
  const doc = element.ownerDocument;
  const ns = "http://www.w3.org/2000/svg";
  const bolt = doc.createElementNS(ns, "svg");
  bolt.setAttribute("viewBox", "0 0 120 160");
  Object.assign(bolt.style, {
    display: "block",
    width: "100%",
    height: "100%",
    filter: `drop-shadow(0 0 0.65cqmin ${color})`,
  });
  const stroke = (d, weight, shade) => {
    const path = doc.createElementNS(ns, "path");
    path.setAttribute("d", d);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", shade);
    path.setAttribute("stroke-width", String(weight));
    path.setAttribute("stroke-linejoin", "round");
    bolt.append(path);
  };
  const trunk =
    "M70 -2 59 21 62 24 49 39 53 43 42 59 53 55 46 71 49 74 40 90 45 87 33 111 35 117 21 151";
  stroke(
    "M59 21 73 29 75 37 89 51 88 58 106 72 M89 51 102 55 108 63 M49 39 34 47 33 53 13 67 M46 71 55 80 54 84 68 102 69 109 85 126 M33 111 19 122 15 132",
    0.85,
    color,
  );
  stroke(trunk, 2.25, color);
  stroke(trunk, 0.9, "#fff");
  element.append(bolt);
  Object.assign(element.style, {
    position: "absolute",
    top: "0",
    left: "30%",
    aspectRatio: "3 / 4",
    transform: "translateX(-50%)",
    backgroundImage: `radial-gradient(ellipse 48% 77% at 50% 8%, ${color}aa, transparent)`,
  });
  return {
    setStrength(strength) {
      element.style.height = `${45 + strength * 0.4}%`;
      layer.style.opacity = String(0.4 + strength * 0.006);
    },
    animate: () => animateThunder(element, layer, cue),
  };
}

function animateThunder(effect, layer, { flash = true }) {
  // Alternate sides while the bolt is invisible. The glow and the much
  // shorter light across the scene peak together after a quarter second.
  const strikes = [
    { offset: 0, transform: "translateX(-50%)" },
    { offset: 0.5, transform: "translateX(calc(40cqw - 50%)) scaleX(-1)" },
  ];
  const peak = 0.03;
  const timing = { duration: 8200, iterations: Infinity };
  effect.animate(
    [
      ...strikes.flatMap(({ offset, transform }) => [
        { transform, opacity: 0, offset, easing: "ease-out" },
        { transform, opacity: 1, offset: offset + peak, easing: "ease-in" },
        { transform, opacity: 0.44, offset: offset + 0.11, easing: "ease-out" },
        { transform, opacity: 0, offset: offset + 0.42 },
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
