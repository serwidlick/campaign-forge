/* global console, document, window */
// The player's views in little room. On the page the host serves to phones, the
// bar says "Lost the GM" only while that is so. In the app's shared view, which
// tablets and narrow windows have (a phone's own screens are in
// mobile-player.mjs), the roster bubbles keep off the tabs, and the keyboard
// off what is typed. Set PLAYER_SHOTS to a folder to keep pictures.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { launchBrowser, mount } from "./harness.mjs";

const origin = "http://127.0.0.1";
const file = (name) => new URL("../../" + name, import.meta.url);
const read = (name) => readFileSync(file(name), "utf8");
const browser = await launchBrowser();
const failures = [];
async function open(viewport) {
  const tab = await browser.newPage({ viewport });
  tab.setDefaultTimeout(10000);
  tab.on("pageerror", (error) => failures.push(error.message));
  return tab;
}
const shot = (tab, name) =>
  process.env.PLAYER_SHOTS &&
  tab.screenshot({ path: path.join(process.env.PLAYER_SHOTS, name + ".png") });

/** The page the host serves, joined through its own form. `host.seats` are
 *  the tokens the host still knows. */
async function webPage() {
  const tab = await open({ width: 412, height: 915 });
  const host = { seats: new Set(), joins: 0 };
  await tab.addInitScript(() => {
    const queue = [];
    const waiting = [];
    window.next = () =>
      queue.length
        ? Promise.resolve(queue.shift())
        : new Promise((resolve, reject) => waiting.push({ resolve, reject }));
    window.share = () => {
      const upserts = [{ id: "ash", name: "Ash Rowan", type: "character" }];
      const frame = {
        version: 1,
        gm: false,
        // As the host says it until the GM shows something. A change here
        // empties the bar as well.
        spotlight: null,
        spotlightSeq: 0,
        delta: { reset: true, removed: [], upserts },
      };
      if (waiting.length) waiting.shift().resolve(frame);
      else queue.push(frame);
    };
    // Once the page is listening, there is a connection to lose.
    window.drop = () =>
      waiting.length > 0 && !waiting.shift().reject(Error("offline"));
  });
  await tab.route("**/*", (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const js = (body) =>
      route.fulfill({ body, contentType: "text/javascript" });
    if (pathname === "/")
      return route.fulfill({
        body: read("src-tauri/web/player.html"),
        contentType: "text/html",
      });
    if (pathname === "/real-live.js") return js(read("src/lib/table-live.js"));
    if (pathname === "/table-live.js")
      return js(`export * from "/real-live.js";
        export const tableSocket = () => ({ close() {}, next: window.next });`);
    if (pathname.endsWith(".js")) {
      const found = ["src-tauri/web", "src/lib"].find((folder) =>
        existsSync(file(folder + pathname)),
      );
      return found ? js(read(found + pathname)) : route.abort();
    }
    const info = { name: "The Salt Road", liveProtocol: "table.ws.v1" };
    if (pathname === "/api/table") return route.fulfill({ json: info });
    if (pathname === "/api/join") {
      const token = "seat-" + ++host.joins;
      host.seats.add(token);
      return route.fulfill({ json: { token, name: "Tam", info } });
    }
    if (pathname === "/api/live/ticket") {
      const token = request.headers().authorization?.replace("Bearer ", "");
      return host.seats.has(token)
        ? route.fulfill({ json: { ticket: "t" } })
        : route.fulfill({ status: 401, json: { error: "No seat" } });
    }
    return route.abort();
  });
  await tab.goto(origin);
  return { tab, host };
}

async function noticeAfterRejoining() {
  const { tab, host } = await webPage();
  const lost = tab.getByText(/Lost the GM/);
  const seated = tab.locator("#list button").filter({ hasText: "Ash Rowan" });
  const sitDown = async () => {
    await tab.locator("#name").fill("Tam");
    await tab.locator("#code").fill("123456");
    await tab.locator("#join-btn").click();
    await tab.evaluate(() => window.share());
    await seated.waitFor();
  };
  const loseTheGm = async () => {
    await tab.waitForFunction(() => window.drop());
    await lost.waitFor();
  };

  // Lost and found again in the same seat.
  await sitDown();
  await loseTheGm();
  await tab.evaluate(() => window.share());
  await lost.waitFor({ state: "hidden" });

  // Left while the GM was gone, and back in a new seat.
  await loseTheGm();
  await tab.locator("#leave").click();
  await sitDown();
  await shot(tab, "web-rejoined-after-leaving");
  assert.ok(await lost.isHidden(), "still lost after leaving and rejoining");

  // Sent away by a host that no longer knows the seat, and back.
  await loseTheGm();
  host.seats.clear();
  await tab.getByText(/Your table session has ended/).waitFor();
  await sitDown();
  await shot(tab, "web-rejoined-after-the-seat-ended");
  assert.ok(await lost.isHidden(), "still lost after a new seat");
  await tab.close();
}

