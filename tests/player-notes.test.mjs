import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { act } from "react";

import { loadModule } from "./load-module.mjs";
import { find, mount } from "./react-probe.mjs";

const { PlayerNoteEditor } = await loadModule(
  "/src/features/player/PlayerNoteEditor.tsx",
);

const page = readFileSync(
  new URL("../src-tauri/web/player.html", import.meta.url),
  "utf8",
);
function between(start, end) {
  const from = page.indexOf(start);
  const to = page.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `Cannot locate phone reader at ${start}`);
  return page.slice(from, to);
}

function note(id, body = "original", version = id + "0") {
  return { id, type: "note", author: "Ari", name: id, body, version };
}

// Run the standalone page's actual note queue and navigation with delayed
// requests. Stub only the DOM and unrelated parts of the character reader.
function phone() {
  const calls = [];
  const state = { token: "initial", name: "Ari", openId: null };
  const script = [
    between("var activeNote = null;", "function buildNoteEditor(note)"),
    between("function paintNoteState(note)", "// A new note:"),
    between("var readGeneration = 0;", "function escapeHtml(s)"),
  ].join("\n");
  const browser = runInNewContext(
    `${script}
    function leave() { resetNoteDrafts(); state.token = state.openId = null; }
    function renderElement(el) { if (ownsNote(el)) renderNote(el); }
    function byId(id) { return id ? { type: "note" } : null; }
    function clearReader() { releaseActiveNote(); state.openId = null; }
    ({
      identify: updateNoteIdentity,
      open(el) { state.openId = el.id; renderElement(el); },
      back() { releaseActiveNote(); state.openId = null; },
      edit(fields) { Object.assign(activeNote, fields); scheduleNote(activeNote); },
      current() { return activeNote; },
      draft(id) { return noteDrafts.get(id); },
      refresh() { openElement(state.openId, true); },
      save(keepalive) { flushNote(activeNote, keepalive); },
      remove() { deleteNote(activeNote); },
      retry() { activeNote.node.status.retry(); },
      leave: leaveAfterNotes,
      disconnect: leave,
    })`,
    {
      state,
      draft: null,
      AbortSignal,
      api(path, options) {
        return new Promise((resolve, reject) =>
          calls.push({
            path,
            method: options.method,
            body: options.body && JSON.parse(options.body),
            answer(status, value) {
              resolve({
                status,
                ok: status < 400,
                json: () => Promise.resolve(value),
              });
            },
            reject,
          }),
        );
      },
      json(path) {
        return new Promise((resolve) =>
          calls.push({ method: "GET", path, resolve }),
        );
      },
      setTimeout() {},
      clearTimeout() {},
      SAVE_DELAY_MS: 400,
      $: () => ({ querySelector() {} }),
      document: { createTextNode() {} },
      window: { confirm: () => false },
      button: (_cls, _label, retry) => retry,
      buildNoteEditor() {
        return {
          status: {
            classList: { toggle() {} },
            appendChild(action) {
              if (action) this.retry = action;
            },
          },
          querySelector() {
            return this.status;
          },
          querySelectorAll() {
            return [];
          },
        };
      },
      closeNoteForm() {},
      paintNoteFields() {},
      closeGames() {},
      closeStash() {},
      closeTheories() {},
      offerPin() {},
      theoriesOpen: false,
    },
  );
  return { browser, calls, state };
}

test("pairing a guest keeps debounced edits and edits queued behind a pending save", async () => {
  const { browser, calls } = phone();
  browser.open(note("a"));
  browser.edit({ body: "first" });
  browser.save();
  browser.edit({ body: "second" });
  browser.open(note("b"));
  browser.edit({ body: "waiting" });
  browser.identify("player-1", "Ari");
  assert.equal(browser.current().body, "waiting");
  browser.save();
  assert.equal(calls[1].body.body, "waiting");
  assert.equal(calls[1].body.baseVersion, "b0");
  calls[0].answer(200, { version: "a1" });
  await setImmediate();
  assert.equal(calls[2].body.body, "second");
  assert.equal(calls[2].body.baseVersion, "a1");
  calls[1].answer(200, { version: "b1" });
  calls[2].answer(200, { version: "a2" });
  await setImmediate();
  assert.equal(browser.draft("a"), undefined);
  assert.equal(browser.current().version, "b1");
});

test("renaming a paired player retains only owned drafts and replacing the seat clears them", async () => {
  const { browser, calls, state } = phone();
  browser.identify("one", "Ari");
  browser.open(note("legacy"));
  browser.edit({ body: "name-based" });
  browser.open({ ...note("a"), author: "one" });
  browser.edit({ body: "by id" });
  browser.identify("one", "Renamed");
  assert.equal(browser.draft("legacy"), undefined);
  assert.equal(browser.current().body, "by id");
  browser.save();
  browser.edit({ body: "private" });
  browser.identify("two", "Renamed");
  assert.equal(browser.current(), null);
  assert.equal(state.openId, null);
  assert.equal(browser.draft("a"), undefined);
  calls[0].answer(200, { version: "a1" });
  calls[1].answer(200, { version: "a1" });
  await setImmediate();
  assert.equal(calls.length, 2);
});

