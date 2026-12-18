import assert from "node:assert/strict";

// A final ready screenshot misses a single blank frame or a dimmed toolbar.
// Sample the actual player document across both the receipt and asset read.
export async function sampleMonitor(panel, tool) {
  await panel.evaluate((dialog, tool) => {
    const monitor = dialog.querySelector("[data-screen-monitor]");
    const frame = monitor.querySelector("iframe");
    const overlay = {
      timer: "#countdown",
      countdown: "#countdowns > span",
      pointer: "#pointer",
    }[tool];
    const visible = (node) =>
      node?.checkVisibility({
        visibilityProperty: true,
        opacityProperty: true,
      });
    // Keep the original nodes. A replacement with the same labels can
    // still flash, move focus or change the buttons under the mouse.
    const map =
      tool === "map" && dialog.querySelector('[aria-label="Map view"]');
    const row = map && [
      map.parentElement,
      map,
      ...map.querySelectorAll("button"),
    ];
    const mapState = () =>
      JSON.stringify(
        row.map((node) => [
          node.isConnected && visible(node),
          node.ariaLabel,
          node.innerText,
          node.disabled,
          getComputedStyle(node).opacity,
          node.getBoundingClientRect(),
        ]),
      );
    const initial = row && mapState();
    let request, problem;
    function sample() {
      const doc = frame.contentDocument;
      const bar = dialog.querySelector('[aria-label="Live table tools"]');
      if (!visible(frame) || !visible(doc?.querySelector("#picture img")))
        problem = "Blank monitor";
      else if (!visible(bar) || getComputedStyle(bar).opacity !== "1")
        problem = "Live toolbar disappeared or dimmed";
      else if (tool === "map" && (!row || mapState() !== initial))
        problem = "Map controls changed during a turn";
      else if (overlay && !visible(doc.querySelector(overlay)))
        problem = tool + " disappeared";
      else if (
        tool === "pointer" &&
        !bar.querySelector('[aria-label="Show pointer"][aria-pressed="true"]')
      )
        problem = "Stationary pointer deselected";
      if (!problem) request = requestAnimationFrame(sample);
    }
    sample();
    window.checkPicture = (stop) =>
      new Promise((resolve) =>
        requestAnimationFrame(() => {
          if (stop) cancelAnimationFrame(request);
          resolve(problem);
        }),
      );
  }, tool);
  return async (stop = false) =>
    assert.equal(
      await panel.evaluate((_, stop) => window.checkPicture(stop), stop),
      undefined,
      tool,
    );
}

