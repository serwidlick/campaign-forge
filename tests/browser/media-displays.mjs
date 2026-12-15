// Launch via the ignored Rust browser_media_walkthrough test.
/* global URL, window, HTMLMediaElement, performance, document, console */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { launchBrowser } from "./harness.mjs";
import { screenClient } from "./screen-client.mjs";

const input = JSON.parse(readFileSync(0, "utf8"));
const { scene, origin } = input;
const { gm, status, send, connect, receipt } = screenClient(input, 3);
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
  assert.equal(ready.mediaCapabilities?.multiVideo, true);
  assert.equal(ready.mediaCapabilities?.audioPlaylist, true);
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
  await send("stopAudio", 0);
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
  await control("pause");
  await both("paused");
  await control("play");
  await both("playing");
  await control("restart");
  await both("playing");
  for (const page of pages) {
    await page.waitForFunction(() => {
      const film = document.querySelector("#film video");
      return film && !film.paused && film.currentTime < 8;
    });
    assert.ok(
      await page.evaluate(() => [...window.sounds].every((el) => !el.src)),
    );
  }
  await control("resumeAudio");
  await a.waitForFunction(() =>
    [...window.sounds].some((el) => !el.paused && el.currentTime > 0.3),
  );
  assert.equal(await b.evaluate(() => window.sounds.size), 0);
  await send("blank", 0);
  for (const page of pages)
    await page.waitForFunction(() =>
      [...window.movies].every((v) => v.paused && !v.src),
    );
  await Promise.all([receipt(1, "blank"), receipt(2, "blank")]);
  const show = async (routing, layout = scene) => {
    const input = { scene: layout, routing };
    const preview = await send("preview", 0, input);
    await send("show", 0, { ...input, proof: preview.preview.proof }, preview);
  };
  await show(payload.routing);
  await both("playing");
  for (const page of pages) {
    await page.evaluate(() => {
      const film = document.getElementById("film");
      window.previous = film.querySelector("video");
      window.gap = false;
      window.observer = new MutationObserver(() => {
        if (film.hidden || !film.querySelector("video")) window.gap = true;
      });
      window.observer.observe(film, { childList: true, attributes: true });
    });
  }
  await show(payload.routing);
  for (const page of pages) {
    await page.waitForFunction(() => {
      const movie = document.querySelector("#film video");
      return movie && movie !== window.previous && !movie.paused;
    });
    assert.ok(
      await page.evaluate(() => {
        window.observer.disconnect();
        return !window.gap && !window.previous.src;
      }),
      "Swap movies without hiding the previous frame before paint",
    );
  }
  await both("playing");
  await show({ poster: true });
  for (const target of [1, 2]) {
    const state = await receipt(target, "showing");
    assert.equal(state.liveEligibility, "poster");
  }
  await send("blank", 0);
  await Promise.all([receipt(1, "blank"), receipt(2, "blank")]);

  // Reuse the same prepared file twice. Track identity, not the source file,
  // must distinguish the decoders, placements, rates and audio destinations.
  const [first] = scene.tracks;
  const second = {
    ...first,
    id: randomUUID(),
    name: "Silent inset",
    video: {
      ...first.video,
      rect: [0.6, 0.6, 0.4, 0.4],
      fit: "cover",
      audio: false,
      rate: 0.5,
    },
  };
  const twin = await gm("scene_command", {
    action: "save",
    scene: {
      ...scene,
      id: "",
      revision: null,
      name: "Twin videos",
      items: [{ ...scene.items[0], rect: [0.4, 0.4, 0.2, 0.2] }],
      tracks: [first, second],
    },
  });
  await assert.rejects(
    gm("scene_command", {
      action: "save",
      multiVideo: false,
      scene: { ...twin, tracks: [first] },
    }),
    /Update the GM app/,
  );
  await show(payload.routing, twin);
  const [multi] = await both("playing");
  for (const page of pages) {
    await page.waitForFunction(() => {
      const movies = [...document.querySelectorAll("#film video")];
      return (
        movies.length === 2 &&
        movies.every((v) => !v.hidden && !v.paused && v.currentTime > 0.25)
      );
    });
    assert.deepEqual(
      await page
        .locator("#film video")
        .evaluateAll((movies) =>
          movies.map((v) => [
            v.style.left,
            v.style.top,
            v.style.objectFit,
            v.muted,
          ]),
        ),
      [
        ["0%", "0%", "contain", true],
        ["60%", "60%", "cover", true],
      ],
    );
  }
  const update = await send("editLive", 0);
  assert.equal(update.live.tracks.length, 2);
  update.live.items[0].view.center = [0.75, 0.5];
  await send(
    "updateLive",
    0,
    { proof: update.liveProof, scene: update.live },
    update,
  );
  const [redrawn] = await both("playing");
  assert.equal(redrawn.id, multi.id);
  await control("pause");
  await both("paused");
  await control("seek", 8000);
  for (const page of pages) {
    await page.waitForFunction(() => {
      const [a, b] = document.querySelectorAll("#film video");
      return (
        a?.paused &&
        b?.paused &&
        !a.seeking &&
        !b.seeking &&
        Math.abs(a.currentTime - 8) < 0.15 &&
        Math.abs(b.currentTime - 4) < 0.15
      );
    });
    assert.deepEqual(await colour(page), [0, 0, 255]);
  }
  for (const transfer of transfers) {
    assert.ok(transfer.some((t) => t.trackId === second.id));
    assert.ok(!transfer.some((t) => t.trackId === second.id + "-audio"));
  }
  await send("blank", 0);
  for (const page of pages)
    await page.waitForFunction(() =>
      [...window.movies].every((v) => v.paused && !v.src),
    );
  await Promise.all([receipt(1, "blank"), receipt(2, "blank")]);
  for (const page of pages) await page.evaluate(() => window.sounds.clear());
  const playlist = await gm("scene_command", {
    action: "save",
    scene: {
      ...scene,
      id: "",
      revision: null,
      name: "Two songs",
      audioMode: "repeatPlaylist",
      tracks: ["Opening", "Closing"].map((name) => ({
        ...scene.tracks[0],
        id: randomUUID(),
        name,
        kind: "music",
        video: null,
        loop: true,
      })),
    },
  });
  await show({ audioTarget: 0 }, playlist);
  const [songs] = await both("playing");
  assert.equal(songs.playlistDurationMs, 48_000);
  assert.deepEqual(
    songs.tracks.map((t) => t.playlistStartMs),
    [0, 24_000],
  );
  for (const page of pages) {
    await page.waitForFunction(() => {
      const active = [...window.sounds].filter(
        (el) => !el.paused && el.currentTime > 0.3,
      );
      if (active.length !== 1 || window.sounds.size !== 2) return false;
      window.opening = active[0];
      return true;
    });
  }
  // Seek just before the boundary and let the actual receiver clock
  // perform each hand-off, including the wrap back to the first entry.
  for (const [seek, opening] of [
    [23_000, false],
    [47_000, true],
  ]) {
    await control("seek", seek);
    await Promise.all(
      pages.map((page) =>
        page.waitForFunction((first) => {
          const active = [...window.sounds].filter((el) => !el.paused);
          return (
            active.length === 1 &&
            (active[0] === window.opening) === first &&
            active[0].currentTime > 0.3 &&
            active[0].currentTime < 8
          );
        }, opening),
      ),
    );
  }
  await send("blank", 0);
  await Promise.all([receipt(1, "blank"), receipt(2, "blank")]);
  assert.deepEqual(errors, []);
  console.log(
    "Two displays decoded H.264, routed AAC, updated maps, controlled playback, switched video layers and advanced a repeating playlist together.",
  );
} finally {
  await browser.close();
}
