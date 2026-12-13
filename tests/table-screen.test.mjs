import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";

const html = readFileSync(
  new URL("../src-tauri/web/screen.html", import.meta.url),
  "utf8",
);
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

// Run the actual TV script. The browser supplies column measurements and
// paint frames independently of network responses and timer callbacks.
function television() {
  const elements = {};
  for (const [tag, id] of html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*>/g)) {
    const classes = new Set();
    elements[id] = Object.assign(new EventTarget(), {
      hidden: tag.includes("hidden"),
      classList: {
        remove: (name) => classes.delete(name),
        toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
        contains: (name) => classes.has(name),
      },
      focus() {},
    });
  }
  Object.assign(elements.pages, {
    getBoundingClientRect: () => ({ width: 1126.4 }),
    clientHeight: 547,
    scrollWidth: 1126,
  });
  const window = new EventTarget();
  const form = new EventTarget();
  const document = Object.assign(new EventTarget(), {
    querySelector: (selector) => (selector === "form" ? form : null),
    getElementById: (id) => elements[id],
    hidden: false,
  });
  const navigator = { onLine: true };
  const calls = [];
  const frames = [];
  const timers = new Set();
  let now = 0;
  runInNewContext(script, {
    window,
    document,
    navigator,
    AbortController,
    performance: { now: () => now },
    requestAnimationFrame: (fn) => frames.push(fn),
    setTimeout(fn, ms) {
      const timer = { fn, due: now + ms };
      timers.add(timer);
      return timer;
    },
    clearTimeout: (timer) => timers.delete(timer),
    fetch: (url, options) =>
      new Promise((resolve, reject) => {
        calls.push({
          url,
          ...options,
          body: JSON.parse(options.body),
          // Deliberately allow replies to aborted requests to exercise stale callbacks.
          respond(data, status = 200) {
            resolve({ ok: status === 200, status, json: async () => data });
            return setImmediate();
          },
          fail() {
            reject(new Error("Connection lost"));
            return setImmediate();
          },
        });
      }),
  });
  return {
    ...elements,
    calls,
    document,
    navigator,
    event: (name) => window.dispatchEvent(new Event(name)),
    submit(value = "003002") {
      elements.code.value = value;
      form.dispatchEvent(new Event("submit", { cancelable: true }));
    },
    async pair(target = 1) {
      this.submit();
      await calls
        .at(-1)
        .respond({ token: "tv-only", phrase: "Golden oak", target });
    },
    paint() {
      for (let i = 0; i < 2; i++) frames.splice(0).forEach((fn) => fn());
    },
    async receive(data) {
      await calls.at(-1).respond(data);
      this.paint();
    },
    advance(ms, runTimers = true) {
      now += ms;
      if (!runTimers) return;
      for (const timer of [...timers]) {
        if (timer.due <= now && timers.delete(timer)) timer.fn();
      }
    },
  };
}

const message = {
  state: "present",
  revision: 3,
  message: true,
  title: "Quick message",
  text: "The bell rings twice.",
};

test("TV pairs by six-digit room code and waits for approval before displaying anything", async () => {
  const tv = television();
  tv.submit("12b456");
  assert.equal(tv.calls.length, 0);
  tv.submit();
  const [pair] = tv.calls;
  assert.equal(pair.url, "/api/screen/pair");
  assert.equal(pair.method, "POST");
  assert.equal(pair.credentials, "omit");
  assert.equal(pair.referrerPolicy, "same-origin");
  assert.equal(pair.headers.Authorization, undefined);
  assert.deepEqual(pair.body, { code: "003002" });
  assert.equal(tv.code.value, "");
  await pair.respond({ error: "Pairing is closed." }, 403);
  assert.equal(tv.error.textContent, "Pairing is closed.");

  await tv.pair();
  assert.equal(tv.phrase.textContent, "Golden oak");
  const poll = tv.calls.at(-1);
  assert.equal(poll.url, "/api/screen/poll");
  assert.equal(poll.method, "POST");
  assert.equal(poll.credentials, "omit");
  assert.equal(poll.cache, "no-store");
  assert.equal(poll.headers.Authorization, "Bearer tv-only");
  assert.deepEqual(poll.body, { ack: null, pages: 1 });
  await tv.receive({ state: "pending", revision: 1 });
  assert.equal(tv.display.hidden, true);
  assert.equal(tv.phrase.hidden, false);
  assert.deepEqual(tv.calls.at(-1).body, { ack: 1, pages: 1 });
  await tv.receive({ state: "blank", revision: 2 });
  assert.equal(tv.idle.hidden, false);
  assert.equal(tv.phrase.textContent, "");
  assert.deepEqual(tv.calls.at(-1).body, { ack: 2, pages: 1 });
});

