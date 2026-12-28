import { createVisualCues } from "./screen-cues.js";
import { openPieces, piecesIn, supportsPieces } from "./screen-pieces.js";
import { createPlayback, fitViewport } from "./screen-playback.js";

// The TV, GM monitor and draft all paint in CSS pixels of a display viewport.
// Only the caller knows how to approve an image, connect or report a receipt.
function fitOverlay(overlay, { width, height, left, top }) {
  Object.assign(overlay.style, {
    width: width + "px",
    height: height + "px",
    left: left + "px",
    top: top + "px",
  });
}

export function countdownText(ms) {
  const seconds = Math.ceil(Math.max(0, ms) / 1000);
  return (
    String(Math.floor(seconds / 60)).padStart(2, "0") +
    ":" +
    String(seconds % 60).padStart(2, "0")
  );
}

// The editor, preview and player all use the same fit for the digits.
export function countdownStyle({ align, placement } = {}) {
  return {
    display: "flex",
    alignItems:
      placement === "top"
        ? "flex-start"
        : placement === "bottom"
          ? "flex-end"
          : "center",
    justifyContent:
      align === "left"
        ? "flex-start"
        : align === "right"
          ? "flex-end"
          : "center",
    overflow: "hidden",
    boxSizing: "border-box",
    fontFamily: "ui-monospace, monospace",
    lineHeight: 1,
    fontWeight: "bold",
    fontVariantNumeric: "tabular-nums",
    textShadow: "0 .03em .08em #0009",
    color: "#f9f9f9",
    padding: "0.15em",
  };
}

function createCountdownDisplay(window, bounds, allowed, image) {
  const { document, performance } = window;
  const plane = document.getElementById("countdowns");
  let tracks = [],
    seq = 0,
    revision,
    timeout;
  function clear() {
    window.clearTimeout(timeout);
    tracks = [];
    revision = undefined;
    seq = 0;
    plane?.replaceChildren();
  }
  function resize() {
    if (!tracks.length) return;
    const size = bounds();
    const { naturalWidth: width, naturalHeight: height } = image();
    fitOverlay(plane, size);
    for (const { node, layer } of tracks) {
      // Match Rust's per-edge raster rounding and scale its five-pixel border.
      const [left, top, rw, rh] = layer.rect;
      const x = Math.round(left * width) / width,
        y = Math.round(top * height) / height;
      const w = Math.round((left + rw) * width) / width - x;
      const h = Math.round((top + rh) * height) / height - y;
      const px = Math.min(size.width * w * 0.25, size.height * h * 0.72);
      const color =
        layer.border === "gold"
          ? "#e8b75d"
          : layer.border === "white"
            ? "#f9f9f9"
            : undefined;
      // The approved image already masks the pixels below each solid clock.
      // Paint its face again here so it also masks earlier clock digits.
      Object.assign(node.style, {
        position: "absolute",
        left: x * 100 + "%",
        top: y * 100 + "%",
        width: w * 100 + "%",
        height: h * 100 + "%",
        fontSize: px + "px",
        backgroundColor: layer.transparent ? "transparent" : "#101218",
        boxShadow: color
          ? "inset 0 0 0 " + (5 * size.width) / width + "px " + color
          : "none",
      });
    }
  }
  function tick() {
    if (!allowed()) return clear();
    let wait = Infinity;
    const at = performance.now();
    for (const { node, layer, end } of tracks) {
      const ms = end == null ? layer.remainingMs : Math.max(0, end - at);
      const text = countdownText(ms);
      if (node.textContent !== text) node.textContent = text;
      if (end != null && ms > 0) wait = Math.min(wait, ms % 1000 || 1000);
    }
    if (Number.isFinite(wait))
      timeout = window.setTimeout(tick, Math.ceil(wait));
  }
  function receive(data, hostAtReceipt, received) {
    const sample = data.countdowns;
    if (!sample?.layers?.length) {
      if (tracks.length) clear();
      return;
    }
    if (revision !== data.revision || seq !== sample.seq) {
      clear();
      revision = data.revision;
      seq = sample.seq;
      tracks = sample.layers.map((layer) => {
        const node = document.createElement("span");
        Object.assign(node.style, countdownStyle(layer));
        plane.append(node);
        return { node, layer };
      });
      resize();
    }
    // Include decode time and never let a late sample increase a deadline.
    for (const track of tracks) {
      const until = track.layer.untilMs;
      if (until != null)
        track.end = Math.min(
          track.end ?? Infinity,
          received + until - hostAtReceipt,
        );
    }
    window.clearTimeout(timeout);
    tick();
  }
  return {
    receive,
    clear,
    resize,
    get seq() {
      return seq;
    },
  };
}

