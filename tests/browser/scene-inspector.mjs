import assert from "node:assert/strict";

export async function checkSceneInspector({ page, open, button, canvas }) {
  await open(1280, "liveMap&fog", 760);
  const inspector = page.getByRole("complementary", {
    name: "Scene inspector",
  });
  const summary = (hasText) => inspector.locator("summary").filter({ hasText });
  const background = summary(/^Background/);
  const position = summary(/^Position & size/);
  const transparent = button("Transparent", inspector);
  const width = inspector.getByLabel("Width %", { exact: true });
  await transparent.waitFor();
  await width.waitFor();
  const layout = await canvas.boundingBox();
  if (process.env.CF_SCENE_SHOTS)
    await page.screenshot({ path: "src-tauri/target/scene-inspector.png" });

  await background.click();
  assert.ok(!(await transparent.isVisible()));
  assert.ok(await width.isVisible());
  assert.deepEqual(await canvas.boundingBox(), layout);
  await position.press("Space");
  assert.ok(!(await width.isVisible()));
  await background.press("Enter");
  assert.equal(await transparent.getAttribute("aria-pressed"), "false");
  assert.ok(!(await width.isVisible()), "Sections should fold independently");
  assert.deepEqual(await canvas.boundingBox(), layout);
  assert.ok(await button("Save scene").isDisabled());
  assert.ok(await button("Undo").isDisabled());
  assert.match(await position.innerText(), /100 × 100%/);
  await summary(/^Map controls/).click();
  await summary(/^Shared map details/).click();
  await summary(/^GM map view/).click();
  assert.equal(
    await inspector.getByRole("slider", { name: /Zoom/ }).count(),
    0,
  );
  assert.deepEqual(await canvas.boundingBox(), layout);
  if (process.env.CF_SCENE_SHOTS)
    await page.screenshot({
      path: "src-tauri/target/scene-inspector-folded.png",
    });

  await transparent.click();
  await background.click();
  await position.click();
  await width.fill("70");
  await position.click();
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
  await transparent.waitFor();
  await summary(/^Frame style/).click();
  await summary(/^Image fit/).click();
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
  await background.click();
  assert.ok(await transparent.isDisabled());
  await button("Grey fog", inspector).click();
  await canvas.getByText("GM only · Grey fog").waitFor();
  await summary(/^Scene actions/).click();
  await button("Duplicate scene", inspector).waitFor();
  await button("Delete scene", inspector).waitFor();

  await open(1280);
  await summary(/^Text/).click();
  const caption = page.getByLabel("Visible text");
  assert.equal(await caption.isVisible(), false);
  await button("Old road", canvas).dblclick();
  await caption.waitFor();
  await page.waitForFunction(
    () => document.activeElement.getAttribute("aria-label") === "Visible text",
  );
  console.log(
    "Inspector sections fold independently, preserve edits and leave the canvas in place",
  );
}
