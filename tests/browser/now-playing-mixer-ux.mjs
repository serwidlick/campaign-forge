import assert from "node:assert/strict";

export async function checkMixerUx({ open, page, button }) {
  const panel = page.getByRole("dialog", { name: "Now playing" });
  const volumes = panel.getByRole("group", { name: "Scene volumes" });
  const live = volumes.getByRole("slider", { name: "Live volume" });
  const speaker = panel.getByRole("slider", { name: "Screen 1 speaker level" });
  const focused = (locator) =>
    locator.evaluate((node) => node === document.activeElement);
  async function start(query = "watch&media&mix", width = 1280) {
    await open(width, query);
    await page.evaluate(() => window.setPlaying("road"));
    await button("Now playing").click();
    await live.waitFor();
  }

  await start();
  for (const control of [live, speaker]) {
    assert.ok((await control.boundingBox()).height >= 28);
    const initial = Number(await control.inputValue());
    await control.focus();
    for (const steps of [1, 2]) {
      // Do not use locator.press, which would restore lost focus.
      await page.keyboard.press("ArrowLeft");
      assert.ok(await focused(control));
      assert.equal(await control.inputValue(), String(initial - steps));
    }
  }
  await button("All channels", panel).click();
  const channels = panel.getByRole("region", { name: "All channels" });
  await channels.getByText("Controlling Hill road · Screens 1, 2").waitFor();
  const choice = channels.getByLabel("Playback group or screen");
  await choice.focus();
  await choice.selectOption({ label: "Screen 2" });
  await channels.getByText("Controlling Hill road · Screen 2 only").waitFor();
  assert.ok(await focused(choice));

  // Hold one request at a time. Repeated arrows act on the last local value,
  // including when an older host response lands between two key presses.
  await start();
  await page.evaluate(() => {
    const play = window.controller.playback;
    window.controller.playback = async (...args) => {
      await new Promise((resolve) => {
        window.releaseVolume = () => {
          delete window.releaseVolume;
          resolve();
        };
      });
      await play(...args);
    };
  });
  const release = async () => {
    await page.waitForFunction(() => !!window.releaseVolume);
    await page.evaluate(() => window.releaseVolume());
  };
  const levels = () =>
    page.evaluate(() =>
      window.actions
        .filter((a) => a.playback?.op === "level")
        .map((a) => [a.playback.value, a.playback.sequences]),
    );
  await live.focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowLeft");
  assert.equal(await live.inputValue(), "47");
  await release();
  await page.waitForFunction(() => !!window.releaseVolume);
  assert.equal(await live.inputValue(), "47");
  await page.keyboard.press("ArrowRight");
  await release();
  await release();
  assert.ok(await focused(live));
  assert.equal(await live.inputValue(), "48");
  assert.deepEqual(await levels(), [
    [0.49, { 1: 5, 2: 6 }],
    [0.47, { 1: 6, 2: 7 }],
    [0.48, { 1: 7, 2: 8 }],
  ]);

  // Another GM has advanced the sequence since our own receipt. Do not
  // apply any queued value against that new mix.
  await start();
  await page.evaluate(() => {
    const play = window.controller.playback;
    window.controller.playback = async (...args) => {
      await play(...args);
      await new Promise((resolve) => (window.releaseVolume = resolve));
    };
  });
  await live.focus();
  await page.keyboard.press("ArrowLeft");
  await page.waitForFunction(() => !!window.releaseVolume);
  await page.keyboard.press("ArrowLeft");
  await page.evaluate(async () => {
    const { playback } = window.controller.state.getState().status.screens[0];
    window.changeVisualSeat(1, {
      playback: { ...playback, seq: playback.seq + 1 },
    });
    await window.controller.poll();
  });
  await release();
  await panel
    .getByRole("alert")
    .filter({ hasText: /mix changed/ })
    .waitFor();
  assert.equal(await live.inputValue(), "49");
  assert.equal((await levels()).length, 1);

  for (const width of [320, 900, 1280]) {
    await start("watch&media&mix&film", width);
    const height = (await volumes.boundingBox()).height;
    await button("Stop all audio", panel).click();
    await volumes.getByText("Audio stopped", { exact: true }).waitFor();
    const restore = button("Resume audio", volumes);
    await restore.waitFor();
    assert.equal((await volumes.boundingBox()).height, height);
    assert.ok(
      await volumes.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth + 1 &&
          el.scrollHeight <= el.clientHeight + 1,
      ),
    );
    await restore.click();
    await restore.waitFor({ state: "detached" });
    const command = await page.evaluate(() =>
      window.actions.findLast((a) => a.action === "playback"),
    );
    assert.equal(command.playback.op, "resumeAudio");
    assert.equal(command.target, 0);
    assert.deepEqual(Object.keys(command.playback.sequences), ["1", "2"]);
  }
  await start();
  await button("Stop all audio", panel).click();
  await button("Play scene", volumes).waitFor();
  assert.equal(await button("Resume audio", volumes).count(), 0);
  console.log(
    "Mixer keeps keyboard focus, checks queued levels and restores video audio",
  );
}
