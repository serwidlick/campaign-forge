/* global window, document, console, MutationObserver, requestAnimationFrame, cancelAnimationFrame, performance */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Buffer } from "node:buffer";
import { setTimeout as delay } from "node:timers/promises";

function visualControls({ status, send }) {
  async function action(
    cueId,
    targets = [1, 2],
    { visualOnly = false, weather = false, holdWeather = false, stop } = {},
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
      holdWeather,
      cueId: cueId ?? stop,
      visualTargets: selected.map(
        ({ target, revision, pairingRevision, visualSeq, activeVisuals }) => ({
          target,
          revision,
          pairingRevision,
          seq: visualSeq,
          plays: activeVisuals?.map((c) => c.seq),
        }),
      ),
    };
    const dispatch = () =>
      send(cueId ? "triggerVisual" : "clearVisual", 0, request, seen);
    const sentAt = performance.timeOrigin + performance.now();
    await dispatch();
    if (cueId) {
      for (let attempt = 0; attempt < 50; ++attempt) {
        const snapshot = await status(0);
        const current = snapshot.screens.filter((s) =>
          targets.includes(s.target),
        );
        if (
          current.length === targets.length &&
          current.every((s) => {
            const cue = s.activeVisuals?.find((entry) => entry.id === cueId);
            return cue?.requestId === request.requestId && cue.painted;
          })
        )
          return { current, dispatch, sentAt, nowMs: snapshot.nowMs };
        await delay(50);
      }
      assert.fail("Missing visual paint receipt");
    }
  }
  return action;
}

