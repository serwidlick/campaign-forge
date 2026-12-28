// The campaign computer serves only approved fragments under the current
// pairing. Neither a file path nor the display token belongs in a media URL.
const maxFragment = 2 * 1024 * 1024;
const maxAhead = 5;

async function readFragment(response, signal) {
  if (
    response.status !== 200 ||
    response.headers.get("Content-Type") !== "application/octet-stream" ||
    Number(response.headers.get("Content-Length")) > maxFragment
  )
    throw new Error("Unexpected media response");
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (signal.aborted || length + value.length > maxFragment) {
      void reader.cancel().catch(() => {});
      throw new Error("Media transfer interrupted");
    }
    chunks.push(value);
    length += value.length;
  }
  if (!length) throw new Error("Empty media response");
  if (chunks.length === 1) return chunks[0];
  const data = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    data.set(chunk, at);
    at += chunk.length;
  }
  return data;
}

// Throttle the entire display, including a second mix being primed for
// Show. The control poll and Blank never wait in this queue.
export function fragmentQueue(window, post, clock) {
  const waiting = [];
  let active = 0;
  function run() {
    while (active < 3 && waiting.length) {
      const start = waiting.shift();
      if (!start.signal.aborted) {
        active++;
        start().finally(() => {
          active--;
          run();
        });
      }
    }
  }
  return (token, body, signal) =>
    new Promise((resolve, reject) => {
      const transfer = new window.AbortController();
      const cancel = () => {
        transfer.abort();
        reject(new Error("Media request cancelled"));
      };
      async function start() {
        const sent = window.performance.now();
        const timer = window.setTimeout(cancel, 6000);
        try {
          const response = await post("media", body, transfer.signal, token);
          if (transfer.signal.aborted) return;
          const received = window.performance.now();
          const time = response.headers.get("X-Screen-Time");
          if (clock && (!/^\d+$/.test(time) || !Number.isSafeInteger(+time)))
            throw new Error("Missing clock sample");
          const bytes = await readFragment(response, transfer.signal);
          if (transfer.signal.aborted) return;
          clock?.(+time, sent, received);
          resolve(bytes);
        } catch (error) {
          reject(error);
        } finally {
          window.clearTimeout(timer);
          signal.removeEventListener("abort", cancel);
        }
      }
      if (signal.aborted) return cancel();
      signal.addEventListener("abort", cancel, { once: true });
      start.signal = signal;
      waiting.push(start);
      run();
    });
}

// Fragment zero is the MP4 init segment. The media fragment starting at
// times[0] has index one. Every video fragment begins on a keyframe.
export function fragmentAt(times, ms) {
  let lo = 0,
    hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] <= ms) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(1, lo);
}

// Reuse a decoded range for short loops or a repeated seek. Allow only
// rounding differences between MP4 timestamps and millisecond bounds.
function retained(ranges, from, to) {
  const tolerance = Math.min(2, (to - from) / 2);
  for (let i = 0; i < ranges.length; i++) {
    if (
      ranges.start(i) * 1000 <= from + 2 &&
      ranges.end(i) * 1000 >= to - tolerance
    )
      return true;
  }
  return false;
}

