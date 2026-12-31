/* global console, document, process, window */
// The theory board in a real browser: the joined player's window with only a
// keyboard, a pointer, a phone and a TV remote, and the GM's reading view.
// Set THEORY_SHOTS to a folder to keep pictures of them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fakeHost } from "../theories-host.mjs";
import { launchBrowser, mount } from "./harness.mjs";

const origin = "http://127.0.0.1";
const browser = await launchBrowser();
const failures = [];
const shot = (tab, name) =>
  process.env.THEORY_SHOTS &&
  tab.screenshot({ path: path.join(process.env.THEORY_SHOTS, name + ".png") });
const fits = async (tab) =>
  assert.ok(
    await tab.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    "The page scrolls sideways",
  );
async function open(viewport, query = "", options = {}) {
  const context = await browser.newContext({ viewport, ...options });
  const tab = await context.newPage();
  tab.setDefaultTimeout(8000);
  tab.on("pageerror", (error) => failures.push(error.message));
  await mount(tab, "tests/browser/theories-fixture.jsx", {
    "@/lib/table-games.css?url": 'export default ""',
    "@/lib/table-safety.css?url": 'export default ""',
    "@/lib/table-rolls.css?url": 'export default ""',
    // Only an Android build can be a TV.
    ...(query === "?tv" && {
      "@/lib/platform": `export * from ${JSON.stringify(path.resolve("src/lib/platform.ts"))}; export const isTv = true;`,
    }),
  });
  await tab.goto(origin + "/" + query);
  await tab.waitForFunction(() => window.ready);
  return tab;
}
const rows = (tab) => tab.evaluate(() => window.host.rows);
const until = (tab, what) => tab.waitForFunction(what);
const press = async (tab, ...keys) => {
  for (const key of keys) await tab.keyboard.press(key);
};
const focused = (tab) =>
  tab.evaluate(() => {
    const node = document.activeElement;
    return node.getAttribute("aria-label") ?? node.textContent.trim();
  });

async function keyboard() {
  const tab = await open({ width: 1200, height: 800 });
  await tab.getByRole("button", { name: "Theories", exact: true }).click();
  await tab.getByText("Everyone at the table can edit this.").waitFor();
  await tab.getByRole("button", { name: "Start a board" }).focus();
  await press(tab, "Enter");
  const write = tab.getByRole("button", { name: "Write a card" });
  await write.focus();
  await press(tab, "Enter");
  const markup = "<b>Ash</b> [lies](cf://element/ash)";
  await tab.keyboard.type(markup);
  await press(tab, "Tab", "Enter");
  // The new card is selected: arrows move it, and one move is sent.
  const card = tab.getByRole("button", { name: "Written card: " + markup });
  await until(tab, () => window.host.rows.cards[0]?.by);
  assert.equal(await focused(tab), "Written card: " + markup);
  const [before] = (await rows(tab)).cards;
  await press(tab, "ArrowRight", "ArrowRight", "Shift+ArrowDown");
  await until(tab, () => window.host.asked.some((e) => e?.op === "moveCard"));
  const [after] = (await rows(tab)).cards;
  assert.deepEqual([after.x - before.x, after.y - before.y], [40, 100]);
  assert.equal(
    await tab.evaluate(
      () => window.host.asked.filter((e) => e?.op === "moveCard").length,
    ),
    1,
  );
  // Player text is characters, never markup.
  assert.equal(await card.locator("b, a").count(), 0);

  await tab.getByRole("button", { name: "Pin a page" }).focus();
  await press(tab, "Enter");
  await tab
    .getByText("Others see this card only if the page is shared with them too.")
    .waitFor();
  await tab.keyboard.type("salt");
  await press(tab, "Tab", "Enter");
  await until(tab, () => window.host.rows.cards.length === 2);
  assert.equal(await focused(tab), "Faction: Salt Guild");

  // Enter again goes to the actions, and Connect takes a label.
  await press(tab, "Enter");
  assert.equal(await focused(tab), "Open Salt Guild");
  await press(tab, "Tab", "Enter");
  await tab.keyboard.type("pays");
  await press(tab, "Tab", "Enter");
  await until(tab, () => window.host.rows.threads[0]?.label === "pays");
  await shot(tab, "board-desktop");

  const thread = tab.getByRole("button", { name: /^Thread between/ });
  await thread.focus();
  await press(tab, "Enter", "Enter", "Enter");
  await press(tab, "Control+A");
  await tab.keyboard.type("robs");
  await press(tab, "Enter");
  await until(tab, () => window.host.rows.threads[0].label === "robs");

  // Remove takes the thread too; focus lands on Undo, which brings both back.
  await card.focus();
  await press(tab, "Enter", "Enter");
  await tab
    .getByRole("toolbar")
    .getByRole("button", { name: /^Remove/ })
    .focus();
  await press(tab, "Enter");
  await until(tab, () => window.host.rows.threads.length === 0);
  await tab.getByText("Card removed, with its threads.").waitFor();
  assert.equal(await focused(tab), "Undo");
  await press(tab, "Enter");
  await until(tab, () => window.host.rows.threads.length === 1);

  // Escape lets go of a card, then leaves for Home.
  await card.focus();
  await press(tab, "Enter", "Escape");
  assert.equal(await card.getAttribute("aria-pressed"), "false");
  await press(tab, "Escape");
  await tab.getByRole("button", { name: "Open theories" }).waitFor();
  await tab.context().close();
}

