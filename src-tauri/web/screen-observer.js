import { createDisplay } from "./screen-display.js";

// How a change to a picture starts. It is JSON, and a picture never is.
const BRACE = "{".charCodeAt(0);

// A controller or draft supplies snapshots directly. No pairing, TV session,
// transport votes or acknowledgements are created by this adapter.
export function observeDisplay(
  window,
  { read, now, status, localVideo, localCamera, onPages, onVisualFailure },
) {
  const { performance } = window;
  let output, picture, feedback, paintedRevision;
  let dragging = false;
  let received = 0,
    feedbackAt = 0;
  let monitor, redrawTimer;
  // An iframe has its own time origin. Only exchange host times across it.
  const time = () =>
    Math.floor(now?.() ?? (output?.nowMs ?? 0) + performance.now() - received);
  const age = (host) => Math.max(0, host - (output.nowMs ?? host));
  const display = createDisplay(
    window,
    segment,
    () => !!picture && !picture.signal.aborted,
    {
      now: time,
      privatePreview: !!onVisualFailure,
      failed: onVisualFailure,
      onVideo(state) {
        if (!picture || !output?.playback?.current) return;
        if (state === picture.videoStatus) return;
        picture.videoStatus = state;
        if (
          state === "failed" ||
          state === "blocked" ||
          state === "interrupted"
        ) {
          void poster(picture);
        } else report();
      },
      // Only an explicit local draft may open a prepared clip directly.
      // URLs in watched data are never used as media sources.
      openLocal: localVideo
        ? (track, fail) => {
            const { src, label } = localVideo(track.id);
            const player = window.document.createElement("video");
            player.muted = true;
            player.playsInline = true;
            player.disableRemotePlayback = true;
            player.disablePictureInPicture = true;
            player.setAttribute("aria-label", label);
            player.addEventListener("error", fail);
            player.src = src;
            return {
              player,
              seek() {},
              freeze() {
                player.pause();
              },
              close() {
                player.removeEventListener("error", fail);
                player.pause();
                player.removeAttribute("src");
                player.load();
              },
            };
          }
        : undefined,
    },
    readImage,
  );
  const { playback, visuals, marks } = display;
  async function readImage(visualSeq, signal, { revision }) {
    try {
      return new Uint8Array(await read({ visualSeq }, signal, revision));
    } catch {
      // Watch reads report a stale asset by rejecting. Only a newly
      // approved camera picture can authorise another attempt.
      return undefined;
    }
  }
  async function segment(action, segment, signal) {
    if (action !== "media" || !picture)
      throw Error("Unavailable display asset");
    const revision = output.revision;
    let data;
    try {
      data = await read({ segment }, signal, revision);
    } catch (error) {
      // A redraw may retire a read in flight while the same visual track
      // continues. Retry once with the newly approved picture only.
      if (
        signal.aborted ||
        output?.revision === revision ||
        output?.playback?.current?.id !== segment.playbackId
      )
        throw error;
      data = await read({ segment }, signal, output.revision);
    }
    return new Response(data, {
      headers: { "Content-Type": "application/octet-stream" },
    });
  }
  function report() {
    let state = "blank";
    if (output?.state === "present") {
      if (picture?.fallback) state = "unavailable";
      else if (
        picture &&
        (!picture.ready ||
          outdated() ||
          (output.playback?.current &&
            (!picture.videoStatus || picture.videoStatus === "buffering")))
      )
        state = "loading";
      else state = "ready";
    }
    status(state, display.bounds(), output);
  }

  // Whether the map has moved on since the picture on show. The GM's app
  // keeps its own copy of the map over it until this is no longer so.
  function outdated() {
    return (
      display.pieces !== undefined &&
      !!output.pieces &&
      output.revision !== paintedRevision &&
      output.pieces.base !== display.base
    );
  }

  function cancel(camera = false, keepMarks = false) {
    picture?.abort();
    picture = undefined;
    display.cancel();
    if (!keepMarks) marks.clear();
    if (!camera) visuals.reset();
  }
  function endRedraw() {
    window.clearTimeout(redrawTimer);
    redrawTimer = undefined;
  }
  // The deadline belongs to the visible frame, even if status arrives
  // first or several PNGs are superseded before one finishes decoding.
  function holdPicture() {
    if (redrawTimer !== undefined) return;
    redrawTimer = window.setTimeout(() => {
      if (picture) picture.ready = false;
      hidePicture();
      report();
    }, display.redrawLimit);
  }
  function hidePicture() {
    endRedraw();
    paintedRevision = undefined;
    display.show();
  }
  function clear() {
    cancel();
    playback.reset();
    hidePicture();
  }
  // Stills are only used by the local draft. Decode
  // bounded PNGs through the same path as streamed public pictures.
  function png(url) {
    const prefix = "data:image/png;base64,";
    if (!url.startsWith(prefix) || url.length > 14_000_000)
      throw Error("Invalid picture");
    const raw = atob(url.slice(prefix.length));
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  }
  function approve(revision) {
    paintedRevision = revision;
    visuals.approveFrame({ revision });
  }
  // A turn can retire a read in flight without changing the picture it is
  // for. Read that picture again under its newly approved revision.
  async function readPicture(attempt, request) {
    if (display.pieces !== undefined) request = { ...request, pieces: true };
    for (;;) {
      const { revision } = output;
      try {
        return [await read(request, attempt.signal, revision), revision];
      } catch (error) {
        if (attempt.signal.aborted || output.revision === revision) throw error;
      }
    }
  }
  async function paint(attempt, request, url) {
    attempt.loading = true;
    try {
      await load(attempt, request, url);
    } finally {
      attempt.loading = false;
    }
    void pieces(attempt);
  }
  async function load(attempt, request, url) {
    // The picture on show can be enough to make the next one from.
    const from =
      !url && attempt.ready && !attempt.whole ? display.base : undefined;
    const [imageBytes, revision] = url
      ? [png(url), output.revision]
      : await readPicture(attempt, from ? { ...request, from } : request);
    if (attempt.signal.aborted) return;
    if (from && new Uint8Array(imageBytes)[0] === BRACE)
      return change(attempt, request, imageBytes, revision);
    const image = await display.decode(
      new Blob([imageBytes], { type: "image/png" }),
    );
    if (attempt.signal.aborted) return;
    await playback.beforePaint(attempt.signal);
    if (attempt.signal.aborted) return;
    // The GM has already moved this map. Interpolating again on handoff
    // would rewind the camera to its previous position for one animation.
    const frame = { ...output, revision, nowMs: time() };
    if (attempt.localCamera && localCamera()?.projected) delete frame.motion;
    if (monitor?.revision > output.revision) return;
    endRedraw();
    display.paint(image, frame, paintedRevision);
    attempt.ready = true;
    attempt.whole = false;
    approve(revision);
    overlays();
    report();
  }
  // The host sent only what changed. Number it as it does for a TV.
  async function change(attempt, request, bytes, revision) {
    if (monitor?.revision > output.revision) return;
    const next = JSON.parse(new TextDecoder().decode(bytes));
    const from = display.still;
    next.still = { ...next.still, from, to: from + 1 };
    if (!(await display.receivePieces(next))) {
      if (attempt.signal.aborted) return;
      attempt.whole = true;
      return load(attempt, request);
    }
    if (attempt.signal.aborted) return;
    endRedraw();
    approve(revision);
    overlays();
    report();
  }
  // A turn or a move is a new revision of the picture already on show.
  // Only its pieces change, and a running effect or film carries on.
  async function pieces(attempt) {
    if (attempt.moving || attempt.loading || attempt.fallback) return;
    attempt.moving = true;
    let misses = 0;
    try {
      while (
        !attempt.signal.aborted &&
        output.pieces &&
        output.revision !== paintedRevision &&
        !(monitor?.revision > output.revision)
      ) {
        const { pieces: next, revision } = output;
        if (
          display.pieces === next.tag ||
          (await display.receivePieces(next))
        ) {
          if (attempt.signal.aborted) return;
          if (!attempt.ready) continue;
          if (output.revision === revision) endRedraw();
          approve(revision);
          overlays();
          report();
          continue;
        }
        await dragPause(attempt.signal);
        if (attempt.signal.aborted) return;
        try {
          await paint(attempt, { frame: output.frame });
        } catch (error) {
          // The host refuses reads while it checks a save. The picture on
          // show stays within its own deadline until then.
          if (++misses > 5) throw error;
          await new Promise((resolve) => window.setTimeout(resolve, 200));
        }
      }
    } catch {
      void failedPaint(attempt, output?.revision);
    } finally {
      attempt.moving = false;
    }
  }
  // The host sends a TV only what a drag changes. A monitor reads the whole
  // picture, so it waits for the map to rest, or a moment at most. The GM who
  // let go of the map needs no wait.
  async function dragPause(signal) {
    const held = () => dragging && localCamera?.()?.moving !== false;
    for (let waits = 0; held() && waits < 3 && !signal.aborted; waits++) {
      const { revision } = output;
      await new Promise((resolve) => window.setTimeout(resolve, 200));
      dragging &&= output?.revision !== revision;
    }
  }
  async function poster(attempt) {
    if (attempt.signal.aborted || attempt.fallback) return;
    const usePoster = output.poster || output.playback?.current;
    cancel();
    picture = new window.AbortController();
    const fallback = picture;
    fallback.fallback = true;
    playback.reset();
    hidePicture();
    report();
    if (!usePoster) return;
    try {
      if (localVideo)
        return await paint(fallback, { frame: output.frame }, output.still);
      const [bytes] = await Promise.all([
        typeof output.poster === "string"
          ? png(output.poster)
          : read({ poster: true }, fallback.signal, output.revision),
        paint(fallback, { frame: output.frame }, output.still),
      ]);
      if (!fallback.signal.aborted)
        display.backdrop(new Blob([bytes], { type: "image/png" }));
    } catch {
      if (!fallback.signal.aborted) display.cancel();
    }
  }

  function overlays() {
    if (!picture?.ready) return;
    const { visual, pointer } = output;
    const host = time();
    const timestamp = performance.now();
    display.countdowns.receive(output, host, timestamp);
    // Retain each optimistic ring's original node and expiry when the
    // authoritative sample arrives with a different transport sequence.
    const echoed = pointer?.pings?.at(-1) ?? pointer;
    const local = feedback && echoed?.sampleId !== feedback.sampleId;
    marks.receive(
      local ? feedback : pointer,
      local ? feedbackAt : timestamp - age(host),
    );

    if (!visual) return visuals.clear();
    visuals.receive({ ...visual, nowMs: host }, timestamp, true);
  }

  async function failedPaint(attempt, revision) {
    if (attempt.signal.aborted) return;
    // A later pan can retire this PNG just before either the receipt or
    // the next watch arrives. Give that outstanding edit a short head start.
    // Blank, disconnection and replacement still abort the attempt at once.
    const current = attempt.localCamera && localCamera();
    if (current?.updating && current.revision === revision)
      await new Promise((resolve) => window.setTimeout(resolve, 250));
    if (
      monitor?.revision > revision ||
      (current && localCamera()?.revision > revision)
    )
      return;
    return poster(attempt);
  }

  function update(data, local, nextMonitor) {
    if (feedback !== local) feedbackAt = performance.now();
    feedback = local;
    const sameShow =
      !!nextMonitor?.presentation &&
      nextMonitor.presentation === monitor?.presentation;
    monitor = nextMonitor;
    if (monitor && paintedRevision !== undefined) {
      if (
        !sameShow &&
        (redrawTimer !== undefined || data?.revision !== paintedRevision)
      )
        hidePicture();
      else if (
        sameShow &&
        (monitor.revision > paintedRevision || data?.revision > paintedRevision)
      )
        holdPicture();
    }
    const cursor = sameShow && local?.point && !local.mark;
    if (picture?.cursor && !cursor) {
      picture.cursor = false;
      marks.clear();
    }
    if (data === output) return overlays();
    const previous = output;
    output = data;
    const last = received;
    received = performance.now();
    if (data?.revision !== previous?.revision)
      dragging = data?.cameraOnly === true && received - last < 250;
    if (data?.state !== "present") {
      clear();
      report();
      return;
    }
    if (!data.frame) {
      clear();
      if (typeof data.text !== "string")
        return status("unavailable", undefined, data);
      try {
        const count = display.text(data);
        onPages?.(count);
        report();
      } catch {
        hidePicture();
        status("unavailable", undefined, data);
      }
      return;
    }
    // Only a picture that is on show, or on its way, can take new pieces.
    const swaps =
      !!data.pieces &&
      display.pieces !== undefined &&
      !!picture &&
      !picture.fallback &&
      (picture.loading || (picture.ready && paintedRevision !== undefined));
    const changed =
      !picture ||
      data.frame !== previous?.frame ||
      (data.revision !== previous?.revision && !swaps) ||
      data.still !== previous?.still ||
      data.poster !== previous?.poster;
    const later = changed && data.revision > paintedRevision;
    const redraw = sameShow && later;
    const camera = data.keepVisuals === true && later;
    const retained = camera && visuals.retain(data.visual);
    const timer =
      (redraw || camera) &&
      marks.retainTimer(data.pointer, received - age(time()));
    if (changed) {
      cancel(camera, timer || (redraw && cursor));
      const editing = paintedRevision !== undefined && !!localCamera?.();
      // A skipped or still-decoding snapshot cannot authorise interpolation
      // from the older raster. Ongoing cues can still run until a direct cut.
      if (
        !redraw &&
        !editing &&
        !retained &&
        !timer &&
        (!data.motion || data.motion.previous !== paintedRevision)
      )
        hidePicture();
      picture = new window.AbortController();
      picture.localCamera = editing;
      picture.cursor = redraw && cursor;
      report();
    }
    const attempt = picture;
    if (attempt.fallback) return overlays();
    if (data.poster && !data.playback?.current) return void poster(attempt);
    // Watch lifetime is enforced by the caller. It explicitly clears this
    // mount even if a long poll stops responding during a static Show.
    if (changed || data.playback !== previous?.playback)
      playback.sync(data, undefined, Infinity);
    if (attempt.signal.aborted) return;
    if (changed) {
      void paint(attempt, { frame: data.frame }, data.still).catch(() =>
        failedPaint(attempt, data.revision),
      );
    } else {
      overlays();
      report();
      void pieces(attempt);
    }
  }
  return {
    update,
    resize() {
      try {
        const count = display.resize();
        if (count) onPages?.(count);
        report();
      } catch {
        clear();
        status("unavailable", undefined, output);
      }
    },
    dispose() {
      endRedraw();
      cancel();
      display.dispose();
      output = undefined;
    },
  };
}
