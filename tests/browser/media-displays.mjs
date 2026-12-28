// Launch via the ignored Rust browser_media_walkthrough test.
/* global URL, window, HTMLMediaElement, performance, document, console, MutationObserver, Blob, Image, atob, Event */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { playbackRevision } from "../../src-tauri/web/playback-revision.js";
import { launchBrowser, mount } from "./harness.mjs";
import { screenClient } from "./screen-client.mjs";
import { checkLinkedVisuals } from "./visual-cues.mjs";

const input = JSON.parse(readFileSync(0, "utf8"));
const { scene, origin } = input;
const screenPath = "/api/screen/v" + playbackRevision + "/";
const assetEndpoint = "v" + playbackRevision + "/screen-asset";
const { gm, status, send, connect, receipt } = screenClient(input);
const browser = await launchBrowser();
const errors = [];
const transfers = [[], []];
// Only the test runner knows the temporary GM credential. Use the real
// browser adapter, host authorisation, timed snapshot and asset endpoints.
async function prepareMonitor() {
  const page = await browser.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(8000);
  await mount(page, "tests/browser/monitor-gm.jsx", {}, origin);
  const assets = [];
  for (const endpoint of ["call", assetEndpoint]) {
    await page.route(origin + "/api/gm/" + endpoint, (route) => {
      const request = route.request();
      if (endpoint === assetEndpoint) assets.push(request.postDataJSON());
      return route.continue({
        headers: {
          ...request.headers(),
          Authorization: "Bearer " + input.token,
        },
      });
    });
  }
  const frame = page.frameLocator("[data-screen-monitor] iframe");
  const movie = frame.locator("#film video");
  async function open() {
    await page.goto(origin);
    await page
      .getByRole("button", { name: "Now playing", exact: true })
      .click();
    await page.locator('[data-paint="ready"]').waitFor();
  }
  return {
    page,
    frame,
    movie,
    assets,
    open,
    moveMap: (pages) => moveMap(page, frame, pages),
  };
}

async function checkWatch(monitor, [speaker, silent]) {
  const { page, frame, movie, assets } = monitor;
  await monitor.open();
  await movie.waitFor();
  assert.deepEqual(await colour(frame), [255, 0, 0]);
  assert.ok(
    await movie.evaluate((v) => v.muted && !v.paused && v.videoWidth === 160),
  );
  const before = await movie.elementHandle();
  const screenTime = await speaker
    .locator("#film video")
    .evaluate((v) => v.currentTime);
  const monitorTime = await movie.evaluate((v) => v.currentTime);
  assert.ok(
    Math.abs(screenTime - monitorTime) < 0.5,
    "The GM joins the running TV clock",
  );
  assert.equal(await frame.locator("audio").count(), 0);
  await page.getByRole("button", { name: "Expand view" }).click();
  const tools = page.getByLabel("Live table tools");
  await tools.getByRole("button", { name: "Show pointer" }).click();
  const pointer = page.getByLabel("Point at screen");
  await pointer.hover();
  await speaker.locator("#pointer").waitFor();
  assert.equal(await silent.locator("#pointer").isVisible(), false);
  const rect = await pointer.boundingBox();
  await page.mouse.move(
    rect.x + rect.width * 0.75,
    rect.y + rect.height * 0.3,
    { steps: 12 },
  );
  await tools
    .getByRole("button", { name: "Show pointer", pressed: true })
    .click();
  await speaker.locator("#pointer").waitFor({ state: "hidden" });
  assert.equal(await silent.locator("#pointer").isVisible(), false);
  assert.equal(
    assets.filter((a) => a.frame).length,
    1,
    "No image download for pointer updates",
  );
  assert.ok(assets.some((a) => a.segment));
  assert.ok(assets.every((a) => !a.segment?.trackId.endsWith("-audio")));
  assert.ok(assets.every((a) => a.target === 1));
  await before.evaluate((v) => {
    window.monitoredMovie = v;
  });
}

