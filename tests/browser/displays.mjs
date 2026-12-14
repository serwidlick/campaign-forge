// Run from the ignored Rust browser_display_walkthrough test. The test
// creates the temporary campaign and binds the host to the loopback interface.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { launchBrowser } from "./harness.mjs";
import { checkSound } from "./screen-sound.mjs";

if (process.stdin.isTTY)
  throw Error(
    "Run pnpm rust:test browser_display_walkthrough -- --ignored --nocapture",
  );
const { origin, token, code, map, scene, encounter } = JSON.parse(
  readFileSync(0, "utf8"),
);
const { id, extra } = map;
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
async function gm(command, input) {
  const result = await fetch(origin + "/api/gm/call", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token,
    },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify({
      command,
      args: { input: { ...input, sceneVersion: 2, mapAnnotationsV1: true } },
    }),
  });
  if (!result.ok)
    throw Error(
      (input.action ?? command) +
        " failed (" +
        result.status +
        ") " +
        (await result.text()),
    );
  return result.json();
}
const status = (target) => gm("table_screen", { action: "status", target });
async function send(action, target, input = {}, seen) {
  const { epoch, revision } = seen ?? (await status(target));
  return gm("table_screen", { action, target, epoch, revision, ...input });
}
async function receipt(target, display) {
  for (let retry = 0; retry < 80; retry++) {
    const current = await status(target);
    if (current.display === display && current.dimensions) return current;
    await delay(50);
  }
  throw Error("No " + display + " receipt from Screen " + target);
}

const browser = await launchBrowser();
const errors = [];
async function pair(target, viewport, reduce) {
  const page = await browser.newPage({
    viewport,
    reducedMotion: reduce ? "reduce" : "no-preference",
  });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (err) => errors.push(err.message));
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  await page.goto(origin + "/screen");
  await page.evaluate(() => {
    const picture = document.querySelector("#picture");
    window.framesShown = [];
    new MutationObserver(() => {
      const img = picture.querySelector("img");
      if (img) window.framesShown.push(img.getAnimations().length);
    }).observe(picture, { childList: true });
    // A successful final receipt alone would miss a flash of the idle view
    // or a removed picture during a retry. Observe swaps between paints too.
    window.pictureGaps = 0;
    new MutationObserver(() => {
      if (
        picture.hidden ||
        !picture.firstElementChild ||
        document.querySelector("#idle:not([hidden]), #lobby:not([hidden])")
      )
        window.pictureGaps++;
    }).observe(document.body, {
      childList: true,
      subtree: true,
      attributeFilter: ["hidden"],
    });
  });
  await send("open", target);
  await page.getByLabel("Room code").fill(code);
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await page.locator("#phrase").waitFor();
  const pending = await status(target);
  assert.equal(pending.phase, "pending");
  assert.equal(await page.locator("#phrase").innerText(), pending.phrase);
  await send("allow", target, {}, pending);
  await page.locator("#idle").waitFor();
  const ready = await receipt(target, "blank");
  assert.equal(ready.fades, !reduce);
  assert.equal(ready.tableMarks, true);
  return page;
}

async function show(
  target,
  x,
  fade,
  y = 0.5,
  annotations = false,
  template = scene,
) {
  const layout = structuredClone(template);
  layout.items[0].annotations = annotations;
  layout.items[0].view = { center: [x, y], zoom: 2 };
  const approved = await send("preview", target, { scene: layout });
  await send(
    "show",
    target,
    { scene: layout, proof: approved.preview.proof, fade },
    approved,
  );
  if (target === 0)
    return Promise.all([receipt(1, "showing"), receipt(2, "showing")]);
  return receipt(target, "showing");
}
async function centre(page) {
  return page.locator("#picture img").evaluate((image) => {
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2);
    return Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
  });
}

