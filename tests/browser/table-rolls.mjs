/* global document, process, sessionStorage, window */
// Roll requests in every client: the page the host serves to phones (under
// its content policy), the app on a phone and on a TV, and the GM's
// encounter. Set ROLL_SHOTS to a folder to keep pictures of them.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { launchBrowser, mount } from "./harness.mjs";

const origin = "http://127.0.0.1";
const file = (name) =>
  readFileSync(new URL("../../" + name, import.meta.url), "utf8");
const browser = await launchBrowser();
const failures = [];
async function open(viewport) {
  const tab = await browser.newPage({ viewport });
  tab.setDefaultTimeout(15000);
  tab.on("pageerror", (error) => failures.push(error.message));
  tab.on("console", (message) => {
    if (/Content Security Policy/.test(message.text()))
      failures.push(message.text());
  });
  // A buzz, as the page would have made it.
  await tab.addInitScript(() => {
    window.buzzes = 0;
    window.navigator.vibrate = () => ((window.buzzes += 1), true);
  });
  return tab;
}
const shot = (tab, name) =>
  process.env.ROLL_SHOTS &&
  tab.screenshot({ path: path.join(process.env.ROLL_SHOTS, name + ".png") });

const roll = (over = {}) => ({
  request: "r1",
  target: "t1",
  initiative: true,
  label: "Initiative",
  name: "Ayla",
  dice: "d20",
  modifier: 3,
  sees: "player",
  answered: false,
  fixed: false,
  ...over,
});
const NOTE = {
  id: "n1",
  name: "My clues",
  type: "note",
  author: "Tam",
  tags: [],
  links: [],
  version: "1",
  body: Array(60).fill("The bell.").join("\n\n"),
};
const calm = {
  pauseEnabled: true,
  pause: null,
  canPause: 3,
  listed: true,
  lines: [],
  veils: [],
};
const first = {
  epoch: 1,
  you: "guest:tam",
  roster: [],
  safety: calm,
  delta: { reset: true, removed: [], upserts: [NOTE] },
};
const rolls = (mine = [], shared = []) => ({ rolls: { mine, shared } });
const frame = (tab, extra) =>
  tab.evaluate((extra) => window.frame(extra), extra);
const answers = (tab) =>
  tab.evaluate(() => window.sent.filter((c) => c.t === "rollAnswer"));
const button = (tab, name) => tab.getByRole("button", { name, exact: true });
const card = (tab) => tab.locator("table-rolls .cfr-card");
const fits = async (tab) =>
  assert.ok(
    await tab.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    "The page scrolls sideways",
  );

