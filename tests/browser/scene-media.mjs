import assert from "node:assert/strict";

async function checkYouTubeImport({ page, open, button }) {
  await open(390, "media");
  await button("Library").click();
  await button("Media · 1").click();
  const dialog = page.getByRole("dialog", { name: "Media" });
  const youtube = button("Import from YouTube", dialog);
  const url = dialog.getByLabel("YouTube URL");
  const mode = dialog.getByLabel("Import as");
  const quality = dialog.getByLabel("Maximum quality");
  const consent = dialog.getByRole("checkbox", {
    name: /permission for automated access/,
  });
  const submit = button("Import", dialog);
  const cancel = button("Cancel import", dialog);
  const progress = dialog.getByLabel("File progress");
  const requests = () => page.evaluate(() => window.youtubeRequests);
  const download = async (result) => {
    await page.evaluate((file) => {
      window.youtubeFile = file;
    }, result);
    await submit.click();
  };

  await youtube.click();
  await url.waitFor();
  assert.ok(
    await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
  );
  assert.equal(await mode.inputValue(), "video");
  assert.equal(await quality.inputValue(), "720");
  await url.fill("missing video URL");
  await consent.check();
  await submit.click();
  assert.ok(await url.evaluate((input) => input.validity.typeMismatch));
  assert.deepEqual(await requests(), []);
  await url.fill("https://www.youtube.com/watch?v=AAAAAAAAAAA");
  assert.ok(await submit.isDisabled());
  await consent.check();
  await url.fill("https://youtu.be/BBBBBBBBBBB");
  assert.ok(!(await consent.isChecked()));
  await mode.selectOption("audio");
  assert.equal(await quality.count(), 0);
  await consent.check();
  assert.deepEqual(await requests(), []);
  await download("clip.mp3");
  await dialog.getByLabel("Preview clip.mp3").waitFor();
  assert.deepEqual(await requests(), [
    {
      url: "https://youtu.be/BBBBBBBBBBB",
      mode: "audio",
      quality: 720,
      authorised: true,
    },
  ]);
  assert.match(
    await dialog.getByLabel("Media file").locator(":checked").innerText(),
    /Private/,
  );

  await youtube.click();
  await url.fill("https://www.youtube.com/watch?v=CCCCCCCCCCC");
  await mode.selectOption("silent");
  await quality.selectOption("1080");
  await consent.check();

  // Cancel reaches the host before the async import registers the job.
  await download("delayed.mp4");
  await dialog.getByText("Connecting to YouTube…").waitFor();
  assert.equal(await progress.getAttribute("value"), null);
  await cancel.click();
  await dialog.getByText("Cancelling import…").waitFor();
  await page.evaluate(() => window.registerImport());
  await dialog.getByText("Import cancelled").waitFor();
  assert.equal(await page.evaluate(() => window.clips.length), 2);

  await download("slow.mp4");
  await dialog.getByText("Downloading…").waitFor();
  assert.ok(await submit.isDisabled());
  assert.equal(await progress.getAttribute("value"), null);
  await page.evaluate(() => window.importProgress(45));
  await dialog.locator('progress[value="45"]').waitFor();
  await page.evaluate(() => window.importProgress(80));
  await dialog.getByText("Converting…").waitFor();
  assert.equal(await progress.getAttribute("value"), null);
  await page.evaluate(() => window.importProgress(82));
  await dialog.locator('progress[value="82"]').waitFor();
  await cancel.click();
  await dialog.getByText("Import cancelled").waitFor();
  assert.deepEqual((await requests()).at(-1), {
    url: "https://www.youtube.com/watch?v=CCCCCCCCCCC",
    mode: "silent",
    quality: 1080,
    authorised: true,
  });
  await download("broken.mp4");
  await dialog
    .getByRole("alert")
    .filter({ hasText: "Unsupported codec" })
    .waitFor();
  assert.equal(await quality.inputValue(), "1080");
  await mode.selectOption("video");
  await download("lake.mp4");
  await dialog.getByLabel("Preview lake.mp4").waitFor();
  assert.equal((await requests()).at(-1).mode, "video");
  await youtube.click();
  await url.fill("https://youtu.be/CCCCCCCCCCC");
  await consent.check();
  await download("lake.mp4");
  await dialog.getByText("1 duplicate reused").waitFor();

  // A late cancellation cannot undo an already committed library entry.
  await youtube.click();
  await url.fill("https://youtu.be/DDDDDDDDDDD");
  await consent.check();
  await download("committed.mp4");
  await dialog.getByText("Saving to Media…").waitFor();
  await cancel.click();
  await page.evaluate(() => window.finishImport());
  await dialog.getByText("1 imported", { exact: true }).waitFor();
  await dialog.getByLabel("Preview committed.mp4").waitFor();
  await youtube.click();
  await button("Back to files", dialog).click();
  await button("Import files", dialog).waitFor();
  await button("Close", dialog).click();
  console.log(
    "Desktop YouTube import requires permission and supports mode, quality, progress, cancellation, retry and duplicate reuse",
  );
}

async function checkPreparationStage(page, dialog, percent, label) {
  await page.evaluate((n) => window.preparationProgress(n), percent);
  await dialog.getByText(label, { exact: true }).waitFor();
}

