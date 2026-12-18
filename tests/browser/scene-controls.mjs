import { openTvCopy } from "./scene-harness.mjs";
import assert from "node:assert/strict";

export async function checkSceneControls({ page, open, button, canvas }) {
  await checkSafetyBar({ page, open, button });
  await checkOutputBar({ page, open, button, canvas });
  await checkCopyRecovery({ page, open, button });
  const footer = page.getByRole("region", { name: "On screen" });
  for (const width of [320, 390, 895, 897, 1280]) {
    await open(width, "liveMap&details", 770);
    const controls = [
      canvas,
      footer,
      button("Open TV copy"),
      button("Preview for Screen 1"),
      button("Blank Screen 1"),
    ];
    const geometry = () => Promise.all(controls.map((n) => n.boundingBox()));
    const before = await geometry();
    await openTvCopy(page, button);
    assert.deepEqual(await geometry(), before);
    assert.ok(before[4].y + before[4].height <= before[0].y);
    assert.equal(await page.getByLabel("Live table tools").count(), 0);
    assert.ok(
      await footer.evaluate((el) =>
        [el, ...el.querySelectorAll("div, button")].every(
          (node) => node.scrollWidth <= node.clientWidth + 1,
        ),
      ),
      "Clipped scene controls at " + width,
    );
  }
  console.log(
    "Private editing keeps screen safety, preview and recovery available",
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
  await openTvCopy(page, button);
  await page.getByLabel("Visible text").fill("New private caption");
  assert.equal(
    await page.evaluate(() =>
      window.actions.some((c) => c.action === "updateLive"),
    ),
    false,
  );
  await page.evaluate(() => (window.holdThumbnail = true));
  await button("Save scene").click();
  await notify(true);
  await road.waitFor({ state: "detached" });
  assert.ok(await page.evaluate(() => window.originalPreview.isConnected));
  await notify(false);
  await ferry.waitFor({ state: "detached" });
  await page.waitForFunction(() => !!window.finishThumbnail);
  await page.evaluate(() => {
    window.holdThumbnail = false;
    window.finishThumbnail();
    window.finishThumbnail = undefined;
  });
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

async function checkCopyRecovery({ page, open, button }) {
  await open(1280);
  await page.evaluate(() => {
    window.changeVisualSeat(1, {
      variant: "only",
      countdownSeq: 1,
      countdowns: [
        {
          id: "clock",
          number: 1,
          durationMs: 60000,
          remainingMs: 41000,
          untilMs: null,
        },
      ],
    });
    return window.controller.poll();
  });
  const draft = page.getByLabel("Visible text");
  await draft.fill("Unpublished edits");
  const preview = button("Preview for Screen 1");
  const review = page.getByRole("dialog", {
    name: "Private preview for Screen 1",
  });
  await page.evaluate(() => {
    window.previewFrame = {
      data: "bm90LWEtcG5n",
      reviewRequired: true,
      proof: "approved",
    };
  });
  await preview.click();
  await review.getByText("Private preview unavailable").waitFor();
  await page.waitForTimeout(550);
  assert.ok(await button("Show on Screen 1", review).isDisabled());
  await button("Back to scene", review).click();
  await page.evaluate(() => delete window.previewFrame);
  await preview.click();
  await review.getByText(/Countdown 1.*paused/).waitFor();
  await page.evaluate(() => {
    window.changeVisualSeat(1, { countdownSeq: 2 });
    return window.controller.poll();
  });
  await review.getByText(/clocks or available copies changed/).waitFor();
  assert.ok(await button("Show on Screen 1", review).isDisabled());
  await button("Back to scene", review).click();
  await preview.click();
  await button("Save as new scene", review).click();
  const save = page.getByRole("dialog", { name: "Save as new scene" });
  await save.getByLabel("Scene name").fill("Confirmed copy");
  await button("Save copy", save).click();
  await review.waitFor({ state: "detached" });
  assert.equal(await draft.inputValue(), "Unpublished edits");
  const saved = await page.evaluate(() => window.lastSavedScene);
  assert.equal(saved.name, "Confirmed copy");
  assert.equal(saved.items[0].text, "Old road");
  assert.notEqual(saved.id, "road");
  assert.equal(
    await page.evaluate(() =>
      window.actions.some((a) =>
        ["show", "updateLive", "editLive"].includes(a.action),
      ),
    ),
    false,
  );
  await preview.click();
  await review.getByText(/saved to Scenes this session/).waitFor();
  await page.evaluate(() => {
    window.lastSavedScene.revision = "outside-edit";
    window.dispatchEvent(
      new CustomEvent("fixture-change", {
        detail: { scenesChanged: true, elementIds: [], sceneFilesOnly: true },
      }),
    );
  });
  await review.waitFor({ state: "detached" });
  await preview.click();
  await review.getByText(/last live copy/).waitFor();
  await button("Show on Screen 1", review).click({ trial: true });
  assert.equal(
    await review.getByText(/saved to Scenes this session/).count(),
    0,
  );
  assert.ok(await button("Save as new scene", review).isEnabled());
  await button("Back to scene", review).click();
}

async function checkOutputBar({ page, open, button, canvas }) {
  const footer = page.getByRole("region", { name: "On screen" });
  const edit = button("Open TV copy", footer);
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
    // Whole-body review is required on Show. Private recovery stays available.
    assert.ok(await edit.isEnabled());
    assert.deepEqual(await layout(), initial, "Screen status at " + width);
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
      "Reading TV at " + width,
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
    await openTvCopy(page, button);
    assert.deepEqual(
      await names(),
      initial,
      "Recovery reordered the safety group",
    );
    assert.deepEqual(await safety.boundingBox(), where);
    if (width > 1000) {
      await button("Queue").click();
      await page.getByRole("region", { name: "Queue" }).waitFor();
      assert.deepEqual(await names(), initial);
      assert.deepEqual(await safety.boundingBox(), where);
      await button("Open TV copy").waitFor();
      await button("Library").click();
      assert.deepEqual(await safety.boundingBox(), where);
    }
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
    "The safety group keeps its order and place in both sidebars and while opening a TV copy, and Blank needs a deliberate choice",
  );
}
