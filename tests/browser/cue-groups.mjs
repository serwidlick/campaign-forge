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
    await page
      .locator("[data-drag-preview]:not([hidden])")
      .waitFor({ state: "visible" });
    if (cancel) await page.keyboard.press("Escape");
    await page.mouse.up();
  };
  await open(1320, "media&visuals&cueGroups");
  await page.getByRole("tab", { name: "Audio", exact: true }).click();
  await page
    .getByRole("tab", { name: "Audio", exact: true })
    .press("ArrowRight");
  await panel.waitFor();
  const reuse = panel.getByLabel("Reuse group", { exact: true });
  assert.equal(await reuse.count(), 0);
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
  const bolts = panel.locator('[data-visual-trial="thunder"]');
  const bolt = await bolts.first().elementHandle();
  const snow = panel.locator('[data-visual-trial="atmosphere"]');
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
  const storm = ["Rain", "Thunder", "Snowfall", "Embers"];
  assert.equal(await button("Combine as layers").count(), 0);
  await button("Try all in Storm").click();
  await trials.nth(3).waitFor();
  assert.deepEqual(
    await trials.evaluateAll((els) => els.map((el) => el.dataset.visualTrial)),
    ["atmosphere", "atmosphere", "thunder", "rain"],
  );
  await button("Stop Storm").click();
  assert.deepEqual(await rows("Storm"), storm);
  await add("Thunder").click();
  // The CSS renderer exposes its screen wash in the DOM. Exercise that
  // path deterministically even on machines with WebGL available.
  const webgl = await page.evaluateHandle(() => {
    const original = window.WebGLRenderingContext;
    window.WebGLRenderingContext = undefined;
    return original;
  });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await button("Try all in Storm").click();
  await trials.nth(4).waitFor();
  assert.equal(await bolts.count(), 2);
  assert.equal(
    await trials.evaluateAll(
      (els) => new Set(els.map((el) => el.parentNode)).size,
    ),
    1,
    "All drawings share a surface for the weather raster budget",
  );
  assert.equal(await bolts.locator("[data-weather-flash]").count(), 1);
  assert.equal(
    await bolts.last().locator("[data-weather-flash]").count(),
    1,
    "Only the first added Thunder may flash even though weather draws in reverse order",
  );
  await button("Stop Storm").click();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await button("Try all in Storm").click();
  await trials.nth(4).waitFor();
  assert.equal(await bolts.count(), 2);
  assert.equal(await bolts.locator("[data-weather-flash]").count(), 0);
  await button("Stop Storm").click();
  // A null reset can leave Chromium in reduced motion across navigations.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.evaluate((original) => {
    window.WebGLRenderingContext = original;
  }, webgl);
  await webgl.dispose();
  await button("Undo").click();
  assert.deepEqual(await rows("Storm"), storm);
  await button(/^Snowfall.*Atmosphere/).click();
  await button("Collapse Single cues").click();
  await button("Duplicate cue").click();
  await page.getByLabel("Move to group").selectOption({ label: "Single cues" });
  await button("Done").click();
  assert.deepEqual(await rows("Single cues"), ["Snowfall (copy)"]);
  await button("Cue settings").click();
  assert.equal(
    await page.getByLabel("GM name").inputValue(),
    "Snowfall (copy)",
  );
  await button("Done").click();
  await button("Save scene").click();
  await page.waitForFunction(() => !!window.lastSavedScene);
  const saved = await page.evaluate(() => window.lastSavedScene);
  assert.equal(saved.version, 14);
  assert.deepEqual(
    saved.visualCueGroups.map((g) => [g.name, g.mode]),
    [
      ["Storm", "together"],
      ["Single cues", "individual"],
    ],
  );
  assert.deepEqual(
    saved.visualCues.map((c) => c.groupId),
    [
      ...storm.map(() => saved.visualCueGroups[0].id),
      saved.visualCueGroups[1].id,
    ],
  );
  assert.equal(saved.visualCues[2].recipe.layers.length, 1);
  assert.equal(saved.visualCues[3].recipe.layers.length, 1);
  assert.equal(new Set(saved.visualCues.map((c) => c.id)).size, 5);
  await reuse.selectOption({ label: "Storm · 4 cues" });
  assert.deepEqual(await rows("Storm 2"), [
    "Rain (copy)",
    "Thunder (copy)",
    "Snowfall (copy 2)",
    "Embers (copy)",
  ]);
  assert.equal(
    await panel.getByLabel("Storm 2 playback").inputValue(),
    "together",
  );
  assert.equal(
    await reuse.locator("option").count(),
    2,
    "Only Single cues still fits",
  );
  await button("Undo").click();
  assert.equal(await section("Storm 2").count(), 0);
  assert.deepEqual(await rows("Storm"), storm);
  assert.ok(await button("Save scene").isDisabled());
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
    .getByLabel("Effect template")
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
    "Snowfall",
    "Embers",
  ]);
  await drag(add("Title"), button("Move cue Thunder"), 0.15);
  await gallery.getByLabel("Player text").fill("The storm breaks");
  await button("Add to scene", gallery).click();
  await button("Done").click();
  assert.deepEqual(await rows("Storm"), [
    "Rain",
    "Title",
    "Thunder",
    "Snowfall",
    "Embers",
  ]);
  await add("Focus").click();
  await button("Try all in Storm").click();
  await trials.nth(5).waitFor();
  assert.deepEqual(
    await trials.evaluateAll((els) => els.map((el) => el.dataset.visualTrial)),
    ["atmosphere", "atmosphere", "thunder", "rain", "title", "focus"],
  );
  await button("Stop Storm").click();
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
    await button("Stop Snowfall").tap();
    await panel.getByLabel("Winter playback").selectOption("together");
    await add("Waves").tap();
    await button("Try all in Winter").tap();
    await trials.nth(1).waitFor();
    const flakes = panel.locator('[data-visual-trial="atmosphere"]');
    await panel.getByRole("slider", { name: "Snowfall strength" }).fill("44");
    assert.equal(await flakes.evaluate((node) => node.style.opacity), "0.44");
    await button("Stop Snowfall").tap();
    await button("Try Snowfall").tap();
    await button("Collapse Winter").tap();
    await section("Winter").getByText("1 together · 1 solo").waitFor();
    await button("Stop Winter").tap();
    await section("Winter").getByText("1 solo", { exact: true }).waitFor();
    assert.equal(await trials.count(), 1);
    assert.equal(
      await trials.first().getAttribute("data-visual-trial"),
      "atmosphere",
    );
    assert.ok(
      await panel.evaluate((n) => n.scrollWidth <= n.clientWidth + 1),
      "Cues fit at " + width,
    );
    await page.getByRole("tab", { name: "Scene", exact: true }).tap();
    assert.equal(await page.locator("[data-visual-trial]").count(), 0);
  }
  await checkCustomGroup({ open, page, button });
  await checkRehearsalFailures({ open, page, button });
  console.log(
    "Cues · drag, regroup, simultaneous previews, duplicate, save, touch controls and private failure recovery",
  );
}