async function checkWholeVideo({ page, open, button }) {
  await open(1280, "media");
  const dialog = page.getByRole("dialog", { name: "Media" });
  const fast = dialog.getByRole("checkbox", { name: "Use fast preparation" });
  const prepare = button("Prepare for scenes", dialog);
  const another = dialog.getByText("Prepare another copy", { exact: true });
  const existing = button("Preview existing copy", dialog);
  await button("Media · 1").click();
  await page.evaluate(() => {
    window.pickedFiles.push("full.mp4");
    window.holdPreparation = true;
  });
  await button("Import files", dialog).click();
  await fast.waitFor();
  assert.ok(await fast.isChecked());
  await dialog.getByText(/embedded information/).waitFor();
  await prepare.click();
  await dialog.getByText("Checking original…").waitFor();
  await checkPreparationStage(page, dialog, 10, "Preparing video and audio…");
  await checkPreparationStage(page, dialog, 30, "Preparing video and audio…");
  await checkPreparationStage(page, dialog, 97, "Creating poster…");
  await page.evaluate(() => window.finishPreparation());
  await dialog.getByText(/Copied video and audio/).waitFor();
  const fastId = await page.evaluate(
    () => window.clips.find((c) => c.id === "full").cuts[0].id,
  );
  await another.click();
  await existing.waitFor();
  await fast.uncheck();
  assert.equal(await existing.count(), 0);
  await prepare.click();
  await dialog.getByText("Checking original…").waitFor();
  await checkPreparationStage(page, dialog, 30, "Encoding video…");
  await button("Cancel preparation", dialog).click();
  await dialog.getByText("Preparation cancelled").waitFor();
  if (!(await fast.isVisible())) await another.click();
  assert.equal(await fast.isChecked(), false);
  await page.evaluate(() => (window.holdPreparation = false));
  await prepare.click();
  const copies = dialog.getByLabel("Playback copy");
  await copies.waitFor();
  const convertedId = await copies.inputValue();
  assert.notEqual(convertedId, fastId);
  assert.match(
    await copies.locator(":checked").innerText(),
    /Converted video and audio/,
  );
  await another.click();
  await copies.selectOption(fastId);
  await existing.click();
  await dialog.getByLabel("Preview prepared video").waitFor();
  assert.equal(await copies.inputValue(), convertedId);
  assert.deepEqual(
    await page.evaluate(() => window.preparations.map((r) => r.allowRemux)),
    [true, false, false],
  );
  await button("Close", dialog).click();

  // This receiver supports Baseline only. The selected High copy cannot
  // use the single-screen shortcut, but its still frame remains available.
  await button("New scene").click();
  const create = page.getByRole("dialog", { name: "New scene" });
  await create.getByPlaceholder("The Lantern Inn").fill("Full movie");
  await button("Video", create).click();
  await create.getByLabel("Scene video").selectOption(fastId);
  await button("Prepare scene", create).click();
  await page.getByLabel("Poster for full.mp4").waitFor();
  await button("Preview for Screen 1").click();
  const routing = page.getByRole("dialog", { name: "Playback destinations" });
  await routing.getByText(/Use fast preparation/).waitFor();
  assert.ok(await button("Review preview", routing).isDisabled());
  await routing.getByText(/First frame only/).click();
  assert.ok(await button("Review preview", routing).isEnabled());
  await button("Cancel", routing).click();
  console.log(
    "Whole-video fast preparation, opt-out, verified reuse and stream-specific screen support",
  );
}

async function checkMediaRefresh({ page, open, button }) {
  await open(1280, "media");
  const dialog = page.getByRole("dialog", { name: "Media" });
  await button("Media · 1").click();
  await page.evaluate(() => {
    window.pickedFiles.push("river.mp3");
    window.holdPreparation = true;
  });
  await button("Import files", dialog).click();
  assert.equal(await dialog.getByLabel("Use fast preparation").count(), 0);
  await button("Prepare for scenes", dialog).click();
  await dialog.getByText("Checking original…").waitFor();
  assert.ok(
    await page.evaluate(() => !("allowRemux" in window.preparations[0])),
  );
  await dialog.getByText(/\d+:\d\d elapsed/).waitFor();
  await checkPreparationStage(page, dialog, 35, "Encoding audio…");
  await checkPreparationStage(page, dialog, 95, "Checking audio…");
  await checkPreparationStage(page, dialog, 98, "Verifying original…");
  await checkPreparationStage(page, dialog, 99, "Saving playback copy…");
  await page.evaluate(() => {
    window.holdPreparation = false;
    window.finishPreparation();
  });
  const previewCopy = button("Preview copy", dialog);
  await previewCopy.waitFor();
  await dialog.getByText(/Prepared in \d+:\d\d/).waitFor();
  const previous = await page.evaluate(
    () => window.clips.find((c) => c.id === "river").cuts[0].id,
  );
  const review = dialog.getByLabel("Preview prepared audio");
  assert.equal(await review.count(), 0);
  await previewCopy.click();
  // A GM can spend any amount of time reading the controls after preload.
  // Metadata must be measured before Play and startup only after that click.
  await page.waitForFunction(
    () =>
      performance.getEntriesByName("Playback preview metadata · audio").length,
  );
  const timings = await review.evaluate(async (el) => {
    const starts = () =>
      performance.getEntriesByName("Playback preview start · audio");
    const metadata = performance.getEntriesByName(
      "Playback preview metadata · audio",
    )[0];
    const before = starts().length;
    el.muted = true;
    const clicked = performance.now();
    await el.play();
    const entry = starts()[0];
    // Playing can fire again after a seek or a cancelled attempt.
    el.dispatchEvent(new Event("playing"));
    el.dispatchEvent(new Event("play"));
    el.dispatchEvent(new Event("pause"));
    el.dispatchEvent(new Event("playing"));
    return {
      stages: performance.getEntriesByName("Playback preparation")[0]?.detail,
      before,
      clicked,
      metadata: metadata.toJSON(),
      startup: entry?.toJSON(),
      unchanged: starts().length === 1 && starts()[0] === entry,
    };
  });
  assert.deepEqual(Object.keys(timings.stages), [
    "Checking original",
    "Encoding audio",
    "Checking audio",
    "Verifying original",
    "Saving playback copy",
  ]);
  assert.ok(Object.values(timings.stages).every((ms) => ms >= 0));
  assert.equal(timings.before, 0);
  assert.ok(timings.metadata.duration >= 0);
  assert.ok(
    timings.metadata.startTime + timings.metadata.duration <= timings.clicked,
  );
  assert.ok(timings.startup.startTime >= timings.clicked);
  assert.ok(timings.startup.duration >= 0);
  assert.ok(timings.unchanged);
  await button("Hide preview", dialog).click();
  const another = dialog.getByText("Prepare another copy", { exact: true });
  const trim = dialog.locator("summary").filter({ hasText: "Trim audio" });
  await another.click();
  if (!(await dialog.getByLabel("Start in seconds").isVisible()))
    await trim.click();
  await dialog.getByLabel("Start in seconds").fill("0.1");
  await page.evaluate(() => (window.holdList = true));
  await button("Prepare for scenes", dialog).click();
  await page.waitForFunction(() => !!window.finishList);
  // While the fresh library is delayed the old copy must not be offered.
  await button("Refresh media", dialog).waitFor();
  assert.equal(await previewCopy.count(), 0);
  await page.evaluate(() => {
    // An edited record may still have intact files. Its stale approval
    // must not hide a valid match later in the list.
    const cuts = window.clips.find((c) => c.id === "river").cuts;
    cuts.unshift({
      ...cuts[0],
      id: crypto.randomUUID(),
      revision: crypto.randomUUID(),
      status: "settingsChanged",
      previousApproval: true,
      approved: false,
    });
    window.finishList();
  });
  await previewCopy.waitFor();
  const copies = dialog.getByLabel("Playback copy");
  assert.notEqual(await copies.inputValue(), previous);
  assert.match(await copies.locator(":checked").innerText(), /Ready/);
  // An exact match opens the original prepared copy without encoding again.
  await another.click();
  if (!(await dialog.getByLabel("Start in seconds").isVisible()))
    await trim.click();
  await dialog.getByLabel("Start in seconds").fill("0");
  const existing = button("Preview existing copy", dialog);
  await existing.click();
  await review.waitFor();
  assert.equal(await copies.inputValue(), previous);
  assert.equal(await copies.locator("option").count(), 3);
  assert.equal(
    await page.evaluate(
      () => performance.getEntriesByName("Playback preparation").length,
    ),
    1,
  );
  await button("Close", dialog).click();

  // Revoking the automatically selected take must not switch to a different
  // ready copy or leave an Add button for the wrong take.
  await page.getByRole("tab", { name: "Audio", exact: true }).click();
  await button("Add track").click();
  const picker = page.getByRole("dialog", { name: "Add audio track" });
  await button("Open Media", picker).click();
  await dialog.getByLabel("Media file").selectOption("river");
  const pinned = await copies.inputValue();
  await dialog.getByText("Manage copy").click();
  await button("Revoke screen access", dialog).click();
  await button("Enable for scenes", dialog).waitFor();
  assert.equal(await copies.inputValue(), pinned);
  assert.equal(await button("Add music", dialog).count(), 0);
  // Reopening a revoked take must not restore scene access.
  await another.click();
  await existing.click();
  await review.waitFor();
  assert.equal(await copies.inputValue(), pinned);
  assert.ok(await button("Enable for scenes", dialog).isVisible());
  assert.equal(await button("Add music", dialog).count(), 0);
  await button("Close", dialog).click();
  await button("Close", picker).click();
  await page.getByRole("tab", { name: "Scene", exact: true }).click();

  await page.evaluate((id) => {
    const river = window.clips.find((clip) => clip.id === "river");
    river.cuts.find((cut) => cut.id === id).status = "settingsChanged";
  }, pinned);
  await button("Refresh scenes").click();
  await button("Media · 2").click();
  await dialog.getByLabel("Media file").selectOption("river");
  await copies.selectOption(pinned);
  await dialog.getByText(/saved settings no longer match/).waitFor();
  assert.equal(await button("Enable for scenes", dialog).count(), 0);
  await button("Close", dialog).click();

  // A background job finishing during scene navigation must not invalidate
  // the destination read or consume a discard without opening the new scene.
  await button("Media · 2").click();
  await page.evaluate(() => window.pickedFiles.push("three-hours.mp4"));
  await button("Import files", dialog).click();
  await button("Run in background", dialog).click();
  const title = page.getByLabel("Scene name · GM only");
  await title.fill("Unsaved draft");
  await button("Run session").click();
  await button("Importing · 20%").waitFor();
  await button(/Next · Last ferry/).click();
  await page.evaluate(() => {
    window.finishList = undefined;
    window.holdList = true;
  });
  await button("Discard", page.getByRole("dialog")).click();
  await page.waitForFunction(() => !!window.finishList);
  await page.evaluate(() => window.finishImport());
  await page.getByText("Media · 1 imported", { exact: true }).waitFor();
  await page.evaluate(() => window.finishList());
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="Scene name · GM only"]').value ===
      "Last ferry",
  );
  await button("Media · 1 imported").click();
  await dialog.getByLabel("Preview three-hours.mp4").waitFor();
  await button("Close", dialog).click();
  console.log(
    "Delayed media refresh protects copy selection and scene navigation",
  );
}

