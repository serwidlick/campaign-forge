/* global console, document, getComputedStyle, window */
// The mobile app on a phone, from finding a table to leaving it: its own
// screens (src/features/mobile/), what they send, and Android's Back. A tablet
// keeps the shared player view. Set PHONE_SHOTS to a folder to keep pictures.
import assert from "node:assert/strict";
import path from "node:path";
import { app, browser, failures, phone } from "./mobile-app.mjs";

/** Held sideways, the keyboard leaves a note 135 pixels, status bar included.
 *  The line being written is in them, and nothing slides under the clock. */
async function sidewaysNote() {
  const size = { width: 844, height: 411 };
  const tab = await app(size, "?seated");
  const device = await tab.context().newCDPSession(tab);
  await device.send("Emulation.setSafeAreaInsetsOverride", {
    insets: { top: 28 },
  });
  const button = (name) => tab.getByRole("button", { name }).last();
  await button(/^Notes/).click();
  await button("New note").click();
  await tab.getByLabel("What is it about?").fill("The ferry");
  await button("Start writing").click();
  const words = tab.getByPlaceholder("Write what you want to remember");
  await words.fill("A line.\n".repeat(14));
  await words.press("Control+End");
  await tab.setViewportSize({ ...size, height: 135 });
  await tab.waitForTimeout(300);
  await tab.keyboard.type("The last");
  await tab.waitForTimeout(200);
  if (process.env.PHONE_SHOTS)
    await tab.screenshot({
      path: path.join(process.env.PHONE_SHOTS, "note-sideways.png"),
    });
  const seen = await words.evaluate((node) => {
    const line = parseFloat(getComputedStyle(node).lineHeight);
    const end = node.getBoundingClientRect().top + node.scrollHeight;
    const bottom = end - node.scrollTop - 16;
    const back = document.querySelector('[aria-label="Back to my notes"]');
    const at = (y) => document.elementFromPoint(60, y) === node;
    return {
      back: back.getBoundingClientRect().top,
      // Its letters, not the space above and below them.
      line: at(bottom - line + 6) && at(bottom - 6),
    };
  });
  assert.ok(seen.back >= 28, "the note's buttons are under the status bar");
  assert.ok(seen.line, "the line being written is out of sight, sideways");
  await tab.context().close();
}

/** The controls on screen that are too small for a finger. */
const small = (tab) =>
  tab.evaluate(() =>
    [...document.querySelectorAll("button, a[href], input, textarea")]
      .filter(
        (node) =>
          node.checkVisibility({ visibilityProperty: true }) &&
          !node.closest("[inert], .leaflet-container, .phone-prose"),
      )
      .map((node) => [node, node.getBoundingClientRect()])
      .filter(([, box]) => box.width > 0 && (box.height < 44 || box.width < 44))
      .map(
        ([node, box]) =>
          `${node.getAttribute("aria-label") ?? node.textContent} ${Math.round(box.width)}×${Math.round(box.height)}`,
      ),
  );

/** Every screen with a field but the note's, on a phone held sideways. The
 *  keyboard leaves 135 pixels there, 28 of them the status bar's: what is
 *  typed is in the rest, with the buttons it needs. */
