import { openTvCopy } from "./scene-harness.mjs";
import assert from "node:assert/strict";

// Sample the composited layer, including its mask and filters, rather than
// reading the underlying image. Each half of the fixture is a solid colour.
async function colours(surface, y = 0.5) {
  const png = await surface.screenshot();
  return surface.evaluate(
    async (_, { data, y }) => {
      const image = new Image();
      image.src = "data:image/png;base64," + data;
      await image.decode();
      const ctx = document.createElement("canvas").getContext("2d");
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(
        image,
        0,
        Math.floor(y * image.height),
        image.width,
        1,
        0,
        0,
        2,
        1,
      );
      const rgb = (x) => [...ctx.getImageData(x, 0, 1, 1).data].slice(0, 3);
      return [rgb(0), rgb(1)];
    },
    { data: png.toString("base64"), y },
  );
}

export async function checkSceneFog({ page, open, button, canvas }) {
  const view = page.getByRole("group", { name: "GM map view" });
  const players = button("Players", view);
  const exposed = [0, 255, 0];
  const masked = [exposed, [16, 18, 24]];
  const original = [exposed, [255, 0, 0]];
  async function expectPlayers() {
    assert.equal(await players.getAttribute("aria-pressed"), "true");
    await canvas
      .locator("img")
      .first()
      .evaluate((image) => image.decode());
    assert.deepEqual(await colours(canvas), masked);
  }
  async function preview() {
    await button("Preview for Screen 1").click();
    const dialog = page.getByRole("dialog");
    const frame = dialog.getByRole("img", { name: /^Public frame/ });
    assert.deepEqual(await colours(frame), masked);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    return page.evaluate(
      () => window.actions.findLast((cmd) => cmd.action === "preview").scene,
    );
  }

  await open(1400, "liveMap");
  await canvas.locator("img").first().waitFor();
  assert.equal(await view.count(), 0);
  await open(1400, "liveMap&fog");
  await expectPlayers();
  const [translucent] = await colours(canvas, 0.25);
  const before = await preview();
  assert.deepEqual(await page.evaluate(() => window.assetReads), []);
  await button("Grey fog", view).click();
  await canvas.getByText("GM only · Grey fog").waitFor();
  const [left, right] = await colours(canvas);
  assert.deepEqual(left, exposed);
  assert.ok(
    Math.max(...right) - Math.min(...right) <= 2 && right[0] > 24,
    "Hidden artwork should be grey, got " + right,
  );
  if (process.env.CF_SCENE_SHOTS)
    await page.screenshot({ path: "src-tauri/target/gm-fog.png" });
  await button("No fog", view).click();
  await canvas.getByText("GM only · No fog").waitFor();
  assert.deepEqual(await colours(canvas), original);
  assert.deepEqual(
    (await colours(canvas, 0.25))[0],
    translucent,
    "No fog must preserve PNG transparency",
  );
  assert.deepEqual(await page.evaluate(() => window.assetReads), ["map.png"]);
  assert.deepEqual(await preview(), before);
  assert.ok(await button("Save scene").isDisabled());

  // What the GM drew is part of the picture, under the fog as well.
  await open(1400, "liveMap&fog&walls");
  await button("No fog", view).click();
  await canvas.getByText("GM only · No fog").waitFor();
  assert.deepEqual(await colours(canvas), [
    [0, 0, 255],
    [0, 0, 255],
  ]);
  await button("Grey fog", view).click();
  await canvas.getByText("GM only · Grey fog").waitFor();
  const [open_, covered] = await colours(canvas);
  assert.deepEqual(open_, exposed, "Grey fog leaves the revealed part alone");
  assert.ok(
    Math.max(...covered) - Math.min(...covered) <= 2 && covered[0] < right[0],
    "A covered wall should be grey, got " + covered,
  );
  await open(1400, "liveMap&fog");
  await button(/^Last ferry/).click();
  await button("The ferry", canvas).waitFor();
  assert.equal(await view.count(), 0);
  await button(/^Hill road/).click();
  await expectPlayers();
  await openTvCopy(page, button);
  await button("No fog", view).click();
  await canvas.getByText("GM only · No fog").waitFor();
  assert.deepEqual(await colours(canvas), original);
  await players.click();
  await expectPlayers();
  assert.deepEqual(
    await page.evaluate(() =>
      window.actions.filter((c) => ["show", "updateLive"].includes(c.action)),
    ),
    [],
  );
  await page.evaluate(() => {
    window.readAsset = () => {
      throw new Error("Missing file");
    };
  });
  await button("No fog", view).click();
  await canvas.getByText(/GM image unavailable/).waitFor();
  assert.deepEqual(await colours(canvas), masked);
  await open(1400, "liveMap&fog");
  await button("Grey fog", view).click();
  await canvas.getByText("GM only · Grey fog").waitFor();
  await button("Interact").click();
  // Map controls start folded with the zoom as their summary.
  await page
    .locator("summary")
    .filter({ hasText: /^Map controls/ })
    .click();
  await page.getByRole("slider", { name: /Zoom/ }).press("End");
  const map = button("The coast", canvas);
  await map.press("ArrowRight");
  const projected = await map.locator("img").boundingBox();
  assert.ok(projected.width > 4 * (await canvas.boundingBox()).width);
  assert.deepEqual(
    await map.locator("svg:has(image)").boundingBox(),
    projected,
  );
  assert.deepEqual(await page.evaluate(() => window.assetReads), ["map.png"]);
  console.log(
    "GM fog views stay local, reset on navigation and preserve masked previews",
  );
}