// Host approval fails before a group starts. A decoder can fail later, when
// only its own row should stop. Both controls must allow a one-tap retry.
async function checkRehearsalFailures({ open, page, button }) {
  await open(1320, "media&visuals&cueGroups&picture");
  const tab = page.getByRole("tab", { name: "Cues", exact: true });
  await tab.click();
  const panel = page.getByRole("tabpanel", { name: "Cues", exact: true });
  const gallery = page.getByRole("dialog", { name: "Effect library" });
  await button("New group", panel).click();
  await panel.getByLabel("Cue group name", { exact: true }).fill("Landing");
  await panel.getByLabel("Cue group name", { exact: true }).press("Enter");
  await button("Add Rain · Built-in", panel).click();
  await button("Add Image card · Built-in", panel).click();
  await gallery
    .getByRole("combobox", { name: "Picture", exact: true })
    .selectOption("pic");
  await button("Add to scene", gallery).click();
  const cardName = await panel
    .getByLabel("GM name", { exact: true })
    .inputValue();
  await button("Done", panel).click();
  const all = button("Try all in Landing", panel);
  const stop = button("Stop Landing", panel);
  const failed = panel.getByRole("alert").filter({ hasText: cardName });
  const trials = panel.locator("[data-visual-trial]");
  await page.evaluate(() => {
    const project = window.project;
    window.project = async (input) => {
      if (input.action !== "visualPreview") return project(input);
      const result = await project(input);
      if (window.trialFault === "delay")
        await new Promise((resolve) => {
          window.finishPrivate = resolve;
        });
      if (window.trialFault === "decode") result.effect.data = "bad-image";
      return result;
    };
    window.artChanged = true;
  });
  await all.click();
  await failed.waitFor();
  assert.equal(await trials.count(), 0);
  assert.equal(await stop.count(), 0);
  await page.evaluate(() => {
    window.artChanged = false;
    window.trialFault = "delay";
  });
  await all.click();
  await page.waitForFunction(() => !!window.finishPrivate);
  await stop.click();
  await page.evaluate(() => window.finishPrivate());
  await all.waitFor();
  // Cancel after the source check but before the browser inserts the PNG.
  await page.evaluate(() => {
    window.trialFault = undefined;
    const decode = Image.prototype.decode;
    Image.prototype.decode = async function () {
      await decode.call(this);
      if (this.draggable || !this.src.startsWith("blob:")) return;
      Image.prototype.decode = decode;
      await new Promise((resolve) => {
        window.finishDecode = resolve;
      });
    };
  });
  await all.click();
  await page.waitForFunction(() => !!window.finishDecode);
  await stop.click();
  await page.evaluate(() => window.finishDecode());
  assert.equal(await trials.count(), 0);
  assert.equal(await failed.count(), 0);
  await page.evaluate(() => {
    window.trialFault = "decode";
  });
  await all.click();
  await failed.waitFor();
  assert.equal(await trials.count(), 1);
  await button("Try " + cardName, panel).waitFor();
  await page.evaluate(() => {
    window.trialFault = undefined;
  });
  await button("Try " + cardName, panel).click();
  await panel.locator("[data-visual-trial] img").waitFor();
  assert.equal(await failed.count(), 0);
  await stop.click();
  assert.equal(await trials.count(), 1);
  await button("Stop " + cardName, panel).click();
  assert.equal(await trials.count(), 0);
  await button("Preview for Screen 1").click();
  const preview = page.getByRole("region", { name: "Preview visual cues" });
  const screen = page.frameLocator('iframe[title^="Public frame"]').first();
  const layers = screen.locator("#visual [data-effect]");
  await page.evaluate(() => {
    window.trialFault = "decode";
  });
  await screen.locator("#picture img").waitFor();
  await button("Try all in Landing", preview).click();
  await preview.getByRole("alert").filter({ hasText: cardName }).waitFor();
  assert.equal(await layers.count(), 1);
  await page.evaluate(() => {
    window.trialFault = undefined;
  });
  await button(/Try here/, preview).click();
  await screen.locator("#visual img").waitFor();
  assert.equal(await preview.getByRole("alert").count(), 0);
  await button("Back to scene").click();
  assert.ok(
    !(await page.evaluate(() =>
      window.actions.some(
        (c) => c.action === "triggerVisual" || c.action === "show",
      ),
    )),
  );
}

