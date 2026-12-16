// Real pointer, keyboard and focus checks against a synthetic campaign.
// Intercept every request in process. No table, vault or listening port.
import assert from "node:assert/strict";
import { launchBrowser, mount } from "./harness.mjs";
import { checkMaps } from "./maps.mjs";
import { checkSceneControls } from "./scene-controls.mjs";
import { checkSceneQueue } from "./scene-queue.mjs";
import { checkSceneFog } from "./scene-fog.mjs";
import { checkSceneInspector } from "./scene-inspector.mjs";
import { checkSceneItems } from "./scene-items.mjs";
import { checkSceneMedia, unfold } from "./scene-media.mjs";
import { checkNowPlayingPreview } from "./now-playing-preview.mjs";
import { checkSceneVisuals } from "./scene-visuals.mjs";
import { checkEncounter } from "./encounter.mjs";

const platform =
  'export const inTauri=new URLSearchParams(location.search).has("media"),isMobile=false,pickFile=async()=>undefined;';
const modules = {
  // Exercise the production host-only media wrappers with fake native plugins.
  "@/lib/tauri": `export { canManageMedia, pickSceneMedia, sceneImportSize, importSceneMedia, removeSceneClip, sceneClipUrl, sceneCutUrl, prepareSceneClip, approveSceneCut, removeSceneCut } from "@/lib/tauri.ts";
   export const table={}, sceneCommand=input=>window.project(input),errorMessage=e=>e.message||String(e),storage={
   readAsset:async path=>window.readAsset(path),
   readElement:async id=>structuredClone(id==="encounter" ? window.encounterFile : window.sessionFile),
   saveElement:async input=>window.saveEncounter(input),
   onFilesChanged:async callback=>{
     const listener=event=>callback(event.detail);
     window.addEventListener("fixture-change",listener);
     return ()=>window.removeEventListener("fixture-change",listener);
   }};`,
  "@/lib/platform": platform,
  "./platform": platform,
  "@tauri-apps/api/core": `export class Channel {}
    export class Resource {}
    export const invoke=(...args)=>window.mediaCommand(...args),
      convertFileSrc=(...args)=>window.mediaUrl(...args);`,
  "@tauri-apps/plugin-dialog":
    "export const open=async()=>window.pickedFiles.splice(0);",
  "@tauri-apps/api/webview": `export const getCurrentWebview=()=>({
    onDragDropEvent:async listener=>{
      window.dropMedia=listener;
      return ()=>{ if(window.dropMedia===listener) delete window.dropMedia; };
    }
  });`,
};
const browser = await launchBrowser();
const page = await browser.newPage({ hasTouch: true });
page.setDefaultTimeout(4000);
const errors = [];
page.on("pageerror", (e) => {
  console.error(e);
  errors.push(e.message);
});
await mount(page, "tests/browser/scene-fixture.jsx", modules);
const button = (name, area = page) =>
  area
    .getByRole("button", { name, exact: typeof name === "string" })
    .filter({ visible: true })
    .first();
