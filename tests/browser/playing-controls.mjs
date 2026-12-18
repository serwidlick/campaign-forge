import assert from "node:assert/strict";

export async function checkPlayingControls({ open, page, button }) {
  const query = "watch&playingControls&camera&items";
  const panel = page.getByRole("dialog", { name: "Now playing" });
  const controls = panel.getByRole("region", { name: "Scene controls" });
  const track = controls.getByRole("group", { name: "Alarm", exact: true });
  const updates = () =>
    page.evaluate(() =>
      window.actions.filter((c) => c.action === "updateLive"),
    );
  const valueShown = async (value) =>
    track.getByText(value + " / 6", { exact: true }).waitFor();
  await open(1280, query);
  await button("Now playing").click();
  await valueShown(2);
  assert.ok(
    await button(
      "Increase progress",
      controls.getByRole("group", { name: "Locked", exact: true }),
    ).isDisabled(),
  );
  assert.equal(await page.getByText("Edit live", { exact: true }).count(), 0);
  assert.equal(
    await page.evaluate(() =>
      window.actions.some((c) => c.action === "editLive"),
    ),
    false,
  );
  await controls.getByLabel("Number of dice").selectOption("2");
  await controls.getByLabel("Die type").selectOption("8");
  await button("Roll privately", controls).click();
  const rolled = await controls.getByText(/^Private · 2d8/).innerText();
  await controls.getByLabel("Die type").selectOption("20");
  await page.keyboard.press("Escape");
  await button(
    "Cancel",
    page.getByRole("dialog", { name: "Discard private rolls?" }),
  ).click();
  await page.evaluate(() => {
    window.beforeLiveReceipt = () =>
      new Promise((resolve) => {
        window.releaseStep = () => {
          delete window.beforeLiveReceipt;
          resolve();
        };
      });
  });
  const plus = button("Increase progress", track);
  await plus.click();
  await page.waitForFunction(() => window.releaseStep !== undefined);
  await plus.click();
  await plus.click();
  await valueShown(5);
  assert.equal((await updates()).length, 1);
  assert.equal(
    await panel
      .getByText(
        /Waiting for Screen|Refresh(ing)? picture|last live copy|without saving/i,
      )
      .count(),
    0,
  );
  await page.evaluate(() => window.releaseStep());
  await waitForUpdates(page, 3);
  await valueShown(5);
  assert.deepEqual(
    (await updates()).map((c) => [
      c.sceneControls,
      c.target,
      c.scene.items[0].progress.value,
      c.scene.items[2].dice ?? null,
    ]),
    [3, 4, 5].map((n) => [true, 0, n, null]),
  );
  assert.equal(await controls.getByText(/^Private · 2d8/).innerText(), rolled);
  await button("Show result", controls).click();
  await controls
    .getByText(rolled.replace("Private", "On screen"), { exact: true })
    .waitFor();
  assert.equal((await updates()).at(-1).scene.items[2].dice.sides, 8);
  await button("Roll privately", controls).click();
  await button("Discard roll", controls).click();
  assert.equal((await updates()).length, 4);
  await button("Clear public result", controls).click();
  await controls.getByText("On screen · Ready", { exact: true }).waitFor();
  await button("Reveal", controls).click();
  const dialog = page.getByRole("dialog", { name: "Reveal layer" });
  await button("Apply", dialog).waitFor();
  assert.equal(
    await dialog.getByText(/private preview|preview change/i).count(),
    0,
  );
  assert.equal(await dialog.locator("iframe, img").count(), 0);
  assert.equal((await updates()).length, 5);
  await button("Apply", dialog).click();
  await dialog.waitFor({ state: "hidden" });
  const reveal = (await updates()).at(-1);
  assert.equal(reveal.scene.items[3].hidden, false);
  assert.equal(reveal.reviewProof, "reviewed");
  await controls.getByText(/^Layers ·/).click();
  await button("Edit caption", controls).click();
  const caption = page.getByRole("dialog", { name: "Edit caption" });
  await caption
    .getByRole("textbox", { name: "Caption", exact: true })
    .fill("South road");
  assert.equal((await updates()).length, 6);
  assert.equal(await button("Preview change", caption).count(), 0);
  await button("Apply", caption).click();
  await caption.waitFor({ state: "hidden" });
  assert.equal((await updates()).at(-1).scene.items[1].text, "South road");
  await button("Start encounter", controls).click();
  await button("Next turn", controls).waitFor();
  await button("Next turn", controls).click();
  await controls.getByText("Now · Masked rider").waitFor();
  await controls
    .getByText(/Masked rider/)
    .first()
    .waitFor();
  assert.equal(await controls.getByText(/Secret identity/).count(), 0);
  await button("Previous turn", controls).click();
  await controls.getByText("Now · Mira").waitFor();
  await button("Advance day", controls).click();
  await controls.getByText("8 Hammer 1492").waitFor();
  assert.deepEqual(
    (await updates()).flatMap((c) => (c.sceneStep ? [c.sceneStep.kind] : [])),
    ["start", "next", "previous", "day"],
  );
  await assertFilesUnchanged(page);
  assert.equal(await button("Save as new scene", panel).count(), 0);
  await controls.getByLabel("Picture destination").selectOption("2");
  await button("Use Screen 2").click();
  await button("Roll privately", controls).click();
  await controls.getByLabel("Picture destination").selectOption("0");
  await button(
    "Cancel",
    page.getByRole("dialog", { name: "Discard private rolls?" }),
  ).click();
  assert.equal(
    await controls.getByLabel("Picture destination").inputValue(),
    "2",
  );
  const beforeSplit = await controls.getByText(/^Private ·/).innerText();
  await plus.click();
  await panel
    .getByText("Choose a playing scene", { exact: true })
    .waitFor({ state: "attached" });
  assert.equal((await updates()).at(-1).target, 2);
  assert.equal(await button("Increase progress", controls).count(), 0);
  const picker = panel.getByLabel("Playing scene");
  await picker.selectOption({ label: "Hill road · Screen 1" });
  await button(
    "Cancel",
    page.getByRole("dialog", { name: "Discard private rolls?" }),
  ).click();
  await picker.selectOption({ label: "Hill road · Screen 2" });
  await controls.getByText(beforeSplit, { exact: true }).waitFor();
  assert.equal((await updates()).at(-1).scene.items[2].dice ?? null, null);
  await button("Show result", controls).click();
  await controls
    .getByText(beforeSplit.replace("Private", "On screen"), { exact: true })
    .waitFor();
  assert.equal((await updates()).at(-1).target, 2);
  for (const width of [320, 390]) {
    await open(width, query);
    await button("Now playing").tap();
    await valueShown(2);
    await plus.tap();
    await valueShown(3);
    assert.ok(
      await controls.evaluate(
        (node) => node.scrollWidth <= node.clientWidth + 1,
      ),
    );
  }
  // A burst during an outstanding battle camera paint must be sequenced
  // after zoom. Each step sees the confirmed camera, never a mixed request.
  await open(1280, query);
  await button("Now playing").click();
  await valueShown(2);
  await page.evaluate(() => {
    window.beforeLiveReceipt = () =>
      new Promise((resolve) => {
        window.finishZoom = () => {
          delete window.beforeLiveReceipt;
          resolve();
        };
      });
  });
  await button("Zoom in", panel).click();
  await page.waitForFunction(() => !!window.finishZoom);
  await plus.click();
  await plus.click();
  await plus.click();
  assert.equal((await updates()).length, 1);
  await valueShown(5);
  await page.evaluate(() => window.finishZoom());
  await waitForUpdates(page, 4);
  await valueShown(5);
  const sent = await updates();
  assert.deepEqual(
    sent.map((c) => c.scene.items[0].progress.value),
    [2, 3, 4, 5],
  );
  assert.ok(sent.every((c) => c.scene.items.at(-1).view.zoom > 1));
  await button("Reset progress", track).click();
  await valueShown(0);
  await waitForUpdates(page, 5);
  await page.evaluate(() => {
    window.beforeLiveReceipt = () =>
      new Promise((resolve) => {
        window.finishStep = () => {
          delete window.beforeLiveReceipt;
          resolve();
        };
      });
  });
  await plus.click();
  await page.waitForFunction(() => !!window.finishStep);
  await button("Decrease progress", track).click();
  await page.evaluate(() => window.finishStep());
  await page.waitForFunction(
    () => window.actions.filter((c) => c.action === "updateLive").length === 7,
  );
  await valueShown(0);
  // One Apply validates a prepared swap and sends it atomically.
  await controls.getByText(/^Layers ·/).click();
  const old = controls.getByRole("group", { name: "Old road", exact: true });
  await button("Replace", old).click();
  const swap = page.getByRole("dialog", { name: "Replace layer" });
  await button("Apply", swap).click();
  await swap.waitFor({ state: "hidden" });
  const items = (await updates()).at(-1).scene.items;
  assert.ok(items[1].hidden && !items[3].hidden);
  await button("Calendar display", controls).click();
  const date = page.getByRole("dialog", { name: "Calendar display" });
  await date.getByRole("combobox").selectOption("festival");
  await button("Apply", date).click();
  await date.waitFor({ state: "hidden" });
  assert.equal((await updates()).at(-1).scene.items[5].sourceId, "festival");
  assert.equal(await page.evaluate(() => window.savedSettings), undefined);
  // Closing during a host check must never apply a late response.
  const startReveal = async () => {
    await page.evaluate(() => {
      window.beforeLayerApproval = () =>
        new Promise((resolve) => {
          window.releaseLayer = () => {
            delete window.beforeLayerApproval;
            delete window.releaseLayer;
            resolve();
          };
        });
    });
    await button("Reveal", controls).click();
    await button("Apply", dialog).click();
    await page.waitForFunction(() => !!window.releaseLayer);
    assert.ok(await button("Checking…", dialog).isDisabled());
  };
  await startReveal();
  await button("Cancel", dialog).click();
  await page.evaluate(() => window.releaseLayer());
  await dialog.waitFor({ state: "hidden" });
  assert.equal((await updates()).length, 9);
  // A different GM changes the picture while the check is in flight.
  await startReveal();
  await page.evaluate(() => window.refreshPicture());
  await page.evaluate(() => window.releaseLayer());
  await dialog.getByRole("alert").waitFor();
  assert.ok(await button("Apply", dialog).isDisabled());
  await button("Cancel", dialog).click();
  assert.equal((await updates()).length, 9);
  // Changing a TV revision while a caption is private must not lose the
  // typed text or let an old edit overwrite the new picture.
  await open(1280, "watch");
  await button("Now playing").click();
  await controls.getByText(/^Layers ·/).click();
  await button("Edit caption", controls).click();
  await caption.getByRole("textbox").fill("My unfinished caption");
  await page.evaluate(() => window.refreshPicture());
  await page.waitForFunction(
    () => window.actions.filter((c) => c.action === "readLive").length >= 2,
  );
  assert.equal(
    await caption.getByRole("textbox").inputValue(),
    "My unfinished caption",
  );
  assert.ok(await button("Apply", caption).isDisabled());
  await button("Cancel", caption).click();
  assert.equal((await updates()).length, 0);
  // Losing confirmation discards the remaining intents, including after
  // reconnect. Re-reading the TV shows the one step it actually accepted.
  await open(1280, query);
  await button("Now playing").click();
  await valueShown(2);
  await page.evaluate(() => {
    window.beforeLiveReceipt = () =>
      new Promise((_, reject) => {
        window.loseReceipt = () => {
          delete window.beforeLiveReceipt;
          reject(Error("Unconfirmed step"));
        };
      });
  });
  await plus.click();
  await page.waitForFunction(() => !!window.loseReceipt);
  await plus.click();
  await page.evaluate(() => window.loseReceipt());
  await valueShown(3);
  await button("Check screens", controls).click();
  await plus.click();
  await valueShown(4);
  await waitForUpdates(page, 2);
  assert.deepEqual(
    (await updates()).map((c) => c.scene.items[0].progress.value),
    [3, 4],
  );
  // Lose a single status poll with the same GM, Show and dice layer.
  await button("Roll privately", controls).click();
  const privateRoll = await controls.getByText(/^Private ·/).innerText();
  await page.evaluate(async () => {
    const push = window.actions.push;
    window.actions.push = function (cmd) {
      if (cmd.action === "status") throw Error("Lost status");
      return push.call(this, cmd);
    };
    try {
      await window.controller.poll();
    } finally {
      window.actions.push = push;
    }
  });
  await panel.getByText(/Playback unconfirmed/).waitFor();
  assert.equal(
    await controls.getByText(privateRoll, { exact: true }).count(),
    0,
  );
  await page.evaluate(() => window.controller.poll());
  await controls.getByText(privateRoll, { exact: true }).waitFor();
  await page.evaluate(() => window.offline(true));
  await controls
    .getByText(privateRoll, { exact: true })
    .waitFor({ state: "hidden" });
  await page.evaluate(() => window.offline(false));
  // A reconnect restores access only after a fresh status receipt.
  await page.evaluate(() => window.controller.poll());
  await controls.getByText(privateRoll, { exact: true }).waitFor();
  // Another GM's replacement must not inherit the roll, even for the same scene.
  await page.evaluate(async () => {
    for (const target of [1, 2])
      window.changeVisualSeat(target, { presentationId: "replacement" });
    await window.controller.poll();
  });
  await picker.selectOption({ label: "Hill road · Screens 1, 2" });
  await button("Roll privately", controls).waitFor();
  assert.equal(await controls.getByText(/^Private ·/).count(), 0);
  await checkQueuedSwitch({ open, button, page, panel, controls, query });
  await checkTemporaryTurns({ open, button, page, controls, query });
  await open(1280, query + "&oldControls");
  await button("Now playing").click();
  await valueShown(2);
  assert.ok(await plus.isDisabled());
  assert.equal((await updates()).length, 0);
  console.log(
    "Now playing · checked changes, private dice, temporary turns and dates, split destinations and touch",
  );
}