async function sideways() {
  const [size, left, bar] = [{ width: 844, height: 411 }, 135, 28];
  const open = async (address, before, screen = size) => {
    const tab = await app(screen, address, before);
    const device = await tab.context().newCDPSession(tab);
    await device.send("Emulation.setSafeAreaInsetsOverride", {
      insets: { top: bar },
    });
    const press = (name) =>
      tab.getByRole("button", { name, exact: true }).last().click();
    return { tab, press };
  };
  /** One that is broken off, by its element going away, is over as well. */
  const settle = (tab) =>
    tab.evaluate(async () => {
      await Promise.allSettled(document.getAnimations().map((a) => a.finished));
    });
  /** How far the page can go up, and its header under the status bar. The
   *  browser does that for whatever is typed below its edge. */
  const slack = (tab) =>
    tab.evaluate(() => {
      const page = document.querySelector(".phone");
      return page.scrollHeight - page.clientHeight;
    });
  const low = { ...size, height: left };
  /** In sight from top to bottom, not cut off by what it scrolls in. */
  const whole = async (what, where, node, end = left) => {
    const { top, bottom, seen } = await node.evaluate((el) => {
      const { left: x, width, top, bottom } = el.getBoundingClientRect();
      const at = (y) => document.elementFromPoint(x + width / 2, y);
      const rows = [top + 3, (top + bottom) / 2, bottom - 3];
      return { top, bottom, seen: rows.every((y) => el.contains(at(y))) };
    });
    assert.ok(
      seen && top >= bar && bottom <= end + 1,
      `cut off sideways, ${where}: ${what}, ${Math.round(top)} to ${Math.round(bottom)}`,
    );
  };
  /** The line with the caret, at the end of a long text, is in its box. For a
   *  key the browser sees to that itself, so this is asked before one. */
  const atCaret = async (where, area) => {
    const under = await area.evaluate(
      (el) => el.scrollHeight - el.scrollTop - el.clientHeight,
    );
    assert.ok(under <= 16, `the line being written is out of sight, ${where}`);
  };
  /** Types with the keyboard up. The field and `buttons` are in reach. */
  const type = async (
    tab,
    where,
    field,
    text,
    buttons,
    { from = size, to = low } = {},
  ) => {
    await settle(tab);
    await tab.setViewportSize(from);
    await field.focus();
    await tab.waitForTimeout(200);
    await tab.setViewportSize(to);
    await tab.waitForTimeout(300);
    if (await field.evaluate((el) => el.matches("textarea")))
      await atCaret(where, field);
    await tab.keyboard.insertText(text);
    await tab.waitForTimeout(200);
    if (process.env.PHONE_SHOTS)
      await tab.screenshot({
        path: path.join(process.env.PHONE_SHOTS, `sideways-${where}.png`),
      });
    await whole("the field", where, field, to.height);
    for (const name of buttons) {
      const button = tab.getByRole("button", { name, exact: true }).last();
      await whole(name, where, button, to.height);
    }
    assert.equal(
      await slack(tab),
      0,
      `${where} can slide under the status bar`,
    );
  };
  const closeKeyboard = (tab) => tab.setViewportSize(size);
  const closeSheet = async (tab) => {
    await tab.keyboard.press("Escape");
    await tab.locator(".phone-sheet").waitFor({ state: "detached" });
  };

  const table = async () => {
    const { tab, press } = await open("?seated");
    const atTable = async (door) => {
      await press(/^At the table/);
      await press(door);
    };
    await press(/^Known/);
    const search = tab.getByLabel("Search everything shared");
    await type(tab, "known", search, "bell", ["Clear search", "Pause"]);
    await closeKeyboard(tab);
    await tab.getByRole("heading", { name: "What do we know?" }).waitFor();

    await press(/^Notes/);
    await press("New note");
    const about = tab.getByLabel("What is it about?");
    await type(tab, "new-note", about, "The ferry", ["Start writing"]);
    await closeKeyboard(tab);
    await closeSheet(tab);

    await atTable(/^Party stash/);
    const amount = tab.locator("main input").last();
    await type(tab, "stash", amount, "2", ["Back"]);
    await closeKeyboard(tab);
    await press("Back");

    await press(/^Character/);
    await press("Pack");
    await press(/^Change anything on the sheet/);
    const most = tab.getByLabel("Maximum hit points");
    await type(tab, "sheet", most, "1", ["Back"]);
    await closeKeyboard(tab);
    await tab.context().close();
  };

  // Its dialogs have the fields. Behind them the board stays where it is.
  const board = async () => {
    const { tab, press } = await open("?seated");
    await press(/^At the table/);
    await tab.evaluate(() => window.pinBoard());
    await press(/^Theories/);
    await press("Pin a page");
    await settle(tab);
    await tab.setViewportSize(low);
    await tab.waitForTimeout(300);
    assert.equal(
      await slack(tab),
      0,
      "the board can slide under the status bar",
    );
    await tab.context().close();
  };

  const chat = async () => {
    const { tab, press } = await open("?seated");
    const reach = ["Back", "Pause the game", "Send"];
    await press(/^At the table/);
    await press(/^Everyone/);
    const words = tab.getByLabel("Message everyone");
    await type(tab, "chat", words, "On my way", reach);
    // The newest message is what they answer.
    const theirs = tab.getByText("Nim is NOT going in the water");
    await whole("the newest message", "chat", theirs);
    await press("Send");
    const mine = tab.getByRole("log").getByText("On my way", { exact: true });
    await mine.waitFor();
    await tab.waitForTimeout(200);
    await whole("the message just sent", "chat", mine);
    const long = "There is a good deal more to say. ".repeat(10);
    await tab.keyboard.insertText(long);
    await type(tab, "chat-long", words, " at the end", reach);
    // A line along the top takes its share.
    await tab.evaluate(() =>
      window.edit("fight", { status: "running", turn: 1 }),
    );
    await tab.locator(".phone-notice").waitFor();
    await tab.waitForTimeout(300);
    await atCaret("under a line along the top", words);
    await type(tab, "chat-notice", words, " of it", reach);
    const sliver = await mine.evaluate((el) => {
      const { left: x, width } = el.getBoundingClientRect();
      const { top } = el.closest("main").getBoundingClientRect();
      return el.contains(document.elementFromPoint(x + width / 2, top + 0.5));
    });
    assert.ok(!sliver, "a sliver of a message shows under the line");
    // Turned with the keyboard open, which never lets go of the room.
    const upright = { width: 411, height: 500 };
    await tab.setViewportSize({ width: 411, height: 844 });
    await type(tab, "chat-turned", words, ".", reach, { from: upright });
    await closeKeyboard(tab);
    await tab.getByRole("heading", { name: "Everyone" }).waitFor();

    // What the GM asks the table comes up by itself.
    await tab.evaluate(() => window.frame({ safetyRound: { open: "r1" } }));
    await type(tab, "round", tab.getByLabel("Entry 2"), "Spiders", []);
    await tab.context().close();
  };

  const nearby = () => {
    window.rooms = [
      {
        id: "r1",
        name: "The Ashen Reach",
        system: null,
        addresses: ["192.168.1.20:51234"],
        endpoints: [],
      },
    ];
  };
  const join = async () => {
    const { tab, press } = await open("", nearby);
    await press("Type the GM’s address");
    const address = tab.getByLabel("The GM’s address");
    await type(tab, "join-address", address, "192.168.1.20", ["Sit down"]);
    await closeKeyboard(tab);
    await closeSheet(tab);
    await press(/The Ashen Reach/);
    const buttons = ["Skip the code and sit down", "Sit down"];
    const name = tab.getByLabel("Your name");
    await type(tab, "join-name", name, "Priya", buttons);
    // On to the next field with the keyboard still open.
    const code = tab.getByLabel("Code from the GM");
    await type(tab, "join-code", code, "417205", buttons, { from: low });
    await tab.context().close();
  };

  // As low, but with no room beside a field: a small phone held upright, and
  // half of a screen that is split sideways. There the button may be further
  // down, and what is typed can still be read, about ten letters of it.
  const narrow = async (where, from, height, inReach) => {
    const windows = { from, to: { ...from, height } };
    const read = async (tab, name, field, text, buttons) => {
      await type(tab, `${where}-${name}`, field, text, buttons, windows);
      const [room, needed] = await field.evaluate((el) => [
        el.clientWidth,
        el.scrollWidth,
      ]);
      assert.ok(
        needed <= room && room >= 96,
        `no room for the words, ${where}-${name}: ${needed} in ${room}`,
      );
    };
    const lobby = await open("", nearby, from);
    await lobby.press(/The Ashen Reach/);
    const code = lobby.tab.getByLabel("Code from the GM");
    const buttons = ["Skip the code and sit down", "Sit down"];
    await read(lobby.tab, "code", code, "417205", inReach ? buttons : []);
    await lobby.tab.context().close();

    const { tab, press } = await open("?seated", undefined, from);
    await press(/^Known/);
    const search = tab.getByLabel("Search everything shared");
    await read(tab, "known", search, "bell", ["Clear search", "Pause"]);
    await tab.setViewportSize(from);
    await press(/^Notes/);
    await press("New note");
    const about = tab.getByLabel("What is it about?");
    const start = inReach ? ["Start writing"] : [];
    await read(tab, "new-note", about, "The ferry", start);
    await tab.context().close();
  };

  /** Two rolls at once. Gives the modifier of the one further down. */
  const ask = async (tab) => {
    const mine = ["Bram Ashdown", "Cora Vane"].map((name, at) => ({
      request: "r1",
      target: "t" + at,
      initiative: false,
      label: "Stealth",
      name,
      dice: "d20",
      sees: "player",
      modifier: 2,
      answered: false,
      fixed: false,
      result: null,
    }));
    await tab.evaluate((mine) => {
      window.frame({ rolls: { mine, shared: [] } });
    }, mine);
    const modifier = tab.getByLabel("Modifier", { exact: true }).last();
    await modifier.waitFor();
    return modifier;
  };
  const high = { to: { ...size, height: 200 } };
  const roll = ["Roll for me", "Type my total"];

  const rolls = async () => {
    const { tab, press } = await open("?seated");
    const modifier = await ask(tab);
    await type(tab, "roll-modifier", modifier, "1", roll);
    await type(tab, "roll-modifier-high", modifier, "", roll, high);
    await closeKeyboard(tab);
    await press("Type my total");
    const total = tab.getByLabel("Your total, with the modifier in it");
    await type(tab, "roll-total", total, "17", ["Send", "Back"]);
    await type(tab, "roll-total-high", total, "", ["Send", "Back"], high);
    // A line along the top comes up while they type. It may be about safety,
    // so it stays, and so does the number.
    await type(tab, "roll-total-again", total, "", ["Send", "Back"]);
    await tab.evaluate(() =>
      window.edit("fight", { status: "running", turn: 1 }),
    );
    const line = tab.locator(".phone-notice");
    await line.waitFor();
    await tab.waitForTimeout(300);
    await whole("the field", "under a line along the top", total);
    await whole("Send", "under a line along the top", tab.getByText("Send"));
    assert.ok((await line.boundingBox()).height > bar + 40, "the line is cut");
    await type(tab, "roll-total-notice", total, "", ["Send", "Back"]);
    await closeKeyboard(tab);
    await press("Back");
    await type(tab, "roll-modifier-notice", modifier, "", []);
    await closeKeyboard(tab);
    await tab.context().close();
  };

  // The GM asks while they read a handout, which has a bar of its own.
  const handout = async () => {
    const { tab, press } = await open("?seated");
    await tab.evaluate(() =>
      window.edit("inn", { type: "document", file: "menu.pdf" }),
    );
    await press(/^Known/);
    await press(/^The Rusty Tankard/);
    await press("Full screen");
    const modifier = await ask(tab);
    await type(tab, "handout-modifier", modifier, "1", roll);
    await type(tab, "handout-modifier-high", modifier, "", roll, high);
    await closeKeyboard(tab);
    await press("Type my total");
    const total = tab.getByLabel("Your total, with the modifier in it");
    await type(tab, "handout-total", total, "17", ["Send", "Back"]);
    await closeKeyboard(tab);
    await press("Exit full screen");
    await tab.context().close();
  };

  await Promise.all([
    table(),
    rolls(),
    handout(),
    board(),
    chat(),
    join(),
    narrow("small", { width: 320, height: 568 }, 220, true),
    // Just enough for a field and the buttons that stay below it.
    narrow("tight", { width: 320, height: 568 }, 210, true),
    narrow("split", { width: 450, height: 411 }, left, false),
  ]);
}

