// Smoke-test the production chunks after pnpm build. All requests are
// intercepted locally and only synthetic campaign data reaches the app.
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { launchBrowser } from "./harness.mjs";

const assets = new Set(await readdir("dist/assets"));
const browser = await launchBrowser();
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  const errors = [];
  const scripts = [];
  let allowSceneLoad = false;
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
    if (
      !allowSceneLoad &&
      name.startsWith("ScenesPanel-") &&
      name.endsWith(".js")
    ) {
      return route.abort();
    }
    if (name.endsWith(".js")) scripts.push(name);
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
  await button("Scenes").click();
  await button("Try again").waitFor();
  await button("Back").waitFor();
  allowSceneLoad = true;
  await button("Try again").click();
  await button("New scene").first().waitFor();
  await button("Back").click();
  await button("Scenes").click();
  await button("New scene").first().waitFor();
  assert.equal(scripts.filter((s) => s.startsWith("ScenesPanel-")).length, 1);
  assert.ok(!scripts.some((s) => s.startsWith("agent-")));
  assert.deepEqual(errors, []);
  console.log(
    "Built GM workspace opened Markdown, recovered an interrupted scene load and reused it on the next visit.",
  );
} finally {
  await browser.close();
}