// Exercise both a drag and a settled zoom through the joined GM's controls.
// The TVs slide their own maps, a moment after the reply to the GM.
async function moveMap(page, frame, pages) {
  const zoom = page.getByRole("button", { name: "Zoom in" });
  async function move(gesture) {
    // The last sample of a drag is also its final frame when the TVs got
    // every pixel of it. Wait for the updates to stop, not for one of them.
    let waiting = 0;
    let response;
    let last = performance.now();
    const updates = (request) =>
      request.url().endsWith("/api/gm/call") &&
      request.postDataJSON().args.input?.action === "updateLive";
    const asked = (request) => {
      if (updates(request)) waiting++;
    };
    const answered = (reply) => {
      if (!updates(reply.request())) return;
      waiting--;
      response = reply;
      last = performance.now();
    };
    page.on("request", asked);
    page.on("response", answered);
    await gesture();
    const until = performance.now() + 8000;
    while (!response || waiting || performance.now() - last < 300) {
      assert.ok(performance.now() < until, "The map did not settle");
      await delay(20);
    }
    page.off("request", asked);
    page.off("response", answered);
    if (!response.ok()) assert.fail(await response.text());
    const { screens } = await response.json();
    await page
      .locator(`[data-paint="ready"][data-revision="${screens[0].revision}"]`)
      .waitFor();
    await zoom.waitFor();
    return screens;
  }
  const map = page.getByRole("button", { name: "Map · Bay" });
  await zoom.waitFor();
  const { x, y, width, height } = await map.boundingBox();
  await move(async () => {
    await page.mouse.move(x + width * 0.9, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width * 0.1, y + height / 2, { steps: 6 });
    // From now on every frame shows where the map was let go.
    await page.evaluate(() => {
      const { contentDocument: view } = document.querySelector(
        "[data-screen-monitor] iframe",
      );
      const context = document
        .createElement("canvas")
        .getContext("2d", { willReadFrequently: true });
      window.jumps = [];
      window.watched = 0;
      const look = () => {
        window.watching = requestAnimationFrame(look);
        if (view.querySelector("[data-local-map]")) return;
        const image = view.querySelector("#picture > *");
        const { naturalWidth, naturalHeight } = image;
        context.drawImage(image, -naturalWidth / 2, -naturalHeight / 2);
        const [red, , blue] = context.getImageData(0, 0, 1, 1).data;
        window.watched++;
        if (red > blue) window.jumps.push(Math.round(performance.now()));
      };
      look();
    });
    await page.mouse.up();
  });
  const { jumps, watched } = await page.evaluate(() => {
    cancelAnimationFrame(window.watching);
    return { jumps: window.jumps, watched: window.watched };
  });
  assert.deepEqual(jumps, [], "The map jumped back after the drag");
  assert.ok(watched > 0, "The finished picture never took over");
  for (const display of [...pages, frame]) {
    const until = performance.now() + 5000;
    while (String(await colour(display)) !== "0,0,255")
      assert.ok(performance.now() < until, String(await colour(display)));
  }
  return move(() => zoom.click());
}