const PEOPLE = ["GM", "Tam", "Bo", "Cy"].map((name, i) => ({
  key: i ? "k" + i : "host",
  name,
  gm: i === 0,
  state: "active",
  since: Date.now(),
}));

const PAGES = Array.from({ length: 20 }, (_, i) => ({
  id: "page" + i,
  type: "location",
  name: "Page " + i,
  tags: [],
  links: [],
  body: "Text",
  version: "1",
}));

/** The app at a table with four people and a note of the player's own, on a
 *  tablet, however small the window is. */
async function app(size) {
  const tab = await open(size);
  await mount(tab, "tests/browser/narrow-player-fixture.jsx", {
    "@/lib/table-games.css?url": 'export default ""',
    "@/lib/table-rolls.css?url": 'export default "/table-rolls.css"',
    "@/lib/table-safety.css?url": 'export default "/table-safety.css"',
    "@/lib/table-presence.css?url": 'export default "/table-presence.css"',
    "@/lib/platform": `export * from "@/lib/../lib/platform";
      export const isMobile = true;`,
    // Told by the screen, which here is only as large as the window.
    "@/lib/use-phone": "export const usePhone = () => false;",
  });
  await tab.route(
    /\/(table-(presence|rolls|safety)|site\/\w+)\.css$/,
    (route) => {
      const { pathname } = new URL(route.request().url());
      const name = pathname.startsWith("/site")
        ? pathname
        : "/src/lib" + pathname;
      return route.fulfill({
        contentType: "text/css",
        body: read(name.slice(1)),
      });
    },
  );
  await tab.goto(origin);
  await tab.waitForFunction(() => window.frame);
  await tab.evaluate(
    (roster) =>
      window.frame({
        epoch: 1,
        you: "k1",
        roster,
        safety: {
          pauseEnabled: true,
          pause: null,
          canPause: 3,
          listed: true,
          lines: [],
          veils: [],
        },
        delta: { reset: true, removed: [], upserts: [window.note] },
      }),
    PEOPLE,
  );
  const tabs = tab.getByRole("navigation", { name: "Player areas" });
  const bubbles = tab.locator("table-presence .bubble");
  await tabs.waitFor();
  await bubbles.nth(3).waitFor();
  return { tab, tabs, bubbles };
}

async function bubblesOffTheTabs() {
  const { tab, tabs, bubbles } = await app(SLIM);
  const eye = tab.locator("table-presence .toggle");

  const clear = async (what) => {
    await tab.waitForTimeout(700);
    const bar = await tabs.boundingBox();
    const { height } = tab.viewportSize();
    assert.ok(bar.y + bar.height <= height, `the tabs are cut off, ${what}`);
    for (const bubble of await bubbles.all()) {
      const { x, y, height } = await bubble.boundingBox();
      assert.ok(
        y + height <= bar.y,
        `a bubble at ${x},${y} covers the tabs at ${bar.y}, ${what}`,
      );
      assert.ok(y > bar.y - 200, `the bubbles are far from the tabs, ${what}`);
    }
  };
  await clear("with everyone shown");
  await shot(tab, "app-everyone");
  // The end of a long page can be moved clear of both.
  await tabs.getByRole("button", { name: "My notes" }).click();
  await tab.getByRole("button", { name: /Bridge/ }).click();
  await tab.getByLabel("Note", { exact: true }).fill("A line.\n".repeat(40));
  const end = tab.getByText(/show it as a handout on TV/);
  await end.evaluate((end) => {
    for (let box = end; box; box = box.parentElement) box.scrollTop = 1e6;
  });
  await clear("at the end of a page");
  await shot(tab, "app-end-of-note");
  const text = await end.boundingBox();
  for (const bubble of await bubbles.all()) {
    const { y } = await bubble.boundingBox();
    assert.ok(text.y + text.height <= y, "the note ends behind the bubbles");
  }
  await eye.click();
  await clear("with everyone hidden");
  await shot(tab, "app-hidden");
  await keyboard(tab, { ...SLIM, height: 502 });
  await tabs.waitFor({ state: "hidden" });
  await keyboard(tab, null, SLIM);
  await tabs.waitFor();
  await clear("after the keyboard");

  // A wide window has no tabs, and the bubbles go back to its very bottom.
  await tab.setViewportSize({ width: 1000, height: 700 });
  await tab.waitForTimeout(700);
  assert.equal(
    await tab.evaluate(() =>
      document.documentElement.style.getPropertyValue(
        "--table-presence-inset-bottom",
      ),
    ),
    "",
  );
  await tab.close();
}

