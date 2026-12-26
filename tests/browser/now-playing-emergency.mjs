import assert from "node:assert/strict";

export async function checkEmergencyUx({ open, page, button }) {
  const panel = page.getByRole("dialog", { name: "Now playing" });
  await open(1280, "watch&media&mix");
  await page.evaluate(() => {
    window.rejectEmergency = true;
    return window.setPlaying("road");
  });
  await button("Now playing").click();
  const stop = button("Stop all audio", panel);
  const blank = button("Blank all screens", panel);
  assert.equal(await stop.innerText(), "Stop all audio");
  assert.equal(await blank.innerText(), "Blank all screens");
  await stop.click();
  const audio = panel
    .getByRole("alert")
    .filter({ hasText: "Stop all audio unconfirmed" });
  await audio.waitFor();
  await blank.click();
  const picture = panel
    .getByRole("alert")
    .filter({ hasText: "Blank unconfirmed" });
  await picture.waitFor();
  await page.evaluate(() => window.controller.poll());
  for (const alert of [picture, audio]) {
    assert.match(await alert.innerText(), /Screen 1, Screen 2/);
    assert.match(await alert.innerText(), /Host rejected/);
    await button("Check screens", alert).click();
  }
  await picture.getByText("Screen 2 · On screen").waitFor();
  await audio.getByText("Screen 1 · Audio still enabled").waitFor();
  assert.deepEqual(
    await page.evaluate(() =>
      window.actions
        .filter((a) => ["blank", "stopAudio"].includes(a.action))
        .map((a) => [a.action, a.target]),
    ),
    [
      ["stopAudio", 0],
      ["blank", 0],
    ],
    "Checking must never repeat an emergency command",
  );
  await button("Dismiss blank warning for Screen 1, Screen 2", picture).click();
  await picture.waitFor({ state: "hidden" });
  await button("More for Screen 1", panel).click();
  await button("Blank Screen 1", panel).click();
  await picture.waitFor();
  assert.match(await picture.innerText(), /Screen 1 · Blank unconfirmed/);
  assert.doesNotMatch(await picture.innerText(), /Screen 2/);
  // The TV in slot 1 has since been replaced. Do not attribute a fresh
  // confirmation from the new pairing to the old emergency command.
  await page.evaluate(() =>
    window.changeVisualSeat(1, { pairingRevision: 200 }),
  );
  await button("Check screens", picture).click();
  await picture.getByText(/Connection changed/).waitFor();
  await page.evaluate(() => {
    window.rejectEmergency = false;
  });
  await stop.click();
  await audio.waitFor({ state: "hidden" });
  await picture.waitFor();
  await blank.click();
  await picture.waitFor({ state: "hidden" });
  await page.evaluate(() => {
    window.controller.state.setState({
      checkPreviousScreen: true,
      previousTargets: [2],
    });
  });
  await panel
    .getByRole("alert")
    .filter({ hasText: /Check Screen 2.*previous TV/ })
    .waitFor();
  await button("Dismiss previous TV warning", panel).click();
  assert.equal(
    await page.evaluate(
      () => window.controller.state.getState().checkPreviousScreen,
    ),
    false,
  );
  // A pause covers Now playing until the GM folds it. The folded strip lies
  // behind this window, so the way back has to be in the window itself.
  for (const width of [1280, 390]) {
    await open(width, "watch&media&mix");
    await button("Now playing").click();
    await panel.waitFor();
    assert.equal(await panel.getByText("The table is paused.").count(), 0);
    await page.evaluate(() => {
      window.refuseResume = true;
      window.pauseTable({ id: "p1" });
    });
    const notice = page.getByRole("dialog", { name: "The table is paused." });
    await button("Keep working", notice).click();
    await notice.waitFor({ state: "hidden" });
    const resume = button("Resume table", panel);
    if (process.env.CF_SCENE_SHOTS)
      await page.screenshot({
        path: "src-tauri/target/paused-" + width + ".png",
      });
    assert.ok(
      await panel.evaluate((node) => node.scrollWidth <= node.clientWidth),
      "the paused header is too wide at " + width,
    );
    await resume.click();
    await panel.getByText("The host did not answer.").waitFor();
    await page.evaluate(() => (window.refuseResume = false));
    await resume.click();
    await panel.getByText("The table is paused.").waitFor({ state: "hidden" });
    assert.deepEqual(await page.evaluate(() => window.resumed), ["p1"]);
    assert.ok(await panel.isVisible());
  }
  // Nested dialogs own the active focus and must surface their own failure
  // too. Use the controller's selected All target, which takes the run path.
  await open(1280, "watch&playingControls&camera&items");
  await page.evaluate(() => {
    window.rejectEmergency = true;
    const { state, select } = window.controller;
    return select(state.getState().status, 0);
  });
  assert.equal(
    await page.evaluate(() => window.controller.state.getState().status.target),
    0,
  );
  await button("Now playing").click();
  await button("Reveal", panel).click();
  const reveal = page.getByRole("dialog", { name: "Reveal layer" });
  await button("Blank all screens", reveal).click();
  await reveal
    .getByRole("alert")
    .filter({ hasText: "Blank unconfirmed" })
    .waitFor();
  await button("Cancel", reveal).click();
  await reveal.waitFor({ state: "hidden" });
  await picture.waitFor();
  await button("Dismiss blank warning for Screen 1, Screen 2", picture).click();
  await picture.waitFor({ state: "hidden" });
  console.log(
    "Now Playing reports each failed emergency action and checks the original TVs without replaying commands",
  );
}
