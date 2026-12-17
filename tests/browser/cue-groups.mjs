import assert from "node:assert/strict";

export async function checkCueGroups({ open, page, button }) {
  const cuesTab = page.getByRole("tab", { name: "Cues", exact: true });
  const panel = page.getByRole("tabpanel", { name: "Cues", exact: true });
  const add = (name) => button("Add " + name + " · Built-in", panel);
  const name = page.getByLabel("Cue group name", { exact: true });
  const section = (label) =>
    panel.getByRole("region", { name: label, exact: true });
  const rows = (group) =>
    section(group).locator("[data-sort-rows] strong").allTextContents();
  const drag = async (from, to, ratio = 0.5, cancel = false) => {
    await from.scrollIntoViewIfNeeded();
    const a = await from.boundingBox(),
      b = await to.boundingBox();
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height * ratio, {
      steps: 10,
    });
    await page.locator("[data-drag-preview]").waitFor({ state: "visible" });
    if (cancel) await page.keyboard.press("Escape");
    await page.mouse.up();
  };
  await open(1320, "media&visuals&cueGroups");
  await page.getByRole("tab", { name: "Audio", exact: true }).click();
  await page
    .getByRole("tab", { name: "Audio", exact: true })
    .press("ArrowRight");
  await panel.waitFor();
  assert.equal(await button("Undo").isDisabled(), true);
  await add("Snowfall").click();
  await button("New group").click();
  await name.last().fill("Storm");
  await name.last().press("Enter");
  for (const invalid of ["   ", " SINGLE CUES "]) {
    await name.last().fill(invalid);
    assert.equal(await name.last().getAttribute("aria-invalid"), "true");
    await name.last().blur();
    assert.equal(await name.last().inputValue(), "Storm");
  }
  assert.deepEqual(await rows("Single cues"), ["Snowfall"]);
  const empty = button("Drop cues here or add effects", section("Storm"));
  await drag(add("Rain"), empty);
  await drag(add("Thunder"), button("Move cue Rain"), 0.12);
  assert.deepEqual(await rows("Storm"), ["Thunder", "Rain"]);
  await drag(button("Move cue Rain"), button("Move cue Thunder"), 0.25, true);
  assert.deepEqual(await rows("Storm"), ["Thunder", "Rain"]);
  await drag(button("Move cue Rain"), button("Move cue Thunder"), 0.25);
  await button("Collapse Storm").click();
  await drag(button("Move cue Snowfall"), button("Expand Storm"));
  assert.deepEqual(await rows("Storm"), ["Rain", "Thunder", "Snowfall"]);
  await button("Undo").click();
  assert.deepEqual(await rows("Single cues"), ["Snowfall"]);
  await button("Redo").click();
  await drag(button("Move group Storm"), button("Collapse Single cues"));
  assert.equal(await name.first().inputValue(), "Storm");
  await button("Move cue Snowfall").press("ArrowRight");
  assert.deepEqual(await rows("Single cues"), ["Snowfall"]);
  await page.keyboard.press("ArrowLeft");
  assert.deepEqual(await rows("Storm"), ["Rain", "Thunder", "Snowfall"]);
  await button("Try all in Storm").click();
  const trials = panel.locator("[data-visual-trial]");
  await trials.nth(2).waitFor();
  assert.deepEqual(
    await trials.evaluateAll((els) => els.map((el) => el.dataset.visualTrial)),
    ["atmosphere", "thunder", "rain"],
    "Weather is prepended on the display, leaving the first cue on top",
  );
  const bolt = await trials
    .nth(1)
    .locator('[data-effect="thunder"]')
    .first()
    .elementHandle();
  const snow = trials.locator('[data-effect="atmosphere"]');
  const opacity = await snow.evaluate((el) => el.style.opacity);
  await panel
    .getByRole("slider", { name: "Thunder strength" })
    .press("ArrowRight");
  await panel
    .getByRole("slider", { name: "Snowfall strength" })
    .press("ArrowRight");
  assert.ok(
    await bolt.evaluate((el) => el.isConnected),
    "Keep the same lightning strike",
  );
  assert.notEqual(await snow.evaluate((el) => el.style.opacity), opacity);
  assert.equal(await trials.count(), 3);
  await button("Stop Storm").click();
  assert.equal(await trials.count(), 0);
  await button("Try all in Storm").click();
  await trials.nth(2).waitFor();
  await button("Try all in Storm").waitFor({ timeout: 6500 });
  assert.equal(await trials.count(), 0);
  await add("Embers").click();
  assert.ok(await button("Try all in Storm").isDisabled());
  await button("Combine as layers").click();
  await button("Combine").click();
  assert.deepEqual(await rows("Single cues"), ["Snowfall", "Embers"]);
  assert.deepEqual(await rows("Storm"), [
    "Rain",
    "Thunder",
    "Snowfall + Embers",
  ]);
  await button("Collapse Single cues").click();
  await button("Duplicate cue").click();
  await page.getByLabel("Move to group").selectOption({ label: "Single cues" });
  await button("Done").click();
  assert.deepEqual(await rows("Single cues"), [
    "Snowfall",
    "Embers",
    "Snowfall + Embers (copy)",
  ]);
  await button("Cue settings").click();
  assert.equal(
    await page.getByLabel("GM name").inputValue(),
    "Snowfall + Embers (copy)",
  );
  await button("Done").click();
  await button("Save scene").click();
  await page.waitForFunction(() => !!window.lastSavedScene);
  const saved = await page.evaluate(() => window.lastSavedScene);
  assert.equal(saved.version, 12);
  assert.deepEqual(
    saved.visualCueGroups.map((g) => [g.name, g.mode]),
    [
      ["Storm", "together"],
      ["Single cues", "individual"],
    ],
  );
  assert.deepEqual(
    saved.visualCues.map((c) => c.groupId),
    saved.visualCueGroups.flatMap((g) => [g.id, g.id, g.id]),
  );
  assert.equal(saved.visualCues[2].recipe.layers.length, 2);
  assert.equal(new Set(saved.visualCues.map((c) => c.id)).size, 6);
  assert.ok(
    !(await page.evaluate(() =>
      window.actions.some(
        (c) => c.action === "triggerVisual" || c.action === "show",
      ),
    )),
  );
  await button("Create effect", panel).click();
  await page
    .getByRole("dialog", { name: "Effect library" })
    .getByLabel("Particle template")
    .waitFor();
  await page.keyboard.press("Escape");
  const gallery = page.getByRole("dialog", { name: "Effect library" });
  await gallery.waitFor({ state: "hidden" });
  await drag(add("Title"), button("Move cue Thunder"), 0.15);
  assert.ok(await button("Add to scene", gallery).isDisabled());
  await button("Cancel", gallery).click();
  assert.deepEqual(await rows("Storm"), [
    "Rain",
    "Thunder",
    "Snowfall + Embers",
  ]);
  await drag(add("Title"), button("Move cue Thunder"), 0.15);
  await gallery.getByLabel("Player text").fill("The storm breaks");
  await button("Add to scene", gallery).click();
  await button("Done").click();
  assert.deepEqual(await rows("Storm"), [
    "Rain",
    "Title",
    "Thunder",
    "Snowfall + Embers",
  ]);
  for (const width of [897, 390, 320]) {
    await open(width, "visuals&cueGroups");
    await cuesTab.tap();
    await button("New group").tap();
    await name.fill("Winter");
    await add("Snowfall").tap();
    await panel.getByLabel("Winter playback").selectOption("individual");
    assert.deepEqual(await rows("Winter"), ["Snowfall"]);
    assert.equal(await button("Try all in Winter").count(), 0);
    await button("Try Snowfall").tap();
    await trials.first().waitFor();
    assert.ok(
      await panel.evaluate((n) => n.scrollWidth <= n.clientWidth + 1),
      "Cues fit at " + width,
    );
    await page.getByRole("tab", { name: "Scene", exact: true }).tap();
    assert.equal(await page.locator("[data-visual-trial]").count(), 0);
  }
  console.log(
    "Cues · drag, regroup, trial, combine, duplicate, save and touch controls",
  );
}
