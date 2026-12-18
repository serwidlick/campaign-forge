import assert from "node:assert/strict";

export async function checkQueueIsolation(fixture) {
  const controls = queueControls(fixture);
  await checkDestinations(controls);
  await checkWholeHandout(controls);
  await checkTemporaryPicture(controls);
  await checkSwitchClocks(controls);
  await checkPrivatePlace(controls);
  await checkPlayingOutsidePlaylist(controls);
  await checkChangedCues(controls);
  await checkBufferedRepeat(controls);
  await checkMovingOn(controls);
}

async function checkLiveQueue(rail) {
  const next = rail.getByRole("region", { name: "Up next" });
  await next.getByText("Last ferry").waitFor();
  assert.equal(await next.locator("img, svg, canvas, iframe").count(), 0);
  assert.equal(await rail.getByRole("button", { name: /preview/i }).count(), 0);
  assert.equal(await rail.getByTitle("Private preview").count(), 0);
}

function queueControls({ page, open, button }) {
  const query = "media&mix&audioGroups";
  const panel = page.getByRole("dialog", { name: "Now playing" });
  const rail = panel.getByRole("navigation", { name: "Play order" });
  const queue = page.getByRole("group", { name: "Scene queue" });
  const name = page.getByLabel("Scene name · GM only");
  const safety = page.getByRole("group", { name: "Screen safety" });
  const now = () => button("Now playing").click();
  const close = () => button("Close", panel).click();
  const playing = () =>
    page.evaluate(() =>
      window.setPlaying("road", { 1: "shared", 2: "shared" }),
    );
  const current = (text) =>
    rail.locator("[aria-current]").filter({ hasText: text }).waitFor();
  const privateRow = (text) =>
    queue
      .locator("[aria-current]")
      .filter({ hasText: text })
      .getByText("Editing privately")
      .waitFor();
  const sent = () =>
    page.evaluate(() =>
      window.actions.filter((a) =>
        ["preview", "show", "blank", "updateLive"].includes(a.action),
      ),
    );

  return {
    page,
    open,
    button,
    query,
    panel,
    rail,
    queue,
    name,
    safety,
    now,
    close,
    playing,
    current,
    privateRow,
    sent,
  };
}

async function checkDestinations({
  page,
  open,
  button,
  query,
  panel,
  rail,
  name,
  safety,
  now,
  close,
  playing,
  current,
  privateRow,
  sent,
}) {
  // The private draft, confirmed picture and selected destination may all differ.
  await open(1280, query);
  await playing();
  await button("Queue").click();
  await button("Open next · Last ferry").click();
  await privateRow("2. Last ferry");
  await name.fill("Ferry draft");
  await now();
  await checkLiveQueue(rail);
  await button(/^3\. Map and guide/, rail).click();
  await current("3. Map and guide");
  await close();
  await privateRow("2. Last ferry");
  assert.equal(await name.inputValue(), "Ferry draft");
  assert.equal(await page.getByText(/Cue changed/).count(), 0);
  assert.ok(await button("Preview for Screen 1").isEnabled());
  await button("Blank Screen 1", safety).waitFor();
  assert.equal(
    await page.evaluate(() => window.controller.state.getState().status.target),
    1,
  );
  assert.deepEqual(
    (await sent()).map((a) => [a.action, a.target]),
    [
      ["preview", 0],
      ["show", 0],
    ],
  );
  console.log(
    "Showing a saved scene to both TVs leaves the private draft, preview and Blank on Screen 1",
  );

  // Each TV has a different temporary picture. Quick Show only replaces the chosen one.
  await open(1280, query);
  await page.evaluate(() => {
    window.changeVisualSeat(1, { variant: "live-1" });
    window.changeVisualSeat(2, { variant: "live-2" });
    return window.setPlaying("road", { 1: "first", 2: "second" });
  });
  await now();
  const choose = panel.getByLabel("Playing scene");
  await choose.selectOption({ label: "Hill road · Screen 1" });
  await current("1. Hill road");
  assert.equal(await panel.getByText(/not saved as a scene/).count(), 0);
  const review = page.getByRole("dialog", {
    name: /Private preview for Screen/,
  });
  await button("Show next · Last ferry", panel).click();
  await current("2. Last ferry");
  assert.equal(await review.count(), 0);
  assert.equal(
    await page.evaluate(
      () => window.controller.state.getState().status.screens[1].variant,
    ),
    "live-2",
  );
  await choose.selectOption({ label: "Hill road · Screen 2" });
  await current("1. Hill road");
  await button(/^3\. Map and guide/, rail).click();
  await current("3. Map and guide");
  assert.equal(await review.count(), 0);
  assert.deepEqual(
    (await sent()).map((a) => [a.action, a.target]),
    [
      ["preview", 1],
      ["show", 1],
      ["preview", 2],
      ["show", 2],
    ],
  );
  await close();
}