const centre = async (locator) => {
  const box = await locator.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box };
};

async function pointer() {
  const tab = await open({ width: 1200, height: 800 }, "", {
    reducedMotion: "reduce",
  });
  await tab.evaluate(() => {
    window.host.change(() => ({
      cards: [
        { id: "a", element: "ash", x: 4800, y: 5000, by: "Mira" },
        { id: "b", element: "guild", x: 5200, y: 5000, by: "Mira" },
        { id: "c", element: "not-shared", x: 5000, y: 5200, by: "Mira" },
      ],
      threads: [],
    }));
    window.live();
  });
  await tab.getByRole("button", { name: "Theories", exact: true }).click();
  const ash = tab.getByRole("button", { name: "Character: Ash Rowan" });
  const guild = tab.getByRole("button", { name: "Faction: Salt Guild" });
  await ash.waitFor();
  assert.equal(await tab.locator("[data-card]").count(), 2);
  // Colours may fade; nothing travels.
  assert.deepEqual(
    await tab.evaluate(() =>
      document
        .getAnimations()
        .map((a) => a.transitionProperty ?? a.animationName)
        .filter((name) => !/color|fill|stroke|gradient/.test(name)),
    ),
    [],
  );

  // A drag moves the card once, on drop, and does not select it.
  let from = await centre(ash);
  await tab.mouse.move(from.x, from.y);
  await tab.mouse.down();
  await tab.mouse.move(from.x + 30, from.y + 40, { steps: 5 });
  assert.equal(await tab.evaluate(() => window.host.asked.length), 0);
  await tab.mouse.up();
  await until(tab, () => window.host.asked.length === 1);
  let [card] = (await rows(tab)).cards;
  assert.deepEqual([card.x, card.y], [4830, 5040]);
  assert.equal(await ash.getAttribute("aria-pressed"), "false");
  // The keyboard still selects right after a drag.
  await ash.focus();
  await press(tab, "Enter");
  assert.equal(await ash.getAttribute("aria-pressed"), "true");
  await press(tab, "Escape");

  // From the handle to another card: a thread, ready for a label.
  const handle = await centre(tab.locator("[data-connect]").first());
  const to = await centre(guild);
  await tab.mouse.move(handle.x, handle.y);
  await tab.mouse.down();
  await tab.mouse.move(to.x, to.y, { steps: 5 });
  await tab.mouse.up();
  await until(tab, () => window.host.rows.threads.length === 1);
  await tab.getByRole("toolbar", { name: /Actions for the thread/ }).waitFor();

  // The background pans, the wheel zooms under the pointer.
  from = await centre(guild);
  await tab.mouse.move(from.x, from.y + 200);
  await tab.mouse.down();
  await tab.mouse.move(from.x + 50, from.y + 220, { steps: 3 });
  await tab.mouse.up();
  const panned = await centre(guild);
  assert.ok(Math.abs(panned.x - from.x - 50) < 1);
  await tab.mouse.move(panned.x, panned.y);
  await tab.mouse.wheel(0, 300);
  await tab.waitForFunction(
    (width) =>
      document
        .querySelector('[aria-label="Faction: Salt Guild"]')
        .getBoundingClientRect().width < width,
    panned.box.width - 1,
  );
  const zoomed = await centre(guild);
  assert.ok(Math.abs(zoomed.x - panned.x) < 2);
  await tab.getByRole("button", { name: "Show every card" }).click();

  // The connection drops in the middle of a drag: the card goes back.
  from = await centre(guild);
  await tab.mouse.move(from.x, from.y);
  await tab.mouse.down();
  await tab.mouse.move(from.x + 80, from.y + 80, { steps: 4 });
  await tab.evaluate(() => {
    window.offline = true;
    window.drop();
  });
  await tab.getByText("The connection to the table dropped.").waitFor();
  await tab.mouse.up();
  const back = await centre(guild);
  assert.ok(Math.abs(back.box.width - from.box.width) < 1);
  assert.equal(
    await tab.getByRole("button", { name: "Pin a page" }).count(),
    0,
  );
  [, card] = (await rows(tab)).cards;
  assert.deepEqual([card.x, card.y], [5200, 5000]);
  await tab.evaluate(() => {
    window.offline = false;
    window.connect();
  });
  await tab.getByRole("button", { name: "Pin a page" }).waitFor();

  // Words being written outlive the connection as well.
  await tab.getByRole("button", { name: "Write a card" }).click();
  await tab.getByRole("dialog").getByRole("textbox").fill("In the tunnel");
  await tab.evaluate(() => window.drop());
  await tab
    .getByRole("dialog")
    .getByText(/connection .* dropped/)
    .waitFor();
  assert.ok(await tab.getByRole("button", { name: "Add card" }).isDisabled());
  await tab.evaluate(() => window.connect());
  await tab.getByRole("button", { name: "Add card" }).click();
  await tab
    .getByRole("button", { name: "Written card: In the tunnel" })
    .waitFor();

  // The reader pins too, and the area goes when the GM switches it off.
  await guild.focus();
  await press(tab, "Enter");
  await tab.getByRole("button", { name: "Open Salt Guild" }).click();
  await tab.getByRole("button", { name: "On the theory board" }).waitFor();
  await tab
    .getByRole("button", { name: /^The Coast/ })
    .first()
    .click();
  await tab.getByRole("button", { name: "Pin to theories" }).click();
  await tab.getByRole("button", { name: "On the theory board" }).waitFor();
  await tab.getByRole("button", { name: "Theories", exact: true }).click();
  await tab.getByRole("button", { name: "Location: The Coast" }).waitFor();
  await tab.evaluate(() => window.off());
  await tab.getByRole("region", { name: "Theories" }).waitFor({
    state: "detached",
  });
  assert.equal(await tab.getByText("Theories", { exact: true }).count(), 0);
  await tab.context().close();
}

