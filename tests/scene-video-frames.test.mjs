import assert from "node:assert/strict";
import test from "node:test";
import { videoFraming } from "../src-tauri/web/video-layout.js";
import { videoPressure } from "../src-tauri/web/screen-shaders.js";
import { loadModule } from "./load-module.mjs";

const [model, records, media] = await loadModule([
  "/src/features/scenes/model.ts",
  "/src/features/scenes/records.ts",
  "/src/features/scenes/media-model.ts",
]);
const take = {
  clip: { id: "source-private", name: "Private take" },
  cut: {
    id: "copy-private",
    video: true,
    audioTrack: 0,
    approved: true,
    status: "ready",
  },
};
const frame = [0.2, 0.1, 0.6, 0.8];
const crop = { zoom: 2, x: 0.75, y: 0.25 };
const track = media.newTrack(take, "video");
Object.assign(track.video, {
  rect: frame,
  fit: "cover",
  crop,
  border: "gold",
  posterMs: 500,
});
const scene = { ...model.newScene(), tracks: [track] };

test("a cropped video has matching object and scale anchors and never covers a neighbouring layer", () => {
  const style = videoFraming(track.video);
  assert.equal(style.objectFit, "cover");
  assert.equal(style.objectPosition, "75% 25%");
  assert.equal(style.transformOrigin, style.objectPosition);
  assert.equal(style.transform, "scale(2)");
  assert.equal(style.clipPath, "inset(12.5% 12.5% 37.5% 37.5%)");
  const reset = videoFraming({ fit: "contain" });
  for (const key of [
    "objectPosition",
    "transformOrigin",
    "transform",
    "clipPath",
  ])
    assert.equal(reset[key], "");
});

test("video frame edits invalidate only the necessary checks", () => {
  const next = (patch) => ({
    ...scene,
    tracks: [{ ...track, video: { ...track.video, ...patch } }],
  });
  for (const patch of [
    { crop: null },
    { crop: { ...crop, x: 0 } },
    { border: "white" },
  ]) {
    assert.equal(model.samePicture(scene, next(patch)), false);
    assert.equal(model.sameMix(scene, next(patch)), false);
  }
  const locked = next({ frameLocked: true });
  assert.equal(model.samePicture(scene, locked), true);
  assert.equal(model.sameMix(scene, locked), false);
  const video = locked.tracks[0].video;
  const layer = media.backgroundFrame(track, video);
  assert.ok(layer.frameLocked && !layer.locked);
  assert.equal(layer.style.border, "gold");
});

test("live entry never substitutes a disk revision with a different video border field", () => {
  const clean = media.newTrack(take, "video");
  const incoming = {
    ...scene,
    id: "live",
    revision: "displayed",
    tracks: [clean],
  };
  const disk = structuredClone(incoming);
  disk.revision = "resaved";
  disk.tracks[0].video.border = "none";
  assert.equal(model.samePicture(incoming, disk), true);
  // prepareLive can only substitute a newer file when the host's strict
  // track equality will accept it on the following foreground edit.
  const candidate = { ...incoming, revision: disk.revision };
  assert.equal(model.sameLayout(candidate, disk), false);
  assert.equal(model.sameLayout(disk, candidate), false);
  delete disk.tracks[0].video.border;
  assert.equal(model.sameLayout(candidate, disk), true);
});

test("video-only templates are empty, ordered, and fill independent muted copies", () => {
  const template = records.templateFor(
    {
      ...scene,
      tracks: [
        track,
        {
          ...track,
          id: "duplicate",
          video: { ...track.video, rect: [0, 0, 1, 1] },
        },
      ],
    },
    "Frames",
  );
  const stored = JSON.stringify(template);
  for (const extra of [
    "source-private",
    "copy-private",
    "Private take",
    "crop",
    "posterMs",
    "locked",
    "audio",
    "approved",
  ])
    assert.ok(!stored.includes(extra));
  const [first, second] = template.data.slots;
  assert.equal(first.kind, "video");
  assert.notEqual(first.id, second.id);
  const empty = records.instantiate(template, "Blank", 1);
  assert.equal(empty.items.length, 0);
  assert.equal(empty.tracks?.length ?? 0, 0);
  const fill = new Map([
    [second.id, take],
    [first.id, take],
  ]);
  const [a, b] = records.instantiate(template, "New", 2, fill).tracks;
  assert.deepEqual(a.video.rect, frame);
  assert.deepEqual(b.video.rect, [0, 0, 1, 1]);
  assert.notEqual(a.id, b.id);
  assert.notEqual(a.id, first.id);
  assert.equal(a.video.audio, false);
  assert.equal(a.video.posterMs, 0);
  assert.equal(a.video.border, "gold");
  assert.equal(a.video.crop, undefined);
  assert.equal(a.video.fit, "cover");
  a.video.rect[0] = 0;
  assert.equal(first.rect[0], 0.2);
  fill.delete(first.id);
  assert.equal(records.instantiate(template, "One", 2, fill).tracks.length, 1);
});

test("effects share video quality feedback and recover without toggling on each sample", () => {
  let now = 0,
    dropped = 0,
    samples = 0;
  const movie = {
    getVideoPlaybackQuality() {
      samples++;
      return { totalVideoFrames: now / 50, droppedVideoFrames: dropped };
    },
  };
  const film = {
    querySelectorAll: () => [
      movie,
      {
        getVideoPlaybackQuality() {
          throw Error("unsupported");
        },
        paused: true,
      },
    ],
  };
  const doc = {
    getElementById: () => film,
    defaultView: { performance: { now: () => now } },
  };
  assert.equal(videoPressure(doc), 0);
  now = 500;
  assert.equal(videoPressure(doc), 0, "healthy video keeps full quality");
  dropped = 1;
  now = 950;
  assert.equal(videoPressure(doc), 0);
  assert.equal(samples, 2);
  now = 1000;
  assert.equal(videoPressure(doc), 1);
  dropped += 4;
  now += 500;
  assert.equal(videoPressure(doc), 3);
  for (const expected of [3, 3, 3, 2, 2, 2, 2, 1, 1, 1, 1, 0]) {
    now += 500;
    assert.equal(videoPressure(doc), expected);
  }
  dropped += 3;
  now += 500;
  assert.equal(videoPressure(doc), 3);
  movie.paused = true;
  now += 500;
  assert.equal(videoPressure(doc), 0);
  film.hidden = true;
  assert.equal(videoPressure(doc), 0);
});
