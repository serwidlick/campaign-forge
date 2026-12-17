import { screenEffects } from "./screen-effects.js";

// Public preview entry point. The TV prepares the same renderer when an
// occurrence arrives, then draws it at the host's scheduled start.
export function renderVisualCue(container, cue, reducedMotion, receipt) {
  return (
    screenEffects.prepare(cue)?.(container, reducedMotion, receipt) ??
    (() => {})
  );
}

// Leave connections for control polls, the base picture, video and audio.
// A withdrawn play drops out of the queue before it can start a new read.
function visualImageQueue(window, read) {
  let running = 0;
  const pending = new Set();
  // A camera can retire a read before its new picture arrives. Resume only
  // after that picture is painted (and acknowledged by the host on a TV).
  // Waiting here keeps the original occurrence's clock and abort signal.
  let approved;
  const waiting = new Set();
  function approve(frame) {
    approved = frame;
    if (frame) for (const resume of waiting) resume(frame.revision);
  }
  function nextFrame(previous, signal, remaining) {
    return new Promise((resolve, reject) => {
      function finish() {
        window.clearTimeout(timer);
        waiting.delete(resume);
        signal.removeEventListener("abort", cancel);
      }
      function cancel() {
        finish();
        reject(Error("This visual image is unavailable."));
      }
      function resume(revision) {
        if (revision <= previous) return;
        finish();
        resolve();
      }
      const timer = window.setTimeout(cancel, remaining);
      signal.addEventListener("abort", cancel, { once: true });
      waiting.add(resume);
    });
  }
  async function load(seq, signal) {
    let previous = -1;
    const until = window.performance.now() + 4000;
    while (!signal.aborted && window.performance.now() < until) {
      if (!approved || approved.revision <= previous) {
        await nextFrame(previous, signal, until - window.performance.now());
        continue;
      }
      previous = approved.revision;
      const bytes = await read(seq, signal, approved);
      // Only a stale read can retry, at most once per approved revision.
      if (bytes !== undefined) return bytes;
    }
    throw Error("This visual image is unavailable.");
  }
  function pump() {
    if (running < 2 && pending.size) pending.values().next().value();
  }
  function enqueue(seq, signal) {
    return new Promise((resolve, reject) => {
      function cancel() {
        pending.delete(start);
        reject(Error("Visual stopped."));
      }
      async function start() {
        pending.delete(start);
        signal.removeEventListener("abort", cancel);
        running++;
        try {
          resolve(await load(seq, signal));
        } catch (error) {
          reject(error);
        } finally {
          running--;
          pump();
        }
      }
      if (signal.aborted) return cancel();
      pending.add(start);
      signal.addEventListener("abort", cancel, { once: true });
      pump();
    });
  }
  return { approve, enqueue };
}

