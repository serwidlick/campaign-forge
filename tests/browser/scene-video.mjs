import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// The editor should expose the actual decoded picture above the caption.
// Sample the composited canvas rather than the underlying video element.
async function checkBackdrop(page, canvas, index = 0, horizontal = 0.5) {
  const box = await canvas.boundingBox();
  const clip = {
    x: Math.floor(box.x + box.width * horizontal),
    y: Math.floor(box.y + box.height / 2),
    width: 6,
    height: 6,
  };
  const player = canvas.locator("video").nth(index);
  const sample = async (time) => {
    await player.evaluate(async (video, at) => {
      const sought = new Promise((resolve) =>
        video.addEventListener("seeked", resolve, { once: true }),
      );
      video.currentTime = at;
      await sought;
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
    }, time);
    return page.screenshot({ clip });
  };
  const first = await sample(0.02);
  const second = await sample(0.07);
  assert.ok(!first.equals(second), "The caption obscured the changing video");
}

export async function checkVideoTrial({ page, open, button }) {
  await open(1280, "media&items&camera");
  const webm = readFileSync(
    new URL("../fixtures/monitor.webm", import.meta.url),
  );
  await page.evaluate(
    (media) => {
      window.mediaUrl = () => media;
      window.clips.push({
        ...window.clips[0],
        name: "Sea",
        id: "sea",
        status: "ready",
        extension: "mp4",
        durationMs: 1200,
        audioTracks: 0,
        cuts: [
          {
            id: "motion",
            revision: "1",
            video: true,
            approved: true,
            status: "ready",
            videoCodec: "avc1.42C028",
            videoTiming: { lastSampleMs: 1150, mediaEndMs: 1200 },
            startMs: 0,
            endMs: 1200,
            size: 1024,
          },
        ],
      });
      const dawn = structuredClone(
        window.clips.find((clip) => clip.id === "sea"),
      );
      dawn.id = "dawn";
      dawn.name = "Dawn";
      dawn.cuts[0].id = "sunrise";
      window.clips.push(dawn);
      const layer = document.createElement("canvas");
      layer.width = 320;
      layer.height = 180;
      window.previewFrame = {
        data: layer.toDataURL().split(",")[1],
        proof: "approved",
        wholeBody: false,
      };
      window.dispatchEvent(new Event("focus"));
    },
    "data:video/webm;base64," + webm.toString("base64"),
  );
  await button("New scene").click();
  const create = page.getByRole("dialog", { name: "New scene" });
  await create.getByPlaceholder("The Lantern Inn").fill("Storm");
  await button("Video", create).click();
  await create.getByLabel("Scene video").selectOption("motion");
  await button("Prepare scene", create).click();
  const canvas = page.locator("[data-scene-canvas]");
  await canvas.locator("video").waitFor();
  await button(
    "Sea",
    page.getByRole("group", { name: "Scene layers" }),
  ).click();
  await page.getByRole("combobox", { name: "At end" }).selectOption("loop");
  await button("Add item").click();
  await button("Text", page.getByRole("dialog")).click();
  await page.getByLabel("New caption").fill("At the docks");
  await button("Add").click();
  const caption = canvas.getByRole("button", { name: /At the docks/ });
  await caption.waitFor();
  await checkBackdrop(page, canvas);
  await button("Undo").click();
  await caption.waitFor({ state: "detached" });
  await checkBackdrop(page, canvas);
  await button("Redo").click();
  await caption.waitFor();
  await checkBackdrop(page, canvas);
  await button("Save scene").click();
  await page.waitForFunction(() => window.lastSavedScene?.name === "Storm");
  const initial = await page.evaluate(() => window.lastSavedScene);
  assert.deepEqual(initial.items[0].rect, [0, 0.75, 1, 0.25]);
  assert.equal(initial.items[0].transparent, true);
  await button(/^Last ferry/).click();
  await button(/^Storm/).click();
  await caption.waitFor();
  await checkBackdrop(page, canvas);

  await button("Add item").click();
  await button("Video", page.getByRole("dialog")).click();
  await button(/Sea/, page.getByRole("dialog")).click();
  const inspector = page.getByLabel("Scene inspector");
  const layouts = inspector.getByRole("group", { name: "Video layout" });
  await button("Full", layouts).click();
  await button("Undo").click();
  await button("Right", layouts).click();
  await inspector.getByLabel("Lock frame · keep video controls").check();
  assert.ok(await button("Full", layouts).isDisabled());
  await inspector.getByText("Video crop", { exact: true }).click();
  await inspector.getByLabel("Video zoom").fill("2");
  await inspector.getByLabel("Horizontal focus").fill("0.75");
  await inspector.getByLabel("Vertical focus").fill("0.25");
  await inspector.getByText("Frame style", { exact: true }).click();
  await inspector.getByLabel("Border", { exact: true }).selectOption("gold");
  const framing = (movie) => [
    movie.style.transform,
    movie.style.objectPosition,
    movie.style.clipPath,
  ];
  const expectedFraming = [
    "scale(2)",
    "75% 25%",
    "inset(12.5% 12.5% 37.5% 37.5%)",
  ];
  assert.deepEqual(
    await canvas.locator("video").nth(1).evaluate(framing),
    expectedFraming,
  );
  await inspector.getByLabel("Track start").selectOption("manual");
  await button("Save scene").click();
  await page.waitForFunction(() => window.lastSavedScene?.tracks?.length === 2);
  const [base, inset] = await page.evaluate(() => window.lastSavedScene.tracks);
  assert.deepEqual(base, initial.tracks[0]);
  assert.equal(base.loop, true);
  assert.deepEqual(inset.video.rect, [0.5, 0, 0.5, 1]);
  assert.equal(inset.cutId, base.cutId);
  assert.notEqual(inset.id, base.id);
  assert.equal(inset.manual, true);
  assert.ok(inset.video.frameLocked);
  assert.equal(inset.video.border, "gold");
  assert.deepEqual(inset.video.crop, { x: 0.75, y: 0.25, zoom: 2 });

  const border = inspector.getByLabel("Border", { exact: true });
  await border.selectOption("none");
  await button("Save scene").click();
  await page.waitForFunction(
    () => window.lastSavedScene.tracks[1].video.border == null,
  );
  await border.selectOption("gold");
  await button("Save scene").click();
  await page.waitForFunction(
    () => window.lastSavedScene.tracks[1].video.border === "gold",
  );

  // Sample both halves independently. The second layer covers the right
  // half, while the caption occupies only the bottom quarter.
  const orientation = page.getByLabel("Canvas orientation");
  await orientation.selectOption("portrait");
  const portrait = await canvas.boundingBox();
  assert.ok(portrait.height > portrait.width);
  await checkBackdrop(page, canvas, 0, 0.25);
  await checkBackdrop(page, canvas, 1, 0.75);
  await button("Undo").click();
  assert.equal(await orientation.inputValue(), "landscape");

  // A mixed scene must keep the two playback clocks and both references
  // to the same encounter when a GM adds a board above the caption.
  const picker = page.getByRole("dialog", { name: "Add item" });
  for (const kind of ["Battle map", "Turn order"]) {
    await button("Add item").click();
    await button(kind, picker).click();
    await button("At the harbour", picker).click();
    await picker.waitFor({ state: "hidden" });
  }
  await button("Save scene").click();
  await page.waitForFunction(() => window.lastSavedScene?.items.length === 3);
  const mixed = await page.evaluate(() => window.lastSavedScene);
  assert.deepEqual(mixed.tracks, [base, inset]);
  assert.equal(mixed.items[0].text, "At the docks");
  assert.deepEqual(
    mixed.items.slice(1).map((item) => [item.kind, item.sourceId]),
    [
      ["battle", "encounter"],
      ["initiative", "encounter"],
    ],
  );

  await page.evaluate(() =>
    window.setScreenSizes([
      [1280, 720],
      [720, 1280],
    ]),
  );
  await button(/^All screens/).click();
  await button("Preview for all screens").click();
  await button("Review preview").click();
  const review = page.getByRole("dialog", {
    name: "Private preview for all screens",
  });
  const frames = review.locator('iframe[title^="Public frame"]');
  await frames.nth(1).waitFor();
  for (const frame of await frames.all()) {
    const movie = frame.contentFrame().locator("#film video").nth(1);
    await movie.waitFor();
    assert.deepEqual(await movie.evaluate(framing), expectedFraming);
    assert.ok(
      await movie.evaluate((v) =>
        getComputedStyle(v.nextElementSibling).boxShadow.includes(
          "232, 183, 93",
        ),
      ),
    );
  }
  await frames.evaluateAll((frames) => {
    window.trialVideos = frames.map((frame) => [
      ...frame.contentDocument.querySelectorAll("#film video"),
    ]);
  });
  const controls = () =>
    page.evaluate(() =>
      window.actions.filter((action) => action.action !== "status"),
    );
  const before = await controls();
  const label = "Video 2 · Sea";
  await button("Play " + label, review).click();
  await page.waitForFunction(() =>
    window.trialVideos.every(
      ([auto, manual]) =>
        auto.paused &&
        auto.currentTime < 0.03 &&
        !manual.paused &&
        manual.videoWidth > 0 &&
        manual.currentTime > 0.12,
    ),
  );
  await button("Play on-show videos", review).click();
  await page.waitForFunction(() =>
    window.trialVideos.every((pair) =>
      pair.every(
        (movie) =>
          movie.isConnected &&
          movie.muted &&
          !movie.paused &&
          movie.currentTime > 0.05,
      ),
    ),
  );
  await button("Restart " + label, review).click();
  await button("Stop on-show videos", review).click();
  await page.waitForFunction(() =>
    window.trialVideos.every(
      ([auto, manual]) =>
        auto.paused &&
        auto.currentTime < 0.03 &&
        !manual.paused &&
        manual.currentTime > 0.12,
    ),
  );
  await button("Stop " + label, review).click();
  await page.waitForFunction(() =>
    window.trialVideos.every((pair) =>
      pair.every((movie) => movie.paused && movie.currentTime < 0.03),
    ),
  );
  assert.deepEqual(await controls(), before);
  await button("Play " + label, review).click();
  await button("Close", review).click();
  await page.waitForFunction(() =>
    window.trialVideos.every((pair) =>
      pair.every((movie) => !movie.isConnected && !movie.hasAttribute("src")),
    ),
  );
  assert.ok(await button("Save scene").isDisabled());

  // A saved template holds the two frames without carrying either source
  // or the timing, locks and crop belonging to that particular film.
  await button("Collections, media and more").click();
  await page.getByRole("menuitem", { name: "Organise scenes" }).click();
  const organise = page.getByRole("dialog", { name: "Organise scenes" });
  await organise.getByLabel("Template name").fill("Harbour layout");
  await button("Save template", organise).click();
  await organise.getByText(/Template saved/).waitFor();
  await button("Close", organise).click();
  await button("New scene").click();
  await create.getByPlaceholder("The Lantern Inn").fill("New harbour");
  await create.getByLabel("Saved template").selectOption({ index: 1 });
  assert.ok(await button("Prepare scene", create).isDisabled());
  await create.getByLabel("Video slot 1", { exact: true }).selectOption("skip");
  await create
    .getByLabel("Video slot 2", { exact: true })
    .selectOption("sunrise");
  await button("Prepare scene", create).click();
  await canvas.getByLabel("Poster for Dawn").waitFor();
  await button("Save scene").click();
  await page.waitForFunction(
    () => window.lastSavedScene?.name === "New harbour",
  );
  const filled = await page.evaluate(() => window.lastSavedScene.tracks);
  assert.equal(filled.length, 1);
  assert.equal(filled[0].video.border, "gold");
  assert.equal(filled[0].video.audio, false);
  assert.ok(!filled[0].video.frameLocked && !filled[0].video.crop);
  assert.deepEqual(filled[0].video.rect, inset.video.rect);
  await button(/^Storm/).click();
  await canvas.locator("video").nth(1).waitFor();

  // Keep a third independently approved copy when the Sea source is revoked.
  await button("Add item").click();
  await button("Video", page.getByRole("dialog")).click();
  await button(/Dawn/, page.getByRole("dialog")).click();
  await inspector.getByLabel("Track start").selectOption("manual");
  await page.evaluate(() => window.setScreenSizes([null, null]));
  await button("Private preview").click();
  const draft = page.getByRole("dialog", {
    name: "Private preview",
    exact: true,
  });
  await button("Play Video 3 · Dawn", draft).waitFor();
  await page.evaluate(() => {
    window.clips.find((clip) => clip.id === "sea").cuts[0].approved = false;
    window.dispatchEvent(new Event("focus"));
  });
  const layers = inspector.getByRole("group", { name: "Scene layers" });
  await layers.locator('[title*="Missing or private video"]').nth(1).waitFor();
  // A revoked approval dismisses the old picture. Only the remaining
  // approved copy may open a decoder in the new private preview.
  await draft.waitFor({ state: "detached" });
  await button("Private preview").click();
  const missing = draft
    .getByRole("status")
    .filter({ hasText: /missing from the preview/ });
  await missing.getByText("Video 1 · Sea").waitFor();
  await missing.getByText("Video 2 · Sea").waitFor();
  assert.equal(await button("Play on-show videos", draft).count(), 0);
  assert.equal(await button("Play Video 2 · Sea", draft).count(), 0);
  await button("Play Video 3 · Dawn", draft).click();
  const remaining = draft.frameLocator("iframe").locator("#film video");
  await remaining.waitFor();
  assert.equal(await remaining.count(), 1);
  assert.equal(await remaining.getAttribute("aria-label"), "Poster for Dawn");
  await page.waitForFunction(() => {
    const movie = document
      .querySelector('dialog iframe[title^="Public frame"]')
      ?.contentDocument.querySelector("#film video");
    return movie?.muted && !movie.paused && movie.currentTime > 0.05;
  });
  assert.equal(
    await draft.getByRole("button", { name: /^Show on/ }).count(),
    0,
  );
  await button("Close", draft).click();
  await page.evaluate(() =>
    window.setScreenSizes([
      [1280, 720],
      [720, 1280],
    ]),
  );
  await button(label, layers).click();
  await button("Relink", inspector).waitFor();
  await button("Preview for all screens").click();
  await page
    .getByText(/Screen 1 · relink the missing or private video/)
    .waitFor();
  assert.ok(await button("Review preview").isDisabled());
  const beforeRehearsal = await controls();
  await button("Rehearse available videos privately").click();
  await button("Play Video 3 · Dawn", draft).click();
  await remaining.waitFor();
  assert.equal(await remaining.count(), 1);
  assert.equal(await remaining.getAttribute("aria-label"), "Poster for Dawn");
  assert.equal(
    await draft.getByRole("button", { name: /^Show on/ }).count(),
    0,
  );
  assert.deepEqual(await controls(), beforeRehearsal);
  await button("Close", draft).click();
  console.log(
    "Portrait and landscape video pixels, independent rehearsal and recovery after a revoked copy",
  );
}