test("an edit queued behind an earlier note save survives Back and opening a second note", async () => {
  const { browser, calls } = phone();
  browser.open(note("a"));
  browser.edit({ body: "first" });
  browser.save();
  browser.edit({ body: "second", name: "Camp", shared: true });
  browser.back();
  browser.open(note("b"));
  browser.edit({ body: "other" });
  browser.save();
  assert.equal(calls.length, 2);
  calls[0].answer(200, { version: "a1" });
  await setImmediate();
  assert.equal(calls[2].path, "/api/notes/a");
  assert.deepEqual(calls[2].body, {
    name: "Camp",
    body: "second",
    shared: true,
    baseVersion: "a1",
  });
  calls[1].answer(200, { version: "b1" });
  calls[2].answer(200, { version: "a2" });
  await setImmediate();
  assert.equal(browser.draft("a"), undefined);
  assert.equal(browser.current().body, "other");
  assert.equal(browser.current().version, "b1");
});

test("a failed save retains the latest draft and its base until explicit Retry", async () => {
  const { browser, calls, state } = phone();
  browser.open(note("a"));
  browser.edit({ body: "first" });
  browser.save();
  browser.edit({ body: "keep me" });
  browser.open(note("b"));
  calls[0].reject(new Error("Failed to fetch"));
  await setImmediate();
  await browser.leave();
  assert.equal(state.token, "initial");
  browser.open(note("a", "GM revision", "a1"));
  assert.equal(browser.current().body, "keep me");
  assert.equal(browser.current().failed, true);
  assert.equal(calls.length, 1);
  browser.retry();
  assert.equal(calls[1].body.baseVersion, "a0");
  calls[1].answer(409);
  await setImmediate();
  calls[2].resolve(note("a", "GM revision", "a1"));
  await setImmediate();
  assert.equal(browser.current().conflict, "a1");
  browser.back();
  browser.open(note("a", "GM revision", "a1"));
  assert.equal(calls.length, 3);
  browser.retry();
  assert.equal(calls[3].body.baseVersion, "a1");
  assert.equal(calls[3].body.body, "keep me");
  calls[3].answer(200, { version: "a2" });
  await setImmediate();
  assert.equal(browser.current().failed, false);
});

test("a new edit or hiding the tab retries transient errors but never confirms a conflict", async () => {
  const { browser, calls } = phone();
  browser.open(note("a"));
  browser.edit({ body: "first" });
  browser.save();
  calls[0].reject(new Error("Failed to fetch"));
  await setImmediate();
  browser.edit({ body: "second" });
  browser.save();
  assert.equal(calls[1].body.body, "second");
  assert.equal(calls[1].body.baseVersion, "a0");
  calls[1].reject(new Error("Failed to fetch"));
  await setImmediate();
  browser.save(true);
  assert.equal(calls[2].body.baseVersion, "a0");
  calls[2].answer(409);
  await setImmediate();
  calls[3].resolve(note("a", "GM revision", "a1"));
  await setImmediate();
  browser.edit({ body: "third" });
  browser.save();
  browser.save(true);
  assert.equal(calls.length, 4);
  browser.retry();
  assert.equal(calls[4].body.baseVersion, "a1");
  assert.equal(calls[4].body.body, "third");
  calls[4].answer(200, { version: "a2" });
  await setImmediate();
  assert.equal(browser.current().failed, false);
});

test("a stale refresh cannot replace an acknowledged note with the previous body", async () => {
  const { browser, calls } = phone();
  browser.open(note("a"));
  browser.edit({ body: "updated" });
  browser.save();
  browser.refresh();
  calls[0].answer(200, { version: "a1" });
  await setImmediate();
  calls[1].resolve(note("a"));
  await setImmediate();
  assert.equal(browser.current().body, "updated");
  assert.equal(calls[2].method, "GET");
  calls[2].resolve(note("a", "updated", "a1"));
  await setImmediate();
  assert.equal(browser.current().version, "a1");
});

test("Leave waits for queued writes and recognises an already committed edit", async () => {
  const { browser, calls, state } = phone();
  browser.open(note("a"));
  browser.edit({ body: "first" });
  const leaving = browser.leave();
  browser.edit({ body: "second" });
  calls[0].answer(200, { version: "a1" });
  await setImmediate();
  assert.equal(state.token, "initial");
  assert.equal(calls[1].body.body, "second");
  calls[1].answer(409);
  await setImmediate();
  // Storage includes the separator after the YAML and the final newline.
  calls[2].resolve(note("a", "\nsecond\n", "a2"));
  await leaving;
  assert.equal(state.token, null);
  assert.equal(browser.draft("a"), undefined);
});

