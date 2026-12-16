import { createVisualCues } from "./screen-cues.js";
import { createSoundTest } from "./screen-sound.js";
import { createPlayback } from "./screen-playback.js";

// The browser and installed app share pairing, screen leases and paint receipts.
// In the app, use only the local display document and the native screen transport.
export function startScreen(window, send, onView) {
  const { document, navigator, performance, Image, URL, AbortController } =
    window;
  const lifetime = new AbortController();
  function listen(target, type, handler) {
    target.addEventListener(type, handler, { signal: lifetime.signal });
  }
  const byId = (id) => document.getElementById(id);
  const code = byId("code");
  const display = byId("display");
  const pages = byId("pages");
  const picture = byId("picture");
  const visual = byId("visual");
  let leaseUntil = 0;
  const visuals = createVisualCues(
    window,
    visual,
    () => !picture.hidden && performance.now() < leaseUntil,
  );
  let visibleUrl = null;
  let pendingUrl = null;
  const requestLimit = 7000;
  const displayLimit = 15000;
  const sound = createSoundTest(window, post);
  const playback = createPlayback(window, post);
  const redrawLimit = 1500;
  let redraw = null;
  let session = null;
  let request = null;
  let timeout, lease, receiptFrame;
  let currentView;

  function show(view) {
    // Live frames only change the pixels. Leave the surrounding UI alone.
    if (view === currentView) return;
    currentView = view;
    if (!lifetime.signal.aborted) onView?.(view);
    byId("lobby").hidden = view !== "join" && view !== "status";
    for (const id of ["join", "status", "idle", "display", "picture"]) {
      byId(id).hidden = view !== id;
    }
    if (picture.hidden && visibleUrl) {
      visuals.clear();
      endRedraw();
      stopTween();
      surface = visibleImage = null;
      hidePointer();
      pointerSeq = 0;
      picture.replaceChildren();
      URL.revokeObjectURL(visibleUrl);
      visibleUrl = null;
    }
    byId("screenName").textContent =
      view === "idle" ? session.label + " connected" : "";
    if (display.hidden) {
      if (picture.hidden) {
        leaseUntil = 0;
        window.clearTimeout(lease);
      }
      byId("title").textContent = "";
      byId("text").textContent = "";
      byId("count").textContent = "";
    }
  }

  function showStatus(heading, hint, phrase = "", retry = false) {
    show("status");
    byId("heading").textContent = heading;
    byId("hint").textContent = hint;
    byId("phrase").textContent = phrase;
    byId("phrase").hidden = !phrase;
    byId("back").hidden = !retry;
  }

  function cancel() {
    window.clearTimeout(timeout);
    if (receiptFrame != null) window.cancelAnimationFrame(receiptFrame);
    receiptFrame = null;
    request?.abort();
    request = null;
    if (pendingUrl) URL.revokeObjectURL(pendingUrl);
    pendingUrl = null;
  }

  function reset(message = "") {
    cancel();
    visuals.reset();
    sound.reset();
    playback.reset();
    session = null;
    show("join");
    code.value = "";
    byId("heading").textContent = "";
    byId("phrase").textContent = "";
    byId("error").hidden = !message;
    byId("error").textContent = message;
    if (!lifetime.signal.aborted) code.focus();
  }

  function interrupted() {
    cancel();
    visuals.clear();
    sound.interrupt();
    playback.interrupt();
    if (!session) return reset("Could not reach the table. Try again.");
    session.background = false;
    session.retryPaint = null;
    session.ack = null;
    showStatus(
      "Reconnecting…",
      "Check that this screen is on the same network as the GM.",
      "",
      true,
    );
    // A TV on a LAN without internet may report offline while native I/O works.
    if ((send || navigator.onLine) && !document.hidden)
      timeout = window.setTimeout(poll, 2000);
  }

  // This timer belongs to the visible picture, not any one request.
  // Further superseded frames must not restart it or extend the lease.
  function endRedraw() {
    if (redraw) window.clearTimeout(redraw.timer);
    redraw = null;
  }

  async function superseded(response, attempt, started) {
    // A redraw can briefly hold only the previous approved picture.
    visuals.clear();
    sound.interrupt();
    const painted =
      visibleImage && !picture.hidden
        ? (redraw?.revision ?? session.ack)
        : session.retryPaint;
    let keep = false;
    if (Number.isSafeInteger(painted)) {
      // Older hosts and explicit clears return a plain conflict. Only a
      // matching last-paint revision allows an image to stay on screen.
      try {
        const data = await response.json();
        keep = data.retryPicture === painted;
      } catch {
        // An unknown response cannot authorise a hold.
      }
      if (request !== attempt) return;
    }
    if (expired(started)) return interrupted();
    cancel();
    session.ack = null;
    if (keep && !visibleImage) {
      // The overlay was already removed while hidden or catching up.
      // A retry never renews the independent playback deadline.
      timeout = window.setTimeout(poll, 50);
      return;
    }
    if (keep && visibleImage) {
      if (redraw) {
        // Avoid a tight loop during a burst of edits.
        timeout = window.setTimeout(poll, 50);
      } else {
        redraw = {
          revision: painted,
          timer: window.setTimeout(() => {
            session.retryPaint = painted;
            playback.expirePicture();
            show("idle");
          }, redrawLimit),
        };
        poll();
      }
      return;
    }
    session.retryPaint = null;
    playback.interrupt();
    show("idle");
    if (session.refreshing) timeout = window.setTimeout(poll, 2000);
    else {
      session.refreshing = true;
      poll();
    }
  }

  function post(action, body, signal, token) {
    if (send) return send(action, body, signal, token);
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    return window.fetch("/api/screen/" + action, {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "same-origin",
      redirect: "error",
      mode: "same-origin",
      headers,
      signal,
      body: JSON.stringify(body),
    });
  }

  // A suspended browser can deliver the response before its timeout
  // callback. Check the original request clock again before drawing.
  function expired(started) {
    const now = performance.now();
    return (
      (document.hidden && !session?.background) ||
      now - started >= requestLimit ||
      (leaseUntil !== 0 && now >= leaseUntil)
    );
  }

  function begin() {
    cancel();
    request = new AbortController();
    timeout = window.setTimeout(interrupted, requestLimit);
    return request;
  }

  listen(document.querySelector("form"), "submit", async (event) => {
    event.preventDefault();
    if (request || session || !/^[0-9]{6}$/.test(code.value)) return;
    playback.unlock();
    const attempt = begin();
    const started = performance.now();
    const value = code.value;
    code.value = "";
    showStatus("Connecting…", "Checking the room code.");
    try {
      const response = await post("pair", { code: value }, attempt.signal);
      const data = await response.json();
      if (request !== attempt || expired(started)) {
        // A native pair can complete after the user has already left.
        if (response.ok) release(data.token);
        if (request === attempt) interrupted();
        return;
      }
      if (!response.ok)
        return reset(
          data.error || "Pairing is closed. Ask the GM to try again.",
        );
      if (
        !data.token ||
        !data.phrase ||
        !Number.isSafeInteger(data.target) ||
        data.target < 1
      ) {
        release(data.token);
        return reset(
          "Could not identify this screen. Ask the GM to pair again.",
        );
      }
      session = {
        token: data.token,
        phrase: data.phrase,
        label: "Screen " + data.target,
        ack: null,
        pages: 1,
        revision: -1,
      };
      waiting();
      poll();
    } catch {
      if (request === attempt) interrupted();
    }
  });

  function waiting() {
    showStatus(
      session.label,
      "Waiting for the GM to check this phrase and allow this screen.",
      session.phrase,
    );
  }

  function paginate() {
    display.classList.remove("single");
    const width = pages.getBoundingClientRect().width;
    const total = Math.round(pages.scrollWidth / width);
    if (!width || !pages.clientHeight || total < 1 || total > 10000) {
      throw new Error("Cannot fit the presentation");
    }
    const page = Math.min(total, Math.max(1, session.page));
    session.pages = total;
    pages.scrollLeft = (page - 1) * width;
    display.classList.toggle("single", total === 1);
    byId("count").textContent = total > 1 ? page + " / " + total : "";
  }

  function renew(started) {
    window.clearTimeout(lease);
    leaseUntil = started + displayLimit;
    lease = window.setTimeout(interrupted, leaseUntil - performance.now());
  }

  // The host sends only rectangles from two already approved pictures.
  // Never interpolate an unconfirmed replacement or any scene contents.
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const smooth = byId("smooth");
  let fade;
  function motionPreference() {
    if (reduced?.matches) fade?.cancel();
    smooth.checked = !reduced?.matches;
    byId("motionChoice").hidden =
      smooth.checked || !window.CanvasRenderingContext2D;
  }
  motionPreference();
  if (reduced?.addEventListener) listen(reduced, "change", motionPreference);
  let tween = null;
  let surface = null;
  let lastFrame = 0;
  let interval = 0,
    jitter = 0;
  let visibleImage = null;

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

  function present(image, hint) {
    const now = performance.now();
    const gap = now - lastFrame;
    lastFrame = now;
    const previous = tween;
    stopTween();
    if (
      canAnimate() &&
      !playback.hasVideo() &&
      hint &&
      hint.previous === session.ack &&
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

  const pointer = byId("pointer");
  const pings = byId("pings");
  const drawing = byId("drawing");
  const stroke = byId("stroke");
  const countdown = byId("countdown");
  let pointerTimer, position, mark;
  let pointerSeq = 0;
  const markLifetime = 2000;
  const pingLimit = 12;
  const activePings = new Map();

  function toolColor(color) {
    return typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)
      ? color
      : "#ffb347";
  }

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
    const batch = sample.pings ?? [sample];
    if (!Array.isArray(batch) || batch.length > pingLimit) return false;
    if (sample.pings) {
      const current = new Set(batch.map((ping) => ping?.seq));
      for (const seq of activePings.keys()) {
        if (!current.has(seq)) removePing(seq);
      }
    }
    for (const ping of batch) {
      if (
        !Number.isSafeInteger(ping?.seq) ||
        ping.seq <= previous ||
        ping.seq > sample.seq ||
        activePings.has(ping.seq) ||
        !validPoint(ping.point) ||
        !Number.isFinite(ping.remainingMs)
      )
        continue;
      const remaining = Math.min(markLifetime, ping.remainingMs) - elapsed;
      if (remaining <= 0) continue;
      // Older hosts send one ping at a time, without the bounded snapshot.
      if (activePings.size === pingLimit)
        removePing(activePings.keys().next().value);
      const node = document.createElement("span");
      Object.assign(node.style, {
        color: toolColor(ping.color),
        left: ping.point[0] * 100 + "%",
        top: ping.point[1] * 100 + "%",
        animationDelay: remaining - markLifetime + "ms",
      });
      pings.append(node);
      activePings.set(ping.seq, {
        node,
        timer: window.setTimeout(() => removePing(ping.seq), remaining),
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

  // All overlays use the same fitted picture, excluding letterbox bars.
  function pictureBounds() {
    const { naturalWidth: w, naturalHeight: h } = visibleImage;
    const scale = Math.min(window.innerWidth / w, window.innerHeight / h);
    return {
      width: w * scale,
      height: h * scale,
      left: (window.innerWidth - w * scale) / 2,
      top: (window.innerHeight - h * scale) / 2,
    };
  }

  function fitOverlay(overlay) {
    const { width, height, left, top } = pictureBounds();
    Object.assign(overlay.style, {
      width: width + "px",
      height: height + "px",
      left: left + "px",
      top: top + "px",
    });
  }

  function placePointer() {
    if (!position || !visibleImage || picture.hidden) return;
    drawing.hidden = countdown.hidden = pointer.hidden = true;
    if (mark?.kind === "timer") {
      countdown.textContent =
        Math.floor(mark.seconds / 60) +
        "∶" +
        String(mark.seconds % 60).padStart(2, "0");
      countdown.hidden = false;
      return;
    }
    pointer.classList.toggle(
      "smooth",
      !mark && smooth.checked && !reduced?.matches,
    );
    if (mark) {
      const overlay = mark.kind === "ping" ? pings : drawing;
      fitOverlay(overlay);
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
    const { seq, point } = sample;
    const lifetime = sample.mark ? sample.remainingMs : markLifetime;
    const elapsed = performance.now() - started;
    const remaining = Math.min(markLifetime, lifetime) - elapsed;
    if (seq === pointerSeq) return placePointer();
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
    pointerTimer = window.setTimeout(hidePointer, remaining);
  }

  // Leave the previous frame on its original lease until the entire
  // replacement has decoded and the host confirms it is still current.
  async function renderPicture(data, started, attempt, inline) {
    const { frame, revision } = data;
    const { token } = session;
    const response =
      inline ??
      (await post("frame", { frame, revision }, attempt.signal, token));
    if (request !== attempt) return;
    if (response.status === 409) return superseded(response, attempt, started);
    if (!response.ok) throw new Error("Picture unavailable");
    const blob = await response.blob();
    if (request !== attempt) return;
    if (expired(started)) return interrupted();
    const image = new Image();
    // A failed receipt retires the scene on the host. Only send one for
    // an unusable picture. Transport errors retry from a fresh poll.
    try {
      if (
        blob.type !== "image/png" ||
        !blob.size ||
        blob.size > 10 * 1024 * 1024
      )
        throw new Error("Invalid picture");
      image.alt = "";
      pendingUrl = URL.createObjectURL(blob);
      image.src = pendingUrl;
      await image.decode();
    } catch (error) {
      if (request === attempt && !expired(started)) session.failed = revision;
      throw error;
    }
    if (request !== attempt) return;
    if (expired(started)) return interrupted();
    // A coordinated Show can still be cancelled while waiting for the
    // clock. Confirm the layout after that wait, immediately before paint.
    await playback.beforePaint(attempt.signal);
    if (request !== attempt) return;
    if (expired(started)) return interrupted();
    const current = await post(
      "frame",
      { frame, revision, confirm: true },
      attempt.signal,
      token,
    );
    if (request !== attempt) return;
    if (current.status === 409) return superseded(current, attempt, started);
    if (!current.ok || expired(started)) return interrupted();
    endRedraw();
    session.retryPaint = null;
    const old = visibleUrl;
    playback.paint(image);
    present(image, data.motion);
    fitOverlay(visual);
    visibleUrl = pendingUrl;
    pendingUrl = null;
    if (old) URL.revokeObjectURL(old);
    session.pages = 1;
    show("picture");
    // Fade only the newly approved image. No retained previous pixels,
    // delayed swap, lease renewal or callback capable of restoring it.
    if (data.fade === true && supportsFade() && !tween) {
      try {
        fade = image.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: 180,
          easing: "ease-out",
        });
      } catch {
        /* Static presentation is always safe. */
      }
    }
    renew(started);
  }

  function dimensions() {
    if (
      typeof Image === "undefined" ||
      typeof Image.prototype.decode !== "function" ||
      typeof URL === "undefined" ||
      !URL.createObjectURL
    )
      return undefined;
    return [window.innerWidth, window.innerHeight];
  }

  function render(data, started) {
    if (data.state === "pending") {
      session.pages = 1;
      waiting();
      return;
    }
    session.phrase = "";
    byId("phrase").textContent = "";
    if (data.state === "blank") {
      session.pages = 1;
      show("idle");
      return;
    }
    if (data.state !== "present" || typeof data.text !== "string") {
      throw new Error("Unknown screen state");
    }
    renew(started);
    show("display");
    const message = data.message === true;
    display.classList.toggle("message", message);
    byId("title").hidden = message || !data.title;
    byId("title").textContent = data.title || "";
    byId("text").textContent = data.text;
    session.page = Number.isInteger(data.page) ? data.page : 1;
    paginate();
  }

  // Allow a browser paint of the new frame before reporting it. During
  // a move we may first need to finish drawing its predecessor.
  function acknowledgeAfterPaint(attempt, started, revision) {
    let painted = false;
    function check() {
      if (request !== attempt) return;
      if (expired(started)) return interrupted();
      if (!painted) {
        painted = !tween || tween.painted;
        receiptFrame = window.requestAnimationFrame(check);
        return;
      }
      receiptFrame = null;
      session.refreshing = false;
      session.ack = revision;
      poll();
    }
    receiptFrame = window.requestAnimationFrame(check);
  }

  async function poll() {
    if (!session || (document.hidden && !session.background)) return;
    const attempt = begin();
    const started = performance.now();
    try {
      const { token, ack, pages, background } = session;
      // Minimized WebViews can report a zero-sized viewport. Keep the
      // last visible dimensions until the display can measure itself again.
      if (!background) {
        const measured = dimensions();
        if (measured?.every((side) => side > 0)) session.size = measured;
      }
      const size = session.size;
      const response = await post(
        "poll",
        {
          ack,
          pages,
          background: background || undefined,
          dimensions: size,
          failed: session.failed,
          inlineFrame: size && !background ? true : undefined,
          motion: size && canAnimate() ? true : undefined,
          pointerSeq: size && !background ? pointerSeq : undefined,
          ...(size ? visuals.report() : {}),
          tableMarks: size ? true : undefined,
          fades: size && supportsFade() ? true : undefined,
          soundTest: sound.report(),
          playback: size ? playback.report() : undefined,
        },
        attempt.signal,
        token,
      );
      if (request !== attempt) return;
      if (response.status === 410)
        return reset("Hosting ended. Ask the GM to connect again.");
      if (response.status === 401)
        return reset("Pairing expired. Ask the GM to connect again.");
      if (response.status === 409)
        return superseded(response, attempt, started);
      if (!response.ok) return interrupted();
      // New hosts can return the approved PNG in this poll. Older
      // hosts and same-revision renewals still return ordinary JSON.
      const metadata = response.headers?.get("X-Screen-Frame");
      const data = metadata ? JSON.parse(metadata) : await response.json();
      if (
        metadata &&
        (data.state !== "present" || typeof data.frame !== "string")
      )
        return interrupted();
      if (request !== attempt) return;
      const revision = data.revision;
      // Hosting can end during a long poll with no outstanding receipt.
      if (data.state === "closed" && revision === null)
        return reset(data.reason || "Hosting ended.");
      if (
        expired(started) ||
        !Number.isSafeInteger(revision) ||
        revision < session.revision
      ) {
        return interrupted();
      }
      const receivedAt = performance.now();
      const visible =
        !background && revision === ack && visibleImage && !picture.hidden;
      if (data.state === "visual") {
        // A visual-only poll has no playback manifest and grants no lease.
        if (visible) visuals.receive(data.visual, receivedAt, true);
        poll();
        return;
      }
      const isPicture =
        data.state === "present" && typeof data.frame === "string";
      if (data.state !== "pointer")
        visuals.receive(data.visual, receivedAt, isPicture && visible);
      // Stop before any replacement picture fetch or paint. A segment
      // download never blocks the next poll or extends this deadline.
      if (!background) sound.sync(data, token, started + displayLimit);
      playback.sync(data, token, started + displayLimit);
      if (data.state === "pointer") {
        if (revision !== ack || !visibleImage || picture.hidden)
          return interrupted();
        receivePointer(data, receivedAt);
        // Pointer traffic never extends the lease or acknowledges a paint.
        poll();
        return;
      }
      session.revision = revision;
      session.failed = undefined;
      if (data.state !== "present" || typeof data.frame !== "string")
        session.retryPaint = null;
      if (data.state === "closed") {
        reset(data.reason || "Screen disconnected.");
        // The display is already empty. Don't block pairing on this receipt.
        const receipt = new AbortController();
        const stop = window.setTimeout(() => receipt.abort(), requestLimit);
        post("poll", { ack: revision, pages: 1 }, receipt.signal, token)
          .catch(() => {})
          .finally(() => window.clearTimeout(stop));
        return;
      }
      if (background) {
        // Animation frames can stop in a hidden tab. Keep polling for
        // playback and Blank without downloading or claiming a new paint.
        if (data.state !== "present" && data.state !== "blank")
          return interrupted();
        session.ack = data.state === "blank" ? revision : null;
        cancel();
        // An older host immediately answers a poll without a receipt.
        if (data.background === true) poll();
        else timeout = window.setTimeout(poll, 500);
        return;
      }
      // A source check can renew the already painted revision. Listen for
      // the next change immediately, including a GM pointer on this frame.
      if (data.state === "present" && revision === ack) {
        if (isPicture) {
          if (!visibleImage) return interrupted();
          await playback.beforePaint(attempt.signal);
          if (request !== attempt) return;
          if (expired(started)) return interrupted();
          playback.paint(visibleImage);
          receivePointer(data.pointer, receivedAt);
        } else if (display.hidden || typeof data.text !== "string")
          return interrupted();
        renew(started);
        poll();
        return;
      }
      if (isPicture) {
        await renderPicture(data, started, attempt, metadata ? response : null);
        if (request !== attempt) return;
        if (mark) {
          hidePointer();
          pointerSeq = 0;
        }
        receivePointer(data.pointer, receivedAt);
      } else render(data, started);
      acknowledgeAfterPaint(attempt, started, revision);
    } catch {
      if (request === attempt) interrupted();
    }
  }

  function leave() {
    const token = session?.token;
    reset();
    release(token);
  }

  function release(token) {
    if (send && token) {
      // Clear locally first. This display's slot can be reused immediately
      // when the host is reachable. Otherwise the host expires it as usual.
      send(
        "poll",
        { pages: 1, leave: true },
        new AbortController().signal,
        token,
      ).catch(() => {});
    }
  }
  listen(byId("back"), "click", leave);
  const expand = byId("expand");
  if (!send) {
    // WebView connectivity can reflect internet access even when the GM
    // is reachable over the LAN. Native requests use their own deadlines.
    listen(window, "offline", interrupted);
    listen(window, "online", poll);
    expand.hidden = !document.fullscreenEnabled;
    listen(expand, "click", async () => {
      try {
        await document.documentElement.requestFullscreen();
      } catch {
        expand.hidden = true;
      }
    });
    listen(document, "fullscreenchange", () => {
      expand.hidden = !!document.fullscreenElement;
    });
  }
  listen(window, "resize", () => {
    if (!picture.hidden) {
      fitOverlay(visual);
      placePointer();
      playback.resize();
      // Keep fitting the approved pixels. Report the new aspect ratio
      // on the next poll without restarting a download or the lease.
      return;
    }
    if (display.hidden) return;
    cancel();
    session.ack = null;
    try {
      paginate();
      timeout = window.setTimeout(poll, 120);
    } catch {
      interrupted();
    }
  });
  listen(window, "pagehide", leave);
  listen(document, "freeze", () => {
    if (session || request) interrupted();
  });
  listen(document, "visibilitychange", () => {
    if (!session && !request) return;
    if (document.hidden) {
      if (!session || currentView === "status") return interrupted();
      cancel();
      sound.interrupt();
      playback.background();
      session.background = true;
      if (visibleImage) session.retryPaint = redraw?.revision ?? session.ack;
      session.ack = null;
      show("idle");
    } else if (session) {
      session.background = false;
      session.ack = null;
    }
    poll();
  });
  code.focus();
  return () => {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    leave();
    playback.dispose();
  };
}
