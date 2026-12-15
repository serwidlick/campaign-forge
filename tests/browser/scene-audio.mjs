import assert from "node:assert/strict";

// Use the real click recording for both entries and observe actual play/end
// events. The second player must stay silent until the first has ended.
async function auditionPlaylist(page, button, mixer, repeat) {
  await page.evaluate(() => {
    const Audio = window.Audio;
    let count = 0;
    window.restoreAudio = () => {
      window.Audio = Audio;
    };
    window.playlistEvents = [];
    window.Audio = function () {
      const player = new Audio();
      const id = ++count;
      for (const event of ["play", "ended"]) {
        player.addEventListener(event, () =>
          window.playlistEvents.push(event + id),
        );
      }
      return player;
    };
  });
  try {
    const play = button("Audition mix · this device", mixer);
    await play.click();
    const expected = ["play1", "ended1", "play2", "ended2"];
    if (repeat) expected.push("play1");
    await page.waitForFunction(
      (n) => window.playlistEvents.length >= n,
      expected.length,
      { timeout: 10_000 },
    );
    assert.deepEqual(
      await page.evaluate(() => window.playlistEvents),
      expected,
    );
    if (repeat) await button("Stop audition · this device", mixer).click();
    await play.waitFor();
  } finally {
    await page.evaluate(() => window.restoreAudio());
  }
}

// Work on two distinct audio tracks, including audio taken from a movie.
// Each drop should make one undoable change, and Escape should make none.
async function checkTrackDrag({ page, button, mixer, inspector }) {
  const originalSize = page.viewportSize();
  await page.setViewportSize({ width: 1400, height: 1050 });
  const undo = button("Undo");
  const river = "river.mp3";
  const coast = "coast.mp4";
  const order = (scope = mixer) =>
    scope
      .getByRole("button", { name: /^Drag / })
      .evaluateAll((handles) => handles.map((el) => el.ariaLabel.slice(5)));
  async function drag(name, to, fraction, cancel = false) {
    const grip = button("Drag " + name, mixer);
    await grip.scrollIntoViewIfNeeded();
    await to.scrollIntoViewIfNeeded();
    const from = await grip.boundingBox();
    const dest = await to.boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    try {
      await page.mouse.move(
        dest.x + dest.width / 2,
        dest.y + dest.height * fraction,
        { steps: 8 },
      );
      if (cancel) await page.keyboard.press("Escape");
    } finally {
      await page.mouse.up();
    }
  }

  await drag(river, button(coast, mixer), 0.8, true);
  assert.deepEqual(await order(), [river, coast]);
  assert.equal(await inspector.getByLabel("Track name").inputValue(), coast);
  await drag(river, button(coast, mixer), 0.8);
  assert.deepEqual(await order(), [coast, river]);
  assert.equal(await inspector.getByLabel("Track name").inputValue(), river);
  await undo.click();
  assert.deepEqual(await order(), [river, coast]);

  await button("Playlist", mixer).click();
  await button("Use audio groups", mixer).click();
  const songs = mixer.getByRole("region", { name: "Playlist group" });
  await drag(coast, button(river, songs), 0.2);
  assert.deepEqual(await order(songs), [coast, river]);
  await undo.click();
  assert.deepEqual(await order(songs), [river, coast]);

  await button("New group", mixer).click();
  const cues = mixer.getByRole("region", { name: "Group 2 group" });
  await cues.getByLabel("Group playback").selectOption("cues");
  await button("Collapse Group 2", cues).click();
  await drag(river, cues.getByLabel("Group name"), 0.5);
  await button(river, cues).waitFor();
  assert.deepEqual(await order(songs), [coast]);
  assert.equal(await inspector.getByLabel("Cue trigger").inputValue(), "");
  await drag(river, button(coast, songs), 0.8);
  assert.deepEqual(await order(songs), [coast, river]);
  assert.deepEqual(await order(cues), []);
  await undo.click();
  assert.deepEqual(await order(cues), [river]);
  await undo.click();
  assert.deepEqual(await order(songs), [river, coast]);

  // Auto-scroll stops at the last group, even though the same scroll panel
  // continues into the recording library and inspector below the mix.
  await page.setViewportSize({ width: 390, height: 650 });
  const grip = button("Drag " + river, mixer);
  await grip.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const from = await grip.boundingBox();
  const bottom = await mixer
    .locator("[data-sort-sticky]")
    .evaluate((header) => header.parentElement.getBoundingClientRect().bottom);
  const x = from.x + from.width / 2;
  await page.mouse.move(x, from.y + from.height / 2);
  await page.mouse.down();
  try {
    await page.mouse.move(x, bottom - 4, { steps: 5 });
    await page.waitForFunction(
      ({ last, edge }) => last.getBoundingClientRect().bottom <= edge + 1,
      { last: await cues.elementHandle(), edge: bottom },
    );
    const last = await cues.boundingBox();
    assert.ok(Math.abs(last.y + last.height - bottom) <= 1);
  } finally {
    await page.mouse.up();
  }
  assert.deepEqual(await order(cues), [river]);
  await page.setViewportSize({ width: 1400, height: 1050 });
  await undo.click();

  // The grip must stay visible after changing groups even if the entire
  // row no longer fits between the sticky scene controls and screen dock.
  await page.setViewportSize({ width: 390, height: 370 });
  await grip.press("ArrowRight");
  assert.deepEqual(await order(cues), [river]);
  assert.ok(
    await grip.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return (
        el === document.activeElement &&
        el.contains(
          document.elementFromPoint(
            rect.x + rect.width / 2,
            rect.y + rect.height / 2,
          ),
        )
      );
    }),
  );
  await grip.press("ArrowLeft");
  assert.deepEqual(await order(songs), [coast, river]);
  await grip.press("ArrowUp");
  assert.deepEqual(await order(songs), [river, coast]);
  await page.setViewportSize({ width: 1400, height: 1050 });
  for (let i = 0; i < 3; i++) await undo.click();

  // Revert the cue mode, new group, conversion and scene-wide playlist.
  for (let i = 0; i < 4; i++) await undo.click();
  await button(coast, mixer).click();
  await page.setViewportSize(originalSize);
  console.log(
    "Audio drag reorders tracks, moves between groups and cancels cleanly",
  );
}

