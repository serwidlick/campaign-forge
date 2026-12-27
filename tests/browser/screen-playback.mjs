// Run with FFMPEG pointing to the host encoder. Synthetic, in-memory media
// exercises real MSE decoders in isolation. All HTTP requests are intercepted.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { launchBrowser } from "./harness.mjs";

const duration = 12;
function fixture(video, longGroups = false) {
  const source = video
    ? "testsrc2=size=160x90:rate=24"
    : "sine=frequency=440:sample_rate=48000";
  const options = video
    ? [
        "-an",
        // A registration mark on the moving fixture changes from red to
        // cyan near the end. Both positions and colour survive H.264.
        "-vf",
        [
          "drawbox=x=8:y=8:w=70:h=56:c=black:t=fill",
          "drawbox=x=30:y=24:w=12:h=12:c=red:t=fill",
          "drawbox=x=30:y=24:w=12:h=12:c=cyan:t=fill:enable='gte(t,10)'",
        ].join(","),
        "-c:v",
        "libx264",
        "-profile:v",
        longGroups ? "main" : "baseline",
        "-level:v",
        longGroups ? "3.1" : "4.0",
        "-bf",
        "0",
        "-g",
        longGroups ? "144" : "24",
        ...(longGroups ? ["-force_key_frames", "0,5,11,17,22"] : []),
        "-sc_threshold",
        "0",
        "-video_track_timescale",
        "90000",
      ]
    : ["-vn", "-c:a", "aac", "-b:a", "64k", "-frag_duration", "1000000"];
  const out = execFileSync(
    process.env.FFMPEG || "ffmpeg",
    [
      "-nostdin",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      source,
      "-t",
      String(longGroups ? 24 : duration),
      ...options,
      "-movflags",
      "empty_moov+default_base_moof+skip_trailer+frag_keyframe",
      "-f",
      "mp4",
      "pipe:1",
    ],
    { windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
  );
  const data = [],
    times = [];
  let start = 0;
  for (let at = 0; at < out.length; at += out.readUInt32BE(at)) {
    assert.ok(out.readUInt32BE(at) >= 8);
    if (out.toString("ascii", at + 4, at + 8) !== "moof") continue;
    data.push(out.subarray(start, at));
    start = at;
    const meta = out.indexOf("tfdt", at) + 4;
    const ticks =
      out[meta] === 1
        ? Number(out.readBigUInt64BE(meta + 4))
        : out.readUInt32BE(meta + 4);
    times.push(Math.floor(ticks / (video ? 90 : 48)));
  }
  data.push(out.subarray(start));
  if (longGroups) {
    assert.deepEqual(times, [0, 5000, 11000, 17000, 22000]);
    const profile = out.indexOf("avcC") + 5;
    assert.equal(out.toString("hex", profile, profile + 3), "4d401f");
  } else assert.ok(times.length >= duration);
  return { data, times };
}

const sources = {
  video: fixture(true),
  audio: fixture(false),
  long: fixture(true, true),
};
const documentText = readFileSync("src-tauri/web/screen.html", "utf8");
const modules = new Map(
  [
    "screen-playback.js",
    "screen-display.js",
    "screen-pieces.js",
    "screen-observer.js",
    "screen-cues.js",
    "screen-effects.js",
    "screen-recipes.js",
    "screen-particles.js",
    "screen-weather.js",
    "screen-shaders.js",
    "screen-media-stream.js",
    "playback-gain.js",
    "video-profiles.js",
    "video-layout.js",
  ].map((file) => ["/" + file, readFileSync("src-tauri/web/" + file, "utf8")]),
);
const browser = await launchBrowser();
const page = await browser.newPage();
page.setDefaultTimeout(7000);
const errors = [];
page.on("pageerror", (error) => errors.push(String(error)));
const fetches = [];
let deferred, staleSeek;
const firstMainFrame = Promise.withResolvers();
await page.route("**/*", async (route) => {
  const req = route.request(),
    url = new URL(req.url());
  if (url.origin !== "http://127.0.0.1") return route.abort();
  if (url.pathname === "/")
    return route.fulfill({ contentType: "text/html", body: documentText });
  if (url.pathname === "/visual-presets.json")
    return route.fulfill({
      contentType: "application/json",
      body: readFileSync("src-tauri/visual-presets.json"),
    });
  if (modules.has(url.pathname))
    return route.fulfill({
      contentType: "application/javascript",
      body: modules.get(url.pathname),
    });
  assert.equal(url.pathname, "/api/screen/v3/media");
  assert.equal(req.headers().authorization, "Bearer paired");
  const { trackId, index, playbackId } = req.postDataJSON();
  fetches.push({ trackId, index, playbackId });
  if (
    (playbackId === "withdrawn" && index >= 6) ||
    (playbackId === "bad-proposal" && index === 1)
  )
    return route.fulfill({
      status: 409,
      contentType: "application/json",
      body: "{}",
    });
  if (playbackId === "inn" && trackId === "film" && index === 6 && !staleSeek)
    await new Promise((resolve) => {
      staleSeek = resolve;
    });
  if (playbackId === "long-gops" && index === 1) await firstMainFrame.promise;
  if (
    playbackId === "next" &&
    trackId === "ambience" &&
    index === 1 &&
    !deferred
  )
    await new Promise((resolve) => {
      deferred = resolve;
    });
  const source =
    playbackId === "long-gops"
      ? sources.long
      : trackId === "film" || trackId === "inset"
        ? sources.video
        : sources.audio;
  const body = source.data[index];
  assert.ok(body);
  await route.fulfill({
    body,
    contentType: "application/octet-stream",
    headers: { "X-Screen-Time": String(Date.now()) },
  });
});

// Sample the actual composition, including the PNG's transparent pixels,
// browser object-fit, cropping and letterboxing. The 160x90 movie has a
// mark at (36,30). Its 1120x450 frame starts at (160,180) in the 1600x900
// scene. Cover crops 90 scene pixels vertically, fit adds 160 on each side.
// With zoom 1.25 the 1400 × 787.5 picture overflows by 280 × 337.5.
// Anchoring at (25%,20%) shifts the mark by 70 × 67.5 from its scaled position.
const markers = { cover: [412, 300], contain: [500, 330], focused: [405, 375] };
async function verifyOverlay(fit, colour) {
  const { width, height } = page.viewportSize();
  const scale = Math.min(width / 1600, height / 900);
  const [mx, my] = markers[fit];
  const cx = width / 2 + (mx - 800) * scale;
  const cy = height / 2 + (my - 450) * scale;
  const half = Math.ceil(scale * 58);
  const clip = {
    x: Math.round(cx) - half,
    y: Math.round(cy) - half,
    width: 2 * half,
    height: 2 * half,
  };
  const png = await page.screenshot({ clip, type: "png" });
  const result = await page.evaluate(
    async ({ png, colour }) => {
      const image = new Image();
      image.src = "data:image/png;base64," + png;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const mark = [],
        overlay = [];
      for (let i = 0; i < pixels.length; i += 4) {
        const r = pixels[i],
          g = pixels[i + 1],
          b = pixels[i + 2];
        if (r < 50 && g > 190 && b < 50) overlay.push(i / 4);
        if (
          colour === "red"
            ? r > 175 && g < 70 && b < 70
            : r < 70 && g > 160 && b > 160
        )
          mark.push(i / 4);
      }
      function centre(points) {
        if (!points.length) return null;
        const xs = points.map((p) => p % canvas.width);
        const ys = points.map((p) => Math.floor(p / canvas.width));
        const mid = (a) => (Math.min(...a) + Math.max(...a) + 1) / 2;
        return [mid(xs), mid(ys)];
      }
      return {
        overlay: centre(overlay),
        mark: centre(mark),
        corner: [...pixels.slice(0, 3)],
      };
    },
    { png: png.toString("base64"), colour },
  );
  const label = JSON.stringify({ width, height, fit, colour, ...result });
  assert.ok(
    result.overlay?.every((v) => Math.abs(v - half) <= 1.5),
    label,
  );
  if (colour === "blank") {
    assert.equal(result.mark, null, label);
    assert.ok(
      result.corner.every((v) => v < 50),
      label,
    );
  } else {
    assert.ok(
      result.mark?.every(
        (v, index) => Math.abs(v - result.overlay[index]) <= 2.5,
      ),
      label,
    );
  }
}

async function presentFilm(id, fit, end = "hold", paused = true) {
  await page.evaluate(
    async ({ id, fit, end, marker, paused }) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1600;
      canvas.height = 900;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#00ff00";
      ctx.fillRect(marker[0] - 8, marker[1] - 8, 16, 16);
      const foreground = new Image();
      foreground.src = canvas.toDataURL("image/png");
      await foreground.decode();
      const video = { ...filmTrack.video, fit, end, posterMs: 600 };
      if (fit === "focused")
        Object.assign(video, {
          fit: "cover",
          crop: { x: 0.25, y: 0.2, zoom: 1.25 },
          border: "gold",
        });
      program = {
        id,
        seq: 1,
        tracks: [{ ...filmTrack, video }],
        startMs: Date.now(),
        positionMs: 600,
        paused,
        volume: 1,
      };
      sync(program, null);
      await receiver.beforePaint(new AbortController().signal);
      receiver.paint(foreground);
      document.getElementById("lobby").hidden = true;
      document.getElementById("picture").replaceChildren(foreground);
    },
    { id, fit, end, marker: markers[fit], paused },
  );
  await page.waitForFunction(() => {
    const video = document.querySelector("#film video");
    return (
      video?.readyState >= 2 &&
      !video.seeking &&
      video.paused === program.paused &&
      video.currentTime >= 0.5
    );
  });
}