/** What every player's client does, whatever drew it. */
async function walk(tab, name, openNote) {
  // A host without roll requests: no card, and nothing to answer.
  await frame(tab, first);
  await button(tab, "Pause").waitFor();
  assert.ok(!(await card(tab).isVisible()));
  await frame(tab, rolls());

  // A request arrives while a note is being written.
  const note = await openNote(tab);
  await note.focus();
  await tab.keyboard.press("Control+End");
  await tab.keyboard.type("Half a");
  await frame(tab, rolls([roll()]));
  await tab.getByText("Roll initiative for Ayla · d20 + 3").waitFor();
  await tab.keyboard.type(" thought");
  assert.match(await note.inputValue(), /Half a thought$/);
  assert.ok(await note.evaluate((n) => n === document.activeElement));
  await fits(tab);
  await shot(tab, name + "-asked");
  const box = await card(tab).boundingBox();
  const { height } = tab.viewportSize();
  assert.ok(box.y + box.height <= height + 1, "the card is off the screen");
  assert.ok(box.y >= height / 2 - 1, "the card takes over half the screen");
  // The page can still be scrolled clear of the card, once it has made room.
  await tab.waitForFunction(
    () =>
      parseInt(
        document.documentElement.style.getPropertyValue("--table-rolls-inset"),
      ) > 0,
  );
  await note.evaluate((n) => n.scrollIntoView({ block: "end" }));
  const gap = await tab.evaluate(() => {
    const top = document
      .querySelector("table-rolls .cfr-card")
      .getBoundingClientRect().top;
    const field = document.activeElement.getBoundingClientRect();
    return top - Math.min(field.bottom, window.innerHeight);
  });
  assert.ok(gap >= -1, `the card covers the note by ${-gap}px`);

  // Folded, and back with what was typed.
  await button(tab, "Raise the modifier").click();
  await button(tab, "Not now").click();
  assert.ok(!(await card(tab).isVisible()));
  await shot(tab, name + "-folded");
  await button(tab, "Roll waiting").click();
  await tab.getByText("Roll initiative for Ayla · d20 + 4").waitFor();
  // Another request, or a new name, leaves the field being typed in alone.
  const modifier = tab.getByLabel("Modifier", { exact: true }).first();
  const typing = () => modifier.evaluate((n) => n === document.activeElement);
  const other = roll({ target: "t9", request: "r9", name: "Borin" });
  await modifier.fill("5");
  await modifier.evaluate((n) => (n.kept = true));
  await frame(tab, rolls([roll(), other]));
  await tab.getByText("Roll initiative for Borin · d20 + 3").waitFor();
  assert.ok(await typing(), "a second request took the focus");
  assert.ok(await modifier.evaluate((n) => n.kept), "the field was rebuilt");
  assert.equal(await button(tab, "Not now").count(), 1);
  await frame(tab, rolls([roll({ name: "Ayla Vane" }), other]));
  await tab.getByText("Roll initiative for Ayla Vane · d20 + 5").waitFor();
  assert.ok(await typing(), "a new name took the focus");
  await button(tab, "Not now").focus();
  await frame(tab, rolls([roll()]));
  await tab
    .getByText("Roll initiative for Borin · d20 + 3")
    .waitFor({ state: "detached" });
  assert.ok(
    await button(tab, "Not now").evaluate((n) => n === document.activeElement),
    "the focus did not follow Not now",
  );
  // A tap takes the number that is there, so typing replaces it.
  await modifier.evaluate((n) => n.blur());
  const field = await modifier.boundingBox();
  const tap = () => tab.mouse.click(field.x + 6, field.y + field.height / 2);
  await tap();
  await tab.keyboard.type("1");
  assert.equal(await modifier.inputValue(), "1", "a tap left the old number");
  // Drawn again under someone typing, it neither takes that nor moves on.
  await modifier.evaluate((n) => (n.kept = true));
  await frame(tab, rolls([roll({ sees: "everyone" })]));
  await tab.waitForFunction(() => !document.activeElement.kept);
  assert.ok(await typing(), "the focus was lost");
  await tab.keyboard.type("2");
  assert.equal(await modifier.inputValue(), "12", "a redraw broke the typing");
  // A second tap only places the cursor.
  await tap();
  assert.ok(
    await modifier.evaluate((n) => n.selectionStart === n.selectionEnd),
    "a tap while typing took everything",
  );
  // The second of two, with its buttons behind Not now: the card scrolls under
  // the press, so the click does not land on the field.
  await modifier.evaluate((n) => n.blur());
  await frame(tab, rolls([roll(), other]));
  const second = tab.getByLabel("Modifier", { exact: true }).last();
  await second.waitFor();
  const scrolled = () => card(tab).evaluate((n) => n.scrollTop);
  await second.evaluate((n) => {
    const list = n.closest(".cfr-card");
    const end = list.querySelector(".cfr-foot").getBoundingClientRect().top;
    list.scrollTop += n.getBoundingClientRect().bottom - end + 4;
  });
  const start = await scrolled();
  const edgeOf = await second.boundingBox();
  await tab.mouse.click(edgeOf.x + 6, edgeOf.y + 6, { delay: 60 });
  assert.ok((await scrolled()) > start + 20, "the card did not scroll");
  await tab.keyboard.type("1");
  assert.equal(
    await second.inputValue(),
    "1",
    "a tap that scrolls the card left the old number",
  );
  // Only that press: the next click elsewhere leaves the field alone.
  await second.evaluate((n) => n.blur());
  await frame(tab, rolls([roll()]));
  await modifier.fill("4");
  await button(tab, "Advantage").click();
  assert.equal(
    await button(tab, "Advantage").getAttribute("aria-pressed"),
    "true",
  );

  // The connection goes before the reply comes: the same answer goes again.
  await button(tab, "Roll for me").click();
  await tab.getByText("Sending…").waitFor();
  await tab.evaluate(() => window.drop());
  await tab.getByText(/Your answer goes out when it is back/).waitFor();
  await frame(tab, { ...first, epoch: 2, ...rolls([roll()]) });
  await tab.waitForFunction(
    () => window.sent.filter((c) => c.t === "rollAnswer").length === 2,
  );
  const [one, two] = await answers(tab);
  assert.equal(one.submission, two.submission);
  assert.deepEqual([one.epoch, two.epoch], [1, 2]);
  assert.deepEqual(two.reply, { how: "roll", modifier: 4, mode: "advantage" });
  const result = {
    total: 18,
    typed: false,
    rolls: [14, 8],
    kept: 14,
    modifier: 4,
    mode: "advantage",
  };
  await frame(tab, {
    rollAcks: [{ submission: two.submission }],
    ...rolls([roll({ answered: true, fixed: true, result })]),
  });
  await card(tab).getByText("18", { exact: true }).waitFor();
  await card(tab)
    .getByText("14 and 8 with advantage, keeping 14, then + 4")
    .waitFor();
  assert.equal(await button(tab, "Change").count(), 0);
  await shot(tab, name + "-rolled");
  await button(tab, "Done").click();
  assert.ok(!(await card(tab).isVisible()));

  // Real dice, two characters at once and markup that stays text.
  const pair = [
    roll({ target: "t2", request: "r2", initiative: false, label: "<b>x</b>" }),
    roll({
      target: "t3",
      request: "r2",
      initiative: false,
      label: "<b>x</b>",
      name: "Borin",
      dice: "2d6",
    }),
  ];
  await frame(tab, rolls(pair));
  await tab.getByText("<b>x</b> for Borin · 2d6 + 3").waitFor();
  assert.equal(await button(tab, "Advantage").count(), 1, "single d20 only");
  await button(tab, "Type my total").first().click();
  const total = tab.getByLabel("Your total, with the modifier in it");
  assert.ok(await total.evaluate((n) => n === document.activeElement));
  await total.fill("71");
  // Another frame does not take the field away.
  await frame(
    tab,
    rolls(pair, [
      { id: "s", label: "Luck", name: "Bo", total: 4, typed: true },
    ]),
  );
  await card(tab)
    .getByText(/Bo · Luck 4 typed/)
    .waitFor();
  assert.equal(await total.inputValue(), "71");
  await fits(tab);
  await shot(tab, name + "-typing");
  // A phone's keyboard lies over the page: the field stays above it, and the
  // card goes back down with the keyboard.
  const keyboard = (tall) =>
    tab.evaluate((tall) => {
      const view = window.visualViewport;
      if (tall)
        Object.defineProperty(view, "height", {
          configurable: true,
          value: window.innerHeight - tall,
        });
      else delete view.height;
      view.dispatchEvent(new window.Event("resize"));
      return window.innerHeight - tall;
    }, tall);
  const low = async () => {
    const { y, height } = await card(tab).boundingBox();
    return Math.round(y + height);
  };
  const rest = await low();
  const edge = await keyboard(300);
  const typed = await total.boundingBox();
  assert.ok(typed.y + typed.height <= edge, "the keyboard covers the field");
  assert.ok((await low()) <= edge + 1, "the keyboard covers the card");
  // Hardly any room left: the field is above Not now, not behind it.
  await card(tab).evaluate((n) => (n.scrollTop = 0));
  await keyboard(615);
  const tight = await total.boundingBox();
  const { y: away } = await button(tab, "Not now").boundingBox();
  assert.ok(tight.y + tight.height <= away, "the field is behind Not now");
  await keyboard(300);
  assert.ok(await total.evaluate((n) => n === document.activeElement));
  await shot(tab, name + "-keyboard");
  // Typing elsewhere, the card does not come up over that field.
  await total.evaluate((n) => n.blur());
  assert.equal(await low(), rest);
  await total.focus();
  assert.ok((await low()) <= edge + 1);
  // A button takes the focus on the way down, and must still be there on the
  // way up.
  const raise = button(tab, "Raise the modifier");
  const spot = await raise.boundingBox();
  await tab.mouse.move(spot.x + 20, spot.y + 20);
  await tab.mouse.down();
  assert.ok(await raise.evaluate((n) => n === document.activeElement));
  assert.ok((await low()) <= edge + 1, "the card fell from under a press");
  await tab.mouse.up();
  await tab.getByText("<b>x</b> for Borin · 2d6 + 4").waitFor();
  // Pressed while typing elsewhere, the card must not rise either.
  await raise.evaluate((n) => n.blur());
  assert.equal(await low(), rest);
  const lower = await raise.boundingBox();
  await tab.mouse.move(lower.x + 20, lower.y + 20);
  await tab.mouse.down();
  assert.equal(await low(), rest, "the card rose from under a press");
  await tab.mouse.up();
  await tab.getByText("<b>x</b> for Borin · 2d6 + 5").waitFor();
  await keyboard(0);
  assert.equal(await low(), rest);
  await total.press("Enter");
  let last = (await answers(tab)).at(-1);
  assert.deepEqual(last.reply, { how: "typed", total: 71, after: 0 });
  await frame(tab, {
    rollAcks: [{ submission: last.submission }],
    ...rolls([
      { ...pair[0], answered: true, result: { total: 71, typed: true } },
      pair[1],
    ]),
  });
  await button(tab, "Change").click();
  assert.equal(await total.inputValue(), "71");
  await total.fill("17");
  await button(tab, "Send").click();
  last = (await answers(tab)).at(-1);
  await frame(tab, {
    rollAcks: [{ submission: last.submission, error: "The GM has used it." }],
  });
  await card(tab).getByText("The GM has used it.").waitFor();
  // Corrected, the text for screen readers says the new total.
  const told = card(tab).locator("xpath=..").getByRole("status");
  for (const total of [17, 18]) {
    await frame(
      tab,
      rolls([
        { ...pair[0], answered: true, result: { total, typed: true } },
        pair[1],
      ]),
    );
    await told.getByText(`Ayla: ${total}.`).waitFor({ state: "attached" });
  }

  // Closed by the GM, everything goes.
  await frame(tab, rolls());
  assert.ok(!(await card(tab).isVisible()));

  // Out of sight: no typing, and no number.
  const hidden = roll({
    target: "t4",
    initiative: false,
    label: "Insight",
    sees: "hidden",
  });
  const before = await tab.evaluate(() => window.buzzes);
  await frame(tab, { safety: { ...calm, pause: { id: "p1" } } });
  await tab.getByText(/Someone asked for a pause/).waitFor();
  await frame(tab, rolls([hidden]));
  await tab.waitForTimeout(200);
  assert.ok(!(await card(tab).isVisible()), "a card came up in the pause");
  await frame(tab, { safety: calm });
  await tab.getByText("Insight for Ayla · d20 + 3").waitFor();
  const buzzes = (await tab.evaluate(() => window.buzzes)) - before;
  assert.ok(buzzes <= 1, `${buzzes} buzzes`);
  await card(tab).getByText("Only the GM sees the result.").waitFor();
  assert.equal(await button(tab, "Type my total").count(), 0);
  await button(tab, "Roll for me").click();
  last = (await answers(tab)).at(-1);
  await frame(tab, {
    rollAcks: [{ submission: last.submission }],
    ...rolls([{ ...hidden, answered: true, fixed: true }]),
  });
  await card(tab).getByText("Sent to the GM.").waitFor();

  // Large text, and eight characters: the page keeps half the screen.
  await tab.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
    document.querySelector("table-rolls .cfr-card").style.zoom = "1.6";
  });
  await frame(
    tab,
    rolls(
      Array.from({ length: 8 }, (_, i) =>
        roll({ target: "many" + i, name: "Somebody with a long name " + i }),
      ),
    ),
  );
  await tab.getByText(/long name 7/).waitFor({ state: "attached" });
  await fits(tab);
  await shot(tab, name + "-large");
}

