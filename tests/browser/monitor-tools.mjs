import assert from "node:assert/strict";

// A monitor has no implicit edit link. Exercise every tool against the
// shared display, including feedback, target selection and Escape order.
export async function checkMonitorTools({ page, open, button }) {
  const panel = page.getByRole("dialog", { name: "Now playing" });
  const bar = panel.getByLabel("Live table tools");
  const tool = (name) => button(name, bar);
  const actions = () =>
    page.evaluate(() =>
      window.actions.filter(
        (c) => c.action === "beginTool" || c.action === "pointer",
      ),
    );
  await page.setViewportSize({ width: 1320, height: 820 });
  await page.goto("http://127.0.0.1/?watch&visuals&count=1&closed");
  await button("Now playing").click();
  await bar.waitFor();
  const image = panel.frameLocator('iframe[title="Preview of Screen 1"]');
  const rings = image.locator("#pings > span");
  assert.deepEqual(await actions(), []);
  await tool("Tool colour").click();
  await button("Cyan", panel).click();
  await tool("Ping").click();
  const ping = panel.getByLabel("Ping screen");
  await ping.click();
  await ping.click();
  await rings.nth(1).waitFor();
  await page.waitForFunction(
    () => window.actions.filter((c) => c.mark?.kind === "ping").length === 2,
  );
  const sent = (await actions()).filter((c) => c.mark?.kind === "ping");
  assert.equal(sent[0].color, "#22d3ee");
  assert.notEqual(sent[0].sample.id, sent[1].sample.id);
  assert.ok(
    sent.every(
      (c) =>
        c.target === 1 &&
        Math.abs(c.point[0] - 0.5) < 0.01 &&
        Math.abs(c.point[1] - 0.5) < 0.01,
    ),
  );
  assert.equal(
    await rings.count(),
    2,
    "An echoed click cannot create an additional ring",
  );
  await ping.press("ArrowRight");
  await ping.press("Enter");
  await page.waitForFunction(() =>
    window.actions.some(
      (c) =>
        c.mark?.kind === "ping" && c.point[0] === 0.52 && c.point[1] === 0.5,
    ),
  );
  await tool("Show pointer").click();
  const pointer = panel.getByLabel("Point at screen");
  await pointer.hover();
  await image.locator("#pointer").waitFor();
  await tool("Draw").click();
  const surface = panel.getByLabel("Draw on screen");
  await surface.waitFor();
  const rect = await surface.boundingBox();
  await page.mouse.move(rect.x + 14, rect.y + 14);
  await page.mouse.down();
  await page.mouse.move(rect.x + 95, rect.y + 48, { steps: 12 });
  await page.mouse.up();
  await image.locator("#drawing").waitFor();
  await tool("Timer").click();
  await button("30 sec", panel).click();
  await image.locator("#countdown").waitFor();
  const until = () =>
    page.evaluate(
      () => window.controller.state.getState().activeTool.tool.until,
    );
  const deadline = await until();
  await button("Expand preview", panel).click();
  await tool("Stop timer").waitFor();
  assert.equal(await until(), deadline);
  await tool("Tool colour").click();
  await page.keyboard.press("Escape");
  await tool("Stop timer").waitFor();
  await page.keyboard.press("Escape");
  await tool("Timer").waitFor();
  await button("Restore preview", panel).waitFor();
  await page.keyboard.press("Escape");
  await button("Expand preview", panel).waitFor();
  assert.equal(
    (await actions()).filter(
      (a) => a.action === "beginTool" && a.tool === "timer",
    ).length,
    1,
  );
  assert.ok(
    await page.evaluate(() =>
      window.actions.every(
        (a) =>
          !["show", "editLive", "updateLive", "playback"].includes(a.action),
      ),
    ),
  );
  await open(390, "watch&visuals&count=2");
  await button("Now playing").tap();
  await bar.waitFor();
  const destination = panel.getByLabel("Tool destination");
  await destination.selectOption("all");
  await tool("Ping").tap();
  await ping.tap();
  await page.waitForFunction(() =>
    window.actions.some((c) => c.mark?.kind === "ping" && c.target === 0),
  );
  await destination.selectOption("one");
  await tool("Ping").tap();
  await ping.tap();
  await page.waitForFunction(() =>
    window.actions.some((c) => c.mark?.kind === "ping" && c.target === 1),
  );
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await tool("Ping").waitFor();
  assert.equal((await actions()).at(-1).sample.op, "release");
  await open(1320, "watch&visuals&count=1");
  assert.equal(await button("Edit live").count(), 0);
  await button("Now playing").click();
  await tool("Ping").click();
  await ping.click();
  assert.equal((await actions()).at(-1).sample.op, "send");
  await page.keyboard.press("Escape");
  await tool("Ping").waitFor();
  assert.equal((await actions()).at(-1).sample.op, "release");
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  assert.equal(await bar.count(), 0);
  await button("Now playing").click();
  await tool("Draw").click();
  await panel.getByLabel("Draw on screen").waitFor();
  await panel.evaluate((d) =>
    d.dispatchEvent(new Event("cancel", { cancelable: true })),
  );
  await tool("Draw").waitFor();
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  await button("Open TV copy").waitFor();
  assert.equal(
    await page.evaluate(() => window.controller.state.getState().liveEdit),
    null,
  );
  assert.equal((await actions()).at(-1).sample.op, "release");
  await checkMapAndToolDestinations({ page, open, button });
  await checkMapTimer({ page, open, button });
  console.log(
    "Shared monitor pointer, ping, ink, timer, grouping and cancellation",
  );
}

