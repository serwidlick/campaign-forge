/* global document, process, window */
// Make a pack and import one with only the keyboard, against in-memory
// answers. Set PACK_SHOTS to a folder to also save screenshots there.
import assert from "node:assert/strict";
import path from "node:path";
import { launchBrowser, mount } from "./harness.mjs";

const shots = process.env.PACK_SHOTS;
const browser = await launchBrowser();
try {
  const page = await browser.newPage({
    viewport: { width: 1100, height: 760 },
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await mount(page, "tests/browser/adventure-pack-fixture.jsx", {});
  // The app decides whether it is on the desktop as its modules load.
  await page.addInitScript(() => (window.__TAURI_INTERNALS__ = {}));
  await page.goto("http://127.0.0.1/");
  const shot = async (name) => {
    if (shots) await page.screenshot({ path: path.join(shots, name) });
  };
  /** Tab until the wanted control has focus, as a keyboard user would. */
  const tabTo = async (locator) => {
    for (let n = 0; n < 60; n++) {
      await page.keyboard.press("Tab");
      if (await locator.evaluate((node) => node === document.activeElement))
        return;
    }
    assert.fail("Tab never reached " + locator);
  };
  const button = (name) => page.getByRole("button", { name });
  const press = async (locator, key = "Enter") => {
    await tabTo(locator);
    await page.keyboard.press(key);
  };
  const menu = async (item) => {
    await press(page.getByRole("button", { name: "Import", exact: true }));
    await page.locator('[role="menuitem"]:focus').waitFor();
    const wanted = page.locator('[role="menuitem"]:focus', { hasText: item });
    for (let n = 0; n < 6 && !(await wanted.count()); n++)
      await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
  };
  const narrow = async (name) => {
    await page.setViewportSize({ width: 380, height: 700 });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      true,
      name + " scrolls sideways",
    );
    await shot(name);
    await page.setViewportSize({ width: 1100, height: 760 });
  };

  await menu("Make an adventure pack");
  const hero = page.getByRole("checkbox", { name: /ranger/ });
  await hero.waitFor();
  assert.equal(await hero.isChecked(), false);
  assert.equal(
    await page.getByRole("checkbox", { name: /Diary/ }).isDisabled(),
    true,
  );
  await press(page.getByRole("checkbox", { name: /^Quay at dusk/ }), "Space");
  await page.getByText("3 items ticked").waitFor();
  const waves = page.getByRole("checkbox", { name: /Waves/ });
  assert.equal(await waves.isChecked(), false);
  await press(waves, "Space");
  await page.getByText("Only share music and films").waitFor();
  await shot("contents.png");
  await narrow("contents-narrow.png");
  await press(button("Next: clean up"));
  assert.equal(
    await page.getByRole("checkbox", { name: /Reset play/ }).isChecked(),
    true,
  );
  await shot("clean.png");
  await press(button("Next: details"));
  assert.equal(await page.getByLabel("Author").inputValue(), "");
  assert.equal(await button("Build and review").isDisabled(), true);
  await tabTo(page.getByLabel("Title"));
  await page.keyboard.type("The salt quay");
  await shot("details.png");
  await press(button("Build and review"));
  await page.getByText("plays in this campaign").waitFor();
  const save = button("Save pack");
  assert.equal(await save.isDisabled(), true);
  await press(button("The Eel Inn"));
  await page.getByLabel("elements/location/inn.md").waitFor();
  await press(button(/^Show .*m4a/));
  await page.locator("audio[controls]").waitFor();
  await shot("review.png");
  await narrow("review-narrow.png");
  await press(
    page.getByRole("checkbox", { name: /I have the right/ }),
    "Space",
  );
  await press(save);
  await page.getByText("Pack saved").waitFor();

  await menu("Adventure pack");
  await press(button("Choose a pack"));
  await page.getByText("contains spoilers for players").waitFor();
  assert.equal(await page.getByText("The Eel Inn").count(), 0);
  await shot("cover.png");
  await press(button("Review its pages"));
  await press(
    page.getByRole("checkbox", { name: "Import The Eel Inn" }),
    "Space",
  );
  await press(button("The Eel Inn"));
  await page.getByText("<script>alert(1)</script>").waitFor();
  await shot("import.png");
  await narrow("import-narrow.png");
  await press(button("Import 1 page and 1 scene"));
  await page.getByText("1 scene added").waitFor();
  const choices = await page.evaluate(
    () => window.sent.find(([c]) => c === "import_pack")[1].choices,
  );
  assert.deepEqual(choices, { skip: ["inn"], replace: [], copy: false });
  assert.deepEqual(errors, []);
  console.log("Adventure pack flows passed");
} finally {
  await browser.close();
}