async function switchFilm(id, { hold = true, lease } = {}) {
  await page.evaluate((id) => {
    window.proposal = { ...program, id, seq: 1, startMs: 0 };
    sync(compact(program), proposal);
  }, id);
  await page.waitForFunction(
    () => receiver.report().pending?.status === "ready",
  );
  await page.evaluate(
    ({ hold, lease }) => {
      if (lease) sync(compact(program), compact(proposal), null, null, lease);
      window.outgoing = document.querySelector("#film video");
      const oldId = program.id;
      program = { ...proposal, seq: 2, startMs: Date.now() + 250 };
      sync(program, null, null, hold ? oldId : undefined);
    },
    { hold, lease },
  );
}

async function checkCut() {
  await presentFilm("first", "contain", "hold", false);
  await switchFilm("second");
  const held = () =>
    page.evaluate(
      () =>
        outgoing.isConnected &&
        outgoing.paused &&
        outgoing.readyState >= 2 &&
        !document.getElementById("film").hidden,
    );
  assert.ok(await held(), "Keep the old frame on commit");
  await verifyOverlay("contain", "red");
  await page.evaluate(() => receiver.beforePaint(new AbortController().signal));
  assert.ok(await held(), "Keep it through the wait for frame confirmation");
  await page.evaluate(() => paint());
  assert.ok(
    await page.evaluate(
      () => !outgoing.isConnected && !outgoing.src && receiver.hasVideo(),
    ),
    "Release the previous decoder on paint",
  );
  await verifyOverlay("contain", "red");
  await switchFilm("third");
  assert.ok(await held());
  await page.evaluate(() => sync(null, null));
  assert.ok(
    await page.evaluate(
      () =>
        !outgoing.src && !receiver.hasVideo() && players.every((el) => !el.src),
    ),
    "Blank immediately releases both decoders",
  );
  await presentFilm("fourth", "contain");
  await switchFilm("fifth", { hold: false });
  assert.ok(
    await page.evaluate(() => !outgoing.src && !receiver.hasVideo()),
    "An unapproved previous frame cannot survive a cut",
  );
  await page.evaluate(() => sync(null, null));
  await presentFilm("expiring", "contain");
  await switchFilm("delayed", { lease: 300 });
  assert.ok(await held());
  await page.waitForFunction(() => !outgoing.src && !receiver.hasVideo());
  assert.equal(
    await page.evaluate(() => receiver.report().current.id),
    "delayed",
    "The old lease expires even when the next movie has a fresh lease",
  );
  await page.evaluate(() => sync(null, null));
}

