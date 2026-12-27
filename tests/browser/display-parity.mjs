// Required smoke check with a wire fixture also asserted by the Rust builder.
// Drive the receiver through pair and poll and the GM through the real watch.
import assert from "node:assert/strict";
import message from "../fixtures/display-output.json" with { type: "json" };
import { checkAtmosphere } from "./atmosphere.mjs";
import { launchScenes } from "./scene-harness.mjs";
import { checkPieces } from "./screen-pieces.mjs";
import { checkMotion } from "./scene-visuals.mjs";

const { browser, page, open, button, errors } = await launchScenes();
const panel = page.getByRole("dialog", { name: "Now playing" });
const screen = page.frameLocator('iframe[title="Test TV"]');
const monitor = panel.frameLocator("[data-screen-monitor] iframe");
async function expectMessage(frame) {
  await frame.locator("#display.message").waitFor();
  assert.equal(
    await frame.locator("#text").innerText(),
    "Three bells at dusk.",
  );
  assert.equal(await frame.locator("#title").isVisible(), false);
}
async function checkPixels(frame) {
  const img = frame.locator("#picture img").last();
  await img.waitFor();
  const result = await img.evaluate(async (node) => {
    await node.decode();
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.drawImage(node, 323, 165, 1, 1, 0, 0, 1, 1);
    return [
      node.naturalWidth,
      node.naturalHeight,
      ...ctx.getImageData(0, 0, 1, 1).data,
    ];
  });
  assert.deepEqual(result, [640, 360, 245, 153, 49, 255]);
}
try {
  await open(1280, "watch&count=2");
  await checkAtmosphere(page);
  await checkPieces(browser);
  await page.evaluate(async (data) => {
    await window.testReceiver(data);
    window.changeVisualSeat(2, {
      ...data,
      sceneId: null,
      presentationId: undefined,
    });
    await window.controller.poll();
  }, message);
  await expectMessage(screen);
  await page.waitForFunction(() => window.testReceipt === 4);
  await button("Now playing").click();
  await checkPixels(monitor);
  const view = panel.getByLabel("Viewing screen");
  await view.selectOption({ label: "Watching Screen 2" });
  await expectMessage(monitor);
  await button("Expand view", panel).click();
  await expectMessage(monitor);
  assert.equal(await panel.getByLabel("Live table tools").count(), 0);
  const instance = await panel.locator("iframe").elementHandle();
  await page.evaluate(async () => {
    window.changeVisualSeat(2, {
      revision: 5,
      display: "blank",
      text: undefined,
    });
    await window.controller.poll();
  });
  await monitor.locator("#display").waitFor({ state: "hidden" });
  assert.ok(
    await instance.evaluate((node) => node.isConnected),
    "A Show change must keep the same display",
  );
  await page.evaluate(async () => {
    window.changeVisualSeat(2, { pairingRevision: 99 });
    await window.controller.poll();
  });
  await panel.getByText(/connection changed/).waitFor();
  assert.equal(
    await panel.locator("iframe").count(),
    0,
    "A new pairing requires a fresh selection",
  );
  await view.selectOption({ label: "Watching Screen 1" });
  await checkPixels(monitor);
  await page.evaluate(async () => {
    const startMs = Math.floor(performance.now());
    window.changeVisualSeat(1, {
      visualOutput: {
        seq: 2,
        layers: [
          {
            seq: 1,
            startMs: Math.max(0, startMs - 500),
            cue: { kind: "rain", color: "#77ccff", durationMs: 5000 },
          },
          {
            seq: 2,
            startMs,
            endMs: startMs + 5000,
            cue: {
              kind: "title",
              placement: "middle",
              color: "#ffae48",
              text: "The tide turns",
              durationMs: 5000,
            },
          },
        ],
      },
    });
  });
  await monitor.getByText("The tide turns").waitFor();
  await checkMotion(monitor.locator('#visual [data-effect="rain"]'));
  await page.evaluate(() =>
    window.changeVisualSeat(1, { visualOutput: { seq: 3, layers: [] } }),
  );
  await monitor.getByText("The tide turns").waitFor({ state: "detached" });
  // Saturate one display. Every cue remains present, while shaders and
  // custom effect canvases share a bounded amount of rendering work.
  await page.evaluate(() => {
    const startMs = Math.floor(performance.now());
    const layers = Array.from({ length: 12 }, (_, i) => ({
      seq: 4 + i,
      startMs,
      cue: {
        color: "#c3ebff",
        durationMs: 5000,
        ...(i < 6
          ? { kind: "rain" }
          : {
              kind: "atmosphere",
              recipe: {
                version: 2,
                layers: [{ renderer: "vignette", opacity: 20 }],
              },
            }),
      },
    }));
    window.changeVisualSeat(1, { visualOutput: { seq: 15, layers } });
  });
  const visual = monitor.locator("#visual");
  await visual.locator(":scope > span").nth(11).waitFor({ state: "attached" });
  const budget = await visual.evaluate((root) => {
    const custom = Array.from(
      root.querySelectorAll('[data-effect="atmosphere"] canvas'),
    );
    return {
      rain: root.querySelectorAll('[data-effect="rain"]').length,
      shaders: root.querySelectorAll('[data-effect="rain"] canvas').length,
      canvases: custom.length,
      pixels: custom.reduce(
        (sum, canvas) => sum + canvas.width * canvas.height,
        0,
      ),
    };
  });
  assert.equal(budget.rain, 6);
  assert.ok(budget.shaders <= 4);
  assert.equal(budget.canvases, 6);
  assert.ok(budget.pixels > 0 && budget.pixels <= 800000);
  await button("Close", panel).click();
  await page.evaluate(async () => {
    window.closeReceiver();
    const png = await window.watchAsset(
      window.watchReads[0],
      new AbortController().signal,
    );
    const data = btoa(String.fromCharCode(...new Uint8Array(png)));
    window.previewFrame = { data, wholeBody: false, proof: "reviewed" };
    await window.testReceiver(
      { revision: 8, state: "present", frame: "picture" },
      "data:image/png;base64," + data,
      ["waves", "rain", "thunder"],
    );
  });
  await checkPixels(screen);
  // A static image or a simple animated placeholder can both pass a motion
  // check. Require all three sets of shader passes on a capable receiver.
  const supportsGL = await screen.locator("#visual").evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl");
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return !!gl;
  });
  for (const kind of ["waves", "rain", "thunder"]) {
    const layer = screen.locator('#visual [data-effect="' + kind + '"]');
    await layer.waitFor({ state: "attached" });
    if (supportsGL)
      await layer
        .locator("canvas[data-weather-renderer]")
        .waitFor({ state: "attached" });
    await checkMotion(layer);
  }
  await button("Preview for Screen 1").click();
  const rehearsal = page.frameLocator('iframe[title^="Public frame"]').first();
  await checkPixels(rehearsal);
  // Observe creation, since the 180 ms animation can finish between polls.
  await rehearsal.locator("#picture").evaluate((node) => {
    const animate = window.HTMLImageElement.prototype.animate;
    window.HTMLImageElement.prototype.animate = function (frames, options) {
      const run = animate.call(this, frames, options);
      node.dataset.fade = String(run.effect.getTiming().duration);
      return run;
    };
  });
  await page.getByLabel(/Fade in from black/).check();
  await rehearsal.locator('#picture[data-fade="180"]').waitFor();
  assert.ok(
    await page.evaluate(() =>
      window.actions.every((a) =>
        ["status", "readLive", "preview"].includes(a.action),
      ),
    ),
  );
  assert.deepEqual(errors, []);
  console.log(
    "TV, normal and expanded monitor, and private preview match known public output",
  );
} finally {
  await browser.close();
}
