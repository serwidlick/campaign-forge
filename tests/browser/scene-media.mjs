import { openTvCopy } from "./scene-harness.mjs";
import assert from "node:assert/strict";
import { checkQueueIsolation } from "./queue-isolation.mjs";
import { checkVideoTrial } from "./scene-video.mjs";
import { checkCueLoopRange, checkPrivateMix } from "./scene-audio.mjs";

// Media lists every file in one listbox and every playback copy as a card.
const row = (dialog, id) => dialog.locator(`[role="option"][data-id="${id}"]`);
const rows = (dialog) => dialog.locator('[role="option"][data-id]');
const chosen = (dialog) =>
  dialog.locator('[role="option"][aria-selected="true"]');
const selectFile = (dialog, id) => row(dialog, id).click();
const selectedFile = (dialog) => chosen(dialog).getAttribute("data-id");
const card = (dialog, id) => dialog.locator(`[data-copy="${id}"]`);
const cards = (dialog) => dialog.locator("[data-copy]");
const currentCopy = (dialog) =>
  dialog.locator("[data-copy][aria-current]").getAttribute("data-copy");
const manageCopy = (dialog, id) =>
  card(dialog, id).getByRole("button", { name: "Manage copy" }).click();
// Media, Pictures and Refresh scenes sit in the scene list's overflow menu.
export async function fromLibraryMenu(page, name) {
  await page
    .getByRole("button", { name: "Collections, media and more" })
    .click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}
// Inspector sections other than the main choice start folded.
export async function unfold(page, label) {
  const summary = page
    .locator("summary")
    .filter({ hasText: new RegExp("^" + label) })
    .first();
  if (!(await summary.evaluate((node) => node.parentElement.open)))
    await summary.click();
}
async function libraryMenuHas(page, name) {
  await page
    .getByRole("button", { name: "Collections, media and more" })
    .click();
  await page.getByRole("menuitem", { name, exact: true }).waitFor();
  await page.keyboard.press("Escape");
}

async function sizeWarning(page, trigger, accept) {
  const [message] = await Promise.all([
    page.waitForEvent("dialog").then(async (prompt) => {
      if (accept) await prompt.accept();
      else await prompt.dismiss();
      assert.equal(prompt.type(), "confirm");
      return prompt.message();
    }),
    trigger.click(),
  ]);
  return message;
}

async function checkLargeMedia({ page, open, button }) {
  await open(1280, "media");
  await fromLibraryMenu(page, "Media · 1");
  const dialog = page.getByRole("dialog", { name: "Media" });
  const pick = button("Import files", dialog);
  const prepare = button("Prepare for scenes", dialog);
  const imports = () => page.evaluate(() => window.imports);

  // Two individually smaller files reach the warning threshold together.
  await page.evaluate(() => {
    window.mediaSizes = {
      "a.mp4": 1024 ** 3,
      "b.mp4": 1024 ** 3,
      "large.mp4": 5 * 1024 ** 3,
    };
    window.pickedFiles.push("a.mp4", "b.mp4");
  });
  assert.match(await sizeWarning(page, pick, false), /2\.00 GiB/);
  assert.deepEqual(await imports(), []);
  await page.evaluate(() => window.pickedFiles.push("a.mp4"));
  await pick.click();
  await dialog.getByLabel("Preview a.mp4").waitFor();
  await prepare.click();
  await button("Preview copy", dialog).waitFor();

  await page.evaluate(() => window.pickedFiles.push("C:\\media\\large.mp4"));
  await sizeWarning(page, pick, true);
  await dialog.getByLabel("Preview large.mp4").waitFor();
  assert.deepEqual(await imports(), ["a.mp4", "large.mp4"]);
  assert.match(await sizeWarning(page, prepare, false), /5\.00 GiB/);
  assert.deepEqual(
    await page.evaluate(() => window.preparations.map((r) => r.id)),
    ["a"],
  );
  await sizeWarning(page, prepare, true);
  await button("Preview copy", dialog).waitFor();
  assert.deepEqual(
    await page.evaluate(() => window.preparations.map((r) => r.id)),
    ["a", "large"],
  );

  for (const total of [5 * 1024 ** 3, 0]) {
    const file = total ? "known.mp4" : "unknown.mp4";
    await button("Import from YouTube", dialog).click();
    await dialog.getByLabel("YouTube URL").fill("https://youtu.be/AAAAAAAAAAA");
    await dialog
      .getByRole("checkbox", { name: /permission for automated access/ })
      .check();
    await page.evaluate(
      ({ file, total }) => {
        window.youtubeFile = file;
        window.youtubeTotal = total;
      },
      { file, total },
    );
    const submit = button("Import", dialog);
    const before = await imports();
    const message = await sizeWarning(page, submit, false);
    assert.match(message, total ? /5\.00 GiB/ : /unknown/i);
    assert.deepEqual(await imports(), before);
    await sizeWarning(page, submit, true);
    await dialog.getByLabel("Preview " + file).waitFor();
    assert.deepEqual(await imports(), [...before, file]);
    assert.deepEqual(
      await page.evaluate(() =>
        window.youtubeRequests.slice(-3).map((r) => r.confirmedDownloadBytes),
      ),
      [undefined, undefined, total],
    );
  }
  await button("Close", dialog).click();
  console.log(
    "Large batches, preparation and large or unknown YouTube downloads wait for consent",
  );
}

async function checkYouTubeImport({ page, open, button }) {
  await open(390, "media");
  await button("Library").click();
  await fromLibraryMenu(page, "Media · 1");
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
  // A new recording is listed as needing a playback copy.
  assert.equal(await selectedFile(dialog), "clip");
  await chosen(dialog)
    .filter({ hasText: /Needs preparing/ })
    .waitFor({ state: "attached" });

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
  await dialog.getByText("Step 1 of 3 · 1.2 MB received").waitFor();
  await dialog.getByText(/\d+:\d\d elapsed/).waitFor();
  await page.evaluate(() =>
    window.importProgress({
      stage: "downloading",
      bytes: 45_000_000,
      total: 100_000_000,
    }),
  );
  await dialog.locator('progress[value="45"]').waitFor();
  await page.evaluate(() =>
    window.importProgress({
      stage: "converting",
      processedMs: 120_000,
      durationMs: null,
    }),
  );
  await dialog.getByText("Converting…").waitFor();
  await dialog.getByText("Step 2 of 3 · 2:00 processed").waitFor();
  assert.equal(await progress.getAttribute("value"), null);
  // A three-hour conversion used to spend about twenty minutes of footage
  // on one tick. Show actual movement even within a tenth of a percent.
  await page.evaluate(() =>
    window.importProgress({
      stage: "converting",
      processedMs: 540_000,
      durationMs: 10_800_000,
    }),
  );
  await dialog.locator('progress[value="5"]').waitFor();
  await dialog.getByText("Step 2 of 3 · 9:00 of 3:00:00 processed").waitFor();
  await page.evaluate(() => {
    window.importProgress({
      stage: "converting",
      processedMs: 541_000,
      durationMs: 10_800_000,
    });
    window.importProgress({
      stage: "converting",
      processedMs: 459_000,
      durationMs: 10_800_000,
    });
    window.importProgress({
      stage: "downloading",
      bytes: 100_000_000,
      total: 100_000_000,
    });
  });
  await dialog.getByText("Step 2 of 3 · 9:01 of 3:00:00 processed").waitFor();
  assert.equal(await progress.getAttribute("value"), "5");
  assert.ok(
    await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
  );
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
  await fromLibraryMenu(page, "Media · 1");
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
  await cards(dialog).nth(1).waitFor();
  const convertedId = await currentCopy(dialog);
  assert.notEqual(convertedId, fastId);
  assert.match(
    await card(dialog, convertedId).innerText(),
    /Converted video and audio/,
  );
  await another.click();
  await button("Preview copy", card(dialog, fastId)).click();
  assert.equal(await currentCopy(dialog), fastId);
  await existing.click();
  await dialog.getByLabel("Preview prepared video").waitFor();
  assert.equal(await currentCopy(dialog), convertedId);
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

  const inspector = page.getByLabel("Scene inspector");
  const start = inspector.getByLabel("Track start");
  assert.equal(await start.inputValue(), "show");
  await start.selectOption({ label: "Manual" });
  await button("Undo").click();
  assert.equal(await start.inputValue(), "show");
  await button("Redo").click();
  await button("Save scene").click();
  await page.waitForFunction(
    () => window.lastSavedScene?.name === "Full movie",
  );
  const [movie] = await page.evaluate(() => window.lastSavedScene.tracks);
  assert.ok(movie.manual);
  assert.equal(movie.groupId, undefined);
  assert.equal(movie.cutId, fastId);
  await button(/^Last ferry/).click();
  await button(/^Full movie/).click();
  assert.equal(await start.inputValue(), "manual");
  await start.selectOption({ label: "Start on Show" });
  await button("Undo").click();
  assert.equal(await start.inputValue(), "manual");
  assert.ok(await button("Save scene").isDisabled());
  console.log(
    "Whole-video fast preparation, verified reuse, screen support and manual start after reopening",
  );
}

async function checkMediaRefresh({ page, open, button }) {
  await open(1280, "media");
  const dialog = page.getByRole("dialog", { name: "Media" });
  await fromLibraryMenu(page, "Media · 1");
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
  const current = () => currentCopy(dialog);
  assert.notEqual(await current(), previous);
  assert.match(
    await card(dialog, await current()).innerText(),
    /Ready for scenes/,
  );
  // An exact match opens the original prepared copy without encoding again.
  await another.click();
  if (!(await dialog.getByLabel("Start in seconds").isVisible()))
    await trim.click();
  await dialog.getByLabel("Start in seconds").fill("0");
  const existing = button("Preview existing copy", dialog);
  await existing.click();
  await review.waitFor();
  assert.equal(await current(), previous);
  assert.equal(await cards(dialog).count(), 3);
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
  const picker = page.getByRole("region", { name: "Available tracks" });
  await button("Open Media", picker).click();
  await selectFile(dialog, "river");
  const pinned = await current();
  const pinnedCard = card(dialog, pinned);
  await manageCopy(dialog, pinned);
  await button("Revoke screen access", pinnedCard).click();
  await button("Enable for scenes", pinnedCard).waitFor();
  assert.equal(await current(), pinned);
  // Each card has its own Add button; the revoked copy has none.
  assert.equal(await button("Add track", pinnedCard).count(), 0);
  // Reopening a revoked take must not restore scene access.
  await another.click();
  await existing.click();
  await review.waitFor();
  assert.equal(await current(), pinned);
  assert.ok(await button("Enable for scenes", pinnedCard).isVisible());
  assert.equal(await button("Add track", pinnedCard).count(), 0);
  await button("Close", dialog).click();
  await page.getByRole("tab", { name: "Scene", exact: true }).click();

  await page.evaluate((id) => {
    const river = window.clips.find((clip) => clip.id === "river");
    river.cuts.find((cut) => cut.id === id).status = "settingsChanged";
  }, pinned);
  await fromLibraryMenu(page, "Refresh scenes");
  await fromLibraryMenu(page, "Media · 2");
  await selectFile(dialog, "river");
  await pinnedCard.getByText(/saved settings no longer match/).waitFor();
  assert.equal(await button("Enable for scenes", pinnedCard).count(), 0);
  await button("Close", dialog).click();

  // A background job finishing during scene navigation must not invalidate
  // the destination read or consume a discard without opening the new scene.
  await fromLibraryMenu(page, "Media · 2");
  await page.evaluate(() => window.pickedFiles.push("three-hours.mp4"));
  await button("Import files", dialog).click();
  await button("Run in background", dialog).click();
  const title = page.getByLabel("Scene name · GM only");
  await title.fill("Unsaved draft");
  await button("Queue").click();
  await button("Importing · 20%").waitFor();
  await button(/Open next · Last ferry/).click();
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
  await fromLibraryMenu(page, "Media · 1");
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
  const prepareLongClip = async () => {
    const message = await sizeWarning(
      page,
      button("Prepare for scenes", dialog),
      true,
    );
    assert.match(message, /If converted,.*GiB/);
    await dialog.getByText("Checking original…").waitFor();
  };
  await prepareLongClip();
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
  assert.equal(await cards(dialog).count(), 0);
  assert.equal(await selectedFile(dialog), "three-hours");
  assert.equal(await dialog.getByLabel("Start in seconds").inputValue(), "900");
  assert.equal(await dialog.getByLabel("Soundtrack").inputValue(), "1");
  await dialog.getByLabel("Soundtrack").selectOption("-1");
  await prepareLongClip();
  await checkPreparationStage(page, dialog, 10, "Encoding video…");
  await checkPreparationStage(page, dialog, 97, "Creating poster…");
  await checkPreparationStage(page, dialog, 98, "Verifying original…");
  await checkPreparationStage(page, dialog, 99, "Saving playback copy…");
  await button("Run in background", dialog).click();
  await title.fill("Editing during preparation");
  await page.evaluate(() => window.finishPreparation());
  await button("Media · Copy ready").click();
  await button("Preview copy", dialog).waitFor();
  await chosen(dialog)
    .filter({ hasText: /Ready/ })
    .waitFor({ state: "attached" });
  assert.equal(await dialog.locator("video").count(), 1);
  await dialog.getByText("Prepare another copy", { exact: true }).click();
  const existing = button("Preview existing copy", dialog);
  await existing.click();
  await dialog.getByLabel("Preview prepared video").waitFor();
  assert.equal(await cards(dialog).count(), 1);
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
  await fromLibraryMenu(page, "Media · 1");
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
  await page.evaluate(() =>
    window.importProgress({
      stage: "converting",
      processedMs: 5_400_000,
      durationMs: 10_800_000,
    }),
  );
  await button("Converting · 50%").click();
  await dialog.getByText("Converting…").waitFor();
  await dialog
    .getByText("Step 2 of 3 · 1:30:00 of 3:00:00 processed")
    .waitFor();
  await button("Close", dialog).click();
  page.once("dialog", (prompt) => prompt.dismiss());
  assert.equal(await page.evaluate(() => window.closeWithMedia()), false);
  await button("Converting · 50%").waitFor();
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

async function checkEmptyAudioLayout({ page, open, button }) {
  await open(1280, "media&mix", 805);
  const name = "Hill road " + "W".repeat(64);
  await page.getByLabel("Scene name · GM only").fill(name);
  await button("Save scene").click();
  await page.waitForFunction(() => window.lastSavedScene?.id === "road");
  await button(/^Last ferry/).click();
  await page.evaluate(() => {
    const { state } = window.controller;
    const status = structuredClone(state.getState().status);
    status.screens[0].playback.sceneId = "road";
    state.setState({ status });
  });
  await page.getByRole("tab", { name: "Audio", exact: true }).click();
  const panel = page.getByRole("tabpanel", { name: "Audio" });
  const library = panel.getByRole("region", { name: "Available tracks" });
  const destination = button("Open " + name, panel);
  await destination.waitFor();
  assert.equal(await button("Add track", panel).count(), 0);
  assert.equal(await panel.getByLabel("Track inspector").count(), 0);

  // An empty mix shows three empty groups. Looking at them, folding one or
  // switching tools leaves the saved scene unchanged.
  const save = button("Save scene");
  const groups = panel.locator("[data-sort-group]");
  const ids = () =>
    groups.evaluateAll((all) =>
      all.map((g) => g.ariaLabel + g.dataset.sortGroup),
    );
  assert.deepEqual(
    await groups.evaluateAll((all) => all.map((g) => g.ariaLabel)),
    ["Music group", "Ambience group", "Cues group"],
  );
  assert.equal(
    await panel.getByText("Drag a recording or a track here").count(),
    3,
  );
  assert.equal(await panel.getByText(/play once as cues/).count(), 0);
  const shown = await ids();
  await button("Collapse Music", panel).click();
  await button("Expand Music", panel).click();
  await button("Group settings · Music", panel).click();
  await button("Group settings · Music", panel).click();
  assert.ok(await save.isDisabled());
  assert.deepEqual(await ids(), shown);

  // The library stays available even before the first track. The groups
  // and long scene link must fit the remaining mixer space.
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 805 });
    const area = await panel.boundingBox();
    const tracks = await library.boundingBox();
    const music = await panel
      .getByRole("region", { name: "Music group" })
      .boundingBox();
    const link = await destination.boundingBox();
    const right = width === 1280 ? tracks.x : area.x + area.width;
    if (width === 1280) assert.ok(tracks.x >= music.x + music.width);
    else assert.ok(tracks.y >= link.y + link.height);
    assert.ok(music.x >= area.x && music.x + music.width <= right);
    assert.ok(link.x >= area.x && link.x + link.width <= right);
    assert.ok(await library.evaluate((el) => el.scrollWidth <= el.clientWidth));
    assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth));
  }
  await page.setViewportSize({ width: 1280, height: 805 });

  // Adding a group changes the saved layout. One Undo returns to the
  // untouched scene, which still shows the same groups.
  await button("New group", panel).click();
  assert.equal(await groups.count(), 4);
  assert.ok(await save.isEnabled());
  await button("Undo").click();
  assert.ok(await save.isDisabled());
  assert.deepEqual(await ids(), shown);
  assert.ok(await button("Undo").isDisabled());
  await button("Open Media", library).click();
  await page.getByRole("dialog", { name: "Media" }).waitFor();
}