async function checkSustainedWeather([left, right], action, weather, title) {
  const hold = { holdWeather: true, visualOnly: true };
  const { current, dispatch } = await action(weather[0].id, [1, 2], hold);
  assert.deepEqual(
    (await dispatch()).screens.map((s) => s.visualSeq),
    current.map((s) => s.visualSeq),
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
  // Keep a title above two simultaneously moving backdrops.
  await action(weather[1].id, [1, 2], hold);
  for (const page of [left, right]) {
    assert.ok(
      await page.evaluate(() => {
        const root = document.querySelector("#visual");
        const fog = [...root.children].find(
          (layer) => layer !== window.heldRain && !layer.textContent,
        );
        window.heldFog = fog;
        // Fog draws its own frames. Without WebGL it is two CSS animations.
        const canvas = fog.querySelector("canvas");
        const moving = canvas
          ? canvas.dataset.moving === "true"
          : fog.getAnimations({ subtree: true }).length >= 2;
        const reduced = window.matchMedia(
          "(prefers-reduced-motion: reduce)",
        ).matches;
        return (
          root.children.length === 3 &&
          window.heldRain.isConnected &&
          root.lastChild.textContent &&
          moving === !reduced
        );
      }),
    );
  }
  await action(weather[2].id, [1, 2], { visualOnly: true });
  for (const page of [left, right]) {
    assert.equal(await page.locator("#visual > span").count(), 4);
    const strike = await page.evaluate(() => {
      const [layer] = document.querySelector("#visual").children;
      const canvas = layer.querySelector("canvas");
      return canvas
        ? canvas.dataset.moving === "true"
        : !!layer.querySelector("[data-weather-flash]");
    });
    assert.equal(
      strike,
      page === left,
      "Only the display with motion enabled should flash",
    );
    assert.equal(await page.locator("#visual").textContent(), title.text);
  }
  await Promise.all(
    [left, right].map((page) =>
      page.waitForFunction(
        () =>
          document.querySelector("#visual").children.length === 3 &&
          window.heldRain.isConnected &&
          window.heldFog.isConnected,
      ),
    ),
  );
  // Stop only rain on one TV and the title on the other.
  await action(undefined, [1], { stop: weather[0].id });
  await left.waitForFunction(
    () => !window.heldRain.isConnected && window.heldFog.isConnected,
  );
  await action(undefined, [1], { weather: true });
  await action(undefined, [2], { stop: title.id });
  await left.waitForFunction(() => !window.heldFog.isConnected);
  await right.waitForFunction(
    () => !document.querySelector("#visual").textContent,
  );
  assert.equal(await left.locator("#visual").textContent(), title.text);
  assert.ok(await right.evaluate(() => window.heldRain.isConnected));
  await action(weather[1].id, [2], hold);
  assert.ok(
    await right.evaluate(
      () => window.heldRain.isConnected && !window.heldFog.isConnected,
    ),
  );
  await action(undefined, [2], { weather: true });
  await action(undefined, [1]);
  for (const page of [left, right])
    await page.locator("#visual > span").first().waitFor({ state: "detached" });
}

function atmosphereCues() {
  const particle = () => ({
    id: randomUUID(),
    renderer: "particles",
    shape: "glow",
    motion: "rise",
    drift: 15,
    speed: 25,
    size: 35,
    density: 60,
  });
  const base = { kind: "atmosphere", durationMs: 12000, strength: 68 };
  return [
    {
      ...base,
      id: randomUUID(),
      name: "Lantern ash",
      color: "#ffb34f",
      recipe: { version: 1, layers: [particle()] },
    },
    {
      ...base,
      id: randomUUID(),
      name: "Haunted forest",
      color: "#a5ffa4",
      recipe: {
        version: 2,
        layers: [
          { id: randomUUID(), renderer: "mist", opacity: 38, color: "#92b2ab" },
          particle(),
          {
            id: randomUUID(),
            renderer: "vignette",
            opacity: 70,
            color: "#061325",
          },
        ],
      },
    },
  ];
}

function weatherCues() {
  return ["rain", "mist", "thunder"].map((kind) => ({
    kind,
    id: randomUUID(),
    name: kind,
    color: "#9ac5df",
    durationMs: kind === "thunder" ? 1800 : 12000,
    ...(kind !== "rain" && { strength: kind === "mist" ? 80 : 30 }),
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
    const observer = new MutationObserver((records) => {
      // A replacement can remove one layer before inserting its successor.
      // Only the insertion is a paint of the newly requested effect.
      if (records.some((record) => record.addedNodes.length))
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
  const active = new Map();
  const timed = { visualOnly: true };
  for (let i = 0; i < 30; ++i) {
    const cue = weather[i % weather.length];
    const { sentAt, current, nowMs } = await action(cue.id, [1, 2], timed);
    starts.push(sentAt);
    // Thunder has a short lifetime. Use the receipt clock to distinguish
    // natural expiry during a slow frame from a lost or replaced play.
    for (const screen of current) {
      const previous = active.get(screen.target) ?? new Map();
      const byId = new Map(screen.activeVisuals.map((row) => [row.id, row]));
      assert.equal(byId.size, screen.activeVisuals.length);
      for (const [id, play] of previous) {
        if (id === cue.id) continue;
        const row = byId.get(id);
        if (!row)
          assert.ok(nowMs >= play.end, "A cue disappeared before its deadline");
        else {
          assert.equal(
            row.seq,
            play.seq,
            "Another trigger replaced a different cue",
          );
          assert.ok(
            row.remainingMs <= play.remainingMs,
            "Another trigger extended a different cue",
          );
        }
      }
      assert.ok(byId.get(cue.id)?.painted);
      for (const row of byId.values()) {
        assert.ok(
          row.id === cue.id || previous.has(row.id),
          "Unexpected visual play",
        );
        assert.ok(row.remainingMs != null);
      }
      active.set(
        screen.target,
        new Map(
          [...byId].map(([id, row]) => [
            id,
            { ...row, end: nowMs + row.remainingMs },
          ]),
        ),
      );
    }
    if (i < weather.length) {
      const effects = await onScreens(pages, () => {
        const first = document.querySelector("#visual > span");
        const effect =
          first.dataset.effect === "atmosphere"
            ? first
            : first.querySelector("span");
        // Water draws its own frames. Without WebGL it is a CSS animation.
        const water = effect.querySelector("canvas");
        return {
          visible:
            water?.width > 0 ||
            window.getComputedStyle(effect).backgroundImage !== "none",
          animated: water
            ? water.dataset.moving === "true"
            : effect.getAnimations().length > 0,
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
  await action(undefined, [1, 2], { weather: true });
  for (const page of pages)
    await page.waitForFunction(() => !document.querySelector("#visual > span"));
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
    "Two loopback TVs · 30 " +
      (weather[0].recipe ? "atmosphere" : "weather") +
      " cues · estimated p95 dispatch to paint " +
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
    ctx.clearRect(65, 30, 30, 20);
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
  const recipes = atmosphereCues();
  const art = {
    ...recipes[0],
    id: randomUUID(),
    sourceId: id,
    name: "Sea glass",
    recipe: {
      version: 3,
      layers: [
        { id: randomUUID(), renderer: "artwork", opacity: 55 },
        ...recipes[0].recipe.layers,
      ],
    },
  };
  const visualCues = [ring, title, ...weather, card, ...recipes, art];
  const layout = { ...scene, visualCues };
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
  assert.ok(one.activeVisuals && two.activeVisuals && one.presentationId);
  assert.equal(one.presentationId, two.presentationId);
  assert.deepEqual(
    one.visualCues.map((c) => c.name),
    visualCues.map((c) => c.name),
  );
  const pictures = () =>
    Promise.all(
      screens.map((page) =>
        page.locator("#picture > *").evaluate((shown) => {
          window.pictureNumbers ??= new Map();
          const numbers = window.pictureNumbers;
          if (!numbers.has(shown)) numbers.set(shown, numbers.size);
          return numbers.get(shown);
        }),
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
        const image = document.querySelector("#picture > *");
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
  for (const page of screens)
    assert.equal(
      await page.locator('#visual [data-effect="focus"]').count(),
      1,
    );
  assert.equal(await left.locator("#visual").textContent(), title.text);
  assert.equal(await right.locator("#visual").textContent(), "");
  await action(undefined, [2]);
  await right.locator("#visual > span").first().waitFor({ state: "detached" });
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
  await action();
  for (const page of screens)
    await page.locator("#visual > span").first().waitFor({ state: "detached" });
  await measureWeather(screens, action, recipes);
  const held = { holdWeather: true, visualOnly: true };
  await action(weather[0].id, [1, 2], held);
  await action(art.id, [1, 2], held);
  await action(title.id);
  for (const page of screens) {
    const canvas = page.locator('#visual [data-effect="atmosphere"] canvas');
    const pixels = await canvas.evaluate((c) => {
      const ctx = c.getContext("2d");
      return {
        size: c.width * c.height,
        alpha: ctx.getImageData(c.width / 2, c.height / 2 - c.width / 6, 1, 1)
          .data[3],
      };
    });
    assert.ok(pixels.size > 0 && pixels.size <= 360000 && pixels.alpha > 0);
  }
  await action(recipes[1].id, [1, 2], held);
  for (const page of screens)
    assert.equal(
      await page.locator('#visual [data-effect="atmosphere"]').count(),
      2,
    );
  await action(undefined, [1, 2], { stop: recipes[1].id });
  for (const page of screens) {
    await page.waitForFunction(
      () =>
        document.querySelectorAll('#visual [data-effect="atmosphere"]')
          .length === 1,
    );
    assert.ok(
      await page
        .locator('#visual [data-effect="atmosphere"] canvas')
        .isVisible(),
    );
    assert.equal(await page.locator('#visual [data-effect="rain"]').count(), 1);
    assert.equal(await page.locator("#visual").textContent(), title.text);
  }
  await action(undefined, [1, 2], { weather: true });
  await action();
  for (const page of screens)
    await page.locator("#visual > span").first().waitFor({ state: "detached" });
  await measureWeather(screens, action, weather);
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

async function groupCommand({ status, send }, group, action) {
  const seen = await status(0);
  const requestId = randomUUID();
  await send(
    action,
    0,
    {
      groupId: group.id,
      presentationId: seen.screens[0].presentationId,
      requestId,
      visualOnly: true,
      acceptByMs: seen.nowMs + 3000,
      visualTargets: seen.screens.map(
        ({ target, revision, pairingRevision, visualSeq, activeVisuals }) => ({
          target,
          revision,
          pairingRevision,
          seq: visualSeq,
          plays: activeVisuals?.map((c) => c.seq),
        }),
      ),
    },
    seen,
  );
  return requestId;
}

// One GM request must start every member on both TVs. A manual replay
// of one of those cues must outlive the subsequent group stop.
export async function checkTogetherCues(left, right, scene, client) {
  const { send, status, receipt } = client;
  const group = { id: randomUUID(), name: "Private arrival", mode: "together" };
  const [rain, mist] = weatherCues();
  const title = {
    id: randomUUID(),
    kind: "title",
    name: "GM shortcut",
    color: "#efa034",
    text: "First light",
    placement: "bottom",
    durationMs: 12000,
  };
  const drizzle = { ...rain, name: "Drizzle", id: randomUUID(), strength: 15 };
  const focus = {
    id: randomUUID(),
    name: "Signal",
    kind: "focus",
    color: "#eeb745",
    center: [0.5, 0.5],
    radius: 0.1,
    durationMs: 12000,
  };
  const cues = [rain, mist, ...atmosphereCues(), title, drizzle, focus];
  const layout = {
    ...scene,
    visualCueGroups: [group],
    visualCues: cues.map((cue) => ({ ...cue, groupId: group.id })),
  };
  const approved = await send("preview", 0, { scene: layout });
  await send(
    "show",
    0,
    { scene: layout, proof: approved.preview.proof },
    approved,
  );
  const displays = await Promise.all([
    receipt(1, "showing"),
    receipt(2, "showing"),
  ]);
  for (const display of displays)
    assert.deepEqual(display.visualCueGroups, [group]);
  const command = (action) => groupCommand(client, group, action);
  const request = await command("triggerVisual");
  for (const page of [left, right]) {
    await page.waitForFunction(
      (count) => document.querySelector("#visual").children.length === count,
      cues.length,
    );
    assert.equal(await page.locator("#visual").textContent(), title.text);
    for (const kind of new Set(cues.map((c) => c.kind)))
      assert.equal(
        await page.locator(`#visual [data-effect="${kind}"]`).count(),
        cues.filter((c) => c.kind === kind).length,
      );
  }
  for (let attempt = 0; ; attempt++) {
    const { screens } = await status(0);
    assert.equal(screens.length, 2);
    const painted = screens.every((screen) => {
      const members = screen.activeVisuals;
      return (
        members.length === cues.length &&
        members.every(
          (c) =>
            c?.painted && c.groupId === group.id && c.requestId === request,
        )
      );
    });
    if (painted) break;
    assert.ok(
      attempt < 50,
      "Both receivers must acknowledge every group member",
    );
    await delay(50);
  }
  const action = visualControls(client);
  const held = { holdWeather: true, visualOnly: true };
  await action(rain.id, [1], held);
  await command("clearVisual");
  await right.waitForFunction(() => !document.querySelector("#visual > span"));
  await left.waitForFunction(
    () => document.querySelector("#visual").children.length === 1,
  );
  assert.equal(await left.locator('#visual [data-effect="rain"]').count(), 1);
  await action(undefined, [1], { stop: rain.id });
  await left.locator("#visual > span").first().waitFor({ state: "detached" });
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

// A single-screen timer must remain visible throughout a group redraw.
// Checking only after updateLive would miss a gap while the GM renews it.
async function watchMapTimer(page, displays) {
  const tools = page.getByLabel("Live table tools");
  await tools.getByRole("button", { name: "Timer", exact: true }).click();
  await page.getByRole("button", { name: "30 sec" }).click();
  const timers = displays.map((display) => display.locator("#countdown"));
  await Promise.all(
    timers.map(async (timer, index) => {
      const expected = index !== 1; // Screen 1, Screen 2, preview of Screen 1.
      await timer.waitFor({ state: expected ? "visible" : "hidden" });
      await timer.evaluate((node, expected) => {
        let frames = 0,
          missed = 0,
          request;
        const visible = (element) =>
          element.checkVisibility({ visibilityProperty: true });
        const sample = () => {
          frames++;
          const showing =
            visible(node) &&
            (!window.frameElement || visible(window.frameElement));
          if (showing !== expected || (expected && !node.textContent)) missed++;
          request = requestAnimationFrame(sample);
        };
        request = requestAnimationFrame(sample);
        window.finishMapTimer = () => {
          cancelAnimationFrame(request);
          return { frames, missed };
        };
      }, expected);
    }),
  );
  return async () => {
    for (const [i, timer] of timers.entries()) {
      const { frames, missed } = await timer.evaluate(() =>
        window.finishMapTimer(),
      );
      const name = ["Screen 1", "Screen 2", "GM preview"][i];
      assert.ok(frames > 0, `Expected sampled frames on ${name}`);
      assert.equal(
        missed,
        0,
        `Incorrect timer visibility on ${name} during drag or zoom`,
      );
    }
    await tools.getByRole("button", { name: "Stop timer" }).click();
    await Promise.all(
      timers.map((timer) => timer.waitFor({ state: "hidden" })),
    );
  };
}

// Keep the actual layers and decoders. Replaying the same cue after the
// camera moves would look correct in a screenshot but restart its effects.
async function checkCuesWhileMoving(pages, monitor, action, bell) {
  const { page, frame } = monitor;
  await monitor.open();
  const displays = [...pages, frame];
  const stopTimer = await watchMapTimer(page, displays);
  const { current } = await action(bell.id, [1, 2], { visualOnly: true });
  const layers = await Promise.all(
    displays.flatMap((display) =>
      ["waves", "edge"].map((kind) =>
        display.locator(`#visual [data-effect="${kind}"]`).elementHandle(),
      ),
    ),
  );
  const counts = await onScreens(pages, () => {
    const count = window.sounds.size;
    const voices = [...window.sounds].filter((el) => el.src && !el.paused);
    const start = voices.map((el) => el.currentTime);
    window.sameSounds = () =>
      window.sounds.size === count &&
      voices.every((el, i) => !el.paused && el.currentTime > start[i]);
    return voices.length;
  });
  assert.deepEqual(counts, [2, 0]);
  const after = await monitor.moveMap(pages);
  await stopTimer();
  for (const [index, before] of current.entries()) {
    const screen = after[index];
    assert.equal(screen.presentationId, before.presentationId);
    assert.equal(screen.visualSeq, before.visualSeq);
    assert.equal(screen.playback.seq, before.playback.seq);
    const active = screen.activeVisuals.find((c) => c.id === bell.id);
    const prior = before.activeVisuals.find((c) => c.id === bell.id);
    assert.equal(active.requestId, prior.requestId);
    assert.ok(active.painted);
    assert.ok(active.remainingMs < prior.remainingMs);
    const held = (s) => s.activeVisuals.filter((c) => c.id !== bell.id);
    assert.deepEqual(held(screen), held(before));
  }
  for (const layer of layers)
    assert.ok(
      await layer.isVisible(),
      "Original layer still visible after camera move",
    );
  assert.deepEqual(
    await onScreens(pages, () => window.sameSounds()),
    [true, true],
    "Only the original linked sound and soundtrack kept advancing",
  );
  await page
    .getByRole("button", { name: "Stop Bell on Screen 1 and 2" })
    .click();
  for (const display of displays) {
    await display
      .locator('#visual [data-effect="edge"]')
      .waitFor({ state: "detached" });
    assert.equal(
      await display.locator('#visual [data-effect="waves"]').count(),
      1,
    );
  }
  await page
    .getByRole("button", { name: "Turn off Surf on Screen 1 and 2" })
    .click();
  for (const display of displays)
    await display
      .locator("#visual > span")
      .first()
      .waitFor({ state: "detached" });
  await page.close();
  console.log(
    "Now playing kept the timed bell, held waves, linked sound and Screen 1 countdown through a drag and zoom.",
  );
}

// The aggregate image data must exceed the installed control response
// limit. The Rust bridge test checks transport and this uses real decoders
// over the same public wire, with both embedded video and routed audio.
async function checkCardsWithMedia(pages, scene, client) {
  const { gm, send, receipt, status } = client;
  const [speaker, silent] = pages;
  const data = await speaker.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 336;
    canvas.height = 336;
    const context = canvas.getContext("2d");
    const pixels = context.createImageData(canvas.width, canvas.height);
    let seed = 37;
    for (let i = 0; i < pixels.data.length; i += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      pixels.data[i] = (seed >>> 8) & 255;
      pixels.data[i + 1] = (seed >>> 16) & 255;
      pixels.data[i + 2] = seed >>> 24;
      pixels.data[i + 3] = 255;
    }
    context.putImageData(pixels, 0, 0);
    return canvas.toDataURL().split(",")[1];
  });
  assert.ok(data.length * 12 > 4 * 1024 * 1024);
  const picture = await gm("scene_command", {
    action: "import",
    name: "Card.png",
    data,
  });
  await gm("scene_command", {
    action: "approve",
    id: picture.id,
    revision: picture.revision,
    approved: true,
  });
  const group = { id: randomUUID(), name: "Gallery", mode: "together" };
  const cues = Array.from({ length: 12 }, (_, i) => ({
    id: randomUUID(),
    name: "Card " + (i + 1),
    sourceId: picture.id,
    kind: "image",
    groupId: group.id,
    placement: ["left", "middle", "right"][i % 3],
    color: "#007799",
    durationMs: 30000,
  }));
  const payload = {
    scene: {
      ...scene,
      visualCueGroups: [group],
      visualCues: cues,
    },
    routing: { audioTarget: 1 },
  };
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
      window.cardMovie = document.querySelector("#film video");
      return window.cardMovie?.currentTime > 0.5;
    });
  await speaker.waitForFunction(() => {
    window.cardVoice = [...window.sounds].find(
      (v) => v.src && !v.paused && v.currentTime > 0.2,
    );
    return !!window.cardVoice;
  });
  const request = await groupCommand(client, group, "triggerVisual");
  async function waitForCards(failed) {
    for (let i = 0; i < 120; i++) {
      const { screens } = await status(0);
      const ready = screens.every((s) => {
        const missing = failed && s.target === 2;
        return (
          s.activeVisuals.length === (missing ? 11 : 12) &&
          new Set(s.activeVisuals.map((c) => c.seq)).size ===
            s.activeVisuals.length &&
          s.activeVisuals.every((c) => c.painted && c.requestId === request) &&
          (!missing || s.visualFailures?.some((c) => c.id === cues[0].id))
        );
      });
      if (ready && screens.length === 2) return;
      await delay(50);
    }
    assert.fail("Missing per-card paint or failure receipts");
  }
  await waitForCards(false);
  for (const page of pages)
    assert.equal(await page.locator("#visual img").count(), 12);
  // A valid PNG signature with no image data reaches the decoder and fails.
  await silent.route(
    "**/frame",
    (route) =>
      route.fulfill({
        contentType: "image/png",
        body: Buffer.from(data, "base64").subarray(0, 33),
      }),
    { times: 1 },
  );
  const seen = await status(0);
  const target = seen.screens.find((s) => s.target === 2);
  await send(
    "triggerVisual",
    0,
    {
      presentationId: target.presentationId,
      requestId: randomUUID(),
      acceptByMs: seen.nowMs + 3000,
      cueId: cues[0].id,
      visualTargets: [
        {
          target: 2,
          revision: target.revision,
          pairingRevision: target.pairingRevision,
          seq: target.visualSeq,
        },
      ],
    },
    seen,
  );
  await waitForCards(true);
  assert.equal(await silent.locator("#visual img").count(), 11);
  assert.equal(await speaker.locator("#visual img").count(), 12);
  for (const page of pages)
    assert.ok(
      await page.evaluate(
        () =>
          window.cardMovie === document.querySelector("#film video") &&
          !window.cardMovie.paused,
      ),
    );
  assert.ok(
    await speaker.evaluate(
      () => !!window.cardVoice.src && !window.cardVoice.paused,
    ),
  );
  await send("blank", 0);
  await Promise.all([receipt(1, "blank"), receipt(2, "blank")]);
  console.log(
    "Both TVs painted 12 cards over video and audio. One bad replay affected only its own card on TV 2.",
  );
}

export async function checkLinkedVisuals(pages, scene, client, recording) {
  const { gm, send, receipt, status, control } = client;
  const [speaker, silent] = pages;
  const action = visualControls(client);
  const cues = { id: randomUUID(), name: "Sounds", mode: "cues" };
  const sound = {
    ...scene.tracks[0],
    groupId: cues.id,
    name: recording.name,
    clipId: recording.id,
    cutId: recording.cuts[0].id,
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
  const recipes = atmosphereCues();
  const thunder = weather.find((cue) => cue.kind === "thunder");
  thunder.trackId = sound.id;
  const waves = { ...thunder, id: randomUUID(), name: "Surf", kind: "waves" };
  const saved = await gm("scene_command", {
    action: "save",
    scene: {
      ...scene,
      id: "",
      revision: null,
      name: "Signal",
      audioGroups: [...(scene.audioGroups ?? []), cues],
      tracks: [...scene.tracks, sound],
      visualCues: [bell, ...weather, waves, ...recipes],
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
  await mediaUnderWeather(pages, action, recipes);
  await mediaUnderWeather(pages, action, weather);
  await assert.rejects(action(bell.id, [2]), /triggerVisual failed/);
  await action(bell.id, [2], { visualOnly: true });
  assert.equal(await silent.locator("#visual svg").count(), 1);
  assert.equal(await speaker.locator("#visual svg").count(), 0);
  assert.deepEqual(
    (await status(0)).screens.map((s) => s.playback.seq),
    before,
  );
  const hasSounds = (expected) =>
    [...window.sounds].filter(
      (el) => el.src && !el.paused && el.currentTime > 0.2,
    ).length === expected;
  const { dispatch } = await action(bell.id);
  const retry = await dispatch();
  assert.deepEqual(
    retry.screens.map((s) => s.playback.seq),
    [before[0] + 1, before[1]],
  );
  await speaker.waitForFunction(hasSounds, 2);
  assert.ok(await silent.evaluate(hasSounds, 0));
  await action();
  await speaker.waitForFunction(hasSounds, 1);
  for (const page of pages) {
    await page.locator("#visual > span").first().waitFor({ state: "detached" });
    assert.ok(
      await page.evaluate(
        () =>
          document.querySelector("#film video") === window.signalMovie &&
          !window.signalMovie.paused,
      ),
    );
  }
  // Held weather starts the same one-shot, which ends on explicit Stop.
  await action(waves.id, [1, 2], { holdWeather: true });
  await speaker.waitForFunction(hasSounds, 2);
  assert.ok(await silent.evaluate(hasSounds, 0));
  for (const page of pages) {
    // The current receiver uses WebGL for waves, with three animated SVG
    // sloshes of water on devices without a working WebGL context.
    const water = page.locator("#visual canvas");
    let moving;
    if (await water.count()) {
      assert.equal(await water.count(), 1);
      await page.waitForFunction(() => {
        const canvas = document.querySelector("#visual canvas");
        return canvas?.width > 0 && canvas.height > 0;
      });
      moving = (await water.getAttribute("data-moving")) === "true";
    } else {
      const sloshes = page.locator("#visual svg");
      assert.equal(await sloshes.count(), 3);
      moving = await sloshes
        .first()
        .evaluate((slosh) => slosh.getAnimations().length > 0);
    }
    assert.equal(
      moving,
      await page.evaluate(
        () => !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      ),
    );
  }
  await checkCuesWhileMoving(pages, client.monitor, action, bell);
  await speaker.waitForFunction(hasSounds, 1);
  assert.ok(await silent.evaluate(hasSounds, 0));
  // The timed layer ends the 31-second recording after 1.8 seconds.
  const previous = (await status(0)).screens.map((s) => s.playback.seq);
  const strike = await action(thunder.id);
  assert.deepEqual(
    (await strike.dispatch()).screens.map((s) => s.playback.seq),
    [previous[0] + 1, previous[1]],
  );
  await speaker.waitForFunction(hasSounds, 2);
  await speaker.waitForFunction(hasSounds, 1, { timeout: 3500 });
  await speaker
    .locator("#visual > span")
    .first()
    .waitFor({ state: "detached" });
  assert.ok(await silent.evaluate(hasSounds, 0));
  await control("pause");
  await speaker.waitForFunction(hasSounds, 0);
  await action(waves.id, [1, 2], { holdWeather: true });
  await speaker.waitForFunction(hasSounds, 1);
  assert.ok(await speaker.evaluate(() => window.signalMovie.paused));
  assert.ok(await silent.evaluate(hasSounds, 0));
  await action(waves.id, [1, 2], { holdWeather: true, visualOnly: true });
  await speaker.waitForFunction(hasSounds, 0);
  assert.ok(await speaker.evaluate(() => window.signalMovie.paused));
  console.log(
    "Stopping cues, restarting Surf and timed thunder end only the linked sound on the routed TV, including with a paused mix.",
  );
  await send("blank", 0);
  await Promise.all([receipt(1, "blank"), receipt(2, "blank")]);
  await checkCardsWithMedia(pages, scene, client);
}