// Record two short samples on the same TV and media program. Timings are
// diagnostics, not fixed performance thresholds for every developer machine.
async function measureLiveMap(speaker, center, watching) {
  const sample = () =>
    speaker.evaluate((screenPath) => {
      const quality = document
        .querySelector("#film video")
        .getVideoPlaybackQuality();
      const sound = [...window.sounds].find((v) => v.src && !v.paused);
      const bytes = performance
        .getEntriesByType("resource")
        .filter((r) => r.name.includes(screenPath))
        .reduce((sum, r) => sum + r.encodedBodySize, 0);
      return {
        frames: quality.totalVideoFrames,
        dropped: quality.droppedVideoFrames,
        audio: sound?.currentTime,
        bytes,
      };
    }, screenPath);
  const first = await sample();
  const t = performance.now();
  const edit = await send("editLive", 0);
  edit.live.items[0].view.center = [center, 0.5];
  await send(
    "updateLive",
    0,
    { proof: edit.liveProof, scene: edit.live },
    edit,
  );
  const [continued] = await both("playing");
  const ms = Math.round(performance.now() - t);
  await delay(Math.max(0, 1200 - ms));
  const last = await sample();
  assert.ok(
    last.audio > first.audio + 0.2,
    "TV sound continued across the map edit",
  );
  console.log(
    "Monitor " +
      (watching ? "on" : "off") +
      " · map entry to both TV confirmations " +
      ms +
      " ms · TV 1 dropped " +
      (last.dropped - first.dropped) +
      "/" +
      (last.frames - first.frames) +
      " frames · " +
      (last.bytes - first.bytes) +
      " response bytes · audio advanced " +
      (last.audio - first.audio).toFixed(2) +
      " s",
  );
  return continued;
}

async function pair(target) {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (r.url().endsWith(screenPath + "media"))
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
  for (const key of ["multiVideo", "audioPlaylist", "audioGroups"])
    assert.ok(!(key in ready.mediaCapabilities));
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
  assert.ok(a.presentationId && a.presentationId === b.presentationId);
  await send("playback", 0, {
    presentationId: a.presentationId,
    playback: {
      id: a.playback.id,
      sequences: { 1: a.playback.seq, 2: b.playback.seq },
      op,
      value,
    },
  });
}
async function colour(page) {
  return page.locator("#picture > *").evaluate((image) => {
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2);
    return Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
  });
}

async function checkBuiltInSounds(pages, show) {
  // Keep this scenario independent of the size and ordering of the library.
  const clips = ["Rain", "Waves", "Thunder"].map((name) => {
    const clip = input.builtInSounds.find((sound) => sound.name === name);
    assert.ok(clip, `Missing built-in sound: ${name}`);
    return clip;
  });
  const ambience = { id: randomUUID(), name: "Coast", mode: "together" };
  const mix = await gm("scene_command", {
    action: "save",
    scene: {
      ...scene,
      id: "",
      revision: null,
      name: "Storm coast",
      audioGroups: [ambience],
      tracks: clips.map((clip) => ({
        ...scene.tracks[0],
        id: randomUUID(),
        name: clip.name,
        groupId: ambience.id,
        kind: "ambience",
        clipId: clip.id,
        cutId: clip.cuts[0].id,
        video: null,
        loop: true,
      })),
    },
  });
  for (const page of pages) await page.evaluate(() => window.sounds.clear());
  await show({ audioTarget: 0 }, mix);
  await both("playing");
  const waitForAll = (predicate) =>
    Promise.all(pages.map((page) => page.waitForFunction(predicate)));
  await waitForAll(() => {
    const players = [...window.sounds];
    if (
      players.length !== 3 ||
      players.some((p) => p.paused || p.currentTime < 0.2)
    )
      return false;
    window.ambience = players;
    return true;
  });
  // Seek near the shortest loop, then let all three reach their own end.
  // Track the same decoders through the wrap, including on the second TV.
  const firstEnd = Math.min(...clips.map((c) => c.durationMs));
  await control("seek", firstEnd - 1550);
  await waitForAll(() =>
    window.ambience.every((p) => !p.paused && p.currentTime > 26),
  );
  await waitForAll(() =>
    window.ambience.every(
      (p) => !p.paused && p.currentTime > 0.1 && p.currentTime < 8,
    ),
  );
  for (const page of pages)
    assert.equal(await page.evaluate(() => window.sounds.size), 3);
  await send("blank", 0);
  await Promise.all([receipt(1, "blank"), receipt(2, "blank")]);
  await waitForAll(() => window.ambience.every((p) => p.paused && !p.src));
  console.log(
    "Rain, Waves and Thunder each wrapped on both TVs with the same decoders.",
  );
}

