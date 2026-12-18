import assert from "node:assert/strict";

export async function checkMotion(layer) {
  const { moving, reduced } = await layer.evaluate((node) => {
    const water = node.querySelector("canvas");
    return {
      moving: water
        ? water.dataset.moving === "true"
        : node
            .getAnimations({ subtree: true })
            .some((a) => a.playState === "running"),
      reduced: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    };
  });
  assert.equal(moving, !reduced);
}

// The accessible action changes from play to stop. Track the same button
// by its visible cue name so a smaller, separate stop cannot pass as the tile.
function cueButton(area, name) {
  return area.getByRole("button").filter({
    has: area.page().getByText(name, { exact: true }),
  });
}

// Use the panel as the origin. On a phone, tapping a lower row can scroll
// the dialog, but must never resize the trigger or move another row.
async function cueLayout(panel, triggers) {
  const visuals = panel.getByRole("region", { name: "Visual cues" });
  const { x, y, width, height } = await visuals.boundingBox();
  const rows = await Promise.all(
    triggers.map(async (trigger) => {
      const box = await trigger.boundingBox();
      return { ...box, x: box.x - x, y: box.y - y };
    }),
  );
  return { width, height, rows };
}

export async function checkSceneVisuals({ open, page, button }) {
  const canvas = page.locator('[aria-label="Cue preview"]');
  const panel = page.getByRole("dialog");
  const triggers = () =>
    page.evaluate(() =>
      window.actions.filter((cmd) =>
        ["clearVisual", "triggerVisual"].includes(cmd.action),
      ),
    );
  await open(1320, "visuals");
  await page.getByRole("tab", { name: "Cues", exact: true }).click();
  await button("Browse effects").click();
  await button("Title · Built-in").click();
  assert.ok(await button("Add to scene").isDisabled());
  await panel.getByLabel("Player text").fill("First light");
  await button("Add to scene").click();
  await page.getByLabel("GM name").fill("Enter West Light");
  const duration = page.getByLabel("Duration in seconds");
  const durationBox = await duration.boundingBox();
  await page.getByLabel("Player text").fill("West Light");
  assert.deepEqual(await duration.boundingBox(), durationBox);
  await duration.focus();
  const twoSeconds = button("2 s");
  const presetBox = await twoSeconds.boundingBox();
  await duration.fill("31");
  assert.equal(await duration.getAttribute("aria-invalid"), "true");
  assert.deepEqual(await twoSeconds.boundingBox(), presetBox);
  await duration.fill("4");
  await button("Try here").click();
  await canvas.getByText("West Light", { exact: true }).waitFor();
  await button("Done").click();
  await button("Preview for Screen 1").click();
  await button(/Enter West Light.*Try here/, panel).click();
  await panel
    .frameLocator('iframe[title^="Public frame"]')
    .first()
    .getByText("West Light", { exact: true })
    .waitFor();
  assert.equal((await triggers()).length, 0, "Trials stay private");
  await button("Back to scene", panel).click();
  await button("Now playing").click();
  assert.equal(
    await button("Enter West Light", panel).count(),
    0,
    "A draft cannot change the current buttons",
  );
  await button("Watch the cliff", panel).click();
  await button("Stop Watch the cliff on Screen 1 and 2", panel).waitFor();
  assert.deepEqual(
    (await triggers())[0].visualTargets.map((s) => s.target),
    [1, 2],
  );
  await button("Stop Watch the cliff on Screen 1 and 2", panel).click();
  await panel.getByText("Clear sent to Screen 1 and 2").waitFor();
  await panel.getByLabel("Visual destination").selectOption("2");
  await button("Watch the cliff", panel).click();
  await button("Stop Watch the cliff on Screen 2", panel).waitFor();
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
  await button("Stop Enter West Light on Screen 1", panel).waitFor();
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
  await button("Stop Enter West Light on Screen 1", panel).waitFor({
    state: "hidden",
  });
  assert.equal(
    await panel.getByText(/No paint confirmation/).count(),
    0,
    "A later map edit cannot undo confirmation",
  );
  await open(1320, "visuals&linked");
  await button("Now playing").click();
  await panel.getByLabel("Include linked sounds").uncheck();
  const cliff = cueButton(panel, "Watch the cliff");
  const cliffLayout = () => cueLayout(panel, [cliff]);
  const idle = await cliffLayout();
  await page.evaluate(() => {
    window.holdVisualStatus = true;
  });
  await button("Watch the cliff", panel).click();
  await page.waitForFunction(() => !!window.finishVisualStatus);
  assert.deepEqual(await cliffLayout(), idle, "Sending adds no status row");
  await button("Watch the cliff", panel).click();
  assert.equal(
    (await triggers()).length,
    1,
    "A rapid second tap does not replay the same cue",
  );
  await page.evaluate(() => window.finishVisualStatus());
  await button("Stop Watch the cliff on Screen 1 and 2", panel).waitFor();
  assert.equal((await triggers()).length, 1);
  assert.deepEqual(
    await cliffLayout(),
    idle,
    "The timer fits the original cue",
  );
  assert.equal((await triggers()).at(-1).visualOnly, true);
  await cliff.getByText("Watch the cliff").click();
  await button("Watch the cliff", panel).waitFor();
  assert.equal((await triggers()).at(-1).action, "clearVisual");
  assert.deepEqual(await cliffLayout(), idle);
  await panel.getByLabel("Include linked sounds").check();
  await panel.getByLabel("Visual destination").selectOption("2");
  assert.deepEqual(
    await cueLayout(panel, [button(/Play visual only/, panel)]),
    idle,
    "An unavailable linked sound does not grow the cue",
  );
  await button(/Play visual only/, panel).click();
  const silent = (await triggers()).at(-1);
  assert.equal(silent.visualOnly, true);
  assert.deepEqual(
    silent.visualTargets.map((s) => s.target),
    [2],
  );
  await open(1320, "visuals&cueLibrary");
  await page.getByRole("tab", { name: "Cues", exact: true }).click();
  await button("Browse effects").click();
  await button("From scenes").click();
  await button("Arrival · Last ferry").click();
  await button("Add to scene").click();
  assert.equal(await page.getByLabel("GM name").inputValue(), "Arrival");
  assert.equal(
    await page.getByRole("combobox", { name: "Trigger" }).inputValue(),
    "",
  );
  await button("Duplicate cue").click();
  await button("Move cue up").click();
  await button("Done").click();
  await button("Browse effects").click();
  await button("Focus · Built-in").click();
  await button("Add to scene").click();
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
  assert.equal(saved.version, 14);
  assert.deepEqual(
    saved.visualCues.map((c) => c.name),
    ["Arrival (copy)", "Arrival", "Cue 3"],
  );
  assert.ok(saved.visualCues.every((c) => c.id !== "harbour" && !c.cueEvent));
  assert.equal(new Set(saved.visualCues.map((c) => c.id)).size, 3);
  assert.ok(saved.visualCues[2].center.every((n) => Math.abs(n - 0.25) < 0.01));
  assert.equal((await triggers()).length, 0);
  await open(897, "visuals&media&sounds");
  await page.getByRole("tab", { name: "Cues", exact: true }).click();
  await button("Browse effects").click();
  await button("Thunder · Built-in").click();
  await button("Add to scene").click();
  const sound = page.getByLabel("Play sound with this cue");
  const trigger = page.getByRole("combobox", { name: "Trigger" });
  await sound.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const fields = () =>
    Promise.all([trigger.boundingBox(), sound.boundingBox()]);
  const manual = await fields();
  await sound.selectOption({ label: "Add Waves" });
  assert.ok(await trigger.isDisabled());
  assert.deepEqual(await fields(), manual);
  await sound.selectOption("");
  await trigger.selectOption("show");
  assert.ok(await sound.isDisabled());
  assert.deepEqual(await fields(), manual);
  await checkQueuedVisuals({ open, page, button, panel, triggers });
  await checkRichVisuals({ open, page, button, canvas, panel, triggers });
  await checkWeather({ open, page, button, panel, triggers });
  await checkIndependentCues({ open, page, button, panel, triggers });
  await checkLiveCueGroups({ open, page, button, panel, triggers });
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
      activeVisuals: [
        {
          id: "cliff",
          requestId: "other",
          painted: true,
          remainingMs: 1000,
        },
      ],
    });
  });
  await button("Stop Watch the cliff on Screen 2", panel).waitFor({
    timeout: 1500,
  });
  await open(1320, "visuals&lateVisual");
  await button("Now playing").click();
  const ready = await cliffLayout();
  await button("Watch the cliff", panel).click();
  await button("Stop Watch the cliff on Screen 1 and 2", panel).waitFor();
  assert.equal(await panel.getByText(/Waiting for Screen 2/).count(), 0);
  assert.deepEqual(await cliffLayout(), ready, "A slow screen adds no row");
  // Another GM replaces the first, already painted cue and the second
  // TV leaves the group before its own receipt can be delivered.
  await page.evaluate(() => {
    window.changeVisualSeat(1, {
      visualSeq: 2,
      activeVisuals: [],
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
  await page.getByRole("tab", { name: "Cues", exact: true }).tap();
  await button("Browse effects").tap();
  await button("Focus · Built-in").tap();
  await button("Add to scene").tap();
  await button("Place on canvas").tap();
  await canvas.scrollIntoViewIfNeeded();
  const phone = await canvas.boundingBox();
  await page.touchscreen.tap(
    phone.x + phone.width * 0.25,
    phone.y + phone.height * 0.5,
  );
  await button("Finish placement").waitFor();
  const x = await page
    .getByRole("slider", { name: "Left", exact: true })
    .inputValue();
  assert.ok(
    Math.abs(Number(x) - 25) <= 1,
    "Touch placement uses the cue preview's own dimensions",
  );
  await button("Try here").tap();
  await button("Stop trial").waitFor();
  await page.getByRole("tab", { name: "Scene", exact: true }).tap();
  assert.equal(await page.locator("[data-visual-trial]").count(), 0);
  assert.equal((await triggers()).length, 0);
  await open(390, "visuals");
  await button("Now playing").tap();
  await button(/Visuals · 1/, panel).tap();
  await button("Watch the cliff", panel).tap();
  await button("Stop Watch the cliff on Screen 1 and 2", panel).tap();
  await button("Blank all", panel).waitFor();
  assert.ok(await panel.evaluate((n) => n.scrollWidth <= n.clientWidth + 1));
  console.log(
    "Visual cues · private trials, separate and joint stills, mobile and desktop",
  );
}

async function checkQueuedVisuals({ open, page, button, panel, triggers }) {
  const controls = panel.getByRole("region", { name: "Visual cues" });
  const cliff = button(/^Watch the cliff/, controls);
  const change = (patch) =>
    page.evaluate(async (patch) => {
      window.changeVisualSeat(1, patch);
      await window.controller.poll();
    }, patch);
  await open(1320, "visuals&weather");
  await button("Now playing").click();
  await change({ display: "sending" });
  await cliff.click();
  await cliff.click();
  await button("Keep Rainfall on", controls).click();
  assert.equal((await triggers()).length, 0);
  assert.doesNotMatch(await controls.textContent(), /Waiting for Screen/);
  await change({ display: "showing", motionFrame: true, revision: 9 });
  assert.equal((await triggers()).length, 0);
  await change({ motionFrame: false, revision: 10 });
  await button("Turn off Rainfall on Screen 1 and 2", controls).waitFor();
  assert.deepEqual(
    (await triggers()).map((c) => [
      c.cueId,
      c.visualTargets.map((s) => [s.target, s.revision, s.seq]),
    ]),
    [
      [
        "cliff",
        [
          [1, 10, 0],
          [2, 8, 0],
        ],
      ],
      [
        "rain",
        [
          [1, 10, 1],
          [2, 8, 1],
        ],
      ],
    ],
  );

  // Another presentation of the same scene does not own the queued cue.
  await open(1320, "visuals&linked");
  await button("Now playing").click();
  await change({ visualBusy: true });
  await cliff.click();
  await change({ visualBusy: false, presentationId: "replacement" });
  await panel.getByLabel("Playing scene").waitFor();
  assert.equal((await triggers()).length, 0);

  await open(1320, "visuals&weather&media&mix");
  await button("Now playing").click();
  await change({ visualBusy: true });
  await button("Keep Rainfall on", controls).click();
  await cliff.click();
  await button("Stop all audio", panel).click();
  await change({ visualBusy: false });
  await button("Stop Watch the cliff on Screen 1 and 2", controls).waitFor();
  assert.deepEqual(
    (await triggers()).map((c) => c.cueId),
    ["cliff"],
  );

  await open(1320, "visuals&layered&weather&cueGroups&liveCueGroups");
  await button("Now playing").click();
  const play = button("Play Storm arrives together", controls);
  await change({ pendingPlayback: { id: "incoming", status: "buffering" } });
  assert.ok(
    await play.isDisabled(),
    "A genuine buffered switch still blocks starts",
  );
  await change({ pendingPlayback: null, visualBusy: true });
  await play.click();
  assert.equal((await triggers()).length, 0);
  await change({ visualBusy: false });
  await button("Stop Storm arrives on Screen 1 and 2", controls).waitFor();
  assert.equal((await triggers())[0].groupId, "storm");
}

async function checkIndependentCues({ open, page, button, panel, triggers }) {
  const controls = panel.getByRole("region", { name: "Visual cues" });
  const target = controls.getByLabel("Visual destination");
  const bell = cueButton(controls, "Ring the bell");
  const lanterns = cueButton(controls, "Flickering forest lanterns");
  const embers = cueButton(controls, "Campfire embers");
  const layout = () =>
    cueLayout(panel, [
      button(/Visuals · 5/, controls),
      target,
      cueButton(controls, "Watch the cliff"),
      bell,
      lanterns,
      embers,
      button("Lightning", controls),
      panel.getByRole("heading", { name: /Sounds/ }),
      button("More for Screen 1", panel),
    ]);
  for (const width of [1320, 390]) {
    await open(width, "media&mix&visuals&layered&weather");
    await page.evaluate(async () => {
      for (const screen of window.controller.state.getState().status.screens) {
        const [focus, rain, mist, lightning] = screen.visualCues;
        // The GM receives definitions without private artwork or recipes.
        window.changeVisualSeat(screen.target, {
          visualCues: [
            focus,
            { ...focus, id: "bell", kind: "edge", name: "Ring the bell" },
            {
              ...rain,
              id: "lanterns",
              kind: "atmosphere",
              durationMs: 24000,
              name: "Flickering forest lanterns",
            },
            {
              ...mist,
              id: "embers",
              kind: "atmosphere",
              name: "Campfire embers",
            },
            lightning,
          ],
        });
      }
      await window.controller.poll();
    });
    await button("Now playing").click();
    if (width === 390) await button(/Visuals · 5/, controls).tap();
    const idle = await layout();
    await button("Watch the cliff", controls).click();
    await button("Stop Watch the cliff on Screen 1 and 2", controls).waitFor();
    await bell.click();
    await button("Stop Ring the bell on Screen 1 and 2", controls).waitFor();
    await button("Stop Watch the cliff on Screen 1 and 2", controls).waitFor();
    await button("Keep Flickering forest lanterns on", controls).click();
    await button(
      "Turn off Flickering forest lanterns on Screen 1 and 2",
      controls,
    ).waitFor();
    assert.equal(await controls.getByText(/Replaces /).count(), 0);
    assert.deepEqual(
      await layout(),
      idle,
      "Independent foreground cues stay in their rows",
    );

    await target.selectOption("2");
    await embers.click();
    await button("Stop Campfire embers on Screen 2", controls).waitFor();
    await target.selectOption("0");
    await button(
      "Turn off Flickering forest lanterns on Screen 1 and 2",
      controls,
    ).waitFor();
    assert.deepEqual(
      await layout(),
      idle,
      "Split timers and holds stay in their cue",
    );

    await target.selectOption("1");
    await embers.click();
    await button("Stop Campfire embers on Screen 1", controls).waitFor();
    await target.selectOption("0");
    await button("Stop Campfire embers by screen", controls).click();
    await controls
      .getByRole("menuitem", { name: "Stop Campfire embers on Screen 2" })
      .click();
    assert.deepEqual(
      (await triggers()).at(-1).visualTargets.map((s) => s.target),
      [2],
    );
    const stop = button("Stop Campfire embers on Screen 1", controls);
    await stop.waitFor();
    assert.deepEqual(
      await layout(),
      idle,
      "Stopping one start leaves its peer in place",
    );

    await page.evaluate(async () => {
      window.changeVisualSeat(2, {
        visualFailures: [
          { id: "embers", requestId: "failed" },
          { id: "bell", requestId: "failed" },
          { id: "lanterns", requestId: "failed", sound: true },
        ],
        activeVisuals: undefined,
      });
      await window.controller.poll();
    });
    await panel
      .getByRole("alert")
      .getByText(/Screen 2 couldn’t display Campfire embers/)
      .waitFor();
    await panel
      .getByRole("alert")
      .getByText(/Screen 2 couldn’t display Ring the bell/)
      .waitFor();
    await panel
      .getByRole("alert")
      .getByText(
        /Screen 2 couldn’t play the sound for Flickering forest lanterns/,
      )
      .waitFor();
    assert.ok(await lanterns.isDisabled());
    assert.ok(await stop.isEnabled());
    assert.deepEqual(
      await layout(),
      idle,
      "Display failures and compatibility warnings don't add rows",
    );
    await button("Dismiss visual warning", panel).click();
    await stop.click();
    await stop.waitFor({ state: "hidden" });
    assert.ok(
      await embers.isDisabled(),
      "Only starting a new effect is blocked",
    );
    assert.equal(await panel.getByRole("alert").count(), 0);
    assert.deepEqual(
      await layout(),
      idle,
      "Clearing the last timer keeps the cue list still",
    );
  }
  console.log(
    "Now playing keeps parallel cues, split stops and display failures in place",
  );
}

async function checkLiveCueGroups({ open, page, button, panel, triggers }) {
  const tab = page.getByRole("tab", { name: "Cues", exact: true });
  const controls = panel.getByRole("region", { name: "Visual cues" });
  const play = button("Play Storm arrives together", controls);
  const stop = button("Stop Storm arrives on Screen 1 and 2", controls);
  const rain = cueButton(controls, "Rainfall");
  const fog = cueButton(controls, "Sea fog");
  const layout = () =>
    cueLayout(panel, [
      cueButton(controls, "Watch the cliff"),
      rain,
      fog,
      button("Lightning", controls),
    ]);
  for (const width of [1320, 390]) {
    await open(width, "visuals&layered&weather&cueGroups&liveCueGroups");
    await tab.click();
    await button("Now playing").click();
    if (width === 390) await button(/Visuals · 8/, panel).tap();
    await play.waitFor();
    assert.equal(await button("Play Signals together", controls).count(), 0);
    const idle = await layout();
    await play.click();
    await stop.waitFor();
    await button("Stop Rainfall on Screen 1 and 2", controls).waitFor();
    await button("Stop Sea fog on Screen 1 and 2", controls).waitFor();
    await button("Stop Watch the cliff on Screen 1 and 2", controls).waitFor();
    for (const [name, seconds] of [
      ["Waves", 8],
      ["Snowfall", 6],
      ["Embers", 3],
      ["Warning", 2],
    ]) {
      const member = button("Stop " + name + " on Screen 1 and 2", controls);
      await member.getByText(seconds + "s", { exact: true }).waitFor();
    }
    const commands = await triggers();
    assert.equal(commands.length, 1, "The group starts with one command");
    const [start] = commands;
    assert.equal(start.groupId, "storm");
    assert.equal(start.holdWeather, undefined);
    assert.equal(start.visualOnly, false);
    assert.deepEqual(
      start.visualTargets.map(({ target, seq }) => [target, seq]),
      [
        [1, 0],
        [2, 0],
      ],
    );
    assert.deepEqual(
      await layout(),
      idle,
      "Group play leaves all member controls in place",
    );
    // The whole active tile stops just this member. Play it solo before
    // stopping the rest of the group.
    const rainStop = button("Stop Rainfall on Screen 1 and 2", controls);
    assert.deepEqual(await rainStop.boundingBox(), await rain.boundingBox());
    if (width === 390) await rain.getByText("Rainfall").tap();
    else await rain.getByText("Rainfall").click();
    await button(/^Rainfall/, controls).waitFor();
    assert.ok(await stop.isVisible());
    assert.ok(
      await button("Stop Sea fog on Screen 1 and 2", controls).isVisible(),
    );
    assert.ok(
      await button(
        "Stop Watch the cliff on Screen 1 and 2",
        controls,
      ).isVisible(),
    );
    assert.deepEqual(await layout(), idle);
    await rain.click();
    await page.waitForFunction(() =>
      window.controller.state
        .getState()
        .status.screens.every((s) =>
          s.activeVisuals.some((c) => c.id === "rain" && !c.groupId),
        ),
    );
    await controls.getByText("Solo", { exact: true }).waitFor();
    assert.deepEqual(
      await layout(),
      idle,
      "A solo start keeps the cue rows in place",
    );
    assert.match(
      await stop.getAttribute("aria-description"),
      /leaves these cues running/,
    );
    await stop.click();
    await play.waitFor();
    assert.deepEqual(
      await layout(),
      idle,
      "Stopping the group preserves the solo layout",
    );
    await button("Stop Rainfall on Screen 1 and 2", controls).waitFor();
    assert.equal(
      await button("Stop Sea fog on Screen 1 and 2", controls).count(),
      0,
    );
    assert.equal(
      await button("Stop Watch the cliff on Screen 1 and 2", controls).count(),
      0,
    );
    assert.deepEqual(
      (await triggers()).map(({ action, cueId, groupId }) => [
        action,
        cueId ?? groupId,
      ]),
      [
        ["triggerVisual", "storm"],
        ["clearVisual", "rain"],
        ["triggerVisual", "rain"],
        ["clearVisual", "storm"],
      ],
    );
    await controls.getByLabel("Visual destination").selectOption("2");
    assert.ok(await play.isDisabled(), "The linked speaker is on Screen 1");
    await panel
      .getByRole("alert")
      .getByText(/Uncheck Include linked sounds/)
      .waitFor();
    assert.deepEqual(await layout(), idle, "A group warning adds no extra row");
    await controls.getByLabel("Include linked sounds").uncheck();
    assert.deepEqual(await layout(), idle);
    await controls.getByLabel("Keep weather on with Play all").check();
    await button("Collapse Storm arrives", controls).click();
    await button(/Visuals · 8/, controls).click();
    await button(/Visuals · 8/, controls).click();
    await button("Expand Storm arrives", controls).click();
    assert.ok(
      await controls.getByLabel("Keep weather on with Play all").isChecked(),
    );
    await play.click();
    await button("Turn off Rainfall on Screen 2", controls).waitFor();
    await button("Turn off Sea fog on Screen 2", controls).waitFor();
    await button("Turn off Snowfall on Screen 2", controls).waitFor();
    await button("Turn off Embers on Screen 2", controls).waitFor();
    await button("Stop Warning on Screen 2", controls).waitFor();
    const held = (await triggers()).at(-1);
    assert.equal(held.holdWeather, true);
    assert.equal(held.visualOnly, true);
    assert.deepEqual(
      held.visualTargets.map((t) => t.target),
      [2],
    );
    await button("Turn off Snowfall on Screen 2", controls).click();
    await button("Keep Snowfall on", controls).waitFor();
    assert.equal((await triggers()).at(-1).cueId, "snow");
    assert.ok(
      await button("Turn off Embers on Screen 2", controls).isVisible(),
    );
    await controls.getByLabel("Visual destination").selectOption("0");
    await button("Collapse Storm arrives", controls).click();
    assert.equal(await fog.count(), 0);
    await button("Stop Storm arrives on Screen 2", controls).click();
    await play.waitFor();
    assert.deepEqual(
      (await triggers()).at(-1).visualTargets.map((t) => t.target),
      [2],
    );
    await button("Expand Storm arrives", controls).click();
    await button("Stop Rainfall on Screen 1", controls).waitFor();
    assert.ok(await panel.evaluate((n) => n.scrollWidth <= n.clientWidth + 1));
    await button("Close", panel).click();
    assert.equal(
      await tab.getAttribute("aria-selected"),
      "true",
      "Return to the private Cues editor",
    );
  }
  console.log(
    "Now playing fires and stops grouped cues without taking over solo starts",
  );
}

async function checkWeather({ open, page, button, panel, triggers }) {
  await open(1320, "visuals&weather");
  await button("Now playing").click();
  await button("Keep Rainfall on", panel).click();
  await button("Turn off Rainfall on Screen 1 and 2", panel).waitFor();
  const [start] = await triggers();
  assert.equal(start.holdWeather, true);
  assert.equal(start.visualOnly, false);
  assert.deepEqual(
    start.visualTargets.map(({ seq }) => seq),
    [0, 0],
  );
  await button("Watch the cliff", panel).click();
  await button("Stop Watch the cliff on Screen 1 and 2", panel).waitFor();
  await button(/Visuals · 2/, panel).click();
  const folded = () =>
    cueLayout(panel, [
      panel.getByLabel("Visual destination"),
      button("Turn off Rainfall on Screen 1 and 2", panel),
      button("More for Screen 1", panel),
    ]);
  const both = await folded();
  await button("Stop Watch the cliff on Screen 1 and 2", panel).click();
  await panel.getByText("Clear sent to Screen 1 and 2").waitFor();
  await button("Turn off Rainfall on Screen 1 and 2", panel).waitFor();
  assert.deepEqual(
    await folded(),
    both,
    "Clearing the foreground leaves the folded weather stop in place",
  );
  await panel.getByLabel("Visual destination").selectOption("2");
  await button("Turn off Rainfall on Screen 2", panel).click();
  await panel.getByText("Clear sent to Screen 2").waitFor();
  const stop = (await triggers()).at(-1);
  assert.equal(stop.action, "clearVisual");
  assert.equal(stop.cueId, "rain");
  assert.equal(stop.weather, undefined);
  assert.deepEqual(
    stop.visualTargets.map(({ target, seq }) => [target, seq]),
    [[2, 3]],
  );
  await panel.getByLabel("Visual destination").selectOption("0");
  await button("Turn off Rainfall on Screen 1", panel).waitFor();
  await page.evaluate(async () => {
    window.changeVisualSeat(2, { activeVisuals: undefined });
    await window.controller.poll();
  });
  await button(/Visuals · 2/, panel).click();
  await panel.getByText(/Screen 2 needs a newer display/).waitFor();
  assert.ok(await button("Turn off Rainfall on Screen 1", panel).isEnabled());
  assert.ok(await button(/^Rainfall/, panel).isDisabled());
  await button("Turn off Rainfall on Screen 1", panel).click();
  await panel.getByText("Clear sent to Screen 1").waitFor();
  assert.ok(await button("Keep Rainfall on", panel).isDisabled());
  await panel.getByLabel("Visual destination").selectOption("1");
  await button(/^Rainfall/, panel).click();
  await button("Stop Rainfall on Screen 1", panel).waitFor();
  assert.ok(!(await triggers()).at(-1).visualOnly);
  await open(390, "visuals&weather");
  await button("Now playing").tap();
  await button(/Visuals · 2/, panel).tap();
  await button("Keep Rainfall on", panel).tap();
  await button("Watch the cliff", panel).tap();
  await button(/Visuals · 2/, panel).tap();
  const compact = () =>
    cueLayout(panel, [
      panel.getByLabel("Visual destination"),
      button("More for Screen 1", panel),
    ]);
  const playing = await compact();
  assert.ok(await panel.evaluate((n) => n.scrollWidth <= n.clientWidth + 1));
  await button("Turn off Rainfall on Screen 1 and 2", panel).tap();
  await button("Stop Watch the cliff on Screen 1 and 2", panel).tap();
  await button("Stop Watch the cliff on Screen 1 and 2", panel).waitFor({
    state: "hidden",
  });
  assert.deepEqual(
    await compact(),
    playing,
    "Folded visuals stay put after the last cue ends",
  );
  console.log(
    "Now playing can hold rain with sound while independently showing and clearing timed cues",
  );
  for (const width of [1320, 390]) {
    await open(width, "visuals&weather&layered");
    await button("Now playing").click();
    if (width === 390) await button(/Visuals · 4/, panel).tap();
    const controls = panel.getByRole("region", { name: "Visual cues" });
    const layout = () =>
      cueLayout(panel, [
        cueButton(controls, "Watch the cliff"),
        button(/^Rainfall/, controls),
        button("Sea fog", controls),
        cueButton(controls, "Lightning"),
        controls.getByLabel("Visual destination"),
      ]);
    const idle = await layout();
    const fog = button("Sea fog", controls);
    const tile = await fog.elementHandle();
    if (width === 390) await fog.tap();
    else await fog.press("Enter");
    const stopFog = button("Stop Sea fog on Screen 1 and 2", controls);
    await stopFog.waitFor();
    assert.ok(await stopFog.evaluate((node, first) => node === first, tile));
    if (width === 390) await stopFog.getByText("4s").tap();
    else await stopFog.press("Space");
    await fog.waitFor();
    assert.deepEqual(
      (await triggers()).map(({ action, cueId }) => [action, cueId]),
      [
        ["triggerVisual", "mist"],
        ["clearVisual", "mist"],
      ],
    );
    assert.deepEqual(
      await layout(),
      idle,
      "Stopping a timed cue keeps its original layout",
    );
    const keepFog = button("Keep Sea fog on", controls);
    const original = await keepFog.elementHandle();
    const top = await original.evaluate((node) => node.offsetTop);
    await button("Keep Rainfall on", controls).click();
    await keepFog.click();
    const offFog = button("Turn off Sea fog on Screen 1 and 2", controls);
    await offFog.waitFor();
    assert.ok(
      await original.evaluate(
        (node) => node.isConnected && node.textContent === "Off",
      ),
    );
    assert.equal(await original.evaluate((node) => node.offsetTop), top);
    assert.equal(await offFog.getAttribute("aria-pressed"), "true");
    assert.equal(await controls.getByText("Off", { exact: true }).count(), 2);
    await button("Lightning", panel).click();
    const strike = (await triggers()).at(-1);
    assert.equal(strike.cueId, "thunder");
    assert.ok(!strike.holdWeather && !strike.weather);
    await button("Watch the cliff", panel).click();
    await button("Stop Lightning on Screen 1 and 2", controls).waitFor();
    await button("Stop Watch the cliff on Screen 1 and 2", controls).waitFor();
    assert.deepEqual(
      await layout(),
      idle,
      "Two held layers and two timers leave all visual controls in place",
    );
    for (const name of [
      "Rainfall",
      "Sea fog",
      "Lightning",
      "Watch the cliff",
    ]) {
      assert.equal(await controls.getByText(name, { exact: true }).count(), 1);
    }
    assert.equal(await controls.getByText("Kept on").count(), 0);
    assert.ok(
      await controls.evaluate((n) => n.scrollWidth <= n.clientWidth + 1),
    );
    // A queued start must never disable Off or restart a stopped layer.
    await page.evaluate(async () => {
      window.changeVisualSeat(1, { visualBusy: true });
      await window.controller.poll();
    });
    const beforeBusy = (await triggers()).length;
    await button("Sea fog", controls).click();
    assert.equal((await triggers()).length, beforeBusy);
    assert.ok(
      await button("Stop Lightning on Screen 1 and 2", controls).isEnabled(),
    );
    assert.deepEqual(await layout(), idle, "A busy display adds no status row");
    await offFog.click();
    const clear = (await triggers()).at(-1);
    assert.equal(clear.action, "clearVisual");
    assert.equal(clear.cueId, "mist");
    assert.equal(clear.weather, undefined);
    await keepFog.waitFor();
    assert.ok(
      await original.evaluate(
        (node) => node.isConnected && node.textContent === "Keep on",
      ),
    );
    assert.equal(await original.evaluate((node) => node.offsetTop), top);
    await button("Turn off Rainfall on Screen 1 and 2", controls).waitFor();
    await button("Stop Lightning on Screen 1 and 2", controls).waitFor();
    await page.evaluate(async () => {
      window.changeVisualSeat(1, { visualBusy: false });
      await window.controller.poll();
    });
    await button("Stop all weather on Screen 1 and 2", panel).click();
    const stopAll = (await triggers()).at(-1);
    assert.equal((await triggers()).length, beforeBusy + 2);
    assert.equal(stopAll.action, "clearVisual");
    assert.equal(stopAll.cueId, undefined);
    assert.equal(stopAll.weather, true);
    assert.deepEqual(
      stopAll.visualTargets.map((s) => s.target),
      [1, 2],
    );
    await button("Stop Watch the cliff on Screen 1 and 2", panel).click();
    await panel.getByText("Clear sent to Screen 1 and 2").waitFor();
    assert.deepEqual(await layout(), idle, "Stopping effects keeps the layout");
    await panel.getByLabel("Visual destination").selectOption("2");
    await keepFog.click();
    await button("Turn off Sea fog on Screen 2", controls).waitFor();
    await panel.getByLabel("Visual destination").selectOption("0");
    const partial = button("Turn off Sea fog on Screen 2", controls);
    await partial.click();
    const individual = (await triggers()).at(-1);
    assert.equal(individual.cueId, "mist");
    assert.deepEqual(
      individual.visualTargets.map((s) => s.target),
      [2],
    );

    // Expiry of a foreground cue on a weather-free TV must not invalidate
    // the stop on the other TV when both are selected.
    const destination = controls.getByLabel("Visual destination");
    await destination.selectOption("1");
    await button("Keep Rainfall on", controls).click();
    await keepFog.click();
    await destination.selectOption("2");
    await button("Watch the cliff", controls).click();
    await destination.selectOption("0");
    await button("Stop all weather on Screen 1", controls).click();
    const weather = (await triggers()).at(-1);
    assert.equal(weather.weather, true);
    assert.deepEqual(
      weather.visualTargets.map(({ target, plays }) => [target, plays.length]),
      [[1, 2]],
    );
    await button("Keep Rainfall on", controls).waitFor();
    await keepFog.waitFor();
    await button("Stop Watch the cliff on Screen 2", controls).waitFor();
  }
  console.log(
    "Desktop and mobile keep one cue row, toggle Off in place and preserve per-screen stops",
  );
}

async function checkRichVisuals({
  open,
  page,
  button,
  canvas,
  panel,
  triggers,
}) {
  await open(1320, "visuals&liveMap&details&picture");
  const choose = (name) => page.getByRole("combobox", { name, exact: true });
  const card = (node) => node.locator("[data-visual-trial] img").first();
  const add = async (kind) => {
    await button("Browse effects").click();
    await panel.locator('[data-effect-tile="built-in/' + kind + '"]').click();
    if (["rain", "mist", "thunder", "waves"].includes(kind)) {
      await panel.getByLabel("Cue duration in seconds").fill("15");
      await button("Add to scene", panel).click();
    }
  };
  await page.getByRole("tab", { name: "Cues", exact: true }).click();
  await add("image");
  assert.ok(await button("Try here").isDisabled());
  await choose("Picture").selectOption("pic");
  await choose("Card position").selectOption("right");
  await button("Add to scene", panel).click();
  await button("Try here").click();
  await card(canvas).waitFor();
  const box = await canvas.boundingBox();
  assert.ok((await card(canvas).boundingBox()).x > box.x + box.width / 2);
  await button("Stop trial").click();
  await page.evaluate(() => {
    window.artChanged = true;
  });
  const pictureBox = await choose("Picture").boundingBox();
  await button("Try here").click();
  await page.getByText("This source is no longer available.").waitFor();
  assert.deepEqual(await choose("Picture").boundingBox(), pictureBox);
  assert.equal(await card(canvas).count(), 0);
  await page.evaluate(() => {
    window.artChanged = false;
    const project = window.project;
    window.project = async (input) => {
      if (input.action === "visualPreview") {
        window.project = project;
        await new Promise((resolve) => {
          window.finishCard = resolve;
        });
      }
      return project(input);
    };
  });
  await button("Try here").click();
  await page.waitForFunction(() => !!window.finishCard);
  await button("Stop trial").click();
  await button("Done").click();
  await add("portrait");
  await choose("Portrait").selectOption("npc");
  // Keep the card visible while four shaders initialise on software GPUs.
  await panel.getByLabel("Cue duration in seconds").fill("15");
  await button("Add to scene", panel).click();
  assert.equal(
    await choose("Trigger").count(),
    0,
    "Cards require a manual trigger",
  );
  await page.evaluate(() => window.finishCard());
  await button("Done").click();
  await add("highlight");
  await page.evaluate(() => {
    const project = window.project;
    window.project = async (input) => {
      if (input.action !== "visualFeatures") return project(input);
      window.project = project;
      await new Promise((resolve) => {
        window.continueLookup = resolve;
      });
      throw Error("The host is rendering two pictures. Try again in a moment.");
    };
  });
  const radius = page.getByRole("slider", { name: "Radius" });
  const radiusBox = await radius.boundingBox();
  assert.ok(await choose("Map detail").isDisabled());
  await choose("Map layer").selectOption({ index: 1 });
  await page.waitForFunction(() => !!window.continueLookup);
  await page.getByText("Finding shared details…").waitFor();
  assert.deepEqual(await radius.boundingBox(), radiusBox);
  await page.evaluate(() => window.continueLookup());
  await choose("Map detail").selectOption("harbour");
  assert.deepEqual(await radius.boundingBox(), radiusBox);
  await button("Add to scene", panel).click();
  await button("Try here").click();
  await canvas.locator('[data-visual-trial="focus"] > span').waitFor();
  assert.equal(
    await card(canvas).count(),
    0,
    "A delayed card cannot replace a newer trial",
  );
  await button("Done").click();
  // The stored ID stays intact if the source becomes hidden. The selector
  // must never fall back to the first remaining feature.
  await page.evaluate(() => {
    const project = window.project;
    window.project = async (input) => {
      if (input.action !== "visualFeatures") return project(input);
      window.project = project;
      return { features: [{ id: "other", label: "Old mill", kind: "pin" }] };
    };
  });
  await button(/^Cue 3/).click();
  await page.getByText(/That detail is no longer visible/).waitFor();
  assert.equal(await choose("Map detail").inputValue(), "");
  assert.ok(await button("Try here").isDisabled());
  await button("Done").click();
  const weather = ["rain", "mist", "thunder", "waves"];
  for (const kind of weather) {
    await add(kind);
    if (kind === "rain") await choose("Trigger").selectOption("show");
    const flash = page.getByRole("checkbox", { name: "Screen flash" });
    if (kind === "thunder") {
      assert.ok(await flash.isChecked());
      await flash.uncheck();
    } else {
      assert.equal(await flash.count(), 0);
    }
    const strength = page.getByRole("slider", {
      name: "Strength",
      exact: true,
    });
    assert.equal(await strength.inputValue(), "50");
    await button("Light").click();
    assert.equal(await strength.inputValue(), "25");
    await button("Try here").click();
    const layer = canvas.locator('[data-visual-trial="' + kind + '"] > span');
    await layer.waitFor();
    if (kind === "rain" || kind === "waves") await checkMotion(layer);
    if (kind === "waves") {
      // Browsers without WebGL draw three simple sloshes of water instead.
      const drawn = layer.locator("canvas, svg");
      assert.ok([1, 3].includes(await drawn.count()));
      assert.ok((await drawn.first().boundingBox()).height > 0);
    }
    assert.equal(await layer.locator("[data-weather-flash]").count(), 0);
    const original = await layer.elementHandle();
    await strength.press("ArrowRight");
    assert.equal(await strength.inputValue(), "26");
    await button("Heavy").click();
    assert.equal(await strength.inputValue(), "100");
    assert.ok(
      await original.evaluate((el) => el.isConnected),
      "Adjusting strength must not restart a trial",
    );
    await button("Done").click();
  }
  await button("Save scene").click();
  await page.waitForFunction(() => !!window.lastSavedScene);
  const saved = await page.evaluate(() => window.lastSavedScene);
  assert.equal(saved.version, 14);
  const [picture, portrait, highlight, rain, mist, thunder, waves] =
    saved.visualCues;
  assert.equal(picture.placement, "right");
  assert.equal(picture.sourceId, "pic");
  assert.equal(portrait.sourceId, "npc");
  assert.equal(highlight.layerId, saved.items[0].id);
  assert.equal(highlight.featureId, "harbour");
  assert.equal(highlight.sourceId, saved.items[0].sourceId);
  assert.equal(rain.cueEvent, "show");
  assert.equal(mist.kind, "mist");
  assert.equal(thunder.kind, "thunder");
  assert.equal(thunder.flash, false);
  assert.equal(waves.kind, "waves");
  assert.deepEqual(
    [rain.strength, mist.strength, thunder.strength, waves.strength],
    [100, 100, 100, 100],
  );
  assert.doesNotMatch(JSON.stringify(saved.visualCues), /iVBOR|Harbour/);
  await button("Preview for Screen 1").click();
  const preview = panel.frameLocator('iframe[title^="Public frame"]').first();
  const displayedCard = preview.locator("#visual img");
  await button(/Cue 2.*Try here/, panel).click();
  await displayedCard.waitFor();
  await button(/Cue 1.*Try here/, panel).click();
  await displayedCard.nth(1).waitFor();
  await button(/Cue 1.*Stop/, panel).click();
  assert.equal(await displayedCard.count(), 1);
  for (const n of [4, 5, 6, 7])
    await button(new RegExp("Cue " + n + ".*Try here"), panel).click();
  for (const kind of weather)
    await preview.locator('#visual [data-effect="' + kind + '"]').waitFor();
  await checkMotion(preview.locator('#visual [data-effect="rain"]'));
  await displayedCard.waitFor();
  await button(/Cue 5.*Stop/, panel).click();
  assert.equal(
    await preview.locator('#visual [data-effect="mist"]').count(),
    0,
  );
  assert.equal(
    await preview.locator('#visual [data-effect="rain"]').count(),
    1,
  );
  assert.equal((await triggers()).length, 0, "Rich trials remain private");
  await button("Back to scene", panel).click();
  console.log(
    "Visual cards, weather and map highlights retain approved references, support private trials and reject revoked artwork",
  );
}
