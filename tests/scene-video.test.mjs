import assert from "node:assert/strict";
import test from "node:test";
import { trackPosition } from "../src-tauri/web/screen-playback.js";
import { loadModule } from "./load-module.mjs";

const { frames, placeLayer } = await loadModule(
  "/src/features/scenes/placement.ts",
);
const { newItem, visibleVideos } = await loadModule(
  "/src/features/scenes/model.ts",
);
const { videoTrial } = await loadModule(
  "/src/features/scenes/presentation/video-trial.ts",
);
const { defaultRoute, playbackOptions, quickShowRoute, singleScreenRoute } =
  await loadModule("/src/features/scenes/playback-routing.ts");

const clip = {
  id: "auto",
  kind: "video",
  clipId: "same",
  cutId: "cut",
  manual: false,
  video: { posterMs: 125, hidden: false, end: "hold" },
  durationMs: 1200,
  lastSampleMs: 1100,
  mediaEndMs: 1150,
  rate: 2,
  delayMs: 100,
  loop: false,
};
const manual = { ...clip, id: "manual", manual: true };

test("video leaves a useful first frame for new foreground items", () => {
  const caption = { kind: "text", text: "Clue" };
  const add = (tracks, item = caption) =>
    placeLayer([], {
      ...item,
      overVideo: !!visibleVideos({ tracks }).length,
    }).item;
  for (const tracks of [
    [],
    [{ ...clip, video: { ...clip.video, hidden: true } }],
  ]) {
    assert.deepEqual(add(tracks).rect, frames.full);
    assert.equal(add(tracks).transparent, false);
  }
  for (const tracks of [[clip], [clip, manual]]) {
    assert.deepEqual(add(tracks).rect, frames.strip);
    assert.ok(add(tracks).transparent);
    for (const kind of ["image", "portrait", "handout", "map", "battle"])
      assert.deepEqual(
        add(tracks, { kind, sourceId: "test", portrait: true }).rect,
        frames.card,
      );
    assert.deepEqual(
      add(tracks, { ...caption, at: [0.2, 0.125] }).rect,
      [0, 0, 1, 0.25],
    );
    assert.deepEqual(
      add(tracks, { kind: "image", at: [0.8, 0.8] }).rect,
      [0.4, 0.4, 0.6, 0.6],
    );
  }
  const slot = newItem("text");
  const inserted = placeLayer([slot], { ...caption, overVideo: true }).item;
  assert.deepEqual(inserted.rect, frames.full);
  assert.equal(inserted.transparent, false);
  assert.equal(inserted.id, slot.id);
});

test("keep framing is an explicit same-kind picture replacement", () => {
  for (const kind of ["portrait", "image"]) {
    const current = {
      ...newItem(kind, "old", frames.card),
      fit: "cover",
      view: { center: [0.2, 0.8], zoom: 2 },
    };
    const swap = (next, keepFraming) =>
      placeLayer([current], {
        kind: next,
        sourceId: "next",
        replace: current,
        keepFraming,
        overVideo: true,
      }).item;
    const result = swap(kind, true);
    assert.equal(result.sourceId, "next");
    assert.equal(result.fit, current.fit);
    assert.deepEqual(result.rect, current.rect);
    assert.deepEqual(result.view, current.view);
    assert.equal(swap(kind, false).view, null);
    assert.equal(swap("map", true).view, null);
  }
});

test("manual-first and automatic video trials have independent muted clocks", () => {
  const tracks = [clip, manual];
  const starts = new Map();
  const position = (i, time) => {
    const program = videoTrial(tracks, starts).current;
    return trackPosition(program, program.tracks[i], time);
  };
  assert.equal(position(0, 50).at, 125);
  starts.set(manual.id, 100);
  assert.ok(position(1, 150).waiting);
  assert.equal(position(0, 300).at, 125);
  assert.equal(position(1, 300).at, 200);
  starts.set(clip.id, 300);
  assert.equal(position(0, 450).at, 100);
  assert.equal(position(1, 450).at, 500);
  starts.set(manual.id, 450);
  assert.equal(position(1, 600).at, 100);
  assert.equal(position(0, 600).at, 400);
  starts.delete(manual.id);
  assert.equal(position(1, 700).at, 125);
  assert.equal(position(0, 700).at, 600);
  assert.equal(clip.manual, false);
  assert.equal(manual.manual, true);
  assert.equal(manual.triggerMs, undefined);
});

test("trial preserves authored loop, end policy and verified sample limits", () => {
  const at = (fields) => {
    const trial = videoTrial(
      [{ ...manual, ...fields }],
      new Map([[manual.id, 100]]),
    ).current;
    return trackPosition(trial, trial.tracks[0], 900);
  };
  assert.equal(at({ loop: true, loopStartMs: 300, loopEndMs: 800 }).at, 400);
  assert.equal(at({}).at, 1100);
  assert.ok(at({}).holdFrame);
  assert.equal(at({ video: { ...manual.video, end: "poster" } }).at, 125);
  assert.ok(at({ video: { ...manual.video, end: "blank" } }).hidden);
});

test("an unavailable video library is distinct from an unapproved copy and codec mismatch", () => {
  const check = (library, poster = false) =>
    playbackOptions(
      { tracks: [clip] },
      [{ target: 1, mediaCapabilities: { video: true } }],
      defaultRoute(poster),
      library,
    );
  assert.match(check({}).unavailable[0], /unavailable here/);
  const library = {
    clips: [
      {
        id: "same",
        status: "ready",
        cuts: [
          {
            id: "cut",
            status: "ready",
            approved: false,
            video: true,
            videoCodec: "other",
          },
        ],
      },
    ],
  };
  assert.match(check(library).unavailable[0], /relink/);
  library.clips[0].cuts[0].approved = true;
  assert.match(check(library).unavailable[0], /fast preparation/);
  assert.deepEqual(check({}, true).unavailable, []);
});

test("partial private rehearsal cannot authorise either Show shortcut", () => {
  const screen = { target: 1, mediaCapabilities: { video: true } };
  const cut = {
    id: clip.cutId,
    status: "ready",
    approved: true,
    video: true,
    videoCodec: "avc1.42C028",
    videoTiming: { lastSampleMs: 1100, mediaEndMs: 1150 },
  };
  const second = { ...manual, clipId: "second" };
  const scene = { tracks: [clip, second] };
  const original = { id: clip.clipId, status: "ready", cuts: [cut] };
  const replacement = (approved) => ({
    id: second.clipId,
    status: "ready",
    cuts: [{ ...cut, approved }],
  });
  const checkBlocked = (library) => {
    assert.equal(
      singleScreenRoute(scene, screen, undefined, library),
      undefined,
    );
    assert.equal(quickShowRoute(scene, [screen], library), undefined);
    const route = playbackOptions(scene, [screen], defaultRoute(), library);
    assert.equal(route.missingCopy, true);
    assert.match(route.unavailable[0], /relink/);
  };
  checkBlocked({ clips: [original] });
  checkBlocked({ clips: [original, replacement(false)] });
  const library = { clips: [original, replacement(true)] };
  assert.deepEqual(
    singleScreenRoute(scene, screen, undefined, library),
    defaultRoute(),
  );
  assert.deepEqual(quickShowRoute(scene, [screen], library), defaultRoute());
});
