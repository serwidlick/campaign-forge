import { openTvCopy } from "./scene-harness.mjs";
import assert from "node:assert/strict";

export async function checkSceneQueue({ page, open, button, canvas }) {
  await checkBrowserLayout({ page, open, button });
  const queue = page.getByRole("group", { name: "Scene queue" });
  const dialog = page.getByRole("dialog");
  const destination = page.getByRole("combobox", { name: "Present to" });
  // Wide enough for the bottom bar's destination buttons, not the list.
  const screens = page.getByRole("group", { name: "Destination" });
  const previewFerry = button("Preview cue 2 · Last ferry", queue);
  const commands = () =>
    page.evaluate(() =>
      window.actions.filter((c) =>
        ["preview", "show", "updateLive"].includes(c.action),
      ),
    );
  await open(1280, "media");
  await page.evaluate(() => {
    window.previewFrame = {
      title: "A letter",
      text: "A private rehearsal. ".repeat(180),
      wholeBody: false,
      proof: "approved",
    };
  });
  await button("More ways to preview").click();
  await page.getByRole("menuitem", { name: "Preview as pages" }).click();
  await dialog.getByRole("article", { name: "Public text" }).waitFor();
  await dialog.getByText("Preview page layout").click();
  const layout = dialog.frameLocator('iframe[title="Private page layout"]');
  await layout.getByText(/^1 \/ [2-9]/).waitFor();
  await button("Next page", dialog).click();
  await layout.getByText(/^2 \/ [2-9]/).waitFor();
  assert.deepEqual(
    await page.evaluate(() =>
      window.actions.filter((c) => c.action === "page" || c.action === "show"),
    ),
    [],
  );
  await button("Previous page", dialog).click();
  await layout.getByText(/^1 \/ [2-9]/).waitFor();
  await open(897, "media&visuals&cueLibrary", 720);
  const before = await canvas.boundingBox();
  const sidebar = button("Queue");
  await sidebar.press("Enter");
  assert.ok(await sidebar.evaluate((el) => el === document.activeElement));
  assert.deepEqual(await canvas.boundingBox(), before);
  await page.evaluate(() => (window.delaySwitch = true));
  await button("Screen 2", screens).click();
  await page.waitForFunction(() => !!window.finishSwitch);
  assert.ok(await previewFerry.isDisabled());
  assert.ok(await button(/Open next · Last ferry/).isDisabled());
  await page.evaluate(() => window.finishSwitch());
  await button("Preview for Screen 2").waitFor();
  assert.deepEqual(await canvas.boundingBox(), before);
  await previewFerry.click();
  await button("Show on Screen 2", dialog).waitFor();
  assert.equal((await commands()).length, 1);
  assert.equal((await commands())[0].scene.id, "ferry");
  const rehearsal = dialog.frameLocator('iframe[title^="Public frame"]');
  await rehearsal.locator("#picture img").waitFor();
  await button(/Arrival.*Try here/, dialog).click();
  await rehearsal.locator('#visual [data-effect="edge"]').waitFor();
  assert.deepEqual(
    await page.evaluate(() =>
      window.actions.filter(
        (c) => c.action === "triggerVisual" || c.action === "pointer",
      ),
    ),
    [],
  );
  await button("Back to scene", dialog).click();
  await button("The ferry", canvas).waitFor();
  assert.match(
    await button(/^2\. Last ferry/, queue).innerText(),
    /Editing privately/,
  );
  assert.match(await button(/^1\. Hill road/, queue).innerText(), /1, 2/);
  assert.deepEqual(await canvas.boundingBox(), before);

  // The private shortcut must neither reload the active draft nor skip a
  // dirty-navigation decision when switching to a different cue.
  await page.getByLabel("Visible text").fill("New ferry clue");
  await button("Library").click();
  await button("New ferry clue", canvas).waitFor();
  await button("Queue").click();
  assert.equal(
    await page.getByLabel("Visible text").inputValue(),
    "New ferry clue",
  );
  assert.equal((await commands()).length, 1);
  await previewFerry.click();
  await button("Show on Screen 2", dialog).waitFor();
  assert.equal((await commands()).at(-1).scene.items[0].text, "New ferry clue");
  await page.keyboard.press("Escape");
  await button("Preview cue 1 · Hill road", queue).click();
  await button("Stay", dialog).click();
  await button("New ferry clue", canvas).waitFor();
  assert.equal((await commands()).length, 2);
  await button("Undo").click();
  await button("Screen 1", screens).click();
  await button("Preview for Screen 1").waitFor();
  await openTvCopy(page, button);
  await button("Old road", canvas).waitFor();
  assert.equal(await page.getByText(/Cue changed/).count(), 0);
  await previewFerry.click();
  await button("Show on Screen 1", dialog).click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(
    (await commands()).map((c) => c.action),
    ["preview", "preview", "preview", "show"],
  );
  assert.equal((await commands()).at(-1).target, 1);
  await button(/^2\. Last ferry/, queue)
    .getByText("1", { exact: true })
    .waitFor();
  assert.equal(
    await page.evaluate(
      () => window.controller.state.getState().status.screens[1].sceneId,
    ),
    "road",
  );

  await open(390, "media&count=8", 720);
  await button("Queue").click();
  assert.ok(
    await page.evaluate(() => document.body.scrollWidth <= window.innerWidth),
  );
  await page.evaluate(() => {
    const { state } = window.controller;
    const status = structuredClone(state.getState().status);
    Object.assign(status.screens[0], { page: 2, pages: 5 });
    state.setState({ status });
  });
  assert.match(await destination.locator(":checked").innerText(), /Page 2\/5/);
  assert.match(await destination.getAttribute("title"), /Manage screens/);
  await destination.selectOption("0");
  await button("Preview for all screens").waitFor();
  assert.equal(await button("Blank all").innerText(), "Blank all");
  await button("Queue").click();
  await previewFerry.click();
  await button("Show on all screens", dialog).waitFor();
  await page.keyboard.press("Escape");
  await button("The ferry", canvas).waitFor();
  assert.deepEqual(
    (await commands()).map((c) => c.action),
    ["preview"],
  );

  await open(1280, "media");
  const audio = page.getByRole("tab", { name: "Audio" });
  await audio.click();
  const mix = page.getByRole("tabpanel", { name: "Audio" });
  const position = await mix.boundingBox();
  for (const section of ["Queue", "Library"]) {
    await button(section).click();
    assert.equal(await audio.getAttribute("aria-selected"), "true");
    assert.deepEqual(await mix.boundingBox(), position);
  }
  assert.deepEqual(await commands(), []);
  await page.getByRole("tab", { name: "Scene", exact: true }).click();

  // Never reuse a shortcut if the selected display changes during a load.
  await button("Queue").click();
  await page.evaluate(() => (window.holdList = true));
  await previewFerry.click();
  await page.waitForFunction(() => !!window.finishList);
  await page.evaluate(async () => {
    const { state, select } = window.controller;
    await select(state.getState().status, 2);
    window.finishList();
  });
  await page
    .getByText(/Cue opened privately. Check the selected screens/)
    .waitFor();
  assert.deepEqual(await commands(), []);
  await button("Preview for Screen 2").click();
  await button("Show on Screen 2", dialog).waitFor();
  await page.keyboard.press("Escape");
  await open(1280, "media");
  await button("Queue").click();
  await page.getByLabel("Visible text").fill("Save before switching");
  await page.evaluate(() => (window.holdList = true));
  await previewFerry.click();
  await button("Save", dialog).click();
  await page.waitForFunction(() => !!window.finishList);
  assert.ok(await button("Library").isDisabled());
  await page.evaluate(() => window.finishList());
  await button("Show on Screen 1", dialog).waitFor();
  assert.equal((await commands())[0].scene.id, "ferry");
  await page.keyboard.press("Escape");
  await open(390, "media&library", 660);
  for (let i = 0; i < 10; i++) {
    await button("Queue").click();
    await button(/^Open next ·/).click();
  }
  await button("Queue").click();
  await button(/^11\. Road stop 7/, queue).waitFor();
  await page.waitForFunction(() => {
    const row = document.querySelector('[aria-current="step"]');
    const rail = row?.parentElement;
    if (!rail || !rail.clientHeight) return false;
    return (
      row.offsetTop >= rail.scrollTop &&
      row.offsetTop + row.offsetHeight <= rail.scrollTop + rail.clientHeight + 1
    );
  });
  console.log(
    "Private queue previews follow the current draft and original destination, with explicit Show",
  );
}

