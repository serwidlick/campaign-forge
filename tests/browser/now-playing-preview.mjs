import assert from "node:assert/strict";

import { readFileSync } from "node:fs";

// Synthetic VP8 fixture, 24 alternating amber and blue frames at 20 fps.
// Split at the first cluster to exercise the shared MediaSource reader
// without requiring an encoder or a MediaRecorder in the test environment.
const clip = readFileSync(new URL("../fixtures/monitor.webm", import.meta.url));
const cluster = clip.indexOf(Buffer.from([0x1f, 0x43, 0xb6, 0x75]));
assert.ok(cluster > 0);
function loadClip(page) {
  return page.evaluate(
    (parts) => {
      window.previewSegments = parts.map(
        (part) => Uint8Array.from(part).buffer,
      );
    },
    [[...clip.subarray(0, cluster)], [...clip.subarray(cluster)]],
  );
}

export async function checkNowPlayingPreview({ open, page, button }) {
  const shots = process.env.CF_NOW_PLAYING_SHOTS;
  const panel = page.getByRole("dialog", { name: "Now playing" });
  await checkDelayedLayout(page, panel, button);
  const frame = panel.frameLocator("[data-screen-monitor] iframe");
  const layer = frame.locator("#picture img").last();
  const movies = frame.locator("video");
  const waitForOverlay = (previous) =>
    page.waitForFunction((src) => {
      const img = document
        .querySelector("dialog [data-screen-monitor] iframe")
        ?.contentDocument.querySelector("#picture img:last-child");
      return img?.complete && img.naturalWidth === 640 && img.src !== src;
    }, previous);
  await open(1360, "watch&media&mix&film&monitorVideo&count=1");
  await loadClip(page);
  await button("Now playing").click();
  await movies.nth(1).waitFor();
  await movies.evaluateAll((nodes) => {
    window.parent.previewMovies = nodes;
  });
  await page.waitForFunction(() =>
    window.previewMovies.every(
      (v) => !v.paused && v.currentTime > 0.08 && v.videoWidth > 0,
    ),
  );
  assert.deepEqual(
    await movies.evaluateAll((nodes) =>
      nodes.map((v) => [v.muted, getComputedStyle(v).objectFit]),
    ),
    [
      [true, "cover"],
      [true, "contain"],
    ],
  );
  await waitForOverlay();
  const original = await layer.getAttribute("src");
  // Child-frame DOM coordinates are in TV pixels. Compare the scaled
  // footprint on the GM's screen, including the iframe's transform.
  const movieBox = (movie) =>
    movie.evaluate((v) => {
      const f = window.frameElement.getBoundingClientRect();
      const b = v.getBoundingClientRect();
      const scale = f.width / window.innerWidth;
      return {
        width: b.width * scale,
        height: b.height * scale,
        x: f.x + b.x * scale,
        y: f.y + b.y * scale,
      };
    });
  const small = await movieBox(movies.first());
  const inset = await movieBox(movies.nth(1));
  assert.ok(
    Math.abs(inset.width / small.width - 0.3) < 0.01,
    JSON.stringify({ inset, small }),
  );
  await button("Expand preview", panel).click();
  await button("Restore preview", panel).waitFor();
  await page.waitForFunction(
    (w) =>
      document
        .querySelector("[data-screen-monitor] iframe")
        .getBoundingClientRect().width >
      w + 100,
    small.width,
  );
  if (shots) await page.screenshot({ path: shots + "/video-expanded.png" });
  assert.ok((await movieBox(movies.first())).width > small.width + 100);
  await button("Blank all", panel).waitFor();
  await page.evaluate(() => window.refreshPicture());
  await waitForOverlay(original);
  await page.keyboard.press("Escape");
  await button("Expand preview", panel).waitFor();
  assert.ok(
    await page.evaluate(
      () =>
        window.previewMovies.every((v) => v.isConnected && !v.paused) &&
        window.actions.every((a) => ["status", "readLive"].includes(a.action)),
    ),
    "Expanding, repainting and restoring keep the same decoders and send no controls",
  );
  await button("Pause scene", panel).click();
  await page.waitForFunction(() =>
    window.previewMovies.every((v) => v.isConnected && v.paused),
  );
  // A seek at the table must move an already paused preview without
  // resuming it, changing speakers or opening a second set of players.
  await page.evaluate(() => {
    const { playback } = window.controller.state.getState().status.screens[0];
    window.monitorClock.positionMs = 450;
    window.changeVisualSeat(1, {
      playback: {
        ...playback,
        seq: playback.seq + 1,
      },
    });
    return window.controller.poll();
  });
  await page.waitForFunction(() =>
    window.previewMovies.every(
      (v) =>
        v.isConnected &&
        v.paused &&
        !v.seeking &&
        Math.abs(v.currentTime - 0.45) < 0.04,
    ),
  );
  await button("Play scene", panel).click();
  await page.waitForFunction(() =>
    window.previewMovies.every((v) => v.isConnected && !v.paused),
  );
  // A lost watch must drop its image and invalidate late decodes. It may
  // reconnect to a fresh snapshot, without reviving retired players.
  await page.evaluate(() => {
    window.watchError = true;
  });
  await panel.getByText(/Live picture unavailable/).waitFor();
  await layer.waitFor({ state: "detached" });
  await page.waitForFunction(() =>
    window.previewMovies.every((v) => !v.isConnected && v.paused),
  );
  await page.evaluate(() => {
    window.watchError = false;
  });
  await waitForOverlay();
  await movies.nth(1).waitFor();
  await panel.locator('[data-paint="ready"]').waitFor();
  assert.deepEqual(await movieBox(movies.first()), small);
  await movies.evaluateAll((nodes) => {
    window.parent.previewMovies = nodes;
  });
  await button("Close", panel).click();
  await page.waitForFunction(() =>
    window.previewMovies.every((v) => !v.isConnected && v.paused),
  );

  // Withhold the video segments. A remote GM must see the approved
  // poster beneath the live foreground once the decoder reports failure.
  await open(390, "mix&film&monitorVideo&count=1");
  await button("Now playing").tap();
  await panel.getByText(/Live video unavailable/).waitFor();
  const still = frame.locator("#picture img");
  await still.nth(1).waitFor();
  assert.deepEqual(
    await still.evaluateAll(async (images) => {
      await Promise.all(images.map((img) => img.decode()));
      return images.map((img) => img.naturalWidth);
    }),
    [320, 640],
  );
  assert.ok(await page.evaluate(() => window.watchReads.some((r) => r.poster)));
  assert.equal(await movies.count(), 0);
  await button("Expand preview", panel).tap();
  if (shots) await page.screenshot({ path: shots + "/video-phone.png" });
  await button("Restore preview", panel).tap();
  await button("Close", panel).tap();
  console.log(
    "The shared display keeps muted decoders through redraws and uses an approved poster when video fails",
  );
  await checkPlayingLayers({ open, page, button, panel, shots });
  await checkRemoteMapDrag({ open, page, button, panel });
}

