import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { observeDisplay } from "../src-tauri/web/screen-observer.js";
import { startScreen } from "../src-tauri/web/screen.js";
import { renderVisualCue } from "../src-tauri/web/screen-cues.js";
import { screenEffects } from "../src-tauri/web/screen-effects.js";
import { loadModule } from "./load-module.mjs";
import { picture as pictureOfPieces } from "./piece-picture.mjs";

const html = readFileSync(
  new URL("../src-tauri/web/screen.html", import.meta.url),
  "utf8",
);

// Run the actual TV script. The browser supplies column measurements and
// paint frames independently of network responses and timer callbacks.
function television(media = false, reduced = false, send, audio, ask) {
  const elements = {};
  for (const [tag, id] of html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*>/g)) {
    const classes = new Set();
    elements[id] = Object.assign(new EventTarget(), {
      hidden: tag.includes("hidden"),
      style: {},
      children: [],
      append(child) {
        this.children.push(child);
        child.remove = () => {
          this.children = this.children.filter((node) => node !== child);
        };
      },
      insertBefore(child, next) {
        this.append(child);
        this.children.splice(
          this.children.indexOf(next),
          0,
          this.children.pop(),
        );
      },
      prepend(child) {
        this.append(child);
        this.children.unshift(this.children.pop());
      },
      setAttribute(name, value) {
        this[name] = value;
      },
      classList: {
        remove: (name) => classes.delete(name),
        toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
        contains: (name) => classes.has(name),
      },
      focus() {},
      replaceChildren(...children) {
        this.children = children;
      },
    });
  }
  Object.assign(elements.pages, {
    getBoundingClientRect: () => ({ width: 1126.4 }),
    clientHeight: 547,
    scrollWidth: 1126,
  });
  const window = new EventTarget();
  window.innerWidth = 1280;
  window.innerHeight = 720;
  window.CSS = { supports: () => true };
  window.matchMedia = () => ({ matches: reduced });
  window.CanvasRenderingContext2D = media;
  const draws = [];
  const fades = [];
  const revoked = [];
  let urls = 0;
  const decode = { work: Promise.resolve() };
  const form = new EventTarget();
  const document = Object.assign(new EventTarget(), {
    querySelector: (selector) => (selector === "form" ? form : null),
    getElementById: (id) => elements[id],
    createElement(tag) {
      if (tag === "span")
        return {
          style: {},
          ownerDocument: document,
          children: [],
          append: elements.visual.append,
          setAttribute: elements.visual.setAttribute,
          animate(keyframes, options) {
            this.animated = true;
            this.animation = { keyframes, options };
          },
        };
      assert.equal(tag, "canvas");
      return {
        getContext: () => ({
          drawImage: (...args) => draws.push(args),
          rect: (...args) => draws.push(["clip", ...args]),
          fillRect: (...args) => draws.push(["matte", ...args]),
          clearRect() {},
          save() {},
          restore() {},
          beginPath() {},
          clip() {},
        }),
      };
    },
    createElementNS(_ns, tag) {
      assert.ok(tag === "svg" || tag === "path");
      return {
        ...this.createElement("span"),
        setAttribute: elements.visual.setAttribute,
      };
    },
    defaultView: window,
    hidden: false,
  });
  elements.visual.ownerDocument = document;
  const navigator = { onLine: true };
  const calls = [];
  // While the code form shows, the TV asks whether the GM is ready. Keep
  // these apart from the requests of a pairing.
  const lookups = [];
  const looking = (action) =>
    action.endsWith("preflight") && !elements.join.hidden;
  const frames = new Map();
  let frameId = 0;
  const timers = new Set();
  let now = 0;
  Object.assign(window, {
    Image: media
      ? class {
          style = {};
          naturalWidth = 1600;
          naturalHeight = 900;
          cloneNode() {
            return Object.assign(new window.Image(), { src: this.src });
          }
          animate(frames, options) {
            const entry = { frames, options, cancelled: false };
            fades.push(entry);
            return {
              cancel() {
                entry.cancelled = true;
              },
            };
          }
          decode() {
            return decode.work;
          }
        }
      : undefined,
    URL: {
      createObjectURL: () => "blob:" + ++urls,
      revokeObjectURL: (url) => revoked.push(url),
    },
    document,
    navigator,
    AbortController,
    performance: { now: () => now },
    requestAnimationFrame(fn) {
      const id = frameId++;
      frames.set(id, fn);
      return id;
    },
    cancelAnimationFrame: (id) => frames.delete(id),
    setTimeout(fn, ms) {
      const timer = { fn, due: now + ms };
      timers.add(timer);
      return timer;
    },
    clearTimeout: (timer) => timers.delete(timer),
    fetch: (url, options) =>
      new Promise((resolve, reject) => {
        (looking(url) ? lookups : calls).push({
          url,
          ...options,
          body: JSON.parse(options.body),
          // Deliberately allow replies to aborted requests to exercise stale callbacks.
          respond(data, status = 200, frame) {
            if (data instanceof Response) {
              resolve(data);
              return setImmediate();
            }
            resolve({
              ok: status === 200,
              headers: {
                get: (name) =>
                  name === "X-Screen-Frame" && frame
                    ? JSON.stringify(frame)
                    : null,
              },
              status,
              json: async () => data,
              blob: async () => data,
            });
            return setImmediate();
          },
          fail() {
            reject(new Error("Connection lost"));
            return setImmediate();
          },
        });
      }),
  });
  const views = [];
  Object.assign(window, audio);
  const stop = startScreen(
    window,
    send &&
      ((action, body, signal, token) =>
        looking(action)
          ? new Promise((resolve) => lookups.push({ signal, resolve }))
          : send(action, body, signal, token)),
    (view) => views.push(view),
    ask,
  );
  return {
    views,
    lookups,
    stop,
    frames,
    ...elements,
    window,
    draws,
    fades,
    revoked,
    decode,
    calls,
    document,
    navigator,
    event: (name) => window.dispatchEvent(new Event(name)),
    submit(value = "003002") {
      elements.code.value = value;
      form.dispatchEvent(new Event("submit", { cancelable: true }));
    },
    async requestPair() {
      this.submit();
      const check = calls.pop();
      assert.equal(check.url, "/api/screen/v3/preflight");
      assert.equal(check.headers.Authorization, undefined);
      assert.deepEqual(check.body, {});
      await check.respond({ playbackRevision: 3 });
    },
    async pair(target = 1) {
      await this.requestPair();
      await calls
        .at(-1)
        .respond({ token: "tv-only", phrase: "Golden oak", target });
    },
    paint() {
      this.tick();
      this.tick();
    },
    tick(ms = 0, runTimers = true) {
      this.advance(ms, runTimers);
      for (const [id, fn] of [...frames]) {
        if (frames.delete(id)) fn(now);
      }
    },
    async pictureFrame(data) {
      await calls.at(-1).respond(data);
      await calls.at(-1).respond(png);
      await calls.at(-1).respond({ valid: true });
      this.paint();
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

const picture = { state: "present", revision: 4, frame: "opaque" };
const png = { type: "image/png", size: 128 };

const testFrame = { state: "blank", revision: 3, soundTest: true };
const click = readFileSync(
  new URL("../src-tauri/web/click.mp3", import.meta.url),
);
const segment = (bytes, offset = "1500") =>
  new Response(bytes, {
    headers: { "Content-Type": "audio/mpeg", "X-Screen-Start": offset },
  });

// Stub the decoder boundary only. The two-browser walkthrough runs a real
// decoder. Here the test clock can suspend timers and reorder replies.
async function soundScreen() {
  let source,
    buffer,
    attempts = 0,
    appended = 0;
  const tv = television(false, false, undefined, {
    Audio: class extends EventTarget {
      play() {
        attempts++;
        return Promise.reject(new DOMException("Blocked", "NotAllowedError"));
      }
      pause() {}
      load() {}
      removeAttribute() {}
    },
    MediaSource: class extends EventTarget {
      static isTypeSupported(type) {
        return type === "audio/mpeg";
      }
      constructor() {
        super();
        source = this;
      }
      readyState = "open";
      addSourceBuffer() {
        buffer = Object.assign(new EventTarget(), {
          buffered: { length: 0 },
          appendBuffer() {
            appended++;
          },
        });
        return buffer;
      }
    },
  });
  await tv.pair();
  await tv.receive(testFrame);
  const poll = tv.calls.at(-1);
  assert.equal(poll.body.soundTest.status, "buffering");
  source.dispatchEvent(new Event("sourceopen"));
  const download = tv.calls.at(-1);
  assert.equal(download.url, "/api/screen/v3/segment");
  assert.equal(download.headers.Authorization, "Bearer tv-only");
  assert.deepEqual(download.body, { revision: 3, index: 0 });
  return {
    tv,
    poll,
    download,
    buffer,
    attempts: () => attempts,
    appended: () => appended,
  };
}

test("retiring a pending Show keeps the original test and Blank cancels its download", async () => {
  const { tv, poll, download } = await soundScreen();
  await poll.respond({ ...testFrame, revision: 4, soundRevision: 3 });
  tv.paint();
  assert.equal(download.signal.aborted, false);
  const receipt = tv.calls.at(-1).body;
  assert.equal(receipt.ack, 4);
  assert.equal(receipt.soundTest.revision, 3);
  await tv.receive({ state: "blank", revision: 5 });
  assert.equal(download.signal.aborted, true);
  assert.deepEqual(tv.revoked, ["blob:1"]);
  tv.stop();
});

test("unlocking during the last pulse asks for another test instead of playing only silence", async () => {
  const { tv, poll, download, buffer, attempts } = await soundScreen();
  await download.respond(segment(click, "0"));
  buffer.dispatchEvent(new Event("updateend"));
  tv.advance(0);
  await setImmediate();
  assert.equal(tv.enableSound.hidden, false);
  tv.advance(6900);
  tv.enableSound.dispatchEvent(new Event("click"));
  assert.equal(attempts(), 1);
  assert.equal(tv.enableSound.hidden, true);
  await poll.respond(testFrame);
  tv.paint();
  assert.equal(tv.calls.at(-1).body.soundTest.status, "timedOut");
  tv.stop();
});

test("test audio rejects corrupt, oversized and mistimed segments without dropping the screen", async () => {
  const corrupt = Buffer.from(click);
  corrupt[0] ^= 1;
  for (const reply of [
    segment(corrupt),
    segment(Buffer.concat([click, click])),
    segment(click, "1501"),
  ]) {
    const { tv, poll, download, appended } = await soundScreen();
    await download.respond(reply);
    assert.equal(appended(), 0);
    assert.equal(poll.signal.aborted, false);
    await poll.respond(testFrame);
    tv.paint();
    assert.equal(tv.calls.at(-1).body.soundTest.status, "failed");
    assert.deepEqual(tv.revoked, ["blob:1"]);
    await tv.receive({ state: "blank", revision: 4 });
    assert.equal(tv.soundStatus.hidden, true);
    assert.equal(tv.idle.hidden, false);
    tv.stop();
  }
});

test("hiding the TV cancels the pending clip and a reconnect cannot replay it", async () => {
  const { tv, download, appended } = await soundScreen();
  tv.document.hidden = true;
  tv.document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(download.signal.aborted, true);
  assert.deepEqual(tv.revoked, ["blob:1"]);
  await download.respond(segment(click));
  assert.equal(appended(), 0);
  tv.document.hidden = false;
  tv.document.dispatchEvent(new Event("visibilitychange"));
  await tv.receive(testFrame);
  assert.equal(tv.calls.at(-1).body.soundTest.status, "interrupted");
  tv.stop();
  assert.deepEqual(tv.revoked, ["blob:1"]);
});

test("a mismatched display gets an update hint before sharing a code or creating a seat", async () => {
  for (const [reply, status] of [
    [{}, 404],
    [{ playbackRevision: 1 }, 200],
  ]) {
    const tv = television();
    tv.submit();
    const check = tv.calls.at(-1);
    assert.equal(check.url, "/api/screen/v3/preflight");
    assert.deepEqual(check.body, {});
    await check.respond(reply, status);
    assert.equal(tv.calls.length, 1);
    assert.match(tv.error.textContent, /Update.*reload/);
    assert.equal(tv.join.hidden, false);
    tv.stop();
  }
});

test("stopping a receiver removes its handlers and releases an interrupted pairing just once", async () => {
  const requests = [];
  const tv = television(false, false, async (action, body, signal, token) => {
    requests.push({ action, body, signal, token });
    if (action === "preflight") return Response.json({ playbackRevision: 3 });
    if (action === "pair")
      return Response.json({ target: 1, token: "pending", phrase: "Ivy 0012" });
    return new Promise(() => {});
  });
  tv.submit();
  await setImmediate();
  assert.equal(tv.phrase.textContent, "Ivy 0012");
  const poll = requests.at(-1);
  tv.event("pagehide");
  assert.equal(poll.signal.aborted, true);
  assert.equal(requests.at(-1).body.leave, true);
  assert.equal(requests.at(-1).token, "pending");
  tv.stop();
  tv.stop();
  tv.submit();
  tv.event("online");
  tv.advance(20000);
  assert.deepEqual(
    requests.map((request) => request.action),
    ["preflight", "pair", "poll", "poll"],
  );
  assert.deepEqual(tv.views, ["status", "join"]);
});

test("the receiver reports view changes once and returns to the code form on disconnect", async () => {
  const tv = television();
  await tv.pair();
  await tv.receive({ state: "pending", revision: 1 });
  await tv.receive({ state: "blank", revision: 2 });
  await tv.receive(message);
  await tv.receive({ ...message, revision: 4, text: "New clue" });
  assert.equal(tv.text.textContent, "New clue");
  await tv.receive({ state: "closed", revision: 5 });
  assert.deepEqual(tv.views, ["status", "idle", "display", "join"]);
});

test("installed screen pairs without a seat, reports a confirmed frame and releases its own slot", async (t) => {
  const requests = [];
  const previous = globalThis.window;
  globalThis.window = {
    __TAURI_INTERNALS__: {
      invoke(command, input) {
        const { promise, resolve, reject } = Promise.withResolvers();
        requests.push({
          command,
          ...input,
          reject,
          reply(payload, frame, status = 200) {
            const metadata = frame
              ? Buffer.from(JSON.stringify(frame))
              : Buffer.alloc(0);
            const header = Buffer.alloc(7);
            header.writeUInt16BE(status);
            header[2] = frame ? 1 : 0;
            header.writeUInt32BE(metadata.length, 3);
            const data = frame ? payload : Buffer.from(JSON.stringify(payload));
            const bytes = Buffer.concat([header, metadata, data]);
            resolve(frame ? Uint8Array.from(bytes).buffer : Array.from(bytes));
            return setImmediate();
          },
        });
        return promise;
      },
    },
  };
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  const { screenTransport } = await loadModule(
    "/src/features/table/screen-transport.ts",
  );
  const host = { address: "https://gm.local", endpoints: ["192.168.1.20:443"] };
  const tv = television(true, false, screenTransport(host));
  tv.code.value = "012";
  tv.event("offline");
  assert.equal(tv.code.value, "012");
  tv.submit("012345");
  const last = () => requests.at(-1);
  assert.equal(last().action, "preflight");
  assert.deepEqual(last().body, {});
  await last().reply({ playbackRevision: 3 });
  assert.equal(last().action, "pair");
  assert.deepEqual(last().body, { code: "012345" });
  await last().reply({ error: "Wrong room code" }, undefined, 403);
  assert.equal(tv.error.textContent, "Wrong room code");
  tv.submit();
  await last().reply({ playbackRevision: 3 });
  await last().reply({ target: 2, token: "display-only", phrase: "Ivy 1234" });
  assert.equal(tv.phrase.textContent, "Ivy 1234");
  assert.equal(tv.picture.hidden, true);
  assert.equal(last().action, "poll");
  tv.navigator.onLine = false;
  last().reject(new Error("Brief interruption"));
  await setImmediate();
  const prior = last();
  tv.advance(2000);
  assert.notEqual(last(), prior, "a LAN display retries without internet");
  await last().reply(Buffer.from([137, 80, 78, 71]), picture);
  assert.equal(last().action, "frame");
  assert.equal(last().body.confirm, true);
  assert.equal(tv.picture.hidden, true);
  await last().reply({ valid: true });
  tv.paint();
  assert.equal(tv.picture.hidden, false);
  assert.equal(last().body.ack, picture.revision);
  assert.equal(last().body.visualSeq, 0);
  const signal = visualPacket(1, 5000);
  await last().reply(signal);
  tv.paint();
  await last().reply(signal);
  assert.deepEqual(last().body.visualLayers, [1]);
  assert.equal(tv.visual.children.length, 1);
  const pending = last();
  tv.event("offline");
  tv.event("online");
  assert.equal(tv.picture.hidden, false);
  assert.equal(last(), pending, "a healthy native LAN poll stays in flight");
  await pending.reply({ retryPicture: picture.revision }, null, 409);
  assert.equal(tv.picture.children[0].src, "blob:1");
  assert.equal(tv.visual.children.length, 0);
  assert.equal(last().action, "poll");
  assert.equal(last().body.ack, null);
  const retry = last();
  tv.document.hidden = true;
  tv.document.dispatchEvent(new Event("visibilitychange"));
  const hidden = last();
  assert.equal(hidden.action, "poll");
  assert.equal(hidden.body.background, true);
  assert.equal(hidden.body.ack, null);
  await retry.reply(message);
  assert.equal(last(), hidden, "ignore the superseded native request");
  await hidden.reply({ ...picture, background: true });
  const renewal = last();
  assert.equal(renewal.action, "poll");
  assert.equal(renewal.body.background, true);
  tv.document.hidden = false;
  tv.document.dispatchEvent(new Event("visibilitychange"));
  const foreground = last();
  assert.equal(foreground.action, "poll");
  assert.equal(foreground.body.background, undefined);
  assert.equal(foreground.body.ack, null);
  await renewal.reply({ ...picture, background: true });
  assert.equal(last(), foreground);
  tv.stop();
  assert.equal(tv.picture.hidden, true);
  assert.deepEqual(tv.revoked, ["blob:1"]);
  assert.equal(last().action, "poll");
  assert.equal(last().body.leave, true);
  await last().reply({ state: "closed" });
  await foreground.reply(message);
  assert.equal(tv.display.hidden, true);
  assert.equal(tv.calls.length, 0);
  for (const request of requests) {
    assert.equal(request.command, "table_screen_request");
    assert.equal(request.address, host.address);
    assert.deepEqual(request.endpoints, host.endpoints);
    assert.equal(
      request.token,
      ["pair", "preflight"].includes(request.action)
        ? undefined
        : "display-only",
    );
  }
  const leaving = television(true, false, screenTransport(host));
  leaving.submit();
  await last().reply({ playbackRevision: 3 });
  const pairing = last();
  leaving.stop();
  await pairing.reply({ target: 3, token: "late", phrase: "Maple 1818" });
  assert.equal(last().token, "late");
  assert.equal(last().body.leave, true);
  assert.equal(leaving.phrase.textContent, "");
});

const from = [100, 100, 100, 80],
  to = [200, 100, 120, 80];
const moving = { ...picture, revision: 5, motion: { previous: 4, from, to } };

test("TV interpolates only consecutive approved moves, retargets mid-flight and lands exactly", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  assert.equal(tv.calls.at(-1).body.motion, true);
  tv.advance(64);
  await tv.pictureFrame(moving);
  assert.equal(tv.calls.at(-1).body.ack, 5);
  tv.tick(32);
  assert.deepEqual(tv.draws.at(-1).slice(5), [150, 100, 110, 80]);
  const next = [400, 100, 120, 80];
  await tv.pictureFrame({
    ...picture,
    revision: 6,
    motion: { previous: 5, from: to, to: next },
  });
  assert.deepEqual(tv.draws.at(-1).slice(5), [150, 100, 110, 80]);
  tv.tick(16);
  assert.ok(tv.draws.at(-1)[5] > 150 && tv.draws.at(-1)[5] < 400);
  tv.tick(140);
  assert.equal(tv.picture.children.length, 1);
  assert.equal(tv.picture.children[0].src, "blob:3");
  await tv.pictureFrame({ ...moving, revision: 7 });
  assert.equal(
    tv.picture.children.length,
    1,
    "a mismatched predecessor cuts immediately",
  );
});

test("inline polls skip the image request but still require post-decode confirmation", async () => {
  const tv = television(true);
  await tv.pair();
  const poll = tv.calls.at(-1);
  assert.equal(poll.body.inlineFrame, true);
  await poll.respond(png, 200, picture);
  const confirm = tv.calls.at(-1);
  assert.equal(confirm.url, "/api/screen/v3/frame");
  assert.deepEqual(confirm.body, {
    frame: "opaque",
    revision: 4,
    confirm: true,
  });
  assert.equal(tv.picture.hidden, true);
  await confirm.respond({ valid: true });
  tv.paint();
  assert.equal(tv.calls.at(-1).body.ack, 4);
  await tv.calls.at(-1).respond(png, 200, moving);
  await tv.calls.at(-1).respond({}, 409);
  assert.equal(tv.picture.hidden, true);
  assert.deepEqual(tv.revoked.sort(), ["blob:1", "blob:2"]);
  assert.equal(tv.calls.at(-1).body.ack, null);
});

test("rapid redraws keep one painted picture until the latest confirmation", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  const original = tv.picture.children[0];
  const conflict = { retryPicture: picture.revision };
  // The first replacement is overtaken after decode.
  await tv.calls.at(-1).respond(png, 200, moving);
  await tv.calls.at(-1).respond(conflict, 409);
  assert.equal(tv.picture.children[0], original);
  assert.equal(tv.calls.at(-1).body.ack, null);
  assert.deepEqual(tv.revoked, ["blob:2"]);
  // Race both the poll and an older host's separate download as well.
  await tv.calls.at(-1).respond(conflict, 409);
  tv.advance(100);
  await tv.receive({ ...picture, revision: 6 });
  await tv.calls.at(-1).respond(conflict, 409);
  tv.advance(100);
  assert.equal(tv.picture.children[0], original);
  assert.equal(tv.calls.at(-1).url, "/api/screen/v3/poll");
  await tv.calls.at(-1).respond(png, 200, { ...picture, revision: 7 });
  assert.equal(tv.picture.children[0], original);
  await tv.receive({ valid: true });
  assert.equal(tv.calls.at(-1).body.ack, 7);
  assert.deepEqual(tv.views, ["status", "picture"]);
  assert.deepEqual(tv.revoked, ["blob:2", "blob:1"]);
  tv.advance(1600);
  assert.equal(tv.picture.children[0].src, "blob:3");
});

