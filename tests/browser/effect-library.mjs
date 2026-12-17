import assert from "node:assert/strict";

export async function checkEffectLibrary({ open, page, button }) {
  const gallery = page.getByRole("dialog", { name: "Effect library" });
  const click = (name) => button(name, gallery).click();
  const search = gallery.getByRole("searchbox", { name: "Search effects" });
  const start = async (width, flags = "") => {
    await open(width, "visuals" + flags);
    assert.deepEqual(await page.evaluate(() => window.effectReads), []);
    await page.getByRole("tab", { name: "Cues", exact: true }).click();
    await button("Browse effects").click();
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
    await button("Browse effects").evaluate(
      (el) => el === document.activeElement,
    ),
  );
  assert.ok(
    !(await page.evaluate(() =>
      window.actions.some(
        (c) => c.action === "triggerVisual" || c.action === "show",
      ),
    )),
  );

  await button("Browse effects").click();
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
  await gallery.getByLabel("Colour", { exact: true }).fill("#ffad55");
  const duration = gallery.getByLabel("Cue duration in seconds");
  await duration.clear();
  await duration.pressSequentially("4.25");
  await duration.blur();
  assert.equal(await duration.inputValue(), "4.25");
  // Move straight to Tags before the next paint. A deferred autofocus
  // must not pull the user back into the name field mid-edit.
  await gallery.evaluate((dialog) => {
    const observer = new MutationObserver(() => {
      const tags = [...dialog.querySelectorAll("label")].find(
        (label) => label.textContent.trim() === "Tags",
      )?.control;
      if (!tags) return;
      observer.disconnect();
      tags.focus();
    });
    observer.observe(dialog, { childList: true, subtree: true });
  });
  await click("Save to My effects");
  const tags = gallery.getByLabel("Tags", { exact: true });
  assert.ok(
    await tags.evaluate(async (input) => {
      await new Promise(requestAnimationFrame);
      return document.activeElement === input;
    }),
    "Opening the form must not steal focus back from Tags",
  );
  await gallery.getByLabel("Effect name").fill("Lantern ash");
  await tags.fill("night, fire");
  await click("Save as new");
  await gallery.getByText("Saved to My effects.").waitFor();
  const saved = await page.evaluate(
    () => [...window.effectFiles.values()].at(-1).effect,
  );
  assert.equal(saved.name, "Lantern ash");
  assert.equal(saved.data.durationMs, 4250);
  assert.equal(saved.data.color, "#ffad55");
  assert.deepEqual(saved.tags, ["night", "fire"]);
  assert.equal(await page.evaluate(() => window.libraryLoads), loads);
  await click("Cancel");
  assert.ok(await button("Undo").isDisabled());
  await button("Browse effects").click();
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
  await button("Edit appearance").click();
  assert.equal(await button("Add layer", gallery).count(), 0);
  await gallery
    .getByRole("combobox", { name: "Motion", exact: true })
    .selectOption("fall");
  await click("Try here");
  await trial.waitFor();
  assert.equal(await trial.count(), 1);
  await click("Apply");
  await button("Undo").click();
  await button("Edit appearance").click();
  assert.equal(
    await gallery
      .getByRole("combobox", { name: "Motion", exact: true })
      .inputValue(),
    "rise",
  );
  await click("Cancel");
  await button("Redo").click();
  await button("Save scene").click();
  await page.waitForFunction(() => !!window.lastSavedScene);
  const scene = await page.evaluate(() => window.lastSavedScene);
  assert.equal(scene.version, 14);
  assert.equal(scene.visualCues[0].recipe.layers[0].motion, "fall");
  assert.equal(
    scene.visualCues[0].recipe.layers[0].id,
    saved.data.recipe.layers[0].id,
  );
  assert.equal(
    await page.evaluate(
      () =>
        [...window.effectFiles.values()].at(-1).effect.data.recipe.layers[0]
          .motion,
    ),
    "rise",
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
    file.effect.data.recipe.version = 2;
    file.effect.data.recipe.layers.push({
      id: crypto.randomUUID(),
      renderer: "mist",
      opacity: 60,
    });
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
  // Saved effects can still contain several drawings. Editing one must
  // preserve the other and keep the effect as a single reusable cue.
  await gallery.getByRole("slider", { name: "Opacity" }).press("ArrowRight");
  await gallery.getByLabel("Mist colour").fill("#68abcd");
  await click("Update effect");
  await gallery.getByText("Saved to My effects.").waitFor();
  const composed = await page.evaluate(
    () => [...window.effectFiles.values()].at(-1).effect.data.recipe,
  );
  assert.deepEqual(composed.layers[0], saved.data.recipe.layers[0]);
  assert.equal(composed.layers[1].opacity, 61);
  assert.equal(composed.layers[1].color, "#68abcd");
  // A saved multipart style can still refer to an unavailable PNG. Removing
  // it must preserve the remaining drawings, including hidden ones, in order.
  await page.evaluate(() => {
    const file = [...window.effectFiles.values()].at(-1);
    file.revision = "with-artwork";
    file.effect.artworkId = "missing";
    const recipe = file.effect.data.recipe;
    recipe.version = 3;
    recipe.layers[1].hidden = true;
    recipe.layers.splice(1, 0, {
      id: crypto.randomUUID(),
      renderer: "artwork",
      opacity: 55,
      hidden: true,
    });
    window.dispatchEvent(
      new CustomEvent("fixture-change", {
        detail: { elementIds: [], effectsChanged: true },
      }),
    );
  });
  await click("Reload effect");
  await click("Remove artwork");
  await click("Update effect");
  await gallery.getByText("Saved to My effects.").waitFor();
  const unlinked = await page.evaluate(
    () => [...window.effectFiles.values()].at(-1).effect,
  );
  assert.equal(unlinked.artworkId, undefined);
  assert.deepEqual(unlinked.data.recipe, {
    version: 2,
    layers: [composed.layers[0], { ...composed.layers[1], hidden: true }],
  });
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
  for (const name of ["Snowfall", "Embers", "Autumn leaves", "Mist / fog"]) {
    await button(name + " · Built-in", gallery).tap();
    await button("Back to results", gallery).waitFor();
    await page.keyboard.press("Escape");
    await search.waitFor();
  }
  const results = gallery.getByRole("region", { name: "Effect results" });
  await results.evaluate((node) => (node.scrollTop = node.scrollHeight));
  const position = await results.evaluate((node) => node.scrollTop);
  await button("Autumn leaves · Built-in", gallery).tap();
  await button("Back to results", gallery).tap();
  assert.equal(await results.evaluate((node) => node.scrollTop), position);
  await button("Create effect", gallery).tap();
  await gallery.getByLabel("Effect name").fill("Fireflies");
  await gallery.getByLabel("Effect template").selectOption({ label: "Embers" });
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
  await click("Create effect");
  const template = gallery.getByLabel("Effect template");
  for (const renderer of ["Mist", "Vignette"]) {
    await template.selectOption({ label: renderer });
    await gallery.getByRole("slider", { name: "Opacity" }).press("ArrowRight");
    await click("Try here");
    await trial.waitFor();
    await click("Stop trial");
  }
  await template.selectOption({ label: "Artwork" });
  assert.ok(await button("Try here", gallery).isDisabled());
  await gallery
    .getByRole("combobox", { name: "Artwork", exact: true })
    .selectOption("pic");
  await click("Try here");
  await trial.waitFor();
  await click("Stop trial");
  await gallery.getByLabel("Effect name").fill("Aurora");
  await click("Save as new");
  await gallery.getByText("Saved to My effects.").waitFor();
  const artwork = () =>
    page.evaluate(() => [...window.effectFiles.values()].at(-1).effect);
  const original = await artwork();
  assert.equal(original.artworkId, "pic");
  await click("Archive effect");
  await click("Restore effect");
  await page.evaluate(() => {
    window.artChanged = true;
  });
  await click("Try here");
  await gallery.getByText("This source is no longer available.").waitFor();
  assert.equal(await trial.count(), 0);
  await click("Replace artwork with particles");
  assert.equal((await artwork()).artworkId, "pic");
  await click("Update effect");
  await gallery.getByText("Saved to My effects.").waitFor();
  const updated = await artwork();
  assert.equal(updated.id, original.id);
  assert.equal(updated.artworkId, undefined);
  assert.equal(updated.data.recipe.version, 1);
  assert.deepEqual(
    updated.data.recipe.layers.map((part) => part.renderer),
    ["particles"],
  );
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

  await open(1320, "visuals&oldEffects");
  await page
    .getByText("Update the campaign host and GM app, then reopen Scenes.")
    .waitFor();
  assert.equal(
    await page.getByRole("tab", { name: "Cues", exact: true }).count(),
    0,
  );
  assert.deepEqual(await page.evaluate(() => window.effectReads), []);
  console.log(
    "Effect library · 500 entries, snapshots, revision conflicts, keyboard, touch and host update guidance",
  );
}
