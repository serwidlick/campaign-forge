import { openTvCopy } from "./scene-harness.mjs";
import assert from "node:assert/strict";

export async function checkSceneValidation({ open, button, canvas, page }) {
  const text = page.getByLabel("Visible text");
  const sent = () =>
    page.evaluate(() =>
      window.actions
        .filter((c) => c.action === "updateLive")
        .map((c) => c.scene.items[0].text),
    );
  await open(1400);
  await openTvCopy(page, button);
  // A slow valid result cannot publish over a newer invalid input.
  await page.evaluate(() => {
    const project = window.project;
    window.busyChecks = 0;
    window.project = async (input) => {
      if (
        input.action === "checkScene" &&
        input.scene.items[0]?.text === "1/2" &&
        window.busyChecks++ < 4
      )
        throw Error(
          "The host is rendering two pictures. Try again in a moment.",
        );
      if (
        input.action === "checkScene" &&
        input.scene.items[0]?.text === "Held"
      )
        await new Promise((resolve) => {
          window.finishCaptionCheck = resolve;
        });
      return project(input);
    };
  });
  await text.fill("Held");
  await page.waitForFunction(() => !!window.finishCaptionCheck);
  assert.ok(await button("Save scene").isDisabled());
  await text.press("Escape");
  assert.equal(await text.inputValue(), "Held");
  await text.fill("1/");
  await page
    .getByText(/Use plain text/)
    .first()
    .waitFor();
  await page.evaluate(() => window.finishCaptionCheck());
  assert.deepEqual(await sent(), []);
  await button("Open TV copy").focus();
  assert.equal(await text.inputValue(), "1/");
  assert.ok(await button("Save scene").isDisabled());
  await text.fill("1/2");
  await page.waitForFunction(() => window.busyChecks === 5);
  assert.equal(await page.evaluate(() => window.busyChecks), 5);
  // Save the valid fraction to make it the fallback for Escape.
  await button("Save scene").click();
  await page.waitForFunction(
    () => window.lastSavedScene?.items[0].text === "1/2",
  );
  await text.fill("https://example.org");
  await page
    .getByText(/Use plain text/)
    .first()
    .waitFor();
  await text.press("Escape");
  assert.equal(await text.inputValue(), "1/2");
  assert.deepEqual(await sent(), []);
  await page.evaluate(() => window.offline(true));
  await page
    .getByText(/Host offline/)
    .first()
    .waitFor();
  assert.equal(await page.evaluate(() => window.leaveScenes()), true);
  await open(1400);
  const directions = "North\nEast\nSouth\nWest";
  await text.fill(directions);
  await text.press("Escape");
  assert.equal(await text.inputValue(), directions);
  await text.fill("");
  await text.press("Escape");
  assert.equal(await text.inputValue(), directions);
  await page.getByText("Frame style", { exact: true }).click();
  await page.waitForFunction(
    () =>
      document.querySelector(
        'select[aria-label="Text alignment"] option:checked',
      )?.textContent === "Auto · Left",
  );
  await page.getByLabel("Border", { exact: true }).selectOption("gold");
  assert.equal(await page.getByLabel("Text alignment").inputValue(), "auto");
  await button("Reset style").click();
  assert.equal(await page.getByLabel("Text alignment").inputValue(), "auto");
  // Hidden frames have no fitted text measurement. A border or placement
  // must never silently turn Auto · Left into a fixed centre alignment.
  const layers = page.getByRole("group", { name: "Scene layers" });
  await button(/^Hide North/, layers).click();
  await page.getByLabel("Border", { exact: true }).selectOption("gold");
  await page.getByLabel("Text placement").selectOption("top");
  assert.equal(await page.getByLabel("Text alignment").inputValue(), "auto");
  await button(/^Reveal North/, layers).click();
  await page.getByLabel("Border", { exact: true }).selectOption("white");
  assert.equal(await page.getByLabel("Text alignment").inputValue(), "auto");
  await button("Save scene").click();
  await page.waitForFunction(
    () => window.lastSavedScene?.items[0].style?.border === "white",
  );
  await button(/^Last ferry/).click();
  await button(/^Hill road/).click();
  assert.equal(await text.inputValue(), directions);
  const style = page.getByLabel("Text alignment");
  if (!(await style.isVisible()))
    await page.getByText("Frame style", { exact: true }).click();
  assert.equal(await style.inputValue(), "auto");
  assert.equal(await page.getByLabel("Text placement").inputValue(), "top");
  await text.fill("Short");
  await style
    .locator("option:checked")
    .filter({ hasText: "Auto · Centre" })
    .waitFor({ state: "attached" });
  await style.selectOption("left");
  assert.equal(await style.inputValue(), "left");
  await style.selectOption("auto");
  assert.equal(await style.inputValue(), "auto");
  // Auto on a caption has no matching select option on a clock.
  await button("Layer options").click();
  await page.getByRole("menuitem", { name: "Swap item" }).click();
  const swap = page.getByRole("dialog", { name: "Swap item" });
  await button("Countdown", swap).click();
  await button("Add", swap).click();
  await swap.waitFor({ state: "hidden" });
  if (!(await style.isVisible()))
    await page.getByText("Frame style", { exact: true }).click();
  assert.equal(await style.inputValue(), "center");
  assert.equal(
    await canvas
      .getByText("01:00")
      .evaluate((el) => getComputedStyle(el).justifyContent),
    "center",
  );
  await button("Save scene").click();
  await page.waitForFunction(
    () => window.lastSavedScene?.items[0]?.kind === "countdown",
  );
  assert.deepEqual(
    await page.evaluate(() => window.lastSavedScene.items[0].style),
    {
      border: "white",
      placement: "top",
      align: "center",
    },
  );

  // A missing host response cannot make private gestures public.
  await open(1400, "drag");
  await openTvCopy(page, button);
  await text.fill("The later ferry");
  await button("The later ferry", canvas).waitFor();
  await page.evaluate(() => {
    const project = window.project;
    window.project = (input) =>
      input.action === "checkScene" ? new Promise(() => {}) : project(input);
  });
  const tile = await button("The later ferry", canvas).boundingBox();
  await page.mouse.move(tile.x + 18, tile.y + 18);
  await page.mouse.down();
  try {
    await page.mouse.move(tile.x + 98, tile.y + 45, { steps: 12 });
    const moved = await button("The later ferry", canvas).boundingBox();
    assert.ok(moved.x > tile.x);
    assert.deepEqual(await sent(), []);
  } finally {
    await page.mouse.up();
  }
  // A newer saved file can paint the same video with different track data.
  // Recovery keeps the host's exact tracks in the private draft.
  await open(1400, "mix&monitorVideo&items");
  const live = await page.evaluate(async () => {
    const scene = structuredClone(window.mixedScene);
    scene.tracks[0].video.border = "none";
    await window.project({ action: "save", scene });
    window.dispatchEvent(new Event("focus"));
    return window.mixedScene;
  });
  await button("Reload").waitFor();
  await button("Open TV copy").click();
  await button("Discard", page.getByRole("dialog")).click();
  await page.waitForFunction(() =>
    window.actions.some((c) => c.action === "readLive"),
  );
  await button("Scene options").click();
  await page.getByRole("menuitem", { name: "Save variant" }).click();
  const variant = page.getByRole("dialog");
  await variant.getByLabel("Variant name").fill("Private recovery");
  await button("Save variant", variant).click();
  await variant.waitFor({ state: "hidden" });
  const edited = await page.evaluate(() => window.lastSavedScene);
  // Save variant deliberately allocates fresh track IDs. All other fields,
  // including omitted vs explicit borders, must match the recovered copy.
  assert.notEqual(edited.id, live.id);
  assert.equal(
    new Set(edited.tracks.map((t) => t.id)).size,
    live.tracks.length,
  );
  for (const track of edited.tracks)
    assert.ok(track.id && !live.tracks.some((t) => t.id === track.id));
  assert.deepEqual(
    edited.tracks.map((track, index) => ({
      ...track,
      id: live.tracks[index].id,
    })),
    live.tracks,
  );
  assert.deepEqual(await sent(), []);

  // A mixed group can show a paged clue even when a TV lacks image output.
  await open(1400);
  await page.evaluate(() => window.setScreenSizes([[1280, 720], null]));
  await button(/^All screens/).click();
  await page.getByText(/Choose More ways to preview/).waitFor();
  const pages = page.getByRole("menuitem", { name: "Preview as pages" });
  const clue = "A".repeat(1999) + "🌊";
  await text.fill(clue + "B");
  await button("More ways to preview").click();
  await pages.waitFor();
  assert.ok(await pages.isDisabled());
  await page
    .getByText(/Use 1–2,000 characters/)
    .first()
    .waitFor();
  await page.keyboard.press("Escape");
  await text.fill(clue);
  await page.evaluate((text) => {
    window.previewFrame = {
      title: "Clue",
      text,
      wholeBody: false,
      proof: "approved",
    };
  }, clue);
  await button("More ways to preview").click();
  await pages.click();
  await page.getByRole("article", { name: "Public text" }).waitFor();
  const preview = await page.evaluate(() =>
    window.actions.find((c) => c.action === "preview"),
  );
  assert.equal(preview.target, 0);
  assert.equal(preview.message, clue);
  assert.equal(preview.scene, undefined);
  assert.equal(preview.id, undefined);
  assert.equal(
    await page.evaluate(() => window.actions.some((c) => c.action === "show")),
    false,
  );
  await button("Show on all screens").click();
  await page.waitForFunction(() =>
    window.actions.some((c) => c.action === "show"),
  );
  const show = await page.evaluate(() =>
    window.actions.find((c) => c.action === "show"),
  );
  assert.equal(show.target, 0);
  assert.equal(show.proof, "approved");
  assert.equal(show.message, clue);
  assert.equal(show.scene, undefined);
  await open(1400, "oldChecks");
  await page
    .getByText(/Update the host and reopen Scenes/)
    .first()
    .waitFor();
  assert.ok(await button("Preview for Screen 1").isDisabled());
  await openTvCopy(page, button);
  assert.ok(await button("Preview for Screen 1").isDisabled());
  assert.equal(
    await page.evaluate(() =>
      window.actions.some((c) => c.action === "editLive"),
    ),
    false,
  );
  assert.deepEqual(await sent(), []);
  await open(1400, "items&camera");
  await button("New scene").click();
  const modal = page.getByRole("dialog");
  await modal.getByPlaceholder("The Lantern Inn").fill("Two boards");
  await button("Encounter", modal).click();
  await modal.locator("select").first().selectOption("encounter");
  await button(/Portrait ·/, modal).click();
  await modal.getByText("Battle map · Ready for preview").waitFor();
  await modal.getByText("Turn order · Ready for preview").waitFor();
  await button("Prepare scene", modal).click();
  await modal.waitFor({ state: "hidden" });
  await button(/Battle map.*harbour|harbour.*Battle map/i, canvas).waitFor();
  await button(/Turn order.*harbour|harbour.*Turn order/i, canvas).waitFor();
  await button("Undo").click();
  await button("Add the first item", canvas).waitFor();
  await button("Redo").click();
  await button(/Turn order.*harbour|harbour.*Turn order/i, canvas).waitFor();
  console.log(
    "Rejected captions remain local, corrected edits resume, and two encounter boards undo together",
  );
}