async function phone() {
  const tab = await open({ width: 375, height: 740 }, "", { hasTouch: true });
  await tab.getByRole("button", { name: "Open theories" }).tap();
  await tab.getByRole("button", { name: "Start a board" }).tap();
  for (const text of ["The mayor lies", "So does Ash"]) {
    await tab.getByRole("button", { name: "Write a card" }).tap();
    await tab.getByRole("dialog").getByRole("textbox").fill(text);
    await tab.getByRole("button", { name: "Add card" }).tap();
  }
  // The list is the default here, with the same actions.
  const list = tab.getByRole("list", { name: "Cards" });
  await list.getByRole("button", { name: "Connect The mayor lies" }).tap();
  await tab
    .getByRole("dialog")
    .getByLabel(/What the thread says/)
    .fill("why");
  await tab
    .getByRole("dialog")
    .getByRole("button", { name: /So does Ash/ })
    .tap();
  await until(tab, () => window.host.rows.threads[0]?.label === "why");
  assert.equal(await list.getByText("why").count(), 2);
  await list.getByRole("button", { name: "Edit So does Ash" }).tap();
  await tab.getByRole("dialog").getByRole("textbox").fill("x".repeat(281));
  assert.ok(await tab.getByRole("button", { name: "Save card" }).isDisabled());
  await tab.getByText("1 too many").waitFor();
  await tab.getByRole("dialog").getByRole("textbox").fill("Ash knows");
  await tab.getByRole("button", { name: "Save card" }).tap();
  await until(tab, () => window.host.rows.cards[1].text === "Ash knows");
  await list
    .getByRole("button", { name: /^Remove the thread to/ })
    .first()
    .tap();
  await until(tab, () => window.host.rows.threads.length === 0);
  await fits(tab);
  await shot(tab, "list-phone");
  await tab.getByRole("button", { name: "Board", exact: true }).tap();
  await tab.locator("[data-card]").first().waitFor();
  await fits(tab);
  await shot(tab, "board-phone");
  // Known pages lead there too.
  await tab
    .getByRole("navigation", { name: "Player areas" })
    .getByRole("button", { name: /Known/ })
    .tap();
  await tab.getByRole("button", { name: "Theories" }).tap();
  // This device keeps the board it chose.
  await tab.locator("[data-card]").first().waitFor();
  await tab.context().close();
}