async function checkVideoLayers() {
  // Both registration marks line up with the same green foreground mark.
  // The upper layer starts near its cyan ending, while the lower one loops
  // across the red section at a different rate.
  await presentFilm("overlay", "contain");
  await page.evaluate(async () => {
    const base = program.tracks[0];
    program = {
      ...program,
      id: "layers",
      tracks: [
        { ...base, loop: true, loopEndMs: 2000, rate: 2 },
        {
          ...filmTrack,
          id: "inset",
          offsetMs: 10400,
          video: {
            ...filmTrack.video,
            rect: [0.2, 0.2, 0.5, 0.5],
            end: "blank",
          },
        },
      ],
    };
    sync(program, null);
    await paint();
    window.layers = [...document.querySelectorAll("#film video")];
  });
  const readyAt = (times) =>
    page.waitForFunction(
      (times) =>
        layers.length === times.length &&
        layers.every(
          (el, i) =>
            el.isConnected &&
            el.readyState >= 2 &&
            !el.seeking &&
            Math.abs(el.currentTime - times[i]) < 0.1,
        ),
      times,
    );
  await readyAt([1.2, 11]);
  assert.deepEqual(
    await page.evaluate(() => layers.map((el) => el.style.objectFit)),
    ["contain", "cover"],
  );
  await verifyOverlay("contain", "cyan");
  assert.equal(
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {});
      observer.observe(document.getElementById("film"), { childList: true });
      sync(compact(program), null);
      receiver.paint({ naturalWidth: 1600, naturalHeight: 900 });
      const changes = observer.takeRecords();
      observer.disconnect();
      return changes.length;
    }),
    0,
    "Polling and redrawing the foreground leave both decoders attached",
  );
  await page.evaluate(() => {
    program = { ...program, seq: 2, positionMs: 1700 };
    sync(compact(program), null);
  });
  await readyAt([1.4, 12]);
  assert.ok(await page.evaluate(() => layers[1].hidden && !layers[0].hidden));
  await verifyOverlay("contain", "red");
  await page.evaluate(() => {
    program = { ...program, seq: 3, positionMs: 600 };
    sync(compact(program), null);
  });
  await readyAt([1.2, 11]);
  await verifyOverlay("contain", "cyan");
  await page.evaluate(() => {
    program = { ...program, seq: 4, paused: false, startMs: Date.now() };
    sync(compact(program), null);
  });
  await page.waitForFunction(
    () => layers.every((el) => !el.paused) && layers[1].currentTime > 11.1,
  );
  await page.evaluate(() => {
    program = { ...program, seq: 5, paused: true };
    sync(compact(program), null);
  });
  await readyAt([1.2, 11]);
  await switchFilm("new-layers");
  assert.ok(
    await page.evaluate(() =>
      layers.every((el) => el.isConnected && el.paused && el.readyState >= 2),
    ),
    "Hold both outgoing layers until the replacement is painted",
  );
  await verifyOverlay("contain", "cyan");
  await page.evaluate(() => paint());
  assert.ok(
    await page.evaluate(() => layers.every((el) => !el.isConnected && !el.src)),
  );
  assert.equal(await page.locator("#film video").count(), 2);
  await verifyOverlay("contain", "cyan");
  await page.evaluate(() => sync(null, null));
  assert.ok(await page.evaluate(() => players.every((el) => !el.src)));
  assert.equal(await page.locator("#film video").count(), 0);
}

async function checkLongGroups() {
  const waiting = page.waitForRequest(
    (req) =>
      req.url().endsWith("/api/screen/v3/media") &&
      req.postDataJSON().playbackId === "long-gops" &&
      req.postDataJSON().index === 1,
  );
  await page.evaluate((times) => {
    const track = {
      ...filmTrack,
      mime: 'video/mp4; codecs="avc1.4D401F"',
      times,
      rate: 2,
      durationMs: 24061,
      mediaEndMs: 24000,
      lastSampleMs: 23959,
    };
    program = {
      id: "long-gops",
      seq: 1,
      tracks: [track],
      startMs: Date.now(),
      positionMs: 0,
      paused: true,
      volume: 1,
    };
    sync(null, program);
  }, sources.long.times);
  await waiting;
  assert.equal(
    await page.evaluate(() => receiver.report().pending.status),
    "buffering",
    "An init segment alone cannot prove this display can decode Main",
  );
  firstMainFrame.resolve();
  await page.waitForFunction(
    () => receiver.report().pending?.status === "ready",
  );
  const pixel = await page.evaluate(() => {
    const video = players.at(-1);
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.drawImage(video, 0, 0);
    return [...ctx.getImageData(36, 30, 1, 1).data];
  });
  assert.ok(
    pixel[0] > 175 && pixel[1] < 70 && pixel[2] < 70,
    "Ready requires a decoded frame before the switch",
  );
  await page.evaluate(async () => {
    program = { ...program, seq: 2, startMs: Date.now() };
    sync(program, null);
    await paint();
  });
  const received = () =>
    fetches.filter((f) => f.playbackId === "long-gops").map((f) => f.index);
  async function seek(ms, start, end) {
    await page.evaluate((ms) => {
      program = {
        ...program,
        seq: program.seq + 1,
        positionMs: ms / 2,
        paused: true,
      };
      sync(program, null);
    }, ms);
    await page.waitForFunction(
      ({ ms, start, end }) => {
        const video = document.querySelector("#film video");
        const ranges = video.buffered;
        return (
          !video.seeking &&
          video.readyState >= 2 &&
          Math.abs(video.currentTime * 1000 - Math.min(ms, 23959)) < 3 &&
          ranges.length === 1 &&
          Math.abs(ranges.start(0) - start) < 0.01 &&
          Math.abs(ranges.end(0) - end) < 0.01
        );
      },
      { ms, start, end },
    );
  }
  // The next complete group may extend well beyond seven seconds ahead.
  await seek(4400, 0, 11);
  await page.evaluate(() => {
    program = {
      ...program,
      seq: program.seq + 1,
      startMs: Date.now(),
      paused: false,
    };
    sync(program, null);
  });
  await page.waitForFunction(() => {
    const video = document.querySelector("#film video");
    return (
      !video.paused &&
      video.currentTime > 5.3 &&
      Math.abs(video.playbackRate - 2) < 0.1
    );
  });
  await seek(10000, 0, 17);
  await seek(15000, 5, 22);
  await seek(24030, 17, 24);
  assert.deepEqual(received(), [0, 1, 2, 3, 4, 5]);
  await seek(900, 0, 11);
  assert.deepEqual(received(), [0, 1, 2, 3, 4, 5, 1, 2]);
  await page.evaluate(() => sync(null, null));
}