async function checkQueuedSwitch({
  open,
  button,
  page,
  panel,
  controls,
  query,
}) {
  await open(1280, query);
  await button("Now playing").click();
  await button("Roll privately", controls).click();
  await controls.getByText(/^Private ·/).waitFor();
  await page.evaluate(() => {
    window.beforeLiveReceipt = () =>
      new Promise((resolve) => {
        window.finishStep = resolve;
      });
  });
  const alarm = controls.getByRole("group", { name: "Alarm", exact: true });
  await button("Increase progress", alarm).click();
  await page.waitForFunction(() => !!window.finishStep);
  await alarm.getByText("3 / 6").waitFor();
  const next = button("Show next · Last ferry", panel);
  await next.click();
  await button("Show next · Map and guide", panel).waitFor();
  assert.equal(
    await page.evaluate(() => window.actions.some((c) => c.action === "show")),
    false,
  );
  await page.evaluate(() => window.finishStep());
  await panel.getByRole("heading", { name: "Last ferry" }).waitFor();
  assert.equal(await page.getByRole("dialog").count(), 1);
  assert.equal(await panel.getByText(/^Private ·/).count(), 0);
  assert.deepEqual(
    await page.evaluate(() =>
      window.actions.filter((c) => c.action === "show").map((c) => c.scene.id),
    ),
    ["ferry"],
  );
  assert.equal(
    await panel
      .getByText(/without saving|last live copy|Waiting for Screen/)
      .count(),
    0,
  );
}

