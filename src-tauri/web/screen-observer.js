import { createDisplay } from "./screen-display.js";

// A controller or draft supplies snapshots directly. No pairing, TV session,
// transport votes or acknowledgements are created by this adapter.
export function observeDisplay(
  window,
  { read, now, status, localVideo, onPages },
) {
  const { performance } = window;
  let output, picture, card, feedback, paintedRevision;
  let received = 0;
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
    async (artworkSeq, signal) =>
      new Uint8Array(await read({ artworkSeq }, signal, output.revision)),
  );
  const { playback, visuals, marks } = display;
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
          (output.playback?.current &&
            (!picture.videoStatus || picture.videoStatus === "buffering")))
      )
        state = "loading";
      else state = "ready";
    }
    status(state, display.bounds(), output);
  }

  function cancel(camera = false, timer = false) {
    // Completed artwork is bound to the cue. In-flight asset requests are
    // bound to a picture revision and need the new approval after a move.
    if (!camera || !card?.bytes || card.seq !== output.visual?.cue?.visualSeq) {
      card?.abort();
      card = undefined;
    }
    picture?.abort();
    picture = undefined;
    display.cancel();
    if (!timer) marks.clear();
    if (!camera) visuals.reset();
  }
  function hidePicture() {
    paintedRevision = undefined;
    display.show();
  }
  function clear() {
    cancel();
    playback.reset();
    hidePicture();
  }
  // Stills are only used by the older host fallback or local draft. Decode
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
  async function paint(attempt, request, url) {
    const imageBytes = url
      ? png(url)
      : await read(request, attempt.signal, output.revision);
    if (attempt.signal.aborted) return;
    const image = await display.decode(
      new Blob([imageBytes], { type: "image/png" }),
    );
    if (attempt.signal.aborted) return;
    await playback.beforePaint(attempt.signal);
    if (attempt.signal.aborted) return;
    display.paint(image, { ...output, nowMs: time() }, paintedRevision);
    paintedRevision = output.revision;
    attempt.ready = true;
    overlays();
    report();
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
    // Retain each optimistic ring's original node and expiry when the
    // authoritative sample arrives with a different transport sequence.
    const local = feedback && pointer?.sampleId !== feedback.sampleId;
    marks.receive(
      local ? feedback : pointer,
      timestamp - (local ? 0 : age(host)),
    );

    const visualSeq = visual?.cue?.visualSeq;
    if (card?.seq !== visualSeq) {
      card?.abort();
      card = undefined;
    }
    if (!visual) return visuals.clear();
    if (!visual.cue && visual.hiddenFocus !== true) visuals.clearForeground();
    if (visualSeq == null)
      return visuals.receive({ ...visual, nowMs: host }, timestamp, true);
    // A large card must never hold up independent weather or pointer input.
    if (!card) {
      visuals.clearForeground();
      const pending = new window.AbortController();
      card = pending;
      pending.seq = visualSeq;
      read({ visualSeq }, pending.signal, output.revision)
        .then((bytes) => {
          if (pending.signal.aborted) return;
          pending.bytes = new Uint8Array(bytes);
          overlays();
        })
        .catch(() => {});
    }
    const state = card.bytes
      ? { ...visual, nowMs: host, cue: { ...visual.cue, data: card.bytes } }
      : { nowMs: host, weather: visual.weather };
    visuals.receive(state, timestamp, true);
  }

  function update(data, local) {
    feedback = local;
    if (data === output) return overlays();
    const previous = output;
    output = data;
    received = performance.now();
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
    const changed =
      !picture ||
      data.frame !== previous?.frame ||
      data.revision !== previous?.revision ||
      data.still !== previous?.still ||
      data.poster !== previous?.poster;
    const camera = data.keepVisuals === true && data.revision > paintedRevision;
    const retained = camera && visuals.retain(data.visual);
    const timer =
      camera && marks.retainTimer(data.pointer, received - age(time()));
    if (changed) {
      cancel(camera, timer);
      // A skipped or still-decoding snapshot cannot authorise interpolation
      // from the older raster. Ongoing cues can still run until a direct cut.
      if (
        !retained &&
        !timer &&
        (!data.motion || data.motion.previous !== paintedRevision)
      )
        hidePicture();
      picture = new window.AbortController();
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
        poster(attempt),
      );
    } else {
      overlays();
      report();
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
      cancel();
      display.dispose();
      output = undefined;
    },
  };
}