// Edit can also place these same ephemeral marks over its authoring canvas.
export function createDisplayMarks(
  window,
  pictureBounds = () => ({
    width: window.innerWidth,
    height: window.innerHeight,
    left: 0,
    top: 0,
  }),
  smooth = { checked: true },
  reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)"),
) {
  const { document, performance } = window;
  const byId = (id) => document.getElementById(id);
  const pointer = byId("pointer");
  const pings = byId("pings");
  const drawing = byId("drawing");
  const stroke = byId("stroke");
  const countdown = byId("countdown");
  let pointerTimer, pointerUntil, position, mark;
  let pointerSeq = 0,
    previousId;
  const markLifetime = 2000;
  const pingLimit = 12;
  const activePings = new Map();

  function toolColor(color) {
    return typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)
      ? color
      : "#ffb347";
  }

  const pingKey = (ping) => ping?.sampleId ?? ping?.seq;

  function removePing(seq) {
    const ping = activePings.get(seq);
    if (!ping) return;
    window.clearTimeout(ping.timer);
    ping.node.remove();
    activePings.delete(seq);
  }

  function clearPings() {
    for (const seq of activePings.keys()) removePing(seq);
    pings.hidden = true;
  }

  // A poll can cover several clicks. Keep existing nodes and their original
  // deadlines, so a new click never restarts a ring or revives an expired one.
  function receivePings(sample, previous, elapsed) {
    const batch = sample.pings;
    if (!Array.isArray(batch) || batch.length > pingLimit) return false;
    const current = new Set(batch.map(pingKey));
    for (const seq of activePings.keys()) {
      if (!current.has(seq)) removePing(seq);
    }
    for (const ping of batch) {
      if (
        !Number.isSafeInteger(ping?.seq) ||
        (ping.seq <= previous && !ping.sampleId) ||
        ping.seq > sample.seq ||
        activePings.has(pingKey(ping)) ||
        !validPoint(ping.point) ||
        !Number.isFinite(ping.remainingMs)
      )
        continue;
      const remaining = Math.min(markLifetime, ping.remainingMs) - elapsed;
      if (remaining <= 0) continue;
      const node = document.createElement("span");
      Object.assign(node.style, {
        color: toolColor(ping.color),
        left: ping.point[0] * 100 + "%",
        top: ping.point[1] * 100 + "%",
        animationDelay: remaining - markLifetime + "ms",
      });
      pings.append(node);
      activePings.set(pingKey(ping), {
        node,
        timer: window.setTimeout(() => removePing(pingKey(ping)), remaining),
      });
    }
    return activePings.size > 0;
  }

  function hidePointer() {
    window.clearTimeout(pointerTimer);
    clearPings();
    pointer.hidden = true;
    drawing.hidden = countdown.hidden = true;
    countdown.textContent = "";
    mark = null;
    position = null;
  }

  function placePointer() {
    if (!position || !pictureBounds()) return;
    drawing.hidden = pointer.hidden = true;
    if (mark?.kind === "timer") {
      countdown.textContent =
        Math.floor(mark.seconds / 60) +
        "∶" +
        String(mark.seconds % 60).padStart(2, "0");
      countdown.hidden = false;
      return;
    }
    countdown.hidden = true;
    pointer.classList.toggle(
      "smooth",
      !mark && smooth.checked && !reduced?.matches,
    );
    if (mark) {
      const overlay = mark.kind === "ping" ? pings : drawing;
      fitOverlay(overlay, pictureBounds());
      overlay.hidden = false;
      return;
    }
    const { width, height, left, top } = pictureBounds();
    const x = left + position[0] * width;
    const y = top + position[1] * height;
    // The cursor's tip is at (2, 2) in its 32-unit SVG viewBox.
    pointer.style.transform =
      "translate(" + x + "px," + y + "px) translate(-6.25%,-6.25%)";
    pointer.hidden = false;
  }

  const validPoint = (p) =>
    Array.isArray(p) &&
    p.length === 2 &&
    p.every((n) => Number.isFinite(n) && n >= 0 && n <= 1);
  function validMark(m) {
    return (
      m.kind === "ping" ||
      (m.kind === "timer" &&
        Number.isInteger(m.seconds) &&
        m.seconds >= 1 &&
        m.seconds <= 3600) ||
      (m.kind === "ink" &&
        Array.isArray(m.path) &&
        m.path.length >= 1 &&
        m.path.length <= 48 &&
        m.path.every(validPoint))
    );
  }

  function receivePointer(sample, started) {
    if (!sample || !Number.isSafeInteger(sample.seq) || sample.seq < 0)
      return hidePointer();
    const { seq } = sample;
    const latest =
      sample.mark?.kind === "ping" ? sample.pings?.at?.(-1) : sample;
    const point = latest?.point;
    const lifetime = latest?.remainingMs ?? (sample.mark ? NaN : markLifetime);
    const now = performance.now();
    const elapsed = now - started;
    let remaining = Math.min(markLifetime, lifetime) - elapsed;
    if (
      (seq === pointerSeq && latest?.sampleId === previousId) ||
      (latest?.sampleId && previousId === latest?.sampleId)
    ) {
      pointerSeq = seq;
      if (mark?.kind !== "timer") return placePointer();
      // A redraw can deliver this heartbeat again after a slow decode.
      // Only a new sample can renew the timer's short display lease.
      if (sample.mark?.kind !== "timer") return hidePointer();
      remaining = Math.min(remaining, pointerUntil - now);
    }
    previousId = latest?.sampleId;
    const previous = pointerSeq;
    pointerSeq = seq;
    if (
      remaining <= 0 ||
      !Number.isFinite(lifetime) ||
      !validPoint(point) ||
      (sample.mark && !validMark(sample.mark))
    )
      return hidePointer();
    mark = sample.mark;
    position = point;
    if (mark?.kind === "ping") {
      if (!receivePings(sample, previous, elapsed)) return hidePointer();
    } else {
      clearPings();
      if (mark?.kind === "ink") {
        drawing.style.color = toolColor(sample.color);
        const path = mark.path.map(([x, y]) => [x * 1000, y * 1000].join(","));
        // Round caps also render a single click as a dot.
        if (path.length === 1) path.push(path[0]);
        stroke.setAttribute("points", path.join(" "));
      } else if (!mark) pointer.style.color = toolColor(sample.color);
    }
    placePointer();
    window.clearTimeout(pointerTimer);
    pointerUntil = now + remaining;
    pointerTimer = window.setTimeout(hidePointer, remaining);
  }

  function clear() {
    hidePointer();
    pointerSeq = 0;
    previousId = undefined;
  }
  return {
    clear,
    resize: placePointer,
    receive: receivePointer,
    get seq() {
      return pointerSeq;
    },
    // Timers have no map coordinates. Carry a running timer while its
    // approved camera frame loads, but apply a withdrawal straight away.
    retainTimer(sample, started) {
      if (mark?.kind !== "timer") return false;
      if (sample?.mark?.kind !== "timer") {
        clear();
        return false;
      }
      receivePointer(sample, started);
      return mark?.kind === "timer";
    },
    advance(camera) {
      if (mark && !(camera && mark.kind === "timer")) clear();
    },
  };
}