// The observer supplies only current approved fragments. A shared decoder
// must stay in place through a redraw even if the old read was refused.
async function checkMonitor() {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.evaluate(
    async ({ segments, marker }) => {
      const { observeDisplay } = await import("/screen-observer.js");
      const overlay = document.createElement("canvas");
      overlay.width = 1600;
      overlay.height = 900;
      const ctx = overlay.getContext("2d");
      ctx.fillStyle = "#00ff00";
      ctx.fillRect(marker[0] - 8, marker[1] - 8, 16, 16);
      const foreground = await new Promise((r) => overlay.toBlob(r));
      window.reads = [];
      window.startPlayers = players.length;
      window.monitor = observeDisplay(window, {
        now: Date.now,
        status(state) {
          window.monitorStatus = state;
        },
        async read(request, signal, revision) {
          reads.push({ request, revision });
          if (request.frame) return foreground.arrayBuffer();
          if (request.poster) return foreground.arrayBuffer();
          const { index } = request.segment;
          if (index === 0 && revision === 10) {
            await new Promise((resolve) => {
              window.refuse = resolve;
            });
            throw Error("Revision changed");
          }
          return Uint8Array.from(atob(segments[index]), (c) => c.charCodeAt(0))
            .buffer;
        },
      });
      const current = {
        ...program,
        id: "watch",
        tracks: [filmTrack, { kind: "music", id: "audio" }],
        positionMs: 600,
        startMs: Date.now(),
        paused: true,
      };
      window.watched = {
        state: "present",
        frame: "first",
        revision: 10,
        playback: {
          current,
          pending: { ...current, id: "future" },
          nowMs: Date.now(),
        },
      };
      monitor.update(watched);
    },
    {
      segments: sources.video.data.map((d) => d.toString("base64")),
      marker: markers.cover,
    },
  );
  await page.waitForFunction(
    () => !!window.refuse && !!document.querySelector("#film video"),
  );
  await page.evaluate(() => {
    window.watchedVideo = document.querySelector("#film video");
    watched = { ...watched, frame: "next", revision: 11 };
    monitor.update(watched);
    refuse();
  });
  await page.waitForFunction(
    () =>
      monitorStatus === "ready" &&
      watchedVideo?.readyState >= 2 &&
      !watchedVideo.seeking,
  );
  await verifyOverlay("cover", "red");
  await page.evaluate(() => {
    const p = watched.playback;
    watched = {
      ...watched,
      playback: {
        ...p,
        current: { ...p.current, seq: p.current.seq + 1, positionMs: 10600 },
      },
    };
    monitor.update(watched);
    monitor.update({ ...watched, pointer: { seq: 1, point: [0.8, 0.8] } });
  });
  await page.waitForFunction(
    () =>
      monitorStatus === "ready" &&
      !watchedVideo.seeking &&
      watchedVideo.currentTime > 10,
  );
  await verifyOverlay("cover", "cyan");
  const result = await page.evaluate(() => ({
    count: players.length - startPlayers,
    reused: watchedVideo === document.querySelector("#film video"),
    silent: watchedVideo.muted && !watchedVideo.volume,
    frames: reads.filter((r) => r.request.frame).map((r) => r.request.frame),
    segments: reads.filter((r) => r.request.segment),
    pointer: !document.getElementById("pointer").hidden,
  }));
  assert.deepEqual(result.frames, ["first", "next"]);
  assert.equal(result.count, 1);
  assert.ok(result.reused && result.silent && result.pointer);
  assert.ok(
    result.segments.every(
      (r) =>
        r.request.segment.playbackId === "watch" &&
        r.request.segment.trackId === "film",
    ),
  );
  assert.deepEqual(
    result.segments
      .filter((r) => r.request.segment.index === 0)
      .map((r) => r.revision),
    [10, 11],
  );
  await page.evaluate(() => {
    monitor.update({ state: "blank", revision: 12 });
    monitor.dispose();
  });
  assert.ok(
    await page.evaluate(
      () =>
        !watchedVideo.src &&
        document.querySelector("#picture").hidden &&
        document.querySelector("#film").hidden,
    ),
  );
  console.log(
    "Silent GM observer retained the current H.264 decoder and overlays through revision changes and seeks",
  );
}