async function phonePage() {
  const tab = await open({ width: 360, height: 740 });
  await tab.addInitScript(() => {
    sessionStorage.setItem("cf.token", "seat");
    sessionStorage.setItem("cf.name", "Tam");
    window.sent = [];
    const queue = [];
    const waiting = [];
    window.next = () =>
      queue.length
        ? Promise.resolve(queue.shift())
        : new Promise((resolve, reject) => waiting.push({ resolve, reject }));
    window.frame = (extra) => {
      const frame = { version: 1, gm: false, spotlightSeq: 0, ...extra };
      if (waiting.length) waiting.shift().resolve(frame);
      else queue.push(frame);
    };
    window.drop = () => waiting.shift().reject(Error("offline"));
  });
  const html = file("src-tauri/web/player.html").replaceAll("\r\n", "\n");
  // The policy the host sends (`page_csp` in server.rs).
  const hashes = (tag) =>
    [...html.matchAll(new RegExp(`<${tag}>([^]*?)</${tag}>`, "g"))]
      .map(
        ([, text]) =>
          ` 'sha256-${createHash("sha256").update(text).digest("base64")}'`,
      )
      .join("");
  const policy =
    `default-src 'self'; script-src 'self'${hashes("script")}; ` +
    `style-src 'self'${hashes("style")}; img-src 'self' blob: data:; ` +
    "connect-src 'self'; frame-src 'self' blob:; object-src 'self' blob:; " +
    "base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
  const served = [];
  await tab.route("**/*", (route) => {
    const { pathname } = new URL(route.request().url());
    const js = (body) =>
      route.fulfill({ body, contentType: "text/javascript" });
    if (pathname === "/")
      return route.fulfill({
        body: html,
        contentType: "text/html",
        headers: { "Content-Security-Policy": policy },
      });
    if (/^\/(marked\.umd|nacl-fast\.min|purify\.min)\.js$/.test(pathname))
      return js(file("src-tauri/web" + pathname));
    if (pathname === "/real-live.js") return js(file("src/lib/table-live.js"));
    if (pathname === "/table-live.js")
      return js(`export * from "/real-live.js";
        export const tableSocket = () => ({ close() {}, next: window.next,
          send: (c) => (window.sent.push(c), true) });`);
    if (pathname === "/api/table")
      return route.fulfill({
        json: { name: "The Salt Road", liveProtocol: "table.ws.v1" },
      });
    if (pathname === "/api/live/ticket")
      return route.fulfill({ json: { ticket: "t" } });
    if (pathname === "/api/elements/n1") return route.fulfill({ json: NOTE });
    if (pathname.startsWith("/api/notes/"))
      return route.fulfill({
        json: { ...NOTE, ...route.request().postDataJSON(), version: "2" },
      });
    if (/^\/[\w/-]+\.(js|css)$/.test(pathname)) {
      const name = "src/lib" + pathname;
      served.push(pathname);
      if (existsSync(new URL("../../" + name, import.meta.url)))
        return route.fulfill({
          body: file(name),
          contentType: pathname.endsWith("css")
            ? "text/css"
            : "text/javascript",
        });
    }
    return route.abort();
  });
  await tab.goto(origin);
  await tab.waitForFunction(() => window.frame);
  await walk(tab, "page", async () => {
    await tab.locator("#list button").filter({ hasText: "My clues" }).click();
    return tab.getByLabel("Note", { exact: true });
  });
  await bubblesStayOff(tab);
  // Its files are ones the host serves (rolls.rs) or already served.
  for (const name of served.filter((n) => n.startsWith("/rolls/")))
    assert.match(name, /^\/rolls\/(control|element|wording)\.js$/);
  await tab.evaluate(() => document.querySelector("#leave").click());
  assert.equal(await tab.locator("table-rolls").count(), 0);
  await tab.close();
}

