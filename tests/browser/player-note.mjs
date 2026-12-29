/* global console, document, sessionStorage, window */
// Writing a note at the table: on the phone app's own screen, in the player
// view that tablets and the desktop app share, and on the page the host serves
// to phones. node tests/browser/player-note.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { launchBrowser, mount } from "./harness.mjs";

const file = (name) =>
  readFileSync(new URL("../../" + name, import.meta.url), "utf8");

/** One player's note, kept the way the host keeps it. */
function host() {
  const frames = [];
  const waiting = [];
  let note;
  let reads = 0;
  function send(frame) {
    if (waiting.length) waiting.shift()(frame);
    else frames.push(frame);
  }
  // What `join` in storage/frontmatter.rs writes and `split` reads back, with
  // a version of the content as `player_version` in table/share.rs makes it.
  function store({ name, body, shared }) {
    const text = body.replace(/^(?:\r?\n)+/, "").replace(/\n$/, "");
    note = {
      id: "clues",
      type: "note",
      author: "tam",
      tags: [],
      links: [],
      name: name.trim() || note.name,
      shared,
      body: "\n" + text + (text && "\n"),
    };
    note.version = createHash("sha256")
      .update(JSON.stringify([note.name, shared, note.body.trim()]))
      .digest("hex");
  }
  function announce(reset = false) {
    const { body: _body, ...summary } = note;
    const versions = { [note.id]: note.version };
    const delta = { reset, removed: [], upserts: [summary], versions };
    delta.scheme = 1;
    send({ version: 1, gm: false, spotlightSeq: 0, delta });
  }
  store({ name: "Clues", body: "", shared: false });
  announce(true);
  return {
    next: () =>
      frames.length
        ? frames.shift()
        : new Promise((resolve) => waiting.push(resolve)),
    read() {
      reads++;
      return note;
    },
    save(input) {
      assert.equal(input.baseVersion, note.version);
      store(input);
      // Everyone hears of the change, its author too.
      setTimeout(announce, 60);
      return { ...note, body: input.body };
    },
    /** The GM changes the note in their own window. */
    edit(body) {
      store({ ...note, body });
      announce();
    },
    body: () => note.body,
    reads: () => reads,
  };
}

const browser = await launchBrowser();
const failures = [];

const PHONE = { width: 375, height: 740 };

async function app(table, viewport) {
  const tab = await browser.newPage({ viewport });
  await tab.exposeFunction("hostNext", table.next);
  await tab.exposeFunction("hostRead", table.read);
  await tab.exposeFunction("hostSave", table.save);
  await mount(tab, "tests/browser/player-note-fixture.jsx", {
    "@/lib/table-games.css?url": 'export default ""',
    "@/lib/table-rolls.css?url": 'export default ""',
    "@/lib/table-safety.css?url": 'export default ""',
    "@/lib/platform": `export * from "@/lib/../lib/platform";
      export const isMobile = true;`,
  });
  return tab;
}

async function webPage(table, viewport) {
  const tab = await browser.newPage({ viewport });
  await tab.exposeFunction("hostNext", table.next);
  await tab.addInitScript(() => {
    sessionStorage.setItem("cf.token", "seat");
    sessionStorage.setItem("cf.name", "Tam");
    sessionStorage.setItem("cf.playerId", "tam");
  });
  await tab.route("**/*", (route) => {
    const { pathname } = new URL(route.request().url());
    const send = (contentType, body) => route.fulfill({ contentType, body });
    if (pathname === "/")
      return send("text/html", file("src-tauri/web/player.html"));
    if (/^\/(marked\.umd|nacl-fast\.min|purify\.min)\.js$/.test(pathname))
      return send("text/javascript", file("src-tauri/web" + pathname));
    if (/^\/(read-marks|text-search)\.js$/.test(pathname))
      return send("text/javascript", file("src/lib" + pathname));
    if (pathname === "/real-live.js")
      return send("text/javascript", file("src/lib/table-live.js"));
    if (pathname === "/table-live.js")
      return send(
        "text/javascript",
        `export * from "/real-live.js";
         export const tableSocket = () => ({ close() {}, next: window.hostNext });`,
      );
    if (pathname === "/api/table")
      return route.fulfill({
        json: { name: "The Salt Road", liveProtocol: "table.ws.v1" },
      });
    if (pathname === "/api/live/ticket")
      return route.fulfill({ json: { ticket: "t" } });
    if (pathname === "/api/elements/clues")
      return route.fulfill({ json: table.read() });
    if (pathname === "/api/notes/clues")
      return route.fulfill({
        json: table.save(route.request().postDataJSON()),
      });
    return route.abort();
  });
  return tab;
}