// When opening outside Scenes, the queue and the map can both arrive
// after the mixer. Neither should move a control under the GM's pointer.
async function checkDelayedLayout(page, panel, button) {
  const layout = () =>
    Promise.all([
      panel.boundingBox(),
      button("Blank all", panel).boundingBox(),
      button("Expand preview", panel).boundingBox(),
      panel.getByRole("group", { name: "Scene volumes" }).boundingBox(),
    ]);
  for (const width of [1280, 850, 360]) {
    await page.setViewportSize({ width, height: 820 });
    await page.goto(
      "http://127.0.0.1/?media&mix&watch&audioGroups&liveMap&closed",
    );
    await button("Now playing").waitFor();
    await page.evaluate(async () => {
      await window.setPlaying("road");
      const project = window.project;
      window.project = async (input) => {
        if (input.action === "list")
          await new Promise((resolve) => {
            window.finishList = resolve;
          });
        return project(input);
      };
      const read = window.controller.live;
      window.controller.live = async (...args) => {
        await new Promise((resolve) => {
          window.finishRead = resolve;
        });
        return read(...args);
      };
    });
    await button("Now playing").click();
    await page.waitForFunction(
      () => !!window.finishList && !!window.finishRead,
    );
    const initial = await layout();
    await page.evaluate(() => window.finishList());
    await button("Show next · Last ferry", panel).waitFor();
    assert.deepEqual(await layout(), initial, "Loading the queue at " + width);
    await page.evaluate(() => window.finishRead());
    await button("Zoom in", panel).waitFor();
    assert.deepEqual(await layout(), initial, "Loading a map at " + width);
    await page.evaluate(async () => {
      for (const id of [1, 2])
        window.changeVisualSeat(id, { playback: undefined });
      await window.controller.poll();
    });
    await panel.getByText("This scene has no audio or video to mix.").waitFor();
    assert.ok(await button("Stop all audio", panel).isDisabled());
    assert.deepEqual(await panel.boundingBox(), initial[0]);
    assert.deepEqual(
      await button("Blank all", panel).boundingBox(),
      initial[1],
    );
  }
}