async function checkPrivatePlace({
  page,
  button,
  query,
  panel,
  rail,
  queue,
  now,
  close,
  playing,
  current,
  privateRow,
  sent,
}) {
  // Choose a playlist from another page. Repeated scenes have distinct notes.
  await page.goto("http://127.0.0.1/?" + query + "&closed");
  await playing();
  await page.evaluate(() =>
    window.playlists.push({
      id: "circle",
      version: 1,
      revision: "one",
      name: "Circle",
      data: {
        kind: "playlist",
        cues: [
          { id: "start", sceneId: "road", note: "First visit" },
          { id: "pass", sceneId: "ferry", note: "" },
          { id: "end", sceneId: "road", note: "Final visit" },
        ],
      },
    }),
  );
  await page.setViewportSize({ width: 390, height: 720 });
  await now();
  await button("Queue", rail).click();
  const playlist = rail.getByLabel("Scene playlist");
  await playlist.selectOption("circle");
  await current("1. Hill road");
  await checkLiveQueue(rail);
  assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth));
  // Private browsing stays in Scenes. Picking a different visit in that
  // editor cannot change the queue's live position or send a frame.
  await close();
  await button("Return to editor").click();
  await page.setViewportSize({ width: 1280, height: 820 });
  await button("Queue").click();
  await button(/^3\. Hill road/, queue).click();
  await privateRow("3. Hill road");
  await page.getByText(/GM only · Final visit/).waitFor();
  await now();
  await current("1. Hill road");
  assert.ok(await button("Show next · Last ferry", panel).isEnabled());
  assert.deepEqual(await sent(), []);
  await button(/^3\. Hill road/, rail).click();
  await current("3. Hill road");
  assert.ok(await button("Show next", panel).isDisabled());
  await close();
  // Filtering out the middle cue must not renumber the repeated scene.
  await page.getByLabel("Find cue").fill(" HILL ");
  assert.equal(await queue.getByText("2. Last ferry").count(), 0);
  await button(/^1\. Hill road/, queue).click();
  await privateRow("1. Hill road");
  assert.match(await button(/^3\. Hill road/, queue).innerText(), /1, 2/);
  assert.doesNotMatch(
    await button(/^1\. Hill road/, queue).innerText(),
    /1, 2/,
  );
  await button("Leave editor").click();
  await now();
  await current("3. Hill road");
  assert.equal(await playlist.inputValue(), "circle");
  await close();
  await button("Return to editor").click();
  await privateRow("1. Hill road");
  await now();
  await current("3. Hill road");
  await button("Open in Scenes", panel).click();
  await privateRow("3. Hill road");
  await page.getByText(/GM only · Final visit/).waitFor();
  // Changing lists on another page must not lose the editor's document
  // or attach an unavailable beat to it by guessing from the scene ID.
  await button("Leave editor").click();
  await page.evaluate(() => {
    window.playlists.push({
      id: "repair",
      name: "Repair",
      revision: "first",
      version: 1,
      data: {
        kind: "playlist",
        cues: [
          { id: "broken", sceneId: "road", sessionId: "lost", note: "" },
          { id: "working", sceneId: "road", note: "" },
        ],
      },
    });
  });
  await now();
  await playlist.selectOption("repair");
  await current("2. Hill road");
  await close();
  await button("Return to editor").click();
  await privateRow("2. Hill road");
  assert.ok(await button("Preview for Screen 1").isEnabled());
  await page.getByLabel("Playlist", { exact: true }).selectOption("circle");
  await privateRow("3. Hill road");
  assert.equal(await page.getByText(/Cue changed/).count(), 0);

  // A dialog on the first render should delay restoration, not discard it.
  await button("Leave editor").click();
  await button("Return via Media").click();
  const media = page.getByRole("dialog");
  await button("Close", media).click();
  await privateRow("3. Hill road");

  // A second GM advances to the ferry. Closing before the first library
  // read resolves abandons the monitor's request to open that scene.
  await button("Leave editor").click();
  await page.evaluate(() =>
    window.setPlaying("ferry", { 1: "other", 2: "other" }),
  );
  await now();
  await current("2. Last ferry");
  await page.evaluate(() => (window.holdList = true));
  await button("Open in Scenes", panel).click();
  await page.waitForFunction(() => !!window.finishList);
  await button("Leave editor").click();
  await page.evaluate(() => window.finishList());
  await button("Return to editor").click();
  await privateRow("3. Hill road");
  assert.deepEqual(
    (await sent()).map((a) => a.action),
    ["preview", "show"],
  );
  assert.ok(!JSON.stringify(await sent()).includes("Final visit"));

  // Keep the missing selection explicit in both views. Falling back to the
  // first option here would make selecting Play order a no-op in the browser.
  await button("Leave editor").click();
  await page.evaluate(() => {
    window.playlists.find((p) => p.id === "circle").archived = true;
  });
  await button("Return to editor").click();
  await button("Use play order").waitFor();
  const editorPlaylist = page.getByLabel("Playlist", { exact: true });
  assert.equal(await editorPlaylist.inputValue(), "circle");
  await now();
  assert.equal(await playlist.inputValue(), "circle");
  await close();
  await editorPlaylist.selectOption("");
  await privateRow("1. Hill road");
  assert.equal((await sent()).length, 2);
  console.log(
    "Private and live positions survive navigation and repeated cues, including the compact queue",
  );
}