test("a delayed redraw hint cannot restart a timed-out request", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  const pending = tv.calls.at(-1);
  tv.advance(7001, false);
  await pending.respond({ retryPicture: picture.revision }, 409);
  assert.equal(tv.picture.hidden, true);
  assert.equal(tv.status.hidden, false);
  assert.equal(tv.calls.at(-1), pending);
});

test("a retry burst cannot restart the picture hold or extend the original lease", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  const conflict = { retryPicture: picture.revision };
  await tv.calls.at(-1).respond(conflict, 409);
  tv.advance(1200);
  await tv.calls.at(-1).respond(conflict, 409);
  tv.advance(299);
  assert.equal(tv.picture.hidden, false);
  tv.advance(1);
  assert.equal(tv.picture.hidden, true);
  assert.deepEqual(tv.revoked, ["blob:1"]);
  // A slow, still-valid download may finish after the hold.
  await tv.pictureFrame({ ...picture, revision: 5 });
  assert.equal(tv.picture.hidden, false);
  tv.advance(6000);
  await tv.calls.at(-1).respond({ state: "pointer", revision: 5 });
  tv.advance(6000);
  await tv.calls.at(-1).respond({ state: "pointer", revision: 5 });
  tv.advance(2500);
  await tv.calls.at(-1).respond({ retryPicture: 5 }, 409);
  assert.equal(tv.picture.hidden, false);
  tv.advance(501);
  assert.equal(tv.picture.hidden, true);
  assert.equal(tv.status.hidden, false);
});

test("only an exact redraw hint can hold a picture and clearing still takes priority", async () => {
  for (const stop of [
    "blank",
    "closed",
    "mismatch",
    "withdrawn",
    "offline",
    "hidden",
  ]) {
    const tv = television(true);
    await tv.pair();
    await tv.pictureFrame(picture);
    await tv.calls.at(-1).respond({ retryPicture: picture.revision }, 409);
    assert.equal(tv.picture.hidden, false);
    const active = tv.calls.at(-1);
    if (stop === "offline") tv.event("offline");
    else if (stop === "hidden") {
      tv.document.hidden = true;
      tv.document.dispatchEvent(new Event("visibilitychange"));
    } else if (stop === "withdrawn") await active.respond({}, 409);
    else if (stop === "mismatch")
      await active.respond({ retryPicture: 5 }, 409);
    else await active.respond({ state: stop, revision: 6 });
    assert.equal(tv.picture.hidden, true, stop);
    assert.deepEqual(tv.revoked, ["blob:1"]);
    tv.advance(1600);
    assert.equal(tv.picture.hidden, true);
  }
});

test("steady 300ms deliveries keep moving without repeatedly drawing the whole frame", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  const rect = (x) => [x, 100, 100, 80];
  for (let i = 0; i < 4; i++) {
    if (!i) tv.advance(300);
    await tv.pictureFrame({
      ...picture,
      revision: 5 + i,
      motion: {
        previous: 4 + i,
        from: rect(100 + i * 90),
        to: rect(190 + i * 90),
      },
    });
    let x = 100 + i * 90;
    for (let ms = 20; ms < 300; ms += 20) {
      const count = tv.draws.length;
      tv.tick(20);
      assert.ok(tv.draws.length > count);
      const now = tv.draws.at(-1)[5];
      assert.ok(now > x && now - x < 7);
      x = now;
    }
    tv.tick(20);
  }
  assert.equal(tv.draws.filter((call) => call.length === 3).length, 4);
  assert.equal(tv.picture.children[0].src, "blob:5");
});

test("a faster update cannot be acknowledged while still drawing its predecessor", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  tv.advance(300);
  await tv.pictureFrame(moving);
  tv.tick(50);
  await tv.pictureFrame({
    ...picture,
    revision: 6,
    motion: { previous: 5, from: to, to: [230, 100, 120, 80] },
  });
  const confirm = tv.calls.at(-1);
  assert.equal(confirm.body.confirm, true);
  tv.tick(16);
  assert.equal(tv.calls.at(-1), confirm);
  tv.tick(16);
  assert.equal(tv.calls.at(-1), confirm);
  tv.tick(16);
  assert.equal(tv.calls.at(-1).body.ack, 6);
  await tv.receive({ state: "blank", revision: 7 });
  assert.equal(tv.picture.hidden, true);
});

test("map motion is clipped, Blank wins over a queued paint, reduced motion cuts directly", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  tv.advance(64);
  await tv.pictureFrame({
    ...moving,
    motion: { previous: 4, from, to: from, pan: [-50, -20, 2] },
  });
  tv.tick(32);
  assert.deepEqual(tv.draws.at(-4), ["clip", ...from]);
  assert.deepEqual(tv.draws.at(-3), ["matte", ...from]);
  assert.deepEqual(tv.draws.at(-2).slice(5), [75, 90, 150, 120]);
  assert.deepEqual(tv.draws.at(-1).slice(5), [112.5, 105, 75, 60]);
  await tv.calls.at(-1).respond({ state: "blank", revision: 6 });
  const count = tv.draws.length;
  tv.tick(120);
  assert.equal(tv.draws.length, count);
  assert.equal(tv.picture.hidden, true);
  assert.deepEqual(tv.picture.children, []);
  const still = television(true, true);
  assert.equal(still.motionChoice.hidden, false);
  assert.equal(still.smooth.checked, false);
  await still.pair();
  await still.pictureFrame(picture);
  assert.equal(still.calls.at(-1).body.motion, undefined);
  await still.pictureFrame(moving);
  assert.equal(still.draws.length, 0);
});

test("a reduced-motion display can opt in locally at pairing", async () => {
  const tv = television(true, true);
  tv.smooth.checked = true;
  await tv.pair();
  assert.equal(tv.calls.at(-1).body.motion, true);
  await tv.pictureFrame(picture);
  await tv.pictureFrame(moving);
  tv.tick(16);
  assert.ok(tv.draws.length > 0);
});

test("stopping during a live move cancels both the animation and its paint receipt", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  tv.advance(150);
  await tv.calls.at(-1).respond(png, 200, moving);
  await tv.calls.at(-1).respond({ valid: true });
  tv.tick(16);
  assert.equal(tv.frames.size, 2);
  tv.stop();
  assert.equal(tv.frames.size, 0);
  assert.deepEqual(tv.revoked, ["blob:1", "blob:2"]);
  assert.deepEqual(tv.picture.children, []);
});

test("a renewal keeps listening without a paint delay and still updates the pointer", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.receive(message);
  const handoutPoll = tv.calls.at(-1);
  await handoutPoll.respond(message);
  assert.notEqual(tv.calls.at(-1), handoutPoll);
  assert.equal(tv.calls.at(-1).body.ack, message.revision);
  assert.equal(tv.frames.size, 0);
  await tv.pictureFrame(picture);
  const picturePoll = tv.calls.at(-1);
  await picturePoll.respond({ ...picture, pointer: { seq: 1, point: [0, 1] } });
  assert.notEqual(tv.calls.at(-1), picturePoll);
  assert.equal(tv.calls.at(-1).body.ack, picture.revision);
  assert.equal(tv.calls.at(-1).body.pointerSeq, 1);
  assert.equal(tv.pointer.hidden, false);
  assert.equal(tv.frames.size, 0);
});

test("pointer uses the fitted image, clears on leave, timeout and Blank, and never requests another frame", async () => {
  const tv = television(true);
  tv.window.innerWidth = 900;
  tv.window.innerHeight = 1600;
  await tv.pair();
  await tv.pictureFrame({
    ...picture,
    pointer: { seq: 1, point: [0.25, 0], color: "#Aa44Ee" },
  });
  assert.equal(tv.pointer.style.color, "#Aa44Ee");
  assert.equal(
    tv.pointer.style.transform,
    "translate(225px,546.875px) translate(-6.25%,-6.25%)",
  );
  tv.window.innerWidth = 1600;
  tv.window.innerHeight = 900;
  tv.event("resize");
  assert.match(tv.pointer.style.transform, /^translate\(400px,0px\)/);
  const send = (seq, point) =>
    tv.calls.at(-1).respond({ state: "pointer", revision: 4, seq, point });
  const count = tv.calls.length;
  await send(2, null);
  assert.equal(tv.pointer.hidden, true);
  await send(3, [0.25, 0.5]);
  assert.equal(tv.pointer.hidden, false);
  assert.deepEqual(
    tv.calls.slice(count).map((c) => [c.url, c.body.ack, c.body.pointerSeq]),
    [
      ["/api/screen/v3/poll", 4, 2],
      ["/api/screen/v3/poll", 4, 3],
    ],
  );
  tv.advance(2001);
  assert.equal(tv.pointer.hidden, true);
  await send(4, [0.5, 0.5]);
  assert.equal(tv.pointer.hidden, false);
  await send(5, [1.1, 0.5]);
  assert.equal(tv.pointer.hidden, true);
  await send(6, [0.5, 0.5]);
  await tv.receive({ state: "blank", revision: 5 });
  assert.equal(tv.pointer.hidden, true);
});

const focus = {
  kind: "focus",
  center: [0.25, 0.75],
  radius: 0.1,
  durationMs: 1000,
  color: "#db9e36",
};

function snapshot(seq, layers, nowMs = 5000) {
  return {
    state: "visual",
    revision: picture.revision,
    visual: { seq, nowMs, layers },
  };
}

function timedLayer(seq, startMs, cue = focus) {
  return { seq, startMs, endMs: startMs + cue.durationMs, cue };
}

function visualPacket(seq, nowMs, startMs = nowMs, cue = focus) {
  return snapshot(seq, [timedLayer(seq, startMs, cue)], nowMs);
}

function weatherLayer(seq, kind, strength, startMs = 5000, endMs) {
  return {
    seq,
    startMs,
    endMs,
    cue: {
      kind,
      durationMs: 1000,
      color: "#aaccee",
      strength,
      ...(kind === "atmosphere" && {
        recipe: {
          version: 1,
          layers: [
            {
              renderer: "particles",
              shape: "flake",
              motion: "fall",
              density: 55,
              size: 30,
              speed: 20,
              drift: 12,
            },
          ],
        },
      }),
    },
  };
}

function cameraFrame(revision, visual) {
  return {
    ...picture,
    revision,
    frame: "map-" + revision,
    keepVisuals: true,
    visual,
    nowMs: visual.nowMs,
  };
}

test("older WebViews can still present pictures when canvas-relative cues are unavailable", async () => {
  for (const CSS of [undefined, { supports: () => false }]) {
    const tv = television(true, false, undefined, { CSS });
    await tv.pair();
    assert.equal(tv.calls.at(-1).body.visualSeq, undefined);
    assert.equal(tv.calls.at(-1).body.visualLayers, undefined);
    assert.equal(tv.calls.at(-1).body.visualFailed, undefined);
    await tv.pictureFrame(picture);
    assert.equal(tv.calls.at(-1).body.ack, picture.revision);
    assert.equal(tv.picture.hidden, false);
  }
});

// The host moves the pieces of the picture that this TV confirmed.
async function piecesTelevision() {
  const tv = television(true, false, undefined, { Blob, atob });
  await tv.pair();
  assert.equal(tv.calls.at(-1).body.pieces, "");
  const settled = async () => {
    for (let i = 0; i < 20; i++) await setImmediate();
  };
  const show = async (bytes) => {
    await tv.calls.at(-1).respond(picture);
    assert.equal(tv.calls.at(-1).body.pieces, true);
    await tv.calls.at(-1).respond(bytes);
    await settled();
    if (tv.calls.at(-1).body.confirm)
      await tv.calls.at(-1).respond({ valid: true });
    tv.paint();
  };
  return { tv, settled, show };
}
const pieceLayout = {
  tag: "0123456789abcdef",
  sprites: [[7, 0, 0, 4, 4]],
  items: [[7, 10, 10, 1]],
};

test("turns and moves keep the confirmed picture, its receipt and its lease", async () => {
  const { tv, settled, show } = await piecesTelevision();
  await show(pictureOfPieces(pieceLayout));
  const image = tv.picture.children[0];
  assert.equal(image.naturalWidth, 1600);
  const body = tv.calls.at(-1).body;
  assert.equal(body.ack, picture.revision);
  assert.equal(body.pieces, pieceLayout.tag);
  assert.equal(body.still, 0);

  for (const [turn, tag] of [
    "fedcba9876543210",
    "1111111111111111",
  ].entries()) {
    const sent = tv.calls.length;
    tv.advance(6000, false);
    await tv.calls.at(-1).respond({
      state: "pieces",
      revision: picture.revision,
      pieces: { tag, items: [[7, 90 + turn, 10, 1]] },
    });
    await settled();
    // One poll follows at once. There is no picture and no other receipt.
    assert.equal(tv.calls.length, sent + 1);
    assert.equal(tv.calls.at(-1).body.pieces, tag);
    assert.equal(tv.calls.at(-1).body.ack, picture.revision);
    assert.equal(tv.picture.children[0], image);
    assert.equal(tv.picture.hidden, false);
  }
  // A dragged map changes the picture under them in the same way.
  await tv.calls.at(-1).respond({
    state: "pieces",
    revision: picture.revision,
    pieces: {
      tag: "2222222222222222",
      items: [[7, 80, 10, 1]],
      still: { from: 0, to: 9, shift: [[0, 0, 800, 900, -10, 0]], patches: [] },
    },
  });
  await settled();
  assert.equal(tv.calls.at(-1).body.still, 9);
  assert.equal(tv.calls.at(-1).body.ack, picture.revision);
  assert.equal(tv.picture.children[0], image);
  // Turns and drags alone cannot keep a picture on the TV.
  tv.advance(3001);
  assert.equal(tv.picture.hidden, true);
});

