import assert from "node:assert/strict";

// Give the actual browser decoder a seekable, moving clip without an external
// file, FFmpeg installation or network access. Both cuts use this recording.
async function recordClip() {
  const art = document.createElement("canvas");
  art.width = 96;
  art.height = 54;
  document.body.appendChild(art);
  const ctx = art.getContext("2d");
  const stream = art.captureStream(0);
  const recorder = new MediaRecorder(stream, {
    mimeType: "video/webm;codecs=vp8",
  });
  const chunks = [];
  recorder.ondataavailable = (event) => chunks.push(event.data);
  const done = new Promise((resolve) => (recorder.onstop = resolve));
  recorder.start();
  for (let i = 0; i < 24; i++) {
    ctx.fillStyle = i % 2 ? "#84b3d0" : "#f8a340";
    ctx.fillRect(0, 0, art.width, art.height);
    stream.getVideoTracks()[0].requestFrame();
    await new Promise(requestAnimationFrame);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  recorder.stop();
  stream.getTracks().forEach((track) => track.stop());
  await done;
  art.remove();
  const url = URL.createObjectURL(
    new Blob(chunks, { type: recorder.mimeType }),
  );
  window.mediaUrl = (path, scheme) => {
    if (
      scheme !== "sceneclip" ||
      !/^fixture\.one\.(film|inset)\.approved\.video$/.test(path)
    )
      throw Error("The preview must use the approved video cut");
    return url;
  };
}

export async function checkNowPlayingPreview({ open, page, button }) {
  const shots = process.env.CF_NOW_PLAYING_SHOTS;
  const panel = page.getByRole("dialog", { name: "Now playing" });
  await checkDelayedLayout(page, panel, button);
  const layer = panel.locator('img[data-source="live"]');
  const movies = panel.locator("video");
  const waitForOverlay = (previous) =>
    page.waitForFunction((src) => {
      const img = document.querySelector('dialog img[data-source="live"]');
      return img?.complete && img.naturalWidth === 160 && img.src !== src;
    }, previous);
  await open(1360, "media&mix&film&videoPreview&count=1");
  await page.evaluate(recordClip);
  await button("Now playing").click();
  await movies.nth(1).waitFor();
  await movies.evaluateAll((nodes) => {
    window.previewMovies = nodes;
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
  const small = await movies.first().boundingBox();
  const inset = await movies.nth(1).boundingBox();
  assert.ok(Math.abs(inset.width / small.width - 0.3) < 0.01);
  await button("Expand preview", panel).click();
  await button("Restore preview", panel).waitFor();
  if (shots) await page.screenshot({ path: shots + "/video-expanded.png" });
  assert.ok((await movies.first().boundingBox()).width > small.width + 100);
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
    window.changeVisualSeat(1, {
      playback: {
        ...playback,
        seq: playback.seq + 1,
        videoPreview: { ...playback.videoPreview, positionMs: 450 },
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
  await page.evaluate(() => {
    window.failReadLive = true;
    return window.refreshPicture();
  });
  await panel.getByText(/Preview out of date/).waitFor();
  assert.deepEqual(
    await movies.first().boundingBox(),
    small,
    "A stale preview keeps the video dimensions",
  );
  assert.ok(
    await page.evaluate(() => window.previewMovies.every((v) => v.isConnected)),
  );
  await page.evaluate(() => {
    window.failReadLive = false;
    return window.refreshPicture();
  });
  await panel.getByText(/Preview out of date/).waitFor({ state: "detached" });
  assert.deepEqual(await movies.first().boundingBox(), small);
  await button("Close", panel).click();
  await page.waitForFunction(() =>
    window.previewMovies.every((v) => !v.isConnected && v.paused),
  );

  // A remote GM sees the approved video background underneath the overlay.
  await open(390, "mix&film&videoPreview&count=1");
  await button("Now playing").tap();
  await layer.waitFor();
  assert.equal(
    await panel.locator("[data-video-poster]").evaluate(async (img) => {
      await img.decode();
      return img.naturalWidth;
    }),
    320,
  );
  assert.equal(await movies.count(), 0);
  await button("Expand preview", panel).tap();
  if (shots) await page.screenshot({ path: shots + "/video-phone.png" });
  await button("Restore preview", panel).tap();
  await button("Close", panel).tap();
  console.log(
    "Now playing keeps muted videos in place through resizing and redraws and shows the approved still remotely",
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
    await page.goto("http://127.0.0.1/?media&mix&audioGroups&liveMap&closed");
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
      const read = window.controller.readPicture;
      window.controller.readPicture = async (...args) => {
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
  await open(1360, "mix&film&videoPreview&count=1&items&details&linkMap&fog");
  await button("Now playing").click();
  const canvas = panel.locator("[data-playing-canvas]");
  const town = button("Map · Harbour town", canvas);
  const map = town.locator("img").first();
  const poster = canvas.locator("[data-video-poster]");
  await poster.waitFor();
  await map.waitFor();
  const box = await town.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const before = await map.evaluate((el) => el.style.transform);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - box.width * 0.08, y, { steps: 5 });
  try {
    // Check before pointer-up, while refreshes of the host frame are paused.
    await page.waitForFunction(
      ({ image, before }) =>
        image.style.transform !== before &&
        getComputedStyle(image.closest("[data-playing-layer]")).opacity === "1",
      { image: await map.elementHandle(), before },
    );
    assert.equal(
      await poster.evaluate((el) => getComputedStyle(el).opacity),
      "1",
    );
    assert.equal(await canvas.locator("video").count(), 0);
  } finally {
    await page.mouse.up();
  }
  await button("Close", panel).click();
  console.log("Remote GMs see the map move during a drag over a video still");
}

// The saved draft is just text. The host's live copy has two maps, a
// public turn board and moving video behind them, all on the same canvas.
async function checkPlayingLayers({ open, page, button, panel, shots }) {
  await open(
    1360,
    "media&mix&film&videoPreview&count=1&items&details&linkMap&fog",
  );
  await page.evaluate(recordClip);
  // Open a scene that was paused before Now playing mounted. It should
  // show the paused frame behind the map even before the GM resumes it.
  await page.evaluate(() => {
    const { playback } = window.controller.state.getState().status.screens[0];
    window.changeVisualSeat(1, {
      playback: {
        ...playback,
        seq: playback.seq + 1,
        paused: true,
        videoPreview: { ...playback.videoPreview, positionMs: 450 },
      },
    });
    return window.controller.poll();
  });
  await button("Now playing").click();
  const canvas = panel.locator("[data-playing-canvas]");
  const town = button("Map · Harbour town", canvas);
  const coast = button("Map · The coast", canvas);
  const board = canvas.locator("svg").filter({ hasText: "TURN ORDER" });
  await board.getByText("Masked rider", { exact: true }).waitFor();
  await town.locator('[data-map-mark="pin:0"]').first().waitFor();
  await coast.locator("img").waitFor();
  await canvas.locator("video").nth(1).waitFor();
  await canvas.evaluate((node) => {
    window.sharedCanvas = node;
    window.previewMovies = [...node.querySelectorAll("video")];
  });
  await page.waitForFunction(
    () =>
      window.previewMovies.every(
        (v) =>
          v.muted &&
          v.paused &&
          v.readyState >= 2 &&
          !v.seeking &&
          Math.abs(v.currentTime - 0.45) < 0.04,
      ) && !window.sharedCanvas.querySelector("[data-layer-pending]"),
  );
  const checkCanvas = async (paused) => {
    assert.ok(
      await canvas.evaluate((node, paused) => {
        const layers = [...node.querySelectorAll("[data-playing-layer]")];
        return (
          node === window.sharedCanvas &&
          layers.length === 3 &&
          layers.every((el) => getComputedStyle(el).opacity === "1") &&
          window.previewMovies.every(
            (v) =>
              node.contains(v) &&
              v.paused === paused &&
              v.compareDocumentPosition(layers[0]) &
                Node.DOCUMENT_POSITION_FOLLOWING,
          ) &&
          getComputedStyle(node.querySelector('img[data-source="live"]'))
            .opacity === "0"
        );
      }, paused),
      "The editor layers stay above the original video without a duplicate still",
    );
  };
  await checkCanvas(true);
  assert.match(await board.textContent(), /NOWMasked rider/);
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
    await coast.locator("img").evaluate(async (img) => {
      await img.decode();
      const ctx = document.createElement("canvas").getContext("2d");
      ctx.drawImage(img, 375, 125, 1, 1, 0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    }),
    [16, 18, 24, 255],
    "Only the host's fog mask is visible",
  );
  assert.deepEqual(await page.evaluate(() => window.assetReads), []);
  const original = await canvas.boundingBox();
  if (shots) await page.screenshot({ path: shots + "/mixed-playing.png" });
  await button("Play scene", panel).click();
  await page.waitForFunction(() =>
    window.previewMovies.every((v) => !v.paused),
  );

  // Pan the lower map on the first gesture, without selecting it first.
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
    "Now playing uses the public Interact layers and moves the chosen map above video",
  );
}