test("each TV keeps its assigned number through pairing and blanking, never over a handout", async () => {
  const tv = television();
  await tv.pair(3);
  assert.equal(tv.heading.textContent, "Screen 3");
  await tv.receive({ state: "pending", revision: 1 });
  assert.equal(tv.heading.textContent, "Screen 3");
  await tv.receive({ state: "blank", revision: 2 });
  assert.equal(tv.screenName.textContent, "Screen 3 connected");
  await tv.receive({ ...message, message: false });
  assert.equal(tv.idle.hidden, true);
  assert.equal(tv.lobby.hidden, true);
  assert.equal(tv.screenName.textContent, "");
  assert.deepEqual(tv.calls.at(-1).body, { ack: 3, pages: 1 });
  await tv.receive({ state: "blank", revision: 4 });
  assert.equal(tv.screenName.textContent, "Screen 3 connected");
  await tv.receive({ state: "closed", revision: 5 });
  assert.equal(tv.heading.textContent, "");
  assert.equal(tv.screenName.textContent, "");
  await tv.pair(2);
  assert.equal(tv.heading.textContent, "Screen 2");
});

test("a TV cannot be paired as the All screens target", async () => {
  const tv = television();
  await tv.pair(0);
  assert.equal(tv.join.hidden, false);
  assert.equal(tv.calls.length, 1);
  assert.equal(tv.phrase.textContent, "");
});

test("TV paints literal messages before acknowledging and clears before closing", async () => {
  const tv = television();
  await tv.pair();
  const poll = tv.calls.at(-1);
  const text = "<script>alert(1)</script>\n[clue](file:///secret)";
  await poll.respond({ ...message, text });
  assert.equal(tv.text.textContent, text);
  assert.equal(tv.display.hidden, false);
  assert.equal(tv.title.hidden, true);
  assert.equal(tv.calls.at(-1), poll);
  tv.paint();
  assert.deepEqual(tv.calls.at(-1).body, { ack: 3, pages: 1 });
  await tv.receive({ state: "blank", revision: 4 });
  assert.equal(tv.text.textContent, "");
  assert.equal(tv.display.hidden, true);
  assert.deepEqual(tv.calls.at(-1).body, { ack: 4, pages: 1 });
  await tv.receive({ ...message, revision: 5 });
  await tv.receive({
    state: "closed",
    revision: 6,
    reason: "Disconnected by GM",
  });
  assert.equal(tv.join.hidden, false);
  assert.equal(tv.error.textContent, "Disconnected by GM");
  assert.equal(tv.text.textContent, "");
  const receipt = tv.calls.at(-1);
  assert.deepEqual(receipt.body, { ack: 6, pages: 1 });
  await receipt.respond(message);
  tv.paint();
  assert.equal(tv.calls.at(-1), receipt);
  assert.equal(tv.text.textContent, "");
});

test("TV reports measured handout pages on renewal, advances, then clamps after resize", async () => {
  const tv = television();
  await tv.pair();
  tv.pages.scrollWidth = 3379;
  // A handout may coincidentally have the same title as a quick message.
  const handout = { ...message, message: false, page: 1 };
  await tv.receive(handout);
  assert.equal(tv.title.hidden, false);
  assert.equal(tv.title.textContent, handout.title);
  assert.equal(tv.count.textContent, "1 / 3");
  assert.deepEqual(tv.calls.at(-1).body, { ack: 3, pages: 3 });
  await tv.receive(handout);
  assert.deepEqual(tv.calls.at(-1).body, { ack: 3, pages: 3 });
  const next = { ...handout, revision: 4, page: 3 };
  await tv.receive(next);
  assert.equal(tv.pages.scrollLeft, 2252.8);
  assert.equal(tv.count.textContent, "3 / 3");
  const previous = tv.calls.at(-1);
  tv.pages.scrollWidth = 2253;
  tv.event("resize");
  tv.advance(120);
  assert.equal(previous.signal.aborted, true);
  assert.deepEqual(tv.calls.at(-1).body, { ack: null, pages: 2 });
  await previous.respond(message);
  await tv.receive(next);
  assert.equal(tv.count.textContent, "2 / 2");
  assert.equal(tv.pages.scrollLeft, 1126.4);
  assert.deepEqual(tv.calls.at(-1).body, { ack: 4, pages: 2 });
});

test("TV clears offline, retries with a fresh snapshot and forgets expired credentials", async () => {
  const tv = television();
  await tv.pair();
  await tv.receive(message);
  const old = tv.calls.at(-1);
  tv.navigator.onLine = false;
  tv.event("offline");
  assert.equal(tv.text.textContent, "");
  assert.equal(tv.back.hidden, false);
  tv.advance(30000);
  assert.equal(tv.calls.at(-1), old);
  tv.navigator.onLine = true;
  tv.event("online");
  assert.equal(tv.calls.at(-1).headers.Authorization, "Bearer tv-only");
  assert.equal(tv.calls.at(-1).body.ack, null);
  await old.respond(message);
  assert.equal(tv.text.textContent, "");
  await tv.receive(message);
  assert.equal(tv.text.textContent, message.text);
  await tv.calls.at(-1).fail();
  assert.equal(tv.text.textContent, "");
  tv.advance(2000);
  const retry = tv.calls.at(-1);
  assert.equal(retry.body.ack, null);
  await retry.respond({}, 401);
  tv.event("online");
  assert.equal(tv.join.hidden, false);
  assert.equal(tv.calls.at(-1), retry);
});