test("a TV without the right pieces asks for its whole picture again", async () => {
  const { tv, settled, show } = await piecesTelevision();
  await show(pictureOfPieces(pieceLayout));
  await tv.calls.at(-1).respond({
    state: "pieces",
    revision: picture.revision,
    pieces: { tag: "fedcba9876543210", items: [[8, 90, 10, 1]] },
  });
  await settled();
  assert.equal(tv.calls.at(-1).body.ack, null);
  assert.equal(tv.calls.at(-1).body.pieces, pieceLayout.tag);
  assert.equal(tv.picture.hidden, false);
  await show(pictureOfPieces({ ...pieceLayout, tag: "aaaaaaaaaaaaaaaa" }));
  assert.equal(tv.calls.at(-1).body.ack, picture.revision);
  assert.equal(tv.calls.at(-1).body.pieces, "aaaaaaaaaaaaaaaa");
});

test("a TV that fails to draw pieces goes back to ordinary pictures", async () => {
  const { tv, settled } = await piecesTelevision();
  await tv.calls.at(-1).respond(picture);
  await tv.calls.at(-1).respond(pictureOfPieces("not a layout"));
  await settled();
  for (let i = 0; i < 5 && !tv.calls.at(-1).url.endsWith("/poll"); i++) {
    tv.advance(1000);
    await settled();
  }
  tv.advance(1000);
  await settled();
  const poll = tv.calls.at(-1);
  assert.ok(poll.url.endsWith("/poll"));
  assert.equal(poll.body.pieces, undefined);
  assert.notEqual(poll.body.failed, picture.revision);
  await poll.respond(picture);
  assert.equal(tv.calls.at(-1).body.pieces, undefined);
  await tv.calls.at(-1).respond(png);
  await tv.calls.at(-1).respond({ valid: true });
  tv.paint();
  assert.equal(tv.calls.at(-1).body.ack, picture.revision);
});

// What the GM's app hands its monitor. Each turn is a new revision there.
function piecesMonitor({ supported = true, read, localCamera } = {}) {
  const tv = television(
    true,
    false,
    undefined,
    supported ? { Blob, atob } : undefined,
  );
  tv.stop();
  const reads = [];
  let state;
  const monitor = observeDisplay(tv.window, {
    now: () => 5000 + tv.window.performance.now(),
    localCamera,
    async read(asset, _signal, revision) {
      reads.push({ ...asset, revision });
      const layout = await read(revision, reads.length, asset);
      if (layout?.still)
        return new TextEncoder().encode(JSON.stringify(layout));
      const bytes = await pictureOfPieces(layout).arrayBuffer();
      return new Uint8Array(bytes);
    },
    status(next) {
      state = next;
    },
  });
  const settled = async () => {
    for (let i = 0; i < 30; i++) await setImmediate();
  };
  return {
    tv,
    reads,
    monitor,
    settled,
    state: () => state,
    // The status can name a new turn before the watch delivers it.
    async turn(revision, tag, items, known = revision, drag = {}) {
      const { base, ...rest } = drag;
      const pieces = { tag, items, base };
      const data = { ...picture, revision, pieces, ...rest };
      monitor.update(data, undefined, {
        presentation: "show",
        revision: known,
      });
      await settled();
    },
  };
}
const nextTag = "fedcba9876543210";

test("a monitor moves pieces for each turn and reads the picture once", async () => {
  const view = piecesMonitor({ read: async () => pieceLayout });
  await view.turn(4, pieceLayout.tag, pieceLayout.items);
  const image = view.tv.picture.children[0];
  assert.deepEqual(view.reads, [
    { frame: picture.frame, pieces: true, revision: 4 },
  ]);
  // A film keeps playing under a turn, and an effect keeps its place.
  await view.turn(5, nextTag, [[7, 90, 10, 1]]);
  await view.turn(6, "1111111111111111", [[7, 95, 10, 1]]);
  // The redraw deadline belongs to a picture that never arrives.
  view.tv.advance(5000);
  await view.settled();
  assert.equal(view.reads.length, 1);
  assert.equal(view.tv.picture.children[0], image);
  assert.equal(view.tv.picture.hidden, false);
  assert.equal(view.state(), "ready");
  // The status is ahead of the watch. The picture waits for its pieces.
  const items = [[7, 20, 10, 1]];
  await view.turn(6, "1111111111111111", [[7, 95, 10, 1]], 7);
  await view.turn(7, nextTag, items);
  view.tv.advance(5000);
  assert.equal(view.tv.picture.hidden, false);
  view.monitor.dispose();
});

test("a turn that overtakes the monitor's first read shows the newer picture", async () => {
  const first = Promise.withResolvers();
  const view = piecesMonitor({
    read: (revision) =>
      revision === 4 ? first.promise : { ...pieceLayout, tag: nextTag },
  });
  await view.turn(4, pieceLayout.tag, pieceLayout.items);
  await view.turn(5, nextTag, pieceLayout.items);
  first.reject(Error("The picture changed"));
  await view.settled();
  assert.deepEqual(
    view.reads.map((asset) => asset.revision),
    [4, 5],
  );
  assert.equal(view.tv.picture.hidden, false);
  assert.equal(view.state(), "ready");
  view.monitor.dispose();
});

test("a monitor waits for a save before reading a piece it does not have", async () => {
  let saving = true;
  const view = piecesMonitor({
    async read(_revision, count) {
      if (count > 1 && saving) throw Error("The picture is being checked");
      return count === 1 ? pieceLayout : { ...pieceLayout, tag: nextTag };
    },
  });
  await view.turn(4, pieceLayout.tag, pieceLayout.items);
  await view.turn(5, nextTag, [[8, 90, 10, 1]]);
  for (let i = 0; i < 3; i++) {
    view.tv.advance(200);
    await view.settled();
    assert.equal(view.tv.picture.hidden, false);
  }
  assert.equal(view.state(), "ready");
  saving = false;
  view.tv.advance(200);
  await view.settled();
  const count = view.reads.length;
  assert.equal(view.reads.at(-1).revision, 5);
  view.tv.advance(5000);
  await view.settled();
  assert.equal(view.reads.length, count);
  assert.equal(view.tv.picture.hidden, false);
  view.monitor.dispose();
});

test("a monitor reads a dragged map once it rests, or now and then", async () => {
  let count = 0;
  const view = piecesMonitor({
    read: async (revision) => ({
      ...pieceLayout,
      tag: "tag-" + revision,
      base: "map-" + revision,
    }),
  });
  const step = async (revision) => {
    const drag = { base: "map-" + revision, cameraOnly: true };
    await view.turn(
      revision,
      "tag-" + revision,
      pieceLayout.items,
      revision,
      drag,
    );
  };
  await step(4);
  view.tv.advance(1000);
  // One move of the map is read at once.
  await step(5);
  assert.equal(view.reads.length, 2);
  view.tv.advance(1000);
  for (let revision = 6; revision < 40; revision++) {
    await step(revision);
    view.tv.advance(50);
    await view.settled();
    assert.equal(view.tv.picture.hidden, false);
  }
  // Far fewer than one for each step, but the picture never gets old.
  count = view.reads.length;
  assert.ok(count > 3 && count < 10, String(count));
  for (let i = 0; i < 4; i++) {
    view.tv.advance(200);
    await view.settled();
  }
  assert.equal(view.reads.at(-1).revision, 39);
  assert.ok(view.reads.length <= count + 2);
  assert.equal(view.state(), "ready");
  view.monitor.dispose();
});

test("a monitor keeps the GM's own map until it has the picture of a drag", async () => {
  const camera = {
    revision: 4,
    updating: false,
    moving: true,
    projected: true,
  };
  let arrives;
  const view = piecesMonitor({
    localCamera: () => camera,
    async read(revision, count) {
      if (count > 1) await new Promise((resolve) => (arrives = resolve));
      return {
        ...pieceLayout,
        tag: "tag-" + revision,
        base: "map-" + revision,
      };
    },
  });
  const step = (revision) =>
    view.turn(revision, "tag-" + revision, pieceLayout.items, revision, {
      base: "map-" + revision,
      cameraOnly: true,
    });
  await step(4);
  assert.equal(view.state(), "ready");
  for (let revision = 5; revision < 9; revision++) {
    view.tv.advance(40);
    await step(revision);
    assert.equal(view.state(), "loading");
  }
  assert.equal(view.reads.length, 1);
  // The GM lets go. The picture of the last step is read without a pause.
  camera.moving = false;
  view.tv.advance(200);
  await view.settled();
  assert.equal(view.reads.at(-1).revision, 8);
  assert.equal(view.state(), "loading");
  assert.equal(view.tv.picture.hidden, false);
  arrives();
  await view.settled();
  assert.equal(view.state(), "ready");
  // A turn on the same map is drawn at once, so nothing has to wait.
  await view.turn(9, nextTag, [[7, 90, 10, 1]], 9, { base: "map-8" });
  assert.equal(view.state(), "ready");
  assert.equal(view.reads.length, 2);
  view.monitor.dispose();
});

test("a monitor gets only what changed in the picture it shows", async () => {
  let refuse = false;
  const view = piecesMonitor({
    async read(revision, _count, { from }) {
      const next = {
        tag: "tag-" + revision,
        base: "map-" + revision,
        items: [[7, 80 + revision, 10, 1]],
      };
      if (!from) return { ...pieceLayout, ...next };
      // A piece that this monitor does not have.
      if (refuse) next.items = [[8, 0, 0, 1]];
      return { ...next, still: { shift: [], patches: [] } };
    },
  });
  const step = (revision) =>
    view.turn(
      revision,
      "tag-" + revision,
      [[7, 80 + revision, 10, 1]],
      revision,
      {
        base: "map-" + revision,
      },
    );
  await step(4);
  const image = view.tv.picture.children[0];
  await step(5);
  await step(6);
  assert.deepEqual(
    view.reads.map((asset) => asset.from),
    [undefined, "map-4", "map-5"],
  );
  assert.equal(view.tv.picture.children[0], image);
  assert.equal(view.state(), "ready");
  // Without a piece it needs, it reads the whole picture instead.
  refuse = true;
  await step(7);
  assert.deepEqual(
    view.reads.slice(3).map((asset) => asset.from),
    ["map-6", undefined],
  );
  assert.equal(view.state(), "ready");
  assert.equal(view.tv.picture.hidden, false);
  refuse = false;
  await step(8);
  assert.equal(view.reads.at(-1).from, "map-7");
  assert.equal(view.state(), "ready");
  view.monitor.dispose();
});

test("the next turn brings back a monitor that lost its picture", async () => {
  const view = piecesMonitor({
    async read(revision) {
      if (revision === 4) throw Error("Unavailable");
      return { ...pieceLayout, tag: nextTag };
    },
  });
  await view.turn(4, pieceLayout.tag, pieceLayout.items);
  assert.equal(view.state(), "unavailable");
  await view.turn(5, nextTag, pieceLayout.items);
  assert.equal(view.state(), "ready");
  assert.equal(view.tv.picture.hidden, false);
  view.monitor.dispose();
});

test("a monitor that cannot draw pieces reads a new picture for each turn", async () => {
  const view = piecesMonitor({ supported: false, read: async () => undefined });
  await view.turn(4, pieceLayout.tag, pieceLayout.items);
  await view.turn(5, nextTag, [[7, 90, 10, 1]]);
  assert.deepEqual(view.reads, [
    { frame: picture.frame, revision: 4 },
    { frame: picture.frame, revision: 5 },
  ]);
  assert.equal(view.state(), "ready");
  view.monitor.dispose();
});

test("visual sequence and paint receipts fit the installed and browser 1 KiB poll limit alongside media", async () => {
  const tv = television(true, false, undefined, {
    Audio: class {},
    MediaSource: { isTypeSupported: () => true },
  });
  await tv.pair();
  await tv.pictureFrame(picture);
  const seq = Number.MAX_SAFE_INTEGER;
  assert.equal(tv.calls.at(-1).body.visualSeq, 0);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, []);
  const signal = snapshot(seq, [
    timedLayer(seq - 1, 5000),
    weatherLayer(seq, "rain"),
  ]);
  await tv.receive(signal);
  await tv.receive(signal);
  const body = tv.calls.at(-1).body;
  assert.deepEqual(body.visualFailed, []);
  assert.equal("visualAudio" in body.playback, false);
  assert.equal(body.visualSeq, seq);
  assert.deepEqual(body.visualLayers, [seq - 1, seq]);
  assert.ok(
    body.playback.audio && body.playback.video && body.soundTest.supported,
  );
  const receipt = { id: "a".repeat(36), seq, status: "interrupted" };
  const request = {
    ...body,
    visualLayers: Array.from({ length: 11 }, (_, i) => seq - 11 + i),
    visualFailed: [seq],
    ack: seq,
    pointerSeq: seq,
    pieces: pieceLayout.tag,
    dimensions: [32768, 32768],
    soundTest: { ...body.soundTest, revision: seq, status: "interrupted" },
    playback: {
      ...body.playback,
      current: { ...receipt, failedLinks: ["b".repeat(36), "c".repeat(36)] },
      pending: receipt,
    },
  };
  assert.ok(Buffer.byteLength(JSON.stringify(request)) <= 1024);
});

test("a visual on a still uses host time and the fitted canvas, with a separate post-paint receipt", async () => {
  const tv = television(true);
  await tv.pair();
  assert.equal(tv.calls.at(-1).body.visualSeq, 0);
  await tv.pictureFrame({
    ...picture,
    visual: { seq: 0, nowMs: 10000, layers: [] },
  });
  const original = tv.picture.children[0];
  const packet = visualPacket(1, 14000, 14250);
  tv.advance(4000); // host held the poll open, no audio clock exists
  await tv.calls.at(-1).respond(packet);
  assert.equal(tv.calls.at(-1).body.visualSeq, 1);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, []);
  tv.advance(249);
  assert.equal(tv.visual.children.length, 0);
  tv.tick(1);
  const layer = tv.visual.children[0];
  const ring = layer.children[0];
  assert.equal(ring.style.left, "25%");
  assert.equal(ring.style.top, "75%");
  assert.equal(ring.style.width, "20cqmin");
  assert.equal(ring.animated, true);
  await tv.calls.at(-1).respond(visualPacket(1, 14250, 14250));
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, []);
  tv.tick();
  await tv.calls.at(-1).respond({
    state: "pointer",
    revision: 4,
    seq: 2,
    point: [0.5, 0.5],
  });
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, [1]);
  assert.equal(tv.calls.at(-1).body.ack, picture.revision);
  tv.window.innerWidth = 900;
  tv.window.innerHeight = 1600;
  tv.event("resize");
  assert.equal(tv.visual.style.top, "546.875px");
  assert.equal(tv.visual.style.height, "506.25px");
  assert.equal(tv.visual.children[0], layer);
  tv.advance(1000);
  assert.equal(tv.visual.children.length, 0);
  assert.equal(tv.picture.children[0], original);
  assert.equal(tv.pointer.hidden, false);
});

test("late responses show only remaining time, and superseded, missed or cancelled starts never replay", async () => {
  const tv = television(true, true);
  await tv.pair();
  await tv.pictureFrame({
    ...picture,
    visual: { seq: 0, nowMs: 4900, layers: [] },
  });
  tv.advance(900);
  await tv.receive(visualPacket(1, 5100, 5000));
  assert.equal(tv.visual.children.length, 1);
  assert.equal(tv.visual.children[0].children[0].animated, undefined);
  tv.advance(200);
  assert.equal(tv.visual.children.length, 0);
  await tv.receive(visualPacket(2, 5200, 5000)); // arrived after expiry
  assert.equal(tv.visual.children.length, 0);
  await tv.receive(visualPacket(3, 6000, 6250));
  await tv.receive({
    state: "visual",
    revision: 4,
    visual: { seq: 4, nowMs: 6000, layers: [] },
  });
  tv.advance(300);
  await tv.receive(visualPacket(3, 6300, 6250));
  await tv.receive(visualPacket(4, 6300));
  assert.equal(tv.visual.children.length, 0);
  assert.equal(tv.calls.at(-1).body.visualSeq, 4);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, []);
  await tv.receive(visualPacket(5, 6300, 6550));
  tv.advance(1400, false); // suspended while waiting to start
  tv.paint();
  assert.equal(tv.visual.children.length, 0);
});

test("a delayed cue at clock rollover cannot replay an effect that ended in transit", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame({
    ...picture,
    visual: { seq: 0, nowMs: 5000, layers: [] },
  });
  for (let i = 1; i <= 7; ++i) {
    tv.advance(4000);
    await tv.receive({
      ...picture,
      visual: { seq: 0, nowMs: 4990 + i * 4000, layers: [] },
    });
  }
  tv.advance(3100);
  await tv.receive(visualPacket(1, 34800));
  assert.equal(tv.visual.children.length, 0);
  assert.equal(tv.calls.at(-1).body.visualSeq, 1);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, []);
  assert.equal(tv.picture.hidden, false);
});

test("a better clock sample shortens an outstanding effect without replaying it", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame({
    ...picture,
    visual: { seq: 0, nowMs: 4800, layers: [] },
  });
  await tv.receive(visualPacket(1, 4800));
  const original = tv.visual.children[0];
  tv.advance(200);
  await tv.receive(visualPacket(1, 5200, 4800));
  assert.equal(tv.visual.children[0], original);
  tv.advance(601);
  assert.equal(tv.visual.children.length, 0);
});

test("a fresh pairing starts its own clock and a faster poll can advance a queued start", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame({
    ...picture,
    visual: { seq: 3, nowMs: 300000, layers: [] },
  });
  await tv.calls.at(-1).respond({}, 410);
  await tv.pair();
  await tv.pictureFrame({
    ...picture,
    visual: { seq: 0, nowMs: 100, layers: [] },
  });
  await tv.receive(visualPacket(1, 100, 350));
  tv.advance(100);
  assert.equal(tv.visual.children.length, 0);
  await tv.receive(visualPacket(1, 300, 350));
  tv.advance(50);
  const layer = tv.visual.children[0];
  assert.ok(layer);
  tv.advance(100);
  assert.deepEqual(tv.visual.children, [layer]);
});