/** Walks the remote to a control: a greedy walk, as a person's would be. */
async function remoteTo(tab, name) {
  for (let step = 0; step < 60; step++) {
    const there = await tab.evaluate((source) => {
      const wanted = new RegExp(source);
      const label = (n) => n.getAttribute("aria-label") ?? n.textContent.trim();
      const scope =
        [...document.querySelectorAll("dialog[open]")].pop() ?? document;
      const target = [
        ...scope.querySelectorAll("button, input, textarea"),
      ].find((n) => wanted.test(label(n)) && n.getClientRects().length);
      if (!target) return `no ${source}`;
      if (target === document.activeElement) return true;
      const box = (n) => n.getBoundingClientRect();
      const a = box(document.activeElement);
      const b = box(target);
      const dx = (b.left + b.right - a.left - a.right) / 2;
      const dy = (b.top + b.bottom - a.top - a.bottom) / 2;
      const down = b.top >= a.bottom - 1 || b.bottom <= a.top + 1;
      return down || Math.abs(dx) < 2
        ? dy > 0
          ? "ArrowDown"
          : "ArrowUp"
        : dx > 0
          ? "ArrowRight"
          : "ArrowLeft";
    }, name.source);
    if (there === true) return;
    assert.match(there, /^Arrow/);
    await tab.keyboard.press(there);
  }
  assert.fail(
    `The remote cannot reach ${name}; it is on ${await focused(tab)}`,
  );
}

async function remote() {
  const tab = await open({ width: 1920, height: 1080 }, "?tv");
  await tab.evaluate(() => (document.documentElement.dataset.tv = ""));
  const ok = async (name) => {
    await remoteTo(tab, name);
    await press(tab, "Enter");
  };
  await press(tab, "ArrowDown");
  await ok(/^Theories$/);
  await ok(/^Start a board$/);
  // A TV starts with the list too.
  await tab.getByText("Nothing here yet.").waitFor();
  assert.equal(
    await tab
      .getByRole("button", { name: "List", exact: true })
      .getAttribute("aria-pressed"),
    "true",
  );
  for (const page of [/^Ash Rowan/, /^Salt Guild/]) {
    await ok(/^Pin a page$/);
    await ok(page);
  }
  await until(tab, () => window.host.rows.cards.length === 2);
  await ok(/^Connect Ash Rowan/);
  await tab.keyboard.type("pays");
  await ok(/^Salt Guild/);
  await until(tab, () => window.host.rows.threads[0]?.label === "pays");
  await ok(/^Label the thread to Salt Guild/);
  await press(tab, "Control+A");
  await tab.keyboard.type("robs");
  await ok(/^Save label$/);
  await until(tab, () => window.host.rows.threads[0].label === "robs");
  await shot(tab, "list-tv");

  // Laid out: select, arrows move, select again for the actions, Back.
  await ok(/^Board$/);
  await tab.locator("[data-card]").first().waitFor();
  await remoteTo(tab, /^Character: Ash Rowan/);
  const spot = (await rows(tab)).cards[0].x;
  await press(tab, "Enter", "ArrowLeft", "ArrowLeft", "ArrowLeft");
  await tab.waitForFunction(
    (x) => window.host.rows.cards[0].x === x,
    spot - 60,
  );
  assert.match(await focused(tab), /^Character: Ash Rowan/);
  await shot(tab, "board-tv");
  await press(tab, "Enter");
  assert.equal(await focused(tab), "Open Ash Rowan");
  await press(tab, "Escape");
  assert.match(await focused(tab), /^Character: Ash Rowan/);
  await press(tab, "Enter", "Enter");
  await ok(/^Remove Ash Rowan/);
  await until(tab, () => window.host.rows.cards.length === 1);
  await until(tab, () => document.activeElement.textContent.trim() === "Undo");
  await press(tab, "Enter");
  await until(tab, () => window.host.rows.cards.length === 2);
  await tab.context().close();
}

