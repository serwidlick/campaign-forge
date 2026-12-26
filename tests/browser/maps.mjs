import assert from "node:assert/strict";
import { mount } from "./harness.mjs";

const stubs = {
  "@/stores/table-store":
    "import {create} from 'zustand';export const useTableStore=create(()=>({}));",
  "@/lib/tauri": `export const table={},captures={},isRemoteGm=()=>false,sceneCommand=input=>window.project(input),errorMessage=e=>e.message||String(e);
    export const storage={
      async readAsset(){return window.picture();},
      async readElement(){return structuredClone(window.current());},
      async saveElement(input){return window.saveMap(input);},
      async importMapImage(id,file){return window.importMap(id,file);},
      async listElements(){return [window.current()];},
      async onFilesChanged(callback){window.changed=callback;return ()=>{if(window.changed===callback)window.changed=null;};}
    };`,
  "@tauri-apps/api/webview": `export const getCurrentWebview = () => ({
    onDragDropEvent: async listen => {
      window.dropListeners.add(listen);
      return () => window.dropListeners.delete(listen);
    }
  });`,
  "@/lib/platform":
    "export const inTauri=location.search.includes('multiple'),isMobile=false,pickFile=async()=>'b.png';",
};

export async function checkMaps(browser) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => {
    console.error(e);
    errors.push(e.message);
  });
  page.setDefaultTimeout(5000);
  const button = (name) =>
    page
      .getByRole("button", { name, exact: true })
      .filter({ visible: true })
      .first();
  const surface = page.getByLabel("Draw fog on the map");
  async function open(width, query = "") {
    await page.setViewportSize({ width, height: 820 });
    await page.goto("http://127.0.0.1/?" + query);
    await button("Fog of war").waitFor();
  }
  try {
    await mount(page, "tests/browser/map-fixture.jsx", stubs);
    await open(1360, "multiple");
    await page.waitForFunction(() => window.dropListeners.size === 2);
    await page.evaluate(() => {
      Object.defineProperty(window, "devicePixelRatio", { value: 1.5 });
      window.dropOver("drop", -1);
      window.dropOver("enter", 0);
    });
    const hint = page.getByText("Drop to replace the map image", {
      exact: true,
    });
    await hint.first().waitFor();
    assert.equal(await hint.count(), 1);
    await page.evaluate(() => window.dropOver("over", 1));
    await page
      .locator("section")
      .nth(1)
      .getByText("Drop to replace the map image")
      .waitFor();
    await page.evaluate(() => {
      window.delayImport = true;
      window.dropOver("drop", 1);
      window.dropOver("drop", 1);
    });
    await page.waitForFunction(() => !!window.finishImport);
    await page.evaluate(() => window.finishImport());
    await page.waitForFunction(() => window.second().image.endsWith("b.png"));
    assert.deepEqual(await page.evaluate(() => window.imports), ["second"]);
    assert.equal(
      await page.evaluate(() => window.current().image),
      "assets/maps/a.png",
    );
    console.log(
      "Native drop at 150% scaling replaces only the map under the pointer",
    );
    await open(1050, "legacy");
    assert.equal(await button("Fog of war").isDisabled(), true);
    await open(1280, "details");
    async function checkPaths(root) {
      const road = root.locator('path[stroke="#7dd3fc"]').first();
      const wood = root.locator('path[stroke="#6fcf8a"]').first();
      await road.waitFor();
      assert.equal(await road.getAttribute("stroke-width"), "3");
      assert.equal(await road.getAttribute("stroke-opacity"), "0.8");
      assert.equal(await wood.getAttribute("stroke-width"), "1.5");
      assert.equal(await wood.getAttribute("fill-opacity"), "0.2");
      // A road crossing a territory must stay above it, also after the
      // marker effects run again or the player preview is opened.
      assert.ok(
        await road.evaluate((path) => {
          const point = path
            .getPointAtLength(path.getTotalLength() * 0.4)
            .matrixTransform(path.getScreenCTM());
          return document.elementFromPoint(point.x, point.y) === path;
        }),
      );
      await root
        .locator(".cf-territory-label")
        .getByText("Wood <west>", { exact: true })
        .first()
        .waitFor();
    }
    const map = page.locator(".leaflet-container").first();
    await checkPaths(map);
    await page.getByText("Coast <road>", { exact: true }).first().click();
    const routeName = page.getByRole("textbox", { name: "Route", exact: true });
    await routeName.fill("Cliff path");
    await button("Use colour #86efac").click();
    await page.waitForFunction(
      () => window.current().routes[0].color === "#86efac",
    );
    const routes = await page.evaluate(() => window.current().routes);
    assert.equal(routes[0].name, "Cliff path");
    assert.equal(routes[0].points[0].survey, "original");
    assert.deepEqual(routes[1], {
      id: "incomplete",
      shared: true,
      element: "",
      points: [{ x: 4 }, null],
    });
    await button("Add pin").click();
    await map.click({ position: { x: 350, y: 120 } });
    await page.getByRole("textbox", { name: "Pin label" }).waitFor();
    assert.equal(await routeName.count(), 0);
    assert.equal(await page.evaluate(() => window.current().pins.length), 1);
    console.log(
      "Map edits preserve raw geometry, merge blur and colour changes, and select one detail",
    );
    await open(1280, "details");
    await button("Fog of war").click();
    await button("Preview draft").click();
    await checkPaths(page.getByRole("dialog"));
    console.log(
      "GM and player projections share path styles and plain-text captions",
    );
    for (const width of [390, 1280]) {
      await open(width);
      await button("Fog of war").click();
      await surface.waitFor();
      await page.getByText(/Use Blank to clear the TV/).waitFor();
      if (process.env.CF_SCENE_SHOTS)
        await page.screenshot({
          path: "src-tauri/target/fog-" + width + ".png",
        });
      const rect = await surface.boundingBox();
      const x = rect.x + rect.width / 2,
        y = rect.y + rect.height / 2;
      assert.ok(rect.height > 150 && rect.width > 200);
      assert.ok(
        await page
          .getByRole("dialog")
          .evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
      );
      await page.mouse.move(x - 45, y);
      await page.mouse.down();
      await page.mouse.move(x + 45, y, { steps: 10 });
      await page.mouse.up();
      await button("Undo").click();
      assert.equal(await button("Undo").isDisabled(), true);
      await button("Redo").click();
      await button("Polygon").click();
      await surface.focus();
      await page.keyboard.press("Space");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Space");
      await page.keyboard.press("Escape");
      assert.equal(await surface.isVisible(), true);
      await button("Cover").click();
      await surface.focus();
      for (const key of [
        "Space",
        "ArrowLeft",
        "Space",
        "ArrowUp",
        "Space",
        "Enter",
      ])
        await page.keyboard.press(key);
      await button("Preview draft").click();
      await page.getByText("Gate", { exact: true }).first().waitFor();
      await button("Blank 1").click();
      await page.waitForFunction(() =>
        window.actions.some((a) => a.action === "blank" && a.target === 1),
      );
      await button("Back to edit").click();
      await page.evaluate(() => (window.delayPreview = true));
      await button("Preview draft").click();
      await page.waitForFunction(() => !!window.finishPreview);
      await page.evaluate(() => {
        window.changed({ elementIds: ["linked-page"] });
        window.finishPreview();
      });
      await page.waitForFunction(
        () => document.querySelector('[aria-label="Undo"]')?.disabled === false,
      );
      await button("Preview draft").waitFor();
      assert.equal(await button("Back to edit").count(), 0);
      assert.equal(
        await page.evaluate(
          () => window.actions.filter((a) => a.operation === "apply").length,
        ),
        0,
      );
      await page.evaluate(() => {
        window.rejectNext = true;
      });
      await button("Apply to map").click();
      await page.getByText("Test conflict", { exact: true }).waitFor();
      assert.equal(await button("Undo").isDisabled(), false);
      await page.evaluate(() => window.connection("reconnecting"));
      await page.getByText("Reconnect to the host", { exact: false }).waitFor();
      await page.evaluate(() => window.connection("connected"));
      await button("Recheck map").click();
      await surface.waitFor();
      await button("Apply to map").click();
      await page
        .getByText("Refresh sent to 2 screens", { exact: false })
        .waitFor();
      const results = await page.evaluate(() =>
        window.actions.filter((a) => a.operation === "apply"),
      );
      assert.deepEqual(results[1].revealed, results[0].revealed);
      assert.ok(results[1].revealed.length);
      assert.notEqual(results[1].token, results[0].token);
      await button("Fog of war").click();
      await button("Make private").click();
      await page.getByText(/This map is private/).waitFor();
      await button("Cover all").click();
      await page.keyboard.press("Escape");
      await button("Cancel").click();
      await button("Discard").click();
      await button("Discard changes").click();
      assert.equal(
        await page.evaluate(() => window.current().fog.published),
        false,
      );
      assert.ok(
        await page.evaluate(() => window.current().fog.revealed.length),
      );
      page.once("dialog", (d) => d.dismiss());
      await button("Replace image").click();
      assert.equal(
        await page.evaluate(() => window.current().image),
        "assets/maps/a.png",
      );
      page.once("dialog", (d) => d.accept());
      await button("Replace image").click();
      await page.waitForFunction(
        () => window.current().image === "assets/maps/b.png",
      );
      assert.deepEqual(
        await page.evaluate(() => window.current().fog.revealed),
        [],
      );
      await button("Fog of war").click();
      await button("Turn off fog").click();
      await page
        .getByText(/Showing it in a scene or sharing it again/)
        .waitFor();
      await button("Turn off and make private").click();
      await page.waitForFunction(
        () => !window.current().fog && window.current().shared === false,
      );
      console.log(
        width +
          "px · map brush, keyboard polygon, preview, conflict, reconnect, cover, discard and replacement",
      );
    }
    await open(1280);
    await page.evaluate(() => (window.delayBegin = true));
    await button("Fog of war").click();
    await page.waitForFunction(() => !!window.finishBegin);
    await page.evaluate(() => {
      window.connection("reconnecting");
      window.connection("connected");
      window.finishBegin();
    });
    await button("Recheck map").waitFor();
    assert.equal(await surface.count(), 0);
    const old = await page.evaluate(() => window.lastBegin);
    await button("Recheck map").click();
    await page.waitForFunction((old) => window.lastBegin !== old, old);
    await page.evaluate(() => {
      window.closeBoard();
      window.finishBegin();
    });
    await page.waitForFunction(
      () => window.actions.filter((a) => a.operation === "discard").length >= 2,
    );
    assert.deepEqual(
      await page.evaluate(() =>
        window.actions
          .filter((a) => a.operation === "discard")
          .map((a) => a.token),
      ),
      [old, await page.evaluate(() => window.lastBegin)],
    );
    console.log(
      "Interrupted fog sessions release both the original and a late replacement lock",
    );
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error(await page.locator("body").innerText());
    await page.screenshot({ path: "src-tauri/target/fixture-failure.png" });
    throw error;
  } finally {
    await page.close();
  }
}
