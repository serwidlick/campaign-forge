import assert from "node:assert/strict";

export async function checkLiveWorkspace({ open, page, button }) {
  const panel = page.getByRole("dialog", { name: "Now playing" });
  const queue = panel.getByRole("navigation", { name: "Play order" });
  const focused = async (locator) =>
    assert.ok(await locator.evaluate((el) => el === document.activeElement));
  const start = async (query, width = 1280, height = 820) => {
    await open(width, query, height);
    await page.evaluate(() => window.setPlaying("road"));
    await button("Now playing").click();
  };
  const rich =
    "watch&playingControls&camera&items&visuals&weather&layered&media&mix";
  await start(rich);
  const scene = panel.getByRole("tab", { name: "Scene", exact: true });
  const visuals = panel.getByRole("tab", { name: /^Visuals 4/ });
  const sounds = panel.getByRole("tab", { name: /^Sounds 1/ });
  await panel.getByRole("region", { name: "Scene controls" }).waitFor();
  await scene.press("ArrowRight");
  await focused(visuals);
  await panel.getByRole("region", { name: "Visual cues" }).waitFor();
  await visuals.press("End");
  await focused(sounds);
  await button(/Door creak/, panel).waitFor();
  await sounds.press("ArrowRight");
  await focused(scene);
  assert.equal(await scene.getAttribute("aria-selected"), "true");
  await page.evaluate(() => {
    window.changeVisualSeat(1, { display: "sending" });
    return window.controller.poll();
  });
  const status = panel.getByRole("status", { name: "Screen 1 status" });
  await status.getByText("Picture sending").waitFor();
  await status.getByText(/Audio playing/).waitFor();
  assert.ok(await status.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await page.evaluate(() => {
    window.changeVisualSeat(1, { display: "showing", variant: "temporary" });
    window.actions.length = 0;
    return window.controller.poll();
  });
  const rows = queue.getByRole("listitem");
  const road = button(/^1\. Hill road/, queue);
  const ferry = button(/^2\. Last ferry/, queue);
  const live = queue.locator("li[data-live]");
  const requested = queue.locator("li[data-requested]");
  await live.filter({ hasText: "Hill road" }).waitFor();
  for (const row of await rows.all()) {
    assert.equal(await row.getByRole("button").count(), 1);
    assert.equal(await row.getByRole("link").count(), 0);
    assert.equal(await row.locator('[aria-haspopup="dialog"]').count(), 0);
    assert.equal(
      await row.innerText(),
      await row.locator("[data-cue-name]").innerText(),
    );
  }
  const rowLayout = () =>
    rows.evaluateAll((items) =>
      items.map((row) => {
        const { x, y, width, height } = row.getBoundingClientRect();
        const name = row
          .querySelector("[data-cue-name]")
          .getBoundingClientRect();
        return [x, y, width, height, name.x, name.y];
      }),
    );
  const initial = await rowLayout();
  // A click on the name goes straight through the host's approval, without
  // opening a private preview or adding another action to the row.
  await page.evaluate(() => {
    window.holdPreview = true;
    window.bufferShow = true;
  });
  await ferry.locator("[data-cue-name]").click();
  await page.waitForFunction(() => !!window.finishPreview);
  assert.deepEqual(await rowLayout(), initial, "Checking keeps rows in place");
  await page.evaluate(() => {
    window.holdPreview = false;
    window.finishPreview();
  });
  await requested.filter({ hasText: "Last ferry" }).waitFor();
  await live.filter({ hasText: "Hill road" }).waitFor();
  assert.deepEqual(await rowLayout(), initial, "Buffering keeps rows in place");
  await button("Cancel switch on Screens 1 and 2", panel).click();
  await panel.getByText("Switch cancelled · Screens 1 and 2").waitFor();
  await panel.getByText("On screen · Hill road").waitFor();
  await requested.waitFor({ state: "detached" });
  assert.deepEqual(
    await rowLayout(),
    initial,
    "Cancelling keeps rows in place",
  );
  await page.evaluate(() => (window.bufferShow = false));
  const presentations = () =>
    page.evaluate(() =>
      window.actions
        .filter((c) => ["show", "preview", "updateLive"].includes(c.action))
        .map((c) => [c.action, c.scene.id]),
    );
  assert.deepEqual(await presentations(), [
    ["preview", "ferry"],
    ["show", "ferry"],
  ]);
  await road.locator("[data-cue-name]").click();
  await page.waitForFunction(() =>
    window.actions.some((c) => c.action === "show" && c.scene.id === "road"),
  );
  await ferry.click({ trial: true });
  await ferry.press("Enter");
  await live.filter({ hasText: "Last ferry" }).waitFor();
  assert.deepEqual(await rowLayout(), initial, "Switching keeps rows in place");
  assert.equal(await page.getByRole("dialog").count(), 1);
  assert.deepEqual(await presentations(), [
    ["preview", "ferry"],
    ["show", "ferry"],
    ["preview", "road"],
    ["show", "road"],
    ["preview", "ferry"],
    ["show", "ferry"],
  ]);

  await start("watch&media&mix&audioGroups&liveMap&details&linkMap");
  const locations = button("Map locations", panel);
  await locations.press("Enter");
  const menu = panel.getByRole("menu", { name: "Map locations" });
  const marks = menu.getByRole("menuitem");
  const harbour = menu.getByRole("menuitem", { name: /Harbour.*Open map/ });
  await harbour.waitFor();
  assert.equal(await marks.count(), 3);
  await harbour.press("ArrowDown");
  await focused(menu.getByRole("menuitem", { name: /Forest.*Focus/ }));
  await page.keyboard.press("Home");
  await focused(harbour);
  await page.keyboard.press("Enter");
  const back = button("Back to The coast", panel);
  await back.waitFor();
  await focused(back);
  await back.press("Enter");
  await locations.waitFor();
  await focused(locations);

  await open(1280, "watch&media&mix&audioGroups&count=3");
  await page.evaluate(() =>
    window.setPlaying("road", { 1: "a", 2: "a", 3: "b" }),
  );
  await button("Now playing").click();
  await panel
    .getByLabel("Playing scene")
    .selectOption({ label: "Hill road · Screens 1, 2" });
  await panel
    .getByLabel("Viewing screen")
    .selectOption({ label: "Watching Screen 3" });
  await panel.locator('[data-screen-monitor="3"]').waitFor();
  await panel
    .getByText("Controlling", { exact: true })
    .filter({ visible: true })
    .last()
    .locator("..")
    .getByText("Screens 1, 2", { exact: true })
    .waitFor();
  await panel.getByRole("slider", { name: "Live volume" }).press("ArrowLeft");
  await page.waitForFunction(() =>
    window.actions.some(
      (c) => c.action === "playback" && c.playback.op === "level",
    ),
  );
  const affected = await page.evaluate(() =>
    Object.keys(
      window.actions.findLast((c) => c.action === "playback").playback
        .sequences,
    ),
  );
  assert.deepEqual(
    affected,
    ["1", "2"],
    "Watching the third TV leaves both mixer destinations unchanged",
  );
  await start(rich, 900, 600);
  const monitor = panel.locator("[data-screen-monitor]");
  await monitor.waitFor();
  const transport = button("Pause scene", panel);
  await transport.waitFor();
  const layout = () =>
    Promise.all([monitor.boundingBox(), transport.boundingBox()]);
  const before = await layout();
  const toggle = button("Queue", panel);
  await toggle.click();
  await road.waitFor();
  assert.deepEqual(
    await layout(),
    before,
    "Opening the short-window queue keeps the monitor and controls in place",
  );
  await road.press("Escape");
  await focused(toggle);
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  for (const element of [
    transport,
    scene,
    button("More for Screen 2", panel),
  ]) {
    const rect = await element.boundingBox();
    const viewport = await panel.boundingBox();
    assert.ok(
      rect.y >= viewport.y &&
        rect.y + rect.height <= viewport.y + viewport.height,
    );
  }
  console.log(
    "Now Playing keeps one-click queue rows stable through validation, buffering and switching, with keyboard map travel, tabs and compact transport",
  );
}