try {
  const left = await pair(1, { width: 1280, height: 720 }, false);
  const right = await pair(2, { width: 720, height: 1280 }, true);
  await checkSound(left, right, { status, send, receipt });
  // Keep the first centre clear of the hole in the synthetic left reveal.
  await show(1, 0.35, true);
  await show(2, 0.75, false);
  assert.deepEqual(await centre(left), [255, 0, 0]);
  assert.deepEqual(await centre(right), [16, 18, 24]);
  assert.deepEqual(await left.evaluate(() => window.framesShown), [1]);
  assert.deepEqual(await right.evaluate(() => window.framesShown), [0]);

  // Inspect actual flattened pixels from the two independently framed
  // displays. The road crosses (20, 7.5), and (10, 32.5) is inside Forest.
  const roads = { pins: false, routes: true, territories: false };
  const areas = { pins: false, routes: false, territories: true };
  await show(1, 0.2, false, 0.15, roads);
  const forest = await show(2, 0.1, false, 0.65, areas);
  const [, roadGreen, roadBlue] = await centre(left);
  const [, forestGreen, forestBlue] = await centre(right);
  assert.ok(roadGreen >= 168 && roadBlue >= 200);
  assert.ok(forestGreen >= 40 && forestGreen <= 43 && forestBlue >= 27);
  const save = async (element) => {
    const saved = await gm("save_element", element);
    element.baseVersion = saved.version;
  };
  const saveMarks = () => save(map);

  // Share a private road, then unshare and re-share it while the TV is
  // confirming each decoded frame. Keep the original image visible through
  // both superseded confirmations and paint only the final replacement.
  const road = extra.routes[3];
  road.shared = false;
  await saveMarks();
  const hidden = await receipt(1, "showing");
  assert.deepEqual(await centre(left), [255, 0, 0]);
  const before = await left.evaluate(() => ({
    count: window.framesShown.length,
    gaps: window.pictureGaps,
    image: document.querySelector("#picture img").currentSrc,
  }));
  const held = [];
  const frameUrl = origin + "/api/screen/frame";
  let firstSave;
  await left.route(
    frameUrl,
    async (route) => {
      assert.equal(route.request().postDataJSON().confirm, true);
      // Poll delivery and the GM's updated baseVersion travel separately.
      await firstSave;
      road.shared = !road.shared;
      await saveMarks();
      // The second confirmation is in flight after the first 409. Sample
      // synchronously so Playwright cannot wait for a missing image to return.
      held.push(
        await left.evaluate(() => {
          const img = document.querySelector("#picture img");
          return img?.checkVisibility() ? img.currentSrc : null;
        }),
      );
      await route.continue();
    },
    { times: 2 },
  );
  const confirmations = [];
  road.shared = true;
  const painted = left.waitForResponse(
    (response) => {
      if (response.url() !== frameUrl) return false;
      confirmations.push(response.status());
      return response.ok();
    },
    { timeout: 10000 },
  );
  firstSave = saveMarks();
  await Promise.all([painted, firstSave]);
  assert.deepEqual(confirmations, [409, 409, 200]);
  const shared = await receipt(1, "showing");
  assert.deepEqual(held, [before.image, before.image]);
  assert.equal(await left.evaluate(() => window.pictureGaps), before.gaps);
  assert.equal(shared.pairingRevision, hidden.pairingRevision);
  assert.equal(shared.sceneId, hidden.sceneId);
  assert.equal(
    await left.evaluate(() => window.framesShown.length),
    before.count + 1,
  );
  assert.equal((await centre(left))[1], roadGreen);
  assert.equal((await receipt(2, "showing")).revision, forest.revision);
  assert.equal((await centre(right))[1], forestGreen);

  // Edit source geometry while both displays are in use. Moving a point
  // into fog hides the entire road, but must not repaint the areas-only TV.
  const areaLive = await send("editLive", 2);
  const areaRevision = areaLive.revision;
  road.points[1].x = 60;
  await saveMarks();
  const roadRevision = (await receipt(1, "showing")).revision;
  assert.equal((await receipt(2, "showing")).revision, areaRevision);
  await send(
    "pointer",
    2,
    { proof: areaLive.liveProof, point: [0.4, 0.5] },
    areaLive,
  );
  assert.deepEqual(await centre(left), [255, 0, 0]);
  assert.equal((await centre(right))[1], forestGreen);
  extra.territories[1].points[1].x = 60;
  await saveMarks();
  await receipt(2, "showing");
  assert.deepEqual(await centre(right), [255, 0, 0]);
  assert.equal((await receipt(1, "showing")).revision, roadRevision);
  // Restore both public details in one checked save.
  road.points[1].x = 35;
  extra.territories[1].points[1].x = 19;
  await saveMarks();
  const [, restored] = await Promise.all([
    receipt(1, "showing"),
    receipt(2, "showing"),
  ]);
  assert.equal((await centre(left))[1], roadGreen);
  assert.equal((await centre(right))[1], forestGreen);

  // Keep the map visible under a public turn order on Screen 1. Private HP
  // should not repaint it. Both edits racing on the next turn must survive.
  const battle = structuredClone(scene);
  battle.version = 2;
  battle.items[1] = {
    id: battle.items[1].id,
    kind: "initiative",
    sourceId: encounter.id,
    rect: [0.625, 0, 0.375, 1],
    fit: "contain",
  };
  const firstTurn = await show(1, 0.2, false, 0.15, roads, battle);
  const orderPixels = () =>
    left.screenshot({ clip: { x: 810, y: 0, width: 470, height: 720 } });
  const mira = await orderPixels();
  encounter.extra.combatants[0].hp = 11;
  await save(encounter);
  assert.equal((await receipt(1, "showing")).revision, firstTurn.revision);
  assert.ok(mira.equals(await orderPixels()));
  assert.equal((await centre(left))[1], roadGreen);
  encounter.extra.turn = 1;
  road.shared = false;
  await Promise.all([save(encounter), saveMarks()]);
  const nextTurn = await receipt(1, "showing");
  assert.equal(nextTurn.pairingRevision, firstTurn.pairingRevision);
  assert.deepEqual(await centre(left), [255, 0, 0]);
  const guide = await orderPixels();
  assert.ok(!mira.equals(guide));
  road.shared = true;
  await saveMarks();
  await receipt(1, "showing");
  assert.equal((await centre(left))[1], roadGreen);
  assert.ok(guide.equals(await orderPixels()));
  const { live: retained } = await send("readLive", 1);
  assert.deepEqual(
    retained.items.map((item) => item.sourceId),
    [map.id, encounter.id],
  );
  assert.equal((await receipt(2, "showing")).revision, restored.revision);
  assert.equal((await centre(right))[1], forestGreen);

  // Swap the enabled categories without moving either camera.
  await show(1, 0.2, false, 0.15, areas);
  await show(2, 0.1, false, 0.65, roads);
  assert.deepEqual(await centre(left), [255, 0, 0]);
  assert.deepEqual(await centre(right), [255, 0, 0]);
  // This road crosses a hole and is suppressed even on its revealed side.
  await show(1, 0.35, false, 0.5, true);
  assert.deepEqual(await centre(left), [255, 0, 0]);
  await show(1, 0.35, false);
  await show(2, 0.75, false);
  const live = await send("editLive", 1);
  await send(
    "pointer",
    1,
    {
      proof: live.liveProof,
      point: [0.5, 0.5],
      mark: { kind: "timer", seconds: 30 },
    },
    live,
  );
  await left.locator("#countdown").waitFor();
  assert.equal(await right.locator("#countdown").isVisible(), false);
  const fog = (operation, input = {}) =>
    gm("scene_command", {
      action: "fog",
      operation,
      id,
      baseVersion: map.baseVersion,
      ...input,
    });
  const edit = await fog("begin");
  const applied = await fog("apply", {
    imageDigest: edit.imageDigest,
    token: edit.token,
    revealed: [
      {
        outer: [
          [0, 0],
          [100, 0],
          [100, 50],
          [0, 50],
        ],
        holes: [],
      },
    ],
  });
  assert.equal(applied.updated, 2);
  await Promise.all([receipt(1, "showing"), receipt(2, "showing")]);
  assert.deepEqual(await centre(left), [255, 0, 0]);
  assert.deepEqual(await centre(right), [0, 0, 255]);
  assert.equal(await left.locator("#countdown").isVisible(), false);
  // Switch both displays to a single cue, then update that group live.
  await show(0, 0.35, true);
  assert.equal((await status(0)).fades, false);
  assert.deepEqual(await centre(right), [255, 0, 0]);
  assert.equal(await left.evaluate(() => window.framesShown.at(-1)), 0);
  const both = await send("editLive", 0);
  both.live.items[0].view.center = [0.75, 0.5];
  const moved = await send(
    "updateLive",
    0,
    { proof: both.liveProof, scene: both.live, moving: true },
    both,
  );
  assert.equal(moved.motionFrame, false);
  assert.equal(moved.display, "showing");
  for (const page of [left, right])
    assert.deepEqual(await centre(page), [0, 0, 255]);

  // Cut the browser connection mid-pan after decode and before the host
  // confirms the next frame. Blank must win over that in-flight revision.
  const next = await send("editLive", 1);
  const pictures = await left.evaluate(() => window.framesShown.length);
  await left.route(
    "**/api/screen/frame",
    async (route) => {
      assert.equal(route.request().postDataJSON().confirm, true);
      await left.context().setOffline(true);
      await route.abort("internetdisconnected");
    },
    { times: 1 },
  );
  next.live.items[0].view.center = [0.35, 0.5];
  const cancelled = send(
    "updateLive",
    1,
    { proof: next.liveProof, scene: next.live, moving: true },
    next,
  ).then(
    () => false,
    (error) => error.message.includes("updateLive failed (409)"),
  );
  await left.locator("#picture").waitFor({ state: "hidden" });
  await send("blank", 1);
  assert.equal(await cancelled, true);
  assert.deepEqual(await centre(right), [0, 0, 255]);
  await left.context().setOffline(false);
  await receipt(1, "blank");
  await left.locator("#idle").waitFor();
  assert.equal(await left.evaluate(() => window.framesShown.length), pictures);
  await send("blank", 0);
  await Promise.all([receipt(1, "blank"), receipt(2, "blank")]);
  for (const screen of [left, right])
    assert.equal(await screen.locator("#picture img").count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    "Two browsers confirmed rapid route sharing, stale frame retries, simultaneous turn and map edits, saved geometry edits, category selection, fog exclusions, a shared live pan, mid-update disconnect and Blank on recovery.",
  );
} finally {
  await browser.close();
}
