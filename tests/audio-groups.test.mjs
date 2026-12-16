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
  lowersDuringCues,
} = await loadModule("/src/features/scenes/model.ts");
const {
  enableAudioGroups,
  addToGroup,
  addCueTrack,
  moveToGroup,
  moveGroupTrack,
  copyAudioGroup,
  newAudioGroup,
  newAudioTrack,
  lastAudioGroup,
  pendingAudioGroups,
  withPendingGroups,
  hasManualLoops,
} = await loadModule("/src/features/scenes/audio/groups.ts");
const { trackStart, auditionMix } = await loadModule(
  "/src/features/scenes/audio/audition-plan.ts",
);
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
  // Adding keeps the recording's own settings, whatever the group.
  assert.equal(mix.tracks[2].loop, false);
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

test("a new recording takes its saved kind from its group, which only sets defaults", () => {
  const grouped = { ...scene, version: 4, ...enableAudioGroups(scene) };
  const [music, weather, cues] = grouped.audioGroups;
  const take = { clip: { id: "clip", name: "Rain" }, cut: { id: "cut" } };
  const added = [music, weather, cues, undefined].map((group) =>
    newAudioTrack(take, group),
  );
  assert.deepEqual(
    added.map((t) => t.kind),
    ["music", "ambience", "dialogue", "music"],
  );
  assert.deepEqual(
    added.map((t) => t.loop),
    [true, true, false, true],
  );
  assert.ok(added.every((t) => !t.manual && !("lowerDuringCues" in t)));
  // Absent, the setting follows the old rule: only music is lowered.
  assert.deepEqual(added.map(lowersDuringCues), [true, false, false, true]);
  assert.equal(
    lowersDuringCues({ ...added[0], lowerDuringCues: false }),
    false,
  );
  assert.equal(lowersDuringCues({ ...added[1], lowerDuringCues: true }), true);
  // A click adds to the bottom group, where a new group appears.
  assert.equal(lastAudioGroup(grouped), cues);
  assert.equal(lastAudioGroup(scene), undefined);
  const extra = newAudioGroup("together", "Group 4");
  const more = { ...grouped, audioGroups: [...grouped.audioGroups, extra] };
  assert.equal(lastAudioGroup(more), extra);
});

test("Track settings alone decide how any recording starts and pauses", () => {
  const plain = { ...scene, tracks: [] };
  assert.equal(trackStart(plain, { ...song, manual: true }), "manual");
  assert.equal(trackStart(plain, { ...line, manual: false }), "show");
  // An effect saved before Track start existed stays on the soundboard.
  assert.equal(trackStart(plain, { ...effect, manual: false }), "manual");
  const grouped = { ...scene, version: 4, ...enableAudioGroups(scene) };
  const weather = grouped.audioGroups[1];
  const spaced = {
    ...song,
    groupId: weather.id,
    level: 1,
    loopGapMs: [2000, 4000],
  };
  const mix = auditionMix({ ...grouped, tracks: [spaced] });
  assert.deepEqual(mix.tracks[0].loopGapMs, [2000, 4000]);
});

test("built-in recordings follow the chosen group without creating an ambience loop", () => {
  const music = newAudioGroup("playlist");
  const cues = newAudioGroup("cues");
  const original = { ...scene, version: 4, audioGroups: [music, cues] };
  const take = {
    clip: { id: "thunder", name: "Thunder" },
    cut: { id: "storm" },
  };
  const target = lastAudioGroup(original);
  const sound = newAudioTrack(take, target);
  const added = addToGroup(original, sound, target.id);
  assert.equal(added.audioGroups, undefined);
  const mix = { ...original, ...added };
  assert.equal(mix.tracks[0].groupId, cues.id);
  assert.equal(mix.tracks[0].loop, false);
  assert.equal(trackStart(mix, mix.tracks[0]), "manual");
  assert.equal(auditionMix(mix).tracks.length, 0);
  assert.equal(auditionMix(mix, sound.id).tracks[0].loop, false);
  const together = newAudioGroup("together", "Storm");
  const full = { ...original, audioGroups: [music, cues, together] };
  const rain = newAudioTrack(take, together);
  const looped = { ...full, ...addToGroup(full, rain, together.id) };
  assert.ok(auditionMix(looped).tracks[0].loop);
  assert.deepEqual(addToGroup(original, rain, "deleted"), {});
  assert.deepEqual(addToGroup(original, rain, undefined), {});
});

test("a direct cue sound uses the starter groups, reuses a cue group or adds only a missing one", () => {
  const take = {
    clip: { id: "thunder", name: "Thunder" },
    cut: { id: "storm" },
  };
  const { id, patch } = addCueTrack(scene, take);
  const mix = { ...scene, ...patch };
  assert.deepEqual(
    mix.audioGroups.map((g) => g.mode),
    ["playlist", "together", "cues"],
  );
  assert.equal(mix.tracks[0].id, id);
  assert.equal(trackStart(mix, mix.tracks[0]), "manual");
  assert.equal(auditionMix(mix, id).tracks[0].loop, false);
  const again = addCueTrack(mix, take);
  assert.equal(again.patch.audioGroups.length, 3);
  assert.equal(again.patch.tracks[1].groupId, mix.tracks[0].groupId);
  const existing = newAudioGroup("together", "Cues");
  const missing = addCueTrack({ ...scene, audioGroups: [existing] }, take);
  assert.equal(missing.patch.audioGroups[0], existing);
  assert.equal(missing.patch.audioGroups[1].mode, "cues");
  assert.equal(missing.patch.audioGroups[1].name, "Cues (2)");
  assert.equal(
    addCueTrack(
      {
        ...scene,
        audioGroups: Array.from({ length: 16 }, () =>
          newAudioGroup("playlist"),
        ),
      },
      take,
    ),
    undefined,
  );
  assert.equal(
    addCueTrack({ ...scene, tracks: Array(16).fill(song) }, take),
    undefined,
  );
});

