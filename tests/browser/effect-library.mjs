import assert from "node:assert/strict";

export async function checkEffectLibrary({ open, page, button }) {
  const gallery = page.getByRole("dialog", { name: "Effect library" });
  const click = (name) => button(name, gallery).click();
  const search = gallery.getByRole("searchbox", { name: "Search effects" });
  const start = async (width, flags = "") => {
    await open(width, "visuals" + flags);
    assert.deepEqual(await page.evaluate(() => window.effectReads), []);
    if (width === 390) await button("Inspector").tap();
    const cues = page.locator("details[aria-label='Visual cues']");
    if (!(await cues.evaluate((el) => el.open)))
      await cues.locator("summary").click();
    await button(
      flags.includes("fullCues") ? "Browse effects" : "Add cue",
    ).click();
    await gallery.waitFor();
  };
  const trial = gallery.locator('[data-effect="atmosphere"] canvas');
  await start(1320, "&largeEffects");
  await gallery.getByText("513 effects", { exact: true }).waitFor();
  const loads = await page.evaluate(() => window.libraryLoads);
  assert.equal(await gallery.locator("[data-effect-tile]").count(), 18);
  assert.equal(
    await search.evaluate((el) => el === document.activeElement),
    true,
  );
  await click("My effects");
  await search.fill("port 499");
  await click("Harbour fog 499 · My effects");
  assert.equal(
    await page.evaluate(
      () => window.effectReads.filter((n) => n === "read").length,
    ),
    1,
  );
  await click("Add favourite");
  await click("Favourites");
  await gallery.getByText("1 effect", { exact: true }).waitFor();
  await click("Clear search");
  await click("Built-in");
  await click("Waves · Built-in");
  await click("Try here");
  await gallery.getByText("Current scene · Private & silent").waitFor();
  await gallery.locator('[data-effect="waves"]').waitFor();
  await page.keyboard.press("Escape");
  await gallery.waitFor({ state: "hidden" });
  assert.ok(
    await button("Undo").isDisabled(),
    "Browsing must not edit a scene",
  );
  assert.ok(
    await button("Add cue").evaluate((el) => el === document.activeElement),
  );
  assert.ok(
    !(await page.evaluate(() =>
      window.actions.some(
        (c) => c.action === "triggerVisual" || c.action === "show",
      ),
    )),
  );

  await button("Add cue").click();
  await search.fill("snow");
  await search.press("Tab");
  await button("Snowfall · Built-in", gallery).press("Enter");
  await click("Try here");
  await trial.waitFor();
  assert.equal(await trial.count(), 1);
  const first = await trial.evaluate((canvas) => canvas.toDataURL());
  await page.waitForTimeout(150);
  assert.notEqual(
    await trial.evaluate((canvas) => canvas.toDataURL()),
    first,
    "Particles move on the private canvas",
  );
  await click("Stop trial");
  await gallery
    .getByRole("combobox", { name: "Shape", exact: true })
    .selectOption("glow");
  await gallery
    .getByRole("combobox", { name: "Motion", exact: true })
    .selectOption("rise");
  await gallery.getByLabel("Layer colour").fill("#ffad55");
  const duration = gallery.getByLabel("Cue duration in seconds");
  await duration.clear();
  await duration.pressSequentially("4.25");
  await duration.blur();
  assert.equal(await duration.inputValue(), "4.25");
  await click("Save to My effects");
  await gallery.getByLabel("Effect name").fill("Lantern ash");
  await gallery.getByLabel("Tags", { exact: true }).fill("night, fire");
  await click("Save as new");
  await gallery.getByText("Saved to My effects.").waitFor();
  const saved = await page.evaluate(
    () => [...window.effectFiles.values()].at(-1).effect,
  );
  assert.equal(saved.name, "Lantern ash");
  assert.equal(saved.data.durationMs, 4250);
  assert.equal(saved.data.recipe.layers[0].color, "#ffad55");
  assert.deepEqual(saved.tags, ["night", "fire"]);
  assert.equal(await page.evaluate(() => window.libraryLoads), loads);
  await click("Cancel");
  assert.ok(await button("Undo").isDisabled());
  await button("Add cue").click();
  await click("My effects");
  await search.fill("ash night glow");
  const ash = button("Lantern ash · My effects", gallery);
  await ash.locator('[data-sample="glow"][fill="#ffad55"]').waitFor();
  await click("Lantern ash · My effects");
  await click("Add to scene");
  assert.equal(await page.getByLabel("GM name").inputValue(), "Lantern ash");
  await button("Undo").click();
  assert.ok(await button("Undo").isDisabled());
  await button("Redo").click();
  await button(/^Lantern ash/).click();
  await button("Edit layers").click();
  await click("Add layer");
  await click("Mist");
  await click("Move layer 2 back");
  await click("Add layer");
  await click("Vignette");
  await click("Hide layer 1");
  await click("Show layer 1");
  await click("Try here");
  assert.equal(await trial.count(), 1);
  await click("Apply");
  await button("Undo").click();
  await page.getByText(/Atmosphere · 1 layer$/).waitFor();
  await button("Redo").click();
  await button("Save scene").click();
  await page.waitForFunction(() => !!window.lastSavedScene);
  const scene = await page.evaluate(() => window.lastSavedScene);
  assert.equal(scene.version, 10);
  assert.deepEqual(
    scene.visualCues[0].recipe.layers.map((layer) => layer.renderer),
    ["mist", "particles", "vignette"],
  );
  assert.equal(
    scene.visualCues[0].recipe.layers[1].id,
    saved.data.recipe.layers[0].id,
  );
  assert.equal(
    await page.evaluate(
      () =>
        [...window.effectFiles.values()].at(-1).effect.data.recipe.layers
          .length,
    ),
    1,
  );
  await button("Save to My effects").click();
  await gallery.getByLabel("Effect name").waitFor();
  await page.waitForFunction(() =>
    document.activeElement
      ?.closest("label")
      ?.textContent?.includes("Effect name"),
  );
  await click("Cancel");
  await button("Change effect").click();
  await click("My effects");
  await search.fill("Lantern");
  await click("Lantern ash · My effects");
  await gallery.getByLabel("Effect name").fill("Unfinished edit");
  await page.evaluate(() => {
    const file = [...window.effectFiles.values()].at(-1);
    file.revision = "later";
    file.effect.name = "Updated by another GM";
    window.dispatchEvent(
      new CustomEvent("fixture-change", {
        detail: { elementIds: [], effectsChanged: true },
      }),
    );
  });
  await button("Reload effect", gallery).waitFor();
  assert.equal(
    await gallery.getByLabel("Effect name").inputValue(),
    "Unfinished edit",
  );
  assert.ok(await button("Update effect", gallery).isDisabled());
  await click("Reload effect");
  await gallery
    .getByRole("heading", { name: "Updated by another GM" })
    .waitFor();
  await click("Archive effect");
  await click("Restore effect");
  await click("Cancel");
  assert.equal(await page.getByLabel("GM name").inputValue(), "Lantern ash");

  await start(390);
  await search.fill("winter");
  await button("Snowfall · Built-in", gallery).tap();
  await button("Back to results", gallery).tap();
  assert.equal(await search.inputValue(), "winter");
  await search.fill("");
  const results = gallery.getByRole("region", { name: "Effect results" });
  await results.evaluate((node) => (node.scrollTop = node.scrollHeight));
  const position = await results.evaluate((node) => node.scrollTop);
  await button("Autumn leaves · Built-in", gallery).tap();
  await button("Back to results", gallery).tap();
  assert.equal(await results.evaluate((node) => node.scrollTop), position);
  await button("Create effect", gallery).tap();
  await gallery.getByLabel("Effect name").fill("Fireflies");
  await gallery
    .getByLabel("Particle template")
    .selectOption({ label: "Embers" });
  assert.equal(
    await gallery
      .getByRole("combobox", { name: "Shape", exact: true })
      .inputValue(),
    "glow",
  );
  await button("Add to scene", gallery).tap();
  assert.equal(await page.getByLabel("GM name").inputValue(), "Fireflies");
  await button("Change effect").tap();
  await button("Title · Built-in", gallery).tap();
  assert.equal(await gallery.getByLabel("Player text").inputValue(), "");
  assert.ok(await button("Apply", gallery).isDisabled());
  await button("Cancel", gallery).tap();
  assert.equal(await page.getByLabel("GM name").inputValue(), "Fireflies");

  await start(1320, "&fullCues&picture");
  await click("Snowfall · Built-in");
  assert.ok(await button("Add to scene", gallery).isDisabled());
  await click("Duplicate layer 1");
  await click("Remove layer 1");
  await click("Add layer");
  await click("Artwork");
  assert.ok(await button("Try here", gallery).isDisabled());
  await gallery
    .getByRole("combobox", { name: "Artwork", exact: true })
    .selectOption("pic");
  await click("Try here");
  await trial.waitFor();
  await click("Stop trial");
  await page.evaluate(() => {
    window.artChanged = true;
  });
  await click("Try here");
  await gallery.getByText("This source is no longer available.").waitFor();
  assert.equal(await trial.count(), 0);
  await click("Rain · Built-in");
  await click("Save to My effects");
  await gallery.getByLabel("Effect name").fill("Short shower");
  await click("Save as new");
  await gallery.getByText("Saved to My effects.").waitFor();
  await click("Packs");
  await click("Export effects");
  await gallery.getByRole("checkbox", { name: /Short shower/ }).check();
  await click("Review 1 effect");
  await gallery.getByText("Appearance settings", { exact: true }).click();
  await gallery.getByText(/"kind": "rain"/).waitFor();
  await click("Save pack…");
  await gallery.getByText("Pack exported.").waitFor();
  await page.evaluate(() => {
    window.chosenPack = window.exported;
  });
  await click("Import pack");
  await click("Choose file…");
  await gallery.getByText(/Matching name/).waitFor();
  await click("Import 1");
  await gallery.getByText("Imported 1 effect.").waitFor();
  await click("Short shower · Pack");
  assert.ok(await button("Add to scene", gallery).isDisabled());
  await click("Cancel");
  assert.ok(await button("Undo").isDisabled());
  await button(/^Fog 1 /).click();
  await button("Change effect").click();
  await click("Embers · Built-in");
  await click("Apply");
  assert.equal(await page.getByLabel("GM name").inputValue(), "Fog 1");
  await button("Save scene").click();
  await page.waitForFunction(() => !!window.lastSavedScene);
  const full = await page.evaluate(() => window.lastSavedScene);
  assert.equal(full.visualCues.length, 12);
  assert.equal(full.visualCues[0].kind, "atmosphere");
  assert.equal(full.visualCues[1].kind, "mist");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await start(1320);
  await click("Autumn leaves · Built-in");
  await click("Try here");
  const still = await trial.evaluate((canvas) => canvas.toDataURL());
  await page.waitForTimeout(130);
  assert.equal(await trial.evaluate((canvas) => canvas.toDataURL()), still);
  await trial.evaluate((canvas) =>
    canvas.dispatchEvent(new Event("contextlost")),
  );
  assert.equal(await trial.count(), 0);
  assert.ok(
    (await gallery.locator('[data-effect="atmosphere"] span span').count()) > 1,
  );
  await click("Cancel");
  await page.emulateMedia({ reducedMotion: "no-preference" });

  await start(1320, "&oldEffects");
  assert.equal(
    await gallery.getByRole("button", { name: "Create effect" }).count(),
    0,
  );
  await click("Snowfall · Built-in");
  assert.ok(await button("Add to scene", gallery).isDisabled());
  await click("Rain · Built-in");
  await click("Add to scene");
  assert.deepEqual(await page.evaluate(() => window.effectReads), []);
  console.log(
    "Effect library · 500 entries, snapshots, revision conflicts, keyboard, touch and legacy support",
  );
}