async function checkVideo() {
  await checkCut();
  await checkVideoLayers();
  await checkLongGroups();
  const film = page.locator("#film video");
  for (const fit of ["cover", "contain", "focused"]) {
    await presentFilm("test-" + fit, fit);
    assert.equal(
      await film.evaluate((el) => el.style.objectFit),
      fit === "focused" ? "cover" : fit,
    );
    for (const [width, height] of [
      [1280, 720],
      [1920, 1080],
      [600, 900],
    ]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => receiver.resize());
      await verifyOverlay(fit, "red");
    }
  }
  for (const [end, colour] of [
    ["hold", "cyan"],
    ["poster", "red"],
    ["blank", "blank"],
  ]) {
    await presentFilm("ending-" + end, "cover", end);
    await page.evaluate(() => {
      program = { ...program, seq: 2, positionMs: filmTrack.durationMs - 500 };
      sync(program, null);
    });
    await page.waitForFunction(() => {
      const video = document.querySelector("#film video");
      return (
        !video.seeking &&
        video.readyState >= 2 &&
        Math.abs(video.currentTime * 1000 - program.positionMs) < 100
      );
    });
    await page.evaluate(() => {
      program = { ...program, seq: 3, startMs: Date.now(), paused: false };
      sync(program, null);
    });
    await page.waitForFunction(
      () => receiver.report().current?.status === "finished",
    );
    const final = await film.evaluate((el) => ({
      paused: el.paused,
      hidden: el.hidden,
      time: el.currentTime,
    }));
    assert.ok(final.paused);
    assert.equal(final.hidden, end === "blank");
    assert.ok(
      Math.abs(final.time - (end === "poster" ? 0.6 : duration)) < 0.1,
      JSON.stringify(final),
    );
    await verifyOverlay("cover", colour);
  }
  // Revalidate on every download. Losing the incoming cut leaves the old
  // presentation in place. Losing the active cut must release its decoder.
  await presentFilm("withdrawn", "contain", "hold", false);
  await page.evaluate(() =>
    sync(compact(program), { ...program, id: "bad-proposal", startMs: 0 }),
  );
  await page.waitForFunction(
    () => receiver.report().pending?.status === "failed",
  );
  assert.equal(await film.evaluate((el) => el.paused), false);
  await page.evaluate(() => {
    program = { ...program, seq: 2, positionMs: 8600, startMs: Date.now() };
    sync(program, null);
  });
  await page.waitForFunction(
    () => receiver.report().current?.status === "failed",
  );
  await page.evaluate(() => sync(program, null));
  assert.equal(await film.count(), 0);
  assert.ok(
    (await page.evaluate(() => playersInfo())).every(
      (el) => el.paused && !el.src,
    ),
  );
  await presentFilm("fresh-approval", "contain");
  await verifyOverlay("contain", "red");
  await page.evaluate(() => receiver.dispose());
}

// Independently seek and pause music while an ambience loop, a film and a
// one-shot all advance. Observe the actual audio graph, including ducking.
async function exerciseAudioGroups() {
  await page.evaluate(() => {
    const [song, rain] = nextProgram.tracks;
    const playlistMs = song.durationMs * 2;
    window.grouped = {
      ...nextProgram,
      id: "groups",
      startMs: 0,
      volume: 1,
      tracks: [
        { ...song, playlistMs },
        { ...song, playlistMs, id: "nextSong", delayMs: song.durationMs },
        { ...rain, kind: "effect", loop: true },
        {
          ...song,
          id: "line",
          kind: "dialogue",
          manual: true,
          duckMusic: true,
        },
        filmTrack,
      ],
    };
    const createGain = AudioContext.prototype.createGain;
    window.groupGains = [];
    AudioContext.prototype.createGain = function () {
      const node = createGain.call(this);
      groupGains.push(node.gain);
      return node;
    };
    try {
      sync(null, grouped);
    } finally {
      AudioContext.prototype.createGain = createGain;
    }
    window.band = players.slice(-5);
  });
  await page.waitForFunction(
    () => receiver.report().pending?.status === "ready",
  );
  await page.evaluate(async () => {
    grouped = { ...grouped, seq: 2, startMs: Date.now() };
    sync(grouped, null);
    await paint();
  });
  await page.waitForFunction(
    () =>
      groupGains[0].value > 0.45 &&
      !band[0].paused &&
      !band[2].paused &&
      !band[4].paused,
  );
  await page.evaluate(() => {
    grouped.tracks[3].triggerMs = Date.now() + 120;
    grouped.seq++;
    sync(compact(grouped), null);
  });
  await page.waitForFunction(
    () => band[3].currentTime > 0.15 && groupGains[0].value < 0.15,
  );
  await page.evaluate(() => {
    window.beforeSkip = band.slice(2).map((player) => player.currentTime);
    const groupFromMs = Date.now() - grouped.startMs + 180;
    for (const track of grouped.tracks.slice(0, 2)) {
      track.groupFromMs = groupFromMs;
      track.groupPositionMs = track.durationMs;
    }
    grouped.seq++;
    sync(compact(grouped), null);
  });
  await page.waitForFunction(
    () =>
      band[0].paused &&
      !band[1].paused &&
      band[1].currentTime > 0.1 &&
      groupGains[1].value > 0.08 &&
      groupGains[1].value < 0.15 &&
      band
        .slice(2)
        .every((p, i) => !p.paused && p.currentTime > beforeSkip[i] + 0.2),
  );
  await page.evaluate(() => {
    for (const track of grouped.tracks.slice(0, 2)) {
      track.groupPaused = true;
      track.groupPositionMs += Date.now() - grouped.startMs - track.groupFromMs;
    }
    grouped.seq++;
    sync(compact(grouped), null);
  });
  await page.waitForFunction(
    () => band[1].paused && band.slice(2).every((p) => !p.paused),
  );
  await page.evaluate(() => {
    const groupFromMs = Date.now() - grouped.startMs + 120;
    for (const track of grouped.tracks.slice(0, 2)) {
      track.groupPaused = false;
      track.groupFromMs = groupFromMs;
    }
    grouped.tracks[3].triggerMs = null;
    grouped.seq++;
    sync(compact(grouped), null);
  });
  await page.waitForFunction(
    () => band[3].paused && !band[1].paused && groupGains[1].value > 0.45,
  );
  await page.evaluate(() => sync(null, null));
}