/** Bubbles along the bottom move above a card, and back once it is gone. */
async function bubblesStayOff(tab) {
  const person = (key, name) => ({
    key,
    name,
    gm: key === "host",
    state: "active",
    since: Date.now(),
  });
  await frame(tab, {
    ...rolls([]),
    you: "k1",
    roster: [person("host", "GM"), person("k1", "Tam")],
  });
  const bubble = tab.locator("table-presence .bubble").first();
  await bubble.waitFor();
  const bottom = async () => {
    await tab.waitForTimeout(400);
    const { y, height } = await bubble.boundingBox();
    return y + height;
  };
  const alone = await bottom();
  assert.ok(alone > 740 - 60, "the bubbles start along the bottom");
  await frame(tab, rolls([roll({ id: "bubbles" })]));
  await button(tab, "Roll for me").waitFor();
  const card = await tab.locator("table-rolls .cfr-card").boundingBox();
  assert.ok((await bottom()) <= card.y, "the bubbles sit on the card");
  await shot(tab, "page-bubbles");
  await frame(tab, rolls([]));
  assert.equal(await bottom(), alone);
}

async function app(viewport, query) {
  const tab = await open(viewport);
  await mount(tab, "tests/browser/table-rolls-fixture.jsx", {
    // The harness serves one stylesheet, the app's own.
    "@/lib/table-games.css?url": 'export default ""',
    "@/lib/table-safety.css?url": 'export default "/table-safety.css"',
    "@/lib/table-rolls.css?url": 'export default "/table-rolls.css"',
  });
  for (const name of ["table-safety.css", "table-rolls.css"])
    await tab.route("**/" + name, (route) =>
      route.fulfill({
        body: file("src/lib/" + name),
        contentType: "text/css",
      }),
    );
  await tab.goto(origin + "/" + query);
  await tab.waitForFunction(() => window.sent);
  return tab;
}