async function checkBrowserLayout({ page, open, button }) {
  const queue = page.getByRole("group", { name: "Scene queue" });
  const layout = (...nodes) =>
    Promise.all(nodes.map((node) => node.boundingBox()));
  for (const width of [897, 1280]) {
    await open(width, "media");
    const sources = page.getByText("Campaign sources");
    await sources.click();
    const search = page.getByLabel("Search campaign sources");
    await button("The coast").waitFor();
    const start = await search.boundingBox();
    await search.fill("nothing matches");
    assert.deepEqual(
      await search.boundingBox(),
      start,
      "Filtering sources at " + width,
    );
    await sources.click();
    const library = () =>
      layout(
        button(/^Hill road/),
        button(/^Last ferry/),
        button("Favourite Last ferry"),
      );
    const before = await library();
    await page.evaluate(async () => {
      for (const target of [1, 2])
        window.changeVisualSeat(target, {
          sceneId: "ferry",
          title: "Last ferry",
        });
      await window.controller.poll();
    });
    await button(/^Last ferry.*Screen 1/).waitFor();
    assert.deepEqual(
      await library(),
      before,
      "Library screen indicators at " + width,
    );

    await button("Queue").click();
    const cue = button(/^2\. Last ferry/, queue);
    const cues = () =>
      layout(
        queue,
        button(/^1\. Hill road/, queue),
        cue,
        button(/^Preview cue 2/, queue),
      );
    const initial = await cues();
    await cue.click();
    await cue.getByText("Editing privately").waitFor();
    assert.deepEqual(
      await cues(),
      initial,
      "Changing the active cue at " + width,
    );
    await page.evaluate(async () => {
      window.changeVisualSeat(1, {
        display: "sending",
        title: "Hill road",
        lastPaint: {
          sceneId: "ferry",
          title: "Last ferry",
          revision: 3,
          variant: false,
        },
      });
      await window.controller.poll();
    });
    await page
      .getByRole("region", { name: "Queue" })
      .getByText("Sending Hill road")
      .waitFor();
    assert.deepEqual(
      await cues(),
      initial,
      "A pending screen update at " + width,
    );
  }
}