test("linking a sound to a visual preserves legacy manual loops and playlist settings", () => {
  const legacy = {
    ...scene,
    audioMode: "repeatPlaylist",
    tracks: [song, { ...effect, loop: true }],
  };
  const take = { clip: { id: "rain", name: "Rain" }, cut: { id: "shower" } };
  const { id, patch } = addCueTrack(legacy, take);
  const mix = { ...legacy, ...patch };
  assert.equal(mix.audioGroups, undefined);
  assert.equal(mix.audioMode, legacy.audioMode);
  assert.deepEqual(mix.tracks.slice(0, 2), legacy.tracks);
  assert.ok(auditionMix(mix, effect.id).tracks[0].loop);
  assert.equal(trackStart(mix, mix.tracks[2]), "manual");
  assert.equal(auditionMix(mix, id).tracks[0].loop, false);
});

test("an ungrouped scene is shown grouped with stable IDs until the mix changes", () => {
  const view = pendingAudioGroups();
  const empty = view(scene);
  assert.deepEqual(
    empty.audioGroups.map((g) => [g.name, g.mode]),
    [
      ["Music", "playlist"],
      ["Ambience", "together"],
      ["Cues", "cues"],
    ],
  );
  // Renders and non-audio edits reuse the same groups.
  assert.equal(view(scene), empty);
  assert.equal(view({ ...scene, name: "Renamed", notes: "Secret" }), empty);
  assert.equal(view({ ...scene, version: 4, ...empty }), undefined);

  const legacy = {
    ...scene,
    version: 3,
    audioMode: "playlist",
    tracks: [song, video, line],
  };
  const grouping = view(legacy);
  const [queue, cues] = grouping.audioGroups;
  assert.deepEqual(
    grouping.audioGroups.map((g) => [g.name, g.mode, g.repeat]),
    [
      ["Playlist", "playlist", false],
      ["Cues", "cues", false],
    ],
  );
  assert.deepEqual(
    grouping.tracks.map((t) => t.groupId),
    [queue.id, undefined, cues.id],
  );
  assert.equal(grouping.tracks[1], video);
  assert.equal(view({ ...legacy, crossfadeMs: 500 }), grouping);
  // A mix that changed underneath is grouped again.
  const changed = view({ ...legacy, tracks: [song] });
  assert.notEqual(changed, grouping);
  assert.deepEqual(
    changed.audioGroups.map((g) => g.name),
    ["Playlist"],
  );
  assert.equal(
    view({ ...legacy, audioMode: "repeatPlaylist" }).audioGroups[0].repeat,
    true,
  );
});

test("the first audio edit saves the pending groups in the same undo step", () => {
  const legacy = { ...scene, version: 3, tracks: [song, line] };
  const grouping = pendingAudioGroups()(legacy);
  const shown = { ...legacy, ...grouping };
  const level = {
    tracks: shown.tracks.map((t) =>
      t.id === song.id ? { ...t, level: 0.5 } : t,
    ),
  };
  const changed = edit(openDraft(legacy), withPendingGroups(grouping, level));
  assert.equal(changed.scene.version, 4);
  assert.equal(changed.scene.audioGroups, grouping.audioGroups);
  assert.equal(changed.scene.audioMode, undefined);
  assert.deepEqual(changed.scene.tracks, [
    { ...song, level: 0.5, groupId: grouping.audioGroups[0].id },
    { ...line, groupId: grouping.audioGroups[1].id },
  ]);
  assert.equal(changed.past.length, 1);
  assert.equal(undo(changed).scene, legacy);

  // A change to the groups themselves replaces the pending list.
  const extra = newAudioGroup("together", "Group 3");
  const added = withPendingGroups(grouping, {
    audioGroups: [...grouping.audioGroups, extra],
  });
  assert.deepEqual(added.audioGroups, [...grouping.audioGroups, extra]);
  assert.equal(added.tracks, grouping.tracks);

  // A clicked recording joins the bottom group of an empty scene.
  const empty = pendingAudioGroups()(scene);
  const first = { ...song, id: "first" };
  const target = lastAudioGroup({ ...scene, ...empty });
  const add = addToGroup({ ...scene, ...empty }, first, target.id);
  const fresh = edit(openDraft(scene), withPendingGroups(empty, add));
  assert.equal(fresh.scene.version, 4);
  assert.equal(fresh.scene.audioGroups.length, 3);
  assert.deepEqual(fresh.scene.tracks, [{ ...first, groupId: target.id }]);
  assert.equal(undo(fresh).scene, scene);

  // An edit that changes nothing leaves the grouping pending.
  assert.deepEqual(withPendingGroups(grouping, {}), {});
  assert.equal(withPendingGroups(undefined, level), level);
});

test("only manual loops are flagged as becoming one-shot cues", () => {
  const loop = { ...line, loop: true };
  assert.equal(hasManualLoops({ ...scene, tracks: [song, loop] }), true);
  assert.equal(
    hasManualLoops({ ...scene, tracks: [song, line, effect] }),
    false,
  );
  const film = { ...video, manual: true, loop: true };
  assert.equal(hasManualLoops({ ...scene, tracks: [film] }), false);
  assert.equal(hasManualLoops(scene), false);
  const grouped = enableAudioGroups({ ...scene, tracks: [loop] });
  const group = grouped.audioGroups.find(
    (g) => g.id === grouped.tracks[0].groupId,
  );
  assert.equal(group.mode, "cues");
});
