// Launch via the ignored Rust browser_media_walkthrough test.
/* global URL, window, HTMLMediaElement, performance, document, console */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { launchBrowser } from "./harness.mjs";
import { screenClient } from "./screen-client.mjs";

const input = JSON.parse(readFileSync(0, "utf8"));
const { scene, origin } = input;
const { status, send, connect } = screenClient(input, 3);
const browser = await launchBrowser();
const errors = [];
const transfers = [[], []];
async function pair(target) {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (r.url().endsWith("/api/screen/media"))
      transfers[target - 1].push(r.postDataJSON());
  });
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  await page.goto(origin + "/screen");
  await page.evaluate(() => {
    // Collect the real decoder instances, including off-DOM soundtrack
    // elements. Leave Chromium's play, pause and Web Audio behavior intact.
    window.movies = new Set();
    window.sounds = new Set();
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (this.src.startsWith("blob:"))
        (this.tagName === "VIDEO" ? window.movies : window.sounds).add(this);
      return play.call(this);
    };
  });
  const ready = await connect(page, target);
  assert.equal(ready.mediaCapabilities?.video, true, "Chromium H.264 support");
  assert.equal(ready.mediaCapabilities?.audio, true, "Chromium AAC support");
  return page;
}

async function playing(target, expected) {
  let state;
  const end = performance.now() + 12000;
  do {
    state = await status(target);
    if (state.playbackError)
      throw Error("Screen " + target + " " + state.playbackError);
    if (state.display === "showing" && state.playback?.status === expected)
      return state.playback;
    await delay(70);
  } while (performance.now() < end);
  throw Error(
    "Screen " +
      target +
      " expected " +
      expected +
      ", got " +
      JSON.stringify({
        display: state.display,
        pending: state.pendingPlayback?.status,
        current: state.playback?.status,
        errors,
      }),
  );
}

const both = (expected) =>
  Promise.all([playing(1, expected), playing(2, expected)]);
async function control(op, value) {
  const [a, b] = await Promise.all([status(1), status(2)]);
  assert.equal(a.playback.id, b.playback.id);
  await send("playback", 0, {
    playback: {
      id: a.playback.id,
      sequences: { 1: a.playback.seq, 2: b.playback.seq },
      op,
      value,
    },
  });
}
async function colour(page) {
  return page.locator("#picture img").evaluate((image) => {
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2);
    return Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
  });
}
try {
  const a = await pair(1);
  const b = await pair(2);
  const pages = [a, b];
  const payload = { scene, routing: { audioTarget: 1 } };
  const approval = await send("preview", 0, payload);
  await send(
    "show",
    0,
    { ...payload, proof: approval.preview.proof },
    approval,
  );
  const [start] = await both("playing");
  for (const page of pages) {
    await page.waitForFunction(
      () => document.querySelector("#film video")?.currentTime > 0.5,
    );
    assert.equal(
      await page
        .locator("#film video")
        .evaluate(
          (v) => v.muted && v.videoWidth === 160 && v.videoHeight === 90,
        ),
      true,
    );
    assert.deepEqual(await colour(page), [255, 0, 0]);
  }
  await a.waitForFunction(() =>
    [...window.sounds].some((el) => !el.paused && el.currentTime > 0.45),
  );
  const before = await a.evaluate(() => [...window.sounds][0].currentTime);
  const edit = await send("editLive", 0);
  edit.live.items[0].view.center = [0.75, 0.5];
  await send(
    "updateLive",
    0,
    { proof: edit.liveProof, scene: edit.live },
    edit,
  );
  const [continued] = await both("playing");
  assert.equal(continued.id, start.id);
  assert.equal(continued.seq, start.seq);
  for (const page of pages) assert.deepEqual(await colour(page), [0, 0, 255]);
  await a.waitForFunction(
    (previous) => [...window.sounds][0].currentTime > previous + 0.2,
    before,
  );
  await control("pause");
  await both("paused");
  await control("seek", 12000);
  for (const page of pages)
    await page.waitForFunction(() =>
      [...window.movies, ...window.sounds].every(
        (el) =>
          el.paused && !el.seeking && Math.abs(el.currentTime - 12) < 0.15,
      ),
    );
  await control("play");
  await both("playing");
  for (const page of pages)
    await page.waitForFunction(() =>
      [...window.movies, ...window.sounds].every(
        (el) => !el.paused && el.currentTime > 12.4,
      ),
    );
  await control("stop");
  await a.waitForFunction(() =>
    [...window.sounds].every((el) => el.paused && !el.src),
  );
  for (const [i, page] of pages.entries()) {
    assert.deepEqual(
      await page.evaluate(() => [window.movies.size, window.sounds.size]),
      [1, i === 0 ? 1 : 0],
    );
    const state = await status(i + 1);
    assert.equal(state.display, "showing");
    assert.equal(state.playback.stopped, true);
    const sound = transfers[i].filter((t) => t.trackId.endsWith("-audio"));
    assert.equal(sound.length > 0, i === 0);
    assert.equal(
      transfers[i].filter((t) => t.index === 0).length,
      i === 0 ? 2 : 1,
      "no decoder restart during redraw",
    );
  }
  await send("blank", 0);
  for (const page of pages)
    await page.waitForFunction(() =>
      [...window.movies].every((v) => v.paused && !v.src),
    );
  assert.deepEqual(errors, []);
  console.log(
    "Two displays decoded H.264. Only Screen 1 fetched and played AAC. The sources survived a live map redraw, pause, seek and resume. Stop removed audio and Blank closed both videos.",
  );
} finally {
  await browser.close();
}
