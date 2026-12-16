/* global window, document, console, MutationObserver, requestAnimationFrame, cancelAnimationFrame, performance */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

function visualControls({ status, send }) {
  async function action(
    cueId,
    targets = [1, 2],
    { visualOnly = false, weather = false } = {},
  ) {
    const seen = await status(0);
    const selected = seen.screens.filter((s) => targets.includes(s.target));
    assert.equal(selected.length, targets.length);
    const request = {
      presentationId: selected[0].presentationId,
      requestId: randomUUID(),
      acceptByMs: seen.nowMs + 3000,
      visualOnly,
      weather,
      cueId,
      visualTargets: selected.map(
        ({ target, revision, pairingRevision, visualSeq, weatherSeq }) => ({
          target,
          revision,
          pairingRevision,
          seq: weather ? weatherSeq : visualSeq,
        }),
      ),
    };
    const dispatch = () =>
      send(cueId ? "triggerVisual" : "clearVisual", 0, request, seen);
    const sentAt = performance.timeOrigin + performance.now();
    await dispatch();
    if (cueId) {
      for (let attempt = 0; attempt < 50; ++attempt) {
        const current = (await status(0)).screens.filter((s) =>
          targets.includes(s.target),
        );
        if (
          current.length === targets.length &&
          current.every((s) => {
            const cue = weather ? s.weatherCue : s.visualCue;
            return cue?.requestId === request.requestId && cue.painted;
          })
        )
          return { current, dispatch, sentAt };
        await delay(50);
      }
      assert.fail("Missing visual paint receipt");
    }
  }
  return action;
}

async function checkSustainedWeather([left, right], action, weather, title) {
  const hold = { weather: true, visualOnly: true };
  const { current, dispatch } = await action(weather[0].id, [1, 2], hold);
  assert.deepEqual(
    (await dispatch()).screens.map((s) => s.weatherSeq),
    current.map((s) => s.weatherSeq),
  );
  for (const page of [left, right])
    await page.locator("#visual > span").evaluate((layer) => {
      window.heldRain = layer;
    });
  await action(title.id);
  for (const page of [left, right]) {
    assert.ok(
      await page
        .locator("#visual")
        .evaluate(
          (slot) =>
            slot.children.length === 2 && slot.firstChild === window.heldRain,
        ),
    );
    assert.equal(await page.locator("#visual").textContent(), title.text);
  }
  // Stop the weather on one TV and the title on the other.
  await action(undefined, [1], hold);
  await action(undefined, [2]);
  await left.waitForFunction(() => !window.heldRain.isConnected);
  await right.waitForFunction(
    () => !document.querySelector("#visual").textContent,
  );
  assert.equal(await left.locator("#visual").textContent(), title.text);
  assert.ok(await right.evaluate(() => window.heldRain.isConnected));
  await action(weather[1].id, [2], hold);
  assert.ok(await right.evaluate(() => !window.heldRain.isConnected));
  await action(undefined, [2], hold);
  await action(undefined, [1]);
  for (const page of [left, right])
    await page.locator("#visual > span").waitFor({ state: "detached" });
}

function weatherCues() {
  return ["rain", "mist"].map((kind) => ({
    kind,
    id: randomUUID(),
    name: kind,
    color: "#9ac5df",
    durationMs: 12000,
  }));
}

const onScreens = (pages, fn) =>
  Promise.all(pages.map((page) => page.evaluate(fn)));