async function checkBackgroundMedia({ page, open, button }) {
  await open(1280, "media");
  await button("Media · 1").click();
  const dialog = page.getByRole("dialog", { name: "Media" });
  const title = page.getByLabel("Scene name · GM only");
  await page.evaluate(() => window.pickedFiles.push("three-hours.mp4"));
  await button("Import files", dialog).click();
  await button("Run in background", dialog).click();
  await title.fill("Editing while importing");
  await button("Importing · 20%").waitFor();
  await page.evaluate(() => window.importProgress(70));
  await button("Importing · 70%").click();
  await dialog.getByText("1 of 1 · three-hours.mp4").waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.evaluate(() => window.finishImport());
  await button("Media · 1 imported").click();
  await dialog.getByLabel("Preview three-hours.mp4").waitFor();
  await dialog
    .locator("summary")
    .filter({ hasText: "Trim & soundtrack" })
    .click();
  assert.equal(await dialog.getByLabel("End in seconds").inputValue(), "10800");
  assert.deepEqual(await page.evaluate(() => window.imports), [
    "three-hours.mp4",
  ]);
  await dialog.getByLabel("Start in seconds").fill("900");
  const endTime = dialog.getByLabel("End in seconds");
  await endTime.fill("");
  await endTime.pressSequentially("10800");
  assert.ok(await endTime.isVisible());
  assert.equal(await endTime.inputValue(), "10800");
  await dialog.getByLabel("Soundtrack").selectOption("1");
  assert.equal(await dialog.getByLabel("Use fast preparation").count(), 0);
  await button("Prepare for scenes", dialog).click();
  await dialog.getByText("Checking original…").waitFor();
  assert.ok(
    await page.evaluate(() => !("allowRemux" in window.preparations[0])),
  );
  await checkPreparationStage(page, dialog, 10, "Encoding audio…");
  await checkPreparationStage(page, dialog, 26, "Checking audio…");
  await checkPreparationStage(page, dialog, 30, "Encoding video…");
  await button("Close", dialog).click();
  assert.equal(await title.inputValue(), "Editing while importing");
  await button("Preparing · 30%").click();
  await checkPreparationStage(page, dialog, 95, "Checking video…");
  await button("Cancel preparation", dialog).click();
  await dialog.getByText("Preparation cancelled").waitFor();
  assert.equal(await dialog.getByLabel("Playback copy").count(), 0);
  assert.equal(
    await dialog.getByLabel("Media file").inputValue(),
    "three-hours",
  );
  assert.equal(await dialog.getByLabel("Start in seconds").inputValue(), "900");
  assert.equal(await dialog.getByLabel("Soundtrack").inputValue(), "1");
  await dialog.getByLabel("Soundtrack").selectOption("-1");
  await button("Prepare for scenes", dialog).click();
  await dialog.getByText("Checking original…").waitFor();
  await checkPreparationStage(page, dialog, 10, "Encoding video…");
  await checkPreparationStage(page, dialog, 97, "Creating poster…");
  await checkPreparationStage(page, dialog, 98, "Verifying original…");
  await checkPreparationStage(page, dialog, 99, "Saving playback copy…");
  await button("Run in background", dialog).click();
  await title.fill("Editing during preparation");
  await page.evaluate(() => window.finishPreparation());
  await button("Media · Copy ready").click();
  await button("Preview copy", dialog).waitFor();
  assert.match(
    await dialog.getByLabel("Media file").locator(":checked").innerText(),
    /Ready for scenes/,
  );
  assert.equal(await dialog.locator("video").count(), 1);
  await dialog.getByText("Prepare another copy", { exact: true }).click();
  const existing = button("Preview existing copy", dialog);
  await existing.click();
  await dialog.getByLabel("Preview prepared video").waitFor();
  assert.equal(await dialog.getByLabel("Playback copy").count(), 0);
  await button("Hide preview", dialog).click();
  if (!(await dialog.getByLabel("Soundtrack").isVisible()))
    await dialog
      .locator("summary")
      .filter({ hasText: "Trim & soundtrack" })
      .click();
  await dialog.getByLabel("Soundtrack").selectOption("1");
  assert.equal(await existing.count(), 0);
  await dialog.getByLabel("Soundtrack").selectOption("-1");
  await existing.waitFor();
  await page.evaluate(() => {
    window.clips.find((c) => c.id === "three-hours").cuts[0].status = "changed";
    window.dispatchEvent(new Event("focus"));
  });
  await dialog.getByText(/The original or playback copy changed/).waitFor();
  assert.equal(await existing.count(), 0);
  assert.ok(await button("Prepare for scenes", dialog).isEnabled());
  await button("Close", dialog).click();
  assert.equal(await title.inputValue(), "Editing during preparation");

  // Leave Scenes entirely. The campaign status must reopen the same job,
  // including its YouTube stage, even though the original form is gone.
  await open(1280, "media");
  await button("Media · 1").click();
  await button("Import from YouTube", dialog).click();
  await dialog.getByLabel("YouTube URL").fill("https://youtu.be/AAAAAAAAAAA");
  await dialog
    .getByRole("checkbox", { name: /permission for automated access/ })
    .check();
  await page.evaluate(() => {
    window.youtubeFile = "slow.mp4";
  });
  await button("Import", dialog).click();
  await dialog.getByText("Downloading…").waitFor();
  await button("Run in background", dialog).click();
  await page.evaluate(() => window.showCampaign());
  await title.waitFor({ state: "detached" });
  await page.evaluate(() => window.importProgress(85));
  await button("Importing · 85%").click();
  await dialog.getByText("Converting…").waitFor();
  await button("Close", dialog).click();
  page.once("dialog", (prompt) => prompt.dismiss());
  assert.equal(await page.evaluate(() => window.closeWithMedia()), false);
  await button("Importing · 85%").waitFor();
  page.once("dialog", (prompt) => prompt.accept());
  await page.evaluate(() => {
    window.delayCancel = true;
    window.closing = window.closeWithMedia();
  });
  await button("Cancelling…").waitFor();
  await title.fill("New edit while stopping");
  await page.evaluate(() => window.finishCancel());
  const unsaved = page.getByRole("dialog", { name: "Unsaved scene" });
  await button("Stay", unsaved).click();
  assert.equal(await page.evaluate(() => window.closing), false);
  assert.equal(await title.inputValue(), "New edit while stopping");
  await button("Media · Import cancelled").click();
  await dialog.getByText("Import cancelled").waitFor();
  assert.equal(await page.evaluate(() => window.youtubeRequests.length), 1);
  await button("Close", dialog).click();
  console.log(
    "Long imports and playback jobs survive dismissal, allow editing and support cancel, retry and automatic readiness",
  );
}