async function checkRemoteMapDrag({ open, page, button, panel }) {
  await open(
    1360,
    "watch&mix&film&monitorVideo&count=1&items&details&linkMap&fog",
  );
  await loadClip(page);
  await button("Now playing").click();
  const monitor = panel.locator("[data-screen-monitor]");
  const town = button("Map · Harbour town", monitor);
  const image = monitor.frameLocator("iframe").locator("#picture img");
  await monitor.locator('[data-map-mark="pin:0"]').first().waitFor();
  const box = await town.boundingBox();
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  const source = await image.getAttribute("src");
  const pixel = () =>
    image.evaluate((img) => {
      const c = document.createElement("canvas").getContext("2d");
      c.drawImage(img, 323, 165, 1, 1, 0, 0, 1, 1);
      return [...c.getImageData(0, 0, 1, 1).data];
    });
  assert.deepEqual(await pixel(), [245, 153, 49, 255]);
  await page.mouse.move(x, y);
  const start = Date.now();
  await page.mouse.down();
  await page.mouse.move(x - box.width * 0.08, y, { steps: 5 });
  try {
    await page.waitForFunction((source) => {
      const doc = document.querySelector(
        "[data-screen-monitor] iframe",
      ).contentDocument;
      const img = doc.querySelector("#picture img");
      return img?.complete && img.naturalWidth === 640 && img.src !== source;
    }, source);
    assert.equal(
      (await pixel())[3],
      0,
      "The approved map moves before release",
    );
    assert.equal(
      await monitor.frameLocator("iframe").locator("video").count(),
      2,
    );
  } finally {
    await page.mouse.up();
  }
  console.log(
    "Joined GM map changed over video during the first drag in",
    Date.now() - start,
    "ms",
  );
  await button("Close", panel).click();
}