test("visual replacements keep public text literal and cannot confirm the superseded occurrence", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  const initial = visualPacket(1, 5000, 5000, {
    ...focus,
    kind: "title",
    placement: "top",
    text: "<b>West</b>\nLight",
    name: "GM only",
  });
  await tv.calls.at(-1).respond(initial);
  const title = tv.visual.children[0].children[0];
  assert.equal(title.textContent, "<b>West</b>\nLight");
  assert.equal(title.children.length, 0);
  tv.tick();
  const edge = visualPacket(2, 5000, 5000, {
    ...focus,
    kind: "edge",
    icon: "bell",
  });
  await tv.calls.at(-1).respond({ ...picture, visual: edge.visual });
  assert.equal(tv.visual.children.length, 1);
  assert.equal(
    tv.visual.children[0].children[0].children[0].viewBox,
    "0 0 24 24",
  );
  tv.tick();
  await tv.calls.at(-1).respond(edge);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, []);
  tv.tick();
  await tv.calls.at(-1).respond(edge);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, [2]);
  await tv.receive({
    state: "visual",
    revision: 4,
    visual: { seq: 3, nowMs: 5000, layers: [] },
  });
  assert.equal(tv.visual.children.length, 0);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, []);
  assert.equal(tv.picture.hidden, false);
});

const card = {
  kind: "portrait",
  color: "#4ea2ce",
  placement: "left",
  durationMs: 1000,
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
};

function projectedCard(visualSeq, kind = "portrait") {
  return { ...card, kind, data: undefined, visualSeq };
}

function imageReads(tv) {
  return tv.calls.filter((c) => c.url.endsWith("/frame") && c.body.visualSeq);
}

function sendImage(read, data = Buffer.from(card.data, "base64")) {
  assert.equal(read.headers.Authorization, "Bearer tv-only");
  return read.respond(
    new Response(data, { headers: { "Content-Type": "image/png" } }),
  );
}

test("cards earn a receipt only after decoding and painting, and release their object URLs", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  const original = tv.picture.children[0];
  const work = Promise.withResolvers();
  tv.decode.work = work.promise;
  const signal = visualPacket(1, 5000, 5000, projectedCard(1));
  await tv.receive(signal);
  await sendImage(imageReads(tv)[0]);
  await tv.receive(signal);
  assert.equal(imageReads(tv).length, 1);
  assert.equal(tv.visual.children.length, 0);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, []);
  work.resolve();
  await setImmediate();
  const effect = tv.visual.children[0].children[0];
  const image = effect.children[0];
  assert.equal(effect.style.left, "5%");
  assert.match(image.src, /^blob:/);
  tv.tick();
  await tv.calls.at(-1).respond(signal);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, []);
  tv.tick();
  await tv.calls.at(-1).respond(signal);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, [1]);
  tv.advance(1000);
  assert.equal(tv.visual.children.length, 0);
  assert.equal(tv.revoked.filter((url) => url === image.src).length, 1);
  assert.equal(tv.picture.children[0], original);
});

test("a delayed image cannot appear after clear, expiry, replacement, decode failure or loss of the picture", async () => {
  for (const reason of ["clear", "expiry", "replace", "failed", "offline"]) {
    const tv = television(true);
    await tv.pair();
    await tv.pictureFrame(picture);
    const pictureUrl = tv.picture.children[0].src;
    const work = Promise.withResolvers();
    tv.decode.work = work.promise;
    const signal = visualPacket(1, 5000, 5000, projectedCard(1, "image"));
    await tv.receive(signal);
    await sendImage(imageReads(tv)[0]);
    const revoked = tv.revoked.length;
    if (reason === "clear") {
      await tv.receive({
        state: "visual",
        revision: 4,
        visual: { seq: 2, nowMs: 5000, layers: [] },
      });
    } else if (reason === "expiry") {
      tv.advance(1001, false); // expiry callback is suspended too
    } else if (reason === "replace") {
      await tv.receive(visualPacket(2, 5000));
    } else if (reason === "failed") {
      work.reject(new Error("Bad pixels"));
    } else {
      await tv.calls.at(-1).fail();
    }
    work.resolve();
    await setImmediate();
    assert.equal(
      tv.visual.children.length,
      reason === "replace" ? 1 : 0,
      reason,
    );
    // Disconnect also releases the base picture.
    assert.equal(
      tv.revoked.slice(revoked).filter((url) => url !== pictureUrl).length,
      1,
      reason,
    );
    if (reason === "offline") continue;
    tv.paint();
    await tv.calls.at(-1).respond(signal);
    assert.ok(!tv.calls.at(-1).body.visualLayers.includes(1), reason);
    if (reason === "replace")
      assert.deepEqual(tv.calls.at(-1).body.visualLayers, [2]);
  }
});

function cardGroup() {
  return snapshot(
    12,
    Array.from({ length: 12 }, (_, i) =>
      timedLayer(i + 1, 5000, { ...projectedCard(i + 1), durationMs: 30000 }),
    ),
  );
}

test("a group of 12 cards fetches two at a time and reports each painted or failed occurrence", async () => {
  for (const failed of [0, 7]) {
    const tv = television(true);
    await tv.pair();
    await tv.pictureFrame(picture);
    const packet = cardGroup();
    await tv.receive(packet);
    const poll = () => tv.calls.filter((c) => c.url.endsWith("/poll")).at(-1);
    const painted = [];
    const image = Buffer.alloc(512 * 1024);
    Buffer.from(card.data, "base64").copy(image);
    for (let i = 0; i < 12; i++) {
      const reads = imageReads(tv);
      assert.equal(reads.length, Math.min(12, i + 2));
      assert.equal(reads[i].body.visualSeq, i + 1);
      if (failed === i + 1) {
        const work = Promise.withResolvers();
        tv.decode.work = work.promise;
        await sendImage(reads[i], image);
        work.reject(Error("Cannot decode"));
        tv.decode.work = Promise.resolve();
        await setImmediate();
      } else {
        await sendImage(reads[i], image);
        painted.push(i + 1);
      }
      tv.paint();
      await poll().respond(packet);
      assert.deepEqual(poll().body.visualLayers, painted);
      assert.ok(Buffer.byteLength(JSON.stringify(poll().body)) <= 1024);
    }
    assert.equal(imageReads(tv).length, 12);
    assert.equal(tv.visual.children.length, failed ? 11 : 12);
    assert.deepEqual(poll().body.visualFailed, failed ? [failed] : []);
    await poll().respond({ state: "blank", revision: 5 });
    assert.equal(tv.visual.children.length, 0);
    assert.equal(tv.revoked.length, 13);
    tv.stop();
  }
});

test("Blank clears queued image transfers as well as both active reads", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  await tv.receive(cardGroup());
  const reads = imageReads(tv);
  assert.equal(reads.length, 2);
  await tv.receive({ state: "blank", revision: 5 });
  for (const read of reads) {
    assert.equal(read.signal.aborted, true);
    await sendImage(read);
  }
  assert.equal(imageReads(tv).length, 2);
  assert.equal(tv.visual.children.length, 0);
  tv.stop();
});

test("malformed cards cannot fetch external artwork, decode oversized rasters or disrupt a picture", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  const original = tv.picture.children[0];
  const wide = Buffer.from(card.data, "base64");
  wide.writeUInt32BE(513, 16);
  let seq = 0;
  for (const data of [
    "https://example.invalid/image",
    "iVBORw0KGgoAAAANSUhEUg!!!",
    wide.toString("base64"),
    card.data.repeat(16000),
  ]) {
    const signal = visualPacket(++seq, 5000, 5000, { ...card, data });
    await tv.receive(signal);
    await tv.receive(signal);
    assert.equal(tv.visual.children.length, 0);
    assert.deepEqual(tv.calls.at(-1).body.visualLayers, []);
    assert.equal(tv.picture.children[0], original);
  }
  assert.equal(imageReads(tv).length, 0);
  await tv.receive(visualPacket(++seq, 5000, 5000, projectedCard(seq + 1)));
  assert.equal(imageReads(tv).length, 0);
  for (const bytes of [wide, Buffer.alloc(1_100_001)]) {
    const packet = visualPacket(++seq, 5000, 5000, projectedCard(seq));
    await tv.receive(packet);
    await sendImage(imageReads(tv).at(-1), bytes);
    await tv.receive(packet);
    assert.equal(tv.visual.children.length, 0);
    assert.deepEqual(tv.calls.at(-1).body.visualFailed, [seq]);
    assert.equal(tv.picture.children[0], original);
  }
});

test("the shared renderer ignores unknown effects and malformed display fields", () => {
  const { visual } = television(true);
  for (const invalid of [
    ...[
      "__proto__",
      "constructor",
      "toString",
      "highlight",
      ["focus"],
      null,
    ].map((kind) => ({ kind })),
    ...[null, 0, 999, 30001, 1000.5, "1000"].map((durationMs) => ({
      durationMs,
    })),
    { color: [focus.color] },
    { strength: 50 },
    { flash: true },
    { kind: "rain", flash: false },
    { kind: "title", placement: "top", text: "a\nb\nc" },
    { kind: "title", placement: "top", text: "a\tb" },
  ]) {
    const stop = renderVisualCue(visual, { ...focus, ...invalid });
    assert.equal(visual.children.length, 0, JSON.stringify(invalid));
    stop();
  }
  const stop = renderVisualCue(visual, focus);
  assert.equal(visual.children.length, 1);
  stop();
  assert.equal(visual.children.length, 0);
});

test("removing an effect cancels animations on all its descendants", () => {
  const { visual } = television(true);
  const stop = renderVisualCue(visual, weatherLayer(1, "mist").cue);
  const [layer] = visual.children;
  const cancelled = [];
  layer.getAnimations = ({ subtree }) => {
    assert.equal(subtree, true);
    return ["bank", "wisps"].map((part) => ({
      cancel: () => cancelled.push(part),
    }));
  };
  stop();
  assert.deepEqual(cancelled, ["bank", "wisps"]);
  assert.equal(visual.children.length, 0);
});

test("a display without either WebGL path starts animated CSS weather immediately", () => {
  const { visual } = television(true);
  const doc = visual.ownerDocument;
  doc.defaultView.WebGLRenderingContext = class {};
  doc.defaultView.ResizeObserver = class {};
  const create = doc.createElement.bind(doc);
  const attempts = [];
  doc.createElement = (tag) => {
    if (tag !== "canvas") return create(tag);
    return {
      getContext(type, options) {
        attempts.push([type, options.failIfMajorPerformanceCaveat]);
        return null;
      },
    };
  };
  const stop = renderVisualCue(visual, weatherLayer(1, "rain", 70).cue);
  assert.deepEqual(attempts, [
    ["webgl", true],
    ["webgl", false],
  ]);
  const [rain] = visual.children[0].children;
  assert.match(rain.style.backgroundImage, /radial-gradient/);
  assert.equal(rain.animated, true);
  stop();
  assert.equal(visual.children.length, 0);
});

test("rain, rolling mist and thunder animate unless the display prefers reduced motion", async () => {
  for (const reduced of [true, false]) {
    const tv = television(true, reduced);
    await tv.pair();
    await tv.pictureFrame(picture);
    for (const [i, kind] of ["rain", "mist", "thunder"].entries()) {
      const now = 5000 + 1000 * i;
      const packet = visualPacket(i + 1, now, now, {
        kind,
        color: "#b5dcff",
        durationMs: 1000,
      });
      await tv.receive(packet);
      await tv.receive(packet);
      assert.deepEqual(tv.calls.at(-1).body.visualLayers, [i + 1]);
      assert.equal(tv.visual.children.length, 1);
      const layer = tv.visual.children[0];
      assert.equal(layer.style.pointerEvents, "none");
      assert.equal(
        layer.children.length,
        kind === "thunder" && !reduced ? 2 : 1,
      );
      const surface = layer.children[0];
      assert.match(
        surface.style.backgroundImage ?? surface.style.background,
        /radial-gradient/,
      );
      assert.equal(!!surface.animated, !reduced);
      if (kind === "mist") {
        const [wisps] = surface.children;
        assert.match(wisps.style.backgroundImage, /radial-gradient/);
        assert.equal(!!wisps.animated, !reduced);
        if (!reduced) {
          assert.notEqual(
            wisps.animation.options.duration,
            surface.animation.options.duration,
          );
          assert.match(wisps.animation.keyframes[1].transform, /scaleY/);
        }
      }
      if (kind === "thunder") {
        const [bolt] = surface.children;
        assert.equal(bolt.viewBox, "0 0 120 160");
        assert.ok(bolt.children.length >= 2);
        if (!reduced) assert.ok(surface.animation.options.duration >= 4000);
      }
      tv.advance(1000);
      assert.equal(tv.visual.children.length, 0);
    }
  }
});

test("waves slosh in from both sides in turn, respect reduced motion and leave other weather in place", async () => {
  for (const reduced of [true, false]) {
    const tv = television(true, reduced);
    await tv.pair();
    await tv.pictureFrame(picture);
    const layers = ["rain", "mist", "thunder"].map((kind, i) =>
      weatherLayer(i + 1, kind),
    );
    const waves = weatherLayer(4, "waves", 75, 5000, 6000);
    const packet = snapshot(5, [
      ...layers,
      waves,
      timedLayer(5, 5000, { ...focus, durationMs: 5000 }),
    ]);
    await tv.receive(packet);
    await tv.receive(packet);
    assert.deepEqual(tv.calls.at(-1).body.visualLayers, [1, 2, 3, 4, 5]);
    const [wave, ...others] = tv.visual.children;
    assert.equal(others.length, 4);
    const [surface] = wave.children;
    const sloshes = surface.children;
    assert.equal(sloshes.length, 3);
    const sides = sloshes.map((slosh) => slosh.style.transformOrigin);
    assert.deepEqual(sides, ["0% 75%", "100% 75%", "0% 75%"]);
    const starts = sloshes.map((slosh) => {
      assert.ok(slosh.children[0].fill.startsWith(waves.cue.color));
      assert.equal(!!slosh.animated, !reduced);
      if (reduced) return;
      const { keyframes, options } = slosh.animation;
      assert.equal(options.iterations, Infinity);
      // Every slosh is hidden at both ends, so the loop does not show.
      assert.equal(keyframes[0].opacity, 0);
      assert.equal(keyframes.at(-1).opacity, 0);
      return keyframes.find((k) => k.opacity === 1).offset;
    });
    if (!reduced) assert.equal(new Set(starts).size, sloshes.length);
    tv.advance(1000);
    assert.deepEqual(tv.visual.children, others);
  }
});

test("thunder has one bounded scene flash per strike and can animate the bolt alone", () => {
  const { visual } = television(true);
  const cue = weatherLayer(1, "thunder").cue;
  const stop = renderVisualCue(visual, cue);
  const [layer] = visual.children;
  const [bolt, wash] = layer.children;
  assert.equal(wash["data-weather-flash"], "");
  assert.equal(wash.style.inset, "0");
  assert.equal(wash.style.opacity, "0");
  assert.deepEqual(wash.animation.options, bolt.animation.options);
  const { keyframes, options } = wash.animation;
  assert.ok(keyframes.every((k) => k.opacity >= 0 && k.opacity <= 0.14));
  const flashes = keyframes.filter((k) => k.opacity > 0);
  assert.deepEqual(
    flashes.map((k) => k.offset),
    bolt.animation.keyframes
      .filter((k) => k.opacity === 1)
      .map((k) => k.offset),
  );
  assert.equal(flashes.length, 2);
  assert.ok((flashes[1].offset - flashes[0].offset) * options.duration >= 4000);
  const dim = Number(layer.style.opacity);
  stop.setStrength(100);
  assert.ok(
    Number(layer.style.opacity) > dim && Number(layer.style.opacity) <= 1,
  );
  assert.equal(wash.animation.keyframes, keyframes);
  stop();
  const noFlash = renderVisualCue(visual, { ...cue, flash: false });
  assert.equal(visual.children[0].children.length, 1);
  assert.deepEqual(visual.children[0].children[0].animation, bolt.animation);
  noFlash();
  const reduced = renderVisualCue(visual, { ...cue, flash: true }, true);
  assert.equal(visual.children[0].children.length, 1);
  assert.equal(visual.children[0].children[0].animation, undefined);
  reduced();
  renderVisualCue(visual, { ...cue, flash: "false" });
  assert.equal(visual.children.length, 0);
});

test("overlapping thunder cues can animate several bolts but only one screen flash", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  const quiet = weatherLayer(1, "thunder");
  quiet.cue.flash = false;
  const storm = weatherLayer(2, "thunder");
  const strike = weatherLayer(3, "thunder");
  await tv.receive(snapshot(3, [quiet, storm, strike]));
  const [bolt, flash, cloud] = tv.visual.children;
  assert.equal(cloud.children.length, 1);
  assert.equal(flash.children[1]["data-weather-flash"], "");
  assert.equal(bolt.children.length, 1);
  const animation = bolt.children[0].animation;
  assert.ok(animation);
  await tv.receive(snapshot(4, [strike]));
  assert.deepEqual(tv.visual.children, [bolt]);
  assert.equal(bolt.children[0].animation, animation);
  await tv.receive(snapshot(5, [strike, weatherLayer(5, "thunder")]));
  assert.equal(tv.visual.children[0].children[1]["data-weather-flash"], "");
  assert.equal(tv.visual.children[1], bolt);
});

test("repeated snapshots and independent weather changes cannot retrigger a thunder flash", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  const thunder = weatherLayer(1, "thunder", 60);
  const rain = weatherLayer(2, "rain");
  const first = snapshot(1, [thunder]);
  await tv.receive(first);
  const [bolt] = tv.visual.children;
  const animation = bolt.children[1].animation;
  await tv.receive(first);
  await tv.receive(snapshot(2, [thunder, rain]));
  assert.equal(tv.visual.children[1].children[1].animation, animation);
  await tv.receive(snapshot(3, [rain]));
  await tv.receive(first);
  assert.ok(!tv.visual.children.includes(bolt));
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, [2]);
});

