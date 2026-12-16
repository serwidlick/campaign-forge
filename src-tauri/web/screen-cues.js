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
function createVisualSlot(
  window,
  container,
  pictureReady,
  weather,
  observer,
  artwork,
) {
  const { performance, document } = window;
  let seq = 0,
    failed,
    active;

  function clear() {
    failed = undefined;
    if (!active) return;
    window.clearTimeout(active.start);
    window.clearTimeout(active.expiry);
    if (active.frame != null) window.cancelAnimationFrame(active.frame);
    active.remove?.();
    active = undefined;
  }

  // A camera frame carries a fresh approval for the same occurrence.
  // Apply withdrawals immediately but wait for the new picture before
  // starting anything new or moving a projected highlight.
  function retain(state) {
    if (!active) return failed !== undefined && failed === state?.seq;
    const hidden = active.kind === "focus" && state?.hiddenFocus === true;
    if (
      state?.seq !== seq ||
      (!hidden && state.cue?.kind !== active.kind) ||
      state.startMs !== active.startMs ||
      state.endMs !== active.originalEnd
    ) {
      clear();
      return false;
    }
    // The host discloses no position for a feature outside the approved
    // map view. Its occurrence and deadline are still live.
    if (hidden && !active.hidden) {
      active.hidden = true;
      active.remove?.setCenter();
      if (active.frame != null) window.cancelAnimationFrame(active.frame);
    }
    return true;
  }

  function project(state) {
    const run = active;
    if (
      run?.kind !== "focus" ||
      state?.seq !== seq ||
      state.hiddenFocus === true
    )
      return;
    const { cue } = state;
    const mount = cue?.kind === "focus" && screenEffects.prepare(cue);
    if (!mount) return clear();
    const hidden = run.hidden;
    run.hidden = false;
    if (run.remove) {
      run.remove.setCenter(cue.center);
      if (hidden && !run.painted) run.drawn();
    } else {
      // A viewer can first join while a highlight is outside the viewport.
      run.mount = mount;
      run.schedule(run.offset);
    }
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
    if (!confirmed) return;
    const hidden = !weather && !cue && state.hiddenFocus === true;
    const mount = screenEffects.prepare(cue);
    const atmosphere = cue?.kind === "atmosphere";
    if (
      atmosphere &&
      (!mount ||
        !weather ||
        (cue.artworkSeq !== undefined && cue.artworkSeq !== seq) ||
        (!observer && cue.data !== undefined))
    ) {
      failed = seq;
      return;
    }
    const sustained = weather && endMs === undefined;
    if (
      (!mount && !hidden) ||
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
      kind: hidden ? "focus" : cue.kind,
      hidden,
      startMs,
      originalEnd: endMs,
      endMs: sustained ? (observer ? Infinity : startMs + 5000) : endMs,
      mount,
      drawn,
      schedule,
    };
    active = run;
    const now = () => performance.now() + run.offset;
    const expired = () =>
      document.hidden || !pictureReady() || now() >= run.endMs;
    function draw() {
      if (active !== run || run.remove) return;
      if (expired()) return clear();
      if (run.hidden) return;
      function failure() {
        if (active !== run || !atmosphere) return;
        clear();
        failed = seq;
      }
      try {
        const remove = run.mount(container, undefined, {
          weather,
          artwork,
          elapsed: () => Math.max(0, now() - startMs),
          current: () => active === run && !expired(),
          drawn,
          failed: failure,
        });
        if (active === run) run.remove = remove;
        else remove?.();
      } catch {
        failure();
      }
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
    retain,
    project,
    clear,
    reset() {
      clear();
      seq = 0;
    },
    get seq() {
      return seq;
    },
    get failed() {
      return failed;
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

function createWeatherSlots(
  window,
  container,
  pictureReady,
  observer,
  artwork,
) {
  const slots = new Map();
  let seq = 0,
    legacy = false;
  function clear() {
    for (const slot of slots.values()) slot.clear();
    slots.clear();
  }
  function retain(layers) {
    for (const [id, slot] of slots) {
      if (!slot.retain(layers.find((l) => l.seq === id))) slots.delete(id);
    }
    return slots.size > 0;
  }
  return {
    clear,
    retain(state) {
      const current = Number.isSafeInteger(state?.seq) && state.seq >= seq;
      return retain(current ? weatherSnapshot(state) : []);
    },
    reset() {
      clear();
      seq = 0;
      legacy = false;
    },
    receive(state, hostNow, offset, confirmed) {
      if (!Number.isSafeInteger(state?.seq) || state.seq < seq) return;
      const layers = weatherSnapshot(state);
      retain(layers);
      for (const layer of layers) {
        // Retained layers only take clock corrections. After a local clear
        // even a newer snapshot must never re-create an older occurrence.
        if (layer.seq > seq)
          slots.set(
            layer.seq,
            createVisualSlot(
              window,
              container,
              pictureReady,
              true,
              observer,
              artwork,
            ),
          );
        slots.get(layer.seq)?.receive(layer, hostNow, offset, confirmed);
      }
      seq = state.seq;
      legacy = state.layers === undefined;
    },
    report() {
      const painted = [];
      let weatherFailed;
      for (const slot of slots.values()) {
        const id = slot.painted;
        if (id !== undefined) painted.push(id);
        if (slot.failed !== undefined) weatherFailed = slot.failed;
      }
      return {
        weatherFailed,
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
  artwork,
) {
  // Some older TV WebViews can paint the base image but cannot place
  // canvas-relative effects. Keep those TVs eligible for ordinary Shows.
  const supported = window.CSS?.supports?.("width", "1cqmin") === true;
  const timed = createVisualSlot(window, container, pictureReady, false);
  const weather = createWeatherSlots(
    window,
    container,
    pictureReady,
    observer,
    artwork,
  );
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
    project: timed.project,
    retain(state) {
      const foreground = timed.retain(state);
      return weather.retain(state?.weather) || foreground;
    },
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
        recipeLevel: screenEffects.recipeLevel,
        ...weather.report(),
      };
    },
  };
}
