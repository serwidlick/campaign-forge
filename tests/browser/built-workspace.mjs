// Smoke-test the production chunks after pnpm build. All requests are
// intercepted locally and only synthetic campaign data reaches the app.
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { launchBrowser } from "./harness.mjs";

// Exercise the production cascade without requiring a map image or a live TV.
async function checkPanelStyles(page) {
  const styles = await page.evaluate(() => {
    const map = document.createElement("div");
    map.className = "leaflet-container";
    const pane = document.createElement("div");
    pane.className = "leaflet-pane";
    map.append(pane);
    const ping = document.createElement("span");
    ping.className = "scene-ping";
    document.body.append(map, ping);
    const result = {
      mapOverflow: getComputedStyle(map).overflow,
      panePosition: getComputedStyle(pane).position,
      pingPosition: getComputedStyle(ping).position,
      pingEvents: getComputedStyle(ping).pointerEvents,
    };
    map.remove();
    ping.remove();
    return result;
  });
  assert.deepEqual(styles, {
    mapOverflow: "hidden",
    panePosition: "absolute",
    pingPosition: "absolute",
    pingEvents: "none",
  });
}

const assets = new Set(await readdir("dist/assets"));
const browser = await launchBrowser();
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  const errors = [];
  const scripts = [];
  let allowSceneLoad = false;
  let allowPlayerLoad = false;
  const playerDownload = Promise.withResolvers();
  let blockPanelStyles = false;
  page.on("pageerror", (e) => {
    console.error(e);
    errors.push(e.message);
  });
  await page.route("**/*", (route) => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== "http://127.0.0.1") return route.abort();
    if (pathname === "/") return route.fulfill({ path: "dist/index.html" });
    const name = pathname.slice("/assets/".length);
    if (!pathname.startsWith("/assets/") || !assets.has(name))
      return route.abort();
    if (blockPanelStyles && name.endsWith(".css")) return route.abort();
    if (name.endsWith(".js")) {
      if (!allowSceneLoad && name.startsWith("ScenesPanel-"))
        return route.abort();
      if (!allowPlayerLoad && name.startsWith("PlayerScreen-")) {
        return playerDownload.promise.then(() => route.abort());
      }
      scripts.push(name);
    }
    return route.fulfill({ path: "dist/assets/" + name });
  });
  await page.addInitScript(() => {
    const note = {
      id: "11111111-2222-3333-4444-555555555555",
      type: "note",
      name: "The lantern",
      tags: [],
      links: [],
      version: "one",
      body: "Light the beacon.",
      extra: {},
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
    };
    window.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: "main" },
        currentWebview: { label: "main" },
      },
      transformCallback: () => 0,
      unregisterCallback() {},
      async invoke(command) {
        switch (command) {
          case "get_campaign":
            return {
              id: "harbour",
              name: "The coast",
              path: "/test",
              system: "dnd5e",
            };
          case "list_elements":
            return [note];
          case "read_element":
            return note;
          case "scene_command":
            return { scenes: [], media: [], sceneVersion: 3 };
          case "table_discover":
          case "list_trash":
          case "list_conversations":
          case "list_shared_elements":
            return [];
          default:
            return null;
        }
      },
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  });
  await page.goto("http://127.0.0.1/");
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("Scenes").waitFor();
  assert.ok(!scripts.some((s) => s.startsWith("ScenesPanel-")));
  await page.getByText("The lantern", { exact: true }).first().click();
  await page.locator(".tiptap").getByText("Light the beacon.").waitFor();
  await checkPanelStyles(page);
  blockPanelStyles = true;
  await button("Scenes").click();
  await button("Try again").waitFor();
  await button("Back").waitFor();
  allowSceneLoad = true;
  await button("Try again").click();
  await button("New scene").first().waitFor();
  await checkPanelStyles(page);
  await button("Back").click();
  await button("Scenes").click();
  await button("New scene").first().waitFor();
  assert.equal(scripts.filter((s) => s.startsWith("ScenesPanel-")).length, 1);
  await button("Back").click();

  // The exit must be available while downloading and after a failure.
  await button("Preview").click();
  await button("Back to GM view").waitFor();
  assert.equal(await button("Try again").count(), 0);
  playerDownload.resolve();
  await button("Try again").waitFor();
  await button("Back to GM view").click();
  await page.locator(".tiptap").getByText("Light the beacon.").waitFor();
  allowPlayerLoad = true;
  await button("Preview").click();
  await page.getByText(/Previewing as a player:/).waitFor();
  await checkPanelStyles(page);
  await button("Back to GM view").click();
  await button("Scenes").waitFor();
  assert.equal(scripts.filter((s) => s.startsWith("PlayerScreen-")).length, 1);
  assert.ok(!scripts.some((s) => s.startsWith("agent-")));
  assert.deepEqual(errors, []);
  console.log(
    "Built GM workspace recovered Scenes and player preview, preserved map and ping styles and returned to Markdown.",
  );
} finally {
  await browser.close();
}