test("a replacement mid-scan clears and retries immediately with a fresh deadline", async () => {
  const tv = television();
  await tv.pair();
  await tv.receive(message);
  const changed = tv.calls.at(-1);
  tv.advance(3500);
  await changed.respond({}, 409);
  assert.equal(tv.text.textContent, "");
  assert.notEqual(tv.calls.at(-1), changed);
  assert.equal(tv.calls.at(-1).body.ack, null);
  tv.advance(3500);
  await tv.receive({ ...message, revision: 4, text: "New clue" });
  assert.equal(tv.text.textContent, "New clue");

  // A second race on the fresh request uses the normal retry delay.
  await tv.calls.at(-1).respond({}, 409);
  const retry = tv.calls.at(-1);
  await retry.respond({}, 409);
  assert.equal(tv.calls.at(-1), retry);
  tv.advance(2000);
  assert.notEqual(tv.calls.at(-1), retry);
});

test("host shutdown retires the TV credential instead of reconnecting", async () => {
  const tv = television();
  await tv.pair();
  await tv.receive(message);
  const last = tv.calls.at(-1);
  await last.respond({}, 410);
  assert.equal(tv.text.textContent, "");
  assert.equal(tv.join.hidden, false);
  assert.match(tv.error.textContent, /Hosting ended/);
  tv.advance(30000);
  tv.event("online");
  assert.equal(tv.calls.at(-1), last);
  tv.submit();
  assert.equal(tv.calls.at(-1).headers.Authorization, undefined);
});

test("TV rejects stale revisions and delayed responses even if the timeout callback was suspended", async () => {
  const tv = television();
  await tv.pair();
  await tv.receive({ state: "blank", revision: 4 });
  await tv.receive(message);
  assert.equal(tv.text.textContent, "");
  tv.advance(2000);
  tv.advance(7100, false);
  await tv.receive({ ...message, revision: 5 });
  assert.equal(tv.text.textContent, "");
  tv.advance(2000);
  const stalled = tv.calls.at(-1);
  tv.advance(7000);
  assert.equal(stalled.signal.aborted, true);
  tv.back.dispatchEvent(new Event("click"));
  tv.advance(10000);
  assert.equal(tv.join.hidden, false);
  assert.equal(tv.calls.at(-1), stalled);
});

test("TV permission ends 15 seconds from request start even during a resize", async () => {
  const tv = television();
  await tv.pair();
  tv.advance(5000);
  await tv.receive(message);
  tv.advance(6000);
  tv.event("resize");
  tv.advance(120);
  const pending = tv.calls.at(-1);
  tv.advance(3879);
  assert.equal(tv.text.textContent, message.text);
  tv.advance(1);
  assert.equal(tv.text.textContent, "");
  await pending.respond(message);
  assert.equal(tv.text.textContent, "");
});

test("TV history restoration cannot replay an in-flight pairing or a queued paint", async () => {
  const tv = television();
  tv.submit();
  tv.event("pagehide");
  await tv.calls
    .at(-1)
    .respond({ token: "old", phrase: "Old phrase", target: 2 });
  assert.equal(tv.calls.length, 1);
  await tv.pair();
  const poll = tv.calls.at(-1);
  await poll.respond(message);
  tv.event("pagehide");
  tv.paint();
  tv.event("pageshow");
  assert.equal(tv.calls.at(-1), poll);
  assert.equal(tv.text.textContent, "");
  assert.equal(tv.join.hidden, false);
});

test("TV drops hidden or unrenderable content and requires a fresh snapshot before acknowledging", async () => {
  const tv = television();
  await tv.pair();
  await tv.receive(message);
  tv.document.hidden = true;
  tv.document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(tv.text.textContent, "");
  tv.document.hidden = false;
  tv.document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(tv.calls.at(-1).body.ack, null);
  tv.pages.clientHeight = 0;
  await tv.receive(message);
  assert.equal(tv.display.hidden, true);
  assert.equal(tv.text.textContent, "");
  tv.advance(2000);
  assert.equal(tv.calls.at(-1).body.ack, null);
  tv.pages.clientHeight = 547;
  await tv.receive(message);
  assert.equal(tv.text.textContent, message.text);
  assert.equal(tv.calls.at(-1).body.ack, 3);
});
