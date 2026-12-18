import assert from "node:assert/strict";

export async function checkQueueIsolation(fixture) {
  const controls = queueControls(fixture);
  await checkDestinations(controls);
  await checkRequiredPreview(controls);
  await checkDeletedCopy(controls);
  await checkSwitchRecovery(controls);
  await checkPrivatePlace(controls);
  await checkPlayingOutsidePlaylist(controls);
  await checkChangedCues(controls);
  await checkBufferedRepeat(controls);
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

  // Each TV has a different live copy. Quick Show only replaces the chosen one.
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
  await review.getByText(/Replacing Screen 1 removes the last/).waitFor();
  assert.equal(await review.getByText(/Replacing Screen 2/).count(), 0);
  await button("Show without saving", review).click();
  await current("2. Last ferry");
  assert.equal(
    await page.evaluate(
      () => window.controller.state.getState().status.screens[1].variant,
    ),
    "live-2",
  );
  await choose.selectOption({ label: "Hill road · Screen 2" });
  await current("1. Hill road");
  await button(/^3\. Map and guide/, rail).click();
  await review.getByText(/Replacing Screen 2 removes the last/).waitFor();
  await button("Show without saving", review).click();
  await current("3. Map and guide");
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
  await rail
    .getByRole("region", { name: "Up next" })
    .getByText("Last ferry")
    .waitFor();
  assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await button("Open in editor · 3. Hill road", rail).click();
  await page.setViewportSize({ width: 1280, height: 820 });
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

  // Closing before the first library read resolves abandons this request.
  await button("Leave editor").click();
  await now();
  await current("3. Hill road");
  await page.evaluate(() => (window.holdList = true));
  await button("Open in editor · 2. Last ferry", rail).click();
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
  await button("Open in editor · 1. Map and guide", rail).click();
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
  await current("1. Hill road");
  await button("Cancel switch on Screen 1", panel).waitFor();
  for (const name of [
    "Pause scene",
    "All channels",
    /^Door creak/,
    /^Show next/,
  ])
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
    "Cancel switch on Screen 1",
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

async function checkDeletedCopy({
  page,
  open,
  button,
  query,
  now,
  playing,
  panel,
  sent,
}) {
  await open(1280, query);
  await playing();
  await page.evaluate(() => {
    for (const target of [1, 2])
      window.changeVisualSeat(target, { variant: "one-copy" });
    return window.controller.poll();
  });
  await now();
  await button("Save as new scene", panel).click();
  await button(
    "Save copy",
    page.getByRole("dialog", { name: "Save as new scene" }),
  ).click();
  await button("Save another copy", panel).waitFor();
  await page.evaluate(() => {
    const project = window.project;
    window.project = async (request) => {
      const result = await project(request);
      if (request.action === "list")
        result.scenes = result.scenes.filter(
          (s) => s.id !== window.lastSavedScene.id,
        );
      return result;
    };
    window.dispatchEvent(
      new CustomEvent("fixture-change", {
        detail: { scenesChanged: true, sceneFilesOnly: true, elementIds: [] },
      }),
    );
  });
  await button("Save as new scene", panel).waitFor();
  await button("Show next · Last ferry", panel).click();
  const review = page.getByRole("dialog", {
    name: /Private preview for Screen/,
  });
  await review.getByText(/last live copy/).waitFor();
  assert.equal((await sent()).filter((c) => c.action === "show").length, 0);
  await button("Cancel", review).click();
}

async function checkRequiredPreview({
  page,
  open,
  button,
  query,
  panel,
  now,
  playing,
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
  const review = page.getByRole("dialog", {
    name: /Private preview for Screen/,
  });
  await review.getByText("Private preview unavailable").waitFor();
  const show = button("Show on Screen 1 and 2", review);
  await page.waitForTimeout(550);
  assert.ok(
    await show.isDisabled(),
    "An undecodable private handout cannot be sent",
  );
  await button("Cancel", review).click();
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
  await button("Private preview · 2. Last ferry", panel).click();
  await page.waitForFunction(() => !!window.releasePreviewFrame);
  await page.waitForTimeout(550);
  assert.ok(await show.isDisabled(), "All distinct aspect ratios must paint");
  await page.evaluate(() => window.releasePreviewFrame());
  await show.click({ trial: true });
  assert.equal((await sent()).filter((a) => a.action === "show").length, 0);
  await button("Cancel", review).click();
}

async function checkSwitchRecovery({
  page,
  open,
  button,
  query,
  panel,
  rail,
  now,
  playing,
  current,
  sent,
}) {
  await open(1280, query);
  await playing();
  await now();
  const preview = button("Private preview · 2. Last ferry", rail);
  const review = page.getByRole("dialog", {
    name: /Private preview for Screen/,
  });
  const send = button("Show on Screen 1 and 2", review);
  // Native taps on adjacent controls can both report detail=1.
  const { x, y, width, height } = await preview.boundingBox();
  await page.touchscreen.tap(x + width / 2, y + height / 2);
  await review.waitFor();
  await page.touchscreen.tap(x + width / 2, y + height / 2);
  await review.waitFor();
  assert.equal((await sent()).filter((c) => c.action === "show").length, 0);
  await button("Cancel", review).click();
  await review.waitFor({ state: "detached" });
  await page.waitForFunction(
    () => document.activeElement?.title === "Private preview",
  );

  await page.evaluate(() => {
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
  await button("Show next · Last ferry", panel).click();
  await review
    .getByText(/Replacing Screen 1 and 2 removes the last live copy/)
    .waitFor();
  assert.equal(await review.getByText(/last live copy/).count(), 1);
  await review.getByText(/Screen 2 · Countdown 1.*paused/).waitFor();
  await page.evaluate(() => {
    window.changeVisualSeat(1, { countdownSeq: 3 });
    return window.controller.poll();
  });
  await review
    .getByRole("alert")
    .filter({ hasText: /changed/ })
    .waitFor();
  assert.ok(await button("Show without saving", review).isDisabled());
  await button("Cancel", review).click();
  await review.waitFor({ state: "detached" });

  await page.evaluate(() => {
    for (const target of [1, 2])
      window.changeVisualSeat(target, { countdowns: [], countdownSeq: 4 });
    return window.controller.poll();
  });
  await button("Show next · Last ferry", panel).click();
  await button("Save as new scene", review).click();
  const save = page.getByRole("dialog", { name: "Save as new scene" });
  await save.getByLabel("Scene name").fill("Saved at the bridge");
  const saveButton = button("Save copy", save);
  await page.evaluate(() => {
    const project = window.project;
    window.project = async (request) => {
      if (request.action === "save") {
        window.project = project;
        throw Error("Disk unavailable");
      }
      return project(request);
    };
  });
  await saveButton.click();
  await save.getByText("Disk unavailable").waitFor();
  assert.equal((await sent()).filter((c) => c.action === "show").length, 0);

  // After a lost reply, the marker alone cannot prove that a recovered
  // file still holds the confirmed picture. Re-read before any retry.
  await page.evaluate(() => {
    const project = window.project;
    window.savedCopies = 0;
    window.project = async (request) => {
      const reply = await project(request);
      if (request.action === "save") {
        window.savedCopies++;
        if (window.savedCopies === 1) {
          window.lastSavedScene.items = window.lastSavedScene.items.map(
            (item) => ({ ...item, text: "A different caption" }),
          );
          window.lastSavedScene.revision = "another-gm";
        }
        throw Error("Save reply lost " + window.savedCopies);
      }
      return reply;
    };
  });
  await saveButton.click();
  await save.getByText("Save reply lost 1").waitFor();
  await saveButton.click();
  await save.getByText(/earlier copy changed/).waitFor();
  assert.equal(await page.evaluate(() => window.savedCopies), 1);
  assert.equal((await sent()).filter((c) => c.action === "show").length, 0);
  await saveButton.click();
  await save.getByText("Save reply lost 2").waitFor();
  await saveButton.click();
  await save.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => window.savedCopies), 2);
  await send.waitFor();
  const copy = await page.evaluate(() => window.lastSavedScene);
  assert.notEqual(copy.id, "road");
  assert.equal(copy.name, "Saved at the bridge");
  assert.equal((await sent()).filter((c) => c.action === "show").length, 0);
  await send.click();
  await current("2. Last ferry");
  assert.deepEqual(
    (await sent()).map((c) => c.action),
    ["preview", "preview", "preview", "preview", "show"],
  );
  console.log(
    "A private preview cannot double-tap to publish. Clock changes renew consent and a verified save requests fresh approval.",
  );
}
