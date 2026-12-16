import { screenEffects } from "./screen-effects.js";

// Public preview entry point. The TV prepares the same renderer when an
// occurrence arrives, then draws it at the host's scheduled start.
export function renderVisualCue(container, cue, reducedMotion, receipt) {
  return (
    screenEffects.prepare(cue)?.(container, reducedMotion, receipt) ??
    (() => {})
  );
}

// Each slot has its own sequence, start, clear and paint receipt. Consume a
// sequence even when the picture cannot be painted, so a stale poll after
// a disconnect or redraw cannot bring back the old effect.
function createVisualSlot(window, container, pictureReady, weather, observer) {
  const { performance, document } = window;
  let seq = 0,
    active;

  function clear() {
    if (!active) return;
    window.clearTimeout(active.start);
    window.clearTimeout(active.expiry);
    if (active.frame != null) window.cancelAnimationFrame(active.frame);
    active.remove?.();
    active = undefined;
  }

  function receive(state, hostNow, offset, confirmed) {
    if (!Number.isSafeInteger(state?.seq) || state.seq < seq) return;
    const { startMs, endMs, cue } = state;
    if (state.seq === seq) {
      if (active && hostNow >= active.endMs) clear();
      else if (active && offset > active.offset) active.schedule(offset);
      return;
    }
    clear();
    seq = state.seq;
    const mount = confirmed && screenEffects.prepare(cue);
    const sustained = weather && endMs === undefined;
    if (
      !mount ||
      !Number.isSafeInteger(startMs) ||
      startMs < 0 ||
      startMs - hostNow > 1000 ||
      (!sustained &&
        (!Number.isSafeInteger(endMs) ||
          endMs - startMs < screenEffects.durationMs.min ||
          endMs - startMs > screenEffects.durationMs.max))
    )
      return;
    // The host abandons a weather start if it cannot be confirmed in
    // five seconds. A delayed first packet must not flash a missed start.
    // A monitor can join weather already confirmed by the TV. Only the
    // receiver is subject to the five-second first-paint requirement.
    const run = {
      endMs: sustained ? (observer ? Infinity : startMs + 5000) : endMs,
      schedule,
    };
    active = run;
    const now = () => performance.now() + run.offset;
    const expired = () =>
      document.hidden || !pictureReady() || now() >= run.endMs;
    function draw() {
      if (active !== run || run.remove) return;
      if (expired()) return clear();
      run.remove = mount(container, undefined, {
        weather,
        elapsed: () => Math.max(0, now() - startMs),
        current: () => active === run && !expired(),
        drawn,
      });
    }
    function drawn() {
      // Two frames allow the browser to paint before we report the sequence.
      run.frame = window.requestAnimationFrame(() => {
        if (active !== run) return;
        run.frame = window.requestAnimationFrame(() => {
          if (active !== run) return;
          if (expired()) return clear();
          run.painted = seq;
          if (sustained) {
            window.clearTimeout(run.expiry);
            run.endMs = Infinity;
          }
        });
      });
    }
    // A faster reply may bring either deadline forward. Never extend an
    // effect, replace an existing node or restart its animation.
    function schedule(sample) {
      run.offset = sample;
      if (expired()) return clear();
      if (Number.isFinite(run.endMs)) {
        window.clearTimeout(run.expiry);
        run.expiry = window.setTimeout(() => {
          if (active === run) clear();
        }, run.endMs - now());
      }
      if (run.remove) return;
      window.clearTimeout(run.start);
      const delay = startMs - now();
      if (delay > 0) run.start = window.setTimeout(draw, delay);
      else draw();
    }
    schedule(offset);
  }

  return {
    receive,
    clear,
    reset() {
      clear();
      seq = 0;
    },
    get seq() {
      return seq;
    },
    get painted() {
      if (
        active &&
        (document.hidden ||
          !pictureReady() ||
          performance.now() + active.offset >= active.endMs)
      )
        clear();
      return active?.painted;
    },
  };
}

// The original protocol sent a single held effect directly on weather.
// New hosts send a complete snapshot with one occurrence per weather kind.
function weatherSnapshot(state) {
  const { weatherKinds } = screenEffects;
  const layers =
    state.layers === undefined ? (state.cue ? [state] : []) : state.layers;
  if (!Array.isArray(layers) || layers.length > weatherKinds.length) return [];
  for (const layer of layers) {
    if (
      !weatherKinds.includes(layer?.cue?.kind) ||
      !Number.isSafeInteger(layer.seq) ||
      layer.seq <= 0 ||
      layer.seq > state.seq
    )
      return [];
  }
  if (
    new Set(layers.map((l) => l.seq)).size !== layers.length ||
    new Set(layers.map((l) => l.cue.kind)).size !== layers.length
  )
    return [];
  return layers;
}

function createWeatherSlots(window, container, pictureReady, observer) {
  const slots = new Map();
  let seq = 0,
    legacy = false;
  function clear() {
    for (const slot of slots.values()) slot.clear();
    slots.clear();
  }
  return {
    clear,
    reset() {
      clear();
      seq = 0;
      legacy = false;
    },
    receive(state, hostNow, offset, confirmed) {
      if (!Number.isSafeInteger(state?.seq) || state.seq < seq) return;
      const layers = weatherSnapshot(state);
      for (const [id, slot] of slots) {
        if (!layers.some((l) => l.seq === id)) {
          slot.clear();
          slots.delete(id);
        }
      }
      for (const layer of layers) {
        // Retained layers only take clock corrections. After a local clear
        // even a newer snapshot must never re-create an older occurrence.
        if (layer.seq > seq)
          slots.set(
            layer.seq,
            createVisualSlot(window, container, pictureReady, true, observer),
          );
        slots.get(layer.seq)?.receive(layer, hostNow, offset, confirmed);
      }
      seq = state.seq;
      legacy = state.layers === undefined;
    },
    report() {
      const painted = [];
      for (const slot of slots.values()) {
        const id = slot.painted;
        if (id !== undefined) painted.push(id);
      }
      return {
        weatherSeq: seq,
        weatherPainted: legacy ? painted[0] : undefined,
        weatherLayers: legacy ? [] : painted,
      };
    },
  };
}

export function createVisualCues(
  window,
  container,
  pictureReady,
  observer = false,
) {
  // Some older TV WebViews can paint the base image but cannot place
  // canvas-relative effects. Keep those TVs eligible for ordinary Shows.
  const supported = window.CSS?.supports?.("width", "1cqmin") === true;
  const timed = createVisualSlot(window, container, pictureReady, false);
  const weather = createWeatherSlots(window, container, pictureReady, observer);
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
    timed.clear();
    weather.clear();
  }

  return {
    clear,
    clearForeground: timed.clear,
    reset() {
      timed.reset();
      weather.reset();
      offset = recentBest = -Infinity;
      windowStart = undefined;
    },
    receive(state, receivedAt, confirmed) {
      if (!supported) return;
      if (!confirmed) clear();
      else if (!warmed) {
        // Wait for the first picture, which matters more than later effects.
        warmed = true;
        screenEffects.warm(window.document);
      }
      if (!state) return;
      if (!Number.isSafeInteger(state.nowMs) || state.nowMs < 0) return clear();
      observeClock(state.nowMs, receivedAt);
      timed.receive(state, state.nowMs, offset, confirmed);
      weather.receive(state.weather, state.nowMs, offset, confirmed);
    },
    report() {
      if (!supported) return {};
      return {
        visualSeq: timed.seq,
        visualPainted: timed.painted,
        visualV2: true,
        weatherVersion: screenEffects.weatherVersion,
        ...weather.report(),
      };
    },
  };
}