/** Theories has buttons at its very bottom, as a list and as a board. */
async function bubblesOffTheTheories() {
  const { tab, bubbles } = await app(SLIM);
  await tab.evaluate(
    (cards) => window.theories(cards),
    Array.from({ length: 12 }, (_, i) => ({
      id: "card" + i,
      text: "Guess " + i,
      x: 4600 + (i % 3) * 300,
      y: 4600 + Math.floor(i / 3) * 200,
      by: "Bo",
    })),
  );
  await tab.getByRole("button", { name: "Open theories" }).click();

  const free = async (buttons, what) => {
    await tab.waitForTimeout(700);
    await shot(tab, "app-theories-" + what.replaceAll(" ", "-"));
    const round = await Promise.all(
      (await bubbles.all()).map((bubble) => bubble.boundingBox()),
    );
    assert.ok(await bubbles.first().isVisible(), "the bubbles are away");
    for (const button of await buttons.all()) {
      const at = await button.boundingBox();
      const name = await button.innerText();
      for (const b of round)
        assert.ok(
          at.x + at.width <= b.x ||
            b.x + b.width <= at.x ||
            at.y + at.height <= b.y ||
            b.y + b.height <= at.y,
          `a bubble covers "${name}" at ${at.x},${at.y}, ${what}`,
        );
    }
  };
  const last = tab.getByRole("listitem", { name: "Guess 11" });
  await last.evaluate((end) => {
    for (let box = end; box; box = box.parentElement) box.scrollTop = 1e6;
  });
  await free(last.getByRole("button"), "at the end of the list");

  await tab.getByRole("button", { name: "Board", exact: true }).click();
  await free(tab.getByRole("button", { name: /^Zoom|Show every/ }), "zooming");
  await tab.getByRole("button", { name: /Guess 0/ }).click();
  const actions = tab.getByRole("toolbar", { name: "Actions for Guess 0" });
  await free(actions.getByRole("button"), "with a card selected");
  await tab.close();
}

/** What MainActivity.kt does: a page of `room` above the keyboard, marked, or
 *  the whole `screen` again. The page draws under the status bar. */
async function keyboard(tab, room, screen) {
  const phone = await tab.context().newCDPSession(tab);
  await phone.send("Emulation.setSafeAreaInsetsOverride", {
    insets: { top: STATUS_BAR },
  });
  await tab.setViewportSize(room ?? screen);
  await tab.evaluate(
    (up) => document.documentElement.toggleAttribute("data-keyboard", up),
    room !== null,
  );
}

const ROLL = {
  request: "r1",
  target: "t1",
  initiative: false,
  label: "Stealth",
  name: "Ayla",
  dice: "d20",
  modifier: 3,
  sees: "player",
  answered: false,
  answers: 0,
  fixed: false,
};

const STATUS_BAR = 28;
const UPRIGHT = { width: 600, height: 960 };
const SIDEWAYS = { width: 960, height: 600 };
/** Narrow enough for the bubbles to start along the bottom. */
const SLIM = { width: 412, height: 915 };

/** The parts of the page scroll, never the window: that would take the top of
 *  the page under the status bar. */
async function staysPut(tab, where) {
  const [scrolled, page, room] = await tab.evaluate(() => {
    const { scrollTop, scrollHeight, clientHeight } = document.documentElement;
    return [scrollTop, scrollHeight, clientHeight];
  });
  assert.equal(scrolled, 0, `the window has scrolled, ${where}`);
  assert.ok(page <= room, `the page is ${page} tall in ${room}, ${where}`);
}

