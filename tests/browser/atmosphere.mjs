import assert from "node:assert/strict";
import catalogue from "../../src-tauri/visual-presets.json" with { type: "json" };

// Exercise real 2D pixels even on a WebGL-capable machine. Isolate the clock
// in an iframe so a late join can sample exactly the same instant as playback.
export async function checkAtmosphere(page) {
  const presets = [
    ...["snowfall", "embers", "autumn-leaves"].map((id) => {
      const preset = catalogue.variations.find((item) => item.id === id);
      assert.ok(preset, "Missing atmosphere preset " + id);
      return preset;
    }),
    {
      id: "custom mist",
      data: {
        kind: "atmosphere",
        color: "#79aacc",
        recipe: { version: 2, layers: [{ renderer: "mist", opacity: 70 }] },
      },
    },
    {
      id: "mist",
      data: { kind: "mist", color: catalogue.families.weather.mist.color },
    },
  ];
  for (const { id, data } of presets) {
    const result = await page.evaluate(
      (cue) => {
        const frame = document.createElement("iframe");
        document.body.append(frame);
        const view = frame.contentWindow;
        const root = view.document.body;
        root.style.cssText = "width:320px;height:180px";
        const canvas = view.HTMLCanvasElement.prototype;
        const get = canvas.getContext;
        const surfaces = new Set();
        canvas.getContext = function (kind, options) {
          if (kind !== "2d") return null;
          surfaces.add(this);
          return get.call(this, kind, options);
        };
        let now = 0,
          elapsed = 0;
        const pending = new Set();
        view.performance.now = () => now;
        view.requestAnimationFrame = (fn) => {
          pending.add(fn);
          return fn;
        };
        view.cancelAnimationFrame = (fn) => pending.delete(fn);
        const mount = (still, drawing = cue) =>
          window.renderVisualCue(root, drawing, still, {
            current: () => true,
            elapsed: () => elapsed,
            drawn() {},
          });
        function pixels() {
          const surface = root.querySelector("canvas");
          if (!surface) throw Error("Effect dropped to a static placeholder");
          const { width, height } = surface;
          return surface.getContext("2d").getImageData(0, 0, width, height)
            .data;
        }
        function difference(a, b) {
          let delta = 0;
          for (let i = 3; i < a.length; i += 4)
            delta += Math.abs(a[i] - (b?.[i] ?? 0));
          return delta;
        }
        function advance(ms) {
          now += ms;
          elapsed += ms;
          for (const fn of [...pending]) {
            pending.delete(fn);
            fn(now);
          }
        }
        const stop = mount(false);
        const start = pixels();
        advance(1500);
        const moving = pixels();
        stop();
        // The next display joins at the same cue time with a different local clock.
        now = 9000;
        const join = mount(false);
        const late = pixels();
        join();
        const still = mount(true);
        still.setStrength(25);
        const low = difference(pixels());
        still.setStrength(100);
        const strong = pixels();
        const high = difference(strong);
        const reduced = pending.size === 0;
        still();
        // The effect creator uses a still, including when live playback moves.
        // Sample the actual canvas again after editing just one drawing.
        const layer = cue.recipe?.layers[0];
        function editedAlpha(patch) {
          const remove = mount(true, {
            ...cue,
            recipe: { ...cue.recipe, layers: [{ ...layer, ...patch }] },
          });
          const alpha = difference(pixels());
          remove();
          return alpha;
        }
        let sparse, opacityRatio, tintDifference;
        if (layer?.renderer === "particles") {
          const snow = layer.shape === "flake";
          sparse = editedAlpha({
            density: 1,
            speed: snow ? 50 : 100,
            drift: snow ? -100 : 100,
          });
          const tinted = mount(true, {
            ...cue,
            color: "#18bdb5",
            strength: 100,
          });
          tintDifference = difference(strong, pixels()) / high;
          tinted();
        } else if (layer?.renderer === "mist") {
          opacityRatio =
            editedAlpha({ opacity: 25 }) / editedAlpha({ opacity: 100 });
        }
        // A GPU reset can clear a detached sprite or fog texture while the
        // canvas visible on the TV is still perfectly usable.
        surfaces.clear();
        const playing = mount(false);
        const source = [...surfaces].find((surface) => !surface.isConnected);
        if (!source) throw Error("No offscreen drawing");
        source.dispatchEvent(new view.Event("contextlost"));
        advance(100);
        const recovered =
          !root.querySelector("canvas") &&
          !!root.querySelector("[data-effect] span span") &&
          pending.size === 0;
        playing();
        // Force the same decoder loss on every machine. The real playback
        // walkthrough measures drops but cannot require the GPU to stall.
        let pressure;
        if (layer?.shape === "flake") {
          frame.style.cssText = "width:960px;height:540px;border:0";
          root.style.cssText = "width:960px;height:540px;margin:0";
          const film = view.document.createElement("div");
          film.id = "film";
          const video = view.document.createElement("video");
          Object.defineProperty(video, "paused", { value: false });
          let dropped = 0;
          video.getVideoPlaybackQuality = () => ({
            totalVideoFrames: Math.floor((now * 30) / 1000),
            droppedVideoFrames: dropped,
          });
          film.append(video);
          root.append(film);
          const release = mount(false);
          const canvas = root.querySelector("canvas");
          advance(500);
          const full = canvas.width;
          dropped = 6;
          advance(500);
          const reduced = canvas.width;
          for (let i = 0; i < 12; i++) advance(500);
          pressure = {
            full,
            reduced,
            restored: canvas.width,
            sameCanvas: canvas === root.querySelector("canvas"),
          };
          release();
          film.remove();
        }
        const clean = !root.childElementCount && !pending.size;
        frame.remove();
        return {
          motion: difference(start, moving),
          drift: difference(moving, late),
          low,
          high,
          clean,
          reduced,
          sparse,
          opacityRatio,
          tintDifference,
          recovered,
          pressure,
          lowCoverage: low / ((strong.length / 4) * 255),
          highCoverage: high / ((strong.length / 4) * 255),
        };
      },
      { ...data, durationMs: 4000 },
    );
    assert.ok(result.motion > 0, id + " should animate");
    // Allow rounding differences between GPU and software canvas readbacks.
    assert.ok(result.drift < result.motion / 10, id + " should join in sync");
    assert.ok(
      result.high > result.low && result.low > 0,
      id + " should respond to strength even in reduced motion",
    );
    assert.ok(
      result.reduced,
      id + " should schedule no frames in reduced motion",
    );
    if (result.sparse !== undefined)
      assert.ok(result.sparse > 0, id + " should be visible at 1% density");
    if (result.tintDifference !== undefined)
      assert.ok(
        result.tintDifference > 0.5,
        id + " tints should not cover one another",
      );
    if (result.opacityRatio !== undefined)
      assert.ok(
        Math.abs(result.opacityRatio - 0.25) < 0.02,
        "Mist opacity should apply once to the combined banks",
      );
    if (id === "mist")
      assert.ok(
        result.lowCoverage < 0.3 && result.highCoverage > 0.65,
        "Fallback fog should stay low at 25% and fill the scene at 100%",
      );
    assert.ok(
      result.recovered,
      id + " should recover after losing a source texture",
    );
    if (id === "snowfall") {
      const { full, reduced, restored, sameCanvas } = result.pressure;
      assert.ok(full > 960, "Expected full resolution at 960px, got " + full);
      assert.ok(reduced > 0 && reduced < full, "drop load after frame loss");
      assert.equal(restored, full);
      assert.ok(sameCanvas, "recover without restarting the effect");
    }
    assert.ok(result.clean, id + " should remove its canvas and animation");
  }
}
