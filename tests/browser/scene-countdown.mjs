import assert from "node:assert/strict";

// Exercise the controller against a fixed, host-authored sequence. Wall
// time on the test machine never decides which command may follow another.
export async function checkCountdowns({ open, page, button }) {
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
            { id: "saved-clock", durationMs: 90000, remainingMs, untilMs },
          ],
          countdownSeq: seq,
        });
      await window.controller.poll();
    };
    await window.showClock(0, false, 90000);
  });
  await button("Now playing").click();
  const panel = page.getByRole("dialog", { name: "Now playing" });
  const group = panel.getByRole("group", { name: "Countdown 1" });
  const digits = panel
    .frameLocator("[data-screen-monitor] iframe")
    .locator("#countdowns > span");
  await digits.filter({ hasText: "01:30" }).waitFor();
  await panel.getByText("Countdown · Screen 1 and 2").waitFor();
  const command = async (label, seq, op) => {
    await button(label, group).click();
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
  await command("Start", 0, "start");
  await page.evaluate(() => window.showClock(1, true, 90000));
  await digits.filter({ hasText: /01:2\d/ }).waitFor();
  await command("Pause", 1, "pause");
  await page.evaluate(() => window.showClock(2, false, 83400));
  await digits.filter({ hasText: "01:24" }).waitFor();
  await command("Resume", 2, "start");
  await page.evaluate(() => window.showClock(3, true, 83400));
  await button("Pause", group).waitFor();
  await command("Reset", 3, "reset");
  await page.evaluate(() => window.showClock(4, false, 90000));
  await digits.filter({ hasText: "01:30" }).waitFor();
  assert.ok(await button("Reset", group).isDisabled());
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
}