async function androidBack() {
  const context = await browser.newContext({
    viewport: { width: 375, height: 740 },
  });
  const tab = await context.newPage();
  tab.on("pageerror", (error) => failures.push(error.message));
  await tab.addInitScript(() => {
    window.modes = [];
    window.campaignForgeDisplay = {
      onmessage: null,
      postMessage: (mode) => window.modes.push(mode),
    };
  });
  await mount(tab, "tests/browser/theories-fixture.jsx", {
    "@/lib/table-games.css?url": 'export default ""',
    "@/lib/table-safety.css?url": 'export default ""',
    "@/lib/table-rolls.css?url": 'export default ""',
  });
  await tab.goto(origin + "/");
  const back = () =>
    tab.evaluate(() => window.campaignForgeDisplay.onmessage());
  await tab.getByRole("button", { name: "Open theories" }).click();
  await tab.getByRole("button", { name: "Start a board" }).click();
  await tab.getByRole("button", { name: "Write a card" }).click();
  await back();
  await tab.getByRole("dialog").waitFor({ state: "detached" });
  await tab.getByRole("button", { name: "Write a card" }).waitFor();
  await back();
  await tab.getByRole("button", { name: "Open theories" }).waitFor();
  assert.equal(await tab.evaluate(() => window.modes.at(-1)), "exit");
  await context.close();
}