// Try a playlist in a draft with two music tracks and leave it unchanged.
async function checkPlaylist({ page, button, mixer, inspector }) {
  const together = button("Together", mixer);
  const playlist = button("Playlist", mixer);
  const repeat = mixer.getByRole("checkbox", { name: "Repeat playlist" });
  const loop = inspector.getByRole("checkbox", { name: "Loop", exact: true });
  const carry = inspector.getByRole("checkbox", {
    name: "Continue matching music",
  });
  const start = inspector.getByLabel("Track start");
  const undo = button("Undo");
  const order = () =>
    mixer
      .getByRole("group", { name: /^Playlist position/ })
      .evaluateAll((rows) => rows.map((row) => row.ariaLabel));
  const original = [
    "Playlist position 1 of 2 · river.mp3",
    "Playlist position 2 of 2 · coast.mp4",
  ];
  assert.equal(await together.getAttribute("aria-pressed"), "true");
  assert.equal(await repeat.count(), 0);
  assert.ok(await loop.isChecked());
  await playlist.click();
  assert.deepEqual(await order(), original);
  assert.equal(await loop.count(), 0);
  assert.equal(await carry.count(), 0);
  assert.equal(await start.locator(":checked").innerText(), "In playlist");
  assert.ok(await button("Move river.mp3 up", mixer).isDisabled());
  assert.ok(await button("Move coast.mp4 down", mixer).isDisabled());
  await auditionPlaylist(page, button, mixer, false);
  await repeat.check();
  await auditionPlaylist(page, button, mixer, true);
  await button("Move coast.mp4 up", mixer).click();
  assert.deepEqual(await order(), [
    "Playlist position 1 of 2 · coast.mp4",
    "Playlist position 2 of 2 · river.mp3",
  ]);
  assert.equal(
    await inspector.getByLabel("Track name").inputValue(),
    "coast.mp4",
  );
  await page.setViewportSize({ width: 390, height: 820 });
  assert.ok(await mixer.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await page.setViewportSize({ width: 1280, height: 820 });
  await undo.click();
  assert.deepEqual(await order(), original);
  assert.ok(await repeat.isChecked());
  await button("Mute river.mp3", mixer).click();
  await mixer.getByText(/Muted, time reserved/).waitFor();
  assert.deepEqual(await order(), original);
  await undo.click();
  await start.selectOption("manual");
  assert.deepEqual(await order(), ["Playlist position 1 of 1 · river.mp3"]);
  assert.ok(await loop.isChecked());
  await undo.click();
  await together.click();
  assert.deepEqual(await order(), []);
  assert.ok(await loop.isChecked());
  assert.ok(await carry.isVisible());
  await undo.click();
  assert.ok(await repeat.isChecked());
  await undo.click();
  assert.ok(!(await repeat.isChecked()));
  await undo.click();
  assert.equal(await together.getAttribute("aria-pressed"), "true");
}

async function checkLongMix({ page, button, mixer, library }) {
  await page.setViewportSize({ width: 1280, height: 640 });
  const dock = page.getByRole("region", { name: "On screen" });
  const before = await dock.boundingBox();
  const add = button(/river\.mp3/, library);
  for (let i = 0; i < 8; i++) await add.click();
  await button(/coast\.mp4/, library).click();
  const row = button("coast.mp4", mixer);
  const bounds = await row.boundingBox();
  assert.equal(await row.getAttribute("aria-pressed"), "true");
  assert.ok(bounds.y + bounds.height <= before.y);
  assert.deepEqual(await dock.boundingBox(), before);

  // Repeated taps should keep hitting the same recording in the stacked layout.
  await page.setViewportSize({ width: 390, height: 820 });
  await button("Tracks", mixer).click();
  const position = await add.boundingBox();
  await add.click();
  assert.ok(Math.abs((await add.boundingBox()).y - position.y) < 1);
  await page.setViewportSize({ width: 1280, height: 820 });
  for (let i = 0; i < 10; i++) await button("Undo").click();
  assert.ok(await button("Save scene").isDisabled());
}

// Convert an existing mix and exercise simultaneous, independently authored
// groups. Undo all edits so the saved legacy scene remains the next fixture.
async function checkAudioGroups({ page, button, mixer, inspector, library }) {
  const group = (name) =>
    mixer.getByRole("region", { name: name + " group", exact: true });
  const loop = inspector.getByRole("checkbox", { name: "Loop", exact: true });
  const target = library.getByLabel("Add to group");
  await button("Use audio groups", mixer).click();
  const songs = group("Together");
  assert.ok(await loop.isChecked());
  await songs.getByLabel("Group playback").selectOption("playlist");
  await songs.getByLabel("Repeat playlist").check();
  const carry = songs.getByLabel("Continue on Show");
  assert.ok(!(await carry.isChecked()));
  await carry.check();
  await songs.getByLabel("Shuffle").check();
  assert.equal(await carry.count(), 0);
  await songs.getByLabel("Shuffle").uncheck();
  assert.ok(!(await carry.isChecked()));
  await songs.getByLabel("Shuffle").check();
  assert.equal(await loop.count(), 0);
  await button(/coast\.mp4/, library).click();
  await button("Move coast.mp4 up", songs).click();
  await songs
    .getByRole("group", { name: /Playlist position 1 of 2 · coast/ })
    .waitFor();

  await button("New group", mixer).click();
  await group("Group 2").getByLabel("Group name").fill("Rain and fire");
  const ambience = group("Rain and fire");
  assert.equal(await target.locator(":checked").innerText(), "Rain and fire");
  await library.getByLabel("Add as").selectOption("effect");
  await button(/river\.mp3/, library).click();
  assert.ok(await loop.isChecked());
  const gap = inspector.getByLabel("Pause between loops");
  const loopStart = inspector.getByLabel("Loop from in seconds");
  await loopStart.fill("0.1");
  await gap.check();
  assert.equal(await loopStart.count(), 0);
  const min = inspector.getByLabel("Min pause in seconds");
  const max = inspector.getByLabel("Max pause in seconds");
  assert.equal(await min.inputValue(), "5");
  assert.equal(await max.inputValue(), "15");
  await min.fill("16");
  assert.equal(await min.getAttribute("aria-invalid"), "true");
  await max.fill("3600");
  assert.equal(await min.inputValue(), "5");
  await min.fill("60");
  await max.fill("59");
  assert.equal(await max.getAttribute("aria-invalid"), "true");
  await max.blur();
  assert.equal(await max.inputValue(), "3600");
  await loop.uncheck();
  assert.equal(await gap.count(), 0);
  await loop.check();
  assert.ok(!(await gap.isChecked()));
  assert.equal(await loopStart.inputValue(), "0");
  await ambience.getByLabel("Group level · Rain and fire percent").fill("36");
  assert.equal(
    await ambience.getByRole("slider", { name: /Group level/ }).inputValue(),
    "36",
  );
  await button("Collapse Rain and fire", mixer).click();
  assert.equal(await button("river.mp3", ambience).count(), 0);

  await button("New group", mixer).click();
  const cueName = "The keeper's warning ".repeat(7).trim();
  await group("Group 3").getByLabel("Group name").fill(cueName);
  const cues = group(cueName);
  await cues.getByLabel("Group playback").selectOption("cues");
  await cues.getByLabel("Lower music during cues").check();
  assert.equal(await library.getByLabel("Add as").inputValue(), "dialogue");
  await button(/coast\.mp4/, library).click();
  const trigger = inspector.getByLabel("Cue trigger");
  assert.equal(await trigger.inputValue(), "");
  assert.ok(await trigger.locator('option[value="turn"]').isDisabled());
  await trigger.selectOption("show");
  await inspector.getByText(/Plays once on Show/).waitFor();
  await inspector.getByLabel("When triggered again").selectOption("overlap");
  assert.equal(await loop.count(), 0);
  const remove = button("Delete group " + cueName, mixer);
  assert.ok(await remove.isDisabled());
  for (const width of [897, 390]) {
    await page.setViewportSize({ width, height: 820 });
    for (const panel of [mixer, library, inspector, cues, songs]) {
      assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth));
    }
  }
  await page.setViewportSize({ width: 1280, height: 820 });
  await inspector
    .getByLabel("Move to group")
    .selectOption({ label: "Rain and fire" });
  await button("coast.mp4", ambience).waitFor();
  await remove.click();
  assert.equal(await cues.count(), 0);
  assert.ok(await songs.getByLabel("Shuffle").isChecked());
  const save = button("Save scene");
  for (let n = 0; n < 48 && (await save.isEnabled()); n++)
    await button("Undo").click();
  assert.ok(await save.isDisabled());
  await button("Use audio groups", mixer).waitFor();
  console.log(
    "Audio groups preserve playlist order, automatic effects, manual dialogue and compact controls",
  );
}

