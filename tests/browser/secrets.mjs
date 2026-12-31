/* global console, document, process, sessionStorage, localStorage, window */
// Secrets with their real screens: a GM recording a discovery, and players
// finding their clues in the app on a TV and on the page the host serves to
// phones. Set SECRET_SHOTS to a folder to keep pictures.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { launchBrowser, mount } from "./harness.mjs";

const origin = "http://127.0.0.1";
const browser = await launchBrowser();
const failures = [];
async function open(viewport) {
  const tab = await browser.newPage({ viewport });
  tab.setDefaultTimeout(10000);
  tab.on("pageerror", (error) => failures.push(error.message));
  return tab;
}
const shot = (tab, name) =>
  process.env.SECRET_SHOTS &&
  tab.screenshot({ path: path.join(process.env.SECRET_SHOTS, name + ".png") });
const record = (tab, id) => tab.evaluate((id) => window.record(id), id);

async function gm() {
  const tab = await open({ width: 900, height: 1000 });
  await mount(tab, "tests/browser/secrets-fixture.jsx", {});
  await tab.goto(origin);
  await tab.waitForFunction(() => window.openPage);
  const show = (id) => tab.evaluate((id) => window.openPage(id), id);
  const dialog = tab.getByRole("dialog");

  // From the witness's page, in three clicks.
  await show("ivel");
  const reveal = tab.getByRole("region", { name: "Can reveal" });
  await reveal.getByText("Nobody knows · If pressed").waitFor();
  await shot(tab, "gm-can-reveal");
  await reveal.getByRole("button", { name: "Learned" }).click();
  assert.equal(await dialog.getByText("Other GM").count(), 0);
  assert.equal(await dialog.getByLabel("When?").inputValue(), "s7");
  assert.equal(await dialog.getByLabel("How?").inputValue(), "w1");
  await dialog.getByLabel("Mira").click();
  await dialog
    .getByRole("heading", { name: "The ledger is a forgery" })
    .waitFor();
  await dialog.getByText("The ink is newer.").waitFor();
  assert.equal(await dialog.getByText("He was paid.").count(), 0);
  await shot(tab, "gm-learned");
  // The host saves it but its answer is lost. Pressing again adds nothing.
  await tab.evaluate(() => (window.loseAnswers = 1));
  const confirm = dialog.getByRole("button", { name: "Record and show" });
  await confirm.click();
  await dialog.getByText("The host did not answer.").waitFor();
  await confirm.click();
  await dialog.waitFor({ state: "detached" });
  const calls = await tab.evaluate(() => window.calls);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  assert.deepEqual((await record(tab, "forged")).learned, [
    {
      id: calls[0].row,
      by: ["mira"],
      at: "x",
      session: "s7",
      via: "w1",
      sent: true,
    },
  ]);
  await reveal.getByText("Known to Mira · If pressed").waitFor();

  // The same reminder in an encounter, and the session's own list.
  await show("fight");
  await reveal.getByText(/Harbourmaster Ivel · Known to Mira/).waitFor();
  await show("s7");
  await tab.getByRole("heading", { name: "Secrets learned" }).waitFor();
  await tab.getByText("Harbourmaster Ivel · On their devices").waitFor();

  // Without a title and text nothing can be sent.
  await tab.getByLabel("Secret", { exact: true }).selectOption("blank");
  await tab.getByRole("button", { name: "Learned", exact: true }).click();
  await dialog.getByText("recorded, not sent").waitFor();
  await dialog.getByRole("button", { name: "Add a player by name" }).click();
  await dialog.getByLabel("Player’s name").fill("Ada");
  await tab.keyboard.press("Enter");
  assert.ok(await dialog.getByLabel("Ada").isChecked());
  await dialog
    .getByText("Nothing is sent until you write a title and text for players.")
    .waitFor();
  await dialog.getByRole("button", { name: "Record only" }).click();
  await dialog.waitFor({ state: "detached" });
  const [, ada] = (await record(tab, "blank")).learned;
  assert.equal(ada.session, "s7");
  assert.equal(ada.sent, undefined);

  // The secret's own page: no way to share it, and taking it back.
  await show("forged");
  await tab
    .getByText(/Update every computer that hosts this campaign/)
    .waitFor();
  await shot(tab, "gm-secret");
  assert.equal(await tab.getByRole("button", { name: "Private" }).count(), 0);
  assert.equal(await tab.getByText("Everyone at the table").count(), 0);
  await tab.getByLabel("Title for players").fill("The ledger lies");
  await tab.getByLabel("Add a way to find it").fill("tide led");
  await tab.keyboard.press("Enter");
  await tab.getByLabel("Note for The tide ledger").waitFor();
  assert.equal((await record(tab, "forged")).title, "The ledger lies");
  await tab.getByRole("button", { name: "Remove: learned by Mira" }).click();
  await tab.getByText("They may already have read it.").waitFor();
  await tab.getByRole("button", { name: "Remove", exact: true }).click();
  await tab.getByText("Nobody knows this yet.").waitFor();

  await tab.evaluate(() => window.openView());
  await tab.getByLabel("What does this player not know?").selectOption("tam");
  await tab.getByRole("button", { name: /Ivel forged/ }).waitFor();
  assert.equal(await tab.getByRole("button", { name: /The guild/ }).count(), 0);
  await shot(tab, "gm-secrets-view");
  await tab.getByRole("button", { name: "Fragile" }).click();
  await tab.getByText("Every unlearned secret has two ways or more.").waitFor();
  await tab.getByRole("button", { name: "Learned", exact: true }).click();
  await tab.getByRole("heading", { name: "#7 The Tide Turns" }).waitFor();
  await tab.getByRole("button", { name: "Review and send" }).click();
  await dialog.getByText(/Nothing is sent until you write/).waitFor();
  assert.ok(await dialog.getByRole("button", { name: "Send it" }).isDisabled());
  await tab.close();
}