// Screen 1 becomes a TV from before pieces. It paints and confirms a new
// picture for every turn, while Screen 2 only gets the change.
function withoutPieces(page) {
  return page.route(origin + screenPath + "{poll,frame}", (route) => {
    const postData = route.request().postDataJSON();
    delete postData.pieces;
    return route.continue({ postData });
  });
}

// Count whole pictures, not the checks that follow a decode.
function countPictures(page) {
  const seen = { pictures: 0 };
  page.on("response", async (response) => {
    if (!response.url().startsWith(origin + screenPath)) return;
    if ((await response.headerValue("content-type")) === "image/png")
      seen.pictures++;
  });
  return seen;
}

// The most any colour of one display differs from the other picture. A
// browser rounds a transparent edge differently from the host.
function difference(page, png) {
  return page.locator("#picture > *").evaluate(async (shown, data) => {
    const expected = new Image();
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    expected.src = URL.createObjectURL(
      new Blob([bytes], { type: "image/png" }),
    );
    await expected.decode();
    URL.revokeObjectURL(expected.src);
    const pixels = (image) => {
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d");
      // Clear pixels over a film have no colour of their own.
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, canvas.width, canvas.height).data;
    };
    const [a, b] = [pixels(shown), pixels(expected)];
    if (a.length !== b.length) return 255;
    return a.reduce((most, n, at) => Math.max(most, Math.abs(n - b[at])), 0);
  }, png);
}

const snapshot = (page) =>
  page.locator("#picture > *").evaluate((image) => {
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    canvas.getContext("2d").drawImage(image, 0, 0);
    return canvas.toDataURL().split(",")[1];
  });

// Press the real button of a joined GM. Its app follows the revision of
// every turn, and neither its monitor nor Screen 2 reads another picture.
async function pressTurns([older, newer]) {
  const { page, frame, assets, open } = await prepareMonitor();
  await open();
  await Promise.all([
    page.waitForResponse((res) => {
      const read = res.url().endsWith(assetEndpoint) && res.ok();
      const asset = read && res.request().postDataJSON();
      return asset && asset.target === 2 && asset.frame;
    }),
    page
      .getByLabel("Viewing screen")
      .selectOption({ label: "Watching Screen 2" }),
  ]);
  const showing = ({ revision }) =>
    page.locator(`[data-paint="ready"][data-revision="${revision}"]`).waitFor();
  await showing(await status(2));
  const tv = countPictures(newer);
  const reads = assets.length;
  const before = await snapshot(older);
  const next = page.getByRole("button", { name: "Next turn", exact: true });
  for (let press = 0; press < 4; press++) {
    const [response] = await Promise.all([
      page.waitForResponse((res) => {
        if (!res.url().endsWith("/api/gm/call")) return false;
        return res.request().postDataJSON().args.input?.sceneStep;
      }),
      next.click(),
    ]);
    if (!response.ok()) assert.fail(await response.text());
    const { screens } = await response.json();
    await showing(screens[1]);
    assert.equal(await page.getByText("unconfirmed").count(), 0);
  }
  // Three in the fight, so the fourth press shows the second turn.
  const after = await snapshot(older);
  assert.notEqual(after, before);
  assert.ok((await difference(newer, before)) > 60);
  for (const display of [newer, frame])
    assert.ok((await difference(display, after)) <= 2, "Another turn is shown");
  assert.equal(tv.pictures, 0);
  assert.deepEqual(
    assets.slice(reads).filter((asset) => asset.frame),
    [],
  );
  await page.close();
  console.log(
    "Four presses of Next turn moved an older TV, a TV with pieces and the GM's monitor together.",
  );
}