// Use the first paint opportunity after insertion on each page. Reading
// the GM status would measure the next poll and receipt, not display skew.
// Both browsers and the Node dispatcher run on the same loopback machine.
async function measureWeather(pages, action, weather) {
  await onScreens(pages, () => {
    const paints = [];
    const gaps = [];
    let previous, frame;
    const tick = (time) => {
      if (previous !== undefined) gaps.push(time - previous);
      previous = time;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    const root = document.querySelector("#visual");
    const observer = new MutationObserver(() => {
      if (root.firstChild)
        requestAnimationFrame(() =>
          paints.push(performance.timeOrigin + performance.now()),
        );
    });
    observer.observe(root, { childList: true });
    window.finishWeather = () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      return { paints, gaps };
    };
  });
  const starts = [];
  for (let i = 0; i < 30; ++i) {
    const cue = weather[i % weather.length];
    starts.push((await action(cue.id)).sentAt);
    if (i < weather.length) {
      const effects = await onScreens(pages, () => {
        const effect = document.querySelector("#visual > span > span");
        return {
          visible: window.getComputedStyle(effect).backgroundImage !== "none",
          animated: effect.getAnimations().length > 0,
          reduced: window.matchMedia("(prefers-reduced-motion: reduce)")
            .matches,
        };
      });
      for (const { visible, animated, reduced } of effects) {
        assert.ok(visible);
        assert.equal(animated, !reduced);
      }
    }
  }
  const screens = await onScreens(pages, () => window.finishWeather());
  for (const screen of screens)
    assert.equal(screen.paints.length, starts.length);
  const delays = screens.flatMap(({ paints }) =>
    paints.map((t, i) => t - starts[i]),
  );
  const skews = starts.map((_, i) =>
    Math.abs(screens[0].paints[i] - screens[1].paints[i]),
  );
  const intervals = screens.flatMap(({ gaps }) => gaps);
  const p95 = (values) =>
    Math.round(
      values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1],
    );
  console.log(
    "Two loopback TVs · 30 weather cues · estimated p95 dispatch to paint " +
      p95(delays) +
      " ms, paired skew " +
      p95(skews) +
      " ms, " +
      intervals.filter((ms) => ms > 34).length +
      "/" +
      intervals.length +
      " animation-frame intervals over 34 ms",
  );
}

