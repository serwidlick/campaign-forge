// Real pointer, keyboard and focus checks against a synthetic campaign.
// Intercept every request in process. No table, vault or listening port.
import assert from "node:assert/strict";
import { launchScenes, openTvCopy } from "./scene-harness.mjs";
import { checkMaps } from "./maps.mjs";
import { checkMapDrawing } from "./map-drawing.mjs";
import { checkSceneControls } from "./scene-controls.mjs";
import { checkSceneQueue } from "./scene-queue.mjs";
import { checkSceneFog } from "./scene-fog.mjs";
import { checkSceneInspector } from "./scene-inspector.mjs";
import { checkEditorLayout } from "./scene-layout.mjs";
import { checkSceneItems } from "./scene-items.mjs";
import { checkSceneValidation } from "./scene-checks.mjs";
import { checkPdfPage } from "./scene-pdf.mjs";
import { checkCounters } from "./scene-counters.mjs";
import { checkSceneMedia, unfold } from "./scene-media.mjs";
import { checkLiveWorkspace } from "./now-playing-workspace.mjs";
import { checkEmergencyUx } from "./now-playing-emergency.mjs";
import { checkMixerUx } from "./now-playing-mixer-ux.mjs";
import { checkNowPlayingPreview } from "./now-playing-preview.mjs";
import { checkMonitorTools } from "./monitor-tools.mjs";
import { checkMonitorContinuity } from "./monitor-continuity.mjs";
import { checkPlayingControls } from "./playing-controls.mjs";
import { checkCountdowns } from "./scene-countdown.mjs";
import { checkSceneVisuals } from "./scene-visuals.mjs";
import { checkEffectLibrary } from "./effect-library.mjs";
import { checkCueGroups } from "./cue-groups.mjs";
import { checkEncounter } from "./encounter.mjs";
import { checkGmPage } from "./gm-page.mjs";

const { browser, page, button, canvas, open, box, modules, errors } =
  await launchScenes();