test("late saves and deletes cannot affect the same note ID after a forced disconnect", async () => {
  const { browser, calls, state } = phone();
  browser.open(note("a"));
  browser.edit({ body: "first" });
  browser.save();
  browser.edit({ body: "second" });
  browser.open(note("b"));
  browser.remove();
  const leaving = browser.leave();
  browser.disconnect();
  state.token = "new";
  browser.open(note("a", "different campaign", "v2"));
  calls[0].answer(200, { version: "a1" });
  calls[1].reject(new Error("Failed to fetch"));
  await leaving;
  assert.equal(calls.length, 2);
  assert.equal(state.token, "new");
  assert.equal(browser.current().body, "different campaign");
  assert.equal(browser.current().version, "v2");
  assert.equal(browser.current().failed, undefined);
});

// The body as storage/frontmatter.rs writes it to the file and reads it back.
function stored(body) {
  const text = body.replace(/^(?:\r?\n)+/, "").replace(/\n$/, "");
  return "\n" + text + (text && "\n");
}

test("the phone page keeps the text as typed when its own save comes back", async () => {
  const { browser, calls } = phone();
  let saves = 0;
  // Types, lets the save finish and paints the copy that the host has now.
  async function pause(fields) {
    browser.edit(fields);
    browser.save();
    const { name, body } = calls.at(-1).body;
    const saved = note("a", stored(body), "a" + ++saves);
    calls.at(-1).answer(200, { version: saved.version });
    await setImmediate();
    browser.open({ ...saved, name: name.trim() });
    return saved.body;
  }
  browser.open(note("a", "\n"));
  assert.equal(browser.current().body, "");
  assert.equal(await pause({ body: "abc" }), "\nabc\n");
  assert.equal(browser.current().body, "abc");
  // A line break or a space that the player has just typed is theirs.
  assert.equal(await pause({ body: "abc\n" }), "\nabc\n\n");
  assert.equal(browser.current().body, "abc\n");
  await pause({ name: "Clues " });
  assert.equal(browser.current().name, "Clues ");
  // Opened again it reads the same, and saving it adds no lines.
  browser.back();
  browser.open(note("a", "\nabc\n\n", "a3"));
  assert.equal(browser.current().body, "abc\n");
  assert.equal(await pause({ shared: true }), "\nabc\n\n");
  browser.open(note("a", "\nFrom the GM\n", "gm"));
  assert.equal(browser.current().body, "From the GM");
});

test("the player app keeps the text as typed when its own save comes back", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let host = { ...note("a", "\n"), name: "Clues", shared: false };
  let saves = 0;
  let view;
  const render = await mount(t, ({ element = host }) => {
    view = PlayerNoteEditor({
      element,
      async onSave(input) {
        assert.equal(input.baseVersion, host.version);
        const { name, body, shared } = input;
        host = { ...host, name: name.trim(), body: stored(body), shared };
        host.version = "a" + ++saves;
        return { ...host, body };
      },
    });
  });
  const field = (label) => find(view, (p) => p["aria-label"] === label).props;
  const type = (label, value) =>
    act(() => field(label).onChange({ target: { value } }));
  // Every change at the table reads the note again, even when it is the same.
  const refresh = () => render({ element: { ...host } });
  async function pause() {
    await act(async () => t.mock.timers.tick(600));
    await refresh();
  }
  assert.equal(field("Note").value, "");
  await type("Note", "abc");
  await pause();
  assert.equal(field("Note").value, "abc");
  assert.equal(host.body, "\nabc\n");
  await type("Note", "abc\n");
  await pause();
  assert.equal(field("Note").value, "abc\n");
  await type("Title", "Clues ");
  await pause();
  await refresh();
  assert.equal(field("Title").value, "Clues ");
  assert.equal(host.body, "\nabc\n\n");
  assert.equal(saves, 3);

  // An edit of the GM's waits for a draft, and arrives when there is none.
  host = { ...host, name: "Leads", body: "\nFrom the GM\n", version: "gm" };
  await refresh();
  assert.equal(field("Note").value, "From the GM");
  assert.equal(field("Title").value, "Leads");
  await type("Note", "Mine");
  host = { ...host, body: "\nTheirs\n", version: "gm2" };
  await refresh();
  assert.equal(field("Note").value, "Mine");

  // A note opened again starts and ends with the player's own words.
  host = { ...host, body: "\nabc\n\n" };
  await render(null);
  await render({});
  assert.equal(field("Note").value, "abc\n");
});