async function appOnPhone() {
  const tab = await app({ width: 375, height: 740 }, "");
  await walk(tab, "app", async () => {
    await tab
      .getByRole("navigation", { name: "Player areas" })
      .getByRole("button", { name: /Known|What do we know/ })
      .click();
    await tab
      .locator("ul > li > button")
      .filter({ hasText: "My clues" })
      .click();
    return tab.getByLabel("Note", { exact: true });
  });
  await tab.close();
}

/** The card within reach of a remote's arrows. */
async function appOnTv() {
  const tab = await app({ width: 1280, height: 720 }, "?tv");
  await frame(tab, { ...first, ...rolls([roll()]) });
  await button(tab, "Roll for me").waitFor();
  await shot(tab, "tv");
  await button(tab, "Pause").focus();
  const focused = () =>
    tab.evaluate(() => document.activeElement.textContent.trim());
  const press = async (key, until) => {
    for (let i = 0; !until.test(await focused()); i++) {
      assert.ok(i < 20, `${key} never reached ${until}: ${await focused()}`);
      await tab.keyboard.press(key);
    }
  };
  await press("ArrowDown", /^(Not now|Roll for me|Type my total)$/);
  await press("ArrowLeft", /^Roll for me$/);
  await press("ArrowUp", /^(Advantage|Disadvantage|[−+])$/);
  await press("ArrowDown", /^(Roll for me|Type my total)$/);
  await press("ArrowLeft", /^Roll for me$/);
  await tab.keyboard.press("Enter");
  assert.equal((await answers(tab)).length, 1);
  await tab.close();
}