/** The text with a bar where the caret is. */
const typed = (field) =>
  field.evaluate(
    (f) =>
      f.value.slice(0, f.selectionStart) + "|" + f.value.slice(f.selectionEnd),
  );

async function until(check, what) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail("Timed out: " + what);
}

async function walk({ where, open, size, tab: area, back }) {
  const table = host();
  const tab = await open(table, size);
  tab.setDefaultTimeout(10000);
  tab.on("pageerror", (error) => failures.push(where + ": " + error.message));
  await tab.goto("http://127.0.0.1/");
  const openNote = () =>
    tab.getByRole("button", { name: /Clues/ }).first().click();
  const body = tab.getByLabel("Note", { exact: true });
  const title = tab.getByLabel("Title", { exact: true });
  /** Does it, and waits until the copy that the host saved has come back. */
  async function andPause(act) {
    const before = table.reads();
    await act();
    await until(() => table.reads() > before, where + " reads the saved note");
    await tab.evaluate(
      () => new Promise((resolve) => window.setTimeout(resolve, 100)),
    );
  }
  const expect = async (field, text, step) =>
    assert.equal(await typed(field), text, `${where}: ${step}`);

  if (area) await tab.getByRole("button", { name: area }).click();
  await openNote();
  await body.click();
  await expect(body, "|", "a new note is empty");
  await andPause(() => tab.keyboard.type("abc"));
  await expect(body, "abc|", "a pause leaves the text and the caret");
  await andPause(() => tab.keyboard.type("def"));
  await expect(body, "abcdef|", "the next words go on the same line");
  assert.equal(table.body(), "\nabcdef\n");

  await andPause(() => tab.keyboard.press("Enter"));
  await expect(body, "abcdef\n|", "a new line stays");
  await andPause(() => tab.keyboard.type("ghi"));
  await expect(body, "abcdef\nghi|", "and is written on");
  assert.equal(table.body(), "\nabcdef\nghi\n");

  for (let i = 0; i < 3; i++) await tab.keyboard.press("ArrowLeft");
  for (const text of ["1", "2", "3"])
    await andPause(() => tab.keyboard.type(text));
  await expect(body, "abcdef\n123|ghi", "the caret stays inside the text");
  assert.equal(table.body(), "\nabcdef\n123ghi\n");

  await title.click();
  await tab.keyboard.press("End");
  await andPause(() => tab.keyboard.type(" and"));
  await andPause(() => tab.keyboard.type(" "));
  await expect(title, "Clues and |", "a space at the end of the title stays");
  await andPause(() => tab.keyboard.type("leads"));
  await expect(title, "Clues and leads|", "and the next word follows it");
  assert.equal(table.body(), "\nabcdef\n123ghi\n");

  await andPause(() => table.edit("From the GM.\n\nTwo parts."));
  assert.equal(await body.inputValue(), "From the GM.\n\nTwo parts.");

  // Opened again, it starts and ends with the player's own words.
  await tab.getByRole("button", { name: back }).first().click();
  await body.waitFor({ state: "hidden" });
  await openNote();
  await body.waitFor();
  assert.equal(await body.inputValue(), "From the GM.\n\nTwo parts.");
  await tab.close();
}

try {
  const surfaces = [
    {
      where: "phone",
      open: app,
      size: PHONE,
      tab: "Notes",
      back: "Back to my notes",
    },
    {
      where: "tablet",
      open: app,
      size: { width: 800, height: 1100 },
      back: /My notes/,
    },
    { where: "phone page", open: webPage, size: PHONE, back: "‹ Back" },
  ];
  // Side by side: each walk has its own page and its own host.
  const results = await Promise.allSettled(surfaces.map(walk));
  const errors = results.flatMap((r) => (r.reason ? [r.reason] : []));
  results.forEach(({ reason }, i) => {
    if (reason) console.error(surfaces[i].where + ":", reason.stack, "\n");
  });
  assert.deepEqual(failures, []);
  assert.equal(errors.length, 0);
  console.log("Notes kept their text on a phone, a tablet and the phone page.");
} finally {
  await browser.close();
}
