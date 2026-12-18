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
    window.revoke = true;
    return window.controller.poll();
  });
  await page.evaluate(() => {
    for (const target of [1, 2])
      window.changeVisualSeat(target, {
        pendingPlayback: {
          id: "ferry-request",
          name: "Last ferry",
          sceneId: "ferry",
          status: "buffering",
        },
      });
    return window.controller.poll();
  });
  await queue
    .locator("li")
    .filter({ hasText: "Hill road" })
    .getByText("Live", { exact: true })
    .waitFor();
  await queue
    .locator("li")
    .filter({ hasText: "Last ferry" })
    .getByText("Requested", { exact: true })
    .waitFor();
  await button("Cancel switch on Screens 1 and 2", panel).click();
  await panel.getByText("Switch cancelled · Screens 1 and 2").waitFor();
  await panel.getByText("On screen · Hill road").waitFor();
  await queue
    .getByText("Requested", { exact: true })
    .waitFor({ state: "detached" });
  const name = button(/Inspect saved scene · 1\. Hill road/, queue);
  await name.press("Enter");
  const preview = page.getByRole("dialog", {
    name: "Private preview · Hill road",
  });
  await preview.getByText(/Could not load/).waitFor();
  await page.evaluate(() => (window.revoke = false));
  await button("Try again", preview).click();
  await preview
    .getByRole("img", { name: "Saved picture of Hill road" })
    .evaluate((img) => img.decode());
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "detached" });
  await focused(name);
  const presentations = () =>
    page.evaluate(() =>
      window.actions
        .filter((c) => ["show", "preview", "updateLive"].includes(c.action))
        .map((c) => c.action),
    );
  assert.deepEqual(await presentations(), []);
  const restart = button(/1\. Hill road · Restart from saved/, queue);
  assert.match(
    await restart.getAttribute("title"),
    /Temporary changes will reset/,
  );
  await restart.click();
  await page.waitForFunction(() =>
    window.actions.some((c) => c.action === "show"),
  );
  assert.deepEqual(await presentations(), ["preview", "show"]);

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
  await name.waitFor();
  assert.deepEqual(
    await layout(),
    before,
    "Opening the short-window queue keeps the monitor and controls in place",
  );
  await name.press("Escape");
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
    "Now Playing keeps private inspection, keyboard map travel, tab navigation and compact transport in place",
  );
}