const canvas = page.locator("[data-scene-canvas]");
const box = async (node) => await node.boundingBox();
async function open(width, query = "", height = 820) {
  await page.setViewportSize({ width, height });
  await page.goto("http://127.0.0.1/?" + query);
  await canvas.waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(120);
}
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
    await button("Edit live").click();
    await button("Stop live").waitFor();
    await button("Add item").click();
    await button("Text", dialog).click();
    await dialog.getByLabel("New caption").fill("A new clue");
    await button("Blank all", dialog).waitFor();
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
    await page.waitForFunction(() =>
      window.actions.some((c) => c.action === "updateLive"),
    );
    const frames = await page.evaluate(() =>
      window.actions.filter((c) => c.action === "updateLive"),
    );
    assert.equal(frames.length, 1);
    assert.equal(frames[0].scene.items[1].text, "A new clue");
    await canvas.waitFor();
    assert.ok((await box(canvas)).height >= 45);
    await button("Stop live").waitFor();
    if (process.env.CF_SCENE_SHOTS)
      await page.screenshot({
        path: "src-tauri/target/live-" + width + ".png",
      });
    await page.getByLabel("Visible text").fill("Edited");
    await page.waitForFunction(
      () =>
        window.actions.filter((c) => c.action === "updateLive").length === 2,
    );
    await button("Stop live").click();
    console.log(width + "px · preview, live captions, inspector and stop");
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
  await button("Edit live").click();
  await button("Stop live").waitFor();
  await button("Add item").click();
  const picker = page.getByRole("dialog");
  await button("Map", picker).click();
  await page.evaluate(() => (window.artChanged = true));
  await button("The coast", picker).click();
  await picker.getByText(/no longer available/).waitFor();
  assert.equal(
    await page.evaluate(() =>
      window.actions.some((c) => c.action === "updateLive"),
    ),
    false,
  );
  await page.keyboard.press("Escape");
  await button("Stop live").waitFor();
  await button("Old road", canvas).waitFor();
  await page.getByLabel("Visible text").fill("Only copy");
  await page.waitForFunction(() =>
    window.actions.some((c) => c.action === "updateLive"),
  );
  await button("Stop live").click();
  await page.evaluate(async () => {
    const { status } = window.controller.state.getState();
    await window.controller.select(status, 2);
    window.delayEntry = true;
  });
  await button("Edit live").click();
  await page.waitForFunction(() => !!window.dropFirst);
  await page.evaluate(() => window.dropFirst());
  await button("Save as new scene", picker).waitFor();
  await button("Blank all", picker).click();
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
    "Disconnect clears private previews, rejected swaps preserve live editing and a delayed entry protects the only copy",
  );
  for (const width of [390, 1280]) {
    await open(width, "liveMap&details&count=1", 770);
    const footer = page.getByRole("region", { name: "On screen" });
    const preview = button("Preview for Screen 1");
    const geometry = () =>
      Promise.all([canvas, footer, button("Edit live"), preview].map(box));
    const before = await geometry();
    assert.ok(before.every(Boolean));
    await button("Edit live").click();
    await button("Stop live").waitFor();
    assert.deepEqual(
      await Promise.all([canvas, footer].map(box)),
      before.slice(0, 2),
      "Entering live moved the editor at " + width,
    );
    // A host redraw interrupts live editing and makes the local copy stale.
    await page.evaluate(() => window.refreshPicture());
    const warning = footer.getByText(/The live picture changed/);
    await warning.waitFor();
    await footer
      .getByText(/Live editing stopped because the screen changed/)
      .waitFor();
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
    await button("Dismiss", footer).click();
    assert.deepEqual(await geometry(), before);
    await button("Dismiss live copy warning", footer).click();
    await warning.waitFor({ state: "hidden" });
    assert.deepEqual(await geometry(), before);
    await preview.click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText(/The live picture changed/).waitFor();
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
  await checkSceneControls({ page, open, button, canvas });
  await checkSceneQueue({ page, open, button, canvas });
  await checkSceneFog({ page, open, button, canvas });
  await checkSceneInspector({ page, open, button, canvas });
  await checkSceneItems({ page, open, button, canvas });
  await checkSceneMedia({ page, open, button });
  await checkNowPlayingPreview({ page, open, button });
  await open(1400, "library");
  const roadEntry = button(/^Hill road/);
  await roadEntry.locator("img").waitFor();
  await button("Edit live").click();
  await button("Stop live").waitFor();
  const calls = await page.evaluate(() => window.thumbnails.total);
  await button(/^Road stop 99/).scrollIntoViewIfNeeded();
  await page.waitForTimeout(250);
  assert.equal(await page.evaluate(() => window.thumbnails.total), calls);
  await page.evaluate(() => (window.holdThumbnail = true));
  await button("Stop live").click();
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
    "A 103-scene library defers thumbnails during live edits and ignores a revoked response",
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
  await button("Edit live").click();
  await button("Stop live").waitFor();
  await unfold(page, "Shared map details");
  await pins.uncheck();
  await routes.uncheck();
  await territories.uncheck();
  await page.waitForFunction(() =>
    window.actions.some(
      (c) =>
        c.action === "updateLive" && c.scene.items[0].annotations === false,
    ),
  );
  // Hold both checks so a second click must include the pending first click.
  await page.evaluate(() => {
    window.actions.length = 0;
    window.mapChecks = [];
    const project = window.project;
    window.project = async (input) => {
      if (input.action === "checkLayer")
        await new Promise((finish) =>
          window.mapChecks.push({ details: input.item.annotations, finish }),
        );
      return project(input);
    };
  });
  await pins.check();
  await routes.check();
  const pinsOnly = { pins: true, routes: false, territories: false };
  const both = { ...pinsOnly, routes: true };
  assert.deepEqual(
    await page.evaluate(() => window.mapChecks.map((check) => check.details)),
    [pinsOnly, both],
  );
  await page.evaluate(() => window.mapChecks[0].finish());
  assert.ok(await pins.isChecked());
  assert.ok(await routes.isChecked());
  assert.equal(await harbour.count(), 0);
  await page.evaluate(() => window.mapChecks[1].finish());
  await harbour.waitFor();
  await coast.waitFor();
  assert.equal(await forest.count(), 0);
  await page.waitForFunction(() =>
    window.actions.some((c) => c.action === "updateLive"),
  );
  assert.deepEqual(
    await page.evaluate(() =>
      window.actions
        .filter((c) => c.action === "updateLive")
        .map((c) => c.scene.items[0].annotations),
    ),
    [both],
  );
  console.log("Overlapping map checks publish only the final live selection");
  await open(1400, "template&legacyMap");
  await page.getByText("Campaign sources", { exact: true }).click();
  await button("The coast").dragTo(button("Choose map", canvas));
  await button("The coast", canvas).waitFor();
  await unfold(page, "Map details");
  await page.getByLabel("Shared pins, routes and territories").waitFor();
  assert.equal(await details.count(), 0);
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
  assert.equal(approved.version, 2);
  assert.deepEqual(approved.items[0].style, {
    border: "gold",
    align: "left",
    placement: "bottom",
  });
  await open(1400);
  await button("Edit live").click();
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
  const ping = page.locator(".scene-ping");
  await surface.click({ position: { x: 65, y: 50 } });
  await surface.click({ position: { x: 165, y: 75 } });
  assert.equal(await ping.count(), 2);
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
  const draw = await box(canvas);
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
  await button("Stop live").click();
  await page.waitForFunction(
    () =>
      window.actions.at(-1)?.action === "pointer" &&
      window.actions.at(-1).point === null,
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
  await button("Save playlist", playlist).click();
  await playlist.waitFor({ state: "hidden" });
  await button("Edit live").click();
  await button("Stop live").waitFor();
  if (process.env.CF_SCENE_SHOTS)
    await page.screenshot({ path: "src-tauri/target/running.png" });
  await button(/Open next · Hill road/).click();
  await button("Edit live").waitFor();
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
  await button("Blank all", playlist).tap();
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
  await button("Edit live").click();
  await button("Add item").click();
  await button("Text", playlist).click();
  await playlist.getByLabel("New caption").fill("Still private");
  const emergency = button("Blank all", playlist);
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
  await button("Edit live").tap();
  await button("Inspector").tap();
  await page.getByLabel("Visible text").focus();
  // A short visual viewport approximates the space left by the keyboard.
  await page.setViewportSize({ width: 390, height: 370 });
  const target = page.getByText("Live · Screen 1", { exact: true });
  await target.waitFor();
  for (const node of [
    canvas,
    target,
    button("Blank Screen 1"),
    button("Stop live"),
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
  await checkEncounter(page, modules);
  assert.deepEqual(errors, []);
  await checkMaps(browser);
} catch (e) {
  console.error((await page.locator("body").innerText()).slice(-1200));
  await page.screenshot({ path: "src-tauri/target/fixture-failure.png" });
  throw e;
} finally {
  await browser.close();
}
