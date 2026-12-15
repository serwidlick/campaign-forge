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
  await checkLongMix({ page, button, mixer, library });
  await button(/coast\.mp4/, library).click();
  assert.ok(await library.isVisible());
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