async function checkMapTimer({ page, open, button }) {
  await open(1280, "watch&liveMap&details&count=2");
  // Install the hold before the first watch. An already running poll can
  // otherwise return revision 9 without keepVisuals and start decoding
  // before the test has released that revision.
  await page.evaluate(() => {
    // Hold the monitor behind the controller receipt, then pause decoding.
    const watch = window.watchScreen;
    window.watchScreen = async (...args) => {
      const reply = await watch(...args);
      if (reply.output.revision === 9) {
        reply.output.keepVisuals = true;
        if (!window.finishWatch)
          await new Promise((resolve) => (window.finishWatch = resolve));
      }
      return reply;
    };
    const read = window.watchAsset;
    window.watchAsset = async (...args) => {
      if (args[0].frame && args[0].revision === 9)
        await new Promise((resolve) => (window.finishPaint = resolve));
      return read(...args);
    };
  });
  await button("Now playing").click();
  const panel = page.getByRole("dialog", { name: "Now playing" });
  const bar = panel.getByLabel("Live table tools");
  const timer = panel
    .frameLocator('iframe[title="Preview of Screen 1"]')
    .locator("#countdown");
  await button("Timer", bar).click();
  await button("30 sec", panel).click();
  await timer.waitFor();
  const deadline = await page.evaluate(
    () => window.controller.state.getState().activeTool.tool.until,
  );
  await button("Zoom in", panel).click();
  const countdownVisible = () =>
    timer.evaluate(
      (node) =>
        node.checkVisibility({ visibilityProperty: true }) &&
        window.frameElement.checkVisibility({ visibilityProperty: true }),
    );
  await page.waitForFunction(() => !!window.finishWatch);
  assert.equal(
    await panel.locator("[data-screen-monitor]").getAttribute("data-revision"),
    "8",
    "The monitor is still on the confirmed frame while the watch is held",
  );
  assert.equal(await page.evaluate(() => !!window.finishPaint), false);
  assert.ok(
    await countdownVisible(),
    "Timer remains visible before the watch arrives",
  );
  await page.evaluate(() => window.finishWatch());
  await page.waitForFunction(() => !!window.finishPaint);
  assert.ok(await countdownVisible(), "Timer remains visible during decode");
  assert.ok(await button("Stop timer", bar).isEnabled());
  for (const name of ["Show pointer", "Draw", "Ping"])
    assert.ok(await button(name, bar).isDisabled());
  await page.evaluate(() => window.finishPaint());
  await panel.locator('[data-paint="ready"][data-revision="9"]').waitFor();
  await timer.waitFor();
  const map = panel.locator("[data-playing-canvas] button:enabled").first();
  await map.waitFor();
  const rect = await map.boundingBox();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width / 3, rect.y + rect.height / 2, {
    steps: 4,
  });
  await page.mouse.up();
  await page.waitForFunction(() => {
    const { status, busy } = window.controller.state.getState();
    const monitor = document.querySelector("[data-screen-monitor]");
    return (
      !busy &&
      status.revision > 9 &&
      +monitor.dataset.revision === status.revision &&
      monitor.dataset.paint === "ready" &&
      window.actions.some(
        (a) => a.mark?.kind === "timer" && a.revision === status.revision,
      )
    );
  });
  await timer.waitFor();
  assert.equal(
    await page.evaluate(
      () => window.controller.state.getState().activeTool.tool.until,
    ),
    deadline,
  );
  const actions = await page.evaluate(() => window.actions);
  assert.ok(actions.filter((a) => a.mark).every((a) => a.target === 1));
  assert.ok(
    actions
      .filter((a) => a.action === "updateLive")
      .every((a) => a.target === 0),
  );
  // The same scene and audience painted by a different controller must stop it.
  await page.evaluate(() => window.refreshPicture());
  await button("Timer", bar).waitFor();
  await timer.waitFor({ state: "hidden" });
}