// MSE in segments mode preserves absolute timestamps across seeks. Keep
// the media source open for loops and restarts, discarding obsolete ranges.
export function openStream(window, track, request, fail) {
  const video = track.kind === "video";
  const player = window.document.createElement(video ? "video" : "audio");
  player.preload = "auto";
  player.muted = video;
  player.volume = 0;
  player.playsInline = true;
  player.disableRemotePlayback = true;
  const lifetime = new window.AbortController();
  const { signal } = lifetime;
  const media = new window.MediaSource();
  const url = window.URL.createObjectURL(media);
  let buffer, transfer;
  const times = track.times;
  // A seek may happen before sourceopen. Indices include the init segment
  // (zero), whereas times[] starts at the first playable fragment (one).
  let current = 1,
    previousMs = 0,
    next = 0,
    through = 1,
    keepFrom = 1,
    keepThrough = 1,
    trimFuture = false,
    lastDiscard = 0;
  const mediaEnd = track.mediaEndMs;
  function error() {
    if (!signal.aborted) fail();
  }
  function pump() {
    if (signal.aborted || !buffer || buffer.updating || transfer) return;
    try {
      if (next > 0) {
        const ranges = buffer.buffered;
        // remove() may extend through the next keyframe. Keep the preceding
        // fragment as well as the one being decoded, even across long GOPs.
        const before = times[keepFrom - 1] / 1000;
        if (ranges.length) {
          if (trimFuture) {
            trimFuture = false;
            const after = (times[keepThrough] ?? mediaEnd) / 1000;
            const end = ranges.end(ranges.length - 1);
            if (after < end - 0.002) {
              buffer.remove(after, end);
              return;
            }
          }
          if (before > ranges.start(0) + 0.002 && lastDiscard !== before) {
            lastDiscard = before;
            buffer.remove(0, before);
            return;
          }
        }
        while (
          next <= through &&
          retained(ranges, times[next - 1], times[next] ?? mediaEnd)
        )
          next++;
        if (next > through) return;
      }
      const id = next;
      const job = (transfer = new window.AbortController());
      request(id, job.signal)
        .then((bytes) => {
          if (signal.aborted || transfer !== job) return;
          transfer = null;
          next = id === 0 ? current : id + 1;
          buffer.appendBuffer(bytes);
        })
        .catch(() => {
          if (!job.signal.aborted) error();
        });
    } catch {
      error();
    }
  }
  media.addEventListener(
    "sourceopen",
    () => {
      try {
        buffer = media.addSourceBuffer(track.mime);
        media.duration = mediaEnd / 1000;
        buffer.addEventListener("updateend", pump, { signal });
        buffer.addEventListener("error", error, { signal });
        pump();
      } catch {
        error();
      }
    },
    { signal, once: true },
  );
  player.addEventListener("error", error, { signal });
  player.src = url;
  function freeze() {
    lifetime.abort();
    transfer?.abort();
    player.pause();
  }
  return {
    player,
    freeze,
    seek(ms, settings = track) {
      const rate = settings.rate ?? 1;
      const wanted = fragmentAt(times, ms);
      // Small clock corrections can cross a group boundary. Keep an
      // already buffered previous group without disturbing the transfer.
      const backward =
        wanted < current &&
        (ms < previousMs - 25 ||
          !buffer ||
          !retained(buffer.buffered, times[wanted - 1], times[wanted]));
      previousMs = ms;
      if (backward) {
        trimFuture = true;
        lastDiscard = 0;
      }
      current = wanted;
      // Aim for 2.3 seconds of wall time. Include at least the next group,
      // but bound prefetch for closely spaced keyframes and fast playback.
      through = Math.min(
        times.length,
        current + maxAhead,
        Math.max(current + 1, fragmentAt(times, ms + 2300 * rate)),
      );
      keepFrom = Math.max(1, current - 1);
      keepThrough = through;
      // Loop settings can change without reopening the channel. Never
      // prefetch past an active loop. Keep a short loop resident across
      // wraps if it fits in the normal six-fragment window.
      const end = settings.loopEndMs ?? track.durationMs;
      if (settings.loop && ms < end) {
        const first = fragmentAt(times, settings.loopStartMs ?? 0);
        const last = fragmentAt(times, end - 1);
        through = Math.min(through, last);
        keepThrough = through;
        if (current >= first && last - first <= maxAhead) {
          keepFrom = Math.min(keepFrom, first);
          keepThrough = last;
        }
      }
      // When all intervening groups are present, a transfer still inside
      // the new window is useful. Prioritise an unbuffered seek otherwise.
      const useful =
        backward &&
        transfer &&
        next > current &&
        next <= through &&
        retained(buffer.buffered, times[current - 1], times[next - 1]);
      if (next > 0 && (next < current || (backward && !useful))) {
        transfer?.abort();
        transfer = null;
        next = current;
      }
      pump();
      // The decoder may still wait for a group that the clock has passed.
      // That group is never requested again, so its seek cannot finish.
      if (!player.seeking) return false;
      const waits = fragmentAt(times, player.currentTime * 1000);
      return (
        waits < current &&
        !retained(
          buffer?.buffered ?? { length: 0 },
          times[waits - 1],
          times[waits],
        )
      );
    },
    close() {
      freeze();
      player.removeAttribute("src");
      player.load();
      window.URL.revokeObjectURL(url);
    },
  };
}