// Simulate a second GM editing the playlist on disk. Layout changes do not
// contain the ID of a particular scene, so they prompt a fresh library read.
function writePlaylist(page, sceneIds) {
  return page.evaluate((ids) => {
    const id = "route";
    const previous = window.playlists.find((p) => p.id === id);
    const record = {
      id,
      version: 1,
      revision: previous ? "two" : "one",
      name: "Route",
      data: {
        kind: "playlist",
        cues: ids.map((sceneId, i) => ({
          id: "cue-" + i,
          sceneId,
          note: "",
        })),
      },
    };
    if (previous) Object.assign(previous, record);
    else window.playlists.push(record);
    window.dispatchEvent(
      new CustomEvent("fixture-change", {
        detail: {
          scenesChanged: true,
          sceneFilesOnly: true,
          sceneLayoutsOnly: true,
          listChanged: false,
          campaignChanged: false,
          elementIds: [],
          versions: {},
        },
      }),
    );
  }, sceneIds);
}

async function checkPlayingOutsidePlaylist({
  page,
  open,
  button,
  query,
  panel,
  rail,
  name,
  now,
  playing,
  privateRow,
  sent,
}) {
  await open(1280, query);
  await playing();
  await writePlaylist(page, ["ferry"]);
  await button("Queue").click();
  await button("Open next · Last ferry").click();
  await privateRow("2. Last ferry");
  await name.fill("Ferry draft");
  await now();
  await rail.getByLabel("Scene playlist").selectOption("route");
  await button("Open in Scenes", panel).click();
  const guard = page.getByRole("dialog", { name: "Unsaved scene" });
  await button("Stay", guard).click();
  assert.equal(await name.inputValue(), "Ferry draft");
  await now();
  await button("Open in Scenes", panel).click();
  await button("Discard", guard).click();
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="Scene name · GM only"]').value ===
      "Hill road",
  );
  await button("Queue").click();
  assert.equal(
    await page.getByLabel("Playlist", { exact: true }).inputValue(),
    "route",
  );
  assert.deepEqual(await sent(), []);
  console.log(
    "A playing scene outside the playlist opens privately through the draft guard",
  );
}