test("an invalid recipe fails its own sequence without suppressing rain or painting later", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame({
    ...picture,
    visual: { seq: 0, nowMs: 5000, layers: [] },
  });
  const rain = weatherLayer(1, "rain"),
    bad = weatherLayer(2, "atmosphere");
  bad.cue.recipe.layers[0].shape = "unknown";
  const message = snapshot(2, [rain, bad]);
  await tv.receive(message);
  await tv.receive(message);
  assert.deepEqual(tv.calls.at(-1).body.visualFailed, [2]);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, [1]);
  const next = snapshot(3, [rain, weatherLayer(3, "atmosphere")]);
  await tv.receive(next);
  await tv.receive(next);
  assert.deepEqual(tv.calls.at(-1).body.visualFailed, []);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, [1, 3]);
});

function artworkLayer(seq) {
  const layer = weatherLayer(seq, "atmosphere");
  layer.cue.recipe.version = 3;
  layer.cue.recipe.layers.push({ renderer: "artwork", opacity: 40 });
  layer.cue.visualSeq = seq;
  return layer;
}

test("artwork previews apply strength during decode and after painting without restarting", async () => {
  const tv = television(true);
  const pending = Promise.withResolvers();
  tv.decode.work = pending.promise;
  const { cue } = artworkLayer(1);
  delete cue.visualSeq;
  const stop = renderVisualCue(tv.visual, { ...cue, data: card.data });
  stop.setStrength(38);
  assert.equal(tv.visual.children.length, 0);
  pending.resolve();
  await setImmediate();
  const [layer] = tv.visual.children;
  assert.equal(layer.style.opacity, "0.38");
  stop.setStrength(77);
  assert.equal(layer.style.opacity, "0.77");
  assert.equal(tv.visual.children[0], layer);
  stop();
  assert.equal(tv.visual.children.length, 0);
});

test("a held artwork composition waits for all layers and two frames, reading the rendition once", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame({
    ...picture,
    visual: { seq: 0, nowMs: 5000, layers: [] },
  });
  const packet = snapshot(1, [artworkLayer(1)]);
  await tv.receive(packet);
  const reads = () => imageReads(tv);
  const polls = () => tv.calls.filter((c) => c.url.endsWith("/poll"));
  assert.deepEqual(reads()[0].body, {
    visualSeq: 1,
    frame: picture.frame,
    revision: picture.revision,
  });
  const pending = Promise.withResolvers();
  tv.decode.work = pending.promise;
  await reads()[0].respond(
    new Response(Buffer.from(card.data, "base64"), {
      headers: { "Content-Type": "image/png" },
    }),
  );
  await polls().at(-1).respond(packet);
  assert.equal(reads().length, 1);
  assert.deepEqual(polls().at(-1).body.visualLayers, []);
  assert.ok(
    !tv.visual.children.some((el) => el["data-effect"] === "atmosphere"),
  );
  pending.resolve();
  await setImmediate();
  assert.equal(tv.visual.children[0]["data-effect"], "atmosphere");
  tv.tick();
  await polls().at(-1).respond(packet);
  assert.deepEqual(polls().at(-1).body.visualLayers, []);
  tv.tick();
  await polls().at(-1).respond(packet);
  assert.deepEqual(polls().at(-1).body.visualLayers, [1]);
  await polls().at(-1).respond(snapshot(2, []));
  assert.ok(tv.revoked.includes("blob:2"));
  assert.equal(reads().length, 1);
});

test("Blank, replacement and expiry cancel artwork preparation and discard late bytes", async () => {
  for (const mode of ["blank", "replace", "expire", "unavailable", "stale"]) {
    const tv = television(true);
    await tv.pair();
    await tv.pictureFrame({
      ...picture,
      visual: { seq: 0, nowMs: 5000, layers: [] },
    });
    const packet = snapshot(1, [artworkLayer(1)]);
    await tv.receive(packet);
    const read = imageReads(tv)[0];
    const poll = () => tv.calls.filter((c) => c.url.endsWith("/poll")).at(-1);
    if (mode === "blank") await poll().respond({ state: "blank", revision: 5 });
    if (mode === "replace")
      await poll().respond(snapshot(2, [weatherLayer(2, "rain")]));
    if (mode === "expire") tv.tick(5001);
    if (mode === "unavailable" || mode === "stale") {
      await read.respond(
        new Response(null, { status: mode === "stale" ? 409 : 404 }),
      );
      if (mode === "stale") {
        await poll().respond(packet);
        assert.deepEqual(poll().body.visualFailed, []);
        assert.equal(
          imageReads(tv).length,
          1,
          "never retry on the same revision",
        );
        tv.advance(4000);
        await setImmediate();
      }
      await poll().respond(packet);
      assert.deepEqual(poll().body.visualFailed, [1]);
      assert.equal(tv.picture.hidden, false);
    } else {
      assert.ok(read.signal.aborted, mode);
      await read.respond(
        new Response(Buffer.from(card.data, "base64"), {
          headers: { "Content-Type": "image/png" },
        }),
      );
    }
    tv.paint();
    assert.ok(
      !tv.visual.children.some((el) => el["data-effect"] === "atmosphere"),
      mode,
    );
    if (mode === "replace")
      assert.equal(tv.visual.children[0]["data-effect"], "rain");
    tv.stop();
  }
});

test("private weather strength changes preserve the animation, default to 50 and reject invalid levels", () => {
  const { visual } = television(true);
  for (const kind of screenEffects.weatherKinds) {
    const cue = weatherLayer(1, kind).cue;
    const remove = renderVisualCue(visual, cue);
    const [layer] = visual.children;
    const [surface] = layer.children;
    const { animation } = surface;
    const values = () => [{ ...surface.style }, { ...layer.style }];
    const normal = values();
    remove.setStrength(50);
    assert.deepEqual(values(), normal);
    remove.setStrength(1);
    const light = values();
    remove.setStrength(100);
    const heavy = values();
    assert.notDeepEqual(light, normal);
    assert.notDeepEqual(heavy, normal);
    assert.notDeepEqual(light, heavy);
    assert.equal(visual.children[0], layer);
    assert.equal(layer.children[0], surface);
    assert.equal(surface.animation, animation);
    remove();
    assert.equal(visual.children.length, 0, kind);
    for (const strength of [0, 101, -1, 25.5, "90", null]) {
      renderVisualCue(visual, { ...cue, strength });
      assert.equal(visual.children.length, 0);
    }
  }
});

test("three weather layers start, confirm, change and expire independently under a foreground cue", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  const signal = timedLayer(4, 5000, { ...focus, durationMs: 8000 });
  const rain = weatherLayer(1, "rain", 80);
  const mist = weatherLayer(2, "mist", 30);
  const thunder = weatherLayer(3, "thunder", 70, 5250, 6250);
  const start = snapshot(4, [rain, mist, thunder, signal]);
  await tv.receive(start);
  const [fog, drops, ring] = tv.visual.children;
  assert.equal(tv.visual.children.length, 3);
  await tv.receive(start);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, [1, 2, 4]);
  tv.tick(250);
  const [lightning] = tv.visual.children;
  assert.deepEqual(tv.visual.children, [lightning, fog, drops, ring]);
  await tv.receive(start);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, [1, 2, 4]);
  await tv.receive(start);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, [1, 2, 3, 4]);
  assert.equal(tv.calls.at(-1).body.visualSeq, 4);
  const drizzle = weatherLayer(5, "rain", 15, 5250);
  const update = snapshot(5, [mist, thunder, signal, drizzle]);
  await tv.receive(update);
  const [light] = tv.visual.children;
  assert.notEqual(light, drops);
  assert.notEqual(
    light.children[0].style.backgroundSize,
    drops.children[0].style.backgroundSize,
  );
  assert.deepEqual(tv.visual.children, [light, lightning, fog, ring]);
  await tv.receive(snapshot(6, [thunder, signal, drizzle]));
  assert.deepEqual(tv.visual.children, [light, lightning, ring]);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, [3, 4, 5]);
  tv.advance(1000);
  await tv.receive(update); // older snapshot cannot restore fog or the expired strike
  assert.deepEqual(tv.visual.children, [light, ring]);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, [4, 5]);
  await tv.receive(snapshot(7, [signal]));
  assert.deepEqual(tv.visual.children, [ring]);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, [4]);
});

test("duplicate kinds have independent clocks, receipts and same-sequence withdrawals", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  const layers = [
    weatherLayer(1, "rain", 80),
    weatherLayer(2, "rain", 10),
    weatherLayer(3, "atmosphere", 50, 5000, 6000),
    weatherLayer(4, "atmosphere", 80),
    timedLayer(5, 5000, { ...focus, durationMs: 3000 }),
    timedLayer(6, 5000, { ...focus, durationMs: 4500 }),
  ];
  const first = snapshot(6, layers);
  await tv.receive(first);
  await tv.receive(first);
  const nodes = tv.visual.children.slice();
  assert.deepEqual(
    nodes.map((node) => node["data-effect"]),
    ["atmosphere", "atmosphere", "rain", "rain", "focus", "focus"],
  );
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, [1, 2, 3, 4, 5, 6]);
  await tv.receive(
    snapshot(
      6,
      layers.filter(({ seq }) => seq !== 2 && seq !== 5),
    ),
  );
  await tv.receive(first);
  assert.deepEqual(tv.visual.children, [
    nodes[0],
    nodes[1],
    nodes[3],
    nodes[5],
  ]);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, [1, 3, 4, 6]);
  tv.advance(1100);
  await tv.receive(first);
  assert.deepEqual(tv.visual.children, [nodes[0], nodes[3], nodes[5]]);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, [1, 4, 6]);
  await tv.receive(snapshot(7, []));
  assert.equal(tv.visual.children.length, 0);
});

test("the display accepts twelve simultaneous occurrences, including repeated waves", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  const layers = Array.from({ length: 12 }, (_, i) =>
    weatherLayer(i + 1, "waves", (i + 1) * 8),
  );
  const message = snapshot(12, layers);
  await tv.receive(message);
  await tv.receive(message);
  assert.equal(tv.visual.children.length, 12);
  assert.deepEqual(
    tv.calls.at(-1).body.visualLayers,
    layers.map(({ seq }) => seq),
  );
  await tv.receive(snapshot(13, []));
  assert.equal(tv.visual.children.length, 0);
});

test("layered weather never replays after hiding or accepts a delayed start from a previous picture", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  const rain = weatherLayer(1, "rain");
  const fog = weatherLayer(2, "mist");
  const bolt = weatherLayer(3, "thunder", 40, 5500);
  const first = snapshot(3, [rain, fog, bolt]);
  await tv.receive(first);
  assert.equal(tv.visual.children.length, 2);
  tv.document.hidden = true;
  tv.document.dispatchEvent(new Event("visibilitychange"));
  tv.advance(500);
  assert.equal(tv.visual.children.length, 0);
  tv.document.hidden = false;
  tv.document.dispatchEvent(new Event("visibilitychange"));
  await tv.pictureFrame({ ...picture, revision: 6, visual: first.visual });
  await tv.receive({ ...first, revision: 6 });
  const retained = snapshot(4, [rain, fog]);
  await tv.receive({ ...retained, revision: 6 });
  assert.equal(tv.visual.children.length, 0);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, []);
});

test("malformed, stale or oversized snapshots and invalid durations never earn a receipt", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  const bad = [
    [weatherLayer(3, "rain"), weatherLayer(2, "mist")],
    [weatherLayer(4, "mist"), weatherLayer(4, "rain")],
    [{ ...weatherLayer(5, "rain"), cue: focus }],
    [weatherLayer(6, "thunder", 101)],
    [weatherLayer(7, "mist", 20, 5000, 5200)],
    [weatherLayer(8, "rain", 50, 5000, 37000)],
    [weatherLayer(9, "mist", 60, 0)],
    [weatherLayer(11, "rain")],
    [null],
    "rain",
    Array.from({ length: 13 }, (_, i) => weatherLayer(i + 1, "rain")),
  ];
  for (const [i, layers] of bad.entries()) {
    await tv.receive(snapshot(i + 3, layers));
    assert.equal(tv.visual.children.length, 0, "invalid snapshot " + i);
    assert.deepEqual(tv.calls.at(-1).body.visualLayers, []);
  }
});

test("sustained weather sits behind a timed effect with independent starts, receipts and clears", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  const visual = visualPacket(1, 5000);
  await tv.receive(visual);
  const [ring] = tv.visual.children;
  const dropsLayer = weatherLayer(2, "rain", 50, 5250);
  const rain = snapshot(2, [...visual.visual.layers, dropsLayer]);
  await tv.receive(rain);
  tv.advance(249);
  assert.deepEqual(tv.visual.children, [ring]);
  tv.tick(1);
  const [drops] = tv.visual.children;
  assert.deepEqual(tv.visual.children, [drops, ring]);
  await tv.calls.at(-1).respond(rain);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, [1]);
  tv.tick();
  await tv.receive(rain);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, [1, 2]);

  // A foreground clear and a fresh start leave the held occurrence intact.
  await tv.receive(snapshot(3, [dropsLayer], 5250));
  assert.deepEqual(tv.visual.children, [drops]);
  tv.advance(3000);
  assert.deepEqual(tv.visual.children, [drops]);
  const nextFocus = timedLayer(4, 8250);
  const next = snapshot(4, [dropsLayer, nextFocus], 8250);
  await tv.receive(next);
  const [, second] = tv.visual.children;
  assert.deepEqual(tv.visual.children, [drops, second]);
  const mist = snapshot(
    5,
    [nextFocus, weatherLayer(5, "mist", 50, 8250)],
    8250,
  );
  await tv.receive(mist);
  const [cloud] = tv.visual.children;
  assert.notEqual(drops, cloud);
  assert.deepEqual(tv.visual.children, [cloud, second]);
  await tv.receive(next);
  assert.deepEqual(tv.visual.children, [cloud, second]);
  await tv.receive(snapshot(6, [nextFocus], 8250));
  assert.deepEqual(tv.visual.children, [second]);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, [4]);
  await tv.receive(mist);
  assert.deepEqual(tv.visual.children, [second]);
  tv.advance(1000);
  assert.equal(tv.visual.children.length, 0);
});

test("sustained weather has a five-second start window but continues after a successful paint", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame({ ...picture, visual: snapshot(0, []).visual });
  tv.advance(5100);
  await tv.receive(snapshot(1, [weatherLayer(1, "rain")]));
  assert.equal(tv.visual.children.length, 0);
  assert.equal(tv.calls.at(-1).body.visualSeq, 1);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, []);
  const held = weatherLayer(2, "mist", 50, 10100);
  await tv.receive(snapshot(2, [held], 10100));
  const [mist] = tv.visual.children;
  tv.advance(5100);
  await tv.receive(snapshot(2, [held], 15200));
  assert.deepEqual(tv.visual.children, [mist]);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, [2]);
});

test("sustained weather cannot hold arbitrary effects, restart after stop or outlive picture approval", async () => {
  const tv = television(true, true);
  await tv.pair();
  await tv.pictureFrame(picture);
  await tv.receive(snapshot(1, [weatherLayer(1, "rain", 50, 5250)]));
  await tv.receive(snapshot(2, []));
  tv.advance(250);
  assert.equal(tv.visual.children.length, 0);
  await tv.receive(snapshot(3, [{ seq: 3, startMs: 5000, cue: focus }]));
  assert.equal(tv.visual.children.length, 0);
  await tv.receive(
    snapshot(5, [timedLayer(4, 5250), weatherLayer(5, "mist", 50, 5250)], 5250),
  );
  assert.equal(tv.visual.children.length, 2);
  tv.advance(1000);
  const [layer] = tv.visual.children;
  assert.equal(tv.visual.children.length, 1);
  assert.equal(layer.children[0].animated, undefined);
  tv.advance(13751);
  assert.ok(tv.picture.hidden);
  assert.equal(tv.visual.children.length, 0);
});

test("camera cuts keep a title, held mist and timed thunder on their original clocks", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  const title = { ...focus, kind: "title", placement: "top", text: "Dawn" };
  const mist = weatherLayer(1, "mist");
  const bolt = weatherLayer(2, "thunder", 60, 5000, 6000);
  const packet = snapshot(3, [mist, bolt, timedLayer(3, 5250, title)]);
  await tv.receive(packet);
  const [lightning, fog] = tv.visual.children;
  const flash = lightning.children[1].animation;
  tv.advance(100);
  await tv.calls
    .at(-1)
    .respond(cameraFrame(5, { ...packet.visual, nowMs: 5100 }));
  tv.advance(150);
  const caption = tv.visual.children[2];
  assert.equal(caption.children[0].textContent, "Dawn");
  await tv.calls.at(-1).respond(png);
  await tv.receive({ valid: true });
  const poll = tv.calls.at(-1).body;
  assert.equal(poll.ack, 5);
  assert.deepEqual(poll.visualLayers, [1, 2, 3]);
  assert.equal(tv.visual.children[0], lightning);
  assert.equal(lightning.children[1].animation, flash);
  assert.equal(tv.visual.children[1], fog);
  assert.equal(tv.visual.children[2], caption);
  tv.advance(750);
  assert.deepEqual(tv.visual.children, [fog, caption]);
  tv.advance(250);
  assert.deepEqual(tv.visual.children, [fog]);
  await tv.calls.at(-1).respond(
    cameraFrame(6, {
      seq: 4,
      nowMs: 6250,
      layers: [],
    }),
  );
  assert.equal(tv.visual.children.length, 0, "stop takes effect before decode");
});

test("a map highlight follows the confirmed picture, hides offscreen and returns without a new pulse", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  const first = visualPacket(1, 5000);
  await tv.receive(first);
  const [layer] = tv.visual.children;
  const ring = layer.children[0];
  const pulse = ring.animation;
  const next = {
    ...first.visual,
    nowMs: 5064,
    layers: [timedLayer(1, 5000, { ...focus, center: [0.5, 0.5] })],
  };
  tv.advance(64);
  await tv.calls.at(-1).respond(png, 200, cameraFrame(5, next));
  assert.equal(ring.style.left, "25%", "no move until confirmation");
  await tv.receive({ valid: true });
  assert.equal(ring.style.left, "50%");
  assert.equal(ring.style.top, "50%");
  tv.advance(64);
  await tv.pictureFrame(
    cameraFrame(6, {
      ...next,
      nowMs: 5128,
      layers: [{ ...next.layers[0], cue: undefined, hiddenFocus: true }],
    }),
  );
  assert.equal(ring.style.visibility, "hidden");
  tv.advance(372);
  await tv.pictureFrame(cameraFrame(7, { ...first.visual, nowMs: 5500 }));
  assert.equal(tv.visual.children[0], layer);
  assert.equal(ring.style.visibility, "");
  assert.equal(ring.style.left, "25%");
  assert.equal(ring.animation, pulse);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, [1]);
  tv.advance(500);
  assert.equal(tv.visual.children.length, 0);
});

