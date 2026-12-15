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
const { placeAudioTrack, stepAudioTrack } = await loadModule(
  "/src/features/scenes/audio/track-order.ts",
);

const scene = newScene("blank", "Inn", 0);
const song = { id: "theme", kind: "music", loop: true, manual: false };
const video = { id: "film", kind: "video", video: { hidden: false } };
const effect = { id: "door", kind: "effect", manual: true, loop: false };
const line = { id: "speech", kind: "dialogue", manual: true, loop: false };

test("placing tracks before, after or at the end uses stable IDs and one undo", () => {
  const grouped = { ...scene, version: 4, ...enableAudioGroups(scene) };
  const [music, weather] = grouped.audioGroups;
  const a = { ...song, groupId: music.id };
  const b = { ...a, id: "b" };
  const c = { ...a, id: "c" };
  const rain = { ...effect, groupId: weather.id };
  const mix = { ...grouped, tracks: [a, video, b, rain, c] };
  const move = (id, anchorId, edge) =>
    placeAudioTrack(mix, id, { groupId: music.id, anchorId, edge });
  const patch = move(c.id, a.id, "before");
  assert.deepEqual(patch.tracks, [c, video, a, rain, b]);
  assert.equal(patch.tracks[0], c);
  assert.equal(patch.tracks[1], video);
  assert.equal(patch.tracks[3], rain);
  const changed = edit(openDraft(mix), patch);
  assert.equal(samePicture(mix, changed.scene), true);
  assert.equal(sameMix(mix, changed.scene), false);
  assert.equal(undo(changed).scene, mix);
  assert.deepEqual(move(a.id, c.id, "after").tracks, [b, video, c, rain, a]);
  assert.deepEqual(move(a.id), move(a.id, c.id, "after"));
  assert.deepEqual(move(b.id, c.id, "after"), moveGroupTrack(mix, b.id, 1));
  assert.deepEqual(move(b.id, a.id, "before"), moveGroupTrack(mix, b.id, -1));
});

test("moving groups changes only the membership and target order, including empty groups", () => {
  const grouped = { ...scene, version: 4, ...enableAudioGroups(scene) };
  const [music, weather, cues] = grouped.audioGroups;
  const a = { ...song, groupId: music.id };
  const b = { ...a, id: "b" };
  const rain = {
    ...effect,
    groupId: weather.id,
    loop: true,
    level: 0.35,
    loopGapMs: [1000, 4000],
  };
  const wind = { ...rain, id: "wind" };
  const mix = { ...grouped, tracks: [rain, video, a, wind, b] };
  const before = placeAudioTrack(mix, rain.id, {
    groupId: music.id,
    anchorId: b.id,
    edge: "before",
  });
  const after = placeAudioTrack(mix, rain.id, {
    groupId: music.id,
    anchorId: a.id,
    edge: "after",
  });
  assert.deepEqual(before, after);
  assert.deepEqual(before.tracks, [
    a,
    video,
    { ...rain, groupId: music.id },
    wind,
    b,
  ]);
  const append = placeAudioTrack(mix, rain.id, { groupId: music.id });
  assert.deepEqual(append, moveToGroup(mix, rain.id, music.id));
  assert.deepEqual(append.tracks.at(-1), { ...rain, groupId: music.id });
  const empty = placeAudioTrack(mix, rain.id, { groupId: cues.id });
  assert.deepEqual(empty.tracks, [
    { ...rain, groupId: cues.id },
    video,
    a,
    wind,
    b,
  ]);
  assert.equal(mix.tracks[0], rain);
  assert.equal(rain.groupId, weather.id);
});

test("legacy audio drags include manual cues and leave every video in its original slot", () => {
  const second = { ...video, id: "second" };
  for (const audioMode of ["together", "playlist"]) {
    const mix = {
      ...scene,
      version: 3,
      audioMode,
      tracks: [song, video, line, effect, second],
    };
    assert.deepEqual(
      placeAudioTrack(mix, effect.id, { anchorId: song.id }).tracks,
      [effect, video, song, line, second],
    );
    assert.deepEqual(placeAudioTrack(mix, line.id, {}).tracks, [
      song,
      video,
      effect,
      line,
      second,
    ]);
    assert.deepEqual(placeAudioTrack(mix, song.id, { anchorId: video.id }), {});
    assert.deepEqual(placeAudioTrack(mix, song.id, { groupId: "missing" }), {});
    assert.deepEqual(stepAudioTrack(mix, video.id, 1), {});
    assert.deepEqual(stepAudioTrack(mix, song.id, 1).tracks, [
      line,
      video,
      song,
      effect,
      second,
    ]);
  }
});

test("stale, self and unchanged drops do not produce undo entries", () => {
  const grouped = { ...scene, version: 4, ...enableAudioGroups(scene) };
  const [music, , cues] = grouped.audioGroups;
  const a = { ...song, groupId: music.id };
  const b = { ...a, id: "b" };
  const speech = { ...line, groupId: cues.id };
  const mix = { ...grouped, tracks: [a, speech, video, b] };
  const groupId = music.id;
  for (const [id, target] of [
    [a.id, {}],
    [a.id, { groupId: "missing" }],
    ["missing", { groupId }],
    [video.id, { groupId }],
    [a.id, { groupId, anchorId: "missing" }],
    [a.id, { groupId, anchorId: speech.id }],
    [a.id, { groupId, anchorId: a.id }],
    [a.id, { groupId, anchorId: b.id, edge: "before" }],
    [b.id, { groupId, anchorId: a.id, edge: "after" }],
    [b.id, { groupId }],
  ])
    assert.deepEqual(placeAudioTrack(mix, id, target), {});
  assert.deepEqual(moveToGroup(mix, a.id, groupId), {});
});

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