try {
  const tab = await app(phone, "", () => {
    window.rooms = [
      {
        id: "r1",
        name: "The Ashen Reach",
        system: "D&D 5e",
        addresses: ["192.168.1.20:51234"],
        endpoints: [],
      },
      {
        id: "tv",
        name: "Only for screens",
        system: null,
        addresses: ["192.168.1.22:51234"],
        endpoints: [],
        screensOnly: true,
      },
    ];
    window.needsCode = "417205";
  });
  const button = (name, exact = typeof name === "string") =>
    tab
      .getByRole(
        "button",
        typeof name === "string" ? { name, exact } : { name },
      )
      .last();
  const go = (name) =>
    tab
      .getByRole("navigation", { name: "Main" })
      .getByRole("button", { name: new RegExp("^" + name) })
      .click();
  const heading = (name) =>
    tab.getByRole("heading", { name, exact: true }).last();
  const back = () => tab.evaluate(() => window.goBack());
  const sent = (type) =>
    tab.evaluate((t) => window.sent.filter((c) => c.t === t), type);
  const eventually = (check, arg) => tab.waitForFunction(check, arg);
  const shoot = async (name) => {
    if (!process.env.PHONE_SHOTS) return;
    await tab.waitForTimeout(500);
    await tab.screenshot({
      path: path.join(process.env.PHONE_SHOTS, name + ".png"),
    });
  };
  const fits = async (where) => {
    assert.deepEqual(await small(tab), [], `too small on ${where}`);
    const { wide, screen } = await tab.evaluate(() => ({
      wide: document.documentElement.scrollWidth,
      screen: window.innerWidth,
    }));
    assert.equal(wide, screen, `${where} is wider than the screen`);
  };

  // ---- Sitting down -------------------------------------------------------

  await tab.getByText("1 game on this Wi-Fi. Still looking.").waitFor();
  await fits("the join screen");
  await shoot("join");
  assert.equal(await back(), "left the app");
  await button(/The Ashen Reach/).click();
  await heading("Join The Ashen Reach").waitFor();
  // Android's Back closes what lies on top, never the app.
  assert.equal(await back(), "handled");
  await heading("Join The Ashen Reach").waitFor({ state: "detached" });
  // A sheet opens on what is still missing, not on its Close button.
  const opensOn = async (label) => {
    const field = await tab.getByLabel(label).elementHandle();
    await eventually((el) => el === document.activeElement, field);
  };
  await button("Type the GM’s address").click();
  await opensOn("The GM’s address");
  assert.equal(await back(), "handled");
  await heading("Join a table").waitFor({ state: "detached" });
  await button(/The Ashen Reach/).click();
  await opensOn("Your name");
  await tab.getByLabel("Your name").fill("Priya");
  // With the keyboard up, the button to press is still there to press.
  const keyboard = async (up) => {
    await tab.setViewportSize({ ...phone, height: up ? 500 : phone.height });
    await tab.waitForTimeout(300);
  };
  await keyboard(true);
  const sit = await button("Sit down").boundingBox();
  assert.ok(sit.y + sit.height <= 500, "Sit down is behind the keyboard");
  await keyboard(false);
  await tab.getByLabel("Code from the GM").fill("41 72x");
  assert.equal(await tab.getByLabel("Code from the GM").inputValue(), "4172");
  // Part of a code would seat them without the lines and veils, unsaid.
  assert.ok(await button("Sit down").isDisabled());
  await fits("the join sheet");
  await shoot("join-code");
  await button("Skip the code and sit down").click();
  await tab.getByText("This table needs the code from the GM.").waitFor();
  await tab.getByLabel("Code from the GM").fill("417205");
  await button("Sit down").click();

  // ---- Home ---------------------------------------------------------------

  await heading("The party").waitFor();
  await heading("New to you").waitFor();
  assert.equal(await tab.locator("table-presence").count(), 0, "no bubbles");
  assert.equal(await back(), "left the app");
  await tab.evaluate(() => window.show("bell"));
  await tab.getByText("Dara is showing", { exact: true }).waitFor();
  await fits("Home");
  await shoot("home");
  // Seen on Home, so it doesn't follow the player around.
  await go("Notes");
  await heading("My notes").waitFor();
  assert.equal(await tab.getByText("Dara is showing everyone").count(), 0);
  await fits("Notes");
  await shoot("notes");
  // Shown while they are elsewhere, it is offered.
  await tab.evaluate(() => window.show("bell"));
  await tab.getByText("Dara is showing everyone").waitFor();
  await shoot("spotlight");
  await button("Look").click();
  await heading("The Drowned Bell").waitFor();
  await shoot("page");
  // Once the picture has gone, words don't run under the buttons.
  const bar = tab.getByRole("button", { name: "Back", exact: true }).last();
  const behind = () =>
    bar.evaluate(
      (node) => getComputedStyle(node.closest("header")).backgroundColor,
    );
  const read = tab.locator("main").last();
  assert.equal(await behind(), "rgba(0, 0, 0, 0)");
  await read.evaluate((node) => {
    node.lastElementChild.style.minHeight = "1500px";
    node.scrollTop = 420;
  });
  await tab.waitForTimeout(400);
  assert.notEqual(await behind(), "rgba(0, 0, 0, 0)");
  await read.evaluate((node) => (node.scrollTop = 0));
  await tab.getByRole("button", { name: "Harbourmaster Ivel" }).first().click();
  await heading("Harbourmaster Ivel").waitFor();
  await tab.waitForTimeout(350);
  // Page by page, then the tab, then Home, and only then out of the app.
  assert.equal(await back(), "handled");
  await heading("The Drowned Bell").waitFor();
  await tab.waitForTimeout(350);
  assert.equal(await back(), "handled");
  await heading("My notes").waitFor();
  await tab.waitForTimeout(350);
  assert.equal(await back(), "handled");
  await heading("The party").waitFor();
  await eventually(() => window.modes.at(-1) === "exit");

  // ---- Your character -----------------------------------------------------

  await go("Character");
  const hp = tab.getByRole("button", { name: /Enter damage or healing/ });
  await tab.getByRole("button", { name: /^Hit points 31 of 38/ }).waitFor();
  await fits("Character");
  await shoot("character");
  await hp.click();
  await button("7").click();
  await tab.getByText("31 now, 24 after damage").waitFor();
  await fits("the keypad");
  await shoot("keypad");
  await button("Damage").click();
  await eventually(() =>
    window.saved.some((s) =>
      s.patch?.changes.some(
        (c) => c.path.join() === "hp,current" && c.value === 24,
      ),
    ),
  );
  await tab.getByRole("button", { name: /^Hit points 24 of 38/ }).waitFor();
  await button("Undo").click();
  await eventually(() => window.saved.at(-1).patch.changes[0].value === 31);
  for (const name of ["Checks", "Spells", "Pack", "About"]) {
    await button(name).click();
    await fits(name);
  }
  // A change the GM didn't get keeps the player here until it is settled.
  await tab.evaluate(() => (window.failure = "The host did not answer."));
  await button("Lose 1 hit point").click();
  await tab.getByText(/^Your last change isn’t saved\. The host/).waitFor();
  await go("Known");
  const unsettled = tab.getByText(/^Your last change isn’t saved yet/);
  await unsettled.waitFor();
  await hp.waitFor();
  await fits("a failed save");
  await tab.evaluate(() => (window.failure = null));
  await button("Try again").click();
  await unsettled.waitFor({ state: "detached" });
  await eventually(() => window.saved.at(-1).patch.changes[0].value === 30);
  // The whole sheet edits the same page: only one of the two is there.
  await button(/^Change anything on the sheet/).click();
  await tab.getByText("The whole sheet").waitFor();
  assert.equal(await hp.count(), 0);
  await tab.waitForTimeout(350);
  await back();
  await hp.waitFor();

  // ---- The map ------------------------------------------------------------

  await go("Map");
  await tab.getByText("The Rusty Tankard").click();
  await heading("The Rusty Tankard").waitFor();
  await shoot("map");
  await button("Open").click();
  await tab.getByText("Nothing written here yet.").waitFor();
  await tab.waitForTimeout(350);
  await back();
  await button(/^Saltmere harbour\. Its places/).click();
  await button(/^Old crane/).click();
  await heading("Old crane").waitFor();
  assert.equal(await button("Open").count(), 0, "it has no page to open");

  // ---- What is known ------------------------------------------------------

  await go("Known");
  const rows = tab.locator("main li");
  await fits("Known");
  await shoot("known");
  // Two of the three new pages were read on the way; the last comes first.
  assert.match(await rows.first().innerText(), /New/);
  await button("New").click();
  await eventually(() => document.querySelectorAll("main li").length === 1);
  await button("Everything").click();
  await tab.getByLabel("Search everything shared").fill("low tide");
  await rows.getByText("The bell rings at low tide").waitFor();
  await tab.getByLabel("Search everything shared").fill("bronze");
  await tab.getByText("In the text").waitFor();
  await rows.getByText("The Drowned Bell").waitFor();
  await button("Clear search").click();
  await button("Mark all as read").click();
  await button("Mark all as read").waitFor({ state: "detached" });

  // ---- Notes --------------------------------------------------------------

  await go("Notes");
  await button("New note").click();
  await opensOn("What is it about?");
  await tab.getByLabel("What is it about?").fill("The ferry");
  await button("Start writing").click();
  const words = tab.getByPlaceholder("Write what you want to remember");
  await words.fill("It was never on the list.");
  await eventually(
    () => window.saved.at(-1).input?.body === "It was never on the list.",
  );
  // The host's copy ends in a newline. It must not get between two words.
  await tab.getByText("Saved", { exact: true }).waitFor();
  await tab.waitForTimeout(300);
  assert.equal(await words.inputValue(), "It was never on the list.");
  // A new line at the end is the player's own, and stays.
  await words.press("Control+End");
  await words.press("Enter");
  await tab.waitForTimeout(1000);
  assert.equal(await words.inputValue(), "It was never on the list.\n");
  await words.press("Backspace");
  await shoot("note");
  // Whoever is writing keeps the screen: their turn is only a line.
  await keyboard(true);
  await words.fill("It was never on the list.\n" + "Not once.\n".repeat(20));
  await words.press("Control+End");
  await tab.evaluate(() =>
    window.edit("fight", { status: "running", turn: 1 }),
  );
  const line = tab.locator(".phone-notice").getByText(/^You’re up/);
  await line.waitFor();
  await tab.waitForTimeout(300);
  const under = await words.evaluate(
    (node) => node.scrollHeight - node.scrollTop - node.clientHeight,
  );
  assert.ok(under <= 16, "the line being written went out of sight");
  await sidewaysNote();
  await words.fill("It was never on the list.");
  await keyboard(false);
  assert.equal(
    await tab.getByRole("heading", { name: /^You’re up/ }).count(),
    0,
  );
  await button("Look").click();
  await tab.getByRole("heading", { name: /^You’re up/ }).waitFor();
  await fits("the turn");
  await shoot("turn");
  assert.equal(await back(), "handled");
  await tab
    .getByRole("heading", { name: /^You’re up/ })
    .waitFor({ state: "detached" });
  // A phone that slept comes back to a new connection, not to a turn that was
  // already put away.
  const lost = tab.getByText(/^Lost the GM/);
  await tab.evaluate(() => window.drop());
  await lost.waitFor();
  await tab.evaluate(() => window.back());
  await lost.waitFor({ state: "detached" });
  await tab.waitForTimeout(400);
  assert.equal(
    await tab.getByRole("heading", { name: /^You’re up/ }).count(),
    0,
  );
  await tab.waitForTimeout(350);
  await back();
  await button(/^The ferry/)
    .getByText("It was never on the list.")
    .waitFor();

  // ---- The table ----------------------------------------------------------

  await button(/^At the table: 5 people, 1 unread message/).click();
  await heading("At the table").waitFor();
  await tab.getByText("Playing Oren. Away for 7 min").waitFor();
  await fits("the table");
  await shoot("table");
  // A swipe anywhere on its top sends the panel away.
  // It has to have stopped moving, or the finger misses it.
  await tab.evaluate(() =>
    Promise.all(document.getAnimations().map((a) => a.finished)),
  );
  const title = await heading("At the table").boundingBox();
  await tab.mouse.move(title.x + 60, title.y + 12);
  await tab.mouse.down();
  await tab.mouse.move(title.x + 60, title.y + 170, { steps: 5 });
  await tab.mouse.up();
  await heading("At the table").waitFor({ state: "detached" });
  // Closing one gives the button behind it the focus back. That gets a frame
  // only for somebody who moves around with keys.
  const frame = () =>
    tab.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
  await button(/^At the table/).click();
  await tab.keyboard.press("Escape");
  await heading("At the table").waitFor({ state: "detached" });
  assert.equal(
    await tab.evaluate(() => document.activeElement.tagName),
    "BUTTON",
  );
  assert.equal(await frame(), "none", "a frame after a panel closed");
  await tab.keyboard.press("Shift+Tab");
  assert.equal(await frame(), "solid", "no frame for the keyboard");
  await button(/^At the table/).click();
  await button(/^Everyone/).click();
  await heading("Everyone").waitFor();
  await eventually(() =>
    window.sent.some((c) => c.t === "seen" && c.seq === 4),
  );
  await tab.getByLabel("Message everyone").fill("On my way");
  await tab.getByLabel("Message everyone").press("Enter");
  await tab.getByText("Sending…").or(tab.getByText("Sent")).first().waitFor();
  assert.equal((await sent("send")).at(-1).text, "On my way");
  await fits("the chat");
  await shoot("chat");
  await back();
  await heading("My notes").waitFor();
  await tab.waitForTimeout(350);
  for (const [door, there] of [
    [/^Party stash/, "Silver bell clapper"],
    [/^Dice tray/, "Pick a die. Only you see the result."],
    [/^Games/, "START A GAME"],
  ]) {
    await button(/^At the table/).click();
    await button(door).click();
    await tab.getByText(there).first().waitFor();
    await fits(there);
    // Pause stays within reach on every one of them.
    assert.ok(await button("Pause").isVisible());
    await tab.waitForTimeout(350);
    await back();
    await heading("My notes").waitFor();
    await tab.waitForTimeout(350);
  }

  // ---- What others do meanwhile ---------------------------------------------

  // The phone sleeps as usual until its player says otherwise.
  await button(/^At the table/).click();
  const screenOn = tab.getByRole("switch", { name: /^Keep the screen on/ });
  await screenOn.scrollIntoViewIfNeeded();
  assert.equal(await screenOn.getAttribute("aria-checked"), "false");
  await screenOn.click();
  assert.equal(await screenOn.getAttribute("aria-checked"), "true");
  assert.equal(
    await tab.evaluate(() => localStorage.getItem("cf.keepScreenOn")),
    "1",
  );
  await fits("the table sheet");
  await shoot("keep-screen-on");
  assert.equal(await back(), "handled");
  await tab.waitForTimeout(350);

  // A game on top of a chat: nobody has seen what is said there.
  await button(/^At the table/).click();
  await button(/^Everyone/).click();
  await heading("Everyone").waitFor();
  // As taking up an invitation in the chat does.
  await tab.evaluate(() =>
    window.table.setState((s) => ({ gamesShow: s.gamesShow + 1 })),
  );
  await heading("Games").waitFor();
  await tab.evaluate(() => window.say("m5", 5, "player:p-lena", "Hello?"));
  const seen = async () => (await sent("seen")).some((c) => c.seq === 5);
  await tab.waitForTimeout(2500);
  assert.equal(await seen(), false, "seen under a game");
  await back();
  await eventually(() =>
    window.sent.some((c) => c.t === "seen" && c.seq === 5),
  );
  await tab.waitForTimeout(350);
  await back();
  // The games open twice, from a chat over them and from the table sheet:
  // there is one screen of them, and it still hears from the host.
  const boards = tab.locator("table-games");
  const toGames = async () => {
    await button(/^At the table/)
      .last()
      .click();
    await button(/^Games/).click();
    await tab.waitForTimeout(350);
  };
  await toGames();
  await button(/^At the table/)
    .last()
    .click();
  await button(/^Everyone/).click();
  await heading("Everyone").waitFor();
  await tab.evaluate(() =>
    window.table.setState((s) => ({ gamesShow: s.gamesShow + 1 })),
  );
  await heading("Games").waitFor();
  await toGames();
  assert.equal(await boards.count(), 1, "the games are open twice");
  await tab.evaluate(() => window.offer("Pairs"));
  await boards.getByText("Pairs").first().waitFor();
  await back();
  await heading("Everyone").waitFor();
  await tab.waitForTimeout(350);
  await back();
  assert.equal(await boards.count(), 0, "older games were left below");
  // The map being read stays, whatever the GM does to another one.
  await go("Map");
  const reading = (name) =>
    button(new RegExp("^" + name + "\\. Its places")).waitFor();
  await reading("Saltmere harbour");
  const picture = tab.locator(".phone-map img.leaflet-image-layer");
  const width = async () => Math.round((await picture.boundingBox()).width);
  const loads = () =>
    tab.evaluate(
      () => window.fetched.filter((path) => path.includes("harbour")).length,
    );
  await picture.waitFor();
  await tab.waitForTimeout(400);
  const whole = await width();
  await button("Zoom in").click();
  await tab.waitForTimeout(500);
  const zoomed = await width();
  assert.ok(zoomed > whole, "it zooms in");
  await tab.evaluate(() => window.addMap("cellar", "The cellar"));
  await tab.waitForTimeout(400);
  await reading("Saltmere harbour");
  assert.equal(await width(), zoomed, "another map undid the zoom");
  // Its own fog may have changed, and a page taken back may have been on it:
  // the picture goes at once, and is asked for again.
  let asked = await loads();
  await tab.evaluate(() => window.edit("saltmere", { tags: ["Coast"] }));
  await eventually(
    (n) => window.fetched.filter((p) => p.includes("harbour")).length > n,
    asked,
  );
  await picture.waitFor();
  asked = await loads();
  await tab.evaluate(() => window.takeBack("inn"));
  await eventually(
    (n) => window.fetched.filter((p) => p.includes("harbour")).length > n,
    asked,
  );
  await picture.waitFor();
  await tab.evaluate(() => window.drop());
  await lost.waitFor();
  await tab.evaluate(() => window.back());
  await lost.waitFor({ state: "detached" });
  await reading("Saltmere harbour");
  await go("Home");
  await go("Map");
  await reading("The cellar");
  // Back on a page belongs to that page, not to the board under it.
  await tab.evaluate(() => window.pinBoard());
  await button(/^At the table/).click();
  await button(/^Theories/).click();
  await button("Board").click();
  await button(/^Location: The Drowned Bell/).click();
  const card = tab.getByRole("toolbar", { name: /The Drowned Bell/ });
  await card.getByRole("button", { name: /^Open/ }).click();
  await heading("The Drowned Bell").waitFor();
  await tab.waitForTimeout(350);
  await back();
  await card.waitFor();
  await tab.waitForTimeout(350);
  await back();
  await card.waitFor({ state: "detached" });
  await back();
  // Leaving says why it can't, and works once the change is saved.
  await go("Character");
  await tab.evaluate(() => (window.failure = "The host did not answer."));
  await button("Lose 1 hit point").click();
  await tab.getByText(/^Your last change isn’t saved\. The host/).waitFor();
  await button(/^At the table/).click();
  await button("Leave table").click();
  await unsettled.waitFor();
  await tab.evaluate(() => (window.failure = null));
  await button("Try again").click();
  await unsettled.waitFor({ state: "detached" });

  // ---- Safety and the connection -------------------------------------------

  const safety = (pause) =>
    tab.evaluate(
      (p) =>
        window.frame({
          safety: {
            pauseEnabled: true,
            pause: p,
            canPause: 5,
            listed: true,
            lines: ["Harm to animals"],
            veils: [],
          },
        }),
      pause,
    );
  await button("Pause").click();
  await tab.getByText("Pause the game for everyone?").waitFor();
  await shoot("pause");
  assert.equal((await sent("safetyPause")).length, 0);
  await button("Pause for everyone").click();
  await eventually(() => window.sent.some((c) => c.t === "safetyPause"));
  await safety({ id: "p1" });
  await button("Keep reading").waitFor();
  await shoot("paused");
  assert.equal(await back(), "handled");
  await button("Keep reading").waitFor({ state: "detached" });
  await tab
    .locator(".phone-notice")
    .getByText("The table is paused.")
    .waitFor();
  await safety(null);
  await tab
    .locator(".phone-notice")
    .getByText(/resumed the game/)
    .waitFor();

  // ---- Rolls the GM asks for ----------------------------------------------

  const ask = (rolls) => tab.evaluate((r) => window.frame({ rolls: r }), rolls);
  const wanted = {
    request: "r1",
    target: "t1",
    initiative: true,
    label: "Initiative",
    name: "Bram Ashdown",
    dice: "d20",
    sees: "player",
    modifier: 2,
    answered: false,
    fixed: false,
    result: null,
  };
  const rollCard = tab.locator("table-rolls .cfr-card");
  const nav = tab.getByRole("navigation", { name: "Main" });
  const bottom = async (node) => {
    const box = await node.boundingBox();
    return Math.round(box.y + box.height);
  };
  await ask({ mine: [wanted], shared: [] });
  await tab.getByText(/^Roll initiative for Bram Ashdown · d20/).waitFor();
  // A tap that was on its way to a tab does not answer.
  assert.equal(
    await rollCard.evaluate((n) => getComputedStyle(n).pointerEvents),
    "none",
  );
  await eventually(
    (n) => getComputedStyle(n).pointerEvents === "auto",
    await rollCard.elementHandle(),
  );
  await fits("a roll request");
  await shoot("roll");
  assert.ok((await bottom(nav)) <= (await rollCard.boundingBox()).y + 1);
  assert.ok((await bottom(rollCard)) <= phone.height);
  for (const name of ["Home", "Map", "Notes", "Character"]) {
    await go(name);
    assert.ok(await rollCard.isVisible(), `no card on ${name}`);
    assert.ok((await bottom(nav)) <= (await rollCard.boundingBox()).y + 1);
  }
  // Writing something else, the keyboard's room is not shared with it.
  const rollsBar = tab.locator(".phone-rolls");
  await go("Known");
  await tab.getByLabel("Search everything shared").focus();
  await keyboard(true);
  assert.equal((await rollsBar.boundingBox()).height, 0);
  await keyboard(false);
  // Typing the total, the card is on top of the keyboard, once.
  await button("Type my total").click();
  await keyboard(true);
  const total = rollCard.getByRole("textbox").first();
  assert.ok(await total.evaluate((n) => n === document.activeElement));
  assert.ok((await bottom(total)) <= 500, "the keyboard covers the field");
  assert.ok((await rollCard.boundingBox()).y > 100, "the card was moved twice");
  await shoot("roll-typing");
  await total.fill("17");
  await button("Send").click();
  await eventually(() => window.sent.some((c) => c.t === "rollAnswer"));
  const [answer] = await sent("rollAnswer");
  assert.deepEqual(answer.reply, { how: "typed", total: 17, after: 0 });
  await keyboard(false);
  // The same card over a page that lies on the tabs.
  await tab.evaluate(() => window.show("bell"));
  await button("Look").click();
  await heading("The Drowned Bell").waitFor();
  assert.ok(await rollCard.isVisible());
  await ask({ mine: [], shared: [] });
  await rollCard.waitFor({ state: "hidden" });
  assert.equal((await rollsBar.boundingBox()).height, 0);
  // With more than fits, putting them away is still there to press.
  await ask({
    mine: [1, 2, 3].map((n) => ({ ...wanted, target: "many" + n })),
    shared: [],
  });
  await tab.waitForTimeout(600);
  assert.ok((await bottom(button("Not now"))) <= (await bottom(rollCard)));
  await shoot("roll-many");
  // Typing for one further down, its field is not behind that button.
  await rollCard.getByRole("button", { name: "Type my total" }).nth(1).click();
  await keyboard(true);
  const second = rollCard.getByRole("textbox", { name: /Your total/ });
  assert.ok(await second.evaluate((n) => n === document.activeElement));
  await shoot("roll-many-typing");
  assert.ok(
    (await bottom(second)) <= (await button("Not now").boundingBox()).y,
    "the field is behind Not now",
  );
  await keyboard(false);
  // A phone's keyboard makes only the visible part smaller, and then the
  // browser does not scroll to the field by itself.
  const overlaid = async (up) => {
    await tab.evaluate((height) => {
      const view = window.visualViewport;
      if (height)
        Object.defineProperty(view, "height", {
          configurable: true,
          value: height,
        });
      else delete view.height;
      view.dispatchEvent(new window.Event("resize"));
    }, up && 500);
    await tab.waitForTimeout(300);
  };
  const inReach = async (node, what) => {
    const box = await node.boundingBox();
    const top = (await rollCard.boundingBox()).y;
    const end = (await button("Not now").boundingBox()).y;
    assert.ok(box.y >= top && box.y + box.height <= end + 1, what);
  };
  const many = (count) =>
    ask({
      mine: [1, 2, 3]
        .slice(0, count)
        .map((n) => ({ ...wanted, target: "many" + n })),
      shared: [],
    });
  await button("Back").click();
  await many(2);
  await rollCard.getByRole("button", { name: "Type my total" }).nth(1).click();
  await overlaid(true);
  await shoot("roll-many-overlaid");
  assert.ok(await second.evaluate((n) => n === document.activeElement));
  await inReach(second, "the keyboard hides the second total");
  await inReach(button("Send"), "the keyboard hides Send");
  await many(3);
  // From one field to another, with the keyboard up all the time.
  const third = rollCard.getByRole("textbox", { name: "Modifier" }).last();
  await third.evaluate((n) => n.focus({ preventScroll: true }));
  await tab.waitForTimeout(100);
  await inReach(third, "the next field stays hidden");
  // The modifier of the first one: its buttons are not cut off.
  await rollCard.evaluate((n) => (n.scrollTop = 0));
  const first = rollCard.getByRole("textbox", { name: "Modifier" }).first();
  await overlaid(false);
  await first.evaluate((n) => n.focus({ preventScroll: true }));
  await overlaid(true);
  await shoot("roll-many-modifier");
  await inReach(first, "the keyboard hides the modifier");
  for (const name of ["Roll for me", "Type my total"])
    await inReach(
      rollCard.getByRole("button", { name }).first(),
      `the keyboard hides ${name}`,
    );
  // Nor when it only just fits, whatever the keyboard leaves.
  const cut = await rollCard.evaluate(async (card) => {
    const view = window.visualViewport;
    const settle = () =>
      new Promise((done) =>
        window.requestAnimationFrame(() => window.setTimeout(done, 20)),
      );
    const request = document.activeElement.closest(".cfr-item");
    const foot = card.querySelector(".cfr-foot");
    const wrong = [];
    let snug = 0;
    for (let height = 470; height <= 580; height += 2) {
      Object.defineProperty(view, "height", {
        configurable: true,
        value: height,
      });
      view.dispatchEvent(new window.Event("resize"));
      await settle();
      view.dispatchEvent(new window.Event("resize"));
      await settle();
      const { top, bottom } = request.getBoundingClientRect();
      const start = card.getBoundingClientRect().top;
      const end = foot.getBoundingClientRect().top;
      const spare = end - start - (bottom - top);
      if (spare >= 0 && spare < 10) snug += 1;
      if (bottom > end + 1 || (spare >= 0 && top < start - 1))
        wrong.push({ height, spare, top: top - start, bottom: bottom - end });
    }
    return { wrong, snug };
  });
  assert.deepEqual(cut.wrong, [], "a request that fits is cut off");
  assert.ok(cut.snug > 0, "no height at which it only just fits was tried");
  await overlaid(false);
  // With one answered already, the total of the other and its buttons.
  const had = { ...wanted, target: "had" };
  const open = { ...wanted, target: "open" };
  await ask({ mine: [had, open], shared: [] });
  const result = { total: 16, typed: false, rolls: [14], modifier: 2 };
  await ask({
    mine: [{ ...had, answered: true, fixed: true, result }, open],
    shared: [],
  });
  await rollCard.evaluate((n) => (n.scrollTop = 0));
  await button("Type my total").click();
  await overlaid(true);
  await shoot("roll-answered-and-open");
  await inReach(second, "the keyboard hides the total of the open one");
  await inReach(button("Send"), "Send is behind Not now");
  await inReach(button("Back"), "Back is behind Not now");
  await overlaid(false);
  await many(3);
  await button("Not now").click();
  await button("3 rolls waiting").waitFor();
  await fits("rolls put away");
  await ask({ mine: [], shared: [] });
  // A pause comes first: a new card waits until the game goes on.
  await safety({ id: "p2" });
  await button("Keep reading").click();
  const secret = {
    ...wanted,
    request: "r2",
    target: "t2",
    initiative: false,
    label: "Insight",
    sees: "hidden",
  };
  await ask({ mine: [secret], shared: [] });
  await tab.waitForTimeout(300);
  assert.ok(!(await rollCard.isVisible()), "a card came up in the pause");
  await safety(null);
  await tab.getByText(/^Insight for Bram Ashdown · d20/).waitFor();
  // Hidden from the player: no typing, one press, and no number.
  await rollCard.getByText("Only the GM sees the result.").waitFor();
  assert.equal(await button("Type my total").count(), 0);
  await tab.waitForTimeout(600);
  await button("Roll for me").click();
  await eventually(
    () => window.sent.filter((c) => c.t === "rollAnswer").length === 2,
  );
  const hiddenAnswer = (await sent("rollAnswer"))[1];
  await tab.evaluate((r) => window.frame(r), {
    rollAcks: [{ submission: hiddenAnswer.submission }],
    rolls: { mine: [{ ...secret, answered: true, fixed: true }], shared: [] },
  });
  await rollCard.getByText("Sent to the GM.").waitFor();
  await fits("a hidden roll");
  await shoot("roll-hidden");
  await ask({ mine: [], shared: [] });
  await rollCard.waitFor({ state: "hidden" });
  await tab.waitForTimeout(350);
  await back();
  await go("Home");

  // The fight is over, or its turn would greet whoever sits down again.
  await tab.evaluate(() => window.edit("fight", { status: "done" }));
  await tab.evaluate(() => window.drop());
  await tab
    .locator(".phone-notice")
    .getByText(/^Lost the GM/)
    .waitFor();

  // ---- Leaving ------------------------------------------------------------

  await button(/^At the table/).click();
  await button("Leave table").click();
  await heading("Find your table").waitFor();
  assert.equal(
    await tab.evaluate(() => getComputedStyle(document.body).overflow),
    "visible",
  );

  // ---- Coming back --------------------------------------------------------

  // Another evening: the GM's table has a new id. It was asked for its code
  // before, so a tap is enough. A campaign this phone hasn't sat at asks.
  const lastAsked = () => tab.evaluate(() => window.asked.at(-1));
  await tab.evaluate(() => {
    window.needsCode = null;
    const [table] = window.rooms;
    window.rooms = [
      { ...table, id: "r2" },
      {
        ...table,
        id: "r3",
        name: "Salt and Silver",
        addresses: ["192.168.1.23:51234"],
      },
      {
        ...table,
        id: "r4",
        name: "The Glass Road",
        addresses: ["192.168.1.24:51234"],
      },
    ];
  });
  await button(/Salt and Silver/).waitFor();
  await button(/The Ashen Reach/).click();
  await heading("The party").waitFor();
  assert.equal((await lastAsked()).code, undefined);
  const leaveTable = async () => {
    await button(/^At the table/).click();
    await button("Leave table").click();
    await heading("Find your table").waitFor();
  };
  await leaveTable();
  await button(/Salt and Silver/).click();
  await heading("Join Salt and Silver").waitFor();
  await opensOn("Code from the GM");
  assert.equal(await tab.getByLabel("Your name").inputValue(), "Priya");
  await button("Skip the code and sit down").click();
  await heading("The party").waitFor();
  assert.equal((await lastAsked()).code, undefined);
  await leaveTable();
  // Skipped counts as asked.
  await button(/Salt and Silver/).click();
  await heading("The party").waitFor();
  assert.equal(await tab.getByLabel("Code from the GM").count(), 0);
  const refused = tab.getByText(/^The table didn’t take that code/);
  assert.equal(await refused.count(), 0, "nobody gave a code");
  await leaveTable();
  // A table that lets anyone in seats them with a wrong code too. They hear
  // of it, and the phone asks again.
  await tab.evaluate(() => {
    window.rightCode = "417205";
  });
  await button(/The Glass Road/).click();
  await tab.getByLabel("Code from the GM").fill("417250");
  await button("Sit down").click();
  await refused.waitFor();
  await fits("the table after a wrong code");
  await shoot("wrong-code");
  await button("Join again").click();
  await heading("Find your table").waitFor();
  await button(/The Glass Road/).click();
  await opensOn("Code from the GM");
  await tab.getByLabel("Code from the GM").fill("417250");
  await button("Sit down").click();
  await refused.waitFor();
  // Put away, it is still a table to ask for the code of.
  await button("Hide this alert").click();
  await refused.waitFor({ state: "detached" });
  await leaveTable();
  await button(/The Glass Road/).click();
  await tab.getByLabel("Code from the GM").fill("417205");
  await button("Sit down").click();
  await heading("The party").waitFor();
  assert.equal(await refused.count(), 0, "that was the right code");
  await leaveTable();
  // Without the code this time, and without a word about it.
  await button(/The Glass Road/).click();
  await heading("The party").waitFor();
  assert.equal((await lastAsked()).code, undefined);
  assert.equal(await refused.count(), 0, "a tap gives no code");
  await leaveTable();

  // ---- The GM's app was restarted -----------------------------------------

  // Its owner is a GM elsewhere, and an older host says so to the phone too.
  // It stays the player's, on the screen that was open.
  await button(/The Ashen Reach/).click();
  await heading("The party").waitFor();
  await go("Character");
  await tab.locator(".phone").evaluate((el) => (el.dataset.same = "yes"));
  await tab.evaluate(() => {
    window.rejoin = { gm: true };
    window.lose();
  });
  await eventually(() => {
    const { session, connection } = window.table.getState();
    return session?.info.run === "two" && connection === "connected";
  });
  const seat = () => tab.evaluate(() => window.table.getState().session);
  assert.equal((await seat()).gm, false);
  assert.equal(await tab.locator('.phone[data-same="yes"]').count(), 1);
  // Its pairing is gone: back to the start, which says why.
  await tab.evaluate(() => {
    window.host = { run: "three", table: "ashen" };
    window.rejoin = { refused: "the GM removed this device from its player" };
    window.lose();
  });
  await heading("Find your table").waitFor();
  await tab.getByText(/the GM removed this device from its player/).waitFor();
  await button("Type the GM’s address").click();
  const typed = tab.getByLabel("The GM’s address");
  assert.equal(await typed.inputValue(), "192.168.1.20:51234");
  assert.equal(await back(), "handled");

  // ---- Held sideways -------------------------------------------------------

  await sideways();

  // ---- Tablets keep the shared player view --------------------------------

  const tablet = await app({ width: 820, height: 1180 }, "?seated");
  await tablet.getByLabel("Search everything shared").waitFor();
  assert.equal(await tablet.locator(".phone").count(), 0);
  await tablet.locator("table-presence").waitFor({ state: "attached" });
  assert.equal(await tablet.locator(".mobile-safe-area").count(), 1);

  assert.deepEqual(failures, []);
  console.log("The phone app passed, and a tablet keeps the player view.");
} finally {
  await browser.close();
}
