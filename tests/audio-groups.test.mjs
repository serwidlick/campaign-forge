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
  addToGroup,
  addCueTrack,
  moveToGroup,
  moveGroupTrack,
  copyAudioGroup,
  newAudioGroup,
  newAudioTrack,
  lastAudioGroup,
} = await loadModule("/src/features/scenes/audio/groups.ts");
const { trackStart, auditionMix } = await loadModule(
  "/src/features/scenes/audio/audition-plan.ts",
);
const { placeAudioTrack, stepAudioTrack } = await loadModule(
  "/src/features/scenes/audio/track-order.ts",
);
const { mixState, cueActive, sharedGroups } = await loadModule(
  "/src/features/table/playback-mix.ts",
);
const { playlistQueue } = await loadModule(
  "/src/features/table/playlist-queue.ts",
);

const scene = newScene("blank", "Inn", 0);
const song = { id: "theme", kind: "music", loop: true, manual: false };
const video = { id: "film", kind: "video", video: { hidden: false } };
const effect = { id: "door", kind: "effect", manual: true, loop: false };
const line = { id: "speech", kind: "dialogue", manual: true, loop: false };

test("placing tracks before, after or at the end uses stable IDs and one undo", () => {
  const grouped = scene;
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
  const grouped = scene;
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

test("within-group drags include cues and leave both videos in their original slots", () => {
  const second = { ...video, id: "second" };
  for (const { id: groupId } of scene.audioGroups) {
    const [a, b, c] = [song, line, effect].map((t) => ({ ...t, groupId }));
    const mix = { ...scene, tracks: [a, video, b, c, second] };
    assert.deepEqual(
      placeAudioTrack(mix, c.id, { groupId, anchorId: a.id }).tracks,
      [c, video, a, b, second],
    );
    assert.deepEqual(placeAudioTrack(mix, b.id, { groupId }).tracks, [
      a,
      video,
      c,
      b,
      second,
    ]);
    assert.deepEqual(
      placeAudioTrack(mix, a.id, { groupId, anchorId: video.id }),
      {},
    );
    assert.deepEqual(placeAudioTrack(mix, a.id, {}), {});
    assert.deepEqual(stepAudioTrack(mix, video.id, 1), {});
    assert.deepEqual(stepAudioTrack(mix, a.id, 1).tracks, [
      b,
      video,
      a,
      c,
      second,
    ]);
  }
});

test("stale, self and unchanged drops do not produce undo entries", () => {
  const grouped = scene;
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

test("starter groups are saved with unique stable IDs before the first recording", () => {
  const { audioGroups } = scene;
  assert.deepEqual(
    audioGroups.map((g) => [g.name, g.mode]),
    [
      ["Music", "playlist"],
      ["Ambience", "together"],
      ["Cues", "cues"],
    ],
  );
  assert.equal(audioGroups[0].repeat, true);
  const other = newScene();
  assert.equal(
    new Set([...audioGroups, ...other.audioGroups].map((g) => g.id)).size,
    6,
  );
  const first = edit(
    openDraft(scene),
    addToGroup(scene, song, audioGroups[0].id),
  );
  assert.equal(first.scene.version, 13);
  assert.equal(first.scene.audioGroups, audioGroups);
  assert.deepEqual(first.scene.tracks, [
    { ...song, groupId: audioGroups[0].id },
  ]);
  assert.equal(undo(first).scene, scene);
  assert.equal(edit(first, { notes: "change" }).scene.audioGroups, audioGroups);
});

test("independent ordering, movement and copies do not disturb movie stacking", () => {
  const original = scene;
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
  const grouped = scene;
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
  const grouped = scene;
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
  assert.ok(
    added.every((t) => !t.manual && typeof t.lowerDuringCues === "boolean"),
  );
  assert.deepEqual(
    added.map((t) => t.lowerDuringCues),
    [true, false, false, true],
  );
  assert.deepEqual(added.map(lowersDuringCues), [true, false, false, true]);
  assert.equal(
    lowersDuringCues({ ...added[0], lowerDuringCues: false }),
    false,
  );
  assert.equal(lowersDuringCues({ ...added[1], lowerDuringCues: true }), true);
  // A click adds to the bottom group, where a new group appears.
  assert.equal(lastAudioGroup(grouped), cues);
  assert.equal(lastAudioGroup({ ...scene, audioGroups: [] }), undefined);
  const extra = newAudioGroup("together", "Group 4");
  const more = { ...grouped, audioGroups: [...grouped.audioGroups, extra] };
  assert.equal(lastAudioGroup(more), extra);
});

test("groups control audio starts, video keeps its own manual switch", () => {
  const grouped = scene;
  const [, weather, cues] = grouped.audioGroups;
  assert.equal(trackStart(grouped, { ...video, manual: true }), "manual");
  assert.equal(trackStart(grouped, { ...song, groupId: cues.id }), "manual");
  assert.equal(trackStart(grouped, { ...line, groupId: weather.id }), "show");
  const spaced = {
    ...song,
    groupId: weather.id,
    level: 1,
    loopGapMs: [2000, 4000],
  };
  const mix = auditionMix({ ...grouped, tracks: [spaced] });
  assert.deepEqual(mix.tracks[0].loopGapMs, [2000, 4000]);
  const cue = { ...spaced, groupId: cues.id, repeatUntilStopped: true };
  const [heard] = auditionMix({ ...grouped, tracks: [cue] }, cue.id).tracks;
  assert.equal(heard.loop, true);
  assert.equal(heard.loopGapMs, undefined);
  assert.deepEqual(cue.loopGapMs, [2000, 4000]);

  const film = {
    ...video,
    video: { ...video.video, audio: true },
    level: 1,
    manual: false,
  };
  const manual = { ...film, manual: true };
  assert.equal(auditionMix({ ...grouped, tracks: [manual] }).tracks.length, 0);
  assert.equal(
    auditionMix({ ...grouped, tracks: [film] }).tracks[0].id,
    film.id,
  );
});

test("built-in recordings follow the chosen group without creating an ambience loop", () => {
  const music = newAudioGroup("playlist");
  const cues = newAudioGroup("cues");
  const original = { ...scene, audioGroups: [music, cues] };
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

test("linking a sound preserves the playlist and the independent manual repeat", () => {
  const [music, , cues] = scene.audioGroups;
  const original = {
    ...scene,
    tracks: [
      { ...song, groupId: music.id },
      { ...effect, groupId: cues.id, repeatUntilStopped: true },
    ],
  };
  const take = { clip: { id: "rain", name: "Rain" }, cut: { id: "shower" } };
  const { id, patch } = addCueTrack(original, take);
  const mix = { ...original, ...patch };
  assert.equal(mix.audioGroups, original.audioGroups);
  assert.deepEqual(mix.tracks.slice(0, 2), original.tracks);
  assert.ok(auditionMix(mix, effect.id).tracks[0].loop);
  assert.equal(trackStart(mix, mix.tracks[2]), "manual");
  assert.equal(auditionMix(mix, id).tracks[0].loop, false);
});

test("manual repeat and Together loops are independent through moves, undo and copies", () => {
  const [music, weather, cues] = scene.audioGroups;
  const once = { ...song, groupId: cues.id, loop: true };
  const original = { ...scene, tracks: [once] };
  const repeating = {
    ...once,
    loop: false,
    repeatUntilStopped: true,
    loopStartMs: 80,
    loopEndMs: 320,
  };
  const draft = edit(openDraft(original), { tracks: [repeating] });
  const mix = draft.scene;
  assert.equal(
    sameMix(mix, {
      ...mix,
      tracks: [{ ...repeating, repeatUntilStopped: false }],
    }),
    false,
  );
  assert.equal(auditionMix(original, once.id).tracks[0].loop, false);
  assert.equal(auditionMix(mix).tracks.length, 0);
  const [heard] = auditionMix(mix, once.id).tracks;
  assert.deepEqual(
    [heard.loop, heard.loopStartMs, heard.loopEndMs],
    [true, 80, 320],
  );
  const clone = duplicate(mix, 1);
  assert.equal(clone.tracks[0].repeatUntilStopped, true);
  assert.equal(clone.tracks[0].groupId, clone.audioGroups[2].id);
  for (const group of [music, weather]) {
    const moved = edit(draft, moveToGroup(mix, once.id, group.id));
    assert.ok(!moved.scene.tracks[0].repeatUntilStopped);
    assert.equal(auditionMix(moved.scene).tracks[0].loop, false);
    assert.equal(undo(moved).scene, mix);
  }
  const together = {
    ...original,
    ...moveToGroup(original, once.id, weather.id),
  };
  assert.equal(auditionMix(together).tracks[0].loop, true);
  assert.equal(undo(draft).scene, original);
});

test("the first recording in an empty mix creates its group and track in one edit", () => {
  const blank = { ...scene, audioGroups: [] };
  const created = edit(openDraft(blank), addToGroup(blank, song, undefined));
  assert.equal(created.scene.audioGroups.length, 1);
  assert.equal(
    created.scene.tracks[0].groupId,
    created.scene.audioGroups[0].id,
  );
  assert.equal(undo(created).scene, blank);
});

test("a playlist jump follows the group clock and requires the same queue on each speaker", () => {
  const queue = {
    ...scene.audioGroups[0],
    positionMs: 2100,
    playlistDurationMs: 2000,
    repeat: true,
  };
  const first = {
    ...song,
    groupId: queue.id,
    playlistStartMs: 0,
    durationMs: 1000,
  };
  const next = { ...first, id: "second", playlistStartMs: 1000 };
  const a = {
    audioGroups: [queue],
    tracks: [next, video, first],
    positionMs: 1500,
  };
  const b = { ...a, audioGroups: [{ ...queue, positionMs: 110 }] };
  const commands = [];
  const picker = (other) =>
    playlistQueue([a, other], (cmd) => commands.push(cmd), queue);
  const playing = picker(b);
  assert.equal(playing.current, first.id);
  assert.equal(playing.next, next);
  playing.jump(playing.next);
  assert.deepEqual(commands, [
    { op: "groupSeek", trackId: queue.id, value: 1000 },
  ]);
  assert.equal(picker({ ...b, tracks: [video, first] }).mixed, true);
  assert.equal(
    picker({ ...b, audioGroups: [{ ...queue, positionMs: 1300 }] }).mixed,
    true,
  );
  assert.equal(picker({ ...b, audioGroups: [] }), undefined);
  assert.equal(
    picker({ ...b, audioGroups: [{ ...queue, mode: "together" }] }),
    undefined,
  );
});

test("Stop stays available on a paused manual repeat and belongs to its routed group", () => {
  const [, bed, cues] = scene.audioGroups;
  const manual = {
    ...song,
    hasAudio: true,
    groupId: cues.id,
    manual: true,
    cueActive: false,
  };
  const automatic = {
    ...effect,
    hasAudio: true,
    groupId: bed.id,
    manual: false,
  };
  const a = {
    audioGroups: [bed, cues],
    hasAudio: true,
    tracks: [manual, automatic],
    paused: true,
  };
  const b = { ...a, tracks: [{ ...manual, cueActive: true }, automatic] };
  const live = mixState([a, b]);
  assert.deepEqual(live.cues, [manual]);
  assert.equal(live.channels.length, 2);
  assert.deepEqual(mixState([a, { ...b, hasAudio: undefined }]).channels, []);
  assert.deepEqual(
    mixState([a, { ...b, tracks: [{ ...manual, hasAudio: undefined }] }])
      .channels,
    [],
  );
  assert.equal(live.cueDisabled(manual.kind), true);
  assert.equal(cueActive([a, b], manual), true);
  assert.equal(cueActive([a], manual), false);
  const moved = {
    audioGroups: [bed],
    hasAudio: true,
    tracks: [{ ...manual, groupId: bed.id, cueActive: true }],
  };
  assert.equal(cueActive([a, moved], manual), false);
  assert.deepEqual(mixState([a, moved]).cues, []);
  assert.deepEqual(
    sharedGroups([a, moved]).map(({ group }) => group.id),
    [bed.id],
  );
});