async function waitForUpdates(page, count) {
  await page.waitForFunction(
    (n) =>
      window.actions.filter((c) => c.action === "updateLive").length === n &&
      !window.controller.state.getState().busy,
    count,
  );
}

async function assertFilesUnchanged(page) {
  assert.deepEqual(
    await page.evaluate(() => [
      window.encounterFile.status,
      window.encounterFile.version,
      window.encounterFile.turn,
      window.savedSettings ?? null,
    ]),
    ["planned", "first", 0, null],
  );
}

async function checkTemporaryTurns({ open, button, page, controls, query }) {
  await open(1280, query + "&anonymousTurn");
  await button("Now playing").click();
  await controls.getByText("No public turn").waitFor();
  await button("Start encounter", controls).click();
  await button("Next turn", controls).click();
  await waitForUpdates(page, 2);
  await controls.getByText("No public turn").waitFor();
  assert.equal(
    await controls.getByText(/Masked rider|Secret identity/).count(),
    0,
  );
  await assertFilesUnchanged(page);
  await controls.getByLabel("Picture destination").selectOption("2");
  await button("Use Screen 2").click();
  await button("Advance day", controls).click();
  await waitForUpdates(page, 3);
  assert.deepEqual(
    await page.evaluate(() =>
      window.controller.state
        .getState()
        .status.screens.map((s) => Object.values(s.dateLabels)[0]),
    ),
    ["7 Hammer 1492", "8 Hammer 1492"],
  );
  await assertFilesUnchanged(page);
  await open(1280, query + "&oldSteps");
  await button("Now playing").click();
  await controls.getByText(/Update the host to run turns/).waitFor();
  assert.equal(await button("Advance day", controls).count(), 0);
  assert.equal(await button("Start encounter", controls).count(), 0);
  await assertFilesUnchanged(page);
  console.log(
    "Turns and dates stay within the selected Show, including anonymous turns and TV splits.",
  );
}