// Actual LAN GM commands and two independent receivers. A portrait TV
// letterboxes the same frame, with motion disabled in its browser settings.
export async function checkVisualCues(left, right, scene, client) {
  const { send, status, receipt, gm } = client;
  const action = visualControls(client);
  const shared = { color: "#efa034", durationMs: 12000 };
  const ring = {
    ...shared,
    id: randomUUID(),
    name: "Private marker",
    kind: "focus",
    center: [0.25, 0.6],
    radius: 0.1,
  };
  const title = {
    ...shared,
    id: randomUUID(),
    name: "GM heading",
    kind: "title",
    text: "West Light\nAfter dark",
    placement: "bottom",
  };
  const weather = weatherCues();
  const data = await left.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 80;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#9ac5df";
    ctx.fillRect(0, 0, 160, 80);
    return canvas.toDataURL().split(",")[1];
  });
  const { id, revision } = await gm("scene_command", {
    action: "import",
    name: "Fog.png",
    data,
  });
  const approvedCard = await gm("scene_command", {
    action: "approve",
    id,
    revision,
    approved: true,
  });
  const card = {
    ...shared,
    id: randomUUID(),
    kind: "image",
    name: "Private card label",
    sourceId: id,
    placement: "right",
  };
  const visualCues = [ring, title, ...weather, card];
  const layout = { ...scene, version: 6, visualCues };
  async function show(target) {
    const approved = await send("preview", target, { scene: layout });
    await send(
      "show",
      target,
      { scene: layout, proof: approved.preview.proof },
      approved,
    );
    return Promise.all([receipt(1, "showing"), receipt(2, "showing")]);
  }
  const screens = [left, right];
  const [one, two] = await show(0);
  assert.ok(one.visualCuesV1 && two.visualCuesV1 && one.presentationId);
  assert.ok(one.visualCuesV2 && two.visualCuesV2);
  assert.equal(one.presentationId, two.presentationId);
  assert.deepEqual(
    one.visualCues.map((c) => c.name),
    visualCues.map((c) => c.name),
  );
  // A previous GM client cannot render icons for the version 6 effects.
  const legacy = await gm("table_screen", {
    action: "status",
    target: 1,
    visualCuesV2: false,
  });
  for (const display of [legacy, ...legacy.screens]) {
    assert.deepEqual(
      display.visualCues.map((c) => c.id),
      [ring.id, title.id],
    );
  }
  const pictures = () =>
    Promise.all(
      screens.map((page) =>
        page.locator("#picture img").evaluate((img) => img.currentSrc),
      ),
    );
  const before = await pictures();
  const { current, dispatch } = await action(ring.id);
  const retry = await dispatch();
  assert.deepEqual(
    retry.screens.map((s) => s.visualSeq),
    current.map((s) => s.visualSeq),
  );
  for (const page of screens) {
    const position = await page
      .locator("#visual > span > span")
      .evaluate((effect) => {
        const image = document.querySelector("#picture img");
        const scale = Math.min(
          window.innerWidth / image.naturalWidth,
          window.innerHeight / image.naturalHeight,
        );
        const box = effect.getBoundingClientRect();
        return {
          x:
            (box.left + box.width / 2 - window.innerWidth / 2) /
              scale /
              image.naturalWidth +
            0.5,
          y:
            (box.top + box.height / 2 - window.innerHeight / 2) /
              scale /
              image.naturalHeight +
            0.5,
          animations: effect.getAnimations().length,
        };
      });
    assert.ok(Math.abs(position.x - 0.25) < 0.005);
    assert.ok(Math.abs(position.y - 0.6) < 0.005);
    if (page === right) assert.equal(position.animations, 0);
  }
  await action(title.id, [1]);
  assert.equal(await left.locator("#visual").textContent(), title.text);
  assert.equal(await right.locator("#visual").textContent(), "");
  await action(undefined, [2]);
  await right.locator("#visual > span").waitFor({ state: "detached" });
  assert.equal(await left.locator("#visual").textContent(), title.text);
  await action(card.id, [2]);
  assert.equal(await left.locator("#visual img").count(), 0);
  assert.ok(
    await right.locator("#visual img").evaluate((image) => {
      const root = document.querySelector("#visual");
      const canvas = root.getBoundingClientRect();
      const box = image.getBoundingClientRect();
      return (
        image.complete &&
        image.naturalWidth > 0 &&
        image.src.startsWith("blob:") &&
        root.textContent === "" &&
        box.left > canvas.left + canvas.width / 2 &&
        box.right < canvas.right &&
        box.top >= canvas.top &&
        box.bottom <= canvas.bottom
      );
    }),
    "Only a decoded card on the right of the fitted frame earns a receipt",
  );
  await measureWeather(screens, action, weather);
  await action();
  for (const page of screens)
    await page.locator("#visual > span").waitFor({ state: "detached" });
  await checkSustainedWeather(screens, action, weather, title);
  assert.deepEqual(await pictures(), before);
  assert.deepEqual(
    (await status(0)).screens.map((s) => s.revision),
    [one.revision, two.revision],
  );

  // Re-presenting the same still to one TV clears the visual and starts a
  // distinct occurrence. The previous control cannot address both TVs now.
  await action(title.id, [1]);
  const [replaced, retained] = await show(1);
  assert.notEqual(replaced.presentationId, retained.presentationId);
  assert.equal(retained.presentationId, two.presentationId);
  assert.equal(await left.locator("#visual > span").count(), 0);
  await assert.rejects(action(ring.id), /triggerVisual failed/);

  // A revoked card disappears on the addressed TV without blanking the
  // map beneath it. A fresh click cannot display the former approval.
  await action(card.id, [2]);
  await gm("scene_command", {
    action: "approve",
    id,
    revision: approvedCard.revision,
    approved: false,
  });
  await right.locator("#visual img").waitFor({ state: "detached" });
  await assert.rejects(action(card.id, [2]), /triggerVisual failed/);
  assert.equal((await pictures())[1], before[1]);
}

