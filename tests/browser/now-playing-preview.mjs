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
  await button("Expand view", panel).click();
  await button("Restore view", panel).waitFor();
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
  await button("Blank all screens", panel).waitFor();
  await page.evaluate(() => window.refreshPicture());
  await waitForOverlay(original);
  await page.keyboard.press("Escape");
  await button("Expand view", panel).waitFor();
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
  await button("Expand view", panel).tap();
  if (shots) await page.screenshot({ path: shots + "/video-phone.png" });
  await button("Restore view", panel).tap();
  await button("Close", panel).tap();
  console.log(
    "The shared display keeps muted decoders through redraws and uses an approved poster when video fails",
  );
  await checkPlayingLayers({ open, page, button, panel, shots });
  await checkRemoteMapDrag({ open, page, button, panel });
  await checkTransparentDrag({ open, page, button, panel });
  await checkDelayedMap({ open, page, button, panel });
  await checkBattleCamera({ open, page, button, panel });
}

async function checkBattleCamera({ open, page, button, panel }) {
  const query = "watch&playingControls&camera&items";
  const controls = panel.getByRole("region", { name: "Scene controls" });
  const monitor = panel.locator("[data-screen-monitor]");
  const local = monitor.frameLocator("iframe").locator("[data-local-map] img");
  const battle = button(/^Battle map · /, monitor);
  const camera = panel.getByRole("group", { name: "Battle map view" });
  const zoom = button("Zoom in", camera);
  const edits = () =>
    page.evaluate(() =>
      window.actions
        .filter((a) => ["editLive", "updateLive"].includes(a.action))
        .map((a) => [a.action, a.scene?.items.at(-1).view.zoom]),
    );

  await open(1280, query + "&smallGrid");
  await button("Now playing").click();
  await camera.getByText("1.3×").waitFor();
  await page.evaluate(() => {
    window.beforeLiveReceipt = () =>
      new Promise((resolve) => {
        window.rejectGrid = () => {
          delete window.beforeLiveReceipt;
          resolve();
        };
      });
  });
  await button("Zoom out", camera).click();
  await page.waitForFunction(() => !!window.rejectGrid);
  await local.waitFor();
  assert.ok(await button("Reveal", controls).isDisabled());
  // Even a valid camera queued behind the bad frame depends on its receipt.
  await zoom.click();
  await zoom.click();
  await camera.getByText("1.6×").waitFor();
  await page.evaluate(() => window.rejectGrid());
  await controls.getByText(/Enlarge the battle map frame/).waitFor();
  await local.waitFor({ state: "detached" });
  await camera.getByText("1.3×").waitFor();
  assert.ok(await button("Reveal", controls).isEnabled());
  assert.deepEqual(await edits(), [
    ["editLive", undefined],
    ["updateLive", 1],
  ]);

  // A fresh gesture gets a new proof and starts at the approved zoom.
  await zoom.click();
  await panel.locator('[data-revision="9"][data-paint="ready"]').waitFor();
  assert.deepEqual(await edits(), [
    ["editLive", undefined],
    ["updateLive", 1],
    ["editLive", undefined],
    ["updateLive", 1.25 ** 2],
  ]);

  await open(1280, query + "&oldControls");
  await button("Now playing").click();
  await panel.locator('[data-screen-monitor][data-paint="ready"]').waitFor();
  await battle.waitFor();
  assert.ok(await battle.isDisabled());
  assert.equal(await camera.count(), 0);
  await battle.hover();
  await page.mouse.wheel(0, -400);
  await battle.dblclick({ force: true });
  assert.deepEqual(await edits(), []);
  console.log(
    "A rejected battle zoom restores the TV camera and older hosts receive no gestures",
  );
}