async function checkAudioWorkspace({ page, button }) {
  const scene = page.getByRole("tab", { name: "Scene", exact: true });
  const audio = page.getByRole("tab", { name: "Audio", exact: true });
  const mixer = page.getByRole("tabpanel", { name: "Audio" });
  const canvas = page.locator("[data-scene-canvas]");
  const caption = page.getByLabel("Visible text");
  const start = page.getByLabel("Track start");
  const save = button("Save scene");
  const output = page.getByRole("region", { name: "On screen" });

  assert.equal(await scene.getAttribute("aria-selected"), "true");
  assert.equal(await button("Interact").count(), 0);
  await button("GM notes · private").click();
  await page.getByLabel("Private GM notes").fill("Keep the tide secret");
  await button("GM notes · private").click();
  assert.equal(await button("Add track").count(), 0);
  await caption.fill("Road at dusk");
  const width = page.getByLabel("Width %", { exact: true });
  await width.fill("200");
  await button("Undo").click();
  assert.equal(await width.getAttribute("aria-invalid"), "true");
  assert.ok(await audio.isDisabled());
  assert.ok(await save.isDisabled());
  await width.press("Escape");
  await button("Redo").click();
  const layout = await canvas.boundingBox();
  const dock = await output.boundingBox();
  await scene.press("ArrowRight");
  await audio.and(page.locator(":focus")).waitFor();
  assert.equal(await audio.getAttribute("aria-selected"), "true");
  assert.equal(await canvas.isVisible(), false);
  assert.equal(await caption.isVisible(), false);
  assert.equal(await button("Add item").count(), 0);
  assert.deepEqual(await output.boundingBox(), dock);
  await button("Add track", mixer).click();
  await button(/river\.mp3/).click();
  await start.selectOption("manual");

  // Both workspaces edit one draft, but selecting a channel must not clear
  // the selected visual layer or publish either edit.
  await audio.press("ArrowLeft");
  await caption.waitFor();
  assert.equal(await caption.inputValue(), "Road at dusk");
  assert.deepEqual(await canvas.boundingBox(), layout);
  assert.deepEqual(await output.boundingBox(), dock);
  assert.ok(await save.isEnabled());
  await button("Undo").click();
  await audio.click();
  assert.equal(await start.inputValue(), "show");
  await button("Redo").click();
  assert.equal(await start.inputValue(), "manual");
  await button("Undo").click();
  assert.equal(await start.inputValue(), "show");

  // Settings must remain accessible as the sidebars collapse.
  for (const width of [897, 390]) {
    await page.setViewportSize({ width, height: 820 });
    await button("Mute river.mp3", mixer).click();
    await button("Unmute river.mp3", mixer).click();
    await start.waitFor();
    assert.ok(await mixer.evaluate((el) => el.scrollWidth <= el.clientWidth));
    assert.ok(await save.isVisible());
    await button("Preview for Screen 1").waitFor();
  }
  await button("Audition mix · this device").click();
  await button("Stop audition · this device").waitFor();
  await button("Library").click();
  await audio.click();
  await button("Audition mix · this device").waitFor();
  await page.setViewportSize({ width: 1280, height: 820 });
  await button("Audition mix · this device").click();
  await button("Stop audition · this device").click();
  await save.click();
  await page.waitForFunction(() => window.lastSavedScene?.tracks?.length === 1);
  const saved = await page.evaluate(() => window.lastSavedScene);
  assert.equal(saved.version, 3);
  assert.equal(saved.items[0].text, "Road at dusk");
  assert.equal(saved.notes, "Keep the tide secret");
  assert.equal(saved.tracks[0].clipId, "river");
  assert.equal(saved.tracks[0].muted, false);
  console.log(
    "Scene and Audio share drafts, history and screen controls across widths",
  );
}