async function rapidTurns(pages, show, routing) {
  const { encounter } = input;
  await withoutPieces(pages[0]);
  const battle = await gm("scene_command", {
    action: "save",
    scene: {
      ...scene,
      id: "",
      revision: null,
      name: "Harbour watch",
      items: [
        {
          id: randomUUID(),
          kind: "initiative",
          annotations: { pins: false, routes: false, territories: false },
          sourceId: encounter.id,
          rect: [0.5, 0, 0.5, 1],
          fit: "contain",
        },
      ],
    },
  });
  await show(routing, battle);
  const initial = await both("playing");
  for (const [index, page] of pages.entries()) {
    await page.evaluate((withAudio) => {
      const film = document.getElementById("film");
      const picture = document.getElementById("picture");
      const movie = film.querySelector("video");
      const media = [movie, ...[...window.sounds].filter((el) => el.src)];
      if (media.length !== (withAudio ? 2 : 1) || media.some((el) => el.paused))
        throw Error("Expected the movie and routed sound to be playing");
      window.turnPlayers = media.map((el) => ({ el, start: el.currentTime }));
      window.gap = false;
      window.observer = new MutationObserver(() => {
        if (
          picture.hidden ||
          !picture.firstElementChild ||
          film.hidden ||
          movie !== film.querySelector("video")
        )
          window.gap = true;
      });
      window.observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributeFilter: ["hidden"],
      });
    }, index === 0);
  }

  // One slower receiver. The GM saves against the last file version,
  // without waiting for either TV to finish painting the previous turn.
  const frameUrl = origin + screenPath + "frame";
  let delayed = 0;
  let confirmationMs = 150;
  let conflicts = 0;
  const record = (response) => {
    if (response.url() === frameUrl && response.status() === 409) conflicts++;
  };
  pages[0].on("response", record);
  const slowPaint = async (route) => {
    if (route.request().postDataJSON().confirm) {
      delayed++;
      await delay(confirmationMs);
    }
    await route.fallback();
  };
  await pages[0].route(frameUrl, slowPaint);
  const moved = countPictures(pages[1]);
  const burst = [...Array(20).fill(1), ...Array(6).fill(-1)];
  const turns = [...burst, 1, 1, -1, -1];
  let position = 0;
  for (const [index, step] of turns.entries()) {
    // These four confirmations outlast the host's one-second pickup
    // window. An active decoder still has time left in its request.
    if (index === burst.length) confirmationMs = 1200;
    position += step;
    encounter.extra.turn = position % 3;
    encounter.extra.round = 1 + Math.floor(position / 3);
    const saved = await gm("save_element", encounter);
    encounter.baseVersion = saved.version;
  }
  const { preview } = await send("preview", 0, { scene: battle, routing });
  for (const [index, page] of pages.entries()) {
    const { playback } = await receipt(index + 1, "showing");
    assert.equal(
      playback.interrupted,
      false,
      `Screen ${index + 1} reported ${playback.status} after ${turns.length} turn saves (${conflicts} frame conflicts on Screen 1)`,
    );
    assert.equal(playback.id, initial[index].id);
    assert.equal(playback.seq, initial[index].seq);
    await page.evaluate(() => {
      window.observer.disconnect();
      if (window.gap) throw Error("Screen dropped during rapid turns");
      for (const { el, start } of window.turnPlayers) {
        if (!el.src || el.paused || el.currentTime <= start + 1)
          throw Error(el.tagName + " stopped advancing during rapid turns");
      }
    });
    // Check the actual painted pixels against the final saved turn.
    const most = await difference(page, preview.data);
    assert.ok(most <= 2 * index, `Stale turn order on Screen ${index + 1}`);
  }
  await pages[0].unroute(frameUrl, slowPaint);
  pages[0].off("response", record);
  console.log(
    `${turns.length} turn saves, ${delayed} delayed confirmations and ${conflicts} frame conflicts on Screen 1.`,
  );
  assert.equal(delayed, turns.length);
  assert.equal(conflicts, 0);
  assert.equal(moved.pictures, 0);
  await pressTurns(pages);
}