// A single occurrence owns its draw, timer, pending image and paint receipt.
// The public sequence is the only identity that crosses to a display.
function createOccurrence(surface, layer, hostNow, offset) {
  const { window, container, pictureReady, observer, readImage, insert } =
    surface;
  const { performance, document } = window;
  const { seq, startMs, endMs, cue } = layer;
  const hidden = !cue && layer.hiddenFocus === true;
  const kind = hidden ? "focus" : cue?.kind;
  const weather = screenEffects.weatherKinds.includes(kind);
  const sustained = weather && endMs === undefined;
  // Only the TV owes a receipt within five seconds. A monitor can join
  // held weather long after that receipt has been accepted.
  let deadline = sustained ? (observer ? Infinity : startMs + 5000) : endMs;
  let start, expiry, frame, remove, loading, imageBytes;
  let visible = !hidden,
    disposed = false,
    painted = false,
    failed = false;
  let mount = screenEffects.prepare(cue);
  const now = () => performance.now() + offset;
  const current = () =>
    !disposed && !document.hidden && pictureReady() && now() < deadline;

  function clear() {
    if (disposed) return;
    disposed = true;
    window.clearTimeout(start);
    window.clearTimeout(expiry);
    if (frame != null) window.cancelAnimationFrame(frame);
    loading?.abort();
    imageBytes = undefined;
    remove?.();
  }

  function fail() {
    if (disposed) return;
    failed = true;
    clear();
    observer?.failed?.(seq);
  }

  // Wait for two animation frames before acknowledging a paint.
  function drawn() {
    frame = window.requestAnimationFrame(() => {
      if (disposed) return;
      frame = window.requestAnimationFrame(() => {
        if (!current()) return clear();
        painted = true;
        if (sustained) {
          window.clearTimeout(expiry);
          deadline = Infinity;
        }
      });
    });
  }

  function draw() {
    if (disposed || remove || loading || !visible) return;
    if (!current()) return clear();
    try {
      const unmount = mount(
        container,
        undefined,
        {
          insert(node) {
            if (observer?.privatePreview)
              node.setAttribute("data-visual-trial", kind);
            insert(node, weather ? -seq : seq);
          },
          elapsed: () => Math.max(0, now() - startMs),
          current,
          drawn,
          failed: fail,
        },
        imageBytes,
      );
      imageBytes = undefined;
      if (disposed) unmount?.();
      else remove = unmount;
    } catch {
      fail();
    }
  }
  // A faster reply can shorten either deadline without replaying a cue.
  function schedule() {
    if (!current()) return clear();
    if (Number.isFinite(deadline)) {
      window.clearTimeout(expiry);
      expiry = window.setTimeout(clear, deadline - now());
    }
    if (remove || loading || !visible) return;
    window.clearTimeout(start);
    const delay = startMs - now();
    if (delay > 0) start = window.setTimeout(draw, delay);
    else draw();
  }

  // Start fetching while the group waits for its shared start time.
  async function loadImage() {
    loading = new window.AbortController();
    try {
      const data = await readImage(seq, loading.signal);
      if (!current()) return clear();
      loading = undefined;
      imageBytes = data;
      schedule();
    } catch {
      fail();
    }
  }

  if (
    (!mount && !hidden) ||
    (cue?.visualSeq !== undefined &&
      (cue.visualSeq !== seq || observer?.privatePreview)) ||
    (cue?.data !== undefined && !observer?.privatePreview) ||
    !Number.isSafeInteger(startMs) ||
    startMs < 0 ||
    startMs - hostNow > 1000 ||
    (!sustained &&
      (!Number.isSafeInteger(endMs) ||
        endMs - startMs < screenEffects.durationMs.min ||
        endMs - startMs > screenEffects.durationMs.max))
  )
    fail();
  else {
    if (cue?.visualSeq !== undefined && current()) void loadImage();
    schedule();
  }

  return {
    clear,
    // Apply withdrawals before the new picture is approved. A hidden map
    // feature retains its timer without disclosing an offscreen position.
    retain(next) {
      if (disposed) return failed;
      const hide = kind === "focus" && next.hiddenFocus === true;
      if (
        (!hide && next.cue?.kind !== kind) ||
        next.cue?.visualSeq !== cue?.visualSeq ||
        next.startMs !== startMs ||
        next.endMs !== endMs
      )
        return false;
      if (weather && observer?.privatePreview)
        remove?.setStrength?.(next.cue.strength);
      if (hide && visible) {
        visible = false;
        remove?.setCenter();
        if (frame != null) window.cancelAnimationFrame(frame);
      }
      return true;
    },
    project(next) {
      if (disposed || kind !== "focus" || next.hiddenFocus === true) return;
      const prepare =
        next.cue?.kind === "focus" && screenEffects.prepare(next.cue);
      if (!prepare) return clear();
      if (remove) {
        remove.setCenter(next.cue.center);
        if (!visible && !painted) drawn();
        visible = true;
      } else {
        visible = true;
        mount = prepare;
        schedule();
      }
    },
    correct(hostNow, sample) {
      if (hostNow >= deadline) clear();
      else if (sample > offset) {
        offset = sample;
        schedule();
      }
    },
    get painted() {
      if (!current()) clear();
      return !disposed && painted;
    },
    get failed() {
      return failed;
    },
  };
}

// Occurrences are issued in increasing order. Their kinds can repeat, but
// a duplicate sequence would let two effects share an approval or timer.
function snapshot({ seq, layers }) {
  if (!Array.isArray(layers) || layers.length > 12) return [];
  let previous = 0;
  for (const layer of layers) {
    if (
      !Number.isSafeInteger(layer?.seq) ||
      layer.seq <= previous ||
      layer.seq > seq
    )
      return [];
    previous = layer.seq;
  }
  return layers;
}

