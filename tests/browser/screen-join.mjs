// A TV joins a table from the list with one press, without the room code.
/* global document, window */
import assert from "node:assert/strict";
import { launchBrowser, mount } from "./harness.mjs";

const browser = await launchBrowser();
try {
  const tab = await browser.newPage({
    viewport: { width: 1280, height: 720 },
  });
  tab.setDefaultTimeout(10000);
  const errors = [];
  tab.on("pageerror", (error) => errors.push(error.message));
  await mount(tab, "tests/browser/screen-join-fixture.jsx", {
    "@tauri-apps/api/app": 'export const getVersion = async () => "0.8.0";',
    "@/lib/platform": `export * from "@/lib/../lib/platform";
      export const isMobile = true;
      export const isTv = true;`,
  });
  const press = (key) => tab.keyboard.press(key);
  const gm = (change) =>
    tab.evaluate((value) => Object.assign(window.gm, value), change);
  const shot = async (name) => {
    if (process.env.SCREENSHOT)
      await tab.screenshot({ path: `${process.env.SCREENSHOT}-${name}.png` });
  };
  const row = (name) => tab.getByRole("button", { name });
  const frame = tab.frameLocator("iframe");
  const join = frame.getByRole("button", { name: "Join this table" });
  const phrase = frame.getByText("Amber 0042");
  const focused = () =>
    tab.evaluate(() => {
      const active = document.activeElement;
      return (active?.contentDocument?.activeElement ?? active)?.textContent;
    });

  await tab.goto("http://127.0.0.1/");
  await row("Night Harbour").waitFor();
  assert.match(await row("Old Mill").innerText(), /D&D 5e[\s\S]*Show here/);

  // A player's list leaves out a table that is only there for screens.
  await row("Join as a player").click();
  await tab.getByText("Night Harbour").waitFor();
  assert.equal(await tab.getByText("Old Mill").count(), 0);
  await tab.reload();

  // The GM of one table connects a screen. Its row says so.
  await gm({ open: ["mill"] });
  await row("Old Mill").getByText("Ready to connect a screen").waitFor();
  assert.match(await row("Old Mill").innerText(), /Join/);
  assert.doesNotMatch(await row("Night Harbour").innerText(), /Ready|Join/);
  await shot("list");

  // One press asks. The GM compares the phrase and allows it.
  await press("ArrowDown");
  assert.match(await focused(), /Old Mill/);
  await press("Enter");
  await phrase.waitFor();
  assert.deepEqual(await tab.evaluate(() => window.gm.asks), [
    { id: "mill", body: {} },
  ]);
  await shot("phrase");
  await gm({ state: "blank" });
  await frame.getByText("Screen 1 connected").waitFor();

  // Denied: the reason shows, and it does not ask again by itself.
  await gm({ state: "closed", reason: "The GM turned this screen down." });
  await frame.getByText("The GM turned this screen down.").waitFor();
  await frame.getByLabel("Room code").waitFor();
  assert.equal(await join.isVisible(), false);
  assert.equal(await tab.evaluate(() => window.gm.asks.length), 1);

  // A table that is not ready yet: its page waits, then one press is enough.
  await tab.goto("http://127.0.0.1/");
  await row("Night Harbour").waitFor();
  assert.match(await focused(), /Night Harbour/);
  await press("Enter");
  await frame.getByText("Ask the GM to open screen pairing").waitFor();
  assert.equal(await frame.locator("#error").isVisible(), false);
  await gm({ open: ["harbour"] });
  await join.waitFor();
  await shot("ready");
  assert.equal(await focused(), "Join this table");
  await press("Enter");
  await phrase.waitFor();
  assert.deepEqual(await tab.evaluate(() => window.gm.asks), [
    { id: "harbour", body: {} },
  ]);

  // The GM's side of it: open the connection, see the phrase, allow it.
  await tab.goto("http://127.0.0.1/?gm");
  await tab.getByText("Choose this table in the list").waitFor();
  await tab.getByText("003002").waitFor();
  await shot("gm-open");
  // The computer changes network with the Table panel closed: the address
  // the GM picked is replaced by the new one.
  const address = tab.getByLabel("or enter its address");
  await tab.getByRole("combobox").selectOption("http://192.168.1.10/");
  assert.equal(await address.inputValue(), "http://192.168.1.10/screen");
  await tab.evaluate(() => (window.gm.host.addresses = ["172.20.10.2:80"]));
  await tab.waitForFunction(() =>
    [...document.querySelectorAll("input")].some(
      (input) => input.value === "http://172.20.10.2/screen",
    ),
  );
  await gm({ asked: true });
  await tab.getByText("A screen wants to connect.").waitFor();
  await tab.getByText("Amber 0042").waitFor();
  await shot("gm-phrase");
  await tab.getByRole("button", { name: "Allow screen" }).click();
  await tab.waitForFunction(() => window.gm.sent.includes("allow"));
  assert.deepEqual(await tab.evaluate(() => window.gm.sent), ["open", "allow"]);
  assert.deepEqual(errors, []);
  console.log("A TV joins from the list, or once its GM is ready: ok");
} finally {
  await browser.close();
}