const page = (id, name, type, extra = {}) => ({
  id,
  name,
  type,
  tags: [],
  links: [],
  version: "1",
  ...extra,
});
const SHARED = [
  page("s7", "The Tide Turns", "session", { number: 7 }),
  page("guild", "Salt Guild", "faction"),
  page("clue", "The ledger lies", "secret", { learnedIn: "s7" }),
  page("lamp", "The lamp oil", "secret"),
];

async function tv() {
  const tab = await open({ width: 1280, height: 720 });
  await mount(tab, "tests/browser/read-marks-fixture.jsx", {
    "@/lib/table-games.css?url": 'export default ""',
    "@/lib/table-safety.css?url": 'export default ""',
    "@/lib/table-rolls.css?url": 'export default ""',
  });
  await tab.goto(origin + "/?tv");
  await tab.waitForFunction(() => window.share);
  await tab.evaluate((list) => window.share(list), SHARED);
  const focused = () =>
    tab.evaluate(() => document.activeElement.textContent.trim());
  async function press(key, until, limit = 12) {
    for (let i = 0; i < limit; i++) {
      await tab.keyboard.press(key);
      if (until.test(await focused())) return;
    }
    assert.fail(`${key} never reached ${until}, only ${await focused()}`);
  }
  await tab.getByRole("button", { name: /What do we know\?/ }).focus();
  await tab.keyboard.press("Enter");
  await tab.keyboard.press("ArrowRight");
  await press("ArrowUp", /^Everything/);
  await press("ArrowDown", /^Clues\s*2$/);
  await tab.keyboard.press("Enter");
  await tab.getByRole("heading", { name: "#7 The Tide Turns" }).waitFor();
  await tab.getByRole("heading", { name: "No session" }).waitFor();
  // Level with the last clue; the headings are not stops on the way.
  await press("ArrowRight", /The lamp oil/, 1);
  await press("ArrowUp", /The ledger lies/, 1);
  await tab.keyboard.press("Enter");
  await tab.getByText("What the party knows.").waitFor();
  assert.equal(await tab.getByText(/secret/i).count(), 0);
  await shot(tab, "tv-clue");
  await press("ArrowRight", /#7 The Tide Turns/);
  await tab.keyboard.press("Enter");
  await tab
    .getByRole("heading", { name: "The Tide Turns", exact: true })
    .waitFor();
  await tab.close();
}

const file = (name) =>
  readFileSync(new URL("../../" + name, import.meta.url), "utf8");

async function phonePage() {
  const tab = await open({ width: 375, height: 740 });
  await tab.addInitScript((list) => {
    sessionStorage.setItem("cf.token", "seat");
    sessionStorage.setItem("cf.name", "Tam");
    localStorage.clear();
    let sent = false;
    window.next = () =>
      sent
        ? new Promise(() => {})
        : ((sent = true),
          Promise.resolve({
            version: 1,
            gm: false,
            spotlightSeq: 0,
            delta: { reset: true, removed: [], upserts: list },
          }));
  }, SHARED);
  await tab.route("**/*", (route) => {
    const { pathname } = new URL(route.request().url());
    const js = (body) =>
      route.fulfill({ body, contentType: "text/javascript" });
    if (pathname === "/")
      return route.fulfill({
        body: file("src-tauri/web/player.html"),
        contentType: "text/html",
      });
    if (/^\/(marked\.umd|nacl-fast\.min|purify\.min)\.js$/.test(pathname))
      return js(file("src-tauri/web" + pathname));
    if (pathname === "/read-marks.js") return js(file("src/lib" + pathname));
    if (pathname === "/real-live.js") return js(file("src/lib/table-live.js"));
    if (pathname === "/table-live.js")
      return js(`export * from "/real-live.js";
        export const tableSocket = () => ({ close() {}, next: window.next });`);
    if (pathname === "/api/table")
      return route.fulfill({
        json: { name: "The Salt Road", liveProtocol: "table.ws.v1" },
      });
    if (pathname === "/api/live/ticket")
      return route.fulfill({ json: { ticket: "t" } });
    const element = SHARED.find((e) => pathname === "/api/elements/" + e.id);
    return element
      ? route.fulfill({ json: { ...element, body: "What the party knows." } })
      : route.abort();
  });
  await tab.goto(origin);
  await tab.getByRole("button", { name: "Clues 2" }).click();
  assert.deepEqual(await tab.locator("#list li").allTextContents(), [
    "#7 The Tide Turns",
    "TThe ledger liesClue",
    "No session",
    "TThe lamp oilClue",
  ]);
  await shot(tab, "phone-clues");
  await tab.locator("#list button").first().click();
  await tab.getByText("What the party knows.").waitFor();
  assert.equal(await tab.locator("#reader .kind").textContent(), "Clue");
  assert.match(
    await tab.locator("#reader .facts").textContent(),
    /Learned in #7 The Tide Turns/,
  );
  await tab.close();
}

try {
  await gm();
  await tv();
  await phonePage();
  assert.deepEqual(failures, []);
  console.log("Secrets passed for the GM, on a TV and on the phone page.");
} finally {
  await browser.close();
}