/** Whatever is typed stays in sight, however long the note gets. */
async function typingAboveTheKeyboard() {
  const { tab, tabs } = await app(UPRIGHT);
  await tabs.getByRole("button", { name: "My notes" }).click();
  await tab.getByRole("button", { name: /Bridge/ }).click();
  const field = tab.getByLabel("Note", { exact: true });
  await field.click();

  let lines = 0;
  const type = async (more, where) => {
    for (let i = 0; i < more; i++) {
      if (lines++) await tab.keyboard.press("Enter");
      await tab.keyboard.type("line " + lines);
    }
    await tab.waitForTimeout(200);
    const covered = await field.evaluate((field, lines) => {
      const style = window.getComputedStyle(field);
      const line = parseFloat(style.lineHeight);
      const { left, top, width } = field.getBoundingClientRect();
      const start = top + parseFloat(style.paddingTop) - field.scrollTop;
      // The top and the bottom of the line being typed, from side to side.
      for (const y of [
        start + line * (lines - 1) + 4,
        start + line * lines - 4,
      ])
        for (const x of [0.1, 0.3, 0.5, 0.7, 0.9]) {
          const found = document.elementFromPoint(left + width * x, y);
          if (found !== field)
            return `${found?.outerHTML.slice(0, 90)} at ${y}`;
        }
      return null;
    }, lines);
    await shot(tab, "app-typing-" + where.replaceAll(" ", "-"));
    assert.equal(covered, null, `line ${lines} is covered, ${where}`);
    await staysPut(tab, where);
    // Below the status bar comes the app, and nothing slides under it.
    const under = await tab.evaluate((bar) => {
      const screen = document.querySelector(".mobile-safe-area");
      for (const x of [0.1, 0.5, 0.9]) {
        const found = document.elementFromPoint(window.innerWidth * x, bar - 2);
        if (found !== screen) return found?.outerHTML.slice(0, 90);
      }
      return null;
    }, STATUS_BAR);
    assert.equal(under, null, `under the status bar, ${where}`);
  };

  await keyboard(tab, { ...UPRIGHT, height: 560 });
  await type(3, "upright");
  // A roll the GM asks for waits below until the writing is done, and has the
  // room to itself once it is answered.
  await tab.evaluate(
    (mine) => window.frame({ rolls: { mine: [mine], shared: [] } }),
    ROLL,
  );
  const card = tab.locator("table-rolls .cfr-card:not([hidden])");
  await card.waitFor({ state: "attached" });
  const room = () =>
    card.evaluate((card) => {
      const bar = card.closest("table-rolls").parentElement;
      return bar.getBoundingClientRect().height;
    });
  await type(1, "with a roll waiting");
  assert.equal(await room(), 0, "the card takes room from the note");
  await keyboard(tab, null, UPRIGHT);
  await tab.waitForTimeout(200);
  assert.ok((await room()) > 100, "the card is not back after the keyboard");
  await shot(tab, "app-roll-after-typing");
  await card.getByRole("textbox").first().click();
  await keyboard(tab, { ...UPRIGHT, height: 560 });
  await tab.waitForTimeout(200);
  assert.ok((await room()) > 100, "the card hides from its own keyboard");
  await shot(tab, "app-roll-typing");
  await tab.evaluate(() => window.frame({ rolls: { mine: [], shared: [] } }));
  await card.waitFor({ state: "detached" });
  await field.click();
  await tab.keyboard.press("Control+End");
  await type(15, "upright and long");
  // Turned, the page has another layout: the field is tapped again.
  const turn = async (screen) => {
    await keyboard(tab, null, screen);
    // The draft is saved, and comes back from the host.
    await tab.waitForFunction(
      ([field, last]) => field.value.endsWith(last),
      [await field.elementHandle(), "line " + lines],
    );
    await field.click();
    await tab.keyboard.press("Control+End");
  };
  await turn(SIDEWAYS);
  await keyboard(tab, { ...SIDEWAYS, height: 260 });
  await type(2, "sideways");
  // A long list, all of it new to this phone.
  await tab.evaluate(
    (upserts) =>
      window.frame({ delta: { reset: false, removed: [], upserts } }),
    PAGES,
  );
  await tab.getByRole("button", { name: /What do we know\?\s*20 new/ }).click();
  await tab.getByRole("button", { name: /Page 9/ }).waitFor();
  await staysPut(tab, "sideways with a long list");
  await tab.getByRole("button", { name: /My notes/ }).click();
  await tab.getByRole("button", { name: /Bridge/ }).click();
  await turn(UPRIGHT);
  await tabs.getByRole("button", { name: /Known/ }).click();
  await tab.getByRole("button", { name: /Page 9/ }).waitFor();
  await staysPut(tab, "upright with a long list");
  await tab.close();
}

try {
  // First, by itself: the others build the app in this process, and a busy
  // computer then answers the page's requests too late.
  await noticeAfterRejoining();
  await Promise.all([
    bubblesOffTheTabs(),
    bubblesOffTheTheories(),
    typingAboveTheKeyboard(),
  ]);
  assert.deepEqual(failures, []);
  console.log("narrow player: ok");
} finally {
  await browser.close();
}
