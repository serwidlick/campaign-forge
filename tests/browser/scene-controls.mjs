import assert from "node:assert/strict";

export async function checkSceneControls({ page, open, button, canvas }) {
  await checkSafetyBar({ page, open, button });
  await checkOutputBar({ page, open, button, canvas });
  const tools = page.getByLabel("Live table tools");
  const footer = page.getByRole("region", { name: "On screen" });
  const pointer = button("Show pointer");
  const stop = button("Stop live");
  // Blank is last: it stays in the safety group at the top, not this line.
  const controls = [
    canvas,
    footer,
    tools,
    pointer,
    stop,
    button(
      "Blank Screen 1",
      page.getByRole("group", { name: "Screen safety" }),
    ),
  ];
  const geometry = () =>
    Promise.all(controls.map((node) => node.boundingBox()));
  for (const width of [320, 390, 895, 897, 1280]) {
    await open(
      width,
      "liveMap&details" + (width === 1280 ? "&count=1" : ""),
      770,
    );
    const privateBar = await footer.boundingBox();
    await button("Edit live").click();
    await tools.waitFor();
    const before = await geometry();
    assert.deepEqual(before[1], privateBar, "Live footer at " + width);
    assert.ok(before.every(Boolean));
    assert.ok(
      before[5].y + before[5].height <= before[0].y,
      "Blank should stay above the canvas at " + width,
    );
    for (const rect of before.slice(2, 5))
      assert.ok(
        Math.abs(
          rect.y + rect.height / 2 - before[2].y - before[2].height / 2,
        ) < 1,
        "Live controls should stay on one line at " + width,
      );
    // A failed tool can leave a long message while the GM keeps editing.
    await page.evaluate(() => {
      window.controller.state.setState({
        toolError: {
          source: "edit",
          message: "The tool lost contact with the screen. Select it again.",
        },
      });
    });
    await footer.getByText(/The tool lost contact/).waitFor();
    assert.deepEqual(await geometry(), before, "Tool failure at " + width);
    await button("Dismiss", footer).click();
    assert.deepEqual(await geometry(), before);
    await button("Timer", tools).click();
    const menu = page.getByRole("dialog", { name: "Timer" });
    await menu.waitFor();
    const panel = await menu.boundingBox();
    await menu.getByLabel("Seconds").fill("60");
    assert.ok(await button("Start timer", menu).isDisabled());
    assert.deepEqual(
      await menu.boundingBox(),
      panel,
      "Timer validation at " + width,
    );
    await menu.getByLabel("Seconds").fill("00");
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
  await button("Queue").click();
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
    "Only the saved scene rerenders its thumbnail. Source changes and reconnects clear old images in the library and queue",
  );
}

async function checkOutputBar({ page, open, button, canvas }) {
  const footer = page.getByRole("region", { name: "On screen" });
  const edit = button("Edit live", footer);
  const preview = button("Preview for Screen 1", footer);
  const layout = () =>
    Promise.all(
      [canvas, footer, preview, button("Add screen", footer)].map((node) =>
        node.boundingBox(),
      ),
    );
  for (const width of [320, 897]) {
    await open(width, "liveMap&count=2");
    const initial = await layout();
    assert.ok(initial.every(Boolean));
    const editBox = await edit.boundingBox();
    await page.evaluate(() => {
      const { state } = window.controller;
      const status = structuredClone(state.getState().status);
      status.screens[0].liveEligibility = "wholeBody";
      status.screens[1].display = "blank";
      state.setState({ status });
    });
    const note = footer.getByText(/A handout uses its whole body/);
    await note.waitFor();
    assert.deepEqual(await layout(), initial, "Screen status at " + width);
    // A wider system font wraps the note onto another line. The row only
    // reserves three, so the note must clamp instead of growing the bar.
    const clipped = await note.evaluate((node) => {
      node.style.letterSpacing = "4px";
      return node.scrollHeight > node.clientHeight;
    });
    assert.ok(clipped, "Exercise a note longer than three lines");
    assert.equal(await note.getAttribute("title"), await note.textContent());
    assert.deepEqual(
      await layout(),
      initial,
      "Screen status with a wider font at " + width,
    );
    await page.evaluate(() => window.controller.poll());
    await edit.waitFor();
    await page.evaluate(() =>
      window.controller.state.setState({ uncertain: true }),
    );
    await footer.getByRole("status").filter({ hasText: "Retrying" }).waitFor();
    assert.ok(await edit.isDisabled());
    assert.deepEqual(await edit.boundingBox(), editBox);
    assert.deepEqual(
      await layout(),
      initial,
      "Waiting for screens at " + width,
    );
    await page.evaluate(() => window.controller.poll());
    await page.evaluate(() => (window.holdPreview = true));
    await preview.click();
    await page.waitForFunction(() => !!window.finishPreview);
    assert.deepEqual(
      await layout(),
      initial,
      "Waiting for preview at " + width,
    );
    await page.evaluate(() => window.finishPreview());
    await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Escape");
    await page.evaluate(() => (window.delayEntry = true));
    await edit.click();
    await page.waitForFunction(() => !!window.dropFirst);
    assert.deepEqual(
      await edit.boundingBox(),
      editBox,
      "Opening live at " + width,
    );
    assert.deepEqual(await layout(), initial);
    await page.evaluate(() => window.dropFirst());
  }
}

