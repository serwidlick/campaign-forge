import assert from "node:assert/strict";

// Exercise the controller against a fixed, host-authored sequence. Wall
// time on the test machine never decides which command may follow another.
export async function checkCountdowns({ open, page, button, canvas }) {
  await open(1320, "watch&visuals&count=3");
  await page.evaluate(async () => {
    const read = window.watchScreen;
    window.watchScreen = async (...args) => {
      const result = await read(...args);
      if (result.target !== 3) result.output.countdowns = window.clocks;
      return result;
    };
    window.changeVisualSeat(3, { presentationId: "separate" });
    window.showClock = async (seq, running, remainingMs) => {
      const nowMs = Math.floor(performance.now());
      const untilMs = running ? nowMs + remainingMs : null;
      const rect = [0.6, 0.1, 0.32, 0.2];
      window.clocks = { seq, nowMs, layers: [{ rect, untilMs, remainingMs }] };
      for (const target of [1, 2])
        window.changeVisualSeat(target, {
          countdowns: [
            {
              id: "saved-clock",
              number: 1,
              durationMs: 90000,
              remainingMs,
              untilMs,
            },
          ],
          countdownSeq: seq,
        });
      await window.controller.poll();
    };
    await window.showClock(0, false, 90000);
  });
  await button("Now playing").click();
  const panel = page.getByRole("dialog", { name: "Now playing" });
  await panel.getByLabel("Playing scene").selectOption({ index: 1 });
  const group = panel.getByRole("group", { name: "Countdown 1" });
  const digits = panel
    .frameLocator("[data-screen-monitor] iframe")
    .locator("#countdowns > span");
  await digits.filter({ hasText: "01:30" }).waitFor();
  await panel.getByText("Countdown · Screen 1 and 2").waitFor();
  const command = async (label, seq, op) => {
    await button(label, group).click();
    if (seq === 0) {
      await button("Queued", group).waitFor();
      assert.equal(
        await page.evaluate(() =>
          window.actions.some((c) => c.action === "countdown"),
        ),
        false,
      );
      await page.evaluate(async () => {
        window.changeVisualSeat(2, { display: "showing" });
        await window.controller.poll();
      });
    }
    await page.waitForFunction(
      (n) =>
        window.actions.filter((c) => c.action === "countdown").length === n + 1,
      seq,
    );
    const last = await page.evaluate(() =>
      window.actions.filter((c) => c.action === "countdown").at(-1),
    );
    assert.equal(last.presentationId, "first");
    assert.equal(last.countdown.op, op);
    assert.equal(last.countdown.id, "saved-clock");
    assert.deepEqual(
      last.countdown.targets,
      [1, 2].map((target) => ({ target, revision: 8, seq })),
    );
    assert.ok(last.countdown.acceptByMs > 0);
  };
  // The GM can request a start while the other screen is catching up.
  await page.evaluate(async () => {
    window.changeVisualSeat(2, { display: "sending" });
    await window.controller.poll();
  });
  await command("Start", 0, "start");
  await page.evaluate(() => window.showClock(1, true, 90000));
  await digits.filter({ hasText: /01:2\d/ }).waitFor();
  await panel
    .getByLabel("Viewing screen")
    .selectOption({ label: "Viewing Screen 3" });
  await command("Pause", 1, "pause");
  await panel
    .getByLabel("Viewing screen")
    .selectOption({ label: "Viewing Screen 1" });
  await page.evaluate(() => window.showClock(2, false, 83400));
  await digits.filter({ hasText: "01:24" }).waitFor();
  await command("Resume", 2, "start");
  await page.evaluate(() => window.showClock(3, true, 83400));
  await button("Pause", group).waitFor();
  await command("Reset", 3, "reset");
  await page.evaluate(() => window.showClock(4, false, 90000));
  await digits.filter({ hasText: "01:30" }).waitFor();
  assert.ok(await button("Reset", group).isDisabled());
  // A different clock sequence must cancel a queued command.
  await page.evaluate(async () => {
    window.changeVisualSeat(2, { visualBusy: true });
    await window.controller.poll();
  });
  await button("Start", group).click();
  await button("Queued", group).waitFor();
  await page.evaluate(async () => {
    window.changeVisualSeat(2, { visualBusy: false });
    await window.showClock(5, false, 90000);
  });
  await panel.getByText(/Countdown change cancelled/).waitFor();
  assert.equal(
    await page.evaluate(
      () => window.actions.filter((c) => c.action === "countdown").length,
    ),
    4,
  );
  assert.equal(
    await page.evaluate(() =>
      window.actions.some((c) =>
        ["pointer", "updateLive", "show"].includes(c.action),
      ),
    ),
    false,
  );
  const projection = await page.evaluate(() => window.clocks);
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  await page.evaluate(async (countdowns) => {
    const png = document.createElement("canvas");
    png.width = 640;
    png.height = 360;
    countdowns.layers.push({
      ...countdowns.layers[0],
      remainingMs: 671000,
      transparent: false,
      border: "gold",
    });
    await window.testReceiver(
      { state: "present", revision: 4, frame: "clock", countdowns },
      png.toDataURL(),
    );
  }, projection);
  const tv = page
    .frameLocator('iframe[title="Test TV"]')
    .locator("#countdowns > span");
  await tv.filter({ hasText: "01:30" }).waitFor();
  await tv.filter({ hasText: "11:11" }).waitFor();
  await page.locator('iframe[title="Test TV"]').evaluate((node) => {
    Object.assign(node.style, {
      position: "fixed",
      top: "0",
      left: "0",
      zIndex: "9999",
    });
  });
  const face = tv.last();
  const fit = await face.evaluate((node) => [
    getComputedStyle(node).boxShadow,
    node.scrollWidth <= node.clientWidth,
    node.scrollHeight <= node.clientHeight,
  ]);
  assert.match(fit[0], /232, 183, 93/);
  assert.deepEqual(fit.slice(1), [true, true]);
  const stacked = await face.screenshot();
  await tv.first().evaluate((node) => (node.style.visibility = "hidden"));
  const single = await face.screenshot();
  assert.ok(
    stacked.equals(single),
    "The top opaque clock masks all earlier digits",
  );
  await page.evaluate(() => window.closeReceiver());

  // Three equal durations must still address the right clock after hiding,
  // restacking and reopening the saved scene.
  await open(1400, "watch&visuals&count=3&media&items");
  const inspector = page.getByLabel("Scene inspector");
  const picker = page.getByRole("dialog", { name: "Add item" });
  for (let i = 0; i < 3; i++) {
    await button("Add item").click();
    await button("Countdown", picker).click();
    await button("Add", picker).click();
    await picker.waitFor({ state: "hidden" });
  }
  await button("Hide Countdown 1", inspector).click();
  await button("Countdown 2", inspector).click();
  await button("Layer options", inspector).click();
  await page.getByRole("menuitem", { name: "Bring forward" }).click();
  await button("Save scene").click();
  await page.waitForFunction(() => window.lastSavedScene?.items.length === 4);
  const saved = await page.evaluate(() =>
    window.lastSavedScene.items.filter((i) => i.kind === "countdown"),
  );
  assert.deepEqual(
    saved.map((i) => i.countdownNumber),
    [1, 3, 2],
  );
  assert.ok(saved[0].hidden);
  await button(/^Last ferry/).click();
  await button(/^Hill road/).click();
  await button("Countdown 2", canvas).waitFor();
  const positions = await canvas
    .getByRole("button", { name: /^Countdown/ })
    .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("aria-label")));
  assert.deepEqual(positions, ["Countdown 3", "Countdown 2"]);
  await page.evaluate(async (clocks) => {
    window.changeVisualSeat(3, { presentationId: "separate" });
    for (const target of [1, 2]) {
      window.changeVisualSeat(target, {
        countdownSeq: 0,
        countdowns: clocks
          .filter((i) => !i.hidden)
          .map((i) => ({
            id: i.id,
            number: i.countdownNumber,
            durationMs: 60000,
            remainingMs: 60000,
            untilMs: null,
          })),
      });
    }
    await window.controller.poll();
  }, saved);
  await button("Now playing").click();
  await panel.getByLabel("Playing scene").selectOption({ index: 1 });
  await panel.getByRole("group", { name: "Countdown 3" }).waitFor();
  assert.equal(await group.count(), 0);
  await button(
    "Start",
    panel.getByRole("group", { name: "Countdown 2" }),
  ).click();
  await page.waitForFunction(() =>
    window.actions.some((c) => c.action === "countdown"),
  );
  assert.equal(
    await page.evaluate(
      () => window.actions.find((c) => c.action === "countdown").countdown.id,
    ),
    saved[2].id,
  );
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
}