function visualInsert(container) {
  const depths = new WeakMap();
  // Earlier weather sits above later weather, then foreground in start
  // order. Insert once on arrival, even when images decode out of order.
  return (node, depth) => {
    const next = Array.from(container.children).find(
      (child) => depths.get(child) > depth,
    );
    depths.set(node, depth);
    if (next) container.insertBefore(node, next);
    else container.append(node);
  };
}

// The Cues workspace uses the same independent lifetimes as Preview and TV.
// This local adapter shares the editor clock and never connects to a screen.
export function createVisualTrial(container, failed) {
  const view = container.ownerDocument.defaultView;
  const renderer = createVisualCues(view, container, () => true, {
    privatePreview: true,
    failed,
  });
  return {
    update(visual) {
      const now = Math.floor(view.performance.now());
      renderer.receive({ ...visual, nowMs: now }, now, true);
    },
    clear: renderer.clear,
  };
}

export function createVisualCues(
  window,
  container,
  pictureReady,
  observer,
  readImage,
) {
  const supported = window.CSS?.supports?.("width", "1cqmin") === true;
  const active = new Map();
  const images = visualImageQueue(window, readImage);
  const surface = {
    window,
    container,
    pictureReady,
    observer,
    readImage: images.enqueue,
    insert: visualInsert(container),
  };
  let seq = 0;
  let offset = -Infinity,
    recentBest = -Infinity,
    windowStart,
    warmed = false;

  // A long poll can wait seconds before the host samples its clock. Keep
  // the least delayed sample across adjacent windows so one slow reply on
  // a boundary cannot roll back time and resurrect an expired effect.
  function observeClock(hostTime, receivedAt) {
    const period = 30000;
    windowStart ??= receivedAt;
    if (receivedAt - windowStart >= period) {
      offset = receivedAt - windowStart < 2 * period ? recentBest : -Infinity;
      recentBest = -Infinity;
      windowStart = receivedAt;
    }
    recentBest = Math.max(recentBest, hostTime - receivedAt);
    offset = Math.max(offset, recentBest);
  }

  function clear() {
    for (const occurrence of active.values()) occurrence.clear();
    active.clear();
  }

  function retain(layers) {
    for (const [id, occurrence] of active) {
      const layer = layers.find((l) => l.seq === id);
      if (!layer || !occurrence.retain(layer)) {
        occurrence.clear();
        active.delete(id);
      }
    }
    return active.size > 0;
  }

  return {
    clear,
    approveFrame: images.approve,
    project(state) {
      if (!Number.isSafeInteger(state?.seq) || state.seq < seq) return;
      for (const layer of snapshot(state))
        active.get(layer.seq)?.project(layer);
    },
    retain(state) {
      images.approve(undefined);
      return retain(
        Number.isSafeInteger(state?.seq) && state.seq >= seq
          ? snapshot(state)
          : [],
      );
    },
    reset() {
      clear();
      images.approve(undefined);
      seq = 0;
      offset = recentBest = -Infinity;
      windowStart = undefined;
    },
    receive(state, receivedAt, confirmed) {
      if (!supported) return;
      if (!confirmed) clear();
      else if (!warmed) {
        warmed = true;
        screenEffects.warm(window.document);
      }
      if (!state) return;
      if (!Number.isSafeInteger(state.seq) || state.seq < seq) return;
      if (!Number.isSafeInteger(state.nowMs) || state.nowMs < 0) {
        seq = state.seq;
        return clear();
      }
      observeClock(state.nowMs, receivedAt);
      const layers = snapshot(state);
      retain(layers);
      for (const layer of layers) {
        // Consume every sequence, even when unconfirmed. A delayed poll
        // after a clear or a timer expiry cannot restart a previous cue.
        if (confirmed && layer.seq > seq) {
          active.set(
            layer.seq,
            createOccurrence(surface, layer, state.nowMs, offset),
          );
        } else active.get(layer.seq)?.correct(state.nowMs, offset);
      }
      seq = state.seq;
    },
    report() {
      if (!supported) return {};
      const visualLayers = [],
        visualFailed = [];
      for (const [id, occurrence] of active) {
        if (occurrence.painted) visualLayers.push(id);
        if (occurrence.failed) visualFailed.push(id);
      }
      return { visualSeq: seq, visualLayers, visualFailed };
    },
  };
}