export function createDisplay(window, post, allowed, observer, readImage) {
  const { document, performance, Image, URL } = window;
  const byId = (id) => document.getElementById(id);
  const display = byId("display");
  const pages = byId("pages");
  const picture = byId("picture");
  const visual = byId("visual");
  const playback = createPlayback(window, post, observer);
  const visuals = createVisualCues(
    window,
    visual,
    () => !picture.hidden && allowed(),
    observer,
    readImage,
  );
  let visibleUrl, pendingUrl, backdropUrl;

  let pageNumber = 1;
  function paginate() {
    display.classList.remove("single");
    const width = pages.getBoundingClientRect().width;
    const total = Math.round(pages.scrollWidth / width);
    if (!width || !pages.clientHeight || total < 1 || total > 10000) {
      throw new Error("Cannot fit the presentation");
    }
    const page = Math.min(total, Math.max(1, pageNumber));
    pages.scrollLeft = (page - 1) * width;
    display.classList.toggle("single", total === 1);
    byId("count").textContent = total > 1 ? page + " / " + total : "";
    return total;
  }

  function text(data) {
    show("display");
    const message = data.message === true;
    display.classList.toggle("message", message);
    byId("title").hidden = message || !data.title;
    byId("title").textContent = data.title || "";
    byId("text").textContent = data.text;
    pageNumber = Number.isInteger(data.page) ? data.page : 1;

    return paginate();
  }

  // The host sends only rectangles from two already approved pictures.
  // Never interpolate an unconfirmed replacement or any scene contents.
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const smooth = byId("smooth") ?? {};
  let fade;
  function motionPreference() {
    if (reduced?.matches) fade?.cancel();
    smooth.checked = !reduced?.matches;
    const choice = byId("motionChoice");
    if (choice)
      choice.hidden = smooth.checked || !window.CanvasRenderingContext2D;
  }
  motionPreference();
  reduced?.addEventListener?.("change", motionPreference);
  let tween = null;
  let surface = null;
  let lastFrame = 0;
  let interval = 0,
    jitter = 0;
  let visibleImage = null;
  // Pictures drawn from pieces, by the canvas that shows each of them.
  const stages = new WeakMap();
  let usesPieces = supportsPieces(window);

  // A queued tick retains both decoded images and the drawing surface,
  // even if a hidden display won't run another animation frame for hours.
  function stopTween() {
    fade?.cancel();
    fade = undefined;
    if (tween) window.cancelAnimationFrame(tween.frame);
    tween = null;
  }

  function supportsFade() {
    return (
      !reduced?.matches &&
      smooth.checked &&
      typeof Image?.prototype?.animate === "function"
    );
  }

  function canAnimate() {
    return smooth.checked && !!window.CanvasRenderingContext2D;
  }

  function validRect(rect, image) {
    return (
      Array.isArray(rect) &&
      rect.length === 4 &&
      rect.every((n) => Number.isSafeInteger(n) && n >= 0) &&
      rect[2] &&
      rect[3] &&
      rect[0] + rect[2] <= image.naturalWidth &&
      rect[1] + rect[3] <= image.naturalHeight
    );
  }

  function same(a, b) {
    return a.every((n, i) => n === b[i]);
  }

  // These two images are public, opaque rasters. Keep layer contents,
  // occluded pixels and map areas outside both crops on the host.
  function paintBetween(ctx, run, p) {
    const {
      before,
      after,
      hint: { from, to, pan },
    } = run;
    // Initialise once per pair. On later paints only the last position
    // of the moving tile needs restoring. Pans replace their whole crop.
    if (!run.painted) {
      ctx.drawImage(after, 0, 0);
      run.painted = true;
    } else if (run.dirty) {
      ctx.drawImage(after, ...run.dirty, ...run.dirty);
    }
    if (!pan) {
      // Restore the background at the destination. The overlap of both
      // endpoints stays covered by the interpolated rectangle.
      ctx.drawImage(before, ...to, ...to);
      const rect = from.map((n, i) => n + (to[i] - n) * p);
      const left = Math.floor(rect[0]),
        top = Math.floor(rect[1]);
      run.dirty = [
        left,
        top,
        Math.ceil(rect[0] + rect[2]) - left,
        Math.ceil(rect[1] + rect[3]) - top,
      ];
      ctx.drawImage(before, ...from, ...rect);
      if (from[2] !== to[2] || from[3] !== to[3]) {
        // A change of aspect ratio may have changed the source crop.
        ctx.globalAlpha = p;
        ctx.drawImage(after, ...to, ...rect);
        ctx.globalAlpha = 1;
      }
      return;
    }
    const [x, y, w, h] = to;
    const [dx, dy, scale] = pan;
    const s = 1 + (scale - 1) * p;
    const k = s / scale;
    ctx.save();
    ctx.beginPath();
    ctx.rect(...to);
    ctx.clip();
    // Diagonal pans can leave a corner outside both approved crops.
    ctx.fillStyle = "#101218";
    ctx.fillRect(...to);
    ctx.drawImage(before, ...from, x + p * dx, y + p * dy, w * s, h * s);
    ctx.drawImage(
      after,
      ...to,
      x + dx * (p - k),
      y + dy * (p - k),
      w * k,
      h * k,
    );
    if (scale < 1) {
      // Preserve sharp detail until the wider view reaches its native scale.
      ctx.globalAlpha = 1 - p;
      ctx.drawImage(before, ...from, x + p * dx, y + p * dy, w * s, h * s);
    }
    ctx.restore();
  }

  // Measure delivery, including decode/confirmation, rather than imposing
  // a fixed frame rate. A little extra time absorbs irregular LAN delays.
  function frameDuration(gap) {
    if (gap > 700) {
      interval = 0;
      jitter = 0;
      return 90;
    }
    const sample = Math.max(32, Math.min(300, gap));
    if (!interval) interval = sample;
    jitter = 0.65 * jitter + 0.35 * Math.abs(sample - interval);
    interval += 0.35 * (sample - interval);
    return Math.min(300, interval + 1.2 * jitter);
  }

  function animate(image, hint, start, gap, previous) {
    const { from, to, pan } = hint;
    if (!validRect(from, image) || !validRect(to, image)) return;
    if (
      pan &&
      (!same(from, to) ||
        !Array.isArray(pan) ||
        pan.length !== 3 ||
        !pan.every(Number.isFinite) ||
        pan[2] <= 0)
    )
      return;
    const canvas = (surface ??= document.createElement("canvas"));
    if (
      canvas.width !== image.naturalWidth ||
      canvas.height !== image.naturalHeight
    ) {
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
    }
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;
    const duration = frameDuration(gap);
    const run = {
      before: visibleImage,
      after: image,
      hint,
      progress: 0,
      duration,
    };
    tween = run;
    // Finish an interrupted leg at a proportional speed. Compress only
    // the remaining path, without cutting a corner across another item.
    const remaining = previous
      ? (1 - previous.progress) * previous.duration
      : 0;
    const bridge = remaining
      ? Math.min(
          40,
          gap / 2,
          duration * 0.65,
          (duration * remaining) / (gap + remaining),
        )
      : 0;
    const priorProgress = previous?.progress;
    run.duration -= bridge;
    function draw(elapsed) {
      if (elapsed < bridge) {
        paintBetween(
          ctx,
          previous,
          priorProgress + ((1 - priorProgress) * elapsed) / bridge,
        );
      } else {
        previous = null;
        run.progress = (elapsed - bridge) / run.duration;
        paintBetween(ctx, run, run.progress);
      }
    }
    function tick(now) {
      if (tween !== run) return;
      const elapsed = Math.max(0, now - start);
      if (elapsed < duration && canAnimate()) {
        try {
          draw(elapsed);
          run.frame = window.requestAnimationFrame(tick);
          return;
        } catch {
          surface = null;
        }
      }
      tween = null;
      picture.replaceChildren(image);
    }
    draw(0);
    if (!previous) picture.replaceChildren(canvas);
    run.frame = window.requestAnimationFrame(tick);
  }

  function present(image, hint, previousRevision) {
    stages.get(visibleImage)?.settle();
    const now = performance.now();
    const gap = now - lastFrame;
    lastFrame = now;
    const previous = tween;
    stopTween();
    if (
      canAnimate() &&
      !playback.hasVideo() &&
      hint &&
      hint.previous === previousRevision &&
      visibleImage &&
      image.naturalWidth === visibleImage.naturalWidth &&
      image.naturalHeight === visibleImage.naturalHeight
    ) {
      try {
        animate(image, hint, now, gap, previous);
      } catch {
        tween = surface = null;
      }
    }
    if (!tween) {
      interval = jitter = 0;
      picture.replaceChildren(image);
    }
    visibleImage = image;
  }

  function bounds() {
    if (!visibleImage || picture.hidden) return;
    return fitViewport(
      window,
      visibleImage.naturalWidth,
      visibleImage.naturalHeight,
    );
  }
  const marks = createDisplayMarks(window, bounds, smooth, reduced);
  const countdowns = createCountdownDisplay(
    window,
    bounds,
    allowed,
    () => visibleImage,
  );

  function cancel() {
    if (pendingUrl) URL.revokeObjectURL(pendingUrl);
    pendingUrl = undefined;
  }

  async function decode(blob) {
    const image = new Image();
    cancel();
    if (blob.type !== "image/png" || !blob.size || blob.size > 10 * 1024 * 1024)
      throw new Error("Invalid picture");
    image.alt = "";
    const url = (pendingUrl = URL.createObjectURL(blob));
    image.src = url;
    await image.decode();
    if (!usesPieces) return image;
    try {
      const layout = await piecesIn(blob);
      if (!layout) return image;
      const stage = await openPieces(window, image, layout, canAnimate);
      stages.set(stage.canvas, stage);
      if (pendingUrl === url) cancel();
      return stage.canvas;
    } catch {
      // Ask for ordinary pictures from now on. This one is not at fault.
      usesPieces = false;
      throw Object.assign(new Error("Cannot draw this picture in pieces"), {
        retry: true,
      });
    }
  }

  // A still video fallback replaces only the backdrop. Keep the public
  // picture, including its transparent labels and layers, above it.
  function backdrop(blob) {
    if (!visibleImage || picture.hidden) return;
    if (!blob.size || blob.size > 10 * 1024 * 1024)
      throw Error("Invalid poster");
    const image = new Image();
    image.alt = "";
    backdropUrl = URL.createObjectURL(blob);
    image.src = backdropUrl;
    visibleImage.style.background = "transparent";
    picture.replaceChildren(image, visibleImage);
  }
  function clearBackdrop() {
    if (backdropUrl) URL.revokeObjectURL(backdropUrl);
    backdropUrl = undefined;
  }

  function show(view) {
    display.hidden = view !== "display";
    picture.hidden = view !== "picture";
    if (picture.hidden) countdowns.clear();
    if (picture.hidden && visibleImage) {
      stages.get(visibleImage)?.settle();
      visuals.clear();
      clearBackdrop();
      stopTween();
      surface = visibleImage = null;
      marks.clear();
      picture.replaceChildren();
      if (visibleUrl) URL.revokeObjectURL(visibleUrl);
      visibleUrl = undefined;
    }
    if (display.hidden) {
      byId("title").textContent = "";
      byId("text").textContent = "";
      byId("count").textContent = "";
    }
  }

  function paint(image, data, previousRevision) {
    clearBackdrop();
    const old = visibleUrl;
    playback.paint(image);
    present(image, data.motion, previousRevision);
    if (data.keepVisuals === true) visuals.project(data.visual);
    visibleUrl = pendingUrl;
    pendingUrl = undefined;
    if (old) URL.revokeObjectURL(old);
    show("picture");
    fitOverlay(visual, bounds());
    // Fade only the newly approved image. No retained previous pixels,
    // delayed swap, lease renewal or callback capable of restoring it.
    const elapsed = Math.max(
      0,
      (data.nowMs ?? 0) - (data.fadeStartMs ?? data.nowMs ?? 0),
    );
    if (data.fade === true && elapsed < 180 && supportsFade() && !tween) {
      try {
        fade = image.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: 180,
          easing: "ease-out",
          ...(elapsed ? { delay: -elapsed } : {}),
        });
      } catch {
        /* Static presentation is always safe. */
      }
    }

    marks.advance(data.keepVisuals === true);
  }

  function resize() {
    if (bounds()) {
      fitOverlay(visual, bounds());
      marks.resize();
      countdowns.resize();
      playback.resize();
    } else if (!display.hidden) return paginate();
  }

  function dispose() {
    reduced?.removeEventListener?.("change", motionPreference);
    cancel();
    show();
    visuals.reset();
    playback.dispose();
  }

  return {
    // Bound a burst of superseded frames on both the TV and GM monitor.
    redrawLimit: 1500,
    visuals,
    playback,
    marks,
    countdowns,
    bounds,
    backdrop,
    show,
    cancel,
    decode,
    paint,
    text,
    resize,
    dispose,
    canAnimate,
    supportsFade,
    get image() {
      return visibleImage;
    },
    /** Which pieces are on the screen. Undefined if it cannot draw them. */
    get pieces() {
      if (usesPieces) return stages.get(visibleImage)?.tag ?? "";
    },
    /** The name of the still picture under them, as the host gave it. */
    get base() {
      return stages.get(visibleImage)?.base;
    },
    /** The number of the still picture under them. */
    get still() {
      if (usesPieces) return stages.get(visibleImage)?.still ?? 0;
    },
    /** False when the whole picture is needed again. */
    async receivePieces(next) {
      try {
        return !!(await stages.get(visibleImage)?.receive(next));
      } catch {
        return false;
      }
    },
    get painted() {
      return !tween || tween.painted;
    },
    get displayingText() {
      return !display.hidden;
    },
  };
}