try {
  await page.goto("http://127.0.0.1/");
  await page.evaluate(
    async ({ audio, video, duration }) => {
      const { createPlayback } = await import("/screen-playback.js");
      window.players = [];
      const create = document.createElement.bind(document);
      document.createElement = (tag, ...args) => {
        const node = create(tag, ...args);
        if (tag === "audio" || tag === "video") window.players.push(node);
        return node;
      };
      window.receiver = createPlayback(window, (action, body, signal, token) =>
        fetch("/api/screen/v3/" + action, {
          method: "POST",
          headers: { Authorization: "Bearer " + token },
          body: JSON.stringify(body),
          signal,
        }),
      );
      document.querySelector("form").onsubmit = (e) => {
        e.preventDefault();
        receiver.unlock();
      };
      const common = {
        level: 0.5,
        pan: 0,
        loop: false,
        rate: 1,
        durationMs: duration * 1000,
      };
      const music = {
        ...common,
        id: "score",
        kind: "music",
        lowerDuringCues: true,
        // AAC includes a priming packet at the selected 48 kHz rate.
        lastSampleMs: 12010,
        mediaEndMs: 12022,
        mime: 'audio/mp4; codecs="mp4a.40.2"',
        times: audio,
      };
      const ambience = {
        ...music,
        id: "ambience",
        kind: "ambience",
        lowerDuringCues: false,
        pan: -0.5,
      };
      const film = {
        ...common,
        id: "film",
        kind: "video",
        lowerDuringCues: false,
        lastSampleMs: Math.ceil((duration - 1 / 24) * 1000),
        mediaEndMs: duration * 1000,
        mime: 'video/mp4; codecs="avc1.42C028"',
        times: video,
        video: {
          rect: [0.1, 0.2, 0.7, 0.5],
          fit: "cover",
          end: "hold",
          posterMs: 0,
        },
      };
      window.filmTrack = film;
      window.program = {
        id: "inn",
        seq: 1,
        volume: 0.7,
        positionMs: 0,
        startMs: 0,
        tracks: [music, ambience, film],
      };
      window.sync = (current, pending, tailId, holdVideoId, lease = 15000) =>
        receiver.sync(
          {
            state: current ? "present" : "blank",
            playback: {
              current,
              pending,
              nowMs: Date.now(),
              tailId,
              holdVideoId,
            },
          },
          "paired",
          performance.now() + lease,
        );
      window.compact = (p) => ({
        ...p,
        tracks: p.tracks.map((track) => {
          const copy = { ...track };
          delete copy.times;
          return copy;
        }),
      });
      window.paint = async () => {
        await receiver.beforePaint(new AbortController().signal);
        receiver.paint({ naturalWidth: 1600, naturalHeight: 900 });
      };
      window.playersInfo = () =>
        window.players.map((el) => ({
          state: el.readyState,
          time: el.currentTime,
          paused: el.paused,
          src: !!el.src,
          error: el.error?.message,
        }));
    },
    { audio: sources.audio.times, video: sources.video.times, duration },
  );
  await page.locator("#code").fill("123456");
  await page.getByRole("button", { name: "Connect" }).click();
  const caps = await page.evaluate(() => receiver.report());
  assert.ok(caps?.audio && caps.video, "Requires H.264 + AAC MSE");
  for (const key of ["multiVideo", "audioPlaylist", "audioGroups"])
    assert.ok(!(key in caps));
  assert.equal(caps.avcMain31, true, "Requires H.264 Main level 3.1");
  await page.evaluate(() => sync(null, program));
  await page.waitForFunction(
    () => receiver.report().pending?.status === "ready",
  );
  await page.evaluate(() => {
    for (let i = 0; i < 3; i++) sync(null, compact(program));
  });
  assert.equal(
    await page.evaluate(() => receiver.report().pending.status),
    "ready",
  );
  assert.ok(
    (await page.evaluate(() => playersInfo())).every((el) => el.paused),
  );
  assert.ok(
    fetches.every((f) => f.index <= 3),
    "Bound initial prebuffer",
  );
  await page.evaluate(async () => {
    program = { ...program, seq: 2, startMs: Date.now() + 250 };
    sync(program, null);
    await paint();
    document.getElementById("picture").hidden = false;
  });
  await page.waitForFunction(() =>
    players.every((el) => !el.paused && el.currentTime > 0.35),
  );
  await page.evaluate(() => {
    window.beforeRenewal = players.map((el) => el.currentTime);
    for (let i = 0; i < 3; i++) sync(compact(program), null);
  });
  await page.waitForFunction(() =>
    players.every(
      (el, i) => !el.paused && el.currentTime > beforeRenewal[i] + 0.15,
    ),
  );
  assert.equal(
    fetches.filter((f) => f.index === 0).length,
    3,
    "receipts reused the original buffers",
  );
  const seeking = page.waitForRequest(
    (req) =>
      req.url().endsWith("/api/screen/v3/media") &&
      req.postDataJSON().trackId === "film" &&
      req.postDataJSON().index === 6,
  );
  await page.evaluate(() => {
    program = { ...program, seq: 3, paused: true, positionMs: 5200 };
    sync(program, null);
  });
  await seeking;
  await page.waitForFunction(() => players[2].seeking);
  await page.evaluate(() => {
    program = { ...program, seq: 4, positionMs: 8400 };
    sync(program, null);
  });
  await page.waitForFunction(() =>
    players.every(
      (el) => el.paused && !el.seeking && Math.abs(el.currentTime - 8.4) < 0.12,
    ),
  );
  assert.ok(staleSeek, "superseded fragment was in flight");
  staleSeek();
  assert.ok(
    !fetches.some((f) => f.trackId === "film" && f.index === 7),
    "Skipped the unrequested middle of the film",
  );
  await page.evaluate(() => {
    sync({ ...program, seq: 1, paused: false }, null);
    sync(program, null);
  });
  assert.ok(
    (await page.evaluate(() => playersInfo())).every((el) => el.paused),
  );
  await page.evaluate(() => {
    program = {
      ...program,
      seq: 5,
      paused: false,
      startMs: Date.now(),
      positionMs: 400,
    };
    sync(program, null);
  });
  await page.waitForFunction(() =>
    players.every(
      (el) => !el.paused && el.currentTime > 0.7 && el.currentTime < 3,
    ),
  );
  await page.evaluate(() => {
    window.nextProgram = {
      ...program,
      id: "next",
      seq: 1,
      positionMs: 0,
      startMs: 0,
      tracks: program.tracks.slice(0, 2),
      crossfadeMs: 1200,
    };
    sync(program, nextProgram);
  });
  await page.waitForFunction(
    () => players.length === 5 && players[3].readyState >= 2,
  );
  assert.equal(
    await page.evaluate(() => receiver.report().pending.status),
    "buffering",
  );
  assert.ok(
    (await page.evaluate(() => playersInfo()))
      .slice(0, 3)
      .every((el) => !el.paused),
  );
  deferred();
  await page.waitForFunction(
    () => receiver.report().pending.status === "ready",
  );
  await page.evaluate(async () => {
    nextProgram.startMs = Date.now() + 150;
    sync(nextProgram, null, program.id);
    await paint();
  });
  await page.waitForFunction(() => players[3].currentTime > 0.12);
  assert.ok(
    (await page.evaluate(() => playersInfo()))
      .slice(0, 2)
      .every((el) => !el.paused),
  );
  await page.evaluate(() =>
    sync({ ...nextProgram, seq: 2, stopped: true, tracks: [] }, null),
  );
  assert.ok(
    (await page.evaluate(() => playersInfo())).every(
      (el) => el.paused && !el.src,
    ),
  );
  await page.evaluate(async () => {
    program = {
      ...program,
      id: "filmOnly",
      seq: 1,
      tracks: program.tracks.slice(2),
      startMs: Date.now(),
      stopped: true,
    };
    sync(program, null);
    await paint();
  });
  await page.waitForFunction(
    () => players.at(-1).currentTime > 0.6 && !players.at(-1).paused,
  );
  assert.ok(
    fetches
      .filter((f) => f.playbackId === "filmOnly")
      .every((f) => f.trackId === "film"),
  );
  await page.evaluate(() => {
    receiver.interrupt();
    sync(program, null);
  });
  assert.equal(
    await page.evaluate(() => receiver.report().current.status),
    "interrupted",
  );
  assert.ok(
    (await page.evaluate(() => playersInfo())).every(
      (el) => el.paused && !el.src,
    ),
  );
  await page.evaluate(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      HTMLMediaElement.prototype.play = play;
      return Promise.reject(
        new DOMException("Needs gesture", "NotAllowedError"),
      );
    };
    window.chime = {
      ...nextProgram.tracks[0],
      kind: "effect",
      manual: true,
      id: "chime",
      durationMs: 24000,
      lastSampleMs: 12010,
      mediaEndMs: 12022,
    };
    window.board = {
      ...nextProgram,
      id: "board",
      seq: 1,
      tracks: [chime],
      startMs: 0,
      crossfadeMs: 0,
    };
    sync(null, board);
  });
  await page.waitForFunction(
    () => receiver.report().pending?.status === "blocked",
  );
  await page.evaluate(() => sync(null, null));
  await page.getByRole("button", { name: "Enable scene sound" }).click();
  assert.ok(
    (await page.evaluate(() => playersInfo())).every(
      (el) => el.paused && !el.src,
    ),
  );
  await page.evaluate(() => {
    board = { ...board, id: "approved" };
    sync(null, board);
  });
  await page.waitForFunction(
    () => receiver.report().pending?.status === "ready",
  );
  await page.evaluate(async () => {
    board = { ...board, seq: 2, startMs: Date.now() };
    sync(board, null);
    await paint();
  });
  assert.equal(await page.evaluate(() => players.at(-1).paused), true);
  await page.evaluate(() => {
    const triggerMs = Date.now() + 100;
    board = {
      ...board,
      seq: 3,
      tracks: [
        { ...chime, triggerMs },
        { ...chime, id: "second", triggerMs: triggerMs + 40 },
      ],
    };
    sync(board, null);
    sync(board, null);
  });
  await page.waitForFunction(
    () =>
      players.filter((el) => !el.paused && el.currentTime > 0.15).length === 2,
  );
  assert.equal(
    fetches.filter((f) => f.playbackId === "approved" && f.index === 0).length,
    2,
  );
  await page.evaluate(() => {
    board = {
      ...board,
      seq: 4,
      tracks: [
        {
          ...chime,
          manual: false,
          loop: true,
          loopStartMs: 100,
          loopEndMs: 750,
        },
      ],
      startMs: Date.now(),
    };
    sync(board, null);
    const voice = players.find((el) => !!el.src);
    window.wraps = 0;
    voice.addEventListener("seeked", () => {
      if (voice.currentTime < 0.3) wraps++;
    });
  });
  await page.waitForFunction(() => wraps >= 2);
  assert.equal(
    fetches.filter(
      (f) =>
        f.playbackId === "approved" && f.trackId === "chime" && f.index === 1,
    ).length,
    1,
  );
  // Seek into a selection longer than its twelve-second AAC track. Leave
  // the Show running in silence and resume sound on a seek back into it.
  await page.evaluate(() => {
    board = {
      ...board,
      seq: 5,
      positionMs: 18000,
      startMs: Date.now(),
      tracks: [{ ...chime, manual: false }],
    };
    sync(board, null);
  });
  await page.waitForFunction(() => {
    const audio = players.find((el) => el.src);
    return (
      audio.paused &&
      !audio.seeking &&
      receiver.report().current?.status === "playing"
    );
  });
  assert.ok(
    !fetches.some((f) => f.playbackId === "approved" && f.index === 12),
  );
  await page.evaluate(() => {
    board = { ...board, seq: 6, positionMs: 500, startMs: Date.now() };
    sync(board, null);
  });
  await page.waitForFunction(() => {
    const audio = players.find((el) => el.src);
    return !audio.paused && !audio.seeking && audio.currentTime < 3;
  });
  await page.evaluate(() => sync(null, null));
  // Seek to the final entry and let the playlist cross its real boundary.
  // The first voice should prime at zero without fetching its last packet.
  await page.evaluate(() => {
    const lead = 450;
    const length = nextProgram.tracks[0].durationMs;
    const playlistMs = lead + 2 * length;
    window.queueProgram = {
      ...nextProgram,
      id: "playlist",
      delayMs: 300,
      startMs: 0,
      positionMs: 0,
      tracks: nextProgram.tracks.map((t, i) => ({
        ...t,
        playlistMs,
        delayMs: lead + i * length,
      })),
    };
    sync(null, queueProgram);
  });
  await page.waitForFunction(
    () => receiver.report().pending?.status === "ready",
  );
  await page.evaluate(async () => {
    window.entries = players.slice(-2);
    window.overlap = false;
    for (const el of entries)
      el.addEventListener("playing", () => {
        if (entries.every((e) => !e.paused)) overlap = true;
      });
    queueProgram = {
      ...queueProgram,
      seq: 2,
      startMs: Date.now(),
      positionMs:
        queueProgram.tracks[0].playlistMs + queueProgram.delayMs - 1400,
    };
    sync(queueProgram, null);
    await paint();
  });
  await page.waitForFunction(
    () => !entries[1].paused && entries[1].currentTime > 10,
  );
  await page.waitForFunction(
    () =>
      entries.every((e) => e.paused) &&
      receiver.report().current?.status === "ready",
  );
  await page.waitForFunction(
    () =>
      !entries[0].paused && entries[0].currentTime > 0.1 && entries[1].paused,
  );
  assert.equal(await page.evaluate(() => overlap), false);
  // Reconnect beyond the last slot of a play-once list. No decoder should
  // need to seek to the end just to report completion.
  await page.evaluate(async () => {
    const once = {
      ...queueProgram,
      id: "playlist-once",
      startMs: Date.now() + 150,
      positionMs: queueProgram.tracks[0].playlistMs + queueProgram.delayMs,
      tracks: queueProgram.tracks.map(({ playlistMs, ...slot }) => slot),
    };
    sync(once, null);
    await paint();
  });
  await page.waitForFunction(
    () => receiver.report().current?.status === "finished",
  );
  assert.ok(
    !fetches.some(
      (f) =>
        (f.playbackId === "playlist-once" ||
          (f.playbackId === "playlist" && f.trackId === "score")) &&
        f.index > 4,
    ),
    "Skipping over a finished entry must not download its tail",
  );
  await page.evaluate(() => sync(null, null));
  await exerciseAudioGroups();
  // A loop spanning several keyframes must never evict the start as it
  // approaches the wrap, or download pictures past its exclusive end.
  await page.evaluate(async () => {
    program = {
      id: "film-loop",
      seq: 1,
      positionMs: 0,
      startMs: Date.now(),
      volume: 1,
      tracks: [
        {
          ...filmTrack,
          loop: true,
          loopStartMs: 100,
          loopEndMs: 2800,
          rate: 2,
        },
      ],
    };
    sync(program, null);
    await paint();
    const video = document.querySelector("#film video");
    window.wraps = 0;
    let nearEnd = false;
    video.addEventListener("timeupdate", () => {
      if (video.currentTime > 2) nearEnd = true;
      if (nearEnd && video.currentTime < 1) {
        nearEnd = false;
        wraps++;
      }
    });
  });
  await page.waitForFunction(() => wraps >= 2);
  assert.deepEqual(
    fetches.filter((f) => f.playbackId === "film-loop").map((f) => f.index),
    [0, 1, 2, 3],
  );
  await page.evaluate(() => sync(null, null));
  assert.ok(
    (await page.evaluate(() => playersInfo())).every(
      (el) => el.paused && !el.src,
    ),
  );
  await checkVideo();
  await checkMonitor();
  assert.deepEqual(errors, []);
  console.log(
    "Audio playlists and overlapping H.264 layers, bounded seek, long GOPs at 2×, deferred switch, crossfade, stop, silent film, interruption, blocked autoplay, overlapping cues, short loops, 720p/1080p/portrait fit and crop, all video endings and media withdrawal passed",
  );
} catch (error) {
  console.error(
    await page.evaluate(() => ({
      status: window.receiver?.report(),
      players: window.playersInfo?.(),
      monitorStatus: window.monitorStatus,
      recentReads: window.reads?.slice(-5),
    })),
    fetches.slice(-12),
    errors,
  );
  throw error;
} finally {
  deferred?.();
  staleSeek?.();
  firstMainFrame.resolve();
  await browser.close();
}
