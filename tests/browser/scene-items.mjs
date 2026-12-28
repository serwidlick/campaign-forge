import { openTvCopy } from "./scene-harness.mjs";
import assert from "node:assert/strict";

export async function checkSceneItems({ page, open, button, canvas }) {
  const inspector = page.getByRole("complementary", {
    name: "Scene inspector",
  });
  const dialog = page.getByRole("dialog");
  const summary = (hasText) => inspector.locator("summary").filter({ hasText });
  const select = async (kind, name) => {
    await button("Add item").click();
    await button(kind, dialog).click();
    await button(name, dialog).click();
    await dialog.waitFor({ state: "hidden" });
  };

  await open(1280, "media&items", 780);
  const bounds = await canvas.boundingBox();
  await select("Turn order", "At the harbour");
  const order = button("At the harbour", canvas);
  await order.getByText("TURN ORDER", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.turnReads), 1);
  assert.equal(
    await button("Side panel", inspector).getAttribute("aria-pressed"),
    "true",
  );
  // Folded, Background still says the turn board is transparent.
  assert.match(await summary(/^Background/).innerText(), /Transparent/);
  assert.equal(await button("Start encounter", inspector).count(), 0);
  await page.evaluate(() => window.fixtureTurn("start"));
  await inspector.getByText(/Now .*Mira/).waitFor();
  assert.equal(await button("Previous turn", inspector).count(), 0);
  await page.evaluate(() => window.fixtureTurn("next"));
  await inspector.getByText(/Now .*Masked rider/).waitFor();
  assert.equal(await order.getByText("NOW", { exact: true }).count(), 1);
  assert.doesNotMatch(
    await canvas.textContent(),
    /Secret identity|Hidden ambush|GM plans|Round/,
  );
  await page.evaluate(() => window.fixtureTurn("next"));
  await inspector.getByText("No public turn").waitFor();
  assert.equal(await order.getByText("NOW", { exact: true }).count(), 0);
  await page.evaluate(() => window.fixtureTurn("previous"));
  await inspector.getByText(/Now .*Masked rider/).waitFor();
  assert.equal(await page.evaluate(() => window.encounterFile.turn), 1);
  const reads = await page.evaluate(() => window.turnReads);
  await button("Bottom strip", inspector).click();
  const strip = await order.boundingBox();
  assert.equal(strip.width, bounds.width);
  assert.ok(strip.height < bounds.height / 3);
  assert.deepEqual(await canvas.boundingBox(), bounds);
  await button("Undo").click();
  assert.equal(
    await button("Side panel", inspector).getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(await page.evaluate(() => window.turnReads), reads);
  await button("Save scene").click();
  await page.waitForFunction(() => window.lastSavedScene);
  const saved = await page.evaluate(() => window.lastSavedScene);
  assert.equal(saved.items.at(-1).sourceId, "encounter");
  assert.doesNotMatch(
    JSON.stringify(saved),
    /Masked rider|Hidden ambush|Secret identity|GM plans/,
  );

  await open(897, "items&privateSources", 720);
  await openTvCopy(page, button);
  await select("Turn order", "At the harbour");
  await inspector.getByText(/Run turns in Now playing/).waitFor();
  assert.equal(await button("Start encounter", inspector).count(), 0);
  assert.equal(
    await page.evaluate(() => window.encounterFile.status),
    "planned",
  );
  assert.equal(
    await inspector.evaluate((el) => el.scrollWidth - el.clientWidth),
    0,
  );

  await open(390, "items&privateSources");
  await button("Add item").tap();
  await button("Handout", dialog).tap();
  await button(/The crossing/, dialog).waitFor();
  await button(/Covered island/, dialog).waitFor();
  await dialog.getByLabel("Hide unavailable").check();
  assert.equal(await button(/Covered island/, dialog).count(), 0);
  assert.ok(await button("The crossing", dialog).isEnabled());
  await button("The coast", dialog).tap();
  await canvas.getByText("The last ferry leaves at dusk.").waitFor();
  await button("Inspector").tap();
  await inspector
    .locator("summary")
    .filter({ hasText: /Public text/ })
    .tap();
  await inspector.getByText(/The last ferry/).waitFor();
  assert.equal(
    await inspector.evaluate((el) => el.scrollWidth - el.clientWidth),
    0,
  );

  await open(1280, "picture");
  await button(/^Last ferry/).click();
  await summary(/^Picture focus/).click();
  const slider = inspector.getByRole("slider", { name: /Zoom/ });
  await slider.press("End");
  const focus = button("Picture focus", inspector);
  await focus.click({ position: { x: 15, y: 30 } });
  await focus.press("ArrowRight");
  await button("Save scene").click();
  await page.waitForFunction(() => window.lastSavedScene);
  const crop = await page.evaluate(() => window.lastSavedScene.items[0].view);
  assert.equal(crop.zoom, 8);
  assert.ok(crop.center.every((n) => n > 0 && n < 0.5));
  await button("Choose image", inspector).click();
  await dialog.getByLabel("Keep framing").check();
  await button("Import or review pictures", dialog).click();
  await page.getByRole("dialog", { name: "Screen pictures" }).waitFor();
  await button("Close", dialog).click();
  assert.ok(await dialog.getByLabel("Keep framing").isChecked());
  await button("Close", dialog).click();
  await button("Choose image", inspector).click();
  assert.ok(!(await dialog.getByLabel("Keep framing").isChecked()));
  await button("Close", dialog).click();
  await button("Reset view", inspector).click();
  assert.equal(await slider.inputValue(), "1");
  assert.ok(await focus.isDisabled());
  await select("Portrait", "Guide");
  await summary(/^Picture focus/).click();
  await slider.press("ArrowRight");
  assert.equal(await slider.inputValue(), "1.1");
  await open(897, "items&camera&privateSources", 820);
  await select("Map", "The coast");
  await button("The coast", canvas).waitFor();
  const layers = inspector.getByRole("group", { name: "Scene layers" });
  await select("Battle map", "At the harbour");
  await select("Turn order", "At the harbour");
  const battleLabel = "Battle map · At the harbour";
  const turnLabel = "Turn order · At the harbour";
  const battle = button(battleLabel, canvas);
  await button("Hide " + turnLabel, layers).tap();
  await button(turnLabel, canvas).waitFor({ state: "hidden" });
  await button(battleLabel, layers).tap();
  await summary(/^Battle map controls/).click();
  await button("Enlarge board", inspector).tap();
  assert.equal(await slider.inputValue(), "2");
  assert.equal(await summary(/^Camera bookmarks/).count(), 0);
  await inspector.getByLabel(/Lock frame/).check();
  assert.ok(await button("Side panel", inspector).isDisabled());
  await button("Interact").tap();
  await battle.press("ArrowLeft");
  await battle.press("+");
  assert.equal(await slider.inputValue(), "2.5");
  await button("Save scene").click();
  await page.waitForFunction(() => window.lastSavedScene);
  const savedBattle = await page.evaluate(() =>
    window.lastSavedScene.items.find((i) => i.kind === "battle"),
  );
  assert.equal(savedBattle.sourceId, "encounter");
  assert.equal(savedBattle.frameLocked, true);
  assert.ok(savedBattle.view.center[0] > 0.5);
  assert.equal(await page.evaluate(() => window.battleReads), 1);
  await button("Reset view").tap();
  assert.equal(await slider.inputValue(), "1");
  await button("Arrange").tap();
  await button("Reveal " + turnLabel, layers).tap();
  await button(turnLabel, canvas).waitFor();
  assert.equal(
    await inspector.evaluate((el) => el.scrollWidth - el.clientWidth),
    0,
  );

  await open(897, "items&camera&smallGrid");
  await select("Battle map", "At the harbour");
  await inspector.getByText("Small grid").waitFor();
  await summary(/^Battle map controls/).click();
  await inspector.getByText(/^1\.63 px per cell/).waitFor();
  await button("Enlarge board", inspector).click();
  await inspector.getByText(/^2\.12 px per cell/).waitFor();
  assert.equal(await slider.inputValue(), "1.3");
  assert.equal(await inspector.getByText("Small grid").count(), 0);
  // The host counts the tokens nobody ticked. Say why they are plain discs.
  await inspector.getByText(/^3 tokens have no name or portrait/).waitFor();
  await summary(/^Battle map controls/).click();
  await inspector.getByText("3 blank tokens").waitFor();

  await open(1280, "items&camera&privateSources");
  await select("Portrait", "Guide");
  await select("Portrait", "Guide");
  const portrait = button("Portrait 2 · Guide", canvas);
  await button("Lock Portrait 1 · Guide", layers).click();
  assert.ok(await button("Hide Portrait 1 · Guide", layers).isDisabled());
  await button("Portrait 2 · Guide", layers).click();
  await button("Layer options", inspector).click();
  await page.getByRole("menuitem", { name: "Send backward" }).click();
  const samePortrait = async () => {
    assert.equal(await portrait.getAttribute("aria-pressed"), "true");
    assert.equal(
      await button("Portrait 2 · Guide", layers).getAttribute("aria-pressed"),
      "true",
    );
    assert.ok(await button("Hide Portrait 1 · Guide", layers).isDisabled());
    await inspector
      .getByRole("heading", { name: "Portrait 2 · Guide" })
      .waitFor();
  };
  await samePortrait();
  await button("Hide Portrait 2 · Guide", layers).click();
  await portrait.waitFor({ state: "hidden" });
  await button("Undo").click();
  await samePortrait();
  await button("Undo").click();
  await samePortrait();
  await button("Redo").click();
  await samePortrait();
  await button("Undo").click();
  await button("Interact").click();
  await portrait.press("+");
  await portrait.press("ArrowUp");
  await button("Arrange").click();
  await button("Choose portrait", inspector).click();
  const alternative = button("Lookout", dialog);
  await alternative.focus();
  await dialog.getByRole("img", { name: "Lookout" }).waitFor();
  await dialog.getByLabel("Keep framing").check();
  await alternative.click();
  await button("Undo").click();
  await portrait.waitFor();
  await button("Portrait 1 · Guide", layers).focus();
  await page.keyboard.press("Enter");
  assert.equal(
    await button("Portrait 1 · Guide", canvas).getAttribute("aria-pressed"),
    "true",
  );
  await button("Redo").click();
  await button("Lookout", canvas).waitFor();
  await button("Save scene").click();
  await page.waitForFunction(() => window.lastSavedScene);
  const replacement = await page.evaluate(() =>
    window.lastSavedScene.items.at(-1),
  );
  assert.equal(replacement.sourceId, "second-npc");
  assert.equal(replacement.view.zoom, 1.25);
  assert.ok(replacement.view.center[1] > 0.5);
  console.log(
    "Public turn boards, encounter controls, handouts, frame presets and picture focus passed",
  );
}
