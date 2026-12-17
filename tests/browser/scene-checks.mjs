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
  await button("Edit live").click();
  await button("Stop live").waitFor();
  // A slow valid result cannot publish over a newer invalid input.
  await page.evaluate(() => {
    const project = window.project;
    window.project = async (input) => {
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
  await text.fill("1/");
  await page.getByText(/Not sent · Use plain text/).waitFor();
  await page.evaluate(() => window.finishCaptionCheck());
  assert.deepEqual(await sent(), []);
  await button("Stop live").focus();
  assert.equal(await text.inputValue(), "1/");
  assert.ok(await button("Save scene").isDisabled());
  await text.fill("1/2");
  await page.waitForFunction(() =>
    window.actions.some(
      (c) => c.action === "updateLive" && c.scene.items[0].text === "1/2",
    ),
  );
  await text.fill("https://example.org");
  await page.getByText(/Not sent · Use plain text/).waitFor();
  await text.press("Escape");
  assert.equal(await text.inputValue(), "1/2");
  assert.deepEqual(await sent(), ["1/2"]);
  await button("Stop live").click();
  await button("Save scene").click();
  await page.waitForFunction(
    () => window.lastSavedScene?.items[0].text === "1/2",
  );
  await page.evaluate(() => window.offline(true));
  await page
    .getByText(/Host offline/)
    .first()
    .waitFor();
  assert.equal(await page.evaluate(() => window.leaveScenes()), true);
  await open(1400);
  await text.fill("North\nEast\nSouth\nWest");
  await page.getByText("Frame style", { exact: true }).click();
  await page.waitForFunction(
    () =>
      document.querySelector(
        'select[aria-label="Text alignment"] option:checked',
      )?.textContent === "Auto · Left",
  );
  await page.getByLabel("Border", { exact: true }).selectOption("gold");
  assert.equal(await page.getByLabel("Text alignment").inputValue(), "left");
  await button("Reset style").click();
  assert.equal(await page.getByLabel("Text alignment").inputValue(), "auto");
  await open(1400, "oldChecks");
  await page
    .getByText(/Update the host and reopen Scenes/)
    .first()
    .waitFor();
  assert.ok(await button("Preview for Screen 1").isDisabled());
  await button("Edit live").click();
  await page.getByText(/current display is unchanged/).waitFor();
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