// The safety group keeps Now playing, Stop all audio and Blank in one
// place and order in every mode, and no first Enter can reach them.
async function checkSafetyBar({ page, open, button }) {
  const safety = page.getByRole("group", { name: "Screen safety" });
  const names = () =>
    safety
      .getByRole("button")
      .evaluateAll((nodes) =>
        nodes.map(
          (node) => node.getAttribute("aria-label") ?? node.textContent,
        ),
      );
  const blanks = () =>
    page.evaluate(
      () => window.actions.filter((c) => c.action === "blank").length,
    );
  for (const width of [390, 1280]) {
    await open(width, "liveMap&details&count=2", 770);
    const initial = await names();
    assert.deepEqual(initial, [
      "Now playing",
      "Stop all audio",
      "Blank Screen 1",
      "Blank a screen",
    ]);
    assert.equal(await button("Blank Screen 1", safety).innerText(), "Blank 1");
    const where = await safety.boundingBox();
    await button("Edit live").click();
    await button("Stop live").waitFor();
    assert.deepEqual(await names(), initial, "Live reordered the safety group");
    assert.deepEqual(await safety.boundingBox(), where);
    if (width > 1000) {
      await button("Queue").click();
      await page.getByRole("region", { name: "Queue" }).waitFor();
      assert.deepEqual(await names(), initial);
      assert.deepEqual(await safety.boundingBox(), where);
      await button("Stop live").waitFor();
      await button("Library").click();
      assert.deepEqual(await safety.boundingBox(), where);
    }
    await button("Stop live").click();
  }

  // The first Tab stop is the scene's own, and Enter in the name field
  // never reaches Blank or Stop all audio.
  await open(1280, "liveMap&details&count=2", 770);
  const before = await blanks();
  await page.keyboard.press("Tab");
  const first = await page.evaluate(
    () =>
      document.activeElement.getAttribute("aria-label") ??
      document.activeElement.textContent,
  );
  assert.doesNotMatch(first, /Blank|Stop all audio|Now playing/);
  await page.getByLabel("Scene name · GM only").press("Enter");
  assert.equal(await blanks(), before);
  // The Blank arrow opens its list with the list focused, not an item, so
  // a second Enter clears nothing. Escape returns to the arrow.
  const arrow = button("Blank a screen", safety);
  await arrow.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "Blank a screen" });
  await menu.waitFor();
  // The toggle event moves focus a task after the list appears.
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("role") === "menu",
  );
  assert.equal(
    await menu.evaluate((node) => node === document.activeElement),
    true,
  );
  assert.deepEqual(await menu.getByRole("menuitem").allInnerTexts(), [
    "Blank Screen 1",
    "Blank Screen 2",
    "Blank all",
  ]);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  assert.equal(await blanks(), before);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  assert.equal(
    await arrow.evaluate((node) => node === document.activeElement),
    true,
  );
  // Arrow keys then pick a screen deliberately.
  await page.keyboard.press("Enter");
  await menu.waitFor();
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("role") === "menu",
  );
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() =>
    window.actions.some((c) => c.action === "blank" && c.target === 2),
  );
  assert.equal(await blanks(), before + 1);
  console.log(
    "The safety group keeps its order and place in both sidebars and during live editing, and Blank needs a deliberate choice",
  );
}
