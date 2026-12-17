// Rotate around the grey axis while keeping the user's own palette.
// The same colour is used by the library swatch and the receiver.
export function leafColor(color, variant) {
  if (!variant) return color;
  const rgb = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  const grey = (rgb[0] + rgb[1] + rgb[2]) / 3;
  const [turn, value, saturation] = [
    [0, 1, 1],
    [-0.58, 0.88, 1.18],
    [0.32, 1.13, 1.04],
    [-0.22, 0.74, 0.94],
  ][variant];
  return (
    "#" +
    rgb
      .map((c, i) => {
        const side = rgb[(i + 2) % 3] - rgb[(i + 1) % 3];
        const shifted =
          (c - grey) * Math.cos(turn) + (side * Math.sin(turn)) / Math.sqrt(3);
        const channel = Math.round((grey + saturation * shifted) * value);
        return Math.max(0, Math.min(255, channel))
          .toString(16)
          .padStart(2, "0");
      })
      .join("")
  );
}

// A field is sampled from the host clock, so joining halfway through a gust
// gives the same picture as watching from the start.
function particleNoise(seed) {
  let n = Math.imul(seed ^ (seed >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

const particlePadding = 0.09;
function particleWrap(n) {
  return (n - Math.floor(n)) * (1 + 2 * particlePadding) - particlePadding;
}

// Slow fronts move across the field. Nearby particles catch a gust together,
// with a faster, smaller eddy superimposed on their individual trajectories.
function particleFlight(p, layer, time) {
  const across = layer.motion === "drift";
  const lift = layer.motion === "rise";
  const heat = layer.shape === "glow";
  const leaf = layer.shape === "leaf";
  const t = time * (0.24 + layer.speed * 0.017);
  const u = t * (0.38 + p.depth * 0.96);
  const wind = layer.drift / 100;
  const front = t * 1.63 - p.y * 3.6 - p.x * 1.4;
  const gust = Math.sin(front) + 0.34 * Math.sin(front * 2.12);
  const roll = p.phase + u * (heat ? 4 : 2.1) + gust * 0.75;
  const sway = (heat ? 0.013 : leaf ? 0.038 : 0.022) * (0.45 + p.depth);
  const fall = u * (heat ? 0.155 : leaf ? 0.113 : 0.092);
  return {
    x:
      p.x +
      fall * (wind + (across ? 0.67 : 0)) +
      sway * ((wind < 0 ? -1 : 1) * gust + 0.63 * Math.sin(roll)),
    y:
      p.y +
      fall * (across ? 0.46 : lift ? -1 : 1) +
      sway * (leaf ? 0.67 : 0.48) * Math.cos(roll + p.spin) -
      (heat ? 0.01 : 0.006) * Math.sin(front * 2 + p.phase),
    angle: p.phase + p.spin * u * (leaf ? 2.9 : 1.25) + 0.52 * Math.sin(roll),
    roll,
    gust,
  };
}

export function particleField(layer, index, budget, color) {
  const count = Math.max(3, Math.round((budget * layer.density) / 100));
  // Separate tints in a Together group without using private cue IDs or
  // per-display sequence numbers. Equal public settings stay in sync.
  const tint = Math.imul(parseInt(color.slice(1), 16), 0x9e3779b1);
  const offset = { flake: 0, glow: 4000, leaf: 8000 }[layer.shape];
  const base = (index + 1) * 17389 + offset + tint;
  // At minimum density a whole random field can leave the frame, including
  // the fixed frame used in the creator. Space three particles a third of a
  // cycle apart on both axes and let them travel at the same speed.
  const x = particleNoise(base + 1),
    y = particleNoise(base + 2);
  const particles = Array.from({ length: count }, (_, i) => {
    const seed = base + i * 11;
    const spaced = i < 3;
    const depth = spaced ? 0.62 : particleNoise(seed);
    const variant = Math.floor(particleNoise(seed + 5) * 12);
    return {
      depth,
      x: spaced ? (x + i / 3) % 1 : particleNoise(seed + 1),
      y: spaced ? (y + (2 - i) / 3) % 1 : particleNoise(seed + 2),
      phase: particleNoise(seed + 3) * Math.PI * 2,
      spin: particleNoise(seed + 4) * 2 - 1,
      // Sparse glow effects must include sparks even if the seed picks ash.
      variant:
        spaced && layer.shape === "glow" && variant < 2 ? variant + 6 : variant,
      rank: spaced ? 0 : particleNoise(seed + 6),
      radius: (0.004 + layer.size * 0.00027) * (0.26 + depth * depth * 1.36),
    };
  });
  particles.sort((a, b) => a.depth - b.depth);
  return {
    // For a lost 2D context, distribute the still across all depths.
    still() {
      const step = Math.max(1, particles.length / 60);
      return Array.from({ length: Math.min(60, count) }, (_, i) => {
        const p = particles[Math.floor(i * step)];
        const { x, y, angle } = particleFlight(p, layer, 1.75);
        return {
          x: particleWrap(x),
          y: particleWrap(y),
          angle,
          radius: p.radius,
          alpha: 0.35 + p.depth * 0.65,
          variant: p.variant,
        };
      });
    },
    brush(doc) {
      const draw =
        layer.shape === "leaf"
          ? foliageBrush(doc, color)
          : layer.shape === "glow"
            ? emberBrush(doc, color, layer)
            : snowBrush(doc, color);
      return (ctx, w, h, time, strength) => {
        const size = Math.min(w, h);
        for (const p of particles) {
          // Feather the density threshold. A live adjustment never resets
          // the path, even for a particle that was previously invisible.
          const opacity = Math.min(1, (0.58 + strength * 0.57 - p.rank) * 8);
          if (opacity <= 0) continue;
          const q = particleFlight(p, layer, time);
          const u = particleWrap(q.x),
            v = particleWrap(q.y);
          const x = u * w,
            y = v * h;
          const r = p.radius * size;
          const margin = r * 9;
          if (x < -margin || x > w + margin || y < -margin || y > h + margin)
            continue;
          ctx.setTransform(1, 0, 0, 1, x, y);
          // Fade large sparks and their trails beyond the edge before the
          // centre wraps. A long tail can exceed the overscan at full size.
          const outside = Math.max(-u, u - 1, -v, v - 1);
          ctx.globalAlpha =
            opacity * Math.max(0, Math.min(1, 1 - outside / particlePadding));
          draw(ctx, p, q, r, time, strength, w, h);
        }
      };
    },
  };
}

// Paint small textures once. Only transforms, opacity and sampling change
// during playback. All samples fit into a single detached canvas per field.
function particleAtlas(doc, count, paint) {
  const sheet = doc.createElement("canvas");
  const side = 96;
  sheet.width = side * count;
  sheet.height = side;
  const ctx = sheet.getContext("2d");
  if (!ctx) throw Error("Sprite canvas unavailable");
  let lost = false;
  sheet.addEventListener?.("contextlost", () => {
    lost = true;
  });
  for (let i = 0; i < count; i++) {
    ctx.save();
    ctx.translate((i + 0.5) * side, side / 2);
    ctx.beginPath();
    ctx.rect(-48, -48, 96, 96);
    ctx.clip();
    paint(ctx, i);
    ctx.restore();
  }
  return (target, i, rx, ry = rx, offsetY = 0) => {
    if (lost) throw Error("Sprite canvas unavailable");
    target.drawImage(
      sheet,
      i * side,
      0,
      side,
      side,
      -rx,
      offsetY - ry,
      rx * 2,
      ry * 2,
    );
  };
}

function particleLight(ctx, color, core, rim) {
  const light = ctx.createRadialGradient(0, 0, 0, 0, 0, 47);
  light.addColorStop(0, core);
  light.addColorStop(0.2, color);
  light.addColorStop(0.5, rim);
  light.addColorStop(1, color.slice(0, 7) + "00");
  ctx.fillStyle = light;
  ctx.fillRect(-47, -47, 94, 94);
}

// A mix of broken ice, sixfold crystals and out-of-focus snow. Fine powder
// travels in small curling clouds instead of requiring a second particle field.
function snowBrush(doc, color) {
  const stamp = particleAtlas(doc, 11, (ctx, i) => {
    if (i < 2) {
      particleLight(
        ctx,
        color + (i ? "e8" : "bd"),
        "#ffffff",
        color + (i ? "33" : "7f"),
      );
      return;
    }
    if (i < 8) {
      for (let n = 0; n < 18; n++) {
        const seed = i * 117 + n * 4;
        const x = particleNoise(seed) * 78 - 39;
        const y =
          (particleNoise(seed + 1) - 0.5) * 52 + 12 * Math.sin(x * 0.08 + i);
        ctx.globalAlpha = 0.3 + particleNoise(seed + 2) * 0.7;
        ctx.fillStyle = n % 4 ? color : "#ffffff";
        ctx.beginPath();
        ctx.arc(x, y, 0.84 + particleNoise(seed + 3) * 1.82, 0, 2 * Math.PI);
        ctx.fill();
      }
      return;
    }
    const pattern = i - 8;
    particleLight(ctx, color + "b8", "#ffffff", color + "4a");
    ctx.beginPath();
    for (let arm = 0; arm < 6; arm++) {
      ctx.rotate(Math.PI / 3);
      ctx.moveTo(0, 0);
      ctx.lineTo(0, 40);
      for (let k = 0; k < 2 + pattern; k++) {
        const y = 10 + k * (20 / (1 + pattern));
        const d = (pattern === 0 ? 10 : 14) - 0.2 * y;
        ctx.moveTo(-d, y + d);
        ctx.lineTo(0, y);
        ctx.lineTo(d, y + d);
      }
      if (pattern === 1) {
        ctx.moveTo(0, 21);
        ctx.lineTo(8, 14);
        ctx.lineTo(18, 10);
      }
    }
    ctx.lineCap = "round";
    ctx.strokeStyle = "#12264566";
    ctx.lineWidth = 7;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = pattern === 2 ? 5 : 4;
    ctx.stroke();
    ctx.strokeStyle = "#ffffffbd";
    ctx.lineWidth = 1.8;
    ctx.stroke();
  });
  return (ctx, p, q, r, time, strength) => {
    const close = p.depth > 0.935;
    const glint = Math.pow(0.5 + 0.5 * Math.cos(q.roll + p.phase), 5);
    ctx.globalAlpha *= (close ? 0.64 : 0.91) + glint * 0.09;
    if (p.depth < 0.48 && p.variant % 2 === 0) {
      ctx.rotate(p.phase + 0.7 * Math.sin(q.roll) + 0.4 * q.gust);
      stamp(
        ctx,
        2 + p.variant / 2,
        (7 + 1.5 * Math.sin(q.roll)) * r,
        (5 + strength * 4) * r,
      );
      stamp(ctx, 1, 1.35 * r);
    } else if (close || p.depth < 0.54 || p.variant < 5) {
      const radius = r * (close ? 1.66 : 1.23);
      stamp(ctx, close ? 0 : 1, radius, radius * (1 + 0.18 * Math.sin(q.roll)));
    } else {
      ctx.rotate(q.angle);
      stamp(
        ctx,
        8 + (p.variant % 3),
        r * (0.98 + 0.3 * Math.cos(q.roll)),
        1.2 * r,
      );
    }
  };
}

// The tail points back along the actual flight, including the local eddy.
// Sample before wrapping to avoid a streak across the entire screen.
function emberBrush(doc, color, layer) {
  const cool = leafColor(color, 1);
  const stamp = particleAtlas(doc, 7, (ctx, i) => {
    // Small showers break away from some of the hotter cinders.
    if (i >= 4) {
      for (let j = 0; j < 10; j++) {
        const seed = i * 37 + j * 3;
        const x = particleNoise(seed) * 58 - 29;
        const y = particleNoise(seed + 1) * 80 - 40;
        ctx.fillStyle = j % 3 === 0 ? cool : color;
        ctx.fillRect(x, y, 0.8 + particleNoise(seed + 2) * 1.6, 3);
      }
      return;
    }
    if (i === 0) {
      ctx.fillStyle = "#201e24cc";
      ctx.beginPath();
      ctx.moveTo(-16, -32);
      ctx.lineTo(15, -26);
      ctx.lineTo(4, 12);
      ctx.lineTo(-9, 29);
      ctx.lineTo(-20, 22);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = color + "99";
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.fillStyle = "#dad6d29a";
      ctx.fillRect(-14, -27, 6, 35);
      return;
    }
    if (i === 1) {
      const tail = ctx.createLinearGradient(0, -44, 0, 45);
      tail.addColorStop(0, "#fff8e6");
      tail.addColorStop(0.18, color);
      tail.addColorStop(0.48, cool + "ec");
      tail.addColorStop(1, cool + "00");
      ctx.fillStyle = tail;
      ctx.beginPath();
      ctx.moveTo(-16, -44);
      ctx.lineTo(15, -44);
      ctx.quadraticCurveTo(1, -5, 0, 45);
      ctx.closePath();
      ctx.fill();
      return;
    }
    const shade = i === 2 ? cool : color;
    particleLight(ctx, shade + "af", color, cool + "46");
    ctx.shadowColor = shade;
    ctx.shadowBlur = 6;
    ctx.fillStyle = i === 2 ? color : "#fffce9";
    ctx.beginPath();
    ctx.moveTo(0, -14);
    ctx.quadraticCurveTo(9, -11, 3, 7);
    ctx.lineTo(-2, 13);
    ctx.quadraticCurveTo(-7, -1, 0, -12);
    ctx.fill();
  });
  return (ctx, p, q, r, time, strength, w, h) => {
    if (p.variant < 2) {
      ctx.rotate(q.angle + q.roll);
      ctx.globalAlpha *= 0.82;
      stamp(ctx, 0, r * 1.22, r * 0.93);
      return;
    }
    const heat =
      0.55 +
      0.29 * Math.sin(q.roll * 1.3) +
      0.16 * Math.sin(time * 10 + p.phase * 3);
    const fade =
      layer.motion === "rise"
        ? 0.5 + 0.5 * Math.min(1, particleWrap(q.y) * 2)
        : 1;
    const before = particleFlight(p, layer, time - (0.08 + p.depth * 0.23));
    const dx = (before.x - q.x) * w,
      dy = (before.y - q.y) * h;
    if (p.variant >= 9 && p.depth > 0.3) {
      ctx.save();
      ctx.rotate(0.6 * Math.sin(q.roll) + p.spin * 0.53);
      ctx.globalAlpha *= heat * fade;
      stamp(ctx, p.variant - 5, 4.5 * r, 6 * r);
      ctx.restore();
    }
    ctx.rotate(Math.atan2(-dx, dy));
    ctx.globalAlpha *= fade * (0.52 + heat * 0.48);
    const radius = r * (1.15 + heat * 1.26);
    if (p.variant > 4) {
      const length =
        Math.min(6.5 * r, Math.hypot(dx, dy)) * (0.55 + 0.45 * strength);
      stamp(ctx, 1, radius * 0.6, length / 2, length / 2);
    }
    stamp(ctx, heat < 0.34 ? 2 : 3, radius, radius * 1.3);
  };
}

// Maple, oak and a pointed leaf. Distinct halves and narrow ribs catch
// the light as the blade tumbles through an edge-on position.
function foliageBrush(doc, color) {
  const outlines = [
    "M0 -43 L7 -27 L14 -31 L11 -10 L27 -24 L26 -15 L41 -18 L36 -4 L43 -1 L22 14 L25 22 L5 19 L0 28 L-4 19 L-25 23 L-22 14 L-42 0 L-35 -5 L-39 -18 L-26 -15 L-27 -24 L-11 -10 L-13 -31 L-6 -27Z",
    "M0 -43 C15 -42 3 -27 12 -31 Q24 -38 22 -25 Q22 -19 15 -16 Q31 -25 28 -9 C27 0 11 -5 15 3 Q30 -4 23 12 Q20 17 10 15 Q17 25 0 34 Q-18 28 -12 15 Q-25 21 -25 5 Q-25 -2 -14 1 C-10 -6 -33 1 -28 -15 Q-26 -23 -15 -16 Q-27 -35 -13 -30 C-4 -25 -15 -39 0 -43Z",
    "M1 -44 Q4 -36 17 -28 L15 -25 Q28 -15 25 -2 L22 -5 Q25 14 15 22 L14 18 Q10 27 0 32 Q-20 27 -21 7 L-24 10 Q-28 -11 -16 -22 L-19 -23 Q-5 -34 1 -44Z",
  ];
  const stamp = particleAtlas(doc, 12, (ctx, i) => {
    const species = i % 3;
    const tint = leafColor(color, Math.floor(i / 3));
    const leaf = new Path2D(outlines[species]);
    const mid = species === 0 ? 16 : 30;
    ctx.lineWidth = 2.6;
    ctx.strokeStyle = "#4a201ac2";
    ctx.beginPath();
    ctx.moveTo(0, mid);
    ctx.quadraticCurveTo(2, 34, -6, 44);
    ctx.stroke();
    ctx.fillStyle = tint;
    ctx.fill(leaf);
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = "#35140e80";
    ctx.stroke(leaf);
    ctx.clip(leaf);
    const fold = ctx.createLinearGradient(-24, 0, 24, 0);
    fold.addColorStop(0, "#ffe8b522");
    fold.addColorStop(0.48, "#fff4cd75");
    fold.addColorStop(0.51, "#30081472");
    fold.addColorStop(1, "#51221a0a");
    ctx.fillStyle = fold;
    ctx.fillRect(-45, -46, 90, 92);
    ctx.beginPath();
    ctx.moveTo(0, mid + 5);
    ctx.lineTo(0, -41);
    for (let j = 0; j < 4; j++) {
      for (const side of [-1, 1]) {
        const y = mid - j * 13;
        ctx.moveTo(0, y);
        ctx.quadraticCurveTo(
          9 * side,
          y - 5,
          (species ? 26 : 37) * side,
          y - 25,
        );
      }
    }
    ctx.strokeStyle = "#4b1d166e";
    ctx.lineWidth = 1.4;
    ctx.stroke();
    for (let n = 0; n < 58; n++) {
      ctx.fillStyle = n % 3 ? "#56241252" : "#fff5b34d";
      ctx.fillRect(
        particleNoise(i * 80 + n) * 64 - 32,
        particleNoise(751 + i * 66 + n) * 72 - 38,
        2,
        3,
      );
    }
  });
  return (ctx, p, q, r) => {
    const face = Math.cos(q.roll * 1.24 + p.phase);
    const pitch = Math.sin(q.angle + q.gust);
    ctx.rotate(q.angle);
    ctx.transform(
      face * 0.96,
      pitch * 0.18,
      -0.16 * pitch,
      1 - 0.45 * pitch * pitch,
      0,
      0,
    );
    ctx.globalAlpha *= (0.82 + 0.18 * p.depth) * (face > 0 ? 1 : 0.84);
    stamp(ctx, p.variant, r * (1.65 + 0.32 * p.depth));
  };
}
