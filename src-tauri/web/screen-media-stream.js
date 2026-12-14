// The campaign computer serves only approved fragments under the current
// pairing. Neither a file path nor the display token belongs in a media URL.
const maxFragment = 2 * 1024 * 1024;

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
          if (!/^\d+$/.test(time) || !Number.isSafeInteger(+time))
            throw new Error("Missing clock sample");
          const bytes = await readFragment(response, transfer.signal);
          if (transfer.signal.aborted) return;
          clock(+time, sent, received);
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

// Reuse a decoded range for short loops or a repeated seek. MP4 times
// are rounded to milliseconds and individual tracks can end one frame
// before the exact trim boundary.
function retained(ranges, from, to) {
  for (let i = 0; i < ranges.length; i++) {
    if (
      ranges.start(i) * 1000 <= from + 2 &&
      ranges.end(i) * 1000 >= to - Math.min(50, (to - from) / 2)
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
  let desired = 0,
    next = 0,
    lastDiscard = 0;
  const times = track.times;
  function error() {
    if (!signal.aborted) fail();
  }
  function pump() {
    if (signal.aborted || !buffer || buffer.updating || transfer) return;
    try {
      if (next > 0) {
        const at = desired / 1000;
        const ranges = buffer.buffered;
        if (ranges.length) {
          const start = ranges.start(0),
            end = ranges.end(ranges.length - 1);
          // Remove future data on a backward jump, including wraparound.
          // Never trim the keyframe of the fragment currently being used.
          if (end > at + 7) {
            buffer.remove(at + 4, end);
            return;
          }
          if (start < at - 4 && lastDiscard !== at) {
            lastDiscard = at;
            buffer.remove(0, at - 2);
            return;
          }
        }
        while (
          next <= times.length &&
          retained(ranges, times[next - 1], times[next] ?? track.durationMs)
        )
          next++;
        if (next > times.length || times[next - 1] > desired + 2300) return;
      }
      const id = next;
      const job = (transfer = new window.AbortController());
      request(id, job.signal)
        .then((bytes) => {
          if (signal.aborted || transfer !== job) return;
          transfer = null;
          next = id === 0 ? fragmentAt(times, desired) : id + 1;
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
        media.duration = track.durationMs / 1000;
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
    seek(ms) {
      const jump = ms < desired - 25 || ms - desired > 500;
      desired = ms;
      if (next > 0) {
        const wanted = fragmentAt(times, ms);
        if (next < wanted || (jump && wanted < next)) {
          transfer?.abort();
          transfer = null;
          next = wanted;
        }
      }
      pump();
    },
    close() {
      freeze();
      player.removeAttribute("src");
      player.load();
      window.URL.revokeObjectURL(url);
    },
  };
}