// The film lasts 24 seconds and does not loop. A check that expects it to
// keep playing starts here, or a slow computer reaches its end first.
async function rewind(page) {
  await control("seek", 0);
  await page.waitForFunction(() =>
    window.turnPlayers.every(
      ({ el }) => !el.paused && !el.seeking && el.currentTime < 2,
    ),
  );
}

async function slowRedraw(page) {
  await rewind(page);
  // A competing edit can still overtake a paint. Hold the replacement
  // until the stale overlay expires and verify the independent A/V lease.
  const { revision } = await status(1);
  const url = origin + screenPath + "frame";
  let confirmations = 0;
  const race = async (route) => {
    if (!route.request().postDataJSON().confirm) return route.fallback();
    if (++confirmations === 1) {
      return route.fulfill({ status: 409, json: { retryPicture: revision } });
    }
    await page.waitForFunction(() => document.getElementById("picture").hidden);
    await page.evaluate(() => {
      if (document.getElementById("film").hidden)
        throw Error("A late turn cleared the approved video");
      for (const { el } of window.turnPlayers)
        if (!el.src || el.paused)
          throw Error(el.tagName + " stopped with the stale overlay");
    });
    return route.continue();
  };
  await page.route(url, race);
  const { encounter } = input;
  encounter.extra.turn = (encounter.extra.turn + 1) % 3;
  if (!encounter.extra.turn) encounter.extra.round++;
  const saved = await gm("save_element", encounter);
  encounter.baseVersion = saved.version;
  await both("playing");
  await page.unroute(url, race);
  assert.equal(confirmations, 2);
}