// The saved draft is just text. The host's live copy has two maps, a
// public turn board and moving video behind them, all on the same canvas.
async function checkPlayingLayers({ open, page, button, panel, shots }) {
  await open(
    1360,
    "watch&media&mix&film&monitorVideo&count=1&items&details&linkMap&fog",
  );
  await loadClip(page);
  // Open a scene that was paused before Now playing mounted. It should
  // show the paused frame behind the map even before the GM resumes it.
  await page.evaluate(() => {
    const { playback } = window.controller.state.getState().status.screens[0];
    window.monitorClock.positionMs = 450;
    window.changeVisualSeat(1, {
      playback: {
        ...playback,
        seq: playback.seq + 1,
        paused: true,
      },
    });
    return window.controller.poll();
  });
  await button("Now playing").click();
  const canvas = panel.locator("[data-playing-canvas]");
  const town = button("Map · Harbour town", canvas);
  const coast = button("Map · The coast", canvas);
  const monitor = panel.locator("[data-screen-monitor]");
  const frame = monitor.frameLocator("iframe");
  const image = frame.locator("#picture img");
  await town.locator('[data-map-mark="pin:0"]').first().waitFor();
  await coast.waitFor();
  await frame.locator("video").nth(1).waitFor();
  await monitor.evaluate((node) => {
    window.sharedCanvas = node;
    window.previewMovies = [
      ...node.querySelector("iframe").contentDocument.querySelectorAll("video"),
    ];
  });
  await page.waitForFunction(() =>
    window.previewMovies.every(
      (v) =>
        v.muted &&
        v.paused &&
        v.readyState >= 2 &&
        !v.seeking &&
        Math.abs(v.currentTime - 0.45) < 0.04,
    ),
  );
  const checkCanvas = async (paused) => {
    assert.ok(
      await monitor.evaluate((node, paused) => {
        const doc = node.querySelector("iframe").contentDocument;
        const img = doc.querySelector("#picture img");
        return (
          node === window.sharedCanvas &&
          img?.naturalWidth === 640 &&
          !doc.getElementById("picture").hidden &&
          !node.querySelector("img,video") &&
          window.previewMovies.every(
            (v) =>
              v.isConnected && v.ownerDocument === doc && v.paused === paused,
          )
        );
      }, paused),
      "One approved foreground over the same decoders with no duplicate editor art",
    );
  };
  await checkCanvas(true);
  assert.doesNotMatch(
    await canvas.textContent(),
    /Secret identity|Hidden ambush|GM plans|Old road|Hidden clue|FOREST|Harbour town|The coast/,
  );
  assert.deepEqual(
    await town
      .locator("[data-map-mark]")
      .evaluateAll((marks) =>
        [...new Set(marks.map((m) => m.dataset.mapMark))].sort(),
      ),
    ["pin:0", "route:0"],
  );
  assert.deepEqual(
    await image.evaluate(async (img) => {
      await img.decode();
      const ctx = document.createElement("canvas").getContext("2d");
      ctx.drawImage(img, 492, 244, 1, 1, 0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    }),
    [16, 18, 24, 255],
    "Only the approved fog mask is visible",
  );
  assert.deepEqual(await page.evaluate(() => window.assetReads), []);
  const original = await canvas.boundingBox();
  if (shots) await page.screenshot({ path: shots + "/mixed-playing.png" });
  await button("Play scene", panel).click();
  await page.waitForFunction(() =>
    window.previewMovies.every((v) => !v.paused),
  );

  // Pan the lower map on the first gesture, without selecting it first.
  // A resumed decoder can be playing before the new frame is confirmed.
  // A live gesture is deliberately disabled until that confirmation.
  await panel.locator('[data-screen-monitor][data-paint="ready"]').waitFor();
  const box = await town.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - box.width * 0.08, y, { steps: 4 });
  await page.mouse.up();
  await page.waitForFunction(
    () =>
      window.actions.some(
        (a) =>
          a.action === "updateLive" && a.scene.items[0].view?.center[0] > 0.5,
      ) && !window.controller.state.getState().busy,
  );
  await button("Expand preview", panel).click();
  await button("Restore preview", panel).waitFor();
  await page.waitForFunction(
    (w) =>
      document.querySelector("[data-playing-canvas]")?.getBoundingClientRect()
        .width >
      w + 100,
    original.width,
  );
  assert.ok((await canvas.boundingBox()).width > original.width + 100);
  await checkCanvas(false);
  if (shots) await page.screenshot({ path: shots + "/mixed-expanded.png" });
  await town.dblclick();
  await page.waitForFunction(
    () =>
      window.actions.some(
        (a) => a.action === "updateLive" && a.scene.items[0].view?.zoom > 1,
      ) && !window.controller.state.getState().busy,
  );
  const { edits, moves, before } = await page.evaluate(() => ({
    edits: window.actions
      .filter((a) => a.action === "editLive")
      .map((a) => a.target),
    moves: window.actions.filter((a) => a.action === "updateLive"),
    before: window.mixedScene,
  }));
  assert.deepEqual(edits, [1]);
  assert.equal(moves[0].proof, "live");
  for (const { scene, target } of moves) {
    assert.equal(target, 1);
    const [{ view, ...townLayer }, ...rest] = scene.items;
    assert.ok(view.center[0] > 0.5);
    assert.deepEqual(
      [townLayer, ...rest],
      before.items,
      "Only the town camera changes",
    );
    assert.deepEqual(scene.tracks, before.tracks);
  }
  await button("Restore preview", panel).click();
  await button("Close", panel).click();
  console.log(
    "The live frame retains approved fog, overlaid controls, video and independent cameras",
  );
}