try {
  if (process.env.CF_SCENE_INPUT) {
    const { measure } = await import("./scene-input.mjs");
    await measure({ open, page, button, canvas });
  }
  for (const width of [390, 895, 897, 1400]) {
    await open(width);
    if (process.env.CF_SCENE_SHOTS)
      await page.screenshot({
        path: "src-tauri/target/prepare-" + width + ".png",
      });
    const layout = await box(canvas);
    assert.ok(
      layout.width > 90 && layout.height > 50,
      "canvas visible at " + width,
    );
    await button("Preview for Screen 1").click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    assert.deepEqual(
      await box(canvas),
      layout,
      "preview moves canvas at " + width,
    );
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual(await box(canvas), layout);
    await openTvCopy(page, button);
    await button("Add item").click();
    await button("Text", dialog).click();
    await dialog.getByLabel("New caption").fill("A new clue");
    await button("Blank all screens", dialog).waitFor();
    await button("Cancel", dialog).click();
    assert.equal(
      await page.evaluate(() =>
        window.actions.some((c) => c.action === "updateLive"),
      ),
      false,
    );
    await button("Add item").click();
    await button("Text", dialog).click();
    await dialog.getByLabel("New caption").fill("A new clue");
    await button("Add", dialog).click();
    await canvas.waitFor();
    assert.ok((await box(canvas)).height >= 45);
    const text = page.getByLabel("Visible text");
    assert.equal(await text.inputValue(), "A new clue");
    if (process.env.CF_SCENE_SHOTS)
      await page.screenshot({
        path: "src-tauri/target/copy-" + width + ".png",
      });
    await text.fill("Edited");
    assert.equal(
      await page.evaluate(() =>
        window.actions.some((c) =>
          ["show", "editLive", "updateLive"].includes(c.action),
        ),
      ),
      false,
    );
    await button("Preview for Screen 1").click();
    await dialog.waitFor();
    assert.doesNotMatch(
      await dialog.innerText(),
      /last live copy|save as new scene/i,
    );
    await button("Update on Screen 1", dialog).click();
    await dialog.waitFor({ state: "hidden" });
    const frames = await page.evaluate(() =>
      window.actions.filter((c) => c.action === "show"),
    );
    assert.equal(frames.length, 1);
    assert.equal(frames[0].scene.items[1].text, "Edited");
    console.log(
      width + "px · private TV copy, caption editing and explicit Show",
    );
    await open(width, "none");
    const before = await box(canvas);
    await button("Private preview").click();
    await dialog.waitFor();
    assert.deepEqual(await box(canvas), before);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual(await box(canvas), before);
  }
  await open(1400, "none");
  await button("Private preview").click();
  await page.getByRole("dialog").waitFor();
  await page.evaluate(() => window.offline(true));
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.equal(await button("Private preview").isDisabled(), true);
  await page.evaluate(async () => {
    window.offline(false);
    await window.controller.poll();
  });
  await page.getByText(/Host offline/).waitFor({ state: "hidden" });
  assert.equal(await page.getByRole("dialog").count(), 0);
  await open(1400);
  await openTvCopy(page, button);
  await button("Add item").click();
  const picker = page.getByRole("dialog");
  await button("Map", picker).click();
  await page.evaluate(() => {
    const project = window.project;
    window.project = (input) =>
      input.action === "checkScene" &&
      input.scene.items.some((i) => i.kind === "map")
        ? Promise.resolve({
            layouts: [],
            issues: [
              {
                itemId: input.scene.items[0].id,
                code: "source",
                message: "This source is no longer available.",
              },
            ],
          })
        : project(input);
  });
  await button("The coast", picker).click();
  await picker.waitFor({ state: "hidden" });
  await page
    .getByText(/no longer available/)
    .first()
    .waitFor();
  assert.ok(await button("Preview for Screen 1").isDisabled());
  assert.equal(
    await page.evaluate(() =>
      window.actions.some((c) => c.action === "updateLive"),
    ),
    false,
  );
  await button("Undo").click();
  await button("Old road", canvas).click();
  await page.getByLabel("Visible text").fill("Only copy");
  // The fixture returns an unsaved TV variant on the explicit Show.
  await page.evaluate(() => {
    window.onShowSeat = (s) => ({ ...s, variant: "unique" });
  });
  await button("Preview for Screen 1").click();
  await button("Update on Screen 1", picker).click();
  await picker.waitFor({ state: "hidden" });
  await page
    .locator("header")
    .getByText("Live only", { exact: true })
    .waitFor();
  await page.evaluate(async () => {
    const { status } = window.controller.state.getState();
    window.changeVisualSeat(2, { sceneId: "ferry", presentationId: "next" });
    await window.controller.select(status, 2);
    window.delayEntry = true;
  });
  await button("Open TV copy").click();
  await page.waitForFunction(() => !!window.dropFirst);
  await page.evaluate(() => window.dropFirst());
  await button("Save as new scene", picker).waitFor();
  await button("Blank all screens", picker).click();
  await page.waitForFunction(() =>
    window.actions.some((c) => c.action === "blank" && c.target === 0),
  );
  await button("Stay", picker).click();
  await button("Only copy", canvas).waitFor();
  assert.equal(
    await page.evaluate(() => window.controller.state.getState().liveEdit),
    null,
  );
  console.log(
    "Disconnect clears private previews, unavailable layers block Show and a delayed recovery protects the only copy",
  );
  for (const width of [390, 1280]) {
    await open(width, "liveMap&details&count=1", 770);
    const footer = page.getByRole("region", { name: "On screen" });
    const preview = button("Preview for Screen 1");
    const geometry = () =>
      Promise.all([canvas, footer, button("Open TV copy"), preview].map(box));
    const before = await geometry();
    assert.ok(before.every(Boolean));
    await openTvCopy(page, button);
    assert.deepEqual(
      await Promise.all([canvas, footer].map(box)),
      before.slice(0, 2),
      "Opening a TV copy moved the editor at " + width,
    );
    // A host redraw makes the local copy stale.
    await page.evaluate(() => window.refreshPicture());
    const warning = footer.getByText(/The live picture changed/);
    await warning.waitFor();
    await preview.waitFor();
    if (process.env.CF_SCENE_SHOTS)
      await page.screenshot({
        path: "src-tauri/target/stale-copy-" + width + ".png",
      });
    assert.deepEqual(
      await geometry(),
      before,
      "Stale copy moved the editor at " + width,
    );
    await button("Dismiss live copy warning", footer).click();
    await warning.waitFor({ state: "hidden" });
    assert.deepEqual(await geometry(), before);
    await preview.click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText(/The live picture changed/).waitFor();
    assert.doesNotMatch(await dialog.innerText(), /\bsave\b|last live copy/i);
    assert.ok(await button("Show on Screen 1", dialog).isDisabled());
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual(await geometry(), before);
    await warning.waitFor({ state: "hidden" });
    await page.evaluate(() => window.refreshPicture());
    await warning.waitFor();
    assert.deepEqual(await geometry(), before);
  }
  console.log(
    "Live copy alerts keep the editor stable and dismissing them cannot re-enable Show",
  );
  // Wide system fonts can wrap the private status on desktop. Exercise
  // that geometry even when the local font fits on one line.
  await open(1280, "liveMap&details&count=1", 770);
  const privateLabel = page.locator('header [title="Editing privately"]');
  await privateLabel.evaluate((node) => (node.style.maxWidth = "min-content"));
  const wrapped = await box(canvas);
  await openTvCopy(page, button);
  assert.deepEqual(
    await box(canvas),
    wrapped,
    "A wrapped status moved the map",
  );
  await checkEditorLayout({ page, open, button, canvas });
  await checkSceneControls({ page, open, button, canvas });
  await checkSceneQueue({ page, open, button, canvas });
  await checkSceneFog({ page, open, button, canvas });
  await checkSceneInspector({ page, open, button, canvas });
  await checkSceneItems({ page, open, button, canvas });
  await checkSceneValidation({ page, open, button, canvas });
  await checkPdfPage({ page, open, button });
  await checkCounters({ page, open, button, canvas });
  await checkSceneMedia({ page, open, button });
  await checkLiveWorkspace({ page, open, button });
  await checkEmergencyUx({ page, open, button });
  await checkMixerUx({ page, open, button });
  await checkNowPlayingPreview({ page, open, button });
  await checkMonitorTools({ page, open, button });
  await checkMonitorContinuity({ page, open, button });
  await checkCountdowns({ page, open, button, canvas });
  await open(1400, "library");
  const roadEntry = button(/^Hill road/);
  await roadEntry.locator("img").waitFor();
  await openTvCopy(page, button);
  await page.evaluate(() =>
    window.controller.state.setState({ busy: "preview" }),
  );
  const calls = await page.evaluate(() => window.thumbnails.total);
  await button(/^Road stop 99/).scrollIntoViewIfNeeded();
  await page.waitForTimeout(250);
  assert.equal(await page.evaluate(() => window.thumbnails.total), calls);
  await page.evaluate(() => (window.holdThumbnail = true));
  await page.evaluate(() => window.controller.state.setState({ busy: null }));
  await page.waitForFunction(() => !!window.finishThumbnail);
  await page.evaluate(() => {
    window.revoke = true;
    window.dispatchEvent(
      new CustomEvent("fixture-change", { detail: { elementIds: ["map"] } }),
    );
  });
  await page.waitForTimeout(50);
  await page.evaluate(() => window.finishThumbnail());
  await page.waitForFunction(() => !window.thumbnails.active);
  await page.waitForTimeout(150);
  assert.equal(
    await button(/^Road stop 99/)
      .locator("img")
      .count(),
    0,
  );
  assert.equal(await page.evaluate(() => window.thumbnails.peak), 1);
  assert.ok(await page.evaluate(() => window.thumbnails.total < 20));
  console.log(
    "A 103-scene library defers thumbnails during a presentation request and ignores a revoked response",
  );
  await open(1400);
  await page
    .getByLabel("Visible text")
    .fill("Keep this if the ferry disappears");
  await button(/^Last ferry/).click();
  await page.evaluate(() => (window.deleted = true));
  await button("Discard", page.getByRole("dialog")).click();
  await page
    .getByText(/scene is missing/i)
    .first()
    .waitFor();
  await button("Keep this if the ferry disappears", canvas).waitFor();
  await open(1400);
  await button("Queue").click();
  await page.evaluate(() => (window.holdList = true));
  await button(/Open next · Last ferry/).click();
  await page.waitForFunction(() => !!window.finishList);
  assert.equal(await button("Library").isDisabled(), true);
  assert.equal(await button("New playlist").isDisabled(), true);
  await page.evaluate(() => {
    window.offline(true);
  });
  await page.getByText(/Host offline/).waitFor();
  await page.evaluate(() => window.finishList());
  await page
    .getByText(/draft.*kept|draft.*stays|select.*again/i)
    .first()
    .waitFor();
  await button("Old road", canvas).waitFor();
  console.log(
    "Deleted or delayed destinations cannot consume a discard or replace an offline draft",
  );
  await open(1400, "drag");
  const tile = button("The ferry", canvas);
  const before = await box(tile);
  await page.mouse.move(before.x + 18, before.y + 18);
  await page.mouse.down();
  await page.mouse.move(before.x + 98, before.y + 45, { steps: 12 });
  await page.mouse.up();
  assert.ok((await box(tile)).x > before.x + 50);
  await button("Undo").click();
  assert.deepEqual(await box(tile), before);
  await tile.dblclick();
  await page.getByLabel("Visible text").waitFor();
  await page.waitForFunction(
    () => document.activeElement.getAttribute("aria-label") === "Visible text",
  );
  await unfold(page, "Position and size");
  await page.getByLabel("Left %", { exact: true }).fill("30");
  const width = page.getByLabel("Width %", { exact: true });
  await width.fill("80");
  await width.press("Control+s");
  assert.equal(await width.getAttribute("aria-invalid"), "true");
  await width.fill("40");
  assert.equal(await width.getAttribute("aria-invalid"), "false");
  await open(1400, "template&details");
  await page.getByText("Campaign sources", { exact: true }).click();
  await button("The coast").dragTo(button("Choose map", canvas));
  const exclusions = page.getByText("5 hidden map details", { exact: true });
  await exclusions.click();
  await page.getByText("Not shared · 1 route, 2 territories").waitFor();
  await page.getByText("Unavailable link · 1 pin").waitFor();
  await page.getByText("Covered by fog · 1 route").waitFor();
  await unfold(page, "Shared map details");
  const details = page.getByRole("group", { name: "Shared map details" });
  const pins = details.getByRole("checkbox", { name: "Shared pins" });
  const routes = details.getByRole("checkbox", { name: "Shared routes" });
  const territories = details.getByRole("checkbox", {
    name: "Shared territories",
  });
  const harbour = canvas.getByText("Harbour", { exact: true });
  const coast = canvas.locator('path[stroke="#7dd3fc"]');
  const forest = canvas.locator('path[stroke="#6fcf8a"]');
  await harbour.waitFor();
  assert.equal(await coast.getAttribute("d"), "M0,20 500,20M500,200 80,200");
  assert.equal(await forest.getAttribute("d"), "M0,80 200,80 200,160 0,160");
  assert.equal(await canvas.locator("[data-map-mark]").count(), 0);
  await pins.uncheck();
  await harbour.waitFor({ state: "detached" });
  await page.getByText("4 hidden map details").waitFor();
  assert.ok(await forest.isVisible());
  assert.ok(await coast.isVisible());
  await territories.uncheck();
  await forest.waitFor({ state: "detached" });
  await page.getByText("2 hidden map details").waitFor();
  assert.ok(await coast.isVisible());
  await routes.uncheck();
  await coast.waitFor({ state: "detached" });
  assert.equal(await page.getByText(/hidden map details?/).count(), 0);
  await button("Undo").click();
  await coast.waitFor();
  assert.equal(await forest.count(), 0);
  assert.equal(await harbour.count(), 0);
  await territories.check();
  await forest.waitFor();
  assert.equal(await page.evaluate(() => window.mapReads), 1);
  await button("Save scene").click();
  await page
    .getByRole("status")
    .filter({ hasText: /^Saved$/ })
    .waitFor();
  await button(/^Last ferry/).click();
  await button("The ferry", canvas).waitFor();
  await button(/^Map and guide/).click();
  await forest.waitFor();
  // Reopened, the folded section's summary names what is still shared.
  assert.match(
    await page
      .locator("summary")
      .filter({ hasText: /^Shared map details/ })
      .innerText(),
    /Routes, Territories/i,
  );
  await unfold(page, "Shared map details");
  assert.equal(await pins.isChecked(), false);
  assert.ok(await coast.isVisible());
  assert.equal(await harbour.count(), 0);
  await button("Interact").click();
  await canvas.locator('[data-map-mark="route:0"]').waitFor();
  // Both visible sections refer to the same route, without a hit area
  // spanning the gap. Select them by pointer, not by list index.
  const mapTools = page.getByRole("group", { name: "Map view" });
  for (const fraction of [0.25, 0.75]) {
    const point = await coast.evaluate((path, scale) => {
      const { x, y } = path
        .getPointAtLength(path.getTotalLength() * scale)
        .matrixTransform(path.getScreenCTM());
      return { x, y };
    }, fraction);
    await page.mouse.click(point.x, point.y);
    await mapTools.getByText("Coast road", { exact: true }).waitFor();
    await button("Clear map selection", mapTools).click();
  }
  await page.getByText("Map locations (2)").click();
  await button("Coast road Focus").waitFor();
  await button("Forest Focus").waitFor();
  assert.equal(await button("Harbour Focus").count(), 0);
  if (process.env.CF_SCENE_SHOTS)
    await page.screenshot({ path: "src-tauri/target/map-details.png" });
  await unfold(page, "Shared map details");
  await pins.check();
  await canvas.locator('[data-map-mark="pin:0"]').waitFor();
  await button("Harbour Focus").waitFor();
  await exclusions.waitFor();
  await page.evaluate(() => {
    window.sharedAll = true;
    window.dispatchEvent(
      new CustomEvent("fixture-change", { detail: { elementIds: ["map"] } }),
    );
  });
  await exclusions.waitFor({ state: "detached" });
  await coast.waitFor();
  assert.equal(await exclusions.count(), 0);
  console.log(
    "Independent map details, undo, cached artwork, GM exclusions and refreshed map links",
  );
  await open(1400, "liveMap&details");
  await openTvCopy(page, button);
  await unfold(page, "Shared map details");
  await pins.uncheck();
  await routes.uncheck();
  await territories.uncheck();
  await pins.check();
  await routes.check();
  assert.ok(await pins.isChecked());
  assert.ok(await routes.isChecked());
  await harbour.waitFor();
  await coast.waitFor();
  assert.equal(await forest.count(), 0);
  assert.equal(
    await page.evaluate(() =>
      window.actions.some((c) =>
        ["editLive", "updateLive", "show"].includes(c.action),
      ),
    ),
    false,
  );
  await button("Preview for Screen 1").click();
  await button("Update on Screen 1", page.getByRole("dialog")).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.deepEqual(
    await page.evaluate(() =>
      window.actions
        .filter((c) => c.action === "show")
        .map((c) => c.scene.items[0].annotations),
    ),
    [{ pins: true, routes: true, territories: false }],
  );
  console.log(
    "Private map changes publish only the explicitly approved selection",
  );
  await open(1400, "template");
  await page.getByText("Campaign sources", { exact: true }).click();
  await button("The coast").dragTo(button("Choose map", canvas));
  await button("The coast", canvas).waitFor();
  await unfold(page, "Shared map details");
  await details.waitFor();
  assert.ok(await pins.isChecked());
  assert.equal(await canvas.getByRole("button").count(), 2);
  await button("Undo").click();
  await button("Choose map", canvas).waitFor();
  console.log(
    "Mouse drag, one-step undo, focus, invalid dimensions and template drop",
  );
  await button("The coast").dragTo(button("Choose map", canvas));
  await page.getByText(/Camera bookmarks/).click();
  await page.getByLabel("Bookmark name").fill("Landing");
  await button("Save camera position").click();
  await button("Recall Landing").waitFor();
  await unfold(page, "Map controls");
  const zoom = page.getByRole("slider", { name: /Zoom/ });
  await zoom.press("End");
  assert.equal(await zoom.inputValue(), "8");
  await page.evaluate(() => (window.artChanged = true));
  await button("Recall Landing").click();
  await page.getByText(/map image has changed/).waitFor();
  assert.equal(await zoom.inputValue(), "8");
  await page.evaluate(() => (window.artChanged = false));
  await button("Recall Landing").click();
  await page.waitForFunction(
    () => document.querySelector('input[type="range"]').value === "1",
  );
  // Save variant moved to the scene options menu in the top bar.
  await button("Scene options").click();
  await page.getByRole("menuitem", { name: "Save variant" }).click();
  const variant = page.getByRole("dialog");
  await variant.getByLabel("Variant name").fill("Landing at dusk");
  await button("Save variant", variant).click();
  await variant.waitFor({ state: "hidden" });
  await page.getByText("Landing at dusk", { exact: true }).first().waitFor();
  assert.deepEqual(
    await page.evaluate(() =>
      window.actions.filter((c) => ["show", "updateLive"].includes(c.action)),
    ),
    [],
  );
  console.log(
    "Bookmarks reject replacement artwork and named variants stay private",
  );
  await open(1400);
  await page.getByText("Frame style", { exact: true }).click();
  await page.getByLabel("Text alignment").selectOption("left");
  await page.getByLabel("Text placement").selectOption("bottom");
  await page.getByLabel("Border", { exact: true }).selectOption("gold");
  await button("Preview for Screen 1").click();
  await page.getByLabel(/Fade in from black/).check();
  await button(/^Show/, page.getByRole("dialog")).click();
  await page.waitForFunction(() =>
    window.actions.some((c) => c.action === "show" && c.fade === true),
  );
  const approved = await page.evaluate(
    () => window.actions.find((c) => c.action === "show").scene,
  );
  assert.equal(approved.version, 14);
  assert.deepEqual(approved.items[0].style, {
    border: "gold",
    align: "left",
    placement: "bottom",
  });
  await open(1400, "watch&visuals&count=1");
  await button("Now playing").click();
  const tools = page.getByLabel("Live table tools");
  await button("Tool colour", tools).click();
  if (process.env.CF_SCENE_SHOTS)
    await page.screenshot({ path: "src-tauri/target/tool-colours.png" });
  await button("Cyan").click();
  await page
    .getByRole("dialog", { name: "Tool colour" })
    .waitFor({ state: "hidden" });
  await button("Ping", tools).click();
  const surface = page.getByLabel("Ping screen");
  const ping = page
    .frameLocator('iframe[title="Live view of Screen 1"]')
    .locator("#pings > span");
  await surface.click({ position: { x: 65, y: 50 } });
  await surface.click({ position: { x: 165, y: 75 } });
  await ping.nth(1).waitFor();
  assert.equal(await ping.count(), 2);
  assert.deepEqual(
    await ping.first().evaluate((el) => {
      const style = getComputedStyle(el);
      return [style.position, style.pointerEvents];
    }),
    ["absolute", "none"],
  );
  assert.equal(
    await ping.first().evaluate((el) => getComputedStyle(el).color),
    "rgb(34, 211, 238)",
  );
  await page.waitForFunction(
    () =>
      window.actions.filter(
        (c) => c.mark?.kind === "ping" && c.color === "#22d3ee",
      ).length === 2,
  );
  if (process.env.CF_SCENE_SHOTS)
    await page.screenshot({ path: "src-tauri/target/scene-pings.png" });
  await ping.first().waitFor({ state: "detached", timeout: 5000 });
  await button("Tool colour", tools).click();
  await page.getByLabel("Custom tool colour").fill("#ab0123");
  await button(
    "Apply",
    page.getByRole("dialog", { name: "Tool colour" }),
  ).click();
  await button("Draw", tools).click();
  const draw = await box(page.getByLabel("Draw on screen"));
  await page.mouse.move(draw.x + 25, draw.y + 30);
  await page.mouse.down();
  await page.mouse.move(draw.x + 85, draw.y + 50, { steps: 15 });
  await page.mouse.up();
  await page.waitForFunction(() =>
    window.actions.some(
      (c) =>
        c.mark?.kind === "ink" &&
        c.mark.path.length >= 2 &&
        c.color === "#ab0123",
    ),
  );
  await button("Stop drawing").click();
  await button("Show pointer").click();
  await page.mouse.move(draw.x + 40, draw.y + 30);
  await page.waitForFunction(() =>
    window.actions.some(
      (c) =>
        c.action === "pointer" && c.point && !c.mark && c.color === "#ab0123",
    ),
  );
  await button("Timer", tools).click();
  const timerMenu = page.getByRole("dialog", { name: "Timer" });
  await timerMenu.getByLabel("Minutes").fill("60");
  await timerMenu.getByLabel("Seconds").fill("01");
  assert.ok(await button("Start timer", timerMenu).isDisabled());
  await timerMenu.getByLabel("Minutes").fill("0");
  await timerMenu.getByLabel("Seconds").fill("0");
  assert.ok(await button("Start timer", timerMenu).isDisabled());
  await timerMenu.getByLabel("Minutes").fill("2");
  await timerMenu.getByLabel("Seconds").fill("17");
  await button("Start timer", timerMenu).click();
  await page.waitForFunction(() =>
    window.actions.some(
      (c) => c.mark?.kind === "timer" && c.mark.seconds === 137,
    ),
  );
  await button(
    "Close",
    page.getByRole("dialog", { name: "Now playing" }),
  ).click();
  await page.waitForFunction(
    () =>
      window.actions.filter((c) => c.action === "pointer").at(-1)?.sample
        ?.op === "release",
  );
  assert.deepEqual(
    await page.evaluate(() =>
      window.actions.filter((c) => ["show", "updateLive"].includes(c.action)),
    ),
    [],
  );
  console.log(
    "Frame style, optional fade and temporary tools without scene writes",
  );
  await open(1400);
  await button("Queue").click();
  await button("New playlist").click();
  const playlist = page.getByRole("dialog");
  await playlist.getByLabel("Playlist name").fill("The crossing");
  await button("Add cue", playlist).click();
  await playlist.getByLabel("GM cue note").fill("Keep this secret");
  await button("Move cue 4 up", playlist).click();
  await button("Move cue 3 up", playlist).click();
  // Dragging the first cue to the end and back leaves the order as it was.
  const cueRows = playlist.locator("[data-sort-row]");
  const order = () =>
    cueRows.evaluateAll((rows) => rows.map((r) => r.dataset.sortRow));
  const dragCue = async (from, to, below) => {
    const grip = await cueRows
      .nth(from)
      .locator("[data-sort-handle]")
      .boundingBox();
    const over = await cueRows.nth(to).boundingBox();
    await page.mouse.move(grip.x + 5, grip.y + 5);
    await page.mouse.down();
    await page.mouse.move(grip.x + 5, grip.y + 20, { steps: 3 });
    await page.mouse.move(grip.x + 5, over.y + (below ? over.height - 3 : 3), {
      steps: 8,
    });
    await page.mouse.up();
  };
  const cueOrder = await order();
  assert.equal(cueOrder.length, 4);
  await dragCue(0, 3, true);
  assert.deepEqual(await order(), [...cueOrder.slice(1), cueOrder[0]]);
  await dragCue(3, 0, false);
  assert.deepEqual(await order(), cueOrder);
  await button("Save playlist", playlist).click();
  await playlist.waitFor({ state: "hidden" });
  await openTvCopy(page, button);
  if (process.env.CF_SCENE_SHOTS)
    await page.screenshot({ path: "src-tauri/target/running.png" });
  await button(/Open next · Hill road/).click();
  await button("Open TV copy").waitFor();
  const note = page.getByText(/GM only · Keep this secret/);
  await note.press("Enter");
  const cueNotes = page
    .getByRole("region", { name: "Queue" })
    .locator("details[open] p");
  assert.equal(await cueNotes.innerText(), "Keep this secret");
  await button("Library").click();
  await button("Queue").click();
  await note.waitFor();
  assert.equal(
    await page.evaluate(() => window.controller.state.getState().liveEdit),
    null,
  );
  await button(/Open next · Last ferry/).click();
  await button("The ferry", canvas).waitFor();
  assert.deepEqual(
    await page.evaluate(() =>
      window.actions.filter((c) => ["show", "updateLive"].includes(c.action)),
    ),
    [],
  );
  await page.getByLabel("Visible text").fill("Private version");
  await button(/Open previous · Hill road/).click();
  await button("Stay", playlist).click();
  await button("Private version", canvas).waitFor();
  await button("Preview for Screen 1").click();
  await button(/^Show/, playlist).click();
  await page.waitForFunction(() =>
    window.actions.some((c) => c.action === "show"),
  );
  const show = await page.evaluate(() =>
    window.actions.find((c) => c.action === "show"),
  );
  assert.equal(show.target, 1);
  assert.ok(!JSON.stringify(show).includes("Keep this secret"));
  assert.equal(
    await page.evaluate(
      () => window.controller.state.getState().status.screens[1].sceneId,
    ),
    "road",
  );
  console.log(
    "Private queue, repeated cues, dirty navigation, explicit single-screen presentation",
  );
  await button("Edit playlist").click();
  await playlist
    .getByLabel("Session", { exact: true })
    .selectOption("crossing");
  await page.evaluate(() => (window.beatFailure = true));
  await button("Save missing beat IDs", playlist).click();
  await playlist.getByText("Session was edited elsewhere").waitFor();
  assert.equal(await playlist.getByLabel("Session beat").inputValue(), "");
  assert.equal(
    await playlist.getByLabel("Session beat").getByRole("option").count(),
    1,
  );
  await page.evaluate(() => (window.beatFailure = false));
  await button("Save missing beat IDs", playlist).click();
  await playlist.getByLabel("Session beat").selectOption("stable");
  await page.evaluate(() => {
    window.playlists[0].revision = "other";
    window.playlists[0].name = "Another GM";
    window.dispatchEvent(new Event("focus"));
  });
  await button("Save as new playlist", playlist).waitFor();
  await playlist.getByLabel("Playlist name").fill("My crossing");
  await button("Save as new playlist", playlist).click();
  await playlist.waitFor({ state: "hidden" });
  const lists = await page.evaluate(() => structuredClone(window.playlists));
  assert.equal(lists.length, 2);
  assert.equal(lists[0].name, "Another GM");
  assert.equal(lists[0].revision, "other");
  assert.equal(lists[1].data.cues[0].beatId, "stable");
  assert.ok(!JSON.stringify(lists[1]).includes("Private session field"));
  console.log(
    "Beat links wait for a successful session save and a conflicting playlist edit keeps both versions",
  );
  await open(390, "template&limit", 680);
  await button("Choose map", canvas).tap();
  await button("The coast", playlist).tap();
  await button("Choose portrait", canvas).tap();
  await button("Guide", playlist).tap();
  assert.equal(await canvas.getByRole("button").count(), 2);
  await button("Undo").tap();
  await button("Choose portrait", canvas).waitFor();
  await button("The coast", canvas).waitFor();
  await button("Redo").tap();
  await button("Preview for Screen 1").tap();
  const checked = await page.evaluate(
    () => window.actions.find((c) => c.action === "preview").scene,
  );
  assert.equal(checked.items.length, 16);
  assert.equal(checked.items[0].sourceId, "map");
  assert.equal(checked.items[1].sourceId, "npc");
  await button("Blank all screens", playlist).tap();
  await page.waitForFunction(() =>
    window.actions.some((c) => c.action === "blank" && c.target === 0),
  );
  assert.equal(
    await page.evaluate(() => window.actions.some((c) => c.action === "show")),
    false,
  );
  console.log(
    "Touch fills both empty slots at the layer limit and can Blank without publishing",
  );
  await open(390, "", 670);
  await openTvCopy(page, button);
  await button("Add item").click();
  await button("Text", playlist).click();
  await playlist.getByLabel("New caption").fill("Still private");
  const emergency = button("Blank all screens", playlist);
  await emergency.focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() =>
    window.actions.some((c) => c.action === "blank" && c.target === 0),
  );
  assert.equal(
    await playlist.getByLabel("New caption").inputValue(),
    "Still private",
  );
  assert.equal(
    await page.evaluate(() =>
      window.actions.some((c) => c.action === "updateLive"),
    ),
    false,
  );
  console.log("In-dialog keyboard Blank all leaves the caption unsent");
  await open(390, "", 700);
  await openTvCopy(page, button);
  await button("Inspector").tap();
  await page.getByLabel("Visible text").focus();
  // A short visual viewport approximates the space left by the keyboard.
  await page.setViewportSize({ width: 390, height: 370 });
  const target = button("Open TV copy");
  await target.waitFor();
  for (const node of [
    canvas,
    target,
    button("Blank Screen 1"),
    button("Preview for Screen 1"),
  ]) {
    const rect = await box(node);
    assert.ok(
      rect.height > 10 && rect.y >= 0 && rect.y + rect.height <= 371,
      JSON.stringify(rect),
    );
  }
  await button("Blank Screen 1").tap();
  await page.waitForFunction(() =>
    window.actions.some((c) => c.action === "blank" && c.target === 1),
  );
  console.log(
    "Touch can blank the live target with a 370px-high inspector viewport",
  );
  await checkSceneVisuals({ page, open, button, canvas });
  await checkEffectLibrary({ page, open, button });
  await checkCueGroups({ page, open, button });
  await checkPlayingControls({ open, page, button });
  await checkEncounter(page, modules);
  assert.deepEqual(errors, []);
  await checkMaps(browser);
  await checkMapDrawing(browser);
  await checkGmPage(browser);
} catch (e) {
  // Preserve the failing assertion even if the page is mid-navigation.
  try {
    console.error((await page.locator("body").innerText()).slice(-1200));
    await page.screenshot({ path: "src-tauri/target/fixture-failure.png" });
  } catch (captureError) {
    console.error("Could not capture the scene fixture", captureError);
  }
  throw e;
} finally {
  await browser.close();
}
