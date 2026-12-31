/* global window */
// The mobile app in a browser, for the tests of its phone screens.
import { readFileSync } from "node:fs";
import { launchBrowser, mount } from "./harness.mjs";

const stylesheet = (name) =>
  `export default ${JSON.stringify(
    "data:text/css," +
      encodeURIComponent(
        readFileSync(new URL("../../src/lib/" + name, import.meta.url), "utf8"),
      ),
  )}`;

// React's development build, as `pnpm android:dev` has: only there does
// StrictMode run every effect twice.
process.env.NODE_ENV = "development";

// Built once, for a phone and a tablet.
const scripts = [];
let serve;
await mount(
  {
    addInitScript: async (script) => void scripts.push(script),
    route: async (_, handler) => void (serve = handler),
  },
  "tests/browser/mobile-player-fixture.jsx",
  {
    "@/lib/table-games.css?url": stylesheet("table-games.css"),
    "@/lib/table-presence.css?url": stylesheet("table-presence.css"),
    "@/lib/table-rolls.css?url": stylesheet("table-rolls.css"),
    "@/lib/table-safety.css?url": stylesheet("table-safety.css"),
    "@/lib/platform": `export * from "@/lib/../lib/platform";
      export const isMobile = true;
      export const isTv = false;`,
  },
);

export const browser = await launchBrowser();
export const failures = [];

export const phone = { width: 390, height: 844 };

export async function app(size, address, before) {
  const context = await browser.newContext({
    viewport: size,
    screen: size,
    hasTouch: true,
    isMobile: true,
  });
  for (const script of scripts) await context.addInitScript(script);
  await context.addInitScript(() => {
    window.modes = [];
    window.campaignForgeDisplay = {
      onmessage: null,
      postMessage: (mode) => window.modes.push(mode),
    };
    window.campaignForgeAwake = { postMessage() {} };
    // MainActivity.kt: Back is ours between "lobby" and "exit".
    window.goBack = () => {
      if (window.modes.at(-1) !== "lobby") return "left the app";
      window.campaignForgeDisplay.onmessage();
      return "handled";
    };
  });
  if (before) await context.addInitScript(before);
  await context.route("**/*", serve);
  const tab = await context.newPage();
  tab.setDefaultTimeout(8000);
  tab.on("pageerror", (error) => failures.push(error.message));
  tab.on("console", (message) => {
    if (message.type() === "error") failures.push(message.text());
  });
  await tab.goto("http://127.0.0.1/" + address);
  return tab;
}