test("stale images wait for a surviving play on an acknowledged camera frame without restarting the clock", async () => {
  for (const mode of ["early", "during", "withdrawn"]) {
    const tv = television(true);
    await tv.pair();
    await tv.pictureFrame(picture);
    const packet = visualPacket(1, 5000, 5000, projectedCard(1));
    await tv.receive(packet);
    const [stale] = imageReads(tv);
    const poll = () => tv.calls.filter((c) => c.url.endsWith("/poll")).at(-1);
    tv.advance(100);
    if (mode === "early") await stale.respond({}, 409);
    const pan = cameraFrame(5, { ...packet.visual, nowMs: 5100 });
    await poll().respond(png, 200, pan);
    if (mode !== "early") await stale.respond({}, 409);
    assert.equal(imageReads(tv).length, 1);
    tv.advance(150);
    await tv.receive({ valid: true });
    assert.equal(poll().body.ack, 5);
    assert.deepEqual(poll().body.visualFailed, []);
    assert.equal(
      imageReads(tv).length,
      1,
      "sending ACK does not authorise reads",
    );
    const update = { ...packet, revision: 5 };
    if (mode === "withdrawn") {
      await poll().respond({
        ...update,
        visual: { seq: 2, nowMs: 5250, layers: [] },
      });
      assert.equal(stale.signal.aborted, true);
      assert.equal(imageReads(tv).length, 1);
      continue;
    }
    await poll().respond(update);
    assert.deepEqual(imageReads(tv)[1].body, {
      frame: "map-5",
      revision: 5,
      visualSeq: 1,
    });
    await sendImage(imageReads(tv)[1]);
    tv.paint();
    await poll().respond(update);
    assert.deepEqual(poll().body.visualLayers, [1]);
    assert.deepEqual(poll().body.visualFailed, []);
    tv.advance(749);
    assert.equal(tv.visual.children.length, 1);
    tv.advance(1);
    assert.equal(tv.visual.children.length, 0);
  }
});

test("camera approval retains a decoding portrait without resending artwork or defeating revocation", async () => {
  const tv = television(true, true);
  await tv.pair();
  await tv.pictureFrame(picture);
  const pending = Promise.withResolvers();
  tv.decode.work = pending.promise;
  const signal = visualPacket(1, 5000, 5000, projectedCard(1));
  await tv.receive(signal);
  await sendImage(imageReads(tv)[0]);
  tv.decode.work = Promise.resolve();
  const renewal = signal.visual;
  await tv.pictureFrame(cameraFrame(5, renewal));
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, []);
  pending.resolve();
  await setImmediate();
  const [portrait] = tv.visual.children;
  assert.equal(portrait.children[0].children[0].src, "blob:2");
  await tv.pictureFrame(cameraFrame(6, renewal));
  assert.equal(tv.visual.children[0], portrait);
  assert.equal(imageReads(tv).length, 1);
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, [1]);
  await tv.calls.at(-1).respond(cameraFrame(7, { ...renewal, layers: [] }));
  assert.equal(tv.visual.children.length, 0);
  assert.ok(tv.revoked.includes("blob:2"));
});

test("camera frames wait for approval to start a new cue and discard it if confirmation arrives too late", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  for (const seq of [1, 2]) {
    const start = 5000 + seq * 1000;
    await tv.calls
      .at(-1)
      .respond(png, 200, cameraFrame(4 + seq, visualPacket(seq, start).visual));
    assert.equal(tv.visual.children.length, 0);
    if (seq === 2) tv.advance(1000);
    await tv.receive({ valid: true });
    assert.equal(tv.visual.children.length, seq === 1 ? 1 : 0);
    if (seq === 1) tv.advance(1000);
  }
  assert.deepEqual(tv.calls.at(-1).body.visualLayers, []);
});

test("ordinary redraw holds only the picture, and Blank, hiding or a disconnect remove visuals without replay", async () => {
  for (const reason of ["redraw", "hidden", "offline", "blank", "replace"]) {
    const tv = television(true);
    await tv.pair();
    await tv.pictureFrame(picture);
    const first = snapshot(2, [
      timedLayer(1, 5000, { ...focus, durationMs: 8000 }),
      weatherLayer(2, "rain"),
    ]);
    await tv.receive(first);
    assert.equal(tv.visual.children.length, 2);
    if (reason === "redraw") {
      await tv.calls.at(-1).respond({ retryPicture: picture.revision }, 409);
      assert.equal(tv.picture.hidden, false);
    } else if (reason === "hidden") {
      tv.document.hidden = true;
      tv.document.dispatchEvent(new Event("visibilitychange"));
      tv.document.hidden = false;
      tv.document.dispatchEvent(new Event("visibilitychange"));
    } else if (reason === "offline") {
      await tv.calls.at(-1).fail();
      tv.advance(2000);
    } else if (reason === "blank") {
      await tv.receive({ state: "blank", revision: 5 });
    } else {
      await tv.calls.at(-1).respond({ ...picture, revision: 5 });
      assert.equal(tv.visual.children.length, 0); // before decode
      assert.equal(tv.calls.at(-1).url, "/api/screen/v3/frame");
      continue;
    }
    assert.equal(tv.visual.children.length, 0, reason);
    assert.deepEqual(tv.calls.at(-1).body.visualLayers, []);
    await tv.pictureFrame({ ...picture, revision: 6, visual: first.visual });
    await tv.receive({ ...first, revision: 6 });
    assert.equal(tv.visual.children.length, 0, reason);
    assert.equal(tv.picture.hidden, false);
    await tv.pictureFrame(cameraFrame(7, first.visual));
    assert.equal(
      tv.visual.children.length,
      0,
      "camera cannot revive " + reason,
    );
  }
});

test("visual polls do not renew picture leases, including effects scheduled past the deadline", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  for (let i = 1; i <= 3; ++i) {
    tv.advance(4900);
    await tv.receive(visualPacket(i, i * 4900));
    assert.equal(tv.visual.children.length, 1);
  }
  tv.advance(301);
  assert.equal(tv.visual.children.length, 0);
  assert.equal(tv.picture.hidden, true);
  assert.equal(tv.heading.textContent, "Reconnecting…");
});

test("a visual arriving before a suspended lease timer resumes cannot paint over an expired frame", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  for (let i = 1; i <= 3; ++i) {
    tv.advance(4900);
    await tv.receive(visualPacket(i, i * 4900));
  }
  tv.advance(400, false);
  await tv.calls.at(-1).respond(visualPacket(4, 15100));
  assert.equal(tv.visual.children.length, 0);
  assert.equal(tv.picture.hidden, true);
  assert.equal(tv.heading.textContent, "Reconnecting…");
});

test("pointer heartbeats do not renew a TV's picture lease", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  for (let i = 1; i <= 14; i++) {
    tv.advance(1000);
    await tv.calls
      .at(-1)
      .respond({ state: "pointer", revision: 4, seq: i, point: [0, 0] });
    assert.equal(tv.picture.hidden, false);
  }
  tv.advance(1001);
  assert.equal(tv.pointer.hidden, true);
  assert.equal(tv.picture.hidden, true);
  assert.equal(tv.heading.textContent, "Reconnecting…");
});

test("TV downloads a private approved frame once, confirms after paint and releases it on blank", async () => {
  const tv = television(true);
  await tv.pair();
  assert.deepEqual(tv.calls.at(-1).body.dimensions, [1280, 720]);
  await tv.receive(message);
  await tv.receive(picture);
  const download = tv.calls.at(-1);
  assert.equal(download.url, "/api/screen/v3/frame");
  assert.equal(download.headers.Authorization, "Bearer tv-only");
  assert.equal(download.cache, "no-store");
  assert.equal(download.mode, "same-origin");
  assert.deepEqual(download.body, { frame: "opaque", revision: 4 });
  await download.respond(png);
  assert.equal(tv.text.textContent, message.text);
  const confirm = tv.calls.at(-1);
  assert.deepEqual(confirm.body, {
    frame: "opaque",
    revision: 4,
    confirm: true,
  });
  await confirm.respond({ valid: true });
  assert.equal(tv.text.textContent, "");
  assert.equal(tv.picture.hidden, false);
  assert.equal(tv.picture.children[0].src, "blob:1");
  assert.equal(tv.calls.at(-1), confirm);
  tv.paint();
  assert.equal(tv.calls.at(-1).body.ack, 4);
  const count = tv.calls.length;
  await tv.receive(picture);
  assert.equal(tv.calls.length, count + 1);
  assert.equal(tv.calls.at(-1).url, "/api/screen/v3/poll");
  await tv.receive({ state: "blank", revision: 5 });
  assert.deepEqual(tv.revoked, ["blob:1"]);
  assert.equal(tv.picture.hidden, true);
  assert.equal(tv.calls.at(-1).body.ack, 5);
});

test("a dropped frame download or confirmation retries from a fresh poll without discarding the scene", async () => {
  for (const stage of ["download", "confirm"]) {
    const tv = television(true);
    await tv.pair();
    await tv.receive(message);
    await tv.receive(picture);
    if (stage === "confirm") await tv.calls.at(-1).respond(png);
    await tv.calls.at(-1).fail();
    assert.equal(tv.picture.hidden, true);
    assert.equal(tv.text.textContent, "");
    assert.deepEqual(tv.revoked, stage === "confirm" ? ["blob:1"] : []);

    tv.advance(2000);
    const retry = tv.calls.at(-1);
    assert.equal(retry.url, "/api/screen/v3/poll");
    assert.equal(retry.body.ack, null);
    assert.equal(retry.body.failed, undefined);
    await retry.respond(picture);
    await tv.calls.at(-1).respond(png);
    assert.equal(tv.picture.hidden, true);
    assert.equal(tv.calls.at(-1).body.confirm, true);
    await tv.receive({ valid: true });
    assert.equal(tv.picture.hidden, false);
    assert.equal(tv.calls.at(-1).body.ack, picture.revision);
  }
});

test("Blank racing a frame download or confirmation clears and repolls without a reconnect notice", async () => {
  for (const stage of ["download", "confirm"]) {
    const tv = television(true);
    await tv.pair();
    await tv.receive(message);
    await tv.receive(picture);
    if (stage === "confirm") await tv.calls.at(-1).respond(png);
    await tv.calls.at(-1).respond({}, 409);
    assert.equal(tv.status.hidden, true);
    assert.equal(tv.idle.hidden, false);
    assert.equal(tv.picture.hidden, true);
    assert.equal(tv.text.textContent, "");
    assert.deepEqual(tv.revoked, stage === "confirm" ? ["blob:1"] : []);
    const refresh = tv.calls.at(-1);
    assert.equal(refresh.url, "/api/screen/v3/poll");
    assert.equal(refresh.body.ack, null);
    assert.equal(refresh.body.failed, undefined);
    await tv.receive({ state: "blank", revision: 5 });
    assert.equal(tv.calls.at(-1).body.ack, 5);
  }
});

test("a late or unapproved decode cannot restore pixels after disconnection or Blank", async () => {
  for (const interrupt of ["offline", "expired", "blank", "decode"]) {
    const tv = television(true);
    await tv.pair();
    await tv.receive(message);
    await tv.receive(picture);
    const work = Promise.withResolvers();
    tv.decode.work = work.promise;
    await tv.calls.at(-1).respond(png);
    if (interrupt === "offline") tv.event("offline");
    if (interrupt === "expired") tv.advance(15001);
    if (interrupt === "decode") work.reject(new Error("bad PNG"));
    else work.resolve();
    await setImmediate();
    if (interrupt === "blank") await tv.calls.at(-1).respond({}, 409);
    tv.paint();
    assert.deepEqual(tv.revoked, ["blob:1"]);
    assert.equal(tv.picture.hidden, true);
    assert.equal(tv.text.textContent, "");
    assert.equal(
      tv.calls.some((c) => c.body.ack === 4),
      false,
    );
    if (interrupt === "decode" || interrupt === "blank") {
      tv.advance(2000);
      assert.equal(
        tv.calls.at(-1).body.failed,
        interrupt === "decode" ? 4 : undefined,
      );
    }
  }
});

test("switching pictures releases the old URL and page hide revokes both visible and pending frames", async () => {
  const tv = television(true);
  await tv.pair();
  for (const revision of [1, 2, 3]) {
    await tv.receive({ ...picture, revision });
    await tv.calls.at(-1).respond(png);
    if (revision < 3) await tv.receive({ valid: true });
  }
  assert.deepEqual(tv.revoked, ["blob:1"]);
  assert.equal(tv.picture.children[0].src, "blob:2");
  tv.event("pagehide");
  await tv.receive({ valid: true });
  assert.deepEqual(tv.revoked, ["blob:1", "blob:3", "blob:2"]);
  assert.equal(tv.picture.hidden, true);
});

