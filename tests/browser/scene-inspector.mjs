import assert from "node:assert/strict";

export async function checkSceneInspector({ page, open, button, canvas }) {
  await open(1280, "liveMap&fog", 760);
  const inspector = page.getByRole("complementary", {
    name: "Scene inspector",
  });
  const summary = (hasText) => inspector.locator("summary").filter({ hasText });
  const background = summary(/^Background/);
  const position = summary(/^Position and size/);
  const transparent = button("Transparent", inspector);
  const width = inspector.getByLabel("Width %", { exact: true });
  await background.waitFor();
  const layout = await canvas.boundingBox();
  if (process.env.CF_SCENE_SHOTS)
    await page.screenshot({ path: "src-tauri/target/scene-inspector.png" });

  // A selected map leads with its main choice: the source, then the frame.
  const choose = inspector.getByRole("button", {
    name: "Choose map",
    exact: true,
  });
  const presets = inspector.getByRole("group", { name: "Layout" });
  assert.ok(await choose.isVisible());
  assert.deepEqual(await presets.getByRole("button").allInnerTexts(), [
    "Side panel",
    "Bottom strip",
    "Card",
    "Full frame",
  ]);
  assert.equal(
    await button("Full frame", presets).getAttribute("aria-pressed"),
    "true",
  );
  assert.ok(
    (await choose.boundingBox()).y < (await presets.boundingBox()).y &&
      (await presets.boundingBox()).y < (await background.boundingBox()).y,
    "Choose map, then the layouts, then the folded sections",
  );
  // Every other section starts folded and shows its current value.
  const folded = {
    Background: "Solid",
    "Frame style": "No border",
    "Shared map details": "All",
    "Image fit": "Fit",
    "Map controls": "1.0×",
    "Position and size": "100 × 100%",
  };
  for (const [label, value] of Object.entries(folded)) {
    const section = summary(new RegExp("^" + label));
    assert.equal(
      await section.evaluate((node) => node.parentElement.open),
      false,
      label + " should start folded",
    );
    assert.match(await section.innerText(), new RegExp(value));
  }
  assert.ok(!(await transparent.isVisible()));
  assert.ok(!(await width.isVisible()));
  assert.equal(
    await inspector.getByRole("slider", { name: /Zoom/ }).count(),
    0,
  );

  // Opening one section leaves the others and the canvas alone.
  await background.click();
  assert.ok(await transparent.isVisible());
  assert.ok(!(await width.isVisible()));
  assert.deepEqual(await canvas.boundingBox(), layout);
  assert.equal(await transparent.getAttribute("aria-pressed"), "false");
  await position.press("Space");
  assert.ok(await width.isVisible());
  await background.press("Enter");
  assert.ok(!(await transparent.isVisible()));
  assert.ok(await width.isVisible(), "Sections should fold independently");
  assert.deepEqual(await canvas.boundingBox(), layout);
  assert.ok(await button("Save scene").isDisabled());
  assert.ok(await button("Undo").isDisabled());
  await position.click();
  assert.match(await position.innerText(), /100 × 100%/);
  await summary(/^Map controls/).click();
  assert.ok(await inspector.getByRole("slider", { name: /Zoom/ }).isVisible());
  await summary(/^Map controls/).click();
  await summary(/^GM map view/).click();
  assert.deepEqual(await canvas.boundingBox(), layout);
  if (process.env.CF_SCENE_SHOTS)
    await page.screenshot({
      path: "src-tauri/target/scene-inspector-folded.png",
    });

  await background.click();
  await transparent.click();
  await background.click();
  await position.click();
  await width.fill("70");
  await position.click();
  assert.match(await position.innerText(), /70 × 100%/);
  await background.click();
  assert.equal(await transparent.getAttribute("aria-pressed"), "true");
  await position.click();
  assert.equal(await width.inputValue(), "70");
  assert.deepEqual(await canvas.boundingBox(), layout);
  await button("Undo").click();
  assert.equal(await width.inputValue(), "100");
  assert.equal(await transparent.getAttribute("aria-pressed"), "true");
  await width.fill("110");
  await position.click();
  assert.match(await position.innerText(), /Check value/);
  assert.ok(await button("Save scene").isDisabled());
  await position.click();
  await width.press("Escape");
  assert.equal(await width.inputValue(), "100");
  assert.ok(await button("Save scene").isEnabled());

  await open(897, "liveMap&fog");
  await background.waitFor();
  await summary(/^Frame style/).click();
  const fit = summary(/^Image fit/);
  const fitBeforeStyle = await fit.boundingBox();
  await inspector.getByLabel("Border", { exact: true }).selectOption("gold");
  assert.deepEqual(await fit.boundingBox(), fitBeforeStyle);
  await button("Reset style", inspector).click();
  assert.deepEqual(await fit.boundingBox(), fitBeforeStyle);
  await fit.click();
  await summary(/^Camera bookmarks/).click();
  assert.equal(
    await inspector.evaluate((node) => node.scrollWidth - node.clientWidth),
    0,
  );
  if (process.env.CF_SCENE_SHOTS)
    await page.screenshot({
      path: "src-tauri/target/scene-inspector-narrow.png",
    });
  await button("Lock The coast", inspector).click();
  await background.click();
  assert.ok(await transparent.isDisabled());
  await button("Grey fog", inspector).click();
  await canvas.getByText("GM only · Grey fog").waitFor();
  // Duplicate and Delete moved to the scene options in the top bar.
  await button("Scene options").click();
  const options = page.getByRole("menu", { name: "Scene options" });
  await options.getByRole("menuitem", { name: "Duplicate scene" }).waitFor();
  await options.getByRole("menuitem", { name: "Delete scene" }).waitFor();
  await page.keyboard.press("Escape");
  await options.waitFor({ state: "hidden" });

  // A caption is a text layer's main choice: always open, focused by a
  // double-click on the canvas.
  await open(1280);
  const caption = page.getByLabel("Visible text");
  assert.ok(await caption.isVisible());
  await button("Save scene").focus();
  await button("Old road", canvas).dblclick();
  await caption.waitFor();
  await page.waitForFunction(
    () => document.activeElement.getAttribute("aria-label") === "Visible text",
  );
  console.log(
    "Inspector sections fold independently, preserve edits and leave the canvas in place",
  );

  await open(897, "", 960);
  const hide = button("Hide Old road", inspector);
  const reveal = button("Reveal Old road", inspector);
  const toggleBox = await hide.boundingBox();
  await hide.click();
  assert.deepEqual(await reveal.boundingBox(), toggleBox);
  await reveal.click();
  const presetBox = await presets.boundingBox();
  await caption.fill("");
  assert.deepEqual(await presets.boundingBox(), presetBox);
  await caption.fill("Old road");
  await position.click();
  const alignment = button("Align top", inspector);
  const origin = await alignment.boundingBox();
  await width.fill("110");
  assert.equal(await width.getAttribute("aria-invalid"), "true");
  assert.deepEqual(await alignment.boundingBox(), origin);
  await width.press("Escape");
  assert.deepEqual(await alignment.boundingBox(), origin);

  await open(897, "liveMap&fog", 720);
  await summary(/^Map controls/).click();
  const lock = inspector.getByRole("checkbox", { name: /Lock frame/ });
  await lock.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const lockBox = await lock.boundingBox();
  await lock.check();
  assert.ok(await button("Card", presets).isDisabled());
  assert.deepEqual(await lock.boundingBox(), lockBox);
  await lock.uncheck();
  assert.ok(await button("Card", presets).isEnabled());
  assert.deepEqual(await lock.boundingBox(), lockBox);

  await open(897, "template&limit", 600);
  const layers = inspector.getByRole("group", { name: "Scene layers" });
  const map = button("Map", layers);
  const canvasMap = button("Choose map", canvas);
  const mapInView = () =>
    map.evaluate((row) => {
      const bounds = row.getBoundingClientRect();
      const stack = row.closest('[role="group"]').getBoundingClientRect();
      return bounds.top >= stack.top - 1 && bounds.bottom <= stack.bottom + 1;
    });
  await map.waitFor();
  assert.ok(await layers.evaluate((el) => el.scrollHeight > el.clientHeight));
  assert.ok(await mapInView(), "The initial layer should be visible");
  const stage = await canvas.boundingBox();
  const stack = await layers.boundingBox();
  await position.click();
  await button("Align bottom", inspector).focus();
  assert.deepEqual(await layers.boundingBox(), stack);
  await button("Hidden 13", layers).click();
  assert.ok(!(await mapInView()));
  await canvasMap.focus();
  assert.ok(await mapInView(), "Selecting on the canvas reveals the row");
  assert.ok(await canvasMap.evaluate((el) => document.activeElement === el));
  for (let n = 0; n < 6; n++) {
    await button("Layer options", inspector).click();
    await page.getByRole("menuitem", { name: "Bring forward" }).click();
  }
  assert.ok(await mapInView(), "The selected layer follows a reorder");
  assert.deepEqual(await canvas.boundingBox(), stage);
  console.log("A full layer stack follows selection without moving the canvas");
}