// Exercise the real creation and copy flow. A reusable appearance must
// remain independent of both cue rows, even across save and reopen.
async function checkCustomGroup({ open, page, button }) {
  await open(1320, "media&visuals&cueGroups&picture");
  const tab = page.getByRole("tab", { name: "Cues", exact: true });
  await tab.click();
  const panel = page.getByRole("tabpanel", { name: "Cues", exact: true });
  const gallery = page.getByRole("dialog", { name: "Effect library" });
  await button("New group", panel).click();
  await panel.getByLabel("Cue group name", { exact: true }).fill("Sparks");
  await panel.getByLabel("Cue group name", { exact: true }).press("Enter");
  await button("Create effect", panel).click();
  await gallery.getByLabel("Effect template").selectOption({ label: "Embers" });
  await gallery.getByLabel("Effect name").fill("Lantern ash");
  await gallery
    .getByRole("slider", { name: "Size", exact: true })
    .press("ArrowLeft");
  await button("Save as new", gallery).click();
  await gallery.getByText("Saved to My effects.").waitFor();
  const libraryCopy = () =>
    page.evaluate(() => [...window.effectFiles.values()].at(-1).effect);
  const original = await libraryCopy();
  await button("Cancel", gallery).click();
  for (const label of [
    "Lantern ash · My effects",
    "Lantern ash · My effects",
    "Waves · Built-in",
  ]) {
    await button("Add " + label, panel).click();
  }
  const names = ["Lantern ash", "Lantern ash (copy)", "Waves"];

  const strength = (name) =>
    panel.getByRole("slider", { name: name + " strength", exact: true });
  for (const [i, name] of names.entries()) {
    await panel.getByText(name, { exact: true }).first().click();
    const duration = panel.getByLabel("Duration in seconds", { exact: true });
    await duration.fill(String(10 * (i + 1)));
    await duration.blur();
    await button("Done", panel).click();
  }
  await strength(names[0]).fill("25");
  await strength(names[1]).fill("75");
  const trials = panel.locator("[data-visual-trial]");
  const particles = panel.locator('[data-visual-trial="atmosphere"]');
  await button("Try all in Sparks", panel).press("Enter");
  await trials.nth(2).waitFor();
  const originalSecond = await particles.first().elementHandle();
  await strength(names[0]).fill("40");
  assert.deepEqual(
    await particles.evaluateAll((els) => els.map((e) => e.style.opacity)),
    ["0.75", "0.4"],
  );
  await button("Stop Lantern ash", panel).press("Space");
  assert.equal(await trials.count(), 2);
  assert.ok(await originalSecond.evaluate((el) => el.isConnected));
  await button("Try Lantern ash", panel).press("Enter");
  await button("Stop Sparks", panel).press("Enter");
  assert.equal(await trials.count(), 1);
  assert.equal(
    await particles.first().evaluate((el) => el.style.opacity),
    "0.4",
  );
  await button("Stop Lantern ash", panel).click();
  await button("Save scene").click();
  await page.waitForFunction(() => !!window.lastSavedScene);
  const saved = await page.evaluate(() => window.lastSavedScene);
  assert.deepEqual(
    saved.visualCues.map((c) => c.durationMs),
    [10000, 20000, 30000],
  );
  await button(/^Last ferry/).click();
  await button(/^Hill road/).click();
  await tab.click();
  assert.equal(await strength(names[0]).inputValue(), "40");
  assert.equal(await strength(names[1]).inputValue(), "75");
  assert.deepEqual(await libraryCopy(), original);
  await button("Preview for Screen 1").click();
  const preview = page.getByRole("region", { name: "Preview visual cues" });
  const screen = page.frameLocator('iframe[title^="Public frame"]').first();
  const layers = screen.locator("#visual [data-effect]");
  await screen.locator("#picture img").waitFor();
  await button("Try all in Sparks", preview).click();
  await layers.nth(2).waitFor();
  assert.deepEqual(
    await layers.evaluateAll((els) => els.map((el) => el.dataset.effect)),
    ["waves", "atmosphere", "atmosphere"],
  );
  await button(/^Lantern ash · Stop/, preview).click();
  assert.equal(await layers.count(), 2);
  await button(/^Lantern ash · Try here/, preview).click();
  await button("Stop Sparks", preview).click();
  assert.equal(await layers.count(), 1);
  assert.equal(await layers.first().evaluate((el) => el.style.opacity), "0.4");
  await button("Back to scene").click();
  assert.ok(
    !(await page.evaluate(() =>
      window.actions.some(
        (c) => c.action === "triggerVisual" || c.action === "show",
      ),
    )),
  );
}