export async function checkSceneMedia({ page, open, button }) {
  await open(1280);
  assert.equal(await page.getByRole("tab", { name: "Audio" }).count(), 0);
  await button("Pictures · 0").click();
  await button("Import picture").waitFor();
  assert.equal(await button("Import files").count(), 0);
  assert.equal(await button("Import from YouTube").count(), 0);
  await checkYouTubeImport({ page, open, button });
  await checkMediaRefresh({ page, open, button });
  await checkWholeVideo({ page, open, button });
  await checkBackgroundMedia({ page, open, button });

  // Live drawing and pointer tools require the canvas. Entering live
  // from the mixer must restore Scene and keep it active until Stop live.
  await open(1280, "media");
  const audioTab = page.getByRole("tab", { name: "Audio", exact: true });
  await audioTab.click();
  await button("Edit live").click();
  await button("Stop live").waitFor();
  assert.equal(await audioTab.isDisabled(), true);
  await page.locator("[data-scene-canvas]").waitFor();
  await button("Stop live").click();
  await button("Edit live").waitFor();
  assert.ok(await audioTab.isEnabled());

  await open(1280, "media");
  await button("Media · 1").click();
  const dialog = page.getByRole("dialog", { name: "Media" });
  const file = dialog.getByLabel("Media file");
  const pick = async (files, name = "Import files") => {
    await page.evaluate((paths) => window.pickedFiles.push(...paths), files);
    await button(name, dialog).click();
  };
  await dialog.getByText(/campaign copy is missing/).waitFor();
  assert.equal(await dialog.locator("audio,video").count(), 0);
  await pick(["lost.mp3"], "Relink file");
  await dialog.getByText("File relinked").waitFor();
  await dialog.getByLabel("Preview lost.mp3").waitFor();
  assert.equal(await file.inputValue(), "lost");

  await pick(["river.mp3", "broken.mp4", "river.mp3", "coast.mp4"]);
  await dialog.getByText(/2 imported · 1 duplicate reused/).waitFor();
  await dialog.getByText(/broken.mp4.*Unsupported codec/).waitFor();
  await dialog.getByText(/3 clips/).waitFor();
  assert.equal(await file.locator("option").count(), 3);
  const video = dialog.getByLabel("Preview coast.mp4");
  const audio = dialog.getByLabel("Preview river.mp3");
  const checkPlayer = async (player, tag) => {
    assert.deepEqual(
      await player.evaluate((el) => [
        el.localName,
        el.controls,
        el.autoplay,
        el.paused,
      ]),
      [tag, true, false, true],
    );
  };
  await checkPlayer(video, "video");
  await file.selectOption("river");
  await checkPlayer(audio, "audio");
  await audio.evaluate(async (el) => {
    window.audition = el;
    el.muted = true;
    el.loop = true;
    await el.play();
  });
  await page.evaluate(() => window.dispatchEvent(new Event("scene-audition")));
  await page.waitForFunction(() => window.audition.paused);
  await audio.evaluate((el) => el.play());
  await file.selectOption("coast");
  await page.waitForFunction(() => window.audition.paused);

  // Tauri reports window-wide drops. Only the target inside Media accepts them.
  await dialog.getByText("Or drop files here").evaluate((zone) => {
    const { x, y } = zone.getBoundingClientRect();
    const drop = (x, y, paths) =>
      window.dropMedia({
        payload: {
          type: "drop",
          position: { x: x * devicePixelRatio, y: y * devicePixelRatio },
          paths,
        },
      });
    drop(0, 0, ["outside.mp3"]);
    drop(x + 3, y + 3, ["C:\\sounds\\town.mp3", "slow.mp4", "skipped.mp3"]);
  });
  await dialog.getByText("2 of 3 · slow.mp4").waitFor();
  assert.equal(
    await dialog.getByLabel("File progress").evaluate((el) => el.value),
    45,
  );
  assert.ok(await file.isDisabled());
  await button("Run in background", dialog).click();
  await button("Importing · 45%").click();
  await dialog.getByText("2 of 3 · slow.mp4").waitFor();
  await button("Cancel import", dialog).click();
  await dialog.getByText(/Import cancelled · 1 imported/).waitFor();
  await dialog.getByLabel("Preview town.mp3").waitFor();
  assert.deepEqual(await page.evaluate(() => window.imports), [
    "lost.mp3",
    "river.mp3",
    "broken.mp4",
    "river.mp3",
    "coast.mp4",
    "town.mp3",
    "slow.mp4",
  ]);
  assert.equal(await file.locator("option").count(), 4);

  await button("Delete", dialog).click();
  await button("Cancel", dialog).click();
  assert.equal(await file.inputValue(), "town");
  await button("Delete", dialog).click();
  await button("Delete clip permanently", dialog).click();
  await dialog.getByText(/3 clips/).waitFor();
  assert.equal(await file.locator('[value="town"]').count(), 0);
  await button("Close", dialog).click();
  await button("Media · 3").waitFor();
  await button("Add item").click();
  await button("Image", page.getByRole("dialog")).click();
  await button("Import or review pictures").click();
  await button("Import picture").waitFor();
  assert.equal(await page.getByLabel("Media file").count(), 0);
  assert.equal(await button("Import from YouTube").count(), 0);
  assert.equal(await page.locator("audio,video").count(), 0);
  await button("Close").click();
  await button("Close").click();
  await button("Media · 3").click();
  await file.selectOption("river");
  await button("Prepare for scenes", dialog).click();
  await button("Preview copy", dialog).waitFor();
  assert.equal(await dialog.locator("audio").count(), 1);
  assert.equal(await button("Approve for screens", dialog).count(), 0);
  await dialog.getByText("Manage copy").click();
  await button("Revoke screen access", dialog).click();
  await button("Enable for scenes", dialog).waitFor();
  assert.match(await file.locator(":checked").innerText(), /Private/);
  await button("Close", dialog).click();
  await audioTab.click();
  await button("Add track").click();
  const picker = page.getByRole("dialog", { name: "Add audio track" });
  assert.equal(await button(/river\.mp3/, picker).count(), 0);
  await button("Effect", picker).click();
  await picker.getByLabel("Find a recording").fill("river");
  await button("Open Media", picker).click();
  await file.selectOption("river");
  await button("Enable for scenes", dialog).click();
  await button("Add effect", dialog).waitFor();
  await button("Close", dialog).click();
  assert.equal(
    await button("Effect", picker).getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(
    await picker.getByLabel("Find a recording").inputValue(),
    "river",
  );
  await button(/river\.mp3/, picker).waitFor();
  await button("Open Media", picker).click();
  assert.equal(await file.inputValue(), "river");
  await button("Add effect", dialog).click();
  await page.getByText("Soundboard name").waitFor();
  await button("Undo").click();
  await page.getByRole("tab", { name: "Scene", exact: true }).click();
  await button("Media · 3").click();
  await file.selectOption("coast");
  await dialog
    .locator("summary")
    .filter({ hasText: "Trim & soundtrack" })
    .click();
  await dialog.getByLabel("Soundtrack").selectOption("1");
  await dialog.getByLabel("Start in seconds").fill("0.1");
  await button("Prepare for scenes", dialog).click();
  await button("Preview copy", dialog).waitFor();
  assert.match(await file.locator(":checked").innerText(), /Ready for scenes/);
  assert.equal(await dialog.locator("video").count(), 1);
  await button("Preview copy", dialog).click();
  await dialog.getByLabel("Preview prepared video").waitFor();
  await button("Sound", dialog).click();
  await dialog.getByLabel("Preview prepared audio").waitFor();
  await button("Hide preview", dialog).click();
  assert.equal(await dialog.locator("audio").count(), 0);
  const prepared = await page.evaluate(
    () => window.clips.find((clip) => clip.id === "coast").cuts[0],
  );
  assert.equal(prepared.audioTrack, 1);
  assert.equal(prepared.startMs, 100);
  assert.ok(prepared.approved);
  await button("Close").click();
  await checkAudioWorkspace({ page, button });
  // Save mix reads the current file again and applies chosen channels only.
  await page.evaluate(() => {
    const saved = window.lastSavedScene;
    const status = window.controller.state.getState().status;
    const playback = {
      id: "river-playback",
      name: saved.name,
      sceneId: saved.id,
      revision: saved.revision,
      status: "playing",
      paused: false,
      stopped: false,
      interrupted: false,
      seq: 1,
      positionMs: 200,
      master: 0.25,
      duck: true,
      groups: {},
      controller: null,
      tracks: [
        {
          ...saved.tracks[0],
          level: 0.35,
          solo: true,
          pan: -0.2,
          durationMs: 960,
        },
      ],
    };
    window.controller.state.setState({
      status: {
        ...status,
        screens: [{ ...status.screens[0], playback }, status.screens[1]],
      },
    });
    window.lastSavedScene.revision = "newer";
  });
  await page.getByText("Save mix as defaults · Screen 1").click();
  await page.getByRole("checkbox", { name: "river.mp3" }).check();
  await button("Apply to draft").click();
  await page.getByText(/saved scene changed.*selected scene/).waitFor();
  const mixer = page.getByRole("tabpanel", { name: "Audio" });
  const trackLevel = mixer.getByRole("slider", { name: "Level · river.mp3" });
  assert.equal(await trackLevel.inputValue(), "80");
  await page.evaluate(() => {
    window.lastSavedScene.revision =
      window.controller.state.getState().status.screens[0].playback.revision;
  });
  await button("Apply to draft").click();
  await page.getByText(/Applied to Prepare/).waitFor();
  assert.equal(await trackLevel.inputValue(), "35");
  assert.equal(
    await mixer.getByRole("slider", { name: "Master" }).inputValue(),
    "100",
  );
  assert.equal(
    await page.evaluate(() => window.lastSavedScene.tracks[0].level),
    0.8,
  );
  await button("Undo").click();
  assert.equal(await trackLevel.inputValue(), "80");
  await page.evaluate(() => window.controller.poll());
  await page.getByRole("tab", { name: "Scene", exact: true }).click();
  await page.getByText("Scene actions", { exact: true }).click();
  await button("Duplicate scene").click();
  await page.waitForFunction(() =>
    window.lastSavedScene?.name.endsWith("(copy)"),
  );
  await button("Media · 3").click();
  await file.selectOption("river");
  await dialog.getByText(/Used in .*Hill road.*Hill road \(copy\)/).waitFor();
  await dialog.getByText("Manage copy").click();
  assert.equal(await button("Delete copy", dialog).isDisabled(), true);
  await button("Close").click();
  await button("New scene").click();
  const create = page.getByRole("dialog", { name: "New scene" });
  await create.getByPlaceholder("The Lantern Inn").fill("Harbour");
  await button("Video", create).click();
  await button(/Portrait/, create).click();
  await button("Open Media", create).click();
  assert.equal(await file.inputValue(), "coast");
  await file.selectOption("river");
  await dialog.getByText("Choose a video for this layer.").waitFor();
  assert.equal(await button("Use video", dialog).count(), 0);
  await file.selectOption("coast");
  await button("Use video", dialog).click();
  assert.equal(
    await create.getByPlaceholder("The Lantern Inn").inputValue(),
    "Harbour",
  );
  assert.equal(
    await button(/Portrait/, create).getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(
    await create.getByLabel("Scene video").inputValue(),
    prepared.id,
  );
  await button(/Landscape/, create).click();
  await button("Prepare scene").click();
  const canvas = page.locator("[data-scene-canvas]");
  const background = canvas.getByRole("button", { name: "coast.mp4" });
  await background.waitFor();
  const player = canvas.getByLabel("Poster for coast.mp4");
  const inspector = page.getByLabel("Scene inspector");
  assert.equal(await player.evaluate((el) => el.paused && el.muted), true);
  assert.equal(
    await inspector.getByLabel("Include soundtrack").isChecked(),
    true,
  );
  await inspector.getByLabel("Video timeline").press("ArrowRight");
  await button("Use as poster").click();
  await background.press("Alt+ArrowLeft");
  assert.equal(await page.getByLabel("Width %").inputValue(), "99");
  await button("Edit soundtrack").click();
  await mixer.waitFor();
  assert.equal(await page.getByLabel("Video timeline").isVisible(), false);
  const soundtrack = mixer.getByRole("slider", { name: "Level · coast.mp4" });
  await soundtrack.fill("47");
  await page.getByRole("tab", { name: "Scene", exact: true }).click();
  const orientation = page.getByLabel("Canvas orientation");
  await orientation.selectOption("portrait");
  await audioTab.click();
  const poster = await button("Edit video background").boundingBox();
  assert.ok(Math.abs(poster.width / poster.height - 9 / 16) < 0.01);
  const preview = mixer.locator("video");
  await preview.waitFor();
  await page.setViewportSize({ width: 390, height: 820 });
  await preview.waitFor({ state: "detached" });
  await page.setViewportSize({ width: 1280, height: 820 });
  await preview.waitFor();
  await button("Edit video background").click();
  await orientation.selectOption("landscape");
  await inspector.getByLabel("Video timeline").waitFor();
  assert.equal(await page.getByLabel("Width %").inputValue(), "99");
  await button("Save scene").click();
  await page.waitForFunction(() => window.lastSavedScene?.name === "Harbour");
  const tracks = await page.evaluate(() => window.lastSavedScene.tracks);
  assert.equal(tracks.length, 1, "The soundtrack belongs to the video");
  assert.equal(tracks[0].level, 0.47);
  assert.deepEqual(tracks[0].video.rect, [0, 0, 0.99, 1]);
  assert.equal(
    await page.evaluate(() => window.lastSavedScene.items.length),
    0,
  );
  await button("Hide").click();
  assert.equal(await player.count(), 0);
  await button("Undo").click();
  await player.waitFor();
  await button("Add item").click();
  await button("Text", page.getByRole("dialog")).click();
  await page.getByLabel("New caption").fill("Over the ocean");
  await button("Add").click();
  await canvas.getByRole("button", { name: "Over the ocean" }).waitFor();
  await player.waitFor();
  const lastRoute = () =>
    page.evaluate(
      () => window.actions.findLast((cmd) => cmd.action === "preview")?.routing,
    );
  const routing = page.getByRole("dialog", { name: "Playback destinations" });
  const singlePreview = page.getByRole("dialog", {
    name: "Private preview for Screen 1",
  });
  await button("Preview for Screen 1").click();
  await singlePreview.getByLabel("Poster for coast.mp4").waitFor();
  assert.deepEqual(await lastRoute(), {
    audioTarget: 0,
    tracks: {},
    poster: false,
  });
  await button("Playback settings", singlePreview).click();
  await button("Cancel", routing).click();
  await button("Playback settings", singlePreview).click();
  await routing.getByText(/First frame only/).click();
  await button("Review preview", routing).click();
  await singlePreview.getByText(/First frame only/).waitFor();
  assert.deepEqual(await lastRoute(), {
    audioTarget: 0,
    tracks: {},
    poster: true,
  });
  assert.equal(
    await page.evaluate(() =>
      window.actions.some((cmd) => cmd.action === "show"),
    ),
    false,
  );
  await button("Show on Screen 1", singlePreview).click();
  await singlePreview.waitFor({ state: "detached" });
  await button("Preview for Screen 1").click();
  await singlePreview.getByText(/First frame only/).waitFor();
  assert.equal((await lastRoute()).poster, true);
  assert.equal(await singlePreview.locator("video").count(), 0);
  assert.equal(
    await button("Audition mix · this device", singlePreview).count(),
    0,
  );
  await button("Close", singlePreview).click();
  // Review the video with one audio destination, then as a silent still.
  await button(/^All screens/).click();
  await button("Preview for all screens").click();

  await routing.getByLabel("Sound destinations").selectOption("1");
  await button("Review preview", routing).click();
  const review = page.getByRole("dialog", {
    name: "Private preview for all screens",
  });
  await review.getByLabel("Poster for coast.mp4").waitFor();
  await button("Audition mix · this device", review).waitFor();
  assert.deepEqual(await lastRoute(), {
    audioTarget: 1,
    tracks: {},
    poster: false,
  });
  await button("Close", review).click();
  await button("Preview for all screens").click();
  await routing.getByLabel("Screen 2").uncheck();
  await button("Review preview", routing).click();
  await review.waitFor();
  const track = await page.evaluate(() => window.lastSavedScene.tracks[0].id);
  assert.deepEqual(await lastRoute(), {
    audioTarget: 0,
    tracks: { [track]: [1] },
    poster: false,
  });
  await button("Close", review).click();
  await button("Preview for all screens").click();
  await routing.getByText(/First frame only/).click();
  await button("Review preview", routing).click();
  await review.waitFor();
  assert.deepEqual(await lastRoute(), {
    audioTarget: 0,
    tracks: {},
    poster: true,
  });
  assert.equal(await review.locator("video").count(), 0);
  assert.equal(await button("Audition mix · this device", review).count(), 0);
  await button("Close", review).click();
  assert.deepEqual(
    await page.evaluate(() =>
      window.actions
        .map((cmd) => cmd.action)
        .filter((action) =>
          ["show", "updateLive", "testSound", "playback"].includes(action),
        ),
    ),
    ["show"],
  );
  console.log(
    "One-step preparation, reversible access, picker continuity and playback destinations",
  );
  await checkNowPlaying({ page, open, button });
}

async function checkNowPlaying({ page, open, button }) {
  await open(1280, "media&mix");
  await button("Now playing").click();
  const panel = page.getByRole("dialog", { name: "Now playing" });
  const selection = panel.getByLabel("Playback group or screen");
  const command = () =>
    page.evaluate(() =>
      window.actions.findLast((a) => a.action === "playback"),
    );
  assert.equal(await selection.locator("option").count(), 3);
  await button("Pause", panel).click();
  const pause = await command();
  assert.equal(pause.target, 0);
  assert.equal(pause.playback.op, "pause");
  assert.equal(pause.playback.id, "shared");
  assert.deepEqual(pause.playback.sequences, { 1: 5, 2: 6 });
  assert.equal(await panel.getByText("Inn theme").count(), 0);
  await selection.selectOption({ label: "The inn · Screen 2" });
  await panel.getByText("Inn theme").waitFor();
  await button("Duck music", panel).click();
  const duck = await command();
  assert.equal(duck.target, 2);
  assert.equal(duck.playback.op, "duck");
  assert.equal(duck.playback.seq, 7);
  assert.equal(duck.playback.sequences, undefined);
  await button(/Door creak/, panel).press("Alt+1");
  const cue = await command();
  assert.equal(cue.target, 2);
  assert.equal(cue.playback.op, "trigger");
  assert.equal(cue.playback.trackId, "creak");
  assert.equal(cue.playback.seq, 8);
  assert.equal(
    await page.evaluate(
      () => window.actions.filter((a) => a.playback?.op === "trigger").length,
    ),
    1,
  );
  await panel.getByText("Screen 1 · speaker settings").click();
  await panel.getByLabel("Mute this speaker").first().check();
  const mute = await command();
  assert.equal(mute.target, 1);
  assert.equal(mute.playback.op, "calibrate");
  assert.equal(mute.playback.muted, true);
  assert.equal(mute.playback.value, undefined);
  assert.equal(mute.playback.delayMs, undefined);
  await page.evaluate(() => {
    const state = window.controller.state;
    const { status } = state.getState();
    state.setState({
      status: { ...status, screens: status.screens.slice(0, 1) },
    });
  });
  await panel
    .getByText("Choose a playback group or screen")
    .waitFor({ state: "attached" });
  assert.equal(
    await panel.getByText("Door creak", { exact: false }).count(),
    0,
  );
  await button("Stop all audio", panel).click();
  assert.deepEqual(
    await page.evaluate(() =>
      window.actions.findLast((a) => a.action === "stopAudio"),
    ),
    { action: "stopAudio", target: 0, epoch: "test" },
  );
  await button("Close", panel).click();
  await button("Media · 1").click();
  const media = page.getByRole("dialog", { name: "Media" });
  await button("Stop all audio", media).click();
  assert.equal(
    await page.evaluate(
      () => window.actions.filter((a) => a.action === "stopAudio").length,
    ),
    2,
  );
  assert.equal(
    await page.evaluate(() =>
      window.actions.some((a) =>
        ["show", "updateLive", "blank"].includes(a.action),
      ),
    ),
    false,
  );
  console.log(
    "Now playing routes ordered group and screen controls, soundboard and emergency stops",
  );
  await open(1280, "media&mix&film");
  await button("Now playing").click();
  await button("Stop all audio", panel).click();
  await button("Resume audio", panel).waitFor();
  await button("Pause", panel).click();
  assert.equal((await command()).playback.op, "pause");
  assert.ok(await button(/The view/, panel).isDisabled());
  await button("Play", panel).click();
  assert.equal((await command()).playback.op, "play");
  await selection.selectOption({ label: "The inn · Screen 2" });
  assert.equal(await button("Resume audio", panel).count(), 0);
  await button("Pause", panel).waitFor();
  await button(/The view/, panel).click();
  assert.equal((await command()).playback.trackId, "film");
  await selection.selectOption({ label: "The inn · Screen 1" });
  assert.ok(await button(/Door creak/, panel).isDisabled());
  await button("Pause", panel).press("Alt+2");
  assert.equal((await command()).playback.trackId, "film");
  await button("Resume audio", panel).click();
  assert.equal((await command()).playback.op, "resumeAudio");
  await button("Stop audio", panel).waitFor();
  assert.ok(await button(/Door creak/, panel).isEnabled());
  await button("Close", panel).click();
  console.log(
    "Stopping audio preserves film controls until explicit sound resume",
  );

  await button("Run session").click();
  const live = page.getByRole("group", { name: "Live mix" });
  await button("The inn · Screen 1", live).click();
  assert.equal(
    await selection.locator(":checked").innerText(),
    "The inn · Screen 1",
  );
  await button("Close", panel).click();
  const master = live.getByRole("slider", { name: "Live master" });
  assert.equal(await master.inputValue(), "50");
  await master.press("ArrowRight");
  const changed = await command();
  assert.equal(changed.playback.op, "level");
  assert.equal(changed.playback.value, 0.51);
  assert.equal(changed.target, 1);
  // The last receipt still names Screen 1 during selection. Do not let a
  // quick adjustment go to that speaker while Screen 2 is being confirmed.
  await page.evaluate(() => {
    window.delaySwitch = true;
    const { state, select } = window.controller;
    void select(state.getState().status, 2);
  });
  await button("Switching screens…", live).waitFor();
  assert.equal(await master.count(), 0);
  assert.equal(await button("Duck music", live).count(), 0);
  assert.ok(await button("Stop all audio", live).isEnabled());
  await page.evaluate(() => window.finishSwitch());
  await button("The inn · Screen 2", live).waitFor();
  await page.evaluate(() => {
    const { state, select } = window.controller;
    return select(state.getState().status, 1);
  });
  await master.waitFor();
  await page.evaluate(() => {
    const state = window.controller.state;
    const { status } = state.getState();
    state.setState({
      status: {
        ...status,
        screens: status.screens.map((s) => ({
          ...s,
          pendingPlayback: {
            id: "switch",
            name: "Last ferry",
            sceneId: "ferry",
            status: s.target === 1 ? "buffering" : "ready",
          },
        })),
      },
    });
  });
  await page
    .getByRole("status")
    .filter({ hasText: "Buffering · Last ferry" })
    .waitFor();
  await page
    .getByRole("status")
    .filter({ hasText: "Ready · Last ferry" })
    .waitFor();
  assert.equal(await page.getByText("Hill road · Saved").count(), 2);
  assert.equal(await button("Edit live").count(), 0);
  // A staged or buffering cue must never retarget the running mix.
  await button("Duck music", live).click();
  const running = await command();
  assert.equal(running.target, 1);
  assert.equal(running.playback.id, "shared");
  assert.equal(running.playback.op, "duck");
  // Simulate another GM having already changed the same mix.
  await page.evaluate(() => {
    const { state } = window.controller;
    const status = structuredClone(state.getState().status);
    status.screens[0].playback.seq--;
    state.setState({ status });
  });
  await button("Duck music", live).click();
  await live.getByRole("alert").filter({ hasText: "Stale command" }).waitFor();
  await button("Stop all audio", live).click({ trial: true });
  await page.setViewportSize({ width: 390, height: 820 });
  assert.ok(await live.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await button("Stop all audio", live).click();
  assert.equal(
    await page.evaluate(
      () => window.actions.filter((a) => a.action === "stopAudio").length,
    ),
    2,
  );
  console.log(
    "Run session separates the next media cue from the confirmed picture",
  );
}
