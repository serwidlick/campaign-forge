import assert from "node:assert/strict";

export async function checkEditorLayout({ page, open, button, canvas }) {
  const name = page.getByLabel("Scene name · GM only");
  const header = page.locator("header").filter({ has: name });
  const save = button("Save scene");
  const tabs = page.getByRole("tablist", { name: "Scene workspace" });
  const safety = page.getByRole("group", { name: "Screen safety" });
  const bounds = (...nodes) => Promise.all(nodes.map((n) => n.boundingBox()));
  const layout = () =>
    bounds(
      name,
      tabs,
      button("Undo"),
      button("Redo"),
      button("Scene options"),
      safety,
      canvas,
    );
  const toolbar = () =>
    bounds(
      button("Add item"),
      button("Snap to guides"),
      button("Fit canvas"),
      page.getByLabel("Canvas orientation"),
    );

  for (const width of [320, 390, 897, 1280]) {
    await open(width, "media&liveMap&details");
    const start = await layout();
    const tools = await toolbar();
    assert.ok([...start, ...tools].every(Boolean));
    await button("Zoom in workspace").click();
    assert.deepEqual(await toolbar(), tools, "Fit to 125% at " + width);
    await button("Fit canvas").click();
    await button("Interact").click();
    await button("Zoom in").waitFor();
    assert.deepEqual(await layout(), start, "Map controls at " + width);
    await button("Arrange").click();
    await button("Edit live").click();
    await button("Stop live").waitFor();
    assert.deepEqual(
      await layout(),
      start,
      "Entering live editing at " + width,
    );
    await button("Stop live").click();
    await button("Edit live").waitFor();

    await open(width, "media");
    assert.deepEqual(await toolbar(), tools, "No map at " + width);
    assert.deepEqual(await layout(), start);
    const saveBox = await save.boundingBox();
    await name.fill("A long scene name ".repeat(7));
    assert.deepEqual(await layout(), start, "First edit at " + width);
    assert.deepEqual(await save.boundingBox(), saveBox);
    await page.evaluate(() => (window.holdList = true));
    await save.click();
    await page.waitForFunction(() => !!window.finishList);
    await header.getByText("Saving…").waitFor();
    assert.deepEqual(await layout(), start, "Saving at " + width);
    await page.evaluate(() => window.finishList());
    await header.getByText("Saved", { exact: true }).waitFor();
    assert.deepEqual(await layout(), start, "Saved at " + width);

    await page.evaluate(() => window.offline(true));
    await header.getByText("Host offline").waitFor();
    assert.ok(await save.isDisabled());
    assert.deepEqual(await layout(), start, "Offline at " + width);
    await page.evaluate(() => {
      window.lastSavedScene.revision = crypto.randomUUID();
      window.offline(false);
    });
    const resolve = button("Resolve conflict");
    await button("Reload").waitFor();
    assert.deepEqual(await resolve.boundingBox(), saveBox);
    assert.deepEqual(
      await layout(),
      start,
      "Different saved revision at " + width,
    );
    await button("Dismiss conflict notice").click();
    assert.ok(!(await button("Reload").isVisible()));
    await resolve.click();
    await button("Reload").click();
    await header.getByText("Saved", { exact: true }).waitFor();
    assert.deepEqual(await layout(), start, "Reload at " + width);
  }

  // A native campaign can answer the first list request after the editor paints.
  await page.goto("http://127.0.0.1/?media&closed");
  await button("Return to editor").waitFor();
  await page.evaluate(() => (window.holdList = true));
  await button("Return to editor").click();
  await page.waitForFunction(() => !!window.finishList);
  const pending = await layout();
  await page.evaluate(() => window.finishList());
  await button(/^Hill road/).waitFor();
  assert.deepEqual(await layout(), pending, "Loading the media workspace");
  console.log(
    "Scene controls stay in place across map, edit, save and connection changes",
  );
}