// Start with a saved scene containing one music channel and two ready copies.
export async function checkPrivateMix({ page, button }) {
  const mixer = page.getByRole("tabpanel", { name: "Audio" });
  const inspector = mixer.getByLabel("Track inspector");
  const listen = (name) =>
    button("Audition track · " + name + " · this device", mixer);
  const stop = button("Stop audition · this device", mixer);
  const volume = mixer.getByRole("slider", { name: "Scene volume" });
  await button("Mute river.mp3", mixer).click();
  assert.ok(await volume.isEnabled());
  await button("Undo").click();
  const library = mixer.getByRole("region", { name: "Available tracks" });
  await checkAudioGroups({ page, button, mixer, inspector, library });
  await checkLongMix({ page, button, mixer, library });
  await button(/coast\.mp4/, library).click();
  assert.ok(await library.isVisible());
  await checkTrackDrag({ page, button, mixer, inspector });
  await checkPlaylist({ page, button, mixer, inspector });
  await inspector.getByLabel("Track start").selectOption("manual");
  // Two music tracks should only add their individual controls, including
  // inside collapsed sections where a group level used to appear.
  assert.deepEqual(
    await mixer
      .locator('input[type="range"][min="0"]')
      .evaluateAll((sliders) => sliders.map((el) => el.ariaLabel)),
    ["Scene volume", "Level · river.mp3", "Level · coast.mp4"],
  );
  await listen("river.mp3").click();
  await stop.waitFor();
  assert.equal(
    await inspector.getByLabel("Track name").inputValue(),
    "coast.mp4",
  );
  await listen("coast.mp4").click();
  await listen("river.mp3").waitFor();
  await button("Stop audition · coast.mp4 · this device", mixer).waitFor();

  // Editing levels must leave the audition running. Its stop control and
  // scene volume remain reachable while the settings are scrolled into view.
  await page.setViewportSize({ width: 390, height: 620 });
  const percent = mixer.getByRole("spinbutton", {
    name: "Scene volume percent",
  });
  await percent.fill("65");
  assert.equal(await volume.inputValue(), "65");
  await percent.fill("105");
  assert.equal(await percent.getAttribute("aria-invalid"), "true");
  await percent.press("Escape");
  assert.equal(await percent.inputValue(), "65");
  await button("Inspector").click();
  await inspector.getByLabel("Track name").scrollIntoViewIfNeeded();
  const inView = (node) =>
    node.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return el.contains(
        document.elementFromPoint(
          rect.x + rect.width / 2,
          rect.y + rect.height / 2,
        ),
      );
    });
  assert.ok(await inView(stop));
  assert.ok(await inView(volume));
  await stop.click();
  await button("Audition mix · this device", mixer).waitFor();
  await button("Undo").click();
  assert.equal(await volume.inputValue(), "100");
  await listen("river.mp3").click();
  await stop.waitFor();
  await button("Mute river.mp3", mixer).click();
  await button("Audition mix · this device", mixer).waitFor();
  assert.ok(await listen("river.mp3").isDisabled());

  // Restore the saved mix before the next fixture exercise.
  await page.setViewportSize({ width: 1280, height: 820 });
  await button("Undo").click();
  await button("Undo").click();
  await button("Undo").click();
  assert.ok(await button("Save scene").isDisabled());
  assert.equal(await listen("coast.mp4").count(), 0);
  console.log(
    "Playlist setup, track order, private playback, draft levels and compact controls",
  );
}