async function gm() {
  const tab = await app({ width: 1000, height: 900 }, "?gm");
  const sent = () => tab.evaluate(() => window.sent.splice(0));
  const host = (requests) => tab.evaluate((r) => window.host(r), requests);
  const order = () =>
    tab.evaluate(async () =>
      (await window.saveEncounter()).combatants.map((c) => [
        c.id,
        c.initiative ?? null,
      ]),
    );
  // No table: rolling for the rest works, and nobody can be asked.
  await button(tab, "Roll for the rest").click();
  const rolled = Object.fromEntries(await order());
  assert.ok(rolled.goblin >= 3 && rolled.goblin <= 22, `${rolled.goblin}`);
  assert.ok(rolled.guard >= 1 && rolled.guard <= 20);
  assert.deepEqual([rolled.ayla, rolled.borin, rolled.cora], [null, 8, null]);
  assert.ok(await button(tab, "Roll for the rest").isDisabled());
  assert.equal(await button(tab, "Ask for initiative").count(), 0);
  assert.equal(await button(tab, "Ask for a roll").count(), 0);

  await host([]);
  await button(tab, "Ask for initiative").click();
  const list = tab.getByRole("group", { name: "Ask for initiative" });
  await list.getByLabel(/Ayla/).waitFor();
  assert.ok(await list.getByLabel(/Ayla/).isChecked());
  assert.ok(!(await list.getByLabel(/Borin/).isChecked()), "has a value");
  await list.getByText("app needs an update").waitFor();
  assert.equal(await list.getByText("Goblin").count(), 0);
  await list.getByLabel(/Borin/).check();
  await shot(tab, "gm-ask");
  await list.getByRole("button", { name: /^Ask 3/ }).click();
  await list.waitFor({ state: "detached" });
  assert.deepEqual(await sent(), [
    {
      do: "ask",
      encounter: "gate",
      who: [
        { character: "p-ayla", row: "ayla", had: null },
        { character: "p-borin", row: "borin", had: 8 },
        { character: "p-cora", row: "cora", had: null },
      ],
    },
  ]);

  const target = (row, had, over) => ({
    id: "t-" + row,
    row,
    had,
    person: "player:" + row,
    personName: row,
    character: "p-" + row,
    name: row[0].toUpperCase() + row.slice(1),
    modifier: 0,
    ready: true,
    gone: false,
    used: false,
    result: null,
    ...over,
  });
  const result = (total, typed) => ({
    result: { total, typed, rolls: typed ? [] : [total], modifier: 0 },
  });
  const request = (targets) => ({
    id: "r1",
    encounter: "gate",
    label: "Initiative",
    dice: "d20",
    sees: "player",
    needed: null,
    targets,
  });
  await host([
    request([
      target("ayla", null, result(30, true)),
      target("borin", 8, result(25, false)),
      target("cora", null, { ready: false }),
    ]),
  ]);
  await tab.getByText("Waiting for 1 of 3 rolls.").waitFor();
  await tab.getByText("Cora’s app needs an update").first().waitFor();
  // Asking again leaves alone who was asked, unless the GM ticks them.
  await button(tab, "Ask for initiative").click();
  await list.getByText(/answered 30/).waitFor();
  await list.getByText(/already asked/).waitFor();
  assert.equal(await list.getByRole("checkbox", { checked: true }).count(), 0);
  await shot(tab, "gm-ask-more");
  // Closed without an answer is not in, and can be asked for again.
  await host([
    request([
      target("ayla", null, result(30, true)),
      target("borin", 8, result(25, false)),
      target("cora", null, { gone: true }),
    ]),
  ]);
  await tab.getByText("1 roll can’t be answered.").waitFor();
  assert.equal(await tab.getByText("Every roll is in.").count(), 0);
  assert.ok(await list.getByLabel(/Cora/).isChecked());
  assert.ok(!(await list.getByLabel(/Ayla/).isChecked()));
  // Refused because a phone has left since: the list says who is left.
  await tab.evaluate(() => {
    window.gone = "Cora";
    window.refuse = "Check the list and ask again.";
  });
  await sent();
  await list.getByRole("button", { name: /^Ask 1/ }).click();
  await list.getByText("Check the list and ask again.").waitFor();
  await list.getByLabel(/Cora/).waitFor({ state: "detached" });
  assert.ok(await list.getByText("Check the list and ask again.").isVisible());
  await tab.evaluate(() => (window.gone = window.refuse = null));
  assert.equal((await sent()).length, 1);
  await list.getByRole("button", { name: "Cancel" }).click();
  // Typed since asking: the GM's number stays, the roll beside it.
  const field = (name) =>
    tab
      .locator("li[class*='border-l-2']")
      .filter({ has: button(tab, name) })
      .getByLabel("Initiative", { exact: true });
  await field("Borin").fill("12");
  await field("Borin").press("Enter");
  await shot(tab, "gm-rolls");
  await tab.evaluate(async () => {
    await window.saveEncounter();
    window.saves = 0;
  });
  await button(tab, "Use rolls and sort").click();
  let now = await order();
  assert.deepEqual(now[0], ["ayla", 30]);
  assert.equal(Object.fromEntries(now).borin, 12);
  assert.equal(await field("Ayla").inputValue(), "30", "the field follows");
  assert.equal(await tab.evaluate(() => window.saves), 1, "saved once");
  assert.deepEqual(await sent(), [
    { do: "use", request: "r1", rolls: [{ target: "t-ayla", total: 30 }] },
  ]);

  // A late answer in a running fight goes in alone, and moves nobody.
  await button(tab, "Start encounter").click();
  const before = (await order()).map(([id]) => id);
  await host([
    request([
      target("ayla", null, { used: true, ...result(30, true) }),
      target("borin", 8, result(25, false)),
      target("cora", null, result(40, false)),
    ]),
  ]);
  await tab.getByText(/use them one by one/).waitFor();
  assert.equal(await button(tab, "Use rolls and sort").count(), 0);
  await button(tab, "Use the roll for Cora").click();
  now = await order();
  assert.deepEqual(
    now.map(([id]) => id),
    before,
  );
  assert.equal(Object.fromEntries(now).cora, 40);
  await button(tab, "Ask Borin again").first().click();
  // Not saved, so the host keeps the answer.
  const saves = await tab.evaluate(() => ((window.full = true), window.saves));
  await button(tab, "Use the roll for Borin").click();
  await tab.waitForFunction(() => window.failed);
  await tab.waitForTimeout(200);
  assert.equal(await tab.evaluate(() => window.saves), saves);
  assert.equal(await tab.evaluate(() => window.sent.at(-1).do), "again");
  await tab.evaluate(() => (window.full = false));
  await tab.evaluate(() => (window.refuse = "Nobody can roll for Borin."));
  await button(tab, "Use the roll for Borin").click();
  await tab.getByRole("alert").getByText("Nobody can roll").waitFor();
  await tab.evaluate(() => (window.refuse = null));
  assert.deepEqual(
    (await sent()).map((a) => a.do),
    ["use", "again", "use"],
  );

  // A combatant removed while its roll was waiting.
  await host([request([target("goblin", null, result(5, false))])]);
  await tab.getByText("Every roll is in.").waitFor();
  const goblin = tab
    .locator("li[class*='border-l-2']")
    .filter({ has: button(tab, "Goblin") });
  await goblin.getByLabel("Remove from encounter").click();
  await tab.getByText("Every roll is in.").waitFor({ state: "detached" });
  assert.equal((await order()).length, 4);

  // Any other roll.
  await host([]);
  await button(tab, "Ask for a roll").click();
  const dialog = tab.getByRole("dialog", { name: "Ask for a roll" });
  assert.ok(
    await dialog
      .getByLabel("What for")
      .evaluate((n) => n === document.activeElement),
  );
  await dialog.getByRole("button", { name: "Ask", exact: true }).click();
  await dialog.getByText("Say what to roll for.").waitFor();
  await dialog.getByLabel("What for").fill("Perception");
  await dialog.getByLabel("Dice").fill("d66");
  await dialog.getByRole("button", { name: "Ask", exact: true }).click();
  await dialog.getByRole("alert").waitFor();
  await dialog.getByLabel("Dice").fill("d20");
  await dialog.getByLabel(/^Ayla/).check();
  await dialog.getByLabel(/^Dee/).check();
  await dialog.getByLabel(/Hidden from the player/).check();
  await dialog.getByLabel(/Number they need/).fill("15");
  await shot(tab, "gm-dialog");
  await dialog.getByRole("button", { name: "Ask", exact: true }).click();
  await tab.waitForFunction(() => window.sent.length === 1);
  assert.deepEqual(await sent(), [
    {
      do: "ask",
      label: "Perception",
      dice: "d20",
      sees: "hidden",
      needed: 15,
      who: [
        { character: "p-ayla", person: "player:ana" },
        { person: "guest:dee" },
      ],
    },
  ]);
  await host([
    {
      ...request(
        [
          target("x", null, { id: "a", name: "Ayla", ...result(17, false) }),
          target("x", null, { id: "d", name: "Dee" }),
        ].map((t) => ({ ...t, row: null })),
      ),
      encounter: null,
      label: "Perception",
      sees: "hidden",
      needed: 15,
    },
  ]);
  await dialog.getByText("reached").waitFor();
  await dialog.getByText("waiting", { exact: true }).waitFor();
  await shot(tab, "gm-results");
  await fits(tab);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await button(tab, "Close the request for Perception").click();
  assert.deepEqual(await sent(), [{ do: "close", request: "r1" }]);
  await tab.close();
}

try {
  const parts = { phonePage, appOnPhone, appOnTv, gm };
  const only = process.argv[2];
  for (const [name, part] of Object.entries(parts)) {
    if (only && only !== name) continue;
    await part();
    console.log("ok " + name);
  }
  assert.deepEqual(failures, []);
} finally {
  await browser.close();
}