async function checkChangedCues({
  page,
  open,
  button,
  query,
  panel,
  rail,
  queue,
  name,
  now,
  playing,
  privateRow,
  sent,
}) {
  await open(1280, query);
  await playing();
  await writePlaylist(page, ["road", "ferry"]);
  await button("Queue").click();
  await page.getByLabel("Playlist", { exact: true }).selectOption("route");
  await button(/^1\. Hill road/, queue).click();
  await privateRow("1. Hill road");
  await button("Library").click();
  await name.fill("Road draft");
  await writePlaylist(page, ["split", "ferry"]);
  await now();
  await button(/^1\. Map and guide/, rail).click();
  await rail
    .locator("[data-live]")
    .filter({ hasText: "1. Map and guide" })
    .waitFor();
  assert.deepEqual(
    (await sent()).map((c) => [c.action, c.scene.id]),
    [
      ["preview", "split"],
      ["show", "split"],
    ],
  );
  await button("Open in Scenes", panel).click();
  const guard = page.getByRole("dialog", { name: "Unsaved scene" });
  await button("Discard", guard).click();
  await privateRow("1. Map and guide");
  assert.equal(await name.inputValue(), "Map and guide");
  await button("Preview for Screen 1").click();
  const review = page.getByRole("dialog", { name: /Private preview/ });
  await button("Back to scene", review).click();
  assert.equal((await sent()).at(-1).scene.id, "split");

  await open(1280, query);
  await playing();
  await writePlaylist(page, ["road", "ferry"]);
  await now();
  await rail.getByLabel("Scene playlist").selectOption("route");
  await page.evaluate(() => (window.holdPreview = true));
  await button("Show next · Last ferry", panel).click();
  await page.waitForFunction(() => !!window.finishPreview);
  await writePlaylist(page, ["road"]);
  await rail
    .getByRole("button", { name: /^2\. Last ferry/ })
    .waitFor({ state: "detached" });
  await page.evaluate(() => window.finishPreview());
  const warning = panel.getByRole("alert");
  await warning.getByText(/Nothing was shown/).waitFor();
  await button("Dismiss", warning).click();
  await warning.waitFor({ state: "detached" });
  assert.deepEqual(
    (await sent()).map((a) => a.action),
    ["preview"],
  );
  console.log(
    "A reassigned cue opens the right document and removing a cue cancels a delayed show",
  );
}