// When opening outside Scenes, the queue and the map can both arrive
// after the mixer. Neither should move a control under the GM's pointer.
async function checkDelayedLayout(page, panel, button) {
  const layout = () =>
    Promise.all([
      panel.boundingBox(),
      button("Blank all screens", panel).boundingBox(),
      button("Expand view", panel).boundingBox(),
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
      await button("Blank all screens", panel).boundingBox(),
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
  const pan = 0.08;
  await page.mouse.move(x - box.width * pan, y, { steps: 5 });
  try {
    await page.waitForFunction(
      ({ source, pan }) => {
        const doc = document.querySelector(
          "[data-screen-monitor] iframe",
        ).contentDocument;
        const img = doc.querySelector("#picture img");
        if (!img?.complete || img.naturalWidth !== 640 || img.src === source)
          return false;
        // Each mouse step can produce a frame. Wait for the 15px marker
        // to reach the requested 8% pan while the button is still down.
        const center = 320 + 7 - Math.round(pan * img.naturalWidth);
        const c = document.createElement("canvas").getContext("2d");
        c.drawImage(img, center, 165, 1, 1, 0, 0, 1, 1);
        return c.getImageData(0, 0, 1, 1).data[3] === 255;
      },
      { source, pan },
    );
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

// Move a transparent, cropped map over live video while the first paint
// is still outstanding. Check the actual composite, not just DOM positions.
async function checkTransparentDrag({ open, page, button, panel }) {
  await open(
    1360,
    "watch&media&mix&film&monitorVideo&count=1&items&details&linkMap&fog&transparentMap",
  );
  await loadClip(page);
  await page.evaluate(() => {
    const watch = window.watchScreen;
    window.watchScreen = async (...args) => {
      const reply = await watch(...args);
      // This receiver does not advertise effect support or motion hints.
      if (reply.output.revision > 8) reply.output.cameraOnly = true;
      return reply;
    };
    window.beforeLiveReceipt = async ({ target }) => {
      if (window.acceptDrag) return;
      window.changeVisualSeat(target, { display: "sending" });
      await new Promise((resolve) => (window.acceptDrag = resolve));
      window.changeVisualSeat(target, { display: "showing" });
    };
  });
  await button("Now playing").click();
  await button("Expand view", panel).click();
  const monitor = panel.locator("[data-screen-monitor]");
  const frame = monitor.frameLocator("iframe");
  const map = button("Map · Harbour town", monitor);
  await map.locator('[data-map-mark="pin:0"]').first().waitFor();
  await frame.locator("#picture").evaluate((picture) => {
    // Mark the old flattened foreground so even a narrow ghost is obvious.
    picture.style.background = "#ff00ff";
    window.movies = [...document.querySelectorAll("video")];
  });
  const box = await map.boundingBox();
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  try {
    await page.mouse.move(x + 16, y);
    const local = frame.locator("[data-local-map] img");
    await local.waitFor();
    await panel.locator('[data-screen-monitor][data-revision="9"]').waitFor();
    const start = await local.boundingBox();
    await page.mouse.move(x + box.width * 0.3, y, { steps: 6 });
    const end = await local.boundingBox();
    assert.ok(
      Math.abs(end.x - start.x - (box.width * 0.3 - 16)) < 1,
      "Map follows the drag before the TV confirms",
    );
    const png = await map.screenshot();
    const pixels = await page.evaluate(async (data) => {
      const img = new Image();
      img.src = "data:image/png;base64," + data;
      await img.decode();
      const ctx = document.createElement("canvas").getContext("2d");
      return [0.08, 0.55].map((fraction) => {
        ctx.drawImage(
          img,
          Math.floor(img.width * fraction),
          Math.floor(img.height * 0.5),
          1,
          1,
          0,
          0,
          1,
          1,
        );
        return [...ctx.getImageData(0, 0, 1, 1).data];
      });
    }, png.toString("base64"));
    const [[r, g, b], [mapRed, mapGreen, mapBlue]] = pixels;
    assert.ok(
      !(r > 230 && g < 20 && b > 230) && Math.max(r, g, b) > 90,
      "Gap should show video, not the old map or a dark matte: " + pixels,
    );
    assert.ok(
      Math.max(mapRed, mapGreen, mapBlue) < 90,
      "The map itself should still cover the video: " + pixels,
    );
    assert.ok(
      await frame
        .locator("#picture")
        .evaluate(
          () =>
            window.movies.length === 2 &&
            window.movies.every((v) => v.isConnected && !v.paused),
        ),
    );
  } finally {
    await page.mouse.up();
  }
  try {
    const local = frame.locator("[data-local-map] img");
    const baseline = await local.evaluate(
      (img) => img.getBoundingClientRect().width,
    );
    const expectZoom = (factor) =>
      page.waitForFunction((width) => {
        const image = document
          .querySelector("[data-screen-monitor] iframe")
          .contentDocument.querySelector("[data-local-map] img");
        return (
          image && Math.abs(image.getBoundingClientRect().width - width) < 1
        );
      }, baseline * factor);
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, -400);
    await expectZoom(2);
    await page.mouse.wheel(0, 400);
    await expectZoom(1);
    await button("Zoom in", panel).click();
    await expectZoom(1.25);
    await button("Zoom out", panel).click();
    await expectZoom(1);
    assert.equal(
      await page.evaluate(
        () => window.actions.filter((a) => a.action === "updateLive").length,
      ),
      1,
    );
  } finally {
    await page.evaluate(() => window.acceptDrag?.());
  }
  await frame.locator("[data-local-map]").waitFor({ state: "detached" });
  assert.equal(
    await frame
      .locator("#picture")
      .evaluate((p) => getComputedStyle(p).clipPath),
    "none",
  );
  await button("Close", panel).click();
  console.log(
    "Transparent map follows pan, wheel and zoom controls over video before the TV confirms",
  );
}

// The monitor can see a camera frame before its TV receipt, or catch up
// after the receipt. An annotated map has no motion hint in either order.
async function checkDelayedMap({ open, page, button, panel }) {
  await open(1360, "watch&liveMap&details&count=1");
  await page.evaluate(() => {
    window.holdReceipt = true;
    window.beforeLiveReceipt = async ({ target }) => {
      if (!window.holdReceipt) return;
      window.holdReceipt = false;
      window.changeVisualSeat(target, { display: "sending" });
      await new Promise((resolve) => (window.confirmMap = resolve));
      window.changeVisualSeat(target, { display: "showing" });
    };
    const watch = window.watchScreen;
    window.watchScreen = async (...args) => {
      const reply = await watch(...args);
      if (reply.output.revision > 8) reply.output.keepVisuals = true;
      if (!reply.confirmed && !window.firstWatch)
        await new Promise((resolve) => (window.firstWatch = resolve));
      if (reply.output.revision === 10 && !window.lastWatch)
        await new Promise((resolve) => (window.lastWatch = resolve));
      return reply;
    };
    const read = window.watchAsset;
    window.watchAsset = async (...args) => {
      if (args[0].frame && args[0].revision === 10)
        await new Promise((resolve) => (window.finishPaint = resolve));
      return read(...args);
    };
  });
  await button("Now playing").click();
  const monitor = panel.locator("[data-screen-monitor]");
  const map = button("Map · The coast", monitor);
  const frame = monitor.frameLocator("iframe");
  const local = frame.locator("[data-local-map] img");
  const ready = (revision) =>
    panel
      .locator(`[data-revision="${revision}"][data-paint="ready"]`)
      .waitFor();
  await map.locator('[data-map-mark="pin:0"]').first().waitFor();
  await map.evaluate((button) => {
    const monitor = button.closest("[data-screen-monitor]");
    const iframe = monitor.querySelector("iframe");
    button.addEventListener(
      "pointerdown",
      (event) => {
        window.panPointer = event.pointerId;
      },
      { once: true },
    );
    const visible = (node) =>
      node.checkVisibility({ visibilityProperty: true, opacityProperty: true });
    let frame, problem;
    function check() {
      const images = iframe.contentDocument.querySelectorAll(
        "#picture img, #picture canvas, [data-local-map] img",
      );
      if (!button.isConnected || button.disabled) problem = "Map interrupted";
      else if (
        /Waiting for Screen|Refreshing picture/.test(monitor.textContent)
      )
        problem = monitor.textContent;
      else if (!visible(iframe) || ![...images].some(visible))
        problem = "Blank monitor";
      if (!problem) frame = requestAnimationFrame(check);
    }
    check();
    window.stopCheckingMap = () => {
      cancelAnimationFrame(frame);
      return problem;
    };
  });
  const box = await map.boundingBox();
  const move = (fraction) =>
    page.mouse.move(box.x + box.width * fraction, box.y + box.height / 2);
  await move(0.5);
  await page.mouse.down();
  try {
    await move(0.45);
    await page.waitForFunction(() => !!window.firstWatch);
    await local.waitFor();
    // The page metadata is square, but this approved image is 2:1. Check
    // the grabbed point in parent CSS pixels, synchronously in the input
    // event, including tiny reverse movements and vertical travel.
    const errors = await map.evaluate((button) => {
      const iframe = document.querySelector("[data-screen-monitor] iframe");
      const image = iframe.contentDocument.querySelector(
        "[data-local-map] img",
      );
      const scale =
        iframe.getBoundingClientRect().width / iframe.contentWindow.innerWidth;
      const box = button.getBoundingClientRect();
      const start = image.getBoundingClientRect();
      return [
        [-1, 0],
        [-17, 8],
        [-4, -3],
        [0, 0],
      ].map(([dx, dy]) => {
        button.dispatchEvent(
          new PointerEvent("pointermove", {
            bubbles: true,
            pointerId: window.panPointer,
            isPrimary: true,
            pointerType: "mouse",
            buttons: 1,
            clientX: box.left + box.width * 0.45 + dx,
            clientY: box.top + box.height / 2 + dy,
          }),
        );
        const now = image.getBoundingClientRect();
        return Math.hypot(
          (now.x - start.x) * scale - dx,
          (now.y - start.y) * scale - dy,
        );
      });
    });
    assert.ok(
      errors.every((n) => n < 0.5),
      "Map drift in CSS pixels: " + errors,
    );
    const start = await local.evaluate((img) => img.getBoundingClientRect().x);
    await move(0.4);
    await page.waitForFunction((x) => {
      const image = document
        .querySelector("[data-screen-monitor] iframe")
        .contentDocument.querySelector("[data-local-map] img");
      return image?.naturalWidth && image.getBoundingClientRect().x < x;
    }, start);
    assert.equal(await monitor.getAttribute("data-revision"), "8");
    await page.evaluate(() => window.firstWatch());
    await ready(9);
    await move(0.3);
  } finally {
    await page.mouse.up();
  }
  // New gestures still belong to the same map while the first receipt is
  // pending. The controller must coalesce them into one final camera.
  const zoom = button("Zoom in", panel);
  await zoom.click();
  await zoom.click();
  assert.equal(
    await page.evaluate(
      () => window.actions.filter((a) => a.action === "updateLive").length,
    ),
    1,
  );
  await page.evaluate(() => window.confirmMap());
  await page.waitForFunction(() => !!window.lastWatch);
  assert.equal(await monitor.getAttribute("data-revision"), "9");
  assert.ok(await local.isVisible());
  await page.evaluate(() => window.lastWatch());
  await page.waitForFunction(() => !!window.finishPaint);
  assert.ok(await local.isVisible());
  await page.evaluate(() => window.finishPaint());
  await ready(10);
  await local.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.stopCheckingMap()), undefined);
  const moves = await page.evaluate(() =>
    window.actions.filter((a) => a.action === "updateLive"),
  );
  assert.equal(moves.length, 2);
  assert.equal(moves[1].proof, "next-9");
  assert.equal(moves[1].scene.items[0].view.zoom, 1.25 ** 2);
  assert.ok(moves[1].scene.items[0].view.center[0] > 0.65);

  // The local camera must still disappear on a real loss of the watch.
  await page.evaluate(() => (window.holdReceipt = true));
  await zoom.click();
  await local.waitFor();
  await page.evaluate(() => (window.watchError = true));
  await monitor.getByText("Live picture unavailable").waitFor();
  await local.waitFor({ state: "hidden" });
  await frame.locator("#picture img").waitFor({ state: "detached" });
  await page.evaluate(() => window.confirmMap());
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
  await button("Expand view", panel).click();
  await button("Restore view", panel).waitFor();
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
  await button("Restore view", panel).click();
  await button("Close", panel).click();
  console.log(
    "The live frame retains approved fog, overlaid controls, video and independent cameras",
  );
}
