import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const [
  { availableTakes, hasUsableCut, trackCut },
  { previewRevision, sourceById },
] = await loadModule([
  "/src/features/scenes/media-model.ts",
  "/src/features/scenes/model.ts",
]);

const cut = {
  id: "copy",
  revision: "one",
  status: "ready",
  video: true,
  videoCodec: "avc1.42C028",
  audioTrack: 0,
  approved: true,
};
const clip = { id: "rain", status: "ready", revision: "a", cuts: [cut] };
const track = { clipId: clip.id, cutId: cut.id };
const scene = { tracks: [track], items: [] };

test("built-in sounds resolve by ID and use their own revision without becoming video sources", () => {
  const audio = { ...cut, video: false };
  const sound = { ...clip, cuts: [audio] };
  const library = { clips: [], builtInSounds: [sound] };
  assert.equal(trackCut(track, library), audio);
  assert.equal(trackCut({ ...track, video: {} }, library), undefined);
  assert.equal(trackCut({ ...track, cutId: "other" }, library), undefined);
  assert.deepEqual(availableTakes(library, true), []);
  const revision = previewRevision(scene, library);
  assert.notEqual(revision, previewRevision(scene, { clips: [] }));
  assert.notEqual(
    revision,
    previewRevision(scene, {
      builtInSounds: [{ ...sound, cuts: [{ ...audio, revision: "next" }] }],
    }),
  );
});

test("audio and video picker eligibility follows usable copies", () => {
  const silent = { ...cut, audioTrack: null };
  const audio = { ...cut, video: false };
  for (const [cuts, sound, picture] of [
    [[silent], false, true],
    [[audio], true, false],
    [[silent, { ...audio, id: "second" }], true, true],
    [[{ ...cut, approved: false }], false, false],
    [[{ ...cut, status: "settingsChanged" }], false, false],
  ]) {
    const file = { ...clip, cuts };
    assert.equal(hasUsableCut(file), sound || picture);
    for (const video of [false, true]) {
      assert.equal(hasUsableCut(file, video), video ? picture : sound);
      assert.equal(
        hasUsableCut(file, video),
        availableTakes({ clips: [file] }, video).length > 0,
      );
    }
  }
});

test("a fresh catalog resolves replacements and rechecks approval, status and soundtrack", () => {
  const library = { clips: [clip] };
  const before = previewRevision(scene, library);
  assert.equal(trackCut(track, library), cut);
  const replacement = { ...cut, revision: "two" };
  const refresh = (copy, patch) => ({
    clips: [{ ...clip, cuts: [copy], ...patch }],
  });
  const after = refresh(replacement);
  assert.equal(trackCut(track, after), replacement);
  assert.notEqual(previewRevision(scene, after), before);
  for (const changed of [
    refresh({ ...cut, approved: false }),
    refresh({ ...cut, status: "missing" }),
    refresh(cut, { status: "changed" }),
    refresh(cut, { cuts: [] }),
    { clips: [] },
  ]) {
    assert.equal(trackCut(track, changed), undefined);
    assert.notEqual(previewRevision(scene, changed), before);
  }
  const silent = refresh({ ...cut, audioTrack: null });
  assert.equal(
    trackCut({ ...track, video: { audio: true } }, silent),
    undefined,
  );
  assert.ok(trackCut({ ...track, video: { audio: false } }, silent));
  assert.equal(trackCut(track, library), cut);
});

test("repeated mixer and preview lookups read each list once per snapshot", () => {
  let reads = 0;
  const counted = (list) =>
    new Proxy(list, {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) reads++;
        return Reflect.get(target, key, receiver);
      },
    });
  const clips = counted(
    Array.from({ length: 500 }, (_, index) => ({
      ...clip,
      id: String(index),
      cuts: counted([{ ...cut, revision: String(index) }]),
    })),
  );
  const tracks = Array.from({ length: 16 }, (_, i) => ({
    ...track,
    clipId: String(484 + i),
  }));
  for (let render = 0; render < 3; render++) {
    for (const t of tracks)
      assert.equal(trackCut(t, { clips }).revision, t.clipId);
    previewRevision({ ...scene, tracks }, { clips });
    assert.equal(reads, 500 + 16);
  }
  const first = { id: "map", name: "Original" };
  const changed = { ...first, name: "New title" };
  assert.equal(sourceById([first, changed], "map"), first);
  assert.equal(sourceById([changed], "map"), changed);
});
