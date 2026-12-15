import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const {
  newScene,
  edit,
  openDraft,
  undo,
  duplicate,
  previewRevision,
  sameMix,
  samePicture,
} = await loadModule("/src/features/scenes/model.ts");
const {
  enableAudioGroups,
  addToGroup,
  moveToGroup,
  moveGroupTrack,
  copyAudioGroup,
} = await loadModule("/src/features/scenes/audio/groups.ts");

const scene = newScene("blank", "Inn", 0);
const song = { id: "theme", kind: "music", loop: true, manual: false };
const video = { id: "film", kind: "video", video: { hidden: false } };
const effect = { id: "door", kind: "effect", manual: true, loop: false };
const line = { id: "speech", kind: "dialogue", manual: true, loop: false };

test("grouping existing queues preserves order and recording defaults, with a single undo", () => {
  for (const audioMode of ["together", "playlist", "repeatPlaylist"]) {
    const previous = {
      ...scene,
      version: 3,
      tracks: [song, video, line, effect],
      audioMode,
    };
    const draft = edit(openDraft(previous), enableAudioGroups(previous));
    const current = draft.scene;
    const [auto, cues] = current.audioGroups;
    assert.equal(current.version, 4);
    assert.equal(current.audioMode, undefined);
    assert.equal(auto.mode, audioMode === "together" ? "together" : "playlist");
    assert.equal(auto.repeat, audioMode === "repeatPlaylist");
    assert.equal(cues.mode, "cues");
    assert.deepEqual(current.tracks, [
      { ...song, groupId: auto.id },
      video,
      { ...line, groupId: cues.id },
      { ...effect, groupId: cues.id },
    ]);
    assert.equal(undo(draft).scene, previous);
    assert.equal(edit(draft, { notes: "change" }).scene.version, 4);
  }
});

test("independent ordering, movement and copies do not disturb movie stacking", () => {
  const original = { ...scene, version: 4, ...enableAudioGroups(scene) };
  const [music, weather, voices] = original.audioGroups;
  let mix = { ...original, tracks: [video] };
  for (const [track, group] of [
    [song, music],
    [effect, weather],
    [line, voices],
    [{ ...song, id: "b" }, music],
  ]) {
    mix = { ...mix, ...addToGroup(mix, track, group.id) };
  }
  assert.equal(mix.tracks[2].loop, true);
  const reordered = { ...mix, ...moveGroupTrack(mix, "b", -1) };
  assert.deepEqual(
    reordered.tracks.map((t) => t.id),
    ["film", "b", "door", "speech", "theme"],
  );
  assert.equal(reordered.tracks[0], video);
  assert.deepEqual(moveToGroup(mix, "film", music.id), {});
  assert.deepEqual(moveToGroup(mix, "speech", "missing"), {});
  assert.equal(
    moveToGroup(mix, "speech", music.id).tracks.at(-1).groupId,
    music.id,
  );
  const copy = copyAudioGroup(original, reordered, music.id);
  assert.equal(copy.tracks.length, 2);
  assert.equal(copy.audioGroups.at(-1).name, "Music (2)");
  assert.notEqual(copy.audioGroups.at(-1).id, music.id);
  assert.ok(
    copy.tracks.every(
      (t) =>
        t.groupId === copy.audioGroups.at(-1).id &&
        !mix.tracks.some((old) => t.id === old.id),
    ),
  );
  assert.deepEqual(
    copyAudioGroup(
      { ...original, tracks: Array(15).fill(song) },
      mix,
      music.id,
    ),
    {},
  );
  const cloned = duplicate(mix, 2);
  assert.notEqual(cloned.audioGroups[0].id, music.id);
  assert.equal(cloned.tracks[1].groupId, cloned.audioGroups[0].id);
  assert.equal(cloned.tracks[0].groupId, undefined);
});

test("changes to a group's schedule, level or membership invalidate audio review only", () => {
  const grouped = { ...scene, ...enableAudioGroups(scene) };
  const [first, second] = grouped.audioGroups;
  const saved = { ...grouped, ...addToGroup(grouped, song, first.id) };
  const library = { scenes: [], media: [] };
  for (const patch of [
    { level: 0.5 },
    { repeat: false },
    { mode: "cues" },
    { shuffle: true },
    { duckMusic: true },
    { continueOnShow: true },
    { name: "Battle" },
  ]) {
    const changed = {
      ...saved,
      audioGroups: [{ ...first, ...patch }, ...saved.audioGroups.slice(1)],
    };
    assert.equal(samePicture(saved, changed), true);
    assert.equal(sameMix(saved, changed), false);
    assert.notEqual(
      previewRevision(saved, library),
      previewRevision(changed, library),
    );
  }
  assert.equal(
    sameMix(saved, { ...saved, ...moveToGroup(saved, song.id, second.id) }),
    false,
  );
  assert.equal(sameMix(saved, structuredClone(saved)), true);
});