async function checkBufferedRepeat({
  page,
  open,
  button,
  query,
  panel,
  rail,
  now,
  playing,
  current,
}) {
  await open(1280, query);
  await playing();
  await writePlaylist(page, ["road", "road", "ferry"]);
  await now();
  await rail.getByLabel("Scene playlist").selectOption("route");
  const more = button("More for Screen 1", panel);
  await more.click();
  const speaker = await more.boundingBox();
  await page.evaluate(() => (window.bufferShow = true));
  await button("Show next · Hill road", panel).click();
  await page.waitForFunction(
    () => !!window.commitShow && !window.controller.state.getState().busy,
  );
  await current("2. Hill road");
  await rail.locator("[aria-current][data-requested]").waitFor();
  await button("Cancel switch on Screens 1 and 2", panel).waitFor();
  assert.ok(await button("Show next · Last ferry", panel).isEnabled());
  for (const name of ["Pause scene", "All channels", /^Door creak/])
    assert.ok(await button(name, panel).isDisabled(), String(name));
  assert.ok(await panel.getByLabel("Music volume").isDisabled());
  await more.press("Alt+1");
  assert.equal(
    await page.evaluate(() =>
      window.actions.some((c) => c.action === "playback"),
    ),
    false,
    "No shortcuts during an outgoing handover",
  );
  for (const name of [
    "Cancel switch on Screens 1 and 2",
    "Blank Screen 1",
    "Stop all audio",
    "Mute Screen 1",
  ])
    assert.ok(await button(name, panel).isEnabled(), name);
  assert.deepEqual(
    await more.boundingBox(),
    speaker,
    "Buffering keeps expanded speaker controls in place",
  );
  await page.evaluate(() => window.commitShow());
  await current("2. Hill road");
  await button("Pause scene", panel).click({ trial: true });
  assert.deepEqual(await more.boundingBox(), speaker);
  const music = panel.getByRole("slider", { name: "Music volume" });
  await music.press("ArrowDown");
  await page.waitForFunction(() =>
    window.actions.some((a) => a.action === "playback"),
  );
  const command = await page.evaluate(() =>
    window.actions.findLast((a) => a.action === "playback"),
  );
  assert.equal(command.playback.id, "play-road");
  assert.equal(command.target, 0);
  // Buffer again while All channels is already open. Per-screen commands
  // and the outgoing group must stay disabled until the handover commits.
  await button("All channels", panel).click();
  const channels = panel.getByRole("region", { name: "All channels" });
  const restart = button("Restart", channels);
  await restart.click({ trial: true });
  await page.evaluate(() => {
    delete window.commitShow;
    window.bufferShow = true;
  });
  await button("Show next · Last ferry", panel).click();
  await page.waitForFunction(
    () => !!window.commitShow && !window.controller.state.getState().busy,
  );
  assert.ok(await restart.isDisabled());
  assert.ok(await channels.getByLabel("Playback group or screen").isDisabled());
  await button("Back to scene", channels).press("Alt+1");
  assert.equal(
    await page.evaluate(
      () => window.actions.filter((a) => a.action === "playback").length,
    ),
    1,
  );
  await page.evaluate(() => window.commitShow());
  await current("3. Last ferry");
  await button("Restart", channels).click({ trial: true });
  console.log(
    "A buffered repeat follows its own playback and keeps the mixer on both TVs",
  );
}

async function checkTemporaryPicture({
  page,
  open,
  button,
  query,
  now,
  playing,
  panel,
  current,
  sent,
}) {
  await open(1280, query);
  await playing();
  await page.evaluate(() => {
    window.sceneWrites = 0;
    const project = window.project;
    window.project = async (request) => {
      if (request.action === "save") window.sceneWrites++;
      return project(request);
    };
    for (const target of [1, 2])
      window.changeVisualSeat(target, { variant: "temporary" });
    return window.controller.poll();
  });
  await now();
  const saving =
    /Save as new scene|Save another copy|Show without saving|last live copy/i;
  await panel.getByRole("tab", { name: "Scene", exact: true }).click();
  await panel.getByRole("region", { name: "Scene controls" }).waitFor();
  assert.equal(await panel.getByText(saving).count(), 0);
  await button("Show next · Last ferry", panel).click();
  await current("2. Last ferry");
  assert.deepEqual(
    (await sent()).map((c) => c.action),
    ["preview", "show"],
  );

  // Saved layers can come from private pages. Previous, Next and queue
  // rows all present them directly with the host's approval.
  await page.evaluate(() => {
    const data = document.createElement("canvas").toDataURL().split(",")[1];
    window.previewFrame = { data, proof: "saved-layers", reviewRequired: true };
    window.changeVisualSeat(1, { variant: "temporary-again" });
    return window.controller.poll();
  });
  await button("Show previous · Hill road", panel).click();
  const review = page.getByRole("dialog", {
    name: /Private preview for Screen/,
  });
  await current("1. Hill road");
  assert.equal(await review.count(), 0);
  await button(/^2\. Last ferry/, panel).click();
  await current("2. Last ferry");
  assert.equal(await review.count(), 0);
  await button(/^1\. Hill road/, panel).click();
  await current("1. Hill road");
  await button("Show next · Last ferry", panel).click();
  await current("2. Last ferry");
  assert.equal(await review.count(), 0);
  assert.equal(await panel.getByText(saving).count(), 0);
  assert.equal(await page.evaluate(() => window.sceneWrites), 0);
  assert.deepEqual(
    (await sent())
      .filter((c) => c.action === "show")
      .map((c) => [c.scene.id, c.target, c.proof]),
    [
      ["ferry", 0, "reviewed"],
      ["road", 0, "saved-layers"],
      ["ferry", 0, "saved-layers"],
      ["road", 0, "saved-layers"],
      ["ferry", 0, "saved-layers"],
    ],
  );
}

