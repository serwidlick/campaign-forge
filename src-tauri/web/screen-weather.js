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
function withCanvas(fallback) {
  return (element, cue, mounted) => {
    let drawing,
      strength,
      moving = false;
    function simplify() {
      drawing = fallback(element, cue, mounted);
      if (strength !== undefined) drawing.setStrength(strength);
      if (moving) drawing.animate();
    }
    try {
      drawing = createWeatherCanvas(element, cue, simplify);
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
      dispose: () => drawing.dispose?.(),
    };
  };
}

// Weather moves pre-painted textures. Only their transforms or opacity
// change per frame. Old scenes use the original mid-strength values.
function weatherTint(color, alpha) {
  return color + Math.round(alpha).toString(16).padStart(2, "0");
}

function visualWaves(element, { color }) {
  // A swell grows out of the distance across the lower part of the screen.
  // It turns to whitewater as it hits, then slides down the glass as a film.
  Object.assign(element.style, {
    position: "absolute",
    overflow: "hidden",
  });
  const doc = element.ownerDocument;
  const ns = "http://www.w3.org/2000/svg";
  // An uneven line across a drawing 1120 units wide, as a list of points.
  const line = (y, size) =>
    Array.from({ length: 449 }, (_, i) => {
      const roll = Math.sin(i * 0.13) + 0.5 * Math.sin(i * 0.31 + y);
      return `${i * 2.5} ${(y + size * (roll + 0.25 * Math.sin(i * 1.1))).toFixed(1)}`;
    });
  const edge = (y, size) => "M" + line(y, size).join("L");
  const below = (y, size) => edge(y, size) + "V90H0Z";
  const white = "#f4fbff";
  const [swell, foam, film] = [
    [
      [below(9, 2.5), "#0d2f3e"],
      [below(9, 2.5), weatherTint(color, 110)],
      [below(48, 5), "#06202c99"],
      [edge(9, 2.5) + "L" + line(24, 3).reverse().join("L") + "Z", white],
      [below(81, 2.5), white],
    ],
    [
      [below(3, 1.5), white],
      [below(30, 8), weatherTint(color, 50)],
      [below(58, 9), weatherTint(color, 50)],
    ],
    [
      [below(5, 2), weatherTint(color, 130)],
      [below(24, 5), weatherTint(color, 50)],
      [edge(5, 2), "none", white + "b3", 0.8],
    ],
  ].map((paths, i) => {
    const sheet = doc.createElementNS(ns, "svg");
    sheet.setAttribute("viewBox", "0 0 1120 90");
    sheet.setAttribute("preserveAspectRatio", "none");
    Object.assign(sheet.style, {
      position: "absolute",
      top: "0",
      // Wide enough to reach both sides while it is still far away.
      left: "-350%",
      width: "800%",
      height: "100%",
      transformOrigin: "50% 60%",
      opacity: i ? "0" : "1",
    });
    for (const [d, fill, stroke = "none", weight = 0] of paths) {
      const water = doc.createElementNS(ns, "path");
      water.setAttribute("d", d);
      water.setAttribute("fill", fill);
      water.setAttribute("stroke", stroke);
      water.setAttribute("stroke-width", String(weight));
      sheet.append(water);
    }
    element.append(sheet);
    return sheet;
  });
  return {
    setStrength(strength) {
      element.style.inset = `${88 - strength * 0.5}% 0 0`;
    },
    animate() {
      const hit = 0.25;
      const loop = { duration: 5500, iterations: Infinity };
      swell.animate(
        [
          // Dividing by the distance makes it loom.
          ...[0, 0.25, 0.5, 0.7, 0.85, 0.95, 1].map((way) => ({
            offset: hit * way,
            transform: `scale(${(1 / (1 + 6.5 * (1 - way))).toFixed(3)})`,
            opacity: way ? 1 : 0,
          })),
          { offset: hit + 0.02, transform: "scale(1.6)", opacity: 1 },
          { offset: hit + 0.021, transform: "scale(1.6)", opacity: 0 },
          { offset: 1, transform: "scale(1.6)", opacity: 0 },
        ],
        loop,
      );
      foam.animate(
        [
          { offset: 0, opacity: 0 },
          { offset: hit, opacity: 0 },
          { offset: hit + 0.02, opacity: 1 },
          { offset: hit + 0.05, opacity: 1, easing: "ease-out" },
          { offset: hit + 0.18, opacity: 0 },
          { offset: 1, opacity: 0 },
        ],
        loop,
      );
      film.animate(
        [
          { offset: 0, transform: "none", opacity: 0 },
          { offset: hit + 0.02, transform: "none", opacity: 0 },
          { offset: hit + 0.021, transform: "none", opacity: 1 },
          {
            offset: hit + 0.08,
            transform: "none",
            opacity: 1,
            easing: "ease-in",
          },
          { offset: 0.8, transform: "translateY(100%)", opacity: 1 },
          { offset: 1, transform: "translateY(100%)", opacity: 0 },
        ],
        loop,
      );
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