/** A phone held sideways has little room above its keyboard. */
async function shortWindow() {
  const tab = await open({ width: 915, height: 412 });
  await tab.getByRole("button", { name: "Theories", exact: true }).click();
  await tab.getByRole("button", { name: "Start a board" }).click();
  await tab.getByRole("button", { name: "Write a card" }).click();
  await tab.setViewportSize({ width: 915, height: 135 });
  await tab.keyboard.type("The mayor");
  // By hand: a click here would scroll even what a finger can't.
  await tab.mouse.move(457, 40);
  await tab.mouse.wheel(0, 600);
  await tab.waitForTimeout(300);
  const save = await tab
    .getByRole("dialog")
    .locator("button[type=submit]")
    .boundingBox();
  assert.ok(save.y + save.height <= 135, "the save button is out of reach");
  await tab.setViewportSize({ width: 915, height: 412 });
  await tab.getByRole("dialog").locator("button[type=submit]").click();

  // The lists to choose from, under a field that opens the keyboard.
  const inReach = (node) => {
    const { left, top, width, height } = node.getBoundingClientRect();
    return [4, height / 2, height - 4].every((y) =>
      node.contains(document.elementFromPoint(left + width / 2, top + y)),
    );
  };
  const choose = async (what) => {
    const dialog = tab.getByRole("dialog");
    await dialog.waitFor();
    await tab.setViewportSize({ width: 915, height: 135 });
    await tab.mouse.move(457, 40);
    await tab.mouse.wheel(0, 90);
    await tab.waitForTimeout(300);
    await shot(tab, "low-" + what);
    const row = dialog.locator("li button").first();
    assert.ok(
      await row.evaluate(inReach),
      `${what}: nothing to choose in a low window`,
    );
    await row.click();
    await dialog.waitFor({ state: "detached" });
    await tab.setViewportSize({ width: 915, height: 412 });
  };
  await tab.getByRole("button", { name: "Pin a page" }).click();
  await choose("pin");
  // The board had no height while it was added.
  const pinned = tab.getByRole("button", { name: "Character: Ash Rowan" });
  await pinned.waitFor();
  await tab.waitForTimeout(300);
  await shot(tab, "low-pinned");
  assert.ok(
    await pinned.evaluate(inReach),
    "a card added above the keyboard is cut off when that closes",
  );
  // Moving on with the keys lets go of it: the board does not go back there.
  for (let i = 0; i < 4; i++)
    await tab.getByRole("button", { name: "Zoom in" }).press("Enter");
  const mayor = tab.getByRole("button", { name: "Written card: The mayor" });
  await mayor.focus();
  await tab.waitForTimeout(300);
  assert.ok(await mayor.evaluate(inReach), "the focused card is not in view");
  assert.ok(!(await pinned.evaluate(inReach)), "both cards still fit");
  for (const height of [390, 412]) {
    await tab.setViewportSize({ width: 915, height });
    await tab.waitForTimeout(300);
  }
  await shot(tab, "low-moved-on");
  assert.ok(
    await mayor.evaluate(inReach),
    "the board jumped back to the card added before",
  );
  await tab
    .getByRole("button", { name: /^Connect/ })
    .first()
    .click();
  await choose("connect");
  await tab.context().close();
}

async function gm() {
  const tab = await open({ width: 1000, height: 700 }, "?gm");
  const ash = tab.getByRole("button", { name: "Character: Ash Rowan" });
  await ash.click();
  await tab.getByText("Only Mira can see this card.").waitFor();
  await shot(tab, "board-gm");
  for (const name of [/Remove/, /Connect/, /Write/, /Pin/, /Share/])
    assert.equal(await tab.getByRole("button", { name }).count(), 0);
  // Arrows and drags change nothing.
  const from = await centre(ash);
  await ash.focus();
  await press(tab, "ArrowRight");
  assert.equal((await centre(ash)).x, from.x);
  await tab.getByRole("button", { name: "Open Ash Rowan" }).click();
  assert.deepEqual(await tab.evaluate(() => window.opened), ["ash"]);
  await tab.getByRole("button", { name: "List", exact: true }).click();
  await tab.getByText("Added by Mira").waitFor();
  await tab.context().close();
}

/** The GM's button follows the plugin, and New never offers a board. */
async function gmWindow() {
  const tab = await open({ width: 1400, height: 800 }, "?gm=app");
  const rail = tab.getByRole("button", { name: "The players’ theory board" });
  const area = tab.getByRole("region", { name: "Theories" });
  await rail.click();
  await area.getByText("This is the players’ board.").waitFor();
  for (const word of ["players", "off"]) {
    await tab.evaluate((word) => window.audience(word), word);
    await rail.waitFor({ state: "detached" });
    await area.waitFor({ state: "detached" });
  }
  await tab.evaluate(() => window.audience("gm"));
  await rail.waitFor();
  await tab.getByRole("button", { name: "New element" }).click();
  const kinds = await tab
    .getByLabel("What are you creating?")
    .locator("option")
    .allTextContents();
  assert.ok(kinds.includes("Note") && !kinds.includes("Theory board"));
  await tab.context().close();
}