async function checkWholeHandout({
  page,
  open,
  button,
  query,
  panel,
  now,
  playing,
  current,
  sent,
}) {
  await open(1280, query);
  await playing();
  await now();
  await page.evaluate(() => {
    window.previewFrame = {
      data: "bm90LWEtcG5n",
      wholeBody: true,
      proof: "approved",
    };
  });
  await button("Show next · Last ferry", panel).click();
  const review = page.getByRole("dialog", { name: /Private preview/ });
  const warning = panel.getByRole("alert").filter({ hasText: /whole handout/ });
  await warning.waitFor();
  await current("1. Hill road");
  assert.doesNotMatch(await warning.innerText(), /private preview/i);
  assert.equal(await review.count(), 0);
  assert.deepEqual(
    (await sent()).map((c) => c.action),
    ["preview"],
  );
  // The editor handles both the handoff and private inspection. Opening
  // it must not send anything or change the TV selection.
  await button("Open in Scenes", warning).click();
  await panel.waitFor({ state: "detached" });
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="Scene name · GM only"]').value ===
      "Last ferry",
  );
  assert.equal((await sent()).length, 1);
  await button("Preview for Screen 1").click();
  await review.getByText("Private preview unavailable").waitFor();
  await page.waitForTimeout(550);
  assert.ok(
    await button("Show on Screen 1", review).isDisabled(),
    "An undecodable private handout cannot be sent",
  );
  await button("Back to scene", review).click();
  await review.waitFor({ state: "detached" });
  await page.evaluate(async () => {
    delete window.previewFrame;
    window.changeVisualSeat(2, { dimensions: [700, 1100] });
    await window.controller.poll();
    // The renderer decodes in the iframe's window. Hold just one aspect
    // ratio, leaving the other one ready for the whole double-tap delay.
    let count = 0;
    document.addEventListener(
      "load",
      ({ target }) => {
        if (
          !(target instanceof HTMLIFrameElement) ||
          target.title !== "Public frame" ||
          ++count !== 2
        )
          return;
        const proto = target.contentWindow.Image.prototype;
        const decode = proto.decode;
        proto.decode = async function () {
          await decode.call(this);
          await new Promise((done) => {
            window.releasePreviewFrame = done;
          });
        };
      },
      true,
    );
  });
  await button(/^All screens/).click();
  await button("Preview for all screens").click();
  const show = button("Show on all screens", review);
  await page.waitForFunction(() => !!window.releasePreviewFrame);
  await page.waitForTimeout(550);
  assert.ok(await show.isDisabled(), "All distinct aspect ratios must paint");
  await page.evaluate(() => window.releasePreviewFrame());
  await show.click({ trial: true });
  assert.equal((await sent()).filter((a) => a.action === "show").length, 0);
  await button("Back to scene", review).click();
}