export async function checkMonitorContinuity({ page, open, button }) {
  // A battle map would make an unchanged turn look like a camera update.
  const query = "watch&playingControls&initiativeOnly&items";
  await open(1280, query + "&visuals");
  function installHolds() {
    const watch = window.watchScreen;
    const read = window.watchAsset;
    window.watchScreen = async (...args) => {
      const reply = await watch(...args);
      if (
        reply.output.revision === window.hold?.revision &&
        !window.hold.sending
      )
        await window.hold.release.promise;
      return reply;
    };
    window.watchAsset = async (...args) => {
      const data = await read(...args);
      if (args[0].frame && args[0].revision === window.hold?.revision) {
        window.hold.signal = args[1];
        await window.hold.paint.promise;
      }
      return data;
    };
    // The watch may observe an unconfirmed frame while the host is
    // waiting for both screens to acknowledge the new revision.
    const display = (display, liveEligibility) => {
      for (const target of [1, 2])
        window.changeVisualSeat(target, { display, liveEligibility });
    };
    window.beforeLiveReceipt = async () => {
      if (!window.hold?.sending) return;
      display("sending");
      await window.hold.release.promise;
      display("showing", "ready");
    };
  }
  await page.evaluate(installHolds);
  await button("Now playing").click();
  const panel = page.getByRole("dialog", { name: "Now playing" });
  const controls = panel.getByRole("region", { name: "Scene controls" });
  const alarm = controls.getByRole("group", { name: "Alarm", exact: true });
  const bar = panel.getByLabel("Live table tools");
  const monitor = panel.locator("[data-screen-monitor]");
  const frame = monitor.frameLocator("iframe");
  const image = frame.locator("#picture img");
  const ready = (revision) =>
    panel
      .locator(
        `[data-screen-monitor][data-revision="${revision}"][data-paint="ready"]`,
      )
      .waitFor();
  const tool = (name) => button(name, bar);
  const camera = panel.locator('[aria-label="Map view"]');
  const zoom = camera.locator('[aria-label="Zoom in"]');
  const surface = panel.getByLabel("Point at screen");
  const pointer = () =>
    page.evaluate(() =>
      window.actions
        .filter((a) => a.sample?.op === "send" && a.point && !a.mark)
        .map((a) => a.point),
    );

  async function redraw(revision, control, kind, order) {
    const old = await image.getAttribute("src");
    const check = await sampleMonitor(panel, kind);
    const watchFirst = order === "sending";
    await page.evaluate(
      ([revision, sending]) => {
        window.hold = {
          revision,
          sending,
          release: Promise.withResolvers(),
          paint: Promise.withResolvers(),
        };
      },
      [revision, watchFirst],
    );
    // Keyboard activation leaves the real mouse stationary on the preview.
    await control.press("Enter");
    const receipt = () =>
      page.waitForFunction((n) => {
        const { status, busy } = window.controller.state.getState();
        return !busy && status.screens[0].revision === n;
      }, revision);
    const reading = () => page.waitForFunction(() => !!window.hold.signal);
    const held = async () => {
      await check();
      assert.equal(await image.getAttribute("src"), old);
      if (kind === "map") {
        assert.ok(await zoom.evaluate((node) => !!node.closest("[inert]")));
        const box = await zoom.boundingBox();
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        return;
      }
      assert.ok(await tool("Draw").isDisabled());
      assert.ok(await tool("Ping").isDisabled());
      if (kind === "timer") {
        assert.ok(await tool("Stop timer").isEnabled());
        assert.ok(await tool("Show pointer").isDisabled());
      } else {
        assert.equal(await surface.getAttribute("aria-disabled"), "true");
        // A stationary pointer sends periodic samples. Try a distinct point
        // without moving the actual mouse, so renewals cannot mask input.
        const box = await surface.boundingBox();
        await surface.dispatchEvent("pointerdown", {
          isPrimary: true,
          button: 0,
          clientX: box.x + 12,
          clientY: box.y + 12,
        });
        await check();
        const points = await pointer();
        for (const point of points) assert.deepEqual(point, points[0]);
      }
    };
    await (watchFirst ? reading() : receipt());
    assert.equal(
      await monitor.getAttribute("data-revision"),
      String(watchFirst ? revision : revision - 1),
    );
    await held();
    if (watchFirst)
      assert.equal(
        await page.evaluate(
          (n) =>
            window.actions.some(
              (a) => a.action === "beginTool" && a.revision === n,
            ),
          revision,
        ),
        false,
        "Wait for host confirmation before reacquiring a tool",
      );
    await page.evaluate(() => window.hold.release.resolve());
    await (watchFirst ? receipt() : reading());
    await held();
    if (order === "blank") {
      await check(true);
      await button("Blank all screens", panel).click();
      await image.waitFor({ state: "detached" });
      await page.waitForFunction(() => window.hold.signal.aborted);
      await page.evaluate(async () => {
        window.hold.paint.resolve();
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        );
      });
      await page.waitForFunction(
        () =>
          window.controller.state.getState().status.screens[0].display ===
          "blank",
      );
      assert.equal(await image.count(), 0);
      assert.equal(
        await page.evaluate(
          () => window.controller.state.getState().activeTool,
        ),
        undefined,
      );
      return;
    }
    await page.evaluate(() => window.hold.paint.resolve());
    await ready(revision);
    await check(true);
    assert.notEqual(await image.getAttribute("src"), old);
  }

  await ready(8);
  await tool("Timer").click();
  await button("30 sec", panel).click();
  await frame.locator("#countdown").waitFor();
  const deadline = () =>
    page.evaluate(
      () => window.controller.state.getState().activeTool.tool.until,
    );
  const until = await deadline();
  await redraw(9, button("Start encounter", controls), "timer");
  await redraw(10, button("Advance day", controls), "timer", "sending");
  await redraw(11, button("Increase progress", alarm), "timer");
  assert.equal(await deadline(), until);
  const timers = await page.evaluate(() =>
    window.actions.filter((a) => a.mark?.kind === "timer"),
  );
  assert.deepEqual([...new Set(timers.map((a) => a.revision))], [8, 9, 10, 11]);
  assert.equal(new Set(timers.map((a) => a.proof)).size, 4);
  await tool("Stop timer").click();

  await tool("Show pointer").click();
  await surface.hover();
  await frame.locator("#pointer").waitFor();
  await redraw(12, button("Next turn", controls), "pointer", "sending");
  await frame.locator("#pointer").waitFor();
  await page.waitForFunction(() =>
    window.actions.some((a) => a.revision === 12 && a.point && !a.mark),
  );
  assert.equal(await surface.getAttribute("aria-disabled"), "false");
  const actions = await page.evaluate(() => window.actions);
  const grants = actions.filter(
    (a) => a.action === "beginTool" && a.tool === "pointer",
  );
  assert.deepEqual(
    grants.map((a) => a.revision),
    [11, 12],
  );
  const point = (n) =>
    actions.find((a) => a.revision === n && a.point && !a.mark);
  assert.deepEqual(point(12).point, point(11).point);
  assert.notEqual(point(12).proof, point(11).proof);
  await redraw(13, button("Previous turn", controls), "pointer", "blank");

  await open(
    1280,
    "watch&playingControls&initiativeOnly&items&liveMap&details&linkMap",
  );
  await page.evaluate(installHolds);
  await button("Now playing").click();
  await ready(8);
  await button("Start encounter", controls).click();
  await ready(9);
  await panel.getByTitle("Map on Screen 1 and 2").waitFor();
  await button("Map locations", camera).waitFor();
  await camera.getByText("1.0×").waitFor();
  assert.ok(await button("Zoom out", camera).isDisabled());
  assert.ok(await button("Zoom in", camera).isEnabled());
  assert.ok(await button("Reset view", camera).isEnabled());
  await redraw(10, button("Next turn", controls), "map");
  assert.ok(await zoom.evaluate((node) => !node.closest("[inert]")));
  assert.deepEqual(
    await page.evaluate(() =>
      window.actions
        .filter((a) => a.action === "updateLive")
        .map((a) => a.sceneStep?.kind),
    ),
    ["start", "next"],
  );

  await button("Map locations", camera).click();
  await panel.getByRole("menuitem", { name: /Harbour.*Open map/ }).waitFor();
  await page.keyboard.press("Escape");
  await zoom.click();
  await ready(11);
  await camera.getByText("1.3×").waitFor();

  // Failure of the current revision must discard the old image and tool.
  await tool("Show pointer").click();
  await surface.hover();
  await frame.locator("#pointer").waitFor();
  await page.evaluate(() => {
    const read = window.watchAsset;
    window.watchAsset = async (...args) => {
      if (args[0].revision === 12) throw Error("Picture unavailable");
      return read(...args);
    };
  });
  await button("Previous turn", controls).press("Enter");
  await monitor.getByText("Live picture unavailable").waitFor();
  await image.waitFor({ state: "detached" });
  await page.waitForFunction(
    () => !window.controller.state.getState().activeTool,
  );
  console.log(
    "Now playing keeps its picture and live tools through controlled redraws",
  );
}