/** The page the host serves to phones, against the same stand-in host. */
async function browserPage() {
  const context = await browser.newContext({
    viewport: { width: 375, height: 740 },
    hasTouch: true,
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(8000);
  tab.on("pageerror", (error) => failures.push(error.message));
  tab.on("dialog", () => failures.push("player text ran as a script"));
  const host = fakeHost();
  let offline = false;
  const pages = ["ash", "guild", "coast"].map((id, i) => ({
    ...{ id, version: "1", tags: [], links: [] },
    name: ["Ash Rowan", "Salt Guild", "The Coast"][i],
    type: ["character", "faction", "location"][i],
  }));
  await tab.addInitScript(() => {
    sessionStorage.setItem("cf.token", "seat");
    sessionStorage.setItem("cf.name", "Tam");
    const queue = [];
    const waiting = [];
    window.next = () =>
      queue.length
        ? Promise.resolve(queue.shift())
        : new Promise((resolve, reject) => waiting.push({ resolve, reject }));
    window.frame = (extra) => {
      const frame = { version: 0, gm: false, spotlightSeq: 0, ...extra };
      if (waiting.length) waiting.shift().resolve(frame);
      else queue.push(frame);
    };
    window.drop = () => waiting.shift().reject(Error("offline"));
  });
  const file = (name) =>
    readFileSync(new URL("../../" + name, import.meta.url), "utf8");
  await tab.route("**/*", (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const js = (body) =>
      route.fulfill({ body, contentType: "text/javascript" });
    if (pathname === "/")
      return route.fulfill({
        body: file("src-tauri/web/player.html"),
        contentType: "text/html",
      });
    if (/^\/(marked\.umd|nacl-fast\.min|purify\.min)\.js$/.test(pathname))
      return js(file("src-tauri/web" + pathname));
    if (/^\/(read-marks|theories\/(board|page))\.js$/.test(pathname))
      return js(file("src/lib" + pathname));
    if (pathname === "/theories/page.css")
      return route.fulfill({
        body: file("src/lib" + pathname),
        contentType: "text/css",
      });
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
    if (pathname.startsWith("/api/theories")) {
      if (offline) return route.abort();
      assert.equal(request.headers().authorization, "Bearer seat");
      const board = pathname.split("/")[3] ?? null;
      const { status, body } = host.answer(
        board,
        board && request.postDataJSON(),
      );
      return route.fulfill({ status, json: body });
    }
    const page = pages.find((e) => pathname === "/api/elements/" + e.id);
    if (page) return route.fulfill({ json: { ...page, body: "Known." } });
    return route.abort();
  });
  await tab.goto(origin);
  await tab.waitForFunction(() => window.frame);
  const frame = (extra) => tab.evaluate((extra) => window.frame(extra), extra);
  const whole = () => ({
    delta: { reset: true, removed: [], upserts: pages },
    plugins: [{ id: "theories", name: "Theories" }],
    theories: host.frame(),
  });
  const settled = async (check) => {
    for (let i = 0; i < 100 && !check(); i++) await tab.waitForTimeout(20);
    assert.ok(check(), JSON.stringify(host.rows));
  };
  const button = (name) => tab.getByRole("button", { name });
  const dialog = tab.getByRole("dialog");

  // No board for this player: no button either.
  await frame({ ...whole(), plugins: [], theories: undefined });
  await button(/Salt Guild/).waitFor();
  assert.ok(await tab.locator("#theories-btn").isHidden());

  // Read only first: what the others wrote, as plain characters.
  const markup = "<img src=x onerror=alert(1)> [x](cf://element/ash)";
  host.change(() => ({
    cards: [
      { id: "a", element: "guild", x: 1, y: 1, by: "Mira" },
      { id: "b", text: markup, x: 1, y: 1, by: "<b>Mira</b>" },
      { id: "c", element: "not-shared", x: 1, y: 1, by: "Mira" },
    ],
    threads: [
      { id: "t", from: "a", to: "b", label: "<i>pays</i>", by: "Mira" },
      { id: "u", from: "a", to: "c", label: "SECRET", by: "Mira" },
    ],
  }));
  host.readOnly = true;
  await frame(whole());
  await tab.locator("#theories-btn").tap();
  await tab.getByText("Everyone at the table can edit this.").waitFor();
  await tab.getByText("This board can only be read for now.").waitFor();
  const cards = tab.locator(".theory-card");
  assert.equal(await cards.count(), 2);
  assert.equal(
    await cards.nth(1).locator(".theory-text").textContent(),
    markup,
  );
  assert.equal(
    await tab.locator("#theories-host img, #theories-host i").count(),
    0,
  );
  assert.equal(await tab.getByText("SECRET").count(), 0);
  assert.equal(await button("Write a card").count(), 0);
  assert.equal(await button(/^(Remove|Edit|Connect)/).count(), 0);
  await button("Open Salt Guild").tap();
  await tab.getByText("Known.").waitFor();
  assert.ok(await tab.locator("#theories-view").isHidden());

  // Then with every action.
  host.readOnly = false;
  host.change((rows) => rows);
  await frame({ theories: host.frame() });
  await tab.locator("#theories-btn").tap();
  await button("Write a card").tap();
  await dialog.getByRole("textbox").fill("x".repeat(281));
  await tab.getByText("1 too many").waitFor();
  assert.ok(await button("Add card").isDisabled());
  await dialog.getByRole("textbox").fill("In the tunnel");
  // The connection drops while writing: the words stay until it is back.
  offline = true;
  await tab.evaluate(() => window.drop());
  await tab.locator(".theory-note", { hasText: "dropped" }).first().waitFor();
  await button("Add card").tap();
  await dialog.getByText("The connection to the table dropped.").waitFor();
  offline = false;
  await frame(whole());
  await tab.locator(".theory-tools").waitFor();
  await button("Add card").tap();
  await dialog.waitFor({ state: "detached" });
  await settled(() => host.rows.cards.some((c) => c.text === "In the tunnel"));

  await button("Pin a page").tap();
  await dialog
    .getByText("Others see this card only if the page is shared with them too.")
    .waitFor();
  assert.equal(await dialog.getByRole("button", { name: /Salt/ }).count(), 0);
  await dialog.getByRole("button", { name: /The Coast/ }).tap();
  await settled(() => host.rows.cards.some((c) => c.element === "coast"));

  // Connect, label and remove with only a keyboard.
  await button("Connect In the tunnel to another card").focus();
  await press(tab, "Enter");
  await tab.keyboard.type("near");
  await dialog.getByRole("button", { name: /The Coast/ }).focus();
  await press(tab, "Enter");
  await settled(() => host.rows.threads.some((t) => t.label === "near"));
  await button("Label the thread to The Coast").focus();
  await press(tab, "Enter", "Control+A");
  await tab.keyboard.type("under");
  await press(tab, "Enter");
  await settled(() => host.rows.threads.some((t) => t.label === "under"));
  await button("Edit In the tunnel").focus();
  await press(tab, "Enter", "Control+A");
  await tab.keyboard.type("In the cave");
  await press(tab, "Tab", "Tab", "Enter");
  await settled(() => host.rows.cards.some((c) => c.text === "In the cave"));
  await fits(tab);
  await shot(tab, "page-phone");
  await button("Remove In the cave").focus();
  await press(tab, "Enter");
  await settled(() => !host.rows.cards.some((c) => c.text === "In the cave"));
  await until(tab, () => document.activeElement.textContent === "Undo");
  await press(tab, "Enter");
  await settled(() => host.rows.threads.some((t) => t.label === "under"));

  // From the reader, and gone once the GM switches it off.
  await button("‹ Table").tap();
  if (await tab.locator("#back").isVisible()) await tab.locator("#back").tap();
  await tab.locator("#list button", { hasText: "Ash Rowan" }).tap();
  await button("Pin to theories").tap();
  await button("On the theory board").waitFor();
  await settled(() => host.rows.cards.some((c) => c.element === "ash"));
  await tab.locator("#theories-btn").tap();
  await frame({ plugins: [] });
  await tab.locator("#theories-view").waitFor({ state: "hidden" });
  assert.ok(await tab.locator("#theories-btn").isHidden());
  assert.ok(await button("On the theory board").isHidden());
  await context.close();
}

const only = process.argv[2];
try {
  for (const check of [
    keyboard,
    pointer,
    phone,
    remote,
    androidBack,
    shortWindow,
    gm,
    gmWindow,
    browserPage,
  ]) {
    if (only && check.name !== only) continue;
    await check();
    console.log("ok", check.name);
  }
  assert.deepEqual(failures, []);
} finally {
  await browser.close();
}