test("TV pairs by six-digit room code and waits for approval before displaying anything", async () => {
  const tv = television();
  tv.submit("12b456");
  assert.equal(tv.calls.length, 0);
  await tv.requestPair();
  const [pair] = tv.calls;
  assert.equal(pair.url, "/api/screen/v3/pair");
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
  assert.equal(poll.url, "/api/screen/v3/poll");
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

test("a TV offers Join while the GM is ready, and joins without the code", async () => {
  const tv = television();
  assert.equal(tv.ask.hidden, true);
  let focused;
  tv.ask.focus = () => (focused = "join");
  tv.code.focus = () => (focused = "code");
  // Nothing is offered until the GM opens the connection, or by a host
  // that speaks another version.
  for (const reply of [
    { playbackRevision: 3 },
    { playbackRevision: 3, joinable: false },
    { playbackRevision: 2, joinable: true },
  ]) {
    await tv.lookups.at(-1).respond(reply);
    assert.equal(tv.ask.hidden, true);
    tv.advance(2000);
  }
  assert.equal(focused, undefined);
  await tv.lookups.at(-1).respond({ playbackRevision: 3, joinable: true });
  assert.equal(tv.ask.hidden, false);
  assert.equal(focused, "join");
  assert.match(tv.joinHint.textContent, /Press Join, or enter the room code/);

  // The GM can close it again, and the TV can lose the network.
  tv.advance(2000);
  await tv.lookups.at(-1).fail();
  assert.equal(tv.ask.hidden, true);
  assert.equal(tv.error.hidden, true);
  tv.advance(2000);
  await tv.lookups.at(-1).respond({ playbackRevision: 3, joinable: true });

  const looked = tv.lookups.length;
  tv.ask.dispatchEvent(new Event("click"));
  assert.equal(tv.ask.hidden, true);
  await tv.calls.at(-1).respond({ playbackRevision: 3, joinable: true });
  const pair = tv.calls.at(-1);
  assert.equal(pair.url, "/api/screen/v3/pair");
  assert.deepEqual(pair.body, {});
  await pair.respond({ token: "tv-only", phrase: "Golden oak", target: 1 });
  assert.equal(tv.phrase.textContent, "Golden oak");
  await tv.receive({ state: "blank", revision: 1 });
  tv.advance(6000);
  assert.equal(tv.lookups.length, looked, "a connected TV keeps looking");

  // Back at the form, it looks again.
  await tv.receive({ state: "closed", revision: 2, reason: "Bye." });
  assert.equal(tv.error.textContent, "Bye.");
  assert.equal(tv.lookups.length, looked + 1);
  tv.stop();
  assert.equal(tv.lookups.at(-1).signal.aborted, true);
  tv.advance(20000);
  assert.equal(tv.lookups.length, looked + 1);
});

test("Join appearing leaves a code that is being typed alone", async () => {
  const tv = television();
  let focused = false;
  tv.ask.focus = () => (focused = true);
  tv.code.value = "00";
  await tv.lookups.at(-1).respond({ playbackRevision: 3, joinable: true });
  assert.equal(tv.ask.hidden, false);
  assert.equal(focused, false);
  assert.equal(tv.code.value, "00");
});

test("a table chosen in the app is asked at once, or waits for the GM", async () => {
  const ready = television(false, false, undefined, undefined, true);
  assert.equal(ready.lookups.length, 0);
  await ready.calls.at(-1).respond({ playbackRevision: 3, joinable: true });
  assert.deepEqual(ready.calls.at(-1).body, {});
  assert.equal(ready.calls.at(-1).url, "/api/screen/v3/pair");
  ready.stop();

  const early = television(false, false, undefined, undefined, true);
  await early.calls.at(-1).respond({ playbackRevision: 3, joinable: false });
  assert.equal(early.calls.length, 1, "no request before the GM is ready");
  assert.equal(early.join.hidden, false);
  assert.equal(early.error.hidden, true);
  await early.lookups.at(-1).respond({ playbackRevision: 3, joinable: true });
  assert.equal(early.ask.hidden, false);

  // Pressing it a moment too late does say why.
  early.ask.dispatchEvent(new Event("click"));
  await early.calls.at(-1).respond({ playbackRevision: 3, joinable: false });
  assert.match(early.error.textContent, /isn’t connecting a screen/);
  early.stop();
});

test("a TV cannot be paired as the All screens target", async () => {
  const tv = television();
  await tv.pair(0);
  assert.equal(tv.join.hidden, false);
  assert.equal(tv.calls.length, 1);
  assert.equal(tv.phrase.textContent, "");
});

test("an unusable installed pairing immediately releases its pending slot", async () => {
  const requests = [];
  const tv = television(false, false, async (action, body, signal, token) => {
    if (action === "preflight") return Response.json({ playbackRevision: 3 });
    requests.push({ action, body, token });
    return Response.json({ token: "pending", phrase: "Golden oak", target: 0 });
  });
  tv.submit();
  await setImmediate();
  assert.equal(tv.join.hidden, false);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1], {
    action: "poll",
    body: { pages: 1, leave: true },
    token: "pending",
  });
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
  await tv.requestPair();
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

test("suspended timers cannot turn a late paint or decode into a receipt", async () => {
  for (const stage of ["paint", "decode", "decode error"]) {
    const tv = television(true);
    await tv.pair();
    const work = Promise.withResolvers();
    tv.decode.work = work.promise;
    await tv.calls.at(-1).respond(png, 200, picture);
    if (stage === "paint") {
      work.resolve();
      await setImmediate();
      await tv.calls.at(-1).respond({ valid: true });
      tv.tick();
    }
    const last = tv.calls.at(-1);
    tv.advance(7100, false);
    if (stage === "paint") tv.tick(0, false);
    else if (stage === "decode") work.resolve();
    else work.reject(new Error("Decoder suspended"));
    await setImmediate();
    assert.equal(tv.calls.at(-1), last);
    assert.equal(tv.heading.textContent, "Reconnecting…");
    assert.deepEqual(tv.revoked, ["blob:1"]);
    tv.advance(2000);
    assert.notEqual(tv.calls.at(-1), last);
    assert.equal(tv.calls.at(-1).body.ack, null);
    assert.equal(tv.calls.at(-1).body.failed, undefined);
  }
});

test("TV history restoration cannot replay an in-flight pairing or a queued paint", async () => {
  const tv = television();
  await tv.requestPair();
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

test("a hidden TV keeps polling without fetching or acknowledging pictures until a fresh paint", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  const visible = tv.calls.at(-1);
  assert.equal(visible.body.ack, 4);
  tv.window.innerWidth = tv.window.innerHeight = 0;
  tv.document.hidden = true;
  tv.document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(visible.signal.aborted, true);
  const hidden = tv.calls.at(-1);
  assert.equal(hidden.method, "POST");
  assert.equal(hidden.url, "/api/screen/v3/poll");
  assert.equal(hidden.body.background, true);
  assert.equal(hidden.body.ack, null);
  assert.deepEqual(hidden.body.dimensions, [1280, 720]);
  assert.equal(hidden.body.inlineFrame, undefined);
  assert.equal(hidden.body.pointerSeq, undefined);

  const latest = { ...picture, revision: 5 };
  const count = tv.calls.length;
  await hidden.respond({ ...latest, background: true });
  assert.equal(tv.calls.length, count + 1);
  const renewal = tv.calls.at(-1);
  assert.equal(renewal.url, "/api/screen/v3/poll");
  assert.equal(renewal.body.background, true);
  assert.equal(renewal.body.ack, null);
  assert.deepEqual(renewal.body.dimensions, [1280, 720]);
  assert.equal(tv.picture.hidden, true);
  assert.equal(tv.picture.children.length, 0);
  assert.equal(tv.frames.size, 0);

  tv.window.innerWidth = 1920;
  tv.window.innerHeight = 1080;
  tv.document.hidden = false;
  tv.document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(renewal.signal.aborted, true);
  const restored = tv.calls.at(-1);
  assert.equal(restored.url, "/api/screen/v3/poll");
  assert.equal(restored.body.background, undefined);
  assert.equal(restored.body.ack, null);
  assert.deepEqual(restored.body.dimensions, [1920, 1080]);
  await restored.respond(png, 200, latest);
  const confirm = tv.calls.at(-1);
  assert.equal(confirm.body.confirm, true);
  await confirm.respond({ valid: true });
  tv.tick();
  assert.equal(tv.calls.at(-1), confirm);
  tv.tick();
  assert.equal(tv.calls.at(-1).body.ack, 5);
  assert.equal(tv.picture.hidden, false);
  tv.stop();
});

test("a background renewal without a host receipt stops until the display returns", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  tv.document.hidden = true;
  tv.document.dispatchEvent(new Event("visibilitychange"));
  const count = tv.calls.length;
  await tv.calls.at(-1).respond({ ...picture, revision: 5 });
  tv.advance(2100);
  assert.equal(tv.calls.length, count);
  assert.equal(tv.picture.hidden, true);
  tv.document.hidden = false;
  tv.document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(tv.calls.at(-1).body.ack, null);
  tv.stop();
});

test("a frozen TV abandons background renewals until it becomes visible again", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  tv.document.hidden = true;
  tv.document.dispatchEvent(new Event("visibilitychange"));
  const pending = tv.calls.at(-1);
  assert.equal(pending.body.background, true);
  tv.document.dispatchEvent(new Event("freeze"));
  assert.equal(pending.signal.aborted, true);
  await pending.respond({ ...picture, revision: 5, background: true });
  tv.advance(30000);
  tv.event("online");
  assert.equal(tv.calls.at(-1), pending);
  assert.equal(tv.frames.size, 0);
  assert.equal(tv.heading.textContent, "Reconnecting…");
  tv.document.hidden = false;
  tv.document.dispatchEvent(new Event("visibilitychange"));
  const reconnect = tv.calls.at(-1);
  assert.notEqual(reconnect, pending);
  assert.equal(reconnect.body.background, undefined);
  assert.equal(reconnect.body.ack, null);
  await tv.receive({ state: "blank", revision: 6 });
  assert.equal(tv.idle.hidden, false);
  assert.equal(tv.calls.at(-1).body.ack, 6);
  tv.stop();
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

test("ping batches preserve colour, location and expiry across clicks, resizes and polls", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  const ping = (seq, remainingMs, color) => ({
    seq,
    remainingMs,
    color,
    point: [0.25, 0.75],
  });
  const batch = (...pings) => ({
    seq: pings.at(-1).seq,
    mark: { kind: "ping" },
    pings,
  });
  const show = (...pings) =>
    tv.calls.at(-1).respond({
      state: "pointer",
      revision: 4,
      ...batch(...pings),
    });
  const first = ping(1, 400, "#ff0000");
  const second = ping(2, 1250, "#0077cc");
  await show(first, second);
  const [red, blue] = tv.pings.children;
  assert.equal(tv.pings.hidden, false);
  assert.equal(red.style.color, "#ff0000");
  assert.equal(red.style.animationDelay, "-1600ms");
  assert.equal(blue.style.color, "#0077cc");
  assert.equal(blue.style.left, "25%");
  assert.equal(blue.style.top, "75%");
  tv.window.innerWidth = 900;
  tv.window.innerHeight = 1600;
  tv.event("resize");
  assert.equal(tv.pings.style.top, "546.875px");
  assert.equal(tv.pings.style.height, "506.25px");
  tv.advance(300);
  await tv.calls.at(-1).respond({ ...picture, pointer: batch(first, second) });
  assert.equal(tv.pings.children[0], red);
  tv.advance(101);
  assert.deepEqual(tv.pings.children, [blue]);
  const third = ping(3, 1800, "#aa44ee");
  await show(first, second, third);
  assert.equal(tv.pings.children.length, 2);
  assert.equal(tv.pings.children[0], blue);
  tv.advance(850);
  assert.equal(tv.pings.children.length, 1);
  assert.equal(tv.pings.children[0].style.color, "#aa44ee");
  tv.advance(951);
  assert.equal(tv.pings.children.length, 0);
  await show(first, second, third);
  assert.equal(tv.pings.children.length, 0);
});

test("only bounded ping batches overlap, reject untrusted colours and clear on Hide, replacement and Blank", async () => {
  const tv = television(true, true);
  await tv.pair();
  await tv.pictureFrame(picture);
  await tv.calls.at(-1).respond({
    state: "pointer",
    revision: 4,
    seq: 1,
    point: [0.5, 0.5],
    mark: { kind: "ping" },
    remainingMs: 2000,
  });
  assert.equal(tv.pings.children.length, 0);
  const ping = (seq, revision = 4) =>
    tv.calls.at(-1).respond({
      state: "pointer",
      revision,
      seq,
      mark: { kind: "ping" },
      pings: Array.from(
        { length: seq === 17 ? 1 : Math.min(12, seq) },
        (_, i) => ({
          seq: seq - i,
          point: [0.5, 0.5],
          color: "url(untrusted)",
          remainingMs: 2000,
        }),
      ).reverse(),
    });
  for (let seq = 2; seq <= 15; seq++) await ping(seq);
  assert.equal(tv.pings.children.length, 12);
  assert.equal(tv.pings.children[0].style.color, "#ffb347");
  await tv.calls
    .at(-1)
    .respond({ state: "pointer", revision: 4, seq: 16, point: null });
  assert.equal(tv.pings.children.length, 0);
  await ping(17);
  await tv.pictureFrame({ ...picture, revision: 5 });
  assert.equal(tv.pings.children.length, 0);
  await ping(1, 5);
  assert.equal(tv.pings.children.length, 1);
  await tv.receive({ state: "blank", revision: 6 });
  assert.equal(tv.pings.children.length, 0);
});

function savedCountdown(seq, untilMs, remainingMs, nowMs) {
  return {
    seq,
    nowMs,
    layers: [
      {
        rect: [0.65, 0, 0.25, 0.1],
        align: "right",
        placement: "bottom",
        untilMs,
        remainingMs,
      },
    ],
  };
}

test("saved countdown and temporary timer keep independent clocks and clear on Blank", async () => {
  const tv = television(true);
  await tv.pair();
  assert.equal(tv.calls.at(-1).body.countdownSeq, 0);
  const pointer = timerSample(1, 90, 1500);
  await tv.pictureFrame({
    ...picture,
    pointer,
    countdowns: savedCountdown(0, null, 60000, 200),
  });
  const digits = () => tv.countdowns.children[0]?.textContent;
  assert.equal(digits(), "01:00");
  assert.equal(tv.countdowns.children[0].style.justifyContent, "flex-end");
  assert.equal(tv.countdowns.children[0].style.alignItems, "flex-end");
  tv.advance(1200);
  assert.equal(digits(), "01:00", "Showing the layer never starts it");
  await tv.receive({
    ...picture,
    pointer,
    countdowns: savedCountdown(1, 6400, 5000, 1400),
  });
  assert.equal(tv.calls.at(-1).body.countdownSeq, 1);
  assert.equal(tv.countdown.textContent, "1∶30");
  tv.advance(2020);
  assert.equal(tv.countdown.hidden, true);
  assert.equal(digits(), "00:03");
  await tv.receive({
    ...picture,
    countdowns: savedCountdown(2, null, 2980, 3420),
  });
  tv.advance(3000);
  assert.equal(digits(), "00:03", "paused until explicitly resumed");
  await tv.receive({
    ...picture,
    countdowns: savedCountdown(3, 9400, 2980, 6420),
  });
  tv.advance(3050);
  assert.equal(digits(), "00:00");
  await tv.receive({
    ...picture,
    countdowns: savedCountdown(4, null, 60000, 9470),
  });
  assert.equal(digits(), "01:00");
  await tv.receive({ state: "blank", revision: 5 });
  assert.equal(tv.countdowns.children.length, 0);
});

test("a monitor joins a running saved countdown at its current position and honours a redraw", async () => {
  const tv = television(true);
  tv.stop();
  const monitor = observeDisplay(tv.window, {
    now: () => 5000 + tv.window.performance.now(),
    read: async () => new Uint8Array([1]),
    status() {},
  });
  const countdowns = savedCountdown(1, 9300, 60000, 3000);
  monitor.update({ ...picture, countdowns });
  await setImmediate();
  assert.equal(tv.countdowns.children[0].textContent, "00:05");
  tv.advance(2400);
  monitor.update({ ...picture, revision: 5, frame: "after pan", countdowns });
  await setImmediate();
  assert.equal(tv.countdowns.children[0].textContent, "00:02");
  monitor.update({ state: "blank", revision: 6 });
  assert.equal(tv.countdowns.children.length, 0);
  monitor.dispose();
});

function timerSample(seq, seconds, remainingMs) {
  return {
    seq,
    sampleId: "timer-" + seq,
    point: [0.5, 0],
    mark: { kind: "timer", seconds },
    remainingMs,
  };
}

test("a TV keeps the same countdown across camera paints without renewing its lease", async () => {
  const tv = television(true);
  await tv.pair();
  const pointer = timerSample(1, 90, 1500);
  await tv.pictureFrame({ ...picture, pointer });
  assert.equal(tv.countdown.textContent, "1∶30");
  // Detect even a clear/repaint in one task. The timer stays on screen
  // throughout download, confirmation, and the later full-size repaint.
  const hidden = [];
  Object.defineProperty(tv.countdown, "hidden", {
    set: (value) => hidden.push(value),
    get: () => hidden.at(-1) ?? false,
  });
  tv.advance(350);
  const camera = cameraFrame(5, { seq: 0, nowMs: 5350 });
  await tv.calls.at(-1).respond({ ...camera, pointer });
  await tv.calls.at(-1).respond(png);
  tv.advance(200);
  await tv.calls.at(-1).respond({ valid: true });
  tv.paint();
  assert.equal(tv.calls.at(-1).body.pointerSeq, 1);
  await tv.pictureFrame({ ...camera, revision: 6, frame: "settled", pointer });
  assert.ok(!hidden.includes(true));
  tv.advance(951);
  assert.equal(tv.countdown.hidden, true, "original heartbeat expired");
  await tv.pictureFrame({ ...camera, revision: 7, frame: "late", pointer });
  assert.equal(tv.countdown.hidden, true, "a replay cannot revive it");
});

test("a camera carries fresh timer heartbeats and removes withdrawn samples before paint", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame({ ...picture, pointer: timerSample(1, 10, 600) });
  tv.advance(500);
  const next = {
    ...cameraFrame(5, { seq: 0, nowMs: 5500 }),
    pointer: timerSample(2, 9, 1400),
  };
  await tv.calls.at(-1).respond(png, 200, next);
  tv.advance(350);
  assert.equal(tv.countdown.textContent, "0∶09");
  await tv.calls.at(-1).respond({ valid: true });
  tv.paint();
  assert.equal(tv.calls.at(-1).body.pointerSeq, 2);
  await tv.calls.at(-1).respond({
    ...cameraFrame(6, { seq: 0, nowMs: 5850 }),
    pointer: { point: null, seq: 3 },
  });
  assert.equal(tv.countdown.hidden, true);
});

test("a monitor keeps a timer through skipped camera frames, then respects expiry and Blank", async () => {
  const tv = television(true);
  tv.stop();
  const display = observeDisplay(tv.window, {
    now: () => 5000 + tv.window.performance.now(),
    read: async () => new Uint8Array([1]),
    status() {},
  });
  const camera = (revision, pointer) => ({
    ...cameraFrame(revision, {
      seq: 0,
      nowMs: 5000 + tv.window.performance.now(),
    }),
    pointer,
  });
  display.update({
    ...picture,
    nowMs: 5000,
    pointer: timerSample(1, 30, 1700),
  });
  await setImmediate();
  tv.advance(300);
  const pending = Promise.withResolvers();
  tv.decode.work = pending.promise;
  display.update(camera(5, timerSample(1, 30, 1400)));
  await setImmediate();
  assert.equal(tv.countdown.textContent, "0∶30");
  assert.equal(tv.picture.hidden, false);
  tv.advance(300);
  const next = camera(6, timerSample(1, 30, 800));
  display.update(next);
  await setImmediate();
  assert.equal(tv.countdown.hidden, false);
  tv.advance(300);
  pending.resolve();
  await setImmediate();
  assert.equal(tv.countdown.hidden, false);
  tv.advance(501);
  assert.equal(tv.countdown.hidden, true, "a shorter lease takes priority");
  display.update(camera(7, timerSample(2, 29, 1500)));
  await setImmediate();
  assert.equal(tv.countdown.textContent, "0∶29");
  display.update({ state: "blank", revision: 8 });
  assert.equal(tv.countdown.hidden, true);
  display.dispose();
});

test("pings, bounded ink and timers expire with the public picture", async () => {
  const tv = television(true);
  await tv.pair();
  await tv.pictureFrame(picture);
  const mark = (seq, value, remainingMs = 1800, color) =>
    tv.calls.at(-1).respond({
      state: "pointer",
      revision: 4,
      seq,
      point: [0.5, 0.5],
      mark: value,
      ...(value?.kind === "ping" && {
        pings: [{ seq, point: [0.5, 0.5], color, remainingMs }],
      }),
      remainingMs,
      color,
    });
  assert.equal(tv.calls.at(-1).body.tableMarks, true);
  await mark(1, { kind: "ping" });
  assert.equal(tv.pointer.hidden, true);
  assert.equal(tv.pings.children[0].style.color, "#ffb347");
  await mark(
    2,
    {
      kind: "ink",
      path: [
        [0.1, 0.2],
        [0.4, 0.5],
      ],
    },
    1800,
    "#0077cc",
  );
  assert.equal(tv.pings.children.length, 0);
  assert.equal(tv.drawing.hidden, false);
  assert.equal(tv.drawing.style.color, "#0077cc");
  assert.equal(tv.stroke.points, "100,200 400,500");
  await mark(3, {
    kind: "ink",
    path: [
      [0, 0],
      [1, 1.1],
    ],
  });
  assert.equal(tv.drawing.hidden, true);
  await mark(4, { kind: "timer", seconds: 90 }, 500);
  assert.equal(tv.countdown.hidden, false);
  assert.equal(tv.countdown.textContent, "1∶30");
  tv.advance(501);
  assert.equal(tv.countdown.hidden, true);
  await mark(5, { kind: "timer", seconds: 20 });
  await tv.receive({ state: "blank", revision: 5 });
  assert.equal(tv.countdown.hidden, true);
  assert.equal(tv.countdown.textContent, "");
  assert.equal(tv.drawing.hidden, true);
});

test("fades apply only to the approved new picture and cannot outlive Blank, reduced motion or expiry", async () => {
  for (const interrupt of ["blank", "offline", "expiry"]) {
    const tv = television(true);
    await tv.pair();
    assert.equal(tv.calls.at(-1).body.fades, true);
    await tv.pictureFrame({ ...picture, fade: true });
    assert.equal(tv.fades.length, 1);
    assert.equal(tv.fades[0].options.duration, 180);
    assert.equal(tv.picture.children.length, 1);
    if (interrupt === "blank")
      await tv.receive({ state: "blank", revision: 5 });
    else if (interrupt === "offline") tv.event("offline");
    else tv.advance(16000);
    assert.equal(tv.fades[0].cancelled, true);
    assert.equal(tv.picture.hidden, true);
    tv.tick(200);
    assert.equal(tv.picture.hidden, true);
  }
  for (const opt of ["reduced", "unsupported", "cut"]) {
    const tv = television(true, opt === "reduced");
    if (opt === "unsupported") delete tv.window.Image.prototype.animate;
    await tv.pair();
    await tv.pictureFrame({ ...picture, fade: opt !== "cut" });
    assert.equal(tv.fades.length, 0);
    assert.equal(tv.picture.hidden, false);
  }
});
test("a late GM joins ongoing weather without reviving a missed strike or voting on TV delivery", async () => {
  const tv = television(true);
  tv.stop();
  const statuses = [],
    reads = [];
  const display = observeDisplay(tv.window, {
    now: () => 605000 + tv.window.performance.now(),
    read: async (request) => {
      reads.push(request);
      return new Uint8Array([1]).buffer;
    },
    status: (state, bounds) => statuses.push([state, bounds]),
  });
  const data = {
    ...picture,
    nowMs: 605000,
    visual: snapshot(
      2,
      [weatherLayer(1, "mist", 50), timedLayer(2, 6000)],
      605000,
    ).visual,
  };
  display.update(data);
  await setImmediate();
  assert.deepEqual(statuses.at(-1), [
    "ready",
    { left: 0, top: 0, width: 1280, height: 720 },
  ]);
  assert.equal(tv.visual.children.length, 1);
  const weather = tv.visual.children[0];
  assert.equal(weather["data-effect"], "mist");
  assert.ok(weather.children[0].animated);
  tv.advance(100);
  const point = [0.1, 0.2];
  const first = {
    seq: 1,
    point,
    sampleId: "first",
    mark: { kind: "ping" },
    remainingMs: 2000,
  };
  display.update(data, { ...first, pings: [first] });
  const ring = tv.pings.children[0];
  assert.ok(ring);
  tv.advance(100);
  const confirmed = {
    ...data,
    nowMs: 605200,
    pointer: { mark: first.mark, seq: 6, pings: [{ ...first, seq: 6 }] },
  };
  display.update(confirmed);
  assert.equal(tv.pings.children[0], ring);
  const second = { ...first, sampleId: "second", seq: 2 };
  display.update(confirmed, { ...second, pings: [first, second] });
  assert.equal(tv.pings.children.length, 2);
  assert.equal(tv.pings.children[0], ring);
  assert.equal(tv.visual.children[0], weather);
  assert.deepEqual(reads, [{ frame: picture.frame }]);
  assert.equal(tv.calls.length, 0);
  tv.advance(1950);
  assert.equal(tv.pings.children.length, 1);
  display.update({ ...message, revision: 5 });
  assert.equal(tv.visual.children.length, 0);
  assert.equal(tv.pings.children.length, 0);
  assert.equal(tv.picture.hidden, true);
  assert.equal(tv.text.textContent, message.text);
  display.update({ state: "blank", revision: 6 });
  assert.equal(tv.text.textContent, "");
  assert.equal(statuses.at(-1)[0], "blank");
  display.dispose();
});

test("consecutive unsupported videos each request their approved poster and stay unavailable", async () => {
  const tv = television(true);
  tv.stop();
  const posters = [],
    statuses = [];
  const display = observeDisplay(tv.window, {
    read: async (request, _, revision) => {
      if (request.poster) posters.push(revision);
      return new Uint8Array([1]).buffer;
    },
    status: (state, _, output) => statuses.push([output.revision, state]),
  });
  for (const revision of [4, 5]) {
    display.update({
      ...picture,
      revision,
      playback: {
        nowMs: 5000,
        current: {
          id: "video-" + revision,
          seq: 1,
          startMs: 5000,
          positionMs: 0,
          tracks: [
            {
              id: "clip",
              kind: "video",
              video: { rect: [0, 0, 1, 1] },
              mime: "video/unsupported",
              lowerDuringCues: false,
              lastSampleMs: 4959,
              mediaEndMs: 5000,
              times: [0],
              durationMs: 5000,
            },
          ],
        },
      },
    });
    await setImmediate();
    assert.deepEqual(statuses.at(-1), [revision, "unavailable"]);
    assert.equal(tv.picture.children.length, 2);
    assert.equal(tv.picture.children[1].style.background, "transparent");
  }
  assert.deepEqual(posters, [4, 5]);
  assert.ok(!statuses.some(([, state]) => state === "ready"));
  display.dispose();
});

test("a same-Show monitor swaps only the latest decoded frame without restarting the cursor or countdown", async () => {
  const tv = television(true);
  tv.stop();
  const states = [];
  const display = observeDisplay(tv.window, {
    read: async () => new Uint8Array([1]),
    now: () => 5000 + tv.window.performance.now(),
    status: (state) => states.push(state),
  });
  const monitor = { presentation: "show", revision: 4 };
  const frame = {
    ...picture,
    countdowns: savedCountdown(1, 9300, 60000, 3000),
  };
  const cursor = {
    seq: 1,
    point: [0.2, 0.3],
    sampleId: "cursor",
    remainingMs: 800,
  };
  display.update(frame, cursor, monitor);
  await setImmediate();
  const image = tv.picture.children[0];
  const digits = tv.countdowns.children[0];
  assert.ok(image && digits);
  const delayed = Promise.withResolvers();
  tv.decode.work = delayed.promise;
  // No running visual effects or camera hints. The watch leads status.
  display.update({ ...frame, revision: 5, frame: "turn" }, cursor, monitor);
  await setImmediate();
  tv.advance(500);
  assert.equal(states.at(-1), "loading");
  assert.equal(tv.picture.children[0], image);
  assert.equal(tv.countdowns.children[0], digits);
  assert.equal(tv.pointer.hidden, false);
  tv.decode.work = Promise.resolve();
  display.update({ ...frame, revision: 6, frame: "progress" }, cursor, {
    ...monitor,
    revision: 6,
  });
  assert.equal(tv.picture.children[0], image);
  await setImmediate();
  assert.equal(states.at(-1), "ready");
  assert.equal(tv.picture.children[0].src, "blob:3");
  delayed.resolve();
  await setImmediate();
  assert.equal(tv.picture.children[0].src, "blob:3");
  tv.advance(301);
  assert.equal(
    tv.pointer.hidden,
    true,
    "repainting never renews cursor feedback",
  );
  tv.advance(1000);
  assert.equal(
    tv.picture.hidden,
    false,
    "the old hold cannot hide a fresh frame",
  );
  display.dispose();
});

test("a monitor bounds the whole redraw burst from the first status and rejects late frames after Blank", async () => {
  const tv = television(true);
  tv.stop();
  const display = observeDisplay(tv.window, {
    read: async () => new Uint8Array([1]),
    status() {},
  });
  const show = (revision) => ({ presentation: "show", revision });
  display.update(picture, undefined, show(4));
  await setImmediate();
  display.update(picture, undefined, show(5));
  tv.advance(900);
  const delayed = Promise.withResolvers();
  tv.decode.work = delayed.promise;
  display.update({ ...picture, revision: 5 }, undefined, show(5));
  await setImmediate();
  tv.advance(500);
  display.update({ ...picture, revision: 6 }, undefined, show(6));
  await setImmediate();
  assert.equal(tv.picture.hidden, false);
  tv.advance(101);
  assert.equal(tv.picture.hidden, true);
  display.update({ state: "blank", revision: 7 }, undefined, { revision: 7 });
  delayed.resolve();
  await setImmediate();
  assert.equal(tv.picture.hidden, true);
  display.dispose();
});

test("a monitor clears immediately on Show replacement, watch loss or a failed picture", async () => {
  const tv = television(true);
  tv.stop();
  const display = observeDisplay(tv.window, {
    read: async (_, _signal, revision) => {
      if (revision === 7) throw Error("Revoked");
      return new Uint8Array([1]);
    },
    status() {},
  });
  const show = { revision: 4, presentation: "original" };
  const other = { revision: 5, presentation: "replacement" };
  display.update(picture, undefined, show);
  await setImmediate();
  display.update(moving, undefined, other);
  assert.equal(tv.picture.hidden, true, "even motion cannot bridge two Shows");
  await setImmediate();
  assert.equal(tv.picture.hidden, false);
  display.update({ ...picture, revision: 6 }, undefined, {
    ...other,
    revision: 6,
  });
  assert.equal(tv.picture.hidden, false);
  display.update();
  assert.equal(tv.picture.hidden, true);
  await setImmediate();
  assert.equal(tv.picture.hidden, true);
  display.update(picture, undefined, show);
  await setImmediate();
  display.update({ ...picture, revision: 7 }, undefined, {
    ...show,
    revision: 7,
  });
  await setImmediate();
  assert.equal(tv.picture.hidden, true);
  display.dispose();
});

test("observer motion cuts directly if the preceding revision never finished decoding", async () => {
  const tv = television(true);
  tv.stop();
  const display = observeDisplay(tv.window, {
    status: () => {},
    read: async () => new Uint8Array([1]).buffer,
  });
  display.update(picture);
  await setImmediate();
  assert.equal(tv.picture.children[0].src, "blob:1");
  const delayed = Promise.withResolvers();
  tv.decode.work = delayed.promise;
  display.update(moving);
  await setImmediate();
  assert.equal(tv.picture.children[0].src, "blob:1");
  tv.decode.work = Promise.resolve();
  display.update({
    ...picture,
    revision: 6,
    motion: { previous: 5, from: to, to: from },
  });
  assert.equal(tv.picture.hidden, true);
  await setImmediate();
  delayed.resolve();
  await setImmediate();
  tv.paint();
  assert.equal(tv.picture.children[0].src, "blob:3");
  assert.deepEqual(tv.draws, []);
  display.dispose();
});

test("local camera holds through a retired frame but clears on current failure or Blank", async () => {
  const tv = television(true);
  tv.stop();
  const camera = { revision: 4, updating: true, projected: true };
  const states = [];
  const display = observeDisplay(tv.window, {
    localCamera: () => camera,
    status: (state) => states.push(state),
    read: async (_, _signal, revision) => {
      if (revision === 5 || revision === 7) throw Error("Unavailable");
      return new Uint8Array([1]).buffer;
    },
  });
  display.update(picture);
  await setImmediate();
  camera.revision = 5;
  display.update(moving);
  await setImmediate();
  assert.equal(tv.picture.children[0].src, "blob:1");
  camera.revision = 6;
  tv.advance(300);
  await setImmediate();
  assert.equal(tv.picture.hidden, false);
  assert.equal(states.at(-1), "loading");
  display.update({ ...moving, revision: 6 });
  await setImmediate();
  assert.equal(tv.picture.children[0].src, "blob:2");
  assert.deepEqual(tv.draws, [], "No second pan after handoff");
  camera.revision = 7;
  display.update({ ...picture, revision: 7 });
  await setImmediate();
  tv.advance(300);
  await setImmediate();
  assert.equal(states.at(-1), "unavailable");
  assert.equal(tv.picture.hidden, true);
  display.update({ ...picture, revision: 8 });
  await setImmediate();
  display.update({ state: "blank", revision: 9 });
  assert.equal(states.at(-1), "blank");
  assert.equal(tv.picture.hidden, true);
  display.dispose();
});

test("monitor cards load independently, stack in sequence order and abort on withdrawal", async () => {
  const tv = television(true);
  tv.stop();
  const reads = new Map();
  const display = observeDisplay(tv.window, {
    status: () => {},
    read: async ({ visualSeq }, signal) => {
      if (!visualSeq) return new Uint8Array([1]).buffer;
      assert.ok(!reads.has(visualSeq));
      const work = Promise.withResolvers();
      reads.set(visualSeq, { signal, ...work });
      return work.promise;
    },
  });
  const cards = [1, 2, 3].map((seq) =>
    timedLayer(seq, 5000, {
      ...card,
      data: undefined,
      visualSeq: seq,
      kind: seq === 2 ? "image" : "portrait",
    }),
  );
  const weather = weatherLayer(4, "mist");
  const show = (cards) =>
    display.update({
      ...picture,
      nowMs: 5000,
      visual: snapshot(4, [...cards, weather]).visual,
    });
  show(cards);
  await setImmediate();
  assert.deepEqual([...reads.keys()], [1, 2]);
  const [fog] = tv.visual.children;
  assert.equal(fog["data-effect"], "mist");
  const png = Uint8Array.from(Buffer.from(card.data, "base64")).buffer;
  reads.get(2).resolve(png);
  await setImmediate();
  assert.deepEqual([...reads.keys()], [1, 2, 3]);
  const [, image] = tv.visual.children;
  assert.equal(image["data-effect"], "image");
  show(cards.slice(0, 2));
  assert.equal(reads.get(3).signal.aborted, true);
  reads.get(3).resolve(png);
  reads.get(1).resolve(png);
  await setImmediate();
  const [, portrait] = tv.visual.children;
  assert.equal(portrait["data-effect"], "portrait");
  assert.deepEqual(tv.visual.children, [fog, portrait, image]);
  display.dispose();
  assert.equal(tv.visual.children.length, 0);
  assert.deepEqual(tv.revoked.sort(), ["blob:1", "blob:2", "blob:3"]);
});

test("a monitor retries a stale image only after the new camera picture paints", async () => {
  const tv = television(true);
  tv.stop();
  const first = Promise.withResolvers();
  const reads = [];
  const display = observeDisplay(tv.window, {
    status: () => {},
    read: async ({ visualSeq }, _, revision) => {
      if (!visualSeq) return new Uint8Array([1]).buffer;
      reads.push([visualSeq, revision]);
      if (revision === 4) return first.promise;
      return Uint8Array.from(Buffer.from(card.data, "base64")).buffer;
    },
  });
  const { visual } = visualPacket(1, 5000, 5000, projectedCard(1));
  display.update({ ...picture, nowMs: 5000, visual });
  await setImmediate();
  first.reject(Error("Stale"));
  await setImmediate();
  tv.advance(200);
  const decoding = Promise.withResolvers();
  tv.decode.work = decoding.promise;
  display.update(cameraFrame(5, { ...visual, nowMs: 5200 }));
  await setImmediate();
  assert.deepEqual(reads, [[1, 4]]);
  tv.advance(100);
  decoding.resolve();
  await setImmediate();
  assert.deepEqual(reads, [
    [1, 4],
    [1, 5],
  ]);
  assert.equal(tv.visual.children[0]["data-effect"], "portrait");
  tv.advance(700);
  assert.equal(tv.visual.children.length, 0);
  display.dispose();
});

test("a monitor keeps the same portrait and weather through skipped camera frames", async () => {
  const tv = television(true);
  tv.stop();
  const cards = [];
  const display = observeDisplay(tv.window, {
    status: () => {},
    read: async (request, _, revision) => {
      if (request.visualSeq) {
        cards.push(revision);
        return Uint8Array.from(Buffer.from(card.data, "base64")).buffer;
      }
      return new Uint8Array([1]).buffer;
    },
  });
  const cue = { ...card, data: undefined, visualSeq: 1 };
  const { visual } = snapshot(2, [
    timedLayer(1, 5000, cue),
    weatherLayer(2, "mist"),
  ]);
  display.update({ ...picture, nowMs: 5000, visual });
  await setImmediate();
  const [fog, portrait] = tv.visual.children;
  assert.equal(portrait["data-effect"], "portrait");
  const delayed = Promise.withResolvers();
  tv.decode.work = delayed.promise;
  display.update(cameraFrame(5, visual));
  await setImmediate();
  assert.equal(tv.visual.children[0], fog);
  assert.equal(tv.visual.children[1], portrait);
  tv.advance(300);
  tv.decode.work = Promise.resolve();
  display.update(cameraFrame(6, { ...visual, nowMs: 5300 }));
  await setImmediate();
  delayed.resolve();
  await setImmediate();
  assert.deepEqual(cards, [4]);
  assert.equal(tv.picture.children[0].src, "blob:4");
  assert.equal(tv.visual.children[0], fog);
  assert.equal(tv.visual.children[1], portrait);
  tv.advance(700);
  assert.deepEqual(tv.visual.children, [fog]);
  display.update({ state: "blank", revision: 7 });
  assert.equal(tv.visual.children.length, 0);
  display.dispose();
});

test("a monitor joining an offscreen highlight first draws it at the approved position for the remaining time", async () => {
  const tv = television(true);
  tv.stop();
  const display = observeDisplay(tv.window, {
    status: () => {},
    read: async () => new Uint8Array([1]).buffer,
  });
  const { visual } = visualPacket(1, 5000);
  display.update(
    cameraFrame(5, {
      ...visual,
      layers: [{ ...visual.layers[0], cue: undefined, hiddenFocus: true }],
    }),
  );
  await setImmediate();
  assert.equal(tv.visual.children.length, 0);
  tv.advance(750);
  display.update(cameraFrame(6, { ...visual, nowMs: 5750 }));
  await setImmediate();
  assert.equal(tv.visual.children[0].children[0].style.left, "25%");
  tv.advance(250);
  assert.equal(tv.visual.children.length, 0);
  display.dispose();
});

test("an observer rejects late artwork and decoded cards after replacement or Blank", async () => {
  const tv = television(true);
  tv.stop();
  const pending = Promise.withResolvers();
  let signal;
  const display = observeDisplay(tv.window, {
    status: () => {},
    read: async (request, abort) => {
      if (request.visualSeq === 2) {
        signal = abort;
        return pending.promise;
      }
      return new Uint8Array([1]).buffer;
    },
  });
  const card = {
    kind: "image",
    durationMs: 1000,
    color: "#ffffff",
    placement: "left",
    visualSeq: 2,
  };
  display.update({
    ...picture,
    nowMs: 5000,
    visual: visualPacket(2, 5000, 5000, card).visual,
  });
  await setImmediate();
  assert.equal(signal.aborted, false);
  const replacement = Promise.withResolvers();
  tv.decode.work = replacement.promise;
  display.update({ ...picture, frame: "new", revision: 5 });
  await setImmediate();
  assert.equal(signal.aborted, true);
  assert.equal(tv.picture.hidden, true);
  display.update({ state: "blank", revision: 6 });
  pending.resolve(new ArrayBuffer(8));
  replacement.resolve();
  await setImmediate();
  assert.equal(tv.picture.hidden, true);
  assert.equal(tv.visual.children.length, 0);
  assert.deepEqual(tv.revoked, ["blob:1", "blob:2"]);
  display.dispose();
});