async function checkSwitchClocks({
  page,
  open,
  button,
  query,
  panel,
  now,
  playing,
  current,
  sent,
}) {
  await open(1280, query);
  await playing();
  await now();
  const next = button("Show next · Last ferry", panel);
  const review = page.getByRole("dialog", {
    name: /Private preview for Screen/,
  });
  await page.evaluate(() => {
    window.holdPreview = true;
    const clock = {
      id: "clock",
      number: 1,
      durationMs: 90000,
      remainingMs: 41000,
      untilMs: null,
    };
    for (const target of [1, 2])
      window.changeVisualSeat(target, {
        variant: "same",
        countdowns: [clock],
        countdownSeq: 2,
      });
    return window.controller.poll();
  });
  // A second tap during host validation cannot advance twice.
  const { x, y, width, height } = await next.boundingBox();
  await page.touchscreen.tap(x + width / 2, y + height / 2);
  await page.waitForFunction(() => !!window.finishPreview);
  await page.touchscreen.tap(x + width / 2, y + height / 2);
  assert.deepEqual(
    (await sent()).map((c) => c.action),
    ["preview"],
  );
  assert.equal(await review.count(), 0);
  assert.equal(
    await panel
      .getByText(/last live copy|without saving|Save as new scene/i)
      .count(),
    0,
  );
  await page.evaluate(() => {
    window.changeVisualSeat(1, { countdownSeq: 3 });
    window.holdPreview = false;
    window.finishPreview();
  });
  const warning = panel.getByRole("alert").filter({ hasText: /changed/ });
  await warning.waitFor();
  await current("1. Hill road");
  await button("Dismiss", warning).click();
  await page.evaluate(() => window.controller.poll());

  await next.click();
  await current("2. Last ferry");
  assert.equal(await review.count(), 0);
  assert.deepEqual(
    (await sent()).map((c) => c.action),
    ["preview", "preview", "show"],
  );
  console.log(
    "A changed clock cancels the stale switch. Next switches directly after the host refresh.",
  );
}

async function checkMovingOn({
  page,
  open,
  button,
  query,
  panel,
  rail,
  now,
  close,
  playing,
  current,
  sent,
}) {
  await open(1280, query);
  await playing();
  await now();
  await page.evaluate(() => (window.bufferShow = true));
  await button("Show next · Last ferry", panel).press("Enter");
  await current("2. Last ferry");
  await page.waitForFunction(
    () => !!window.commitShow && !window.controller.state.getState().busy,
  );
  const pending = () =>
    page.evaluate(() =>
      window.controller.state
        .getState()
        .status.screens.map((s) => s.pendingPlayback?.id),
    );
  const before = await pending();
  assert.deepEqual(before, ["play-ferry", "play-ferry"]);
  await page.evaluate(() => (window.holdPreview = true));
  await button(/^3\. Map and guide/, rail).click();
  await page.waitForFunction(() => !!window.finishPreview);
  await close();
  await panel.waitFor({ state: "detached" });
  await page.evaluate(() => {
    window.holdPreview = false;
    window.finishPreview();
  });
  await now();
  await current("2. Last ferry");
  assert.deepEqual(
    await pending(),
    before,
    "Closing during validation preserves the incoming mix",
  );
  assert.equal((await sent()).at(-1).supersedePlaybackId, before[0]);
  assert.equal((await sent()).filter((c) => c.action === "show").length, 1);
  await page.evaluate(() => {
    window.bufferShow = false;
    window.onShowSeat = (seat) => ({
      ...seat,
      pendingPlayback: undefined,
      display: "sending",
    });
  });
  await button("Show next · Map and guide", panel).press("Enter");
  await current("3. Map and guide");
  assert.deepEqual(
    (await sent())
      .slice(-2)
      .map((c) => [c.action, c.target, c.supersedePlaybackId]),
    [
      ["preview", 0, before[0]],
      ["show", 0, before[0]],
    ],
  );
  assert.ok(await button("Pause scene", panel).isDisabled());
  await button("Show previous · Last ferry", panel).press("Enter");
  await current("2. Last ferry");
  assert.deepEqual(
    (await sent())
      .slice(-2)
      .map((c) => [c.action, c.target, c.supersedePlaybackId]),
    [
      ["preview", 0, undefined],
      ["show", 0, undefined],
    ],
  );
  assert.equal(
    await page.evaluate(() =>
      window.actions.some(
        (c) => c.action === "playback" || c.action === "cancelShow",
      ),
    ),
    false,
  );
  console.log(
    "Next and Previous work while media buffers and while TVs paint. Closing during validation leaves the pending Show intact.",
  );
}
