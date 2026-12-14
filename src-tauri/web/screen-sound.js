// Only the bundled diagnostic is playable. Campaign files need separate
// approval and verification on the host before a receiver can request them.
const mime = "audio/mpeg";
const segmentMs = 960;
const count = 8;
const duration = segmentMs * count;

async function readClick(response) {
  const offset = response.headers.get("X-Screen-Start");
  if (
    response.status !== 200 ||
    response.headers.get("Content-Type") !== mime ||
    !/^-?\d{1,4}$/.test(offset) ||
    Number(offset) > 1500 ||
    Number(offset) < -duration
  )
    throw new Error("Unexpected sound response");

  // 40 MPEG frames at 48 kHz, 96 kbps. Bound chunked browser responses
  // too. A pinned CRC detects a damaged fixture even on HTTP-only TVs.
  const bytes = new Uint8Array(11520);
  const reader = response.body.getReader();
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value.length > bytes.length - length) {
      void reader.cancel().catch(() => {});
      throw new Error("Oversized sound segment");
    }
    bytes.set(value, length);
    length += value.length;
  }
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  if (length !== bytes.length || ~crc >>> 0 !== 0xc3401636)
    throw new Error("Damaged sound segment");
  return { bytes, offset: Number(offset) };
}

export function createSoundTest(window, post) {
  const { document, performance, MediaSource, URL } = window;
  const enable = document.getElementById("enableSound");
  const label = document.getElementById("soundStatus");
  const supported = !!(
    window.Audio &&
    URL?.createObjectURL &&
    MediaSource?.isTypeSupported?.(mime)
  );
  let receipt, active;

  function status(value) {
    receipt.status = value;
    enable.hidden = value !== "blocked" || !active;
    label.textContent =
      {
        buffering: "Preparing sound test…",
        playing: "Playing sound test",
        blocked: "Allow sound on this screen to hear the test.",
        timedOut: "The sound test ended. Ask the GM to try again.",
        failed: "Sound test failed. Ask the GM to try again.",
      }[value] ?? "";
    label.hidden = !label.textContent;
    if (!enable.hidden) enable.focus();
  }

  function stop(result) {
    if (!active) return;
    const { controller, audio, url, playTimer, expiry } = active;
    active = undefined;
    controller.abort();
    window.clearTimeout(playTimer);
    window.clearTimeout(expiry);
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    URL.revokeObjectURL(url);
    status(result);
  }

  function start(token, revision, deadline, calibration) {
    const controller = new window.AbortController();
    const { signal } = controller;
    const audio = new window.Audio();
    audio.volume = calibration?.volume ?? 1;
    audio.muted = calibration?.muted ?? false;
    const delay = Math.max(0, Math.min(calibration?.delayMs ?? 0, 2000));
    const media = new MediaSource();
    const url = URL.createObjectURL(media);
    const run = (active = { controller, audio, url });
    const now = () => performance.now();
    let buffer,
      fetching = false,
      index = 0,
      seekIndex = 0,
      startAt;
    let played = false;

    function finish() {
      if (signal.aborted) return;
      // A denied start stays distinct from a network or decode failure.
      const complete =
        played && audio.currentTime >= (duration - segmentMs / 2) / 1000;
      stop(
        receipt.status === "blocked"
          ? "timedOut"
          : complete
            ? "finished"
            : "failed",
      );
    }
    function fail() {
      if (!signal.aborted) stop("failed");
    }
    function play() {
      if (signal.aborted || startAt === undefined) return;
      if (document.hidden || now() >= deadline) return finish();
      // A late join or explicit unlock skips the missed pulses.
      const elapsed = Math.max(0, now() - startAt);
      // The pulse is near the beginning of each segment. Starting in
      // the final one can otherwise report a successful silent test.
      if (elapsed >= duration - segmentMs) return stop("timedOut");
      status("buffering");
      seekIndex = Math.floor(elapsed / segmentMs);
      audio.currentTime = elapsed / 1000;
      audio.play().catch((error) => {
        if (signal.aborted) return;
        if (error.name === "NotAllowedError") status("blocked");
        else fail();
      });
      pump();
    }

    async function pump() {
      if (
        signal.aborted ||
        fetching ||
        !buffer ||
        buffer.updating ||
        media.readyState !== "open"
      )
        return;
      try {
        if (index < seekIndex) {
          // The MSE MPEG stream uses sequence mode. A late unlock can
          // jump beyond our short buffer without fetching the gap.
          index = seekIndex;
          buffer.timestampOffset = (index * segmentMs) / 1000;
        }
        if (index === count) return media.endOfStream();
        const current = audio.currentTime;
        // At most one transfer in flight and three segments ahead. Prune
        // consumed data before appending the next segment.
        if (index * segmentMs > current * 1000 + 2 * segmentMs) return;
        if (buffer.buffered.length && buffer.buffered.start(0) < current - 2) {
          buffer.remove(0, current - 1);
          return;
        }
        fetching = true;
        const sent = now();
        const response = await post(
          "segment",
          { revision, index },
          signal,
          token,
        );
        if (signal.aborted) return;
        const received = now();
        const { bytes, offset } = await readClick(response);
        if (signal.aborted) return;
        if (index < seekIndex) {
          window.queueMicrotask(pump);
          return;
        }
        if (index === 0) {
          // Map the host's monotonic countdown onto our clock. Later
          // responses can neither move the start nor renew permission.
          startAt = (sent + received) / 2 + offset + delay;
          deadline = Math.min(deadline, startAt + duration);
          window.clearTimeout(run.expiry);
          run.expiry = window.setTimeout(finish, Math.max(0, deadline - now()));
        }
        if (now() >= deadline || document.hidden) return finish();
        index++;
        buffer.appendBuffer(bytes);
      } catch {
        fail();
      } finally {
        fetching = false;
      }
    }

    run.expiry = window.setTimeout(finish, Math.max(0, deadline - now()));
    enable.addEventListener("click", play, { signal });
    audio.addEventListener("error", fail, { signal });
    audio.addEventListener("ended", finish, { signal });
    audio.addEventListener("timeupdate", pump, { signal });
    audio.addEventListener(
      "playing",
      () => {
        played = true;
        status("playing");
      },
      { signal },
    );
    audio.addEventListener(
      "waiting",
      () => {
        if (played) status("buffering");
      },
      { signal },
    );
    media.addEventListener(
      "sourceopen",
      () => {
        try {
          buffer = media.addSourceBuffer(mime);
          media.duration = duration / 1000;
          buffer.addEventListener("error", fail, { signal });
          buffer.addEventListener(
            "updateend",
            () => {
              if (index === 1 && run.playTimer == null)
                run.playTimer = window.setTimeout(
                  play,
                  Math.max(0, startAt - now()),
                );
              pump();
            },
            { signal },
          );
          pump();
        } catch {
          fail();
        }
      },
      { signal, once: true },
    );
    audio.src = url;
  }

  return {
    report: () => (window.Audio ? { supported, ...receipt } : undefined),
    sync(data, token, deadline) {
      if (!supported) return;
      if (data.state !== "blank" || data.soundTest !== true) {
        if (active) stop("interrupted");
        if (receipt && data.revision !== receipt.revision) {
          receipt = undefined;
          enable.hidden = label.hidden = true;
        }
        return;
      }
      // Keep the terminal receipt until a new command or pairing. Repeated
      // polls (including reconnects) must never replay a prior test.
      const revision = data.soundRevision ?? data.revision;
      if (revision === receipt?.revision) return;
      stop("interrupted");
      if (
        !Number.isSafeInteger(revision) ||
        revision < 1 ||
        revision > data.revision
      )
        return;
      receipt = { revision };
      status("buffering");
      try {
        start(token, revision, deadline, data.calibration);
      } catch {
        if (active) stop("failed");
        else status("failed");
      }
    },
    interrupt: () => stop("interrupted"),
    reset() {
      stop("interrupted");
      receipt = undefined;
      enable.hidden = label.hidden = true;
    },
  };
}