async function mediaUnderWeather(pages, action, weather) {
  // Compare decoder counters over the same 30 effects, ignoring warmup.
  await onScreens(pages, () => {
    const video = window.signalMovie;
    const before = video.getVideoPlaybackQuality();
    const errors = [];
    const events = new window.AbortController();
    const sounds = [...window.sounds].filter((el) => el.src && !el.paused);
    const start = sounds[0]?.currentTime;
    for (const sound of sounds) {
      for (const event of ["pause", "waiting", "emptied", "error"])
        sound.addEventListener(event, () => errors.push(event), {
          signal: events.signal,
        });
    }
    window.weatherPlayback = () => {
      events.abort();
      const after = video.getVideoPlaybackQuality();
      return {
        playing:
          video === document.querySelector("#film video") && !video.paused,
        dropped: after.droppedVideoFrames - before.droppedVideoFrames,
        frames: after.totalVideoFrames - before.totalVideoFrames,
        sounds: sounds.length,
        advancing: sounds.every((el) => !el.paused && el.currentTime > start),
        errors,
      };
    };
  });
  await measureWeather(pages, action, weather);
  const results = await onScreens(pages, () => window.weatherPlayback());
  assert.deepEqual(
    results.map((row) => row.sounds),
    [1, 0],
  );
  for (const [index, row] of results.entries()) {
    console.log(
      `TV ${index + 1} · ${row.dropped}/${row.frames} dropped video frames · ${row.sounds} active sounds · ${row.errors.length} audio interruptions`,
    );
    assert.ok(row.playing && row.advancing && row.frames > 0);
    assert.deepEqual(row.errors, []);
  }
}

export async function checkLinkedVisuals(pages, scene, client) {
  const { gm, send, receipt, status } = client;
  const [speaker, silent] = pages;
  const action = visualControls(client);
  const sound = {
    ...scene.tracks[0],
    name: "Bell sound",
    kind: "effect",
    video: null,
    id: randomUUID(),
    manual: true,
  };
  const bell = {
    id: randomUUID(),
    name: "Bell",
    kind: "edge",
    icon: "bell",
    durationMs: 8000,
    color: "#efba54",
    trackId: sound.id,
  };
  const weather = weatherCues();
  const saved = await gm("scene_command", {
    action: "save",
    scene: {
      ...scene,
      version: 6,
      id: "",
      revision: null,
      name: "Signal",
      tracks: [...scene.tracks, sound],
      visualCues: [bell, ...weather],
    },
  });
  const payload = { scene: saved, routing: { audioTarget: 1 } };
  const approved = await send("preview", 0, payload);
  await send(
    "show",
    0,
    { ...payload, proof: approved.preview.proof },
    approved,
  );
  await Promise.all([receipt(1, "showing"), receipt(2, "showing")]);
  for (const page of pages)
    await page.waitForFunction(() => {
      const video = document.querySelector("#film video");
      if (!video || video.paused || video.currentTime < 0.5) return false;
      window.signalMovie = video;
      return true;
    });
  const before = (await status(0)).screens.map((s) => s.playback.seq);
  await speaker.waitForFunction(() =>
    [...window.sounds].some(
      (el) => el.src && !el.paused && el.currentTime > 0.2,
    ),
  );
  await mediaUnderWeather(pages, action, weather);
  await assert.rejects(action(bell.id, [2]), /triggerVisual failed/);
  await action(bell.id, [2], { visualOnly: true });
  assert.equal(await silent.locator("#visual svg").count(), 1);
  assert.equal(await speaker.locator("#visual svg").count(), 0);
  assert.deepEqual(
    (await status(0)).screens.map((s) => s.playback.seq),
    before,
  );
  const { dispatch } = await action(bell.id);
  const retry = await dispatch();
  assert.deepEqual(
    retry.screens.map((s) => s.playback.seq),
    [before[0] + 1, before[1]],
  );
  await action();
  for (const page of pages) {
    await page.locator("#visual > span").waitFor({ state: "detached" });
    assert.ok(
      await page.evaluate(
        () =>
          document.querySelector("#film video") === window.signalMovie &&
          !window.signalMovie.paused,
      ),
    );
  }
  const hasSounds = (expected) =>
    [...window.sounds].filter(
      (el) => el.src && !el.paused && el.currentTime > 0.2,
    ).length === expected;
  await speaker.waitForFunction(hasSounds, 2);
  assert.ok(await silent.evaluate(hasSounds, 0));
  await send("blank", 0);
  await Promise.all([receipt(1, "blank"), receipt(2, "blank")]);
}