async function checkBuiltInSounds({ page, button, open }) {
  await open(1280, "media&sounds&visuals");
  await page.getByRole("tab", { name: "Audio", exact: true }).click();
  const mixer = page.getByRole("tabpanel", { name: "Audio" });
  const library = mixer.getByRole("region", { name: "Available tracks" });
  const sounds = library.getByRole("region", { name: "Built-in sounds" });
  const search = library.getByLabel("Find a recording");
  const ambience = mixer.getByRole("region", { name: "Ambience group" });
  const cues = mixer.getByRole("region", { name: "Cues group" });
  const save = button("Save scene");
  assert.equal(await sounds.getByRole("button").count(), 3);
  await search.fill("rai");
  assert.equal(await sounds.getByRole("button").count(), 1);
  await library.getByText("Adds to Cues", { exact: true }).waitFor();
  await button(/^Add Rain · 0:30$/, sounds).click();
  await button("Rain", cues).waitFor();
  // Even with only manual cues, the toolbar can stop a track audition.
  const listen = button("Audition track · Rain · this device", cues);
  const stop = button("Stop audition · this device", mixer);
  const auditionLayout = () =>
    Promise.all([
      mixer.getByLabel("Scene volume", { exact: true }).boundingBox(),
      mixer.getByLabel("Crossfade in seconds").boundingBox(),
      button("Rain", cues).boundingBox(),
    ]);
  for (const width of [320, 390, 897, 1280]) {
    await page.setViewportSize({ width, height: 820 });
    await listen.scrollIntoViewIfNeeded();
    const idle = await auditionLayout();
    assert.ok(idle.every(Boolean));
    await listen.click();
    await stop.waitFor();
    assert.deepEqual(await auditionLayout(), idle, "Audition at " + width);
    await stop.click();
    await listen.waitFor();
    assert.deepEqual(await auditionLayout(), idle, "Stop audition at " + width);
  }
  await button("Undo").click();
  assert.ok(await save.isDisabled());

  await search.clear();
  await button(/^Add Rain · /, sounds).dragTo(
    ambience.getByLabel("Group name"),
  );
  await button("Rain", ambience).waitFor();
  await mixer.getByRole("tab", { name: "Track settings" }).click();
  const inspector = mixer.getByLabel("Track inspector");
  assert.ok(
    await inspector
      .getByRole("checkbox", { name: "Loop", exact: true })
      .isChecked(),
  );
  await button("Replace", inspector).click();
  const replace = page.getByRole("dialog", { name: "Replace playback copy" });
  await button(/^Waves/, replace).click();
  await button("Waves", ambience).waitFor();
  await mixer.getByRole("tab", { name: "Add tracks" }).click();
  await button(/^Add Thunder · /, sounds).dragTo(cues.getByLabel("Group name"));
  await button("Thunder", cues).waitFor();
  await save.click();
  await page.waitForFunction(() => window.lastSavedScene?.tracks?.length === 2);
  const saved = await page.evaluate(() => window.lastSavedScene);
  const group = (track) =>
    saved.audioGroups.find((g) => g.id === track.groupId).mode;
  assert.deepEqual(
    saved.tracks.map((t) => [t.cutId, t.loop, group(t)]),
    [
      ["Waves-loop", true, "together"],
      ["Thunder-loop", false, "cues"],
    ],
  );
  assert.deepEqual(
    await page.evaluate(() => [
      window.imports.length,
      window.preparations.length,
    ]),
    [0, 0],
  );
  await page.setViewportSize({ width: 390, height: 820 });
  assert.ok(await library.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.getByRole("tab", { name: "Cues", exact: true }).click();
  await button("New group").click();
  await page.getByLabel("Cue group name", { exact: true }).fill("Surf");
  await page.getByLabel("Cue group name", { exact: true }).press("Enter");
  await button("Browse effects").click();
  await button("Thunder · Built-in").click();
  await button("Add to scene").click();
  const link = page.getByLabel("Play sound with this cue");
  // Reuse a manual sound. An existing loop is a separate track.
  await link.selectOption({ label: "1 · Thunder" });
  assert.equal(await link.inputValue(), saved.tracks[1].id);
  assert.equal(
    await link.locator('option[value="add:Thunder-loop"]').count(),
    0,
  );
  await link.selectOption({ label: "Add Waves" });
  const waveId = await link.inputValue();
  assert.notEqual(waveId, saved.tracks[0].id);
  await button("Undo").click();
  assert.equal(await link.inputValue(), saved.tracks[1].id);
  await link.selectOption({ label: "Add Waves" });
  await save.click();
  await page.waitForFunction(
    () => window.lastSavedScene?.visualCues?.[0]?.trackId,
  );
  const linked = await page.evaluate(() => window.lastSavedScene);
  assert.equal(linked.tracks.length, 3);
  assert.deepEqual(linked.tracks.slice(0, 2), saved.tracks);
  assert.equal(linked.visualCues[0].trackId, linked.tracks[2].id);
  assert.equal(linked.tracks[2].cutId, "Waves-loop");
  assert.equal(linked.tracks[2].groupId, saved.tracks[1].groupId);
  assert.equal(linked.tracks[2].loop, false);
  // Use the long built-in recording so an early pause is distinguishable
  // from reaching the end of the short default click fixture.
  const { readFile } = await import("node:fs/promises");
  const waves = await readFile(
    new URL("../../src-tauri/sounds/waves.m4a", import.meta.url),
  );
  await page.evaluate(
    (url) => {
      const Audio = window.Audio;
      const mediaUrl = window.mediaUrl;
      window.trialPlayers = [];
      window.Audio = function () {
        const player = new Audio();
        window.trialPlayers.push(player);
        return player;
      };
      window.mediaUrl = (path, scheme) =>
        path.includes("Waves-loop") ? url : mediaUrl(path, scheme);
      window.restoreTrial = () => {
        window.Audio = Audio;
        window.mediaUrl = mediaUrl;
      };
    },
    "data:audio/mp4;base64," + waves.toString("base64"),
  );
  const playing = () =>
    window.trialPlayers.some((p) => p.currentTime > 0.1 && !p.paused);
  const stopped = () => window.trialPlayers.every((p) => p.paused && !p.src);
  await button("Try here").click();
  await page.waitForFunction(playing);
  await button("Stop trial").click();
  await page.waitForFunction(stopped);
  await button("Try here").click();
  await page.waitForFunction(playing);
  await link.selectOption({ label: "1 · Thunder" });
  await button("Try here").waitFor();
  await page.waitForFunction(stopped);
  const players = await page.evaluate(() => window.trialPlayers.length);
  await button("Undo").click();
  assert.equal(await link.inputValue(), linked.tracks[2].id);
  assert.equal(await page.evaluate(() => window.trialPlayers.length), players);
  await button("2 s").click();
  await button("Try here").click();
  await page.waitForFunction(playing);
  await button("Try here").waitFor({ timeout: 4000 });
  await page.waitForFunction(stopped);
  await page.evaluate(async () => {
    window.changeVisualSeat(1, {
      mediaCapabilities: { audio: true },
    });
    await window.controller.poll();
  });
  await button("Preview for Screen 1").click();
  const preview = page.getByRole("dialog");
  const beforeGroup = await page.evaluate(() => window.trialPlayers.length);
  await button("Try all in Surf", preview).click();
  await preview
    .frameLocator('iframe[title^="Public frame"]')
    .first()
    .locator('#visual [data-effect="thunder"]')
    .waitFor();
  assert.equal(
    await page.evaluate(() => window.trialPlayers.length),
    beforeGroup,
    "Try all stays silent even with linked audio",
  );
  await button("Stop Surf", preview).click();
  await button(/Cue 1.*Try here/, preview).click();
  await page.waitForFunction(playing);
  await button(/Cue 1.*Stop/, preview).click();
  await page.waitForFunction(stopped);
  await button(/Cue 1.*Try here/, preview).click();
  await page.waitForFunction(playing);
  await button("Back to scene", preview).click();
  await page.waitForFunction(stopped);
  assert.equal(
    await page.evaluate(
      () =>
        window.actions.filter((cmd) => cmd.action === "triggerVisual").length,
    ),
    0,
  );
  await page.evaluate(() => window.restoreTrial());
  await button("Back to effects").click();
  await page.getByRole("tab", { name: "Scene", exact: true }).click();
  await button("Add item").click();
  await button("Video", page.getByRole("dialog")).click();
  const video = page.getByRole("dialog", { name: "Add video layer" });
  await video.getByText("Prepare a video in Media to use it here.").waitFor();
  await button("Open Media", video).click();
  const media = page.getByRole("dialog", { name: "Media" });
  await media.waitFor();
  assert.equal(await media.getByText(/^(Rain|Waves|Thunder)$/).count(), 0);
  console.log(
    "Built-in sounds follow audio groups and link to visuals as one-shots without changing loops",
  );
}

async function checkAudioWorkspace({ page, button }) {
  const scene = page.getByRole("tab", { name: "Scene", exact: true });
  const audio = page.getByRole("tab", { name: "Audio", exact: true });
  const mixer = page.getByRole("tabpanel", { name: "Audio" });
  const library = mixer.getByRole("region", { name: "Available tracks" });
  const adding = mixer.getByRole("tab", { name: "Add tracks" });
  const settings = mixer.getByRole("tab", { name: "Track settings" });
  const canvas = page.locator("[data-scene-canvas]");
  const caption = page.getByLabel("Visible text");
  // A clicked recording joins the bottom group, Cues, of an empty mix.
  const start = page.getByLabel("Cue trigger");
  const save = button("Save scene");
  const output = page.getByRole("region", { name: "On screen" });

  assert.equal(await scene.getAttribute("aria-selected"), "true");
  assert.equal(await button("Interact").count(), 0);
  await button("GM notes · private").click();
  await page.getByLabel("Private GM notes").fill("Keep the tide secret");
  await button("GM notes · private").click();
  assert.equal(await library.count(), 0);
  await caption.fill("Road at dusk");
  await unfold(page, "Position and size");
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
  // Recordings are added without choosing a type first.
  assert.equal(await library.getByRole("combobox").count(), 0);
  assert.ok(await settings.isDisabled());
  await library.getByText("Adds to Cues", { exact: true }).waitFor();
  await button(/river\.mp3/, library).click();
  await button(/coast\.mp4/, library).waitFor();
  await button(
    "river.mp3",
    mixer.getByRole("region", { name: "Cues group" }),
  ).waitFor();
  assert.equal(await page.getByRole("dialog").count(), 0);
  await settings.click();
  assert.ok(!(await library.isVisible()));
  assert.equal(await start.inputValue(), "");
  await start.selectOption("show");
  // Replacements reuse the library's eligibility rules and keep the
  // channel settings. Undo must restore the previous recording.
  const inspector = mixer.getByLabel("Track inspector");
  await button("Replace", inspector).click();
  const replace = page.getByRole("dialog", { name: "Replace playback copy" });
  await button(/coast\.mp4/, replace).click();
  assert.equal(
    await inspector.getByLabel("Soundboard name").inputValue(),
    "coast.mp4",
  );
  assert.equal(await start.inputValue(), "show");
  await button("Undo").click();
  assert.equal(
    await inspector.getByLabel("Soundboard name").inputValue(),
    "river.mp3",
  );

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
  assert.equal(await start.inputValue(), "");
  await button("Redo").click();
  assert.equal(await start.inputValue(), "show");
  await button("Undo").click();
  assert.equal(await start.inputValue(), "");
  // Only automatic cues join the mix audition below.
  await button("Redo").click();

  // Settings must remain accessible as the sidebars collapse.
  for (const width of [897, 390]) {
    await page.setViewportSize({ width, height: 820 });
    await button("Mute river.mp3", mixer).click();
    await button("Unmute river.mp3", mixer).click();
    await settings.click();
    await start.waitFor();
    await adding.click();
    assert.ok(await library.isVisible());
    const tracks = button("Tracks", mixer);
    assert.equal(await tracks.isVisible(), width === 390);
    if (width === 390) {
      const before = await output.boundingBox();
      await tracks.click();
      assert.deepEqual(await output.boundingBox(), before);
      const search = await library.getByLabel("Find a recording").boundingBox();
      assert.ok(
        search.y >= (await mixer.boundingBox()).y &&
          search.y + search.height <= before.y,
      );
    }
    assert.ok(await library.evaluate((el) => el.scrollWidth <= el.clientWidth));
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
  assert.equal(saved.version, 14);
  assert.equal(saved.items[0].text, "Road at dusk");
  assert.equal(saved.notes, "Keep the tide secret");
  assert.equal(saved.tracks[0].clipId, "river");
  assert.equal(saved.tracks[0].muted, false);
  assert.equal(saved.tracks[0].cueEvent, "show");
  assert.deepEqual(
    saved.audioGroups.map((g) => g.name),
    ["Music", "Ambience", "Cues"],
  );
  assert.equal(saved.tracks[0].groupId, saved.audioGroups[2].id);
  console.log(
    "Scene and Audio share drafts, history and screen controls across widths",
  );
}

async function checkMediaEligibility({ page, open, button }) {
  await open(1280, "media");
  await fromLibraryMenu(page, "Media · 1");
  const dialog = page.getByRole("dialog", { name: "Media" });
  await page.evaluate(() => window.pickedFiles.push("dawn.mp4", "rain.mp3"));
  await button("Import files", dialog).click();
  await dialog.getByLabel("Preview rain.mp3").waitFor();
  await button("Prepare for scenes", dialog).click();
  await button("Preview copy", dialog).waitFor();
  await selectFile(dialog, "dawn");
  await dialog
    .locator("summary")
    .filter({ hasText: "Trim & soundtrack" })
    .click();
  await dialog.getByLabel("Soundtrack").selectOption("-1");
  await button("Prepare for scenes", dialog).click();
  await button("Preview copy", dialog).waitFor();
  await chosen(dialog)
    .filter({ hasText: /Ready/ })
    .waitFor({ state: "attached" });
  await button("Close", dialog).click();

  // The ready audio copy takes precedence over an earlier silent video,
  // even though the original movie has sound and can be prepared again.
  await page.getByRole("tab", { name: "Audio", exact: true }).click();
  await button(
    "Open Media",
    page.getByRole("region", { name: "Available tracks" }),
  ).click();
  assert.equal(await selectedFile(dialog), "rain");
  await button("Add track", dialog).waitFor();
  await row(dialog, "dawn")
    .filter({ hasText: /No sound/ })
    .waitFor({ state: "attached" });
  await selectFile(dialog, "dawn");
  await chosen(dialog)
    .filter({ hasText: /No sound/ })
    .waitFor({ state: "attached" });
  await dialog.getByText("This copy has no sound.").waitFor();
  assert.equal(await button("Add track", dialog).count(), 0);
  await button("Close", dialog).click();
}

async function checkMediaReferences({ page, open, button }) {
  await open(1280, "media&picture");
  await page.evaluate(() => {
    const project = window.project;
    window.project = async (input) => {
      if (input.action === "inspect")
        return {
          ...(await project({ action: "layer", item: { kind: "image" } })),
          revision: "original",
        };
      if (input.action === "remove") {
        window.pictureRemoval = input;
        window.pictureList = [];
        return;
      }
      const result = await project(input);
      if (input.action === "list") {
        const ferry = result.scenes.find((scene) => scene.id === "ferry");
        result.trash = [
          {
            ...ferry,
            id: "deleted",
            name: "Old harbour",
            revision: window.trashRevision ?? "old",
            items: [{ ...ferry.items[0], hidden: true }],
            tracks: [{ clipId: "lost", cutId: "used" }],
          },
        ];
      }
      return result;
    };
    window.clips.push({
      ...window.clips[0],
      id: "damaged",
      name: "damaged.mp3",
      unreadableCuts: ["broken.md"],
    });
    window.dispatchEvent(new Event("focus"));
  });
  await fromLibraryMenu(page, "Media · 3");
  const dialog = page.getByRole("dialog", { name: "Media" });
  // The list is alphabetical: damaged.mp3, lost.mp3, Picture.
  assert.equal(await selectedFile(dialog), "damaged");
  await selectFile(dialog, "pic");
  await dialog
    .getByText("Last ferry · Recently deleted · Old harbour", { exact: true })
    .waitFor();
  await button("Delete picture", dialog).click();
  const confirm = button("Delete picture permanently", dialog);
  await confirm.waitFor();
  // Editing a recoverable scene invalidates the old confirmation.
  await page.evaluate(() => {
    window.trashRevision = "new";
    window.dispatchEvent(new Event("focus"));
  });
  await button("Delete picture", dialog).click();
  await confirm.click();
  await dialog.getByText(/campaign copy is missing/).waitFor();
  const request = await page.evaluate(() => window.pictureRemoval);
  assert.deepEqual(request.references, [["ferry", "second"]]);
  assert.deepEqual(request.trashReferences, [["deleted", "new"]]);
  await dialog
    .getByText("Recently deleted · Old harbour", { exact: true })
    .waitFor();
  assert.ok(await button("Delete original", dialog).isDisabled());
  await selectFile(dialog, "damaged");
  await dialog.getByText("broken.md").waitFor();
  // Unreadable records block deletion: the button stays, disabled, with why.
  assert.ok(await button("Delete original", dialog).isDisabled());
  await dialog
    .getByText("Unreadable playback records prevent deletion.", {
      exact: true,
    })
    .waitFor();

  // Only the specific playback copy used by the deleted scene is blocked.
  await page.evaluate(() => {
    window.clips[0].cuts = ["used", "unused"].map((id) => ({
      id,
      revision: id,
      video: false,
      audioTrack: 0,
      approved: true,
      status: "ready",
      startMs: 0,
      endMs: 960,
      size: 1024,
    }));
    window.dispatchEvent(new Event("focus"));
  });
  await selectFile(dialog, "lost");
  await manageCopy(dialog, "used");
  assert.ok(await button("Delete copy", card(dialog, "used")).isDisabled());
  // Escape closes the open menu, which covers the next card.
  await page.keyboard.press("Escape");
  await dialog.waitFor();
  await manageCopy(dialog, "unused");
  assert.equal(await button("Delete copy", card(dialog, "used")).count(), 0);
  assert.ok(await button("Delete copy", card(dialog, "unused")).isEnabled());
}

async function checkMediaFilterDeletion({ page, open, button }) {
  await open(1280, "media");
  await fromLibraryMenu(page, "Media · 1");
  const media = page.getByRole("dialog", { name: "Media" });
  const kinds = media.getByRole("group", { name: "Kind" });
  await page.evaluate(() => window.pickedFiles.push("rain.mp3", "clouds.mp4"));
  await button("Import files", media).click();
  await media.getByLabel("Preview clouds.mp4").waitFor();
  await button(/^Video/, kinds).click();
  const rain = row(media, "rain");
  assert.equal(await rain.count(), 0);

  // Deleting the last video keeps the tab, now empty, with a way back to
  // every file. The remaining recordings stay searchable.
  await button("Delete original", media).click();
  await button("Delete clip permanently", media).click();
  await button("Video 0", kinds).waitFor();
  await media.getByText("No video yet.").waitFor();
  assert.equal(await rain.count(), 0);
  await button("Show all files", media).click();
  await rain.waitFor();
  assert.equal(
    await button(/^All/, kinds).getAttribute("aria-pressed"),
    "true",
  );
  await button("Delete original", media).click();
  await button("Remove missing clip", media).click();
  await media.getByLabel("Preview rain.mp3").waitFor();
  await rain.waitFor();
  await media.getByLabel("Search by filename").fill("rain");
  assert.equal(await rows(media).count(), 1);
}

// The library lists every file with its state, filtered by kind, state and
// name, and moves through the list from the keyboard.
async function checkMediaList({ page, open, button }) {
  await open(1280, "media&picture");
  await page.evaluate(() => {
    const ready = (id, extra) => ({
      id,
      revision: id,
      video: false,
      audioTrack: 0,
      approved: true,
      status: "ready",
      startMs: 0,
      endMs: 960,
      size: 1024,
      ...extra,
    });
    const base = window.clips[0];
    window.pictureList.push({
      id: "map",
      name: "Map",
      revision: "m",
      approved: false,
    });
    window.clips.push(
      {
        ...base,
        id: "bells",
        name: "bells.mp3",
        status: "ready",
        cuts: [ready("b")],
      },
      { ...base, id: "drums", name: "drums.mp3", status: "ready" },
      {
        ...base,
        id: "fog",
        name: "fog.mp4",
        extension: "mp4",
        codec: "H.264 + AAC",
        audioTracks: 1,
        status: "ready",
        cuts: [
          ready("f", {
            video: true,
            videoCodec: "avc1.42C028",
            videoTiming: { lastSampleMs: 920, mediaEndMs: 960 },
            approved: false,
          }),
        ],
      },
    );
    window.dispatchEvent(new Event("focus"));
  });
  await fromLibraryMenu(page, "Media · 6");
  const dialog = page.getByRole("dialog", { name: "Media" });
  const kinds = dialog.getByRole("group", { name: "Kind" });
  const ids = () =>
    rows(dialog).evaluateAll((all) => all.map((node) => node.dataset.id));

  // Every file is listed alphabetically with its kind and state.
  await rows(dialog).nth(5).waitFor();
  assert.deepEqual(await ids(), [
    "bells",
    "drums",
    "fog",
    "lost",
    "map",
    "pic",
  ]);
  const states = {
    bells: /Audio · 0:01[\s\S]*Ready/,
    drums: /Audio[\s\S]*Needs preparing/,
    fog: /Video[\s\S]*Private/,
    lost: /Audio[\s\S]*Missing/,
    map: /Picture[\s\S]*Private/,
    pic: /Picture[\s\S]*Available/,
  };
  for (const [id, state] of Object.entries(states))
    await row(dialog, id)
      .filter({ hasText: state })
      .waitFor({ state: "attached" });

  // Kind tabs count what the search and state filter leave.
  for (const name of ["All 6", "Pictures 2", "Audio 3", "Video 1"])
    await button(name, kinds).waitFor();
  assert.equal(
    await button("All 6", kinds).getAttribute("aria-pressed"),
    "true",
  );
  await button("Pictures 2", kinds).click();
  assert.deepEqual(await ids(), ["map", "pic"]);
  await button("Video 1", kinds).click();
  assert.deepEqual(await ids(), ["fog"]);
  await button("All 6", kinds).click();

  const state = dialog.getByLabel("State");
  await state.selectOption("prepare");
  assert.deepEqual(await ids(), ["drums"]);
  await button("Audio 1", kinds).waitFor();
  await state.selectOption("warning");
  assert.deepEqual(await ids(), ["lost"]);
  await state.selectOption("private");
  assert.deepEqual(await ids(), ["fog", "map"]);
  await state.selectOption("ready");
  assert.deepEqual(await ids(), ["bells", "pic"]);
  await state.selectOption("any");

  const search = dialog.getByLabel("Search by filename");
  await search.fill("  BELL ");
  assert.deepEqual(await ids(), ["bells"]);
  await button("All 1", kinds).waitFor();
  await button("Pictures 0", kinds).waitFor();
  await search.fill("");

  // Clicking selects; the detail follows the selection.
  await selectFile(dialog, "drums");
  assert.equal(await selectedFile(dialog), "drums");
  await dialog.getByRole("heading", { name: "drums.mp3" }).waitFor();
  await button("Prepare for scenes", dialog).waitFor();

  // Arrows move focus through the list; Enter selects.
  await row(dialog, "drums").focus();
  const focused = () =>
    page.evaluate(() => document.activeElement?.getAttribute("data-id"));
  await page.keyboard.press("ArrowDown");
  assert.equal(await focused(), "fog");
  assert.equal(await selectedFile(dialog), "drums");
  await page.keyboard.press("Enter");
  assert.equal(await selectedFile(dialog), "fog");
  await dialog.getByRole("heading", { name: "fog.mp4" }).waitFor();
  await page.keyboard.press("End");
  assert.equal(await focused(), "pic");
  await page.keyboard.press("Home");
  assert.equal(await focused(), "bells");
  await page.keyboard.press("ArrowUp");
  assert.equal(await focused(), "bells");
  // Typing on the list searches.
  await page.keyboard.type("ma");
  assert.equal(await search.inputValue(), "ma");
  assert.deepEqual(await ids(), ["map"]);
  await search.press("ArrowDown");
  assert.equal(await focused(), "map");
  await page.keyboard.press(" ");
  assert.equal(await selectedFile(dialog), "map");
  await search.fill("");

  // A running job shows as a strip above the list and detail.
  await page.evaluate(() => window.pickedFiles.push("three-hours.mp4"));
  await button("Import files", dialog).click();
  const strip = dialog
    .getByRole("status")
    .filter({ hasText: "Importing files" });
  await strip.getByText("three-hours.mp4").waitFor();
  await strip.getByText(/20%/).waitFor();
  assert.equal(
    await strip.getByLabel("File progress").getAttribute("value"),
    "20",
  );
  await page.evaluate(() => window.importProgress(64));
  await strip.getByText(/64%/).waitFor();
  // The list stays browsable while the job runs.
  await selectFile(dialog, "bells");
  assert.equal(await selectedFile(dialog), "bells");
  await button("Cancel import", strip).click();
  await strip.waitFor({ state: "detached" });
  await dialog.getByText("Import cancelled").waitFor();
}

export async function checkSceneMedia({ page, open, button }) {
  await open(1280);
  assert.equal(await page.getByRole("tab", { name: "Audio" }).count(), 0);
  await fromLibraryMenu(page, "Pictures · 0");
  await button("Import picture").waitFor();
  assert.equal(await button("Import files").count(), 0);
  assert.equal(await button("Import from YouTube").count(), 0);
  await checkLargeMedia({ page, open, button });
  await checkYouTubeImport({ page, open, button });
  await checkMediaRefresh({ page, open, button });
  await checkMediaEligibility({ page, open, button });
  await checkMediaFilterDeletion({ page, open, button });
  await checkMediaList({ page, open, button });
  await checkMediaReferences({ page, open, button });
  await checkWholeVideo({ page, open, button });
  await checkVideoTrial({ page, open, button });
  await checkBackgroundMedia({ page, open, button });
  await checkEmptyAudioLayout({ page, open, button });
  await checkBuiltInSounds({ page, open, button });
  await checkCueLoopRange({ page, open, button });

  // Opening a TV copy resets the workspace to a private Scene.
  await open(1280, "media");
  const audioTab = page.getByRole("tab", { name: "Audio", exact: true });
  await audioTab.click();
  await openTvCopy(page, button);
  await page.locator("[data-scene-canvas]").waitFor();
  assert.ok(await audioTab.isEnabled());

  await open(1280, "media");
  await fromLibraryMenu(page, "Media · 1");
  const dialog = page.getByRole("dialog", { name: "Media" });
  const pick = async (files, name = "Import files") => {
    await page.evaluate((paths) => window.pickedFiles.push(...paths), files);
    await button(name, dialog).click();
  };
  await dialog.getByText(/campaign copy is missing/).waitFor();
  assert.equal(await dialog.locator("audio,video").count(), 0);
  await pick(["lost.mp3"], "Relink file");
  await dialog.getByText("File relinked").waitFor();
  await dialog.getByLabel("Preview lost.mp3").waitFor();
  assert.equal(await selectedFile(dialog), "lost");

  await pick(["river.mp3", "broken.mp4", "river.mp3", "coast.mp4"]);
  await dialog.getByText(/2 imported · 1 duplicate reused/).waitFor();
  await dialog.getByText(/broken.mp4.*Unsupported codec/).waitFor();
  await dialog.getByText(/^3 items · /).waitFor();
  assert.equal(await rows(dialog).count(), 3);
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
  // Browsing must leave the current preview intact until a file is chosen.
  // A narrow window shows the file, then the list behind "All files".
  await page.setViewportSize({ width: 390, height: 820 });
  const search = dialog.getByLabel("Search by filename");
  const kinds = dialog.getByRole("group", { name: "Kind" });
  assert.ok(!(await search.isVisible()));
  await button("All files", dialog).click();
  await search.fill("  RIVER  ");
  await button(/^Video/, kinds).click();
  await dialog.getByText("No matching files").waitFor();
  await button(/^Audio/, kinds).click();
  await row(dialog, "river")
    .filter({ hasText: /Needs preparing/ })
    .waitFor({ state: "attached" });
  // coast.mp4 is filtered out of the list but stays the selected file.
  assert.equal(await chosen(dialog).count(), 0);
  await dialog
    .locator("h3", { hasText: "coast.mp4" })
    .waitFor({ state: "attached" });
  await checkPlayer(video, "video");
  assert.ok(
    await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
  );
  // Escape clears the search before it closes Media.
  await search.press("Escape");
  assert.equal(await search.inputValue(), "");
  await dialog.waitFor();
  await search.fill("river");
  await search.press("Enter");
  assert.equal(await selectedFile(dialog), "river");
  await dialog.getByLabel("Preview river.mp3").waitFor();
  assert.ok(!(await search.isVisible()));
  await page.setViewportSize({ width: 1280, height: 820 });
  // The search and kind stay as left until cleared.
  assert.equal(await search.inputValue(), "river");
  await search.fill("");
  await button(/^All/, kinds).click();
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
  await selectFile(dialog, "coast");
  await page.waitForFunction(() => window.audition.paused);

  // Tauri reports window-wide drops. Anywhere on Media accepts them; the
  // window's corner, outside the dialog, does not.
  await dialog.getByText(/^Drop files anywhere/).evaluate((zone) => {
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
  // The list stays browsable during a job; actions on files wait for it.
  assert.ok(await button("Delete original", dialog).isDisabled());
  assert.ok(await button("Import files", dialog).isDisabled());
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
  assert.equal(await rows(dialog).count(), 4);

  await button("Delete original", dialog).click();
  await button("Cancel", dialog).click();
  assert.equal(await selectedFile(dialog), "town");
  await button("Delete original", dialog).click();
  await button("Delete clip permanently", dialog).click();
  await dialog.getByText(/^3 items · /).waitFor();
  assert.equal(await row(dialog, "town").count(), 0);
  await button("Close", dialog).click();
  await libraryMenuHas(page, "Media · 3");
  await button("Add item").click();
  await button("Image", page.getByRole("dialog")).click();
  await button("Import or review pictures").click();
  await button("Import picture").waitFor();
  // Screen pictures never lists recordings or video.
  assert.equal(await page.locator('[data-id="river"]').count(), 0);
  await page.getByText("No screen pictures yet").waitFor();
  assert.equal(await button("Import from YouTube").count(), 0);
  assert.equal(await page.locator("audio,video").count(), 0);
  await button("Close").click();
  await button("Close").click();
  await fromLibraryMenu(page, "Media · 3");
  await selectFile(dialog, "river");
  await button("Prepare for scenes", dialog).click();
  await button("Preview copy", dialog).waitFor();
  assert.equal(await dialog.locator("audio").count(), 1);
  assert.equal(await button("Approve for screens", dialog).count(), 0);
  await button("Manage copy", dialog).click();
  await button("Revoke screen access", dialog).click();
  await button("Enable for scenes", dialog).waitFor();
  await chosen(dialog)
    .filter({ hasText: /Private/ })
    .waitFor({ state: "attached" });
  await button("Close", dialog).click();
  await audioTab.click();
  const picker = page.getByRole("region", { name: "Available tracks" });
  assert.equal(await button(/river\.mp3/, picker).count(), 0);
  await picker.getByLabel("Find a recording").fill("river");
  await button("river.mp3 Open in Media", picker).click();
  assert.equal(await selectedFile(dialog), "river");
  assert.equal(await button("Add track", dialog).count(), 0);
  await button("Enable for scenes", dialog).click();
  await button("Add track", dialog).waitFor();
  await button("Close", dialog).click();
  assert.equal(
    await picker.getByLabel("Find a recording").inputValue(),
    "river",
  );
  await button(/river\.mp3/, picker).waitFor();
  await button("Open Media", picker).click();
  assert.equal(await selectedFile(dialog), "river");
  await button("Add track", dialog).click();
  // The new track joins the bottom group, Cues, of this empty mix. It is
  // selected, but the list stays open for the next one.
  const added = page.getByLabel("Soundboard name");
  await added.waitFor({ state: "attached" });
  assert.equal(await added.inputValue(), "river.mp3");
  assert.ok(await picker.isVisible());
  await button("Undo").click();
  await page.getByRole("tab", { name: "Scene", exact: true }).click();
  await button("Add item").click();
  await button("Video", page.getByRole("dialog")).click();
  const layers = page.getByRole("dialog", { name: "Add video layer" });
  const findVideo = layers.getByLabel("Find a video");
  await findVideo.fill("river");
  await layers.getByText("No matches").waitFor();
  await findVideo.fill("coast");
  await button("Open Media", layers).click();
  assert.equal(await selectedFile(dialog), "coast");
  await dialog
    .locator("summary")
    .filter({ hasText: "Trim & soundtrack" })
    .click();
  await dialog.getByLabel("Soundtrack").selectOption("1");
  await dialog.getByLabel("Start in seconds").fill("0.1");
  await button("Prepare for scenes", dialog).click();
  await button("Preview copy", dialog).waitFor();
  await chosen(dialog)
    .filter({ hasText: /Ready/ })
    .waitFor({ state: "attached" });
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
  assert.equal(await findVideo.inputValue(), "coast");
  await button(/coast\.mp4.*audio 2/, layers).waitFor();
  await button("Close", layers).click();
  await checkAudioWorkspace({ page, button });
  await checkPrivateMix({ page, button });
  // Save mix reads the current file again and applies chosen channels only.
  await page.evaluate(() => {
    const saved = window.lastSavedScene;
    const status = window.controller.state.getState().status;
    const playback = {
      id: "river-playback",
      hasAudio: true,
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
      audioGroups: saved.audioGroups
        .filter((g) => g.id === saved.tracks[0].groupId)
        .map((g) => ({ ...g, positionMs: 200, paused: false })),
      controller: null,
      tracks: [
        {
          ...saved.tracks[0],
          hasAudio: true,
          lowerDuringCues: false,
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
  await page.getByText(/Applied to this draft/).waitFor();
  assert.equal(await trackLevel.inputValue(), "35");
  assert.equal(
    await mixer.getByRole("slider", { name: "Scene volume" }).inputValue(),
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
  await button("Scene options").click();
  await page.getByRole("menuitem", { name: "Duplicate scene" }).click();
  await page.waitForFunction(() =>
    window.lastSavedScene?.name.endsWith("(copy)"),
  );
  await fromLibraryMenu(page, "Media · 3");
  await selectFile(dialog, "river");
  // The file's details and its copy card both name every using scene.
  await dialog
    .locator("dd")
    .getByText(/^Hill road, Hill road \(copy\)/)
    .waitFor();
  await dialog.getByText(/Used in Hill road, Hill road \(copy\)/).waitFor();
  await button("Manage copy", dialog).click();
  assert.equal(await button("Delete copy", dialog).isDisabled(), true);
  await button("Close").click();
  await button("New scene").click();
  const create = page.getByRole("dialog", { name: "New scene" });
  await create.getByPlaceholder("The Lantern Inn").fill("Harbour");
  await button("Video", create).click();
  await button(/Portrait/, create).click();
  await button("Open Media", create).click();
  assert.equal(await selectedFile(dialog), "coast");
  await row(dialog, "river")
    .filter({ hasText: /Audio only/ })
    .waitFor({ state: "attached" });
  await selectFile(dialog, "river");
  await chosen(dialog)
    .filter({ hasText: /Audio only/ })
    .waitFor({ state: "attached" });
  await dialog.getByText("Choose a video for this layer.").waitFor();
  assert.equal(await button("Use video", dialog).count(), 0);
  await selectFile(dialog, "coast");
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
  await inspector.getByLabel("Include soundtrack").uncheck();
  await audioTab.click();
  await mixer.waitFor();
  assert.equal(
    await mixer.getByRole("slider", { name: "Scene volume" }).count(),
    0,
  );
  await page.getByRole("tab", { name: "Scene", exact: true }).click();
  await inspector.getByLabel("Include soundtrack").check();
  await inspector.getByLabel("Video timeline").press("ArrowRight");
  await button("Use as poster").click();
  await background.press("Alt+ArrowLeft");
  assert.equal(await page.getByLabel("Width %").inputValue(), "99");
  await button("Edit soundtrack").click();
  await mixer.waitFor();
  assert.equal(await page.getByLabel("Video timeline").isVisible(), false);
  assert.equal(await mixer.getByLabel("Track start").count(), 0);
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
  await button("Hide coast.mp4", inspector).click();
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
  const display = (dialog) =>
    dialog.frameLocator('iframe[title^="Public frame"]');
  const singlePreview = page.getByRole("dialog", {
    name: "Private preview for Screen 1",
  });
  await button("Preview for Screen 1").click();
  await display(singlePreview).getByLabel("Poster for coast.mp4").waitFor();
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
  assert.equal(await display(singlePreview).locator("video").count(), 0);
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
  await display(review).first().getByLabel("Poster for coast.mp4").waitFor();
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
  assert.equal(await display(review).first().locator("video").count(), 0);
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
  await checkVideoLayers({ page, button, inspector, canvas, routing, review });
  await checkNowPlaying({ page, open, button });
  await checkNowPlayingLayout({ page, open, button });
  await checkMixerScroll({ page, open, button });
  await checkPlaybackStability({ page, open, button });
  await checkSceneSwitchLayout({ page, open, button });
  await checkNowPlayingScroll({ page, open, button });
  await checkPlayOrder({ page, open, button });
  await checkQueueIsolation({ page, open, button });
  await checkLiveMap({ page, open, button });
}

async function checkVideoLayers({
  page,
  button,
  inspector,
  canvas,
  routing,
  review,
}) {
  // Reusing a cut must still give the two videos independent layer identities.
  await button("Add item").click();
  await button("Video", page.getByRole("dialog")).click();
  await button(/coast\.mp4/, page.getByRole("dialog")).click();
  const layers = inspector.getByRole("group", { name: "Scene layers" });
  await button("Video 1 · coast.mp4", canvas).waitFor();
  await button("Video 2 · coast.mp4", canvas).waitFor();
  await button("Lock Video 1 · coast.mp4", layers).click();
  assert.ok(await button("Hide Video 1 · coast.mp4", layers).isDisabled());
  await button("Unlock Video 1 · coast.mp4", layers).click();
  await button("Hide Video 1 · coast.mp4", layers).click();
  assert.equal(await canvas.locator("video").count(), 1);
  assert.equal(
    await button("Video 2 · coast.mp4", layers).getAttribute("aria-pressed"),
    "true",
  );
  await button("Reveal Video 1 · coast.mp4", layers).click();
  const ending = inspector.getByRole("combobox", { name: "At end" });
  assert.equal(await ending.inputValue(), "loop");
  await ending.selectOption("poster");
  assert.equal(
    await inspector.getByText("Loop range", { exact: true }).count(),
    0,
  );
  await button("Undo").click();
  assert.equal(await ending.inputValue(), "loop");
  await unfold(page, "Position and size");
  await inspector
    .locator("summary")
    .filter({ hasText: /^Playback/ })
    .click();
  assert.ok(!(await ending.isVisible()));
  assert.ok(await inspector.getByLabel("Width %").isVisible());
  await inspector
    .locator("summary")
    .filter({ hasText: /^Playback/ })
    .click();
  await inspector.getByLabel("Include soundtrack").check();
  await button("Preview for all screens").click();
  await routing.getByText("Video 1 · coast.mp4").waitFor();
  await routing.getByText("Video 2 · coast.mp4").waitFor();
  await button("Cancel", routing).click();
  await inspector.getByLabel("Include soundtrack").uncheck();
  await inspector.getByLabel("Track name").fill("Inset");
  await inspector.getByLabel("Track name").blur();
  const inset = canvas.getByRole("button", {
    name: "Video 2 · Inset",
    exact: true,
  });
  await inset.waitFor();
  assert.equal(await canvas.locator("video").count(), 2);
  assert.equal(
    await inspector.getByLabel("Include soundtrack").isChecked(),
    false,
  );
  assert.equal(await inspector.getByLabel("Width %").inputValue(), "40");
  await inset.press("Alt+ArrowLeft");
  assert.equal(await inspector.getByLabel("Width %").inputValue(), "39");
  await button("Send video backward", inspector).click();
  assert.equal(
    await canvas.locator("video").first().getAttribute("aria-label"),
    "Poster for Inset",
  );
  await button("Bring video forward", inspector).click();
  await button("Hide Video 2 · Inset", layers).click();
  assert.equal(await canvas.locator("video").count(), 1);
  await button("Reveal Video 2 · Inset", layers).click();
  await button("Video 1 · coast.mp4", inspector).click();
  assert.equal(await inspector.getByLabel("Width %").inputValue(), "99");
  assert.equal(
    await inspector.getByLabel("Include soundtrack").isChecked(),
    true,
  );
  await button("Video 2 · Inset", inspector).click();
  await button("Edit soundtrack", inspector).click();
  await button("Edit video", page.getByLabel("Track inspector")).click();
  assert.equal(await inspector.getByLabel("Track name").inputValue(), "Inset");
  await button("Save scene").click();
  await page.waitForFunction(
    () => window.lastSavedScene?.tracks?.[1]?.name === "Inset",
  );
  const tracks = await page.evaluate(() => window.lastSavedScene.tracks);
  assert.notEqual(tracks[0].id, tracks[1].id);
  assert.equal(tracks[0].cutId, tracks[1].cutId);
  assert.equal(tracks[1].video.rect[2], 0.39);
  // Use one set of video layers per shape, while retaining each receiver's
  // exact dimensions and name on the shared preview.
  const landscape = [
    [1280, 720],
    [1920, 1080],
  ];
  const preview = async (sizes) => {
    await page.evaluate((sizes) => window.setScreenSizes(sizes), sizes);
    await button("Preview for all screens").click();
    await routing.getByText("All videos · 2").waitFor();
    await button("Review preview", routing).click();
    const frames = review.locator('iframe[title^="Public frame"]');
    await frames.first().waitFor();
    for (const frame of await frames.all()) {
      const display = frame.contentFrame();
      await display.getByLabel("Poster for Inset").waitFor();
      await display.getByLabel("Poster for coast.mp4").waitFor();
      assert.equal(await display.locator("#film video").count(), 2);
    }
  };
  const captions = review.locator("figcaption");
  const shared = "Screen 1 (1280×720), Screen 2 (1920×1080)";
  await preview(landscape);
  assert.deepEqual(await captions.allTextContents(), [shared]);
  assert.equal(
    await review.locator('iframe[title^="Public frame"]').count(),
    1,
  );
  await button("Close", review).click();
  await preview([...landscape, [720, 1280]]);
  assert.deepEqual(await captions.allTextContents(), [
    shared,
    "Screen 3 (720×1280)",
  ]);
  assert.equal(
    await review.locator('iframe[title^="Public frame"]').count(),
    2,
  );
  await button("Close", review).click();
  await button("Remove track", inspector).click();
  assert.equal(await canvas.locator("video").count(), 1);
  await button("Undo").click();
  assert.equal(await canvas.locator("video").count(), 2);
  console.log(
    "Multiple video layers retain geometry, order, selection and independent sound",
  );
}

export async function checkNowPlaying({ page, open, button }) {
  const panel = page.getByRole("dialog", { name: "Now playing" });
  // The scene view controls every screen playing the scene. One screen at a
  // time, each channel, restart, seek and take over are in All channels.
  const channels = panel.getByRole("region", { name: "All channels" });
  const openChannels = () =>
    button("All channels", panel)
      .click()
      .then(() => channels.waitFor());
  const toScene = () => button("Back to scene", panel).click();
  const selection = channels.getByLabel("Playback group or screen");
  // Live volume for one screen, in All channels.
  const master = channels.getByRole("slider", { name: "Live volume" });
  // Live volume for every screen playing the scene, in the scene view.
  const live = panel
    .getByRole("group", { name: "Scene volumes" })
    .getByRole("slider", { name: "Live volume" });
  const command = () =>
    page.evaluate(() =>
      window.actions.findLast((a) => a.action === "playback"),
    );
  await open(1280, "media&mix");
  await page.evaluate(() => {
    const { state } = window.controller;
    const status = structuredClone(state.getState().status);
    const mix = status.screens[0].playback;
    const music = status.screens[1].playback.tracks[1];
    mix.tracks = [
      { ...music, playlistStartMs: 0 },
      { ...music, id: "ferry", name: "Ferry song", playlistStartMs: 3600 },
    ];
    mix.seekMaxMs = 6800;
    mix.audioGroups = [
      {
        id: music.groupId,
        name: "Songs",
        mode: "playlist",
        playlistDurationMs: 6800,
        repeat: true,
        level: 1,
        paused: false,
        positionMs: 7050,
      },
    ];
    state.setState({ status });
  });
  await button("Now playing").click();
  await openChannels();
  const playlist = channels.getByLabel("Songs playlist track");
  // The screens' playlists differ, so choose one screen first.
  assert.equal(await playlist.count(), 0);
  await selection.selectOption({ label: "Screen 1" });
  assert.equal(await playlist.inputValue(), "theme");
  assert.equal(
    await channels.getByLabel("Seek entire scene").inputValue(),
    "0.25",
  );
  await playlist.selectOption("ferry");
  const jump = await command();
  assert.equal(jump.target, 1);
  assert.equal(jump.playback.op, "groupSeek");
  assert.equal(jump.playback.trackId, "theme-music");
  assert.equal(jump.presentationId, "shared-show");
  assert.equal(jump.playback.value, 3600);
  await channels.getByLabel("Seek entire scene").press("ArrowRight");
  const seek = await command();
  assert.equal(seek.playback.op, "seek");
  assert.equal(seek.playback.value, 260);
  await button("Close", panel).click();
  await open(390, "media&mix&audioGroups");
  await button("Now playing").click();
  // The cells' detail lines are text. Tracks are chosen in All channels.
  const volumes = panel.getByRole("group", { name: "Scene volumes" });
  assert.equal(await volumes.locator("select").count(), 0);
  const weather = volumes.getByRole("group", { name: "Weather" });
  assert.equal(await weather.getByRole("button").count(), 1);
  assert.equal(
    await volumes
      .getByRole("group", { name: "Music" })
      .getByRole("button")
      .count(),
    3,
  );
  await volumes.getByText("Inn theme · 1 of 2").waitFor();
  await weather.getByText("Light rain", { exact: true }).waitFor();
  assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth));
  const checkControl = async (label, op, id, value, area = panel) => {
    await button(label, area).click();
    const { playback } = await command();
    assert.equal(playback.op, op);
    assert.equal(playback.trackId, id);
    if (value != null) assert.equal(playback.value ?? playback.muted, value);
  };
  await checkControl("Next track in Music", "groupSeek", "songs", 3200);
  await checkControl("Pause Weather", "groupPause", "bed", true);
  await checkControl("Stop Door creak", "stopCue", "creak");
  await checkControl(/^Door creak/, "trigger", "creak");
  await panel.getByRole("slider", { name: "Music volume" }).press("ArrowLeft");
  assert.equal((await command()).playback.op, "group");
  assert.equal((await command()).playback.trackId, "songs");
  await openChannels();
  assert.equal(await channels.getByText("Group levels").count(), 0);
  const queue = channels.getByLabel("Music playlist track");
  assert.equal(await queue.inputValue(), "theme");
  assert.ok(await queue.isEnabled(), "Films must not disable group seeking");
  await queue.selectOption("last");
  assert.equal((await command()).playback.op, "groupSeek");
  assert.equal((await command()).playback.value, 3200);
  // One recording is reused in two groups. Identify both channels.
  const rain = channels.getByRole("group", {
    name: "Weather · Light rain",
    exact: true,
  });
  for (const name of ["Music · Light rain", "Weather · Light rain"]) {
    const channel = channels.getByRole("group", { name, exact: true });
    await channel.getByText("Light rain", { exact: true }).waitFor();
    // Enabled once the track jump above is confirmed.
    await channel
      .getByRole("slider", { name: "Level" })
      .and(page.locator(":enabled"))
      .waitFor();
  }
  // Rain muted on Screen 1 only. All screens must identify the difference
  // and apply the same mute to both speakers.
  await selection.selectOption({ label: "Screen 1" });
  await checkControl("Mute", "mute", "rain", true, rain);
  assert.equal((await command()).target, 1);
  await selection.selectOption({ label: "All screens" });
  const rainMute = button("Mute", rain);
  assert.equal(await rainMute.getAttribute("aria-pressed"), "mixed");
  const rainLevel = rain.getByRole("slider", { name: "Level" });
  const mixedLevel = await rainLevel.boundingBox();
  assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await checkControl("Mute", "mute", "rain", true, rain);
  assert.equal((await command()).target, 0);
  assert.equal(await rainMute.getAttribute("aria-pressed"), "true");
  assert.deepEqual(
    await rainLevel.boundingBox(),
    mixedLevel,
    "Resolving mixed mute keeps the track in place",
  );
  await toScene();
  await weather.getByText("All muted").waitFor();
  await openChannels();
  await checkControl("Mute", "mute", "rain", false, rain);
  assert.equal(await rainMute.getAttribute("aria-pressed"), "false");
  await button("Close", panel).click();
  await open(1280, "media&mix&idle");
  await button("Now playing").click();
  const safeFocus = () =>
    button("Close", panel).evaluate((el) => document.activeElement === el);
  assert.ok(
    await safeFocus(),
    "Opening the idle mixer must not focus Blank all",
  );
  assert.equal(
    await panel.getByRole("slider", { name: "Live volume" }).count(),
    0,
  );
  // Each screen row has its own speaker mute and level.
  const level = panel.getByRole("slider", { name: "Screen 1 speaker level" });
  await level.press("ArrowLeft");
  const speaker = await command();
  assert.equal(speaker.target, 1);
  assert.equal(speaker.playback.op, "calibrate");
  assert.equal(speaker.playback.value, 0.99);
  assert.equal(speaker.playback.id, undefined);
  assert.equal(await level.inputValue(), "99");
  await button("Close", panel).click();
  await open(1280, "media&mix");
  await button("Now playing").click();
  assert.ok(
    await safeFocus(),
    "Opening the mixer must not focus Stop all audio",
  );
  await button("Pause scene", panel).click();
  const pause = await command();
  assert.equal(pause.target, 0);
  assert.equal(pause.playback.op, "pause");
  assert.equal(pause.playback.id, "shared");
  assert.deepEqual(pause.playback.sequences, { 1: 5, 2: 6 });
  await openChannels();
  assert.equal(await selection.locator("option").count(), 3);
  assert.equal(await selection.locator(":checked").innerText(), "All screens");
  assert.equal(await channels.getByText("Inn theme").count(), 0);
  await selection.selectOption({ label: "Screen 1" });
  assert.equal(await channels.getByText("Group levels").count(), 0);
  assert.equal(await button("Lower music", channels).count(), 0);
  await selection.selectOption({ label: "Screen 2" });
  await channels.getByText("Inn theme").waitFor();
  await button("Lower music", channels).click();
  const duck = await command();
  assert.equal(duck.target, 2);
  assert.equal(duck.playback.op, "duck");
  assert.equal(duck.playback.seq, 7);
  assert.equal(duck.playback.sequences, undefined);
  // Alt+number always plays the listed cue on every screen of the scene.
  await button("Lower music", channels).press("Alt+1");
  const cue = await command();
  assert.equal(cue.target, 0);
  assert.equal(cue.playback.op, "trigger");
  assert.equal(cue.playback.trackId, "creak");
  assert.deepEqual(cue.playback.sequences, { 1: 6, 2: 8 });
  assert.equal(
    await page.evaluate(
      () => window.actions.filter((a) => a.playback?.op === "trigger").length,
    ),
    1,
  );
  await button("Mute Screen 1", panel).click();
  const mute = await command();
  assert.equal(mute.target, 1);
  assert.equal(mute.playback.op, "calibrate");
  assert.equal(mute.playback.muted, true);
  assert.equal(mute.playback.value, undefined);
  assert.equal(mute.playback.delayMs, undefined);
  // Only Screen 2 has music. All screens must reflect its duck state and
  // identify independently adjusted levels before applying a common level.
  await master.press("ArrowRight");
  assert.equal((await command()).target, 2);
  await selection.selectOption({ label: "All screens" });
  assert.equal(await master.count(), 0, "The scene view has Live volume");
  const groupDuck = button("Lower music", channels);
  assert.equal(await groupDuck.getAttribute("aria-pressed"), "true");
  await groupDuck.click();
  assert.equal((await command()).playback.muted, false);
  await toScene();
  assert.equal(
    await live.getAttribute("aria-valuetext"),
    "Mixed across screens",
  );
  await live.press("ArrowLeft");
  assert.equal((await command()).target, 0);
  assert.equal(await live.getAttribute("aria-valuetext"), null);
  // Another GM splits the group: never move the controls to what is left.
  await page.evaluate(() => {
    const state = window.controller.state;
    const { status } = state.getState();
    state.setState({
      status: { ...status, screens: status.screens.slice(0, 1) },
    });
  });
  await panel
    .getByText("Choose a playing scene")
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
  await fromLibraryMenu(page, "Media · 1");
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
  await open(1280, "media&mix");
  await page.evaluate(() => {
    const { state } = window.controller;
    const status = structuredClone(state.getState().status);
    status.target = 0;
    status.screens[1].playback.id = "independent";
    status.screens[1].presentationId = "another-show";
    const tracks = status.screens[0].playback.tracks;
    tracks.push({ ...tracks[0], id: "bell", name: "Bell" });
    for (const screen of status.screens)
      window.changeVisualSeat(screen.target, screen);
    state.setState({ status });
  });
  await button("Now playing").click();
  const scene = panel.getByLabel("Playing scene");
  assert.equal(
    await scene.inputValue(),
    "",
    "Separate playbacks need an explicit target",
  );
  assert.equal(await live.count(), 0);
  await scene.selectOption({ label: "The inn · Screen 1" });
  await openChannels();
  assert.equal(await selection.count(), 0, "One screen plays this scene");
  const effects = channels.getByRole("slider", { name: "effect group" });
  assert.equal(await effects.count(), 0);
  assert.equal(await channels.getByText("Group levels").count(), 0);
  await channels.getByRole("group", { name: "Effects · Bell" }).waitFor();
  await toScene();
  await panel
    .getByRole("slider", { name: "Effects volume" })
    .press("ArrowLeft");
  const named = await command();
  assert.equal(named.playback.op, "group");
  assert.equal(named.playback.trackId, "doors");
  await button("Close", panel).click();
  await open(1280, "media&mix&film");
  await button("Now playing").click();
  await openChannels();
  const solos = channels.getByRole("button", { name: "Solo", exact: true });
  assert.equal(
    await solos.count(),
    0,
    "No soundtrack is routed to both displays",
  );
  const takeover = button("Take over playback", channels);
  const transport = await takeover.boundingBox();
  await button("Stop all audio", panel).click();
  await button("Resume audio", channels).waitFor();
  assert.deepEqual(
    await takeover.boundingBox(),
    transport,
    "Stop and Resume audio share a slot",
  );
  await toScene();
  const volumeTrack = async () => {
    const { x, width } = await live.boundingBox();
    return { x, width };
  };
  const playingTrack = await volumeTrack();
  await button("Pause scene", panel).click();
  assert.equal((await command()).playback.op, "pause");
  assert.ok(await button(/The view/, panel).isDisabled());
  await button("Play scene", panel).waitFor();
  assert.deepEqual(
    await volumeTrack(),
    playingTrack,
    "Pause keeps Live volume in place",
  );
  await button("Play scene", panel).click();
  assert.equal((await command()).playback.op, "play");
  await button("Pause scene", panel).waitFor();
  assert.deepEqual(
    await volumeTrack(),
    playingTrack,
    "Play keeps Live volume in place",
  );
  await openChannels();
  await selection.selectOption({ label: "Screen 2" });
  assert.equal(await button("Resume audio", channels).count(), 0);
  await button("Pause", channels).waitFor();
  await button(/The view/, panel).click();
  assert.equal((await command()).playback.trackId, "film");
  await selection.selectOption({ label: "Screen 1" });
  assert.equal(await solos.count(), 2, "The silent inset has no mixer channel");
  // Door creak plays on Screen 1 only, so it is not in the Cues list.
  const creak = button("Door creak", channels);
  assert.ok(await creak.isDisabled());
  await button("Pause", channels).press("Alt+2");
  assert.equal((await command()).playback.trackId, "film");
  await button("Resume audio", channels).click();
  assert.equal((await command()).playback.op, "resumeAudio");
  await button("Stop audio", channels).waitFor();
  assert.ok(await creak.isEnabled());
  const cueRect = await creak.boundingBox();
  const cueRow = await creak.locator("..").boundingBox();
  await creak.click();
  const single = await command();
  assert.equal(single.target, 1);
  assert.equal(single.playback.trackId, "creak");
  await button("Stop Door creak", channels).waitFor();
  assert.deepEqual(await creak.boundingBox(), cueRect);
  assert.deepEqual(await creak.locator("..").boundingBox(), cueRow);
  await button("Stop Door creak", channels).click();
  assert.equal((await command()).playback.op, "stopCue");
  assert.deepEqual(await creak.locator("..").boundingBox(), cueRow);
  await button("Close", panel).click();
  console.log(
    "Stopping audio preserves film controls until explicit sound resume",
  );

  await button("Queue").click();
  const sidebar = page.getByRole("region", { name: "Queue" });
  const safety = page.getByRole("group", { name: "Screen safety" });
  await sidebar.waitFor();
  assert.equal(await sidebar.getByRole("slider").count(), 0);
  assert.equal(await button("Lower music", sidebar).count(), 0);
  assert.equal(
    await page
      .getByRole("button", { name: "Now playing", exact: true })
      .count(),
    1,
  );
  await button("Now playing").click();
  assert.equal(await live.inputValue(), "50");
  await live.press("ArrowRight");
  const changed = await command();
  assert.equal(changed.playback.op, "level");
  assert.equal(changed.playback.value, 0.51);
  assert.equal(changed.target, 0);
  await button("Close", panel).click();
  // The last receipt still names Screen 1 during selection. Do not let a
  // quick adjustment go to that speaker while Screen 2 is being confirmed.
  await page.evaluate(() => {
    window.delaySwitch = true;
    const { state, select } = window.controller;
    void select(state.getState().status, 2);
  });
  assert.ok(await button("Stop all audio", safety).isEnabled());
  await button("Now playing").click();
  await panel.getByText("Switching screens…").waitFor();
  assert.equal(await live.count(), 0);
  // No scene to adjust until the switch is confirmed.
  assert.equal(await button("All channels", panel).count(), 0);
  assert.ok(await button("Stop all audio", panel).isEnabled());
  await button("Close", panel).click();
  await page.evaluate(() => window.finishSwitch());
  await page.waitForFunction(() => {
    const { status, busy } = window.controller.state.getState();
    return status.target === 2 && !busy;
  });
  await button("Now playing").click();
  await openChannels();
  await selection.selectOption({ label: "Screen 2" });
  assert.equal(await master.count(), 0, "No live level for a silent film");
  await button("Close", panel).click();
  await page.evaluate(() => {
    const { state, select } = window.controller;
    return select(state.getState().status, 1);
  });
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
  // Keep the outgoing settings visible and inert while controls for the
  // physical speaker, switch cancellation and emergency Blank remain usable.
  await button("Now playing").click();
  assert.ok(await live.isDisabled());
  assert.ok(await button("All channels", panel).isDisabled());
  assert.ok(await button("Pause scene", panel).isDisabled());
  const beforeShortcut = await command();
  await button("More for Screen 1", panel).click();
  await button("More for Screen 1", panel).press("Alt+1");
  assert.deepEqual(await command(), beforeShortcut);
  assert.ok(await button("Blank Screen 1", panel).isEnabled());
  assert.ok(await button("Mute Screen 1", panel).isEnabled());
  const order = panel.getByRole("navigation", { name: "Play order" });
  assert.equal(
    await order.getByText("Live", { exact: true }).count(),
    0,
    "The inn is not in this playlist",
  );
  await order
    .locator("li")
    .filter({ hasText: "Last ferry" })
    .getByText("Requested", { exact: true })
    .waitFor();
  await button("Cancel switch on Screens 1 and 2", panel).click();
  await panel.getByText("Switch cancelled · Screens 1 and 2").waitFor();
  assert.equal((await command()).playback.op, "cancel");
  await live.press("ArrowLeft");
  const running = await command();
  assert.equal(running.target, 0);
  assert.equal(running.playback.id, "shared");
  assert.equal(running.playback.op, "level");
  // Simulate another GM having already changed the same mix.
  await page.evaluate(() => {
    const { state } = window.controller;
    const status = structuredClone(state.getState().status);
    status.screens[0].playback.seq--;
    state.setState({ status });
  });
  const sliderBeforeError = await live.boundingBox();
  await live.press("ArrowRight");
  await panel.getByRole("alert").filter({ hasText: "Stale command" }).waitFor();
  assert.deepEqual(
    await live.boundingBox(),
    sliderBeforeError,
    "Playback errors leave controls in place",
  );
  await button("Stop all audio", panel).click({ trial: true });
  await page.setViewportSize({ width: 390, height: 820 });
  assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await button("Close", panel).click();
  // At phone width the sidebar is opened separately from the canvas.
  await button("Queue").click();
  assert.ok(await sidebar.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await button("Stop all audio", safety).click();
  assert.equal(
    await page.evaluate(
      () => window.actions.filter((a) => a.action === "stopAudio").length,
    ),
    2,
  );
  console.log("Queue separates the next media cue from the confirmed picture");
}

// The scene view addresses every screen playing the scene; a screen row
// addresses that screen only.
async function checkNowPlayingLayout({ page, open, button }) {
  const panel = page.getByRole("dialog", { name: "Now playing" });
  const command = () =>
    page.evaluate(() =>
      window.actions.findLast((a) => a.action === "playback"),
    );
  const toGroup = async (op, trackId) => {
    const { target, playback } = await command();
    assert.equal(target, 0);
    assert.equal(playback.op, op);
    assert.equal(playback.id, "shared");
    assert.deepEqual(Object.keys(playback.sequences), ["1", "2"]);
    if (trackId) assert.equal(playback.trackId, trackId);
    return playback;
  };
  const focused = (name) =>
    button(name, panel).evaluate((el) => document.activeElement === el);
  // The watched TV shows Hill road, while the active mix is The inn.
  const expectPicture = async (name) => {
    await panel.getByRole("heading", { name, level: 3 }).waitFor();
    const preview = panel.getByRole("img", { name: "Live view of Screen 1" });
    await preview.waitFor();
    await preview
      .frameLocator("iframe")
      .locator("#picture img")
      .last()
      .waitFor();
  };
  await open(1280, "watch&media&mix&audioGroups");
  await button("Now playing").click();
  assert.ok(await focused("Close"));
  await expectPicture("Hill road");
  await panel.getByText(/^Inn theme · 1 of 2/).waitFor();
  assert.equal(await panel.getByLabel("Playing scene").count(), 0);
  await panel.getByText("On Screen 1 and 2").waitFor();
  const channels = panel.getByRole("region", { name: "All channels" });
  assert.equal(await channels.count(), 0);
  const music = panel.getByRole("slider", { name: "Music volume" });
  await music.press("ArrowLeft");
  assert.equal((await toGroup("group", "songs")).value, 0.69);
  await button("Stop Door creak", panel).click();
  await toGroup("stopCue", "creak");
  const triggers = () =>
    page.evaluate(
      () => window.actions.filter((a) => a.playback?.op === "trigger").length,
    );
  const before = await triggers();
  // Alt+1 works from anywhere in the dialog, once.
  await music.press("Alt+1");
  await toGroup("trigger", "creak");
  assert.equal(await triggers(), before + 1);
  await button("Pause scene", panel).click();
  await toGroup("pause");
  const level = panel.getByRole("slider", { name: "Screen 2 speaker level" });
  const speakerBox = await level.boundingBox();
  await button("Mute Screen 2", panel).click();
  let speaker = await command();
  assert.equal(speaker.target, 2);
  assert.equal(speaker.playback.op, "calibrate");
  assert.equal(speaker.playback.muted, true);
  await panel.getByText("Screen 2 is playing the scene silently").waitFor();
  assert.deepEqual(
    await level.boundingBox(),
    speakerBox,
    "Mute keeps the speaker in place",
  );
  await level.press("ArrowLeft");
  speaker = await command();
  assert.equal(speaker.target, 2);
  assert.equal(speaker.playback.op, "calibrate");
  assert.equal(speaker.playback.value, 0.99);
  await button("Unmute Screen 2", panel).click();
  await button("Mute Screen 2", panel).waitFor();
  assert.deepEqual(
    await level.boundingBox(),
    speakerBox,
    "Unmute keeps the speaker in place",
  );
  const more = button("More for Screen 2", panel);
  await more.click();
  const delay = panel.getByRole("slider", { name: "Screen 2 speaker delay" });
  await delay.press("End");
  speaker = await command();
  assert.equal(speaker.target, 2);
  assert.equal(speaker.playback.delayMs, 2000);
  await button("Blank Screen 2", panel).waitFor();
  await more.click();
  assert.equal(await delay.count(), 0);
  // All channels replaces the scene view; cues and screens stay.
  const beforeChannels = await more.boundingBox();
  await button("All channels", panel).click();
  await channels.waitFor();
  assert.deepEqual(await more.boundingBox(), beforeChannels);
  assert.ok(await focused("Back to scene"));
  assert.equal(await panel.getByRole("img").count(), 0);
  assert.equal(await music.count(), 0, "No second group volume");
  assert.ok(await button("Take over playback", channels).isVisible());
  await button("Pan and fades for Music · Inn theme", channels).click();
  const fade = channels.getByRole("slider", { name: "Fade in" });
  await fade.waitFor();
  const beforeFade = await fade.boundingBox();
  await fade.press("End");
  assert.equal(await fade.inputValue(), "60000");
  assert.deepEqual(
    await fade.boundingBox(),
    beforeFade,
    "A five-digit delay fits the existing readout",
  );
  await button("Back to scene", panel).press("Alt+1");
  await toGroup("trigger", "creak");
  await button("Back to scene", panel).click();
  assert.ok(await focused("All channels"));
  await expectPicture("Hill road");
  await panel.getByText(/^Inn theme · 1 of 2/).waitFor();
  await button("All channels", panel).click();
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });
  // Tracks shared across screens keep their individual channel controls.
  await open(1280, "media&mix");
  await button("Now playing").click();
  await button("All channels", panel).click();
  const door = channels.getByRole("group", { name: "Effects · Door creak" });
  await button("Mute", door).click();
  assert.equal((await toGroup("mute", "creak")).muted, true);
  await channels.getByRole("slider", { name: "Seek entire scene" }).waitFor();
  await button("Close", panel).click();
  // A scene with no audio or video has no playback. Its name, picture and
  // place in the play order still show, with nothing to mix.
  await open(1280, "watch&media&mix&idle");
  await button("Now playing").click();
  await expectPicture("Hill road");
  await panel.getByText("This scene has no audio or video to mix.").waitFor();
  await panel.getByText("On Screen 1 and 2").waitFor();
  assert.equal(await panel.getByText("No scene media playing").count(), 0);
  assert.equal(await button("All channels", panel).count(), 0);
  assert.equal(
    await panel.getByRole("slider", { name: "Live volume" }).count(),
    0,
  );
  await panel.getByRole("slider", { name: "Screen 1 speaker level" }).waitFor();
  await button("Close", panel).click();
  console.log(
    "Now playing shows the scene, group volumes, cues and every screen, with all channels on request",
  );
}

// Extra mixer groups scroll sideways without shrinking the preview or
// carrying the scene transport off screen.
async function checkMixerScroll({ page, open, button }) {
  const panel = page.getByRole("dialog", { name: "Now playing" });
  const volumes = panel.getByRole("group", { name: "Scene volumes" });
  const music = volumes.getByRole("group", { name: "Music", exact: true });
  const last = volumes.getByRole("group", { name: "Effects", exact: true });
  const layout = () =>
    Promise.all([
      volumes.boundingBox(),
      button("Pause scene", volumes).boundingBox(),
      volumes.getByRole("slider", { name: "Live volume" }).boundingBox(),
      panel.getByRole("img", { name: "Live view of Screen 1" }).boundingBox(),
    ]);
  for (const width of [1280, 1080, 390, 320]) {
    await open(width, "watch&media&mix&audioGroups");
    await button("Now playing").click();
    await volumes.scrollIntoViewIfNeeded();
    const before = await layout();
    const first = await music.getByRole("slider").boundingBox();
    await page.evaluate(async () => {
      const { screens } = window.controller.state.getState().status;
      for (const { target, playback } of screens) {
        const groups = playback.audioGroups;
        window.changeVisualSeat(target, {
          playback: {
            ...playback,
            audioGroups: [
              ...groups,
              { ...groups[1], id: "extra", name: "Effects" },
            ],
          },
        });
      }
      await window.controller.poll();
    });
    await last.waitFor();
    assert.deepEqual(
      await layout(),
      before,
      "A fourth group keeps the mixer height",
    );
    assert.deepEqual(await music.getByRole("slider").boundingBox(), first);
    const bounds = await volumes.boundingBox();
    const extra = await last.boundingBox();
    assert.equal(extra.y, (await music.boundingBox()).y);
    // Thirds of the inner width can end between physical pixels.
    assert.ok(Math.round(extra.x) >= bounds.x + bounds.width - 1);
    assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth));
    assert.ok(
      await volumes.evaluate(
        (el) => el.parentElement.scrollWidth <= el.parentElement.clientWidth,
      ),
      "The preview pane has no second horizontal scrollbar at " + width,
    );
    await music.hover();
    await page.mouse.wheel(800, 0);
    await page.waitForFunction(
      (el) => {
        const { right } = el.getBoundingClientRect();
        return (
          right <=
          el.closest('[aria-label="Scene volumes"]').getBoundingClientRect()
            .right
        );
      },
      await last.elementHandle(),
    );
    assert.deepEqual(await layout(), before, "Only the group strip scrolls");
    await last.getByRole("slider").press("ArrowLeft");
    const change = await page.evaluate(
      () => window.actions.findLast((a) => a.action === "playback").playback,
    );
    assert.equal(change.op, "group");
    assert.equal(change.trackId, "extra");
    assert.equal(change.value, 0.69);
    await button("Close", panel).click();
  }
}

async function checkPlaybackStability({ page, open, button }) {
  const panel = page.getByRole("dialog", { name: "Now playing" });
  const monitor = panel.locator("[data-screen-monitor]");
  const tools = panel.getByLabel("Live table tools");
  const mixer = panel.getByRole("group", { name: "Scene volumes" });
  const volume = panel.getByRole("slider", { name: "Live volume" });
  const retry = button("Retry playback", panel);
  const layout = () =>
    Promise.all(
      [
        monitor,
        mixer,
        volume,
        panel.getByLabel("Tool destination"),
        button("More for Screen 1", panel),
        button("All channels", panel),
      ].map((node) => node.boundingBox()),
    );
  const change = (patch) =>
    page.evaluate(async (patch) => {
      const screen = window.controller.state.getState().status.screens[0];
      window.changeVisualSeat(1, {
        ...patch,
        playback: { ...screen.playback, ...patch.playback },
      });
      await window.controller.poll();
    }, patch);
  for (const width of [1280, 982, 390]) {
    await open(width, "watch&media&mix&audioGroups");
    await button("Now playing").click();
    await tools.waitFor();
    const before = await layout();
    const pause = await button("Pause scene", panel).boundingBox();
    const bar = await tools.boundingBox();
    assert.ok(bar.y + bar.height <= before[1].y, "Tools clear the mixer");
    await page.evaluate(() =>
      window.controller.state.setState({
        toolError: {
          source: "monitor",
          message: "The tool lost contact with the screen. Select it again.",
        },
      }),
    );
    await panel
      .getByRole("alert")
      .getByText(/The tool lost contact/)
      .waitFor();
    assert.deepEqual(await layout(), before);
    await button("Dismiss tool error", panel).click();
    await change({
      playbackError:
        "This video could not play on the selected display. Choose a compatible source.",
    });
    await panel
      .getByRole("alert")
      .getByText(/This video could not play/)
      .waitFor();
    assert.deepEqual(await layout(), before);
    await button("Dismiss warning for Screen 1", panel).click();
    await change({ playbackError: null, playback: { status: "blocked" } });
    await panel
      .getByRole("alert")
      .getByText(/Choose Enable sound/)
      .waitFor();
    assert.deepEqual(await layout(), before);
    await change({ playback: { status: "interrupted", interrupted: true } });
    await retry.waitFor();
    await tools.waitFor({ state: "hidden" });
    assert.deepEqual(await layout(), before);
    assert.deepEqual(await retry.boundingBox(), pause);
    assert.ok(await volume.isDisabled());
    assert.ok(await button("Pause Music", panel).isDisabled());
    await retry.click();
    assert.equal(
      await page.evaluate(
        () =>
          window.actions.findLast((a) => a.action === "playback").playback.op,
      ),
      "retry",
    );
    await change({ playback: { status: "playing", interrupted: false } });
    await tools.waitFor();
    assert.ok(await volume.isEnabled());
    assert.deepEqual(await layout(), before);
    await button("All channels", panel).click();
    const channels = panel.getByRole("region", { name: "All channels" });
    const first = channels.getByRole("slider", { name: "Level" }).first();
    const level = await first.boundingBox();
    const restart = await button("Restart", channels).boundingBox();
    await change({ playback: { status: "interrupted", interrupted: true } });
    await retry.waitFor();
    assert.deepEqual(await retry.boundingBox(), restart);
    assert.deepEqual(await first.boundingBox(), level);
    assert.ok(await first.isDisabled());
    assert.ok(await button("Take over playback", channels).isEnabled());
    await button("Close", panel).click();
  }
}

// The host can publish its new picture before Show returns, or keep the
// old picture and buffer playback. Neither should reflow the dialog.
export async function checkSceneSwitchLayout({ page, open, button }) {
  const panel = page.getByRole("dialog", { name: "Now playing" });
  const next = button(/^Show next/, panel);
  const previous = button(/^Show previous/, panel);
  const pause = button("Pause scene", panel);
  const layout = () =>
    Promise.all(
      [
        previous,
        next,
        panel.getByLabel("Viewing screen"),
        button("Open in Scenes", panel),
        panel.locator("[data-screen-monitor]"),
        panel.getByLabel("Live table tools"),
        button("More for Screen 1", panel),
      ].map((control) => control.boundingBox()),
    );
  for (const width of [1280, 850, 390, 320]) {
    await open(
      width,
      "watch&media&mix&audioGroups&visuals&weather&layered&cueLibrary",
      width < 1000 ? 1100 : 820,
    );
    await page.evaluate(async () => {
      await window.setPlaying("road");
      const controller = window.controller;
      const mixes = controller.state
        .getState()
        .status.screens.map((s) => s.playback);
      window.onShowSeat = (seat, id) => {
        const playback =
          id === "ferry"
            ? undefined
            : {
                ...mixes[seat.target - 1],
                id: "play-" + id,
                sceneId: id,
                name: seat.title,
              };
        return {
          ...seat,
          playback,
          mediaShow: playback?.id,
          countdowns: playback
            ? []
            : [
                {
                  id: "clock",
                  number: 1,
                  durationMs: 50000,
                  remainingMs: 50000,
                  untilMs: null,
                },
              ],
        };
      };
      const run = controller.run;
      controller.run = async (...args) => {
        const status = await run(...args);
        if (args[1].action === "show" && !window.bufferShow)
          await new Promise((resolve) => (window.releaseShow = resolve));
        return status;
      };
    });
    await button("Now playing").click();
    await pause.waitFor();
    await panel.getByText("1 of 3", { exact: true }).waitFor();
    if (width === 850) await button("Expand view", panel).click();
    const before = await layout();
    assert.ok(before.every(Boolean));
    const step = async (control, position) => {
      await control.click();
      await page.waitForFunction(() => !!window.releaseShow);
      assert.equal(await panel.getByLabel("Playing scene").count(), 0);
      assert.ok(await next.isDisabled());
      if (position === 2) assert.ok(await pause.isDisabled());
      assert.deepEqual(await layout(), before, "Waiting for Show at " + width);
      await page.evaluate(() => {
        window.releaseShow();
        delete window.releaseShow;
      });
      await panel.getByText(position + " of 3", { exact: true }).waitFor();
      assert.deepEqual(await layout(), before, "Switched scene at " + width);
    };
    await step(next, 2);
    assert.equal(await pause.count(), 0);
    await panel.getByRole("group", { name: "Countdown 1" }).waitFor();
    await step(next, 3);
    assert.ok(await pause.isEnabled());
    await step(previous, 2);
    await page.evaluate(() => (window.bufferShow = true));
    await previous.click();
    await page.waitForFunction(() => !!window.commitShow);
    assert.ok(
      await panel
        .getByLabel("Live table tools")
        .evaluate((bar) => !!bar.closest("[inert]")),
      "Tools stay visible but cannot act on a buffering picture",
    );
    assert.deepEqual(await layout(), before, "Buffering playback at " + width);
    await page.evaluate(() => window.commitShow());
    await panel.getByText("1 of 3", { exact: true }).waitFor();
    assert.deepEqual(await layout(), before);
    assert.ok(await pause.isEnabled());
    if (width === 1280) {
      // This time both scenes have a mix. Stay in the detailed mixer
      // while the controller reports a different playback ID.
      await page.evaluate(() => delete window.onShowSeat);
      await button("All channels", panel).click();
      const channels = panel.getByRole("region", { name: "All channels" });
      const back = button("Back to scene", channels);
      const initial = await back.boundingBox();
      await next.click();
      await page.waitForFunction(() => !!window.releaseShow);
      assert.ok(await channels.evaluate((el) => !!el.closest("[inert]")));
      assert.deepEqual(await back.boundingBox(), initial);
      await page.evaluate(() => window.releaseShow());
      await panel.getByText("2 of 3", { exact: true }).waitFor();
      assert.deepEqual(await back.boundingBox(), initial);
      await back.click();
      await pause.waitFor();
    }
    await button("Close", panel).click();
  }
}

// With enough screens the speaker labels sit below the visible sidebar.
// Scrolling to them must not also move the whole dialog.
async function checkNowPlayingScroll({ page, open, button }) {
  const panel = page.getByRole("dialog", { name: "Now playing" });
  const lastControl = button("All channels", panel);
  await open(
    1174,
    "media&mix&audioGroups&visuals&weather&layered&count=8",
    716,
  );
  await button("Now playing").click();
  await panel.getByRole("slider", { name: "Screen 8 speaker level" }).waitFor();
  const check = async (stacked) => {
    const scroll = await lastControl.evaluate((el, stacked) => {
      const aside = el.closest("aside");
      const dialog = el.closest("dialog");
      const body = dialog.lastElementChild;
      const scroller = stacked ? body : aside;
      scroller.scrollTop = scroller.scrollHeight;
      const { x, y, width, height } = el.getBoundingClientRect();
      const overflows = (el) => el.scrollHeight > el.clientHeight + 1;
      return {
        body: overflows(body),
        sidebar: overflows(aside),
        reachable: el.contains(
          document.elementFromPoint(x + width / 2, y + height / 2),
        ),
        horizontal: [dialog, body, aside].some(
          (el) => el.scrollWidth > el.clientWidth + 1,
        ),
      };
    }, stacked);
    assert.deepEqual(scroll, {
      body: stacked,
      sidebar: !stacked,
      reachable: true,
      horizontal: false,
    });
  };
  await check(false);
  await page.setViewportSize({ width: 1024, height: 480 });
  await check(false);
  await button("Expand view", panel).click();
  await check(false);
  await page.setViewportSize({ width: 850, height: 420 });
  await check(true);
  await button("Restore view", panel).click();
  await button("Queue", panel).click();
  const queue = panel.getByRole("navigation", { name: "Play order" });
  const first = queue.getByRole("listitem").first();
  assert.ok(
    await first.evaluate(
      (item) =>
        item.closest("ol").parentElement.clientHeight >= item.offsetHeight,
    ),
    "The open queue has space for at least one full row",
  );
  await check(false);
  await page.setViewportSize({ width: 390, height: 820 });
  await check(true);
  await button("Close", panel).click();
}

// Previous, Next and the play order rows show a saved scene on the screens
// playing the dialog's scene, through the same preview and show as Scenes.
export async function checkPlayOrder({ page, open, button }) {
  const panel = page.getByRole("dialog", { name: "Now playing" });
  const rail = panel.getByRole("navigation", { name: "Play order" });
  const queue = page.getByRole("group", { name: "Scene queue" });
  const refusal = panel.getByRole("alert");
  const shots = process.env.CF_NOW_PLAYING_SHOTS;
  // Everything sent except status reads, which also carry a selection, and
  // the live picture reads, which change nothing.
  const sent = () =>
    page.evaluate(() =>
      structuredClone(
        window.actions.filter(
          (a) => a.action !== "status" && a.action !== "readLive",
        ),
      ),
    );
  const shows = async () =>
    (await sent()).filter((a) => a.action === "show").length;
  const playing = (sceneId, ids = {}) =>
    page.evaluate(([s, i]) => window.setPlaying(s, i), [sceneId, ids]);
  const current = (text) =>
    rail.locator("[aria-current]").filter({ hasText: text }).waitFor();
  await open(1280, "media&mix&audioGroups");
  // Scenes' own path, for comparison: Preview, then Show.
  await button("Preview for Screen 1").click();
  const review = page.getByRole("dialog", { name: /Private preview/ });
  await button(/^Show on/, review).click();
  await review.waitFor({ state: "detached" });
  const scenes = await sent();
  assert.deepEqual(
    scenes.map((a) => a.action),
    ["preview", "show"],
  );
  await playing("ferry", { 1: "shared", 2: "shared" });
  await page.evaluate(() => (window.actions.length = 0));
  await button("Now playing").click();
  assert.ok(
    await button("Close", panel).evaluate(
      (el) => document.activeElement === el,
    ),
    "Opening must not focus Previous or Next",
  );
  assert.deepEqual(await rail.locator("li [data-cue-name]").allTextContents(), [
    "1. Hill road",
    "2. Last ferry",
    "3. Map and guide",
  ]);
  await current("2. Last ferry");
  await panel.getByText("2 of 3", { exact: true }).waitFor();
  const playlistBox = await rail.getByLabel("Scene playlist").boundingBox();
  await button("Show previous · Hill road", panel).waitFor();
  const next = button("Show next · Map and guide", panel);
  const nextBox = await next.boundingBox();
  assert.equal(
    await next.getAttribute("title"),
    "Show Map and guide on Screen 1 and 2",
  );
  assert.equal(
    await rail
      .getByRole("button", { name: /^1\. Hill road/ })
      .getAttribute("title"),
    "Show Hill road on Screen 1 and 2",
  );
  await next.click();
  // The dialog stays open and follows the scene it showed.
  await current("3. Map and guide");
  await panel.getByText("3 of 3", { exact: true }).waitFor();
  assert.deepEqual(
    await button("Show next", panel).boundingBox(),
    nextBox,
    "Next stays put at the end of the queue",
  );
  await panel.getByRole("heading", { name: "Map and guide" }).waitFor();
  const shown = await sent();
  assert.deepEqual(
    shown.map((a) => a.action),
    ["preview", "show"],
    "Next sends Scenes' preview then show, nothing else",
  );
  shown.forEach((a, i) =>
    assert.deepEqual(
      Object.keys(a).sort(),
      Object.keys(scenes[i]).sort(),
      a.action + " has the same shape as from Scenes",
    ),
  );
  const [preview, show] = shown;
  assert.equal(preview.scene.id, "split");
  assert.equal(show.scene.revision, "third", "Only the saved revision");
  assert.equal(show.proof, "reviewed", "Show carries the host's proof");
  assert.equal(show.target, 0, "Both screens playing the scene");
  assert.equal(preview.target, 0);
  // A double click advances once even after temporary picture changes.
  await page.evaluate(() => {
    window.changeVisualSeat(1, { variant: "changed" });
    return window.controller.poll();
  });
  await button("Show previous · Last ferry", panel).dblclick();
  await current("2. Last ferry");
  assert.equal(
    await review.count(),
    0,
    "Temporary changes need no save prompt",
  );
  await panel.getByText("2 of 3", { exact: true }).waitFor();
  assert.equal(await shows(), 2, "A double click shows once");
  // While a show is in flight nothing else can start one; Blank stays.
  const hill = rail.getByRole("button", { name: /^1\. Hill road/ });
  const queueLayout = () =>
    Promise.all([
      button("Show previous · Hill road", panel).boundingBox(),
      panel.getByText("2 of 3", { exact: true }).boundingBox(),
      next.boundingBox(),
      hill.boundingBox(),
    ]);
  const idleLayout = await queueLayout();
  await page.evaluate(() => (window.holdPreview = true));
  await hill.click();
  await panel.getByRole("status").getByText("Showing Hill road…").waitFor();
  assert.deepEqual(
    await queueLayout(),
    idleLayout,
    "Sending keeps the queue controls in place",
  );
  assert.ok(await button(/^Show previous/, panel).isDisabled());
  assert.ok(await button(/^Show next/, panel).isDisabled());
  assert.ok(
    await rail.getByRole("button", { name: /^3\. Map and guide/ }).isDisabled(),
  );
  assert.ok(await button("Blank all screens", panel).isEnabled());
  if (shots) await page.screenshot({ path: shots + "/showing.png" });
  await page.evaluate(() => {
    window.holdPreview = false;
    window.finishPreview();
  });
  await current("1. Hill road");
  await panel.getByText("1 of 3", { exact: true }).waitFor();
  assert.deepEqual(
    await button("Show next · Last ferry", panel).boundingBox(),
    nextBox,
    "Queue names do not set button widths",
  );
  assert.equal(await shows(), 3);
  if (shots) await page.screenshot({ path: shots + "/after-next.png" });
  // The screens playing the scene change before the show: nothing shown.
  await page.evaluate(() => (window.holdPreview = true));
  await button("Show next · Last ferry", panel).click();
  await panel.getByText("Showing Last ferry…").waitFor();
  await page.evaluate(async () => {
    await window.setPlaying("road", { 2: "independent" }, false);
    window.holdPreview = false;
    window.finishPreview();
  });
  await refusal.getByText(/changed\. Last ferry was not shown/).waitFor();
  assert.equal(await shows(), 3, "A changed group shows nothing");
  if (shots) await page.screenshot({ path: shots + "/refused.png" });
  // Open in Scenes stages the cue privately instead.
  await button("Open in Scenes", refusal).click();
  await panel.waitFor({ state: "detached" });
  await queue
    .locator("[aria-current]")
    .filter({ hasText: "2. Last ferry" })
    .getByText("Editing privately")
    .waitFor();
  assert.equal(await shows(), 3, "Staging never presents");
  console.log(
    "Now playing switches temporary pictures directly and refuses changed screens",
  );
  // An unsaved draft in Scenes stays as it is; the saved scene is shown.
  const name = page.getByLabel("Scene name · GM only");
  await name.fill("Last ferry, redrawn");
  await page
    .getByRole("status")
    .filter({ hasText: /^Unsaved$/ })
    .waitFor();
  await playing("road", { 1: "again", 2: "again" });
  await button("Now playing").click();
  await button("Show next · Last ferry", panel).click();
  await current("2. Last ferry");
  assert.equal(await shows(), 4);
  const last = (await sent()).filter((a) => a.action === "show").at(-1);
  assert.equal(last.scene.name, "Last ferry", "The saved scene, not the draft");
  assert.equal(await page.getByRole("dialog").count(), 1, "No draft guard");
  await button("Close", panel).click();
  assert.equal(await name.inputValue(), "Last ferry, redrawn");
  await page
    .getByRole("status")
    .filter({ hasText: /^Unsaved$/ })
    .waitFor();
  // The playing scene is not in this play order.
  await playing("inn");
  await button("Now playing").click();
  assert.deepEqual(
    await rail.getByLabel("Scene playlist").boundingBox(),
    playlistBox,
    "The queue keeps its place without a next scene",
  );
  assert.equal(await rail.locator("[aria-current]").count(), 0);
  assert.equal(await panel.getByText(/ of 3$/).count(), 0);
  assert.ok(await button("Show next", panel).isDisabled());
  assert.ok(await button("Show previous", panel).isDisabled());
  assert.match(
    await button("Show next", panel).getAttribute("title"),
    /not in this play order/,
  );
  await button("Close", panel).click();
  // A playlist cue whose scene is gone cannot be chosen.
  await page.evaluate(() => {
    window.playlists.push({
      id: "crossing",
      version: 1,
      revision: "one",
      name: "Crossing",
      data: {
        kind: "playlist",
        cues: [
          { id: "c1", sceneId: "road", note: "" },
          { id: "c2", sceneId: "gone", note: "" },
          { id: "c3", sceneId: "ferry", note: "" },
        ],
      },
    });
    window.dispatchEvent(new Event("focus"));
  });
  await page
    .getByLabel("Playlist", { exact: true })
    .locator("option", { hasText: "Crossing" })
    .waitFor({ state: "attached" });
  await page.getByLabel("Playlist", { exact: true }).selectOption("crossing");
  await playing("ferry");
  await button("Now playing").click();
  assert.equal(
    await rail.getByLabel("Scene playlist").inputValue(),
    "crossing",
  );
  const gone = rail.getByRole("button", { name: /^2\. Missing scene/ });
  assert.ok(await gone.isDisabled());
  await panel.getByText("3 of 3", { exact: true }).waitFor();
  assert.ok(await button("Show previous · Missing scene", panel).isDisabled());
  await button("Close", panel).click();
  console.log(
    "Now playing shows the saved scene, keeps an unsaved draft in Scenes and skips missing cues",
  );
  // Another page: Next shows without opening Scenes. A refusal's Open in
  // Scenes goes through Scenes' guards, then stages the cue once.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("http://127.0.0.1/?media&mix&audioGroups&closed");
  await playing("ferry");
  await button("Now playing").click();
  await button("Show next · Map and guide", panel).click();
  await current("3. Map and guide");
  assert.equal(await shows(), 1);
  assert.equal(await page.evaluate(() => window.scenesOpened), 0);
  // A text-only screen needs a different destination chosen in Scenes.
  await page.evaluate(() => {
    window.changeVisualSeat(1, { dimensions: null });
    window.refuseScenes = true;
    return window.controller.poll();
  });
  await button("Show previous · Last ferry", panel).click();
  await refusal.getByText(/can only show text/).waitFor();
  await button("Open in Scenes", refusal).click();
  await panel.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => window.scenesOpened), 1);
  assert.equal(await page.getByRole("region", { name: "Queue" }).count(), 0);
  // A refused guard leaves nothing waiting for the next time Scenes opens.
  await page.evaluate(() => (window.refuseScenes = false));
  await button("Now playing").click();
  await button("Show previous · Last ferry", panel).click();
  await button("Open in Scenes", refusal).click();
  await queue
    .locator("[aria-current]")
    .filter({ hasText: "2. Last ferry" })
    .getByText("Editing privately")
    .waitFor();
  assert.equal(await page.evaluate(() => window.scenesOpened), 2);
  assert.equal(await shows(), 1);
  console.log(
    "Now playing on another page shows without Scenes and opens it only as the fallback",
  );
}

// A map on the Now playing preview moves on the players' screens straight
// away. Opening the dialog starts nothing.
export async function checkLiveMap({ page, open, button }) {
  const panel = page.getByRole("dialog", { name: "Now playing" });
  const map = panel.getByRole("button", { name: "Map · The coast" });
  const shots = process.env.CF_NOW_PLAYING_SHOTS;
  const sent = (names) =>
    page.evaluate(
      (names) =>
        structuredClone(window.actions.filter((a) => names.includes(a.action))),
      names,
    );
  const live = ["editLive", "updateLive"];
  const drag = async (by) => {
    const box = await map.boundingBox();
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + by, y, { steps: 4 });
    await page.mouse.up();
  };
  // Require the monitor to finish the latest paint and revalidate the
  // matching map before accepting another gesture.
  const settled = (count) =>
    page.waitForFunction((count) => {
      const { busy, status } = window.controller.state.getState();
      const monitor = document.querySelector("[data-screen-monitor]");
      return (
        window.actions.filter((a) => a.action === "updateLive").length >
          count &&
        !busy &&
        monitor?.dataset.paint === "ready" &&
        +monitor.dataset.revision === status.screens[0].revision &&
        monitor.querySelector("[data-playing-canvas] button:enabled")
      );
    }, count);
  const frames = async () => (await sent(["updateLive"])).length;
  const query = "watch&media&mix&audioGroups&liveMap&details&linkMap";
  const foreground = panel
    .frameLocator("[data-screen-monitor] iframe")
    .locator("#picture img")
    .last();
  await open(1280, query);
  await page.evaluate(() =>
    window.setPlaying("road", { 1: "shared", 2: "shared" }),
  );
  // A slow layout read cannot replace the approved frame with a saved draft.
  await page.evaluate(() => (window.failReadLive = true));
  await button("Now playing").click();
  await foreground.waitFor();
  await page.waitForTimeout(800);
  assert.equal(await map.count(), 0);
  assert.equal(await panel.locator('img[data-source="saved"]').count(), 0);
  await button("Close", panel).click();
  await page.evaluate(() => (window.failReadLive = false));
  // A refusal moves nothing and says why.
  await page.evaluate(() => {
    const { state } = window.controller;
    const status = structuredClone(state.getState().status);
    for (const s of status.screens) s.liveEligibility = "poster";
    state.setState({ status });
  });
  await button("Now playing").click();
  await map.waitFor();
  const beforeRefusal = await map.boundingBox();
  await drag(-80);
  await panel
    .locator("[data-screen-monitor]")
    .locator("..")
    .getByText(/First frame only/)
    .waitFor();
  await panel.getByRole("tab", { name: "Scene", exact: true }).click();
  await panel
    .getByRole("region", { name: "Scene controls" })
    .getByText(/First frame only/)
    .waitFor();
  assert.ok(await map.isDisabled());
  assert.deepEqual(
    await map.boundingBox(),
    beforeRefusal,
    "Map refusals keep the canvas in place",
  );
  assert.deepEqual(await sent(live), [], "A refusal sends nothing");
  if (shots) await page.screenshot({ path: shots + "/map-refused.png" });
  await button("Close", panel).click();
  await page.evaluate(() => window.controller.poll());
  // Opening shows the players' picture and starts no live session.
  await page.evaluate(() => (window.actions.length = 0));
  await button("Now playing").click();
  await foreground.waitFor();
  await panel.getByText("Drag to move the map for players").waitFor();
  assert.deepEqual(await sent(live), [], "Opening starts nothing");
  // A second TV confirming a paint shouldn't make the map pop over the
  // other layers or cause another read from the first screen.
  const reads = async () => (await sent(["readLive"])).length;
  const beforeRefresh = await reads();
  await foreground.evaluate((node) => node.decode());
  const art = await foreground.elementHandle();
  await page.evaluate(() => {
    window.changeVisualSeat(2, { revision: 12 });
    return window.controller.poll();
  });
  assert.equal(
    await map.evaluate((node) => getComputedStyle(node).opacity),
    "1",
  );
  await page.waitForTimeout(340);
  assert.equal(await reads(), beforeRefresh);
  assert.ok(await art.evaluate((node) => node.isConnected));
  const initialSize = await map.boundingBox();
  // Only the host's public marks can be chosen; its hidden ones never arrive.
  assert.deepEqual(
    await map
      .locator("[data-map-mark]")
      .evaluateAll((marks) =>
        [...new Set(marks.map((m) => m.dataset.mapMark))].sort(),
      ),
    ["pin:0", "route:0", "territory:0"],
  );
  if (shots) await page.screenshot({ path: shots + "/map.png" });
  // The first drag takes the proof, then sends the moved map to both screens.
  await drag(-80);
  await settled(0);
  const [entry, ...moves] = await sent(live);
  assert.equal(entry.action, "editLive");
  assert.equal(entry.target, 0, "Both screens showing the scene");
  assert.ok(moves.length && moves.every((f) => f.action === "updateLive"));
  assert.equal(moves[0].proof, "live", "The first frame uses editLive's proof");
  const moved = moves.at(-1);
  assert.equal(moved.target, 0);
  assert.ok(moved.scene.items[0].view.center[0] > 0.5, "The map moved");
  const unsaved = panel.getByText(
    /not saved as a scene|unsaved live copy|last live copy|Save as new scene|Show without saving/i,
  );
  assert.equal(await unsaved.count(), 0);
  await button("Open in Scenes", panel).waitFor();
  assert.equal(
    (await map.boundingBox()).height,
    initialSize.height,
    "Moving the map leaves the preview the same size",
  );
  await button("Expand view", panel).click();
  // ResizeObserver publishes the fitted picture bounds to the input layer
  // after the expanded layout has settled.
  await page.waitForFunction(
    (width) =>
      document
        .querySelector("[data-playing-canvas] button")
        ?.getBoundingClientRect().width > width,
    initialSize.width,
  );
  assert.ok((await map.boundingBox()).width > initialSize.width);
  await button("Restore view", panel).click();
  assert.ok(
    await page.evaluate(() => !!window.controller.state.getState().liveEdit),
    "Resizing retains the active map session",
  );
  if (shots) await page.screenshot({ path: shots + "/after-pan.png" });
  // Zoom and Fit.
  let count = await frames();
  await button("Zoom in", panel).click();
  await settled(count);
  let last = (await sent(["updateLive"])).at(-1);
  assert.equal(last.scene.items[0].view.zoom, 1.25);
  count = await frames();
  await button("Reset view", panel).click();
  await settled(count);
  last = (await sent(["updateLive"])).at(-1);
  assert.equal(last.scene.items[0].view, null);
  assert.equal(await sent(["editLive"]).then((a) => a.length), 1);
  // Following a public link: the host checks that map first.
  await map.locator('[data-map-mark="pin:0"]').click();
  await button("Open map", panel).click();
  await page.waitForFunction(() =>
    window.actions.some(
      (a) => a.action === "updateLive" && a.scene.items[0].sourceId === "town",
    ),
  );
  const check = await page.evaluate(() =>
    window.layerChecks.find((c) => c.sourceId === "town"),
  );
  const swap = await page.evaluate(() =>
    window.actions.findIndex(
      (a) => a.action === "updateLive" && a.scene.items[0].sourceId === "town",
    ),
  );
  assert.ok(check && check.at <= swap, "checkLayer before the new map");
  await panel.getByRole("button", { name: "Map · Harbour town" }).waitFor();
  await button("Back to The coast", panel).waitFor();
  // Closing ends the session and leaves the screens as they are.
  const before = (await sent(live)).length;
  await button("Close", panel).click();
  await panel.waitFor({ state: "detached" });
  assert.equal(
    await page.evaluate(() => window.controller.state.getState().liveEdit),
    null,
  );
  await page.waitForTimeout(400);
  assert.equal((await sent(live)).length, before, "No revert on close");
  await button(
    "Blank Screen 1",
    page.getByRole("group", { name: "Screen safety" }),
  ).waitFor();
  assert.equal(
    await page.evaluate(() => window.controller.state.getState().status.target),
    1,
    "Moving the group map keeps the editor on Screen 1",
  );
  console.log(
    "Now playing moves and follows a map live from its first drag, and releases it on close",
  );
  // Next replaces temporary map changes directly, both on reopening
  // and during this dialog's own map session.
  const showFerry = async () => {
    const shows = () => sent(["preview", "show"]);
    const before = (await shows()).length;
    assert.equal(await unsaved.count(), 0);
    await button("Show next · Last ferry", panel).click();
    const review = page.getByRole("dialog", {
      name: /Private preview for Screen/,
    });
    await panel.getByText("2 of 3", { exact: true }).waitFor();
    assert.equal(await review.count(), 0);
    assert.equal(await page.evaluate(() => window.lastSavedScene), undefined);
    assert.deepEqual(
      (await shows()).slice(before).map((a) => [a.action, a.target]),
      [
        ["preview", 0],
        ["show", 0],
      ],
    );
    assert.equal(
      await page.evaluate(() => window.controller.state.getState().liveEdit),
      null,
    );
  };
  await button("Now playing").click();
  await panel.getByRole("button", { name: "Map · Harbour town" }).waitFor();
  await showFerry();
  await button("Show previous · Hill road", panel).click();
  await map.waitFor();
  count = await frames();
  await button("Zoom in", panel).click();
  await settled(count);
  assert.ok(
    await page.evaluate(() => !!window.controller.state.getState().liveEdit),
  );
  await showFerry();
  await button("Close", panel).click();
  console.log(
    "Next replaces temporary map changes without writing to the scene library",
  );
  // A private TV copy never owns a link to the map in Now playing.
  await open(1280, query);
  await page.evaluate(() =>
    window.setPlaying("road", { 1: "shared", 2: "shared" }),
  );
  await openTvCopy(page, button);
  const editor = (await sent(live)).length;
  await button("Now playing").click();
  await map.waitFor();
  assert.ok(await map.isEnabled());
  await button("Zoom in", panel).waitFor();
  assert.equal(
    (await sent(live)).length,
    editor,
    "Opening controls sends nothing",
  );
  if (shots) await page.screenshot({ path: shots + "/private-copy.png" });
  await button("Close", panel).click();
  console.log("Private TV copies leave Now playing in control");
}
