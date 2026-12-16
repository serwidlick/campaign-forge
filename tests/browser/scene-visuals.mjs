import assert from "node:assert/strict";

export async function checkSceneVisuals({ open, page, button, canvas }) {
  const panel = page.getByRole("dialog");
  const triggers = () =>
    page.evaluate(() =>
      window.actions.filter((cmd) =>
        ["clearVisual", "triggerVisual"].includes(cmd.action),
      ),
    );
  await open(1320, "visuals");
  await page
    .getByText(/^Visual cues/)
    .first()
    .click();
  await button("Add cue").click();
  await page.getByLabel("Visual type").selectOption("title");
  await page.getByLabel("GM name").fill("Enter West Light");
  await page.getByLabel("Player text").fill("West Light");
  await button("Try here").click();
  await canvas.getByText("West Light", { exact: true }).waitFor();
  await button("Done").click();
  await button("Preview for Screen 1").click();
  await button(/Enter West Light.*Try here/, panel).click();
  await panel.getByText("West Light", { exact: true }).waitFor();
  assert.equal((await triggers()).length, 0, "Trials stay private");
  await button("Back to scene", panel).click();
  await button("Now playing").click();
  assert.equal(
    await button("Enter West Light", panel).count(),
    0,
    "A draft cannot change the current buttons",
  );
  await button("Watch the cliff", panel).click();
  await button("Clear visual on Screen 1 and 2", panel).waitFor();
  assert.deepEqual(
    (await triggers())[0].visualTargets.map((s) => s.target),
    [1, 2],
  );
  await button("Clear visual on Screen 1 and 2", panel).click();
  await panel.getByText("Clear sent to Screen 1 and 2").waitFor();
  await panel.getByLabel("Visual destination").selectOption("2");
  await button("Watch the cliff", panel).click();
  await button("Clear visual on Screen 2", panel).waitFor();
  assert.deepEqual(
    (await triggers())[2].visualTargets.map((s) => s.target),
    [2],
  );
  assert.equal(
    await page.evaluate(() => window.controller.state.getState().status.target),
    1,
  );
  await button("Close", panel).click();
  await button("Preview for Screen 1").click();
  await button(/(Update|Show) on Screen 1/, panel).click();
  await panel.waitFor({ state: "hidden" });
  await button("Now playing").click();
  const picker = panel.getByLabel("Playing scene");
  assert.equal(
    await picker.inputValue(),
    "",
    "Independent Shows of one scene need an explicit choice",
  );
  await picker.selectOption({ index: 1 });
  await button("Enter West Light", panel).click();
  await button("Clear visual on Screen 1", panel).waitFor();
  const last = (await triggers()).at(-1);
  assert.deepEqual(
    last.visualTargets.map((t) => t.target),
    [1],
  );
  assert.ok(
    !JSON.stringify(last).includes("West Light"),
    "The command contains an ID, never draft text",
  );
  await page.evaluate(() => window.refreshPicture());
  await button("Clear visual on Screen 1", panel).waitFor({ state: "hidden" });
  assert.equal(
    await panel.getByText(/No paint confirmation/).count(),
    0,
    "A later map edit cannot undo confirmation",
  );
  await open(1320, "visuals&linked");
  await button("Now playing").click();
  await panel.getByLabel("Include linked sounds").uncheck();
  await page.evaluate(() => {
    window.holdVisualStatus = true;
  });
  await button("Watch the cliff", panel).click();
  await page.waitForFunction(() => !!window.finishVisualStatus);
  assert.ok(
    await button("Watch the cliff", panel).isDisabled(),
    "Wait for the new sequence before repeating a cue",
  );
  await page.evaluate(() => window.finishVisualStatus());
  await button("Clear visual on Screen 1 and 2", panel).waitFor();
  assert.equal((await triggers()).at(-1).visualOnly, true);
  await panel.getByLabel("Include linked sounds").check();
  await panel.getByLabel("Visual destination").selectOption("2");
  await button(/Play visual only/, panel).click();
  const silent = (await triggers()).at(-1);
  assert.equal(silent.visualOnly, true);
  assert.deepEqual(
    silent.visualTargets.map((s) => s.target),
    [2],
  );
  await open(1320, "visuals&cueLibrary");
  await page
    .getByText(/^Visual cues/)
    .first()
    .click();
  await button("Copy from scene").click();
  await page
    .getByLabel("Copy visual from saved scene")
    .selectOption("ferry/harbour");
  assert.equal(await page.getByLabel("GM name").inputValue(), "Arrival");
  assert.equal(
    await page.getByRole("combobox", { name: "Trigger" }).inputValue(),
    "",
  );
  await button("Duplicate cue").click();
  await button("Move cue up").click();
  await button("Done").click();
  await button("Add cue").click();
  await button("Place on canvas").click();
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 4, box.y + box.height / 4, {
    steps: 5,
  });
  await page.mouse.up();
  await button("Done").click();
  await button("Save scene").click();
  await page.waitForFunction(() => !!window.lastSavedScene);
  const saved = await page.evaluate(() => window.lastSavedScene);
  assert.equal(saved.version, 5);
  assert.deepEqual(
    saved.visualCues.map((c) => c.name),
    ["Arrival (copy)", "Arrival", "Cue 3"],
  );
  assert.ok(saved.visualCues.every((c) => c.id !== "harbour" && !c.cueEvent));
  assert.equal(new Set(saved.visualCues.map((c) => c.id)).size, 3);
  assert.ok(saved.visualCues[2].center.every((n) => Math.abs(n - 0.25) < 0.01));
  assert.equal((await triggers()).length, 0);
  await open(1320, "media&mix&visuals");
  await page.evaluate(async () => {
    window.changeVisualSeat(2, {
      presentationId: "still",
      playback: undefined,
    });
    await window.controller.poll();
  });
  await button("Now playing").click();
  await picker.selectOption({ label: "The inn · Screen 1" });
  await button("All channels", panel).click();
  await picker.selectOption({ label: "Hill road · Screen 2" });
  await panel.getByRole("heading", { name: "Hill road" }).waitFor();
  assert.equal(
    await panel.getByRole("region", { name: "All channels" }).count(),
    0,
  );
  // An automatic or second-GM effect can begin with no local button click.
  await page.evaluate(() => {
    window.changeVisualSeat(2, {
      visualSeq: 1,
      visualCue: {
        id: "cliff",
        requestId: "other",
        painted: true,
        remainingMs: 1000,
      },
    });
  });
  await button("Clear visual on Screen 2", panel).waitFor({ timeout: 1500 });
  await open(1320, "visuals&lateVisual");
  await button("Now playing").click();
  await button("Watch the cliff", panel).click();
  await panel.getByText(/Waiting for Screen 2/).waitFor();
  // Another GM replaces the first, already painted cue and the second
  // TV leaves the group before its own receipt can be delivered.
  await page.evaluate(() => {
    window.changeVisualSeat(1, {
      visualSeq: 2,
      visualCue: undefined,
      visualResult: { requestId: "new", state: "painted" },
    });
    window.changeVisualSeat(2, { phase: "idle" });
  });
  await panel.getByText("No paint confirmation from Screen 2.").waitFor();
  assert.equal(
    await panel.getByLabel("Playing scene").inputValue(),
    "",
    "The reduced group requires a new choice",
  );
  await open(390, "visuals&media");
  await button("Inspector").tap();
  await page
    .getByText(/^Visual cues/)
    .first()
    .tap();
  await button("Add cue").tap();
  await button("Place on canvas").tap();
  await page.getByRole("tab", { name: "Scene", exact: true }).tap();
  const phone = await canvas.boundingBox();
  await page.touchscreen.tap(
    phone.x + phone.width * 0.25,
    phone.y + phone.height * 0.5,
  );
  await button("Inspector").tap();
  await button("Finish placement").waitFor();
  const x = await page
    .getByRole("slider", { name: "Left", exact: true })
    .inputValue();
  assert.ok(
    Math.abs(Number(x) - 25) <= 1,
    "Placement survives the compact inspector switch",
  );
  await button("Try here").tap();
  await page.getByRole("tab", { name: "Scene", exact: true }).tap();
  await button("Inspector").tap();
  await button("Stop trial").waitFor();
  assert.equal((await triggers()).length, 0);
  await open(390, "visuals");
  await button("Now playing").tap();
  await button(/Visuals · 1/, panel).tap();
  await button("Watch the cliff", panel).tap();
  await button("Clear visual on Screen 1 and 2", panel).tap();
  await button("Blank all", panel).waitFor();
  assert.ok(await panel.evaluate((n) => n.scrollWidth <= n.clientWidth + 1));
  console.log(
    "Visual cues · private trials, separate and joint stills, mobile and desktop",
  );
}