async function switchTabs(page) {
  // Headless pages stay foregrounded. Simulate only the visibility change,
  // keeping the real H.264 and AAC players, clocks and host connection.
  const hide = (hidden) =>
    page.evaluate((hidden) => {
      if (hidden)
        Object.defineProperty(document, "hidden", {
          configurable: true,
          value: true,
        });
      else delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  // Leave enough of the film to cross a full display lease.
  await rewind(page);
  const before = await playing(1, "playing");
  await page.evaluate(() => {
    for (const player of window.turnPlayers) {
      player.start = player.el.currentTime;
      player.el.addEventListener("pause", () => (player.paused = true));
    }
  });
  const advancing = (seconds) =>
    page.evaluate((seconds) => {
      for (const player of window.turnPlayers) {
        const { el, start, paused } = player;
        if (paused || el.paused || !el.src || el.currentTime <= start + seconds)
          throw Error(el.tagName + " interrupted during a tab switch");
        player.start = el.currentTime;
      }
    }, seconds);
  // Force the same redraw race as a save overtaking the first hidden
  // poll. Only a matching previous paint permits a retry with audio.
  const { revision } = await status(1);
  const poll = origin + screenPath + "poll";
  let retried = false;
  const conflict = (route) => {
    if (retried || !route.request().postDataJSON().background)
      return route.continue();
    retried = true;
    return route.fulfill({ status: 409, json: { retryPicture: revision } });
  };
  await page.route(poll, conflict);
  await hide(true);
  await receipt(1, "background");
  await page.unroute(poll, conflict);
  assert.equal(retried, true);
  const { encounter } = input;
  encounter.extra.turn = (encounter.extra.turn + 1) % 3;
  if (!encounter.extra.turn) encounter.extra.round++;
  await Promise.all([gm("save_element", encounter), delay(16000)]);
  const hidden = await status(1);
  assert.equal(hidden.display, "background");
  assert.equal(hidden.playback.status, "playing");
  assert.equal(hidden.playback.interrupted, false);
  await advancing(14);
  await hide(false);
  const after = await playing(1, "playing");
  assert.equal(after.id, before.id);
  assert.equal(after.seq, before.seq);
  assert.equal(after.interrupted, false);
  await delay(350);
  await advancing(0.1);
  await page.evaluate(() => {
    const film = document.getElementById("film");
    if (film.hidden || film.querySelector("video") !== window.turnPlayers[0].el)
      throw Error("The original video did not return with the picture");
  });

  // The host can still pause and release both players while hidden.
  await hide(true);
  await receipt(1, "background");
  await control("pause");
  await page.waitForFunction(
    () => window.turnPlayers.every(({ el }) => el.paused && el.src),
    null,
    { polling: 50 },
  );
  await send("blank", 0);
  await receipt(1, "blank");
  await page.waitForFunction(
    () => window.turnPlayers.every(({ el }) => el.paused && !el.src),
    null,
    { polling: 50 },
  );
  await hide(false);
}

try {
  const monitor = await prepareMonitor();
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
  const baseline = await measureLiveMap(a, 0.3, false);
  assert.equal(baseline.id, start.id);
  assert.equal(baseline.seq, start.seq);
  await checkWatch(monitor, pages);
  const before = await a.evaluate(() => [...window.sounds][0].currentTime);
  const continued = await measureLiveMap(a, 0.75, true);
  assert.equal(continued.id, start.id);
  assert.equal(continued.seq, start.seq);
  for (const page of pages) assert.deepEqual(await colour(page), [0, 0, 255]);
  await monitor.page
    .locator(
      '[data-paint="ready"][data-revision="' +
        (await status(1)).revision +
        '"]',
    )
    .waitFor();
  assert.deepEqual(await colour(monitor.frame), [0, 0, 255]);
  assert.ok(
    await monitor.movie.evaluate(
      (v) => window.monitoredMovie === v && !v.paused,
    ),
  );
  await a.waitForFunction(
    (previous) => [...window.sounds][0].currentTime > previous + 0.2,
    before,
  );
  await control("pause");
  await both("paused");
  await control("seek", 12000);
  await monitor.movie.evaluate((v) => {
    if (v !== window.monitoredMovie) throw Error("The GM video was replaced");
  });
  await monitor.page.waitForFunction(() => {
    const v = document.querySelector("[data-screen-monitor] iframe")
      .contentWindow.monitoredMovie;
    return v.paused && !v.seeking && Math.abs(v.currentTime - 12) < 0.15;
  });
  await monitor.page.goto("about:blank");
  console.log(
    "A joined GM followed the TV movie, map and paused seek. A pointer sweep transferred no picture bytes.",
  );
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
      playbackRevision: 0,
      scene: { ...twin, tracks: [first] },
    }),
    /Update (?:or reload the GM app|the host)/,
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
  await checkLinkedVisuals(
    pages,
    scene,
    { ...screenClient(input), control, monitor },
    input.builtInSounds.find((clip) => clip.name === "Waves"),
  );
  for (const page of pages) await page.evaluate(() => window.sounds.clear());
  const music = {
    id: randomUUID(),
    name: "Songs",
    mode: "playlist",
    repeat: true,
  };
  const playlist = await gm("scene_command", {
    action: "save",
    scene: {
      ...scene,
      id: "",
      revision: null,
      name: "Two songs",
      audioGroups: [music],
      tracks: ["Opening", "Closing"].map((name) => ({
        ...scene.tracks[0],
        id: randomUUID(),
        name,
        kind: "music",
        groupId: music.id,
        video: null,
        loop: true,
      })),
    },
  });
  await show({ audioTarget: 0 }, playlist);
  const [songs] = await both("playing");
  assert.equal(songs.audioGroups[0].playlistDurationMs, 48_000);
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
  await rapidTurns(pages, show, payload.routing);
  await slowRedraw(a);
  await switchTabs(a);
  await Promise.all([receipt(1, "blank"), receipt(2, "blank")]);
  await checkBuiltInSounds(pages, show);
  assert.deepEqual(errors, []);
  console.log(
    "Two displays decoded H.264, routed AAC, updated maps, controlled playback, switched video layers, advanced a repeating playlist and kept playing through rapid turns. A simulated tab switch preserved playback and Blank stopped it while hidden.",
  );
} finally {
  await browser.close();
}
