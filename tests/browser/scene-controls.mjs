import assert from "node:assert/strict";

export async function checkSceneControls({ page, open, button, canvas }) {
  const tools = page.getByLabel("Live table tools");
  const footer = page.getByRole("region", { name: "On screen" });
  const pointer = button("Show pointer");
  const stop = button("Stop live");
  const controls = [
    canvas,
    footer,
    tools,
    pointer,
    button("Blank Screen 1"),
    stop,
  ];
  const geometry = () =>
    Promise.all(controls.map((node) => node.boundingBox()));
  for (const width of [390, 895, 897, 1280]) {
    await open(
      width,
      "liveMap&details" + (width === 1280 ? "&count=1" : ""),
      770,
    );
    await button("Edit live").click();
    await tools.waitFor();
    const before = await geometry();
    assert.ok(before.every(Boolean));
    if (width >= 895) {
      for (const rect of before.slice(2))
        assert.ok(
          Math.abs(
            rect.y + rect.height / 2 - before[2].y - before[2].height / 2,
          ) < 1,
          "Live controls should stay on one line at " + width,
        );
    }
    await button("Timer", tools).click();
    const menu = page.getByRole("dialog", { name: "Timer" });
    await menu.waitFor();
    const panel = await menu.boundingBox();
    assert.ok(
      panel.x >= 0 &&
        panel.x + panel.width <= width &&
        panel.y > 0 &&
        panel.y + panel.height <= before[2].y,
      "Timer menu should stay on screen and above toolbar at " + width,
    );
    if (process.env.CF_SCENE_SHOTS)
      await page.screenshot({
        path: "src-tauri/target/timer-" + width + ".png",
      });
    await button(width === 1280 ? "1 min" : "5 min", menu).click();
    await button("Stop timer").waitFor();
    if (width === 1280)
      await page.waitForFunction(() =>
        window.actions.some(
          (c) => c.mark?.kind === "timer" && c.mark.seconds < 60,
        ),
      );
    if (process.env.CF_SCENE_SHOTS)
      await page.screenshot({
        path: "src-tauri/target/toolbar-" + width + ".png",
      });
    assert.deepEqual(
      await geometry(),
      before,
      "Timer moved the toolbar at " + width,
    );
    assert.ok(
      await footer.evaluate((el) =>
        [el, ...el.querySelectorAll("div, button")].every(
          (node) => node.scrollWidth <= node.clientWidth + 1,
        ),
      ),
      "Clipped live controls at " + width,
    );
    await button("Ping", tools).click();
    await button("Stop ping").waitFor();
    assert.deepEqual(await geometry(), before);
    await button("Draw", tools).click();
    await button("Stop drawing").click();
    assert.equal(
      await button("Draw", tools).evaluate(
        (el) => el === document.activeElement,
      ),
      true,
    );
    assert.deepEqual(await geometry(), before);
    await pointer.click();
    assert.deepEqual(await geometry(), before);
    await stop.click();
  }
  console.log(
    "Live map tools stay available without moving the canvas or other controls",
  );

  await open(1280, "picture");
  const road = button(/^Hill road/).locator("img");
  const ferry = button(/^Last ferry/).locator("img");
  const notify = (sceneFilesOnly) =>
    page.evaluate((sceneFilesOnly) => {
      window.dispatchEvent(
        new CustomEvent("fixture-change", {
          detail: { elementIds: [], scenesChanged: true, sceneFilesOnly },
        }),
      );
    }, sceneFilesOnly);
  await road.waitFor();
  await ferry.waitFor();
  await button(/^Map and guide/)
    .locator("img")
    .waitFor();
  await page.evaluate(() => {
    window.thumbnails.ids = [];
  });
  await page.getByLabel("Visible text").fill("New caption");
  await button("Save scene").click();
  await page.waitForFunction(() => window.thumbnails.ids.includes("road"));
  await road.waitFor();
  await notify(true);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await button("Favourite Hill road").click();
  await notify(true);
  await page.waitForTimeout(250);
  assert.deepEqual(await page.evaluate(() => window.thumbnails.ids), ["road"]);

  // Open a screen showing the current saved revision, so Save scene updates
  // that entry instead of protecting the older copy with Save as new scene.
  await open(1280, "picture");
  await road.waitFor();
  await ferry.evaluate((img) => {
    window.originalPreview = img;
  });
  await button("Edit live").click();
  await stop.waitFor();
  await page.getByLabel("Visible text").fill("New live caption");
  await page.waitForFunction(() =>
    window.actions.some((c) => c.action === "updateLive"),
  );
  await button("Save scene").click();
  await notify(true);
  await road.waitFor({ state: "detached" });
  assert.ok(await page.evaluate(() => window.originalPreview.isConnected));
  await notify(false);
  await ferry.waitFor({ state: "detached" });
  await stop.click();
  await ferry.waitFor();
  await page.evaluate(() => window.offline(true));
  await ferry.waitFor({ state: "detached" });
  await page.evaluate(() => {
    window.holdThumbnail = true;
    window.offline(false);
  });
  await page.waitForFunction(() => !!window.finishThumbnail);
  assert.equal(await ferry.count(), 0);
  await page.evaluate(() => {
    window.holdThumbnail = false;
    window.finishThumbnail();
  });
  await ferry.waitFor();
  await button("Run session").click();
  const cue = button(/2\. Last ferry/).locator("img");
  await cue.waitFor();
  await cue.evaluate((img) => {
    window.originalPreview = img;
  });
  await notify(true);
  await page.waitForTimeout(150);
  assert.ok(await page.evaluate(() => window.originalPreview.isConnected));
  await page.evaluate(() => {
    window.revoke = true;
    window.pictureList[0].approved = false;
    window.pictureList[0].revision = "changed";
    window.dispatchEvent(new Event("focus"));
  });
  await cue.waitFor({ state: "detached" });
  console.log(
    "Only the saved scene rerenders its thumbnail. Source changes and reconnects clear old images in the library and run queue",
  );
}
