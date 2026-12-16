/* global window, document */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

function visualControls({ status, send }) {
  async function action(cueId, targets = [1, 2], visualOnly = false) {
    const seen = await status(0);
    const selected = seen.screens.filter((s) => targets.includes(s.target));
    assert.equal(selected.length, targets.length);
    const request = {
      presentationId: selected[0].presentationId,
      requestId: randomUUID(),
      acceptByMs: seen.nowMs + 3000,
      visualOnly,
      cueId,
      visualTargets: selected.map(
        ({ target, revision, pairingRevision, visualSeq }) => ({
          target,
          revision,
          pairingRevision,
          seq: visualSeq,
        }),
      ),
    };
    const dispatch = () =>
      send(cueId ? "triggerVisual" : "clearVisual", 0, request, seen);
    await dispatch();
    if (cueId) {
      for (let attempt = 0; attempt < 50; ++attempt) {
        const current = (await status(0)).screens.filter((s) =>
          targets.includes(s.target),
        );
        if (
          current.length === targets.length &&
          current.every(
            (s) =>
              s.visualCue?.requestId === request.requestId &&
              s.visualCue.painted,
          )
        )
          return { current, dispatch };
        await delay(50);
      }
      assert.fail("Missing visual paint receipt");
    }
  }
  return action;
}

// Actual LAN GM commands and two independent receivers. A portrait TV
// letterboxes the same frame, with motion disabled in its browser settings.
export async function checkVisualCues(left, right, scene, client) {
  const { send, status, receipt } = client;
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
  const layout = { ...scene, version: 5, visualCues: [ring, title] };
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
  assert.equal(one.presentationId, two.presentationId);
  assert.deepEqual(
    one.visualCues.map((c) => c.name),
    [ring.name, title.name],
  );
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
  assert.deepEqual(await pictures(), before);
  assert.deepEqual(
    (await status(0)).screens.map((s) => s.revision),
    [one.revision, two.revision],
  );

  // Re-presenting the same still to one TV clears the visual and starts a
  // distinct occurrence. The previous control cannot address both TVs now.
  const [replaced, retained] = await show(1);
  assert.notEqual(replaced.presentationId, retained.presentationId);
  assert.equal(retained.presentationId, two.presentationId);
  assert.equal(await left.locator("#visual > span").count(), 0);
  await assert.rejects(action(ring.id), /triggerVisual failed/);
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
  const saved = await gm("scene_command", {
    action: "save",
    scene: {
      ...scene,
      version: 5,
      id: "",
      revision: null,
      name: "Signal",
      tracks: [...scene.tracks, sound],
      visualCues: [bell],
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
  await assert.rejects(action(bell.id, [2]), /triggerVisual failed/);
  await action(bell.id, [2], true);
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