// The map belongs to the presentation. A tool belongs to the GM's explicit
// target, even with an existing live map session and a separate editor.
async function checkMapAndToolDestinations({ page, open, button }) {
  await open(1280, "watch&liveMap&details&count=2");
  await button("Now playing").click();
  const panel = page.getByRole("dialog", { name: "Now playing" }),
    bar = panel.getByLabel("Live table tools");
  const zoom = button("Zoom in", panel);
  await zoom.click();
  await page.waitForFunction(() =>
    window.actions.some((a) => a.action === "updateLive" && a.target === 0),
  );
  await panel.locator('[data-paint="ready"][data-revision="9"]').waitFor();
  await button("Ping", bar).click();
  await panel.getByLabel("Ping screen").click();
  await page.waitForFunction(() =>
    window.actions.some((a) => a.mark?.kind === "ping" && a.target === 1),
  );
  await button("Stop ping", bar).click();
  await button("Zoom out", panel).click();
  await page.waitForFunction(
    () =>
      window.actions.filter((a) => a.action === "updateLive" && a.target === 0)
        .length === 2,
  );
  await panel.locator('[data-paint="ready"][data-revision="10"]').waitFor();
  await button("Draw", bar).click();
  await panel.getByLabel("Draw on screen").waitFor();
  await panel
    .getByLabel("Viewing screen")
    .selectOption({ label: "Viewing Screen 2" });
  await button("Ping", bar).click();
  await panel.getByLabel("Ping screen").click();
  await page.waitForFunction(() =>
    window.actions.some((a) => a.mark?.kind === "ping" && a.target === 2),
  );

  const { edits, releases, targets, editor } = await page.evaluate(() => ({
    edits: window.actions
      .filter((a) => a.action === "editLive")
      .map((a) => a.target),
    releases: window.actions
      .filter((a) => a.sample?.op === "release")
      .map((a) => a.target),
    targets: window.actions
      .filter((a) => a.action === "beginTool")
      .map((a) => a.target),
    editor: window.controller.state.getState().status.target,
  }));
  assert.deepEqual(edits, [0]);
  assert.deepEqual(releases, [1, 1]);
  assert.deepEqual(targets, [1, 1, 2]);
  assert.equal(editor, 1);
}
