import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";
import videoCases from "./video-profiles.json" with { type: "json" };

const {
  newScene,
  duplicate,
  edit,
  openDraft,
  undo,
  redo,
  references,
  pagedSource,
  previewRevision,
  sameLayout,
  samePicture,
  newItem,
  sameMix,
  hasSceneOutput,
  visibleVideos,
} = await loadModule("/src/features/scenes/model.ts");
const {
  newTrack,
  trackCut,
  replaceTake,
  appendTrack,
  activePlaylist,
  playlistTracks,
  movePlaylistTrack,
  availableTakes,
  mixDefaults,
  cutLabel,
} = await loadModule("/src/features/scenes/media-model.ts");
const { auditionScene, singleScreenRoute, quickShowRoute, playbackOptions } =
  await loadModule("/src/features/scenes/playback-routing.ts");
const { channelLabel, groupedChannelLabel } = await loadModule(
  "/src/features/scenes/channel-label.ts",
);

const cut = {
  id: "cut",
  startMs: 100,
  endMs: 4100,
  revision: "digest",
  audioTrack: 0,
  video: true,
  approved: true,
  status: "ready",
  size: 4000,
};
const clip = {
  id: "original",
  name: "Ocean",
  cuts: [cut],
  revision: "file",
  status: "ready",
};
const library = { media: [], scenes: [], clips: [clip] };
const saved = {
  ...newScene(),
  id: "inn",
  revision: "v1",
  items: [{ ...newItem("text"), text: "Hello" }],
};
const music = newTrack({ clip, cut }, "music");
const movie = newTrack({ clip, cut }, "video", true);
const mixed = { ...saved, tracks: [music, movie], version: 3 };

test("quick Show keeps picture-only TVs silent and checks each receiving speaker", () => {
  const silent = { target: 2 };
  const speaker = {
    target: 1,
    playback: { id: "live" },
    mediaCapabilities: { audio: true },
  };
  const other = { ...speaker, target: 3 };
  const scene = { ...saved, tracks: [music] };
  assert.deepEqual(quickShowRoute(scene, [silent, speaker], library), {
    poster: false,
    audioTarget: 1,
    tracks: {},
  });
  assert.deepEqual(quickShowRoute(scene, [speaker, silent, other], library), {
    poster: false,
    audioTarget: 0,
    tracks: { [music.id]: [1, 3] },
  });
  assert.equal(
    quickShowRoute(
      scene,
      [speaker, { ...silent, playback: speaker.playback }],
      library,
    ),
    undefined,
  );
  assert.equal(quickShowRoute(mixed, [speaker, silent], library), undefined);
});

test("Now playing keeps duplicate video layer numbers even for one visible copy", () => {
  const hidden = { ...movie, video: { ...movie.video, hidden: true } };
  const second = { ...movie, id: "second" };
  const third = { ...movie, id: "third" };
  const scene = { tracks: [hidden, music, second, third] };
  const two = { ...second, videoNumber: 2 };
  const three = { ...third, videoNumber: 3 };
  const mix = { tracks: [two, three] };
  assert.equal(channelLabel(scene, second), `Video 2 · ${movie.name}`);
  assert.equal(channelLabel(mix, two), channelLabel(scene, second));
  assert.equal(channelLabel(mix, three), channelLabel(scene, third));
  assert.equal(
    channelLabel({ tracks: [three] }, three),
    channelLabel(scene, third),
  );
  assert.equal(channelLabel({ tracks: [movie] }, movie), movie.name);
});

test("routing and defaults identify the same clip in different groups", () => {
  const audioGroups = [
    { id: "inn", name: "At the inn" },
    { id: "road", name: "On the road" },
  ];
  for (const group of audioGroups) {
    const track = { ...music, groupId: group.id };
    assert.equal(
      groupedChannelLabel({ audioGroups }, track),
      group.name + " · " + music.name,
    );
  }
  assert.equal(groupedChannelLabel({ audioGroups }, movie), movie.name);
});

test("playlist order keeps manual cues and video layers independent and undoable", () => {
  const ambience = { ...newTrack({ clip, cut }, "ambience"), muted: true };
  const manual = { ...newTrack({ clip, cut }, "dialogue"), manual: true };
  const effect = { ...newTrack({ clip, cut }, "effect"), manual: false };
  const scene = { ...mixed, tracks: [music, manual, movie, effect, ambience] };
  assert.deepEqual(activePlaylist(scene), []);
  assert.deepEqual(playlistTracks(scene), [music, ambience]);
  assert.ok(sameMix(scene, { ...scene, audioMode: "together" }));
  const list = edit(openDraft(scene), { audioMode: "playlist" });
  assert.ok(!sameLayout(scene, list.scene));
  assert.ok(samePicture(scene, list.scene));
  assert.notEqual(
    previewRevision(scene, library),
    previewRevision(list.scene, library),
  );
  const second = edit(list, movePlaylistTrack(list.scene, ambience.id, -1));
  assert.deepEqual(second.scene.tracks, [
    ambience,
    manual,
    movie,
    effect,
    music,
  ]);
  assert.ok(music.loop && ambience.loop);
  assert.deepEqual(movePlaylistTrack(second.scene, movie.id, 1), {});
  assert.deepEqual(movePlaylistTrack(second.scene, music.id, 1), {});
  assert.deepEqual(activePlaylist(undo(second).scene), [music, ambience]);
  assert.equal(duplicate(second.scene, 4).audioMode, "playlist");
  assert.equal(undo(list).scene, scene);
});

test("routed auditions retain silent playlist slots without changing the draft", () => {
  const gap = { ...newTrack({ clip, cut }, "ambience"), delayMs: 800 };
  const last = newTrack({ clip, cut }, "dialogue");
  const scene = { ...saved, tracks: [music, gap, last] };
  const route = {
    audioTarget: 0,
    poster: false,
    tracks: { [music.id]: [1], [gap.id]: [], [last.id]: [2] },
  };
  for (const audioMode of ["playlist", "repeatPlaylist"]) {
    const draft = { ...scene, audioMode };
    assert.deepEqual(activePlaylist(auditionScene(draft, route)), [
      music,
      { ...gap, muted: true },
      last,
    ]);
    const silent = {
      ...route,
      tracks: { [music.id]: [], [gap.id]: [], [last.id]: [] },
    };
    assert.deepEqual(auditionScene(draft, silent).tracks, []);
    assert.deepEqual(
      auditionScene(draft, { ...silent, audioTarget: 1 }).tracks,
      scene.tracks,
    );
  }
  assert.equal(gap.muted, false);
  assert.deepEqual(auditionScene(scene, route).tracks, [music, last]);
});

test("repeat only needs playlist capability on screens receiving a playlist entry", () => {
  const legacy = { target: 1, mediaCapabilities: { audio: true, video: true } };
  const current = {
    target: 2,
    mediaCapabilities: { audio: true, video: true, audioPlaylist: true },
  };
  const once = { ...mixed, audioMode: "playlist" };
  const repeat = { ...mixed, audioMode: "repeatPlaylist" };
  assert.ok(!sameMix(once, repeat));
  assert.ok(singleScreenRoute(once, legacy));
  assert.equal(singleScreenRoute(repeat, legacy), undefined);
  assert.ok(singleScreenRoute(repeat, current));
  const route = { poster: false, audioTarget: 0, tracks: { [music.id]: [2] } };
  assert.deepEqual(
    playbackOptions(repeat, [legacy, current], route).unavailable,
    [],
  );
  assert.equal(
    playbackOptions(repeat, [legacy, current], { ...route, tracks: {} })
      .unavailable.length,
    1,
  );
});

test("group routes keep gaps only in heard queues and leave video-only screens compatible", () => {
  const intro = { ...music, id: "intro", groupId: "theme", delayMs: 300 };
  const song = { ...music, id: "song", groupId: "theme" };
  const unused = { ...music, id: "unused", groupId: "other" };
  const movieAudio = { ...movie, video: { ...movie.video, audio: true } };
  const scene = {
    ...mixed,
    audioGroups: [
      { id: "theme", mode: "playlist", repeat: true },
      { id: "other", mode: "playlist" },
    ],
    tracks: [intro, unused, song, movieAudio],
  };
  const legacy = {
    target: 1,
    mediaCapabilities: { audio: true, video: true, audioPlaylist: true },
  };
  const current = {
    target: 2,
    mediaCapabilities: { audio: true, video: true, audioGroups: true },
  };
  const route = {
    audioTarget: 0,
    poster: false,
    tracks: { intro: [], unused: [], song: [2] },
  };
  assert.deepEqual(auditionScene(scene, route).tracks, [
    { ...intro, muted: true },
    song,
    movieAudio,
  ]);
  assert.equal(intro.muted, false);
  assert.deepEqual(
    playbackOptions(scene, [legacy, current], route).unavailable,
    [],
  );
  assert.ok(singleScreenRoute(scene, current));
  assert.equal(singleScreenRoute(scene, legacy), undefined);
  const allToLegacy = { ...route, audioTarget: 1 };
  assert.match(
    playbackOptions(scene, [legacy, current], allToLegacy).unavailable[0],
    /Screen 1.*audio groups/,
  );
  assert.deepEqual(auditionScene(scene, allToLegacy).tracks, scene.tracks);
});

test("whole-video copies describe the streams actually copied or converted", () => {
  const label = (changes) =>
    cutLabel({ ...cut, startMs: 0, ...changes }, cut.endMs);
  assert.match(label({}), /Converted video and audio$/);
  assert.match(
    label({ remuxedVideo: true, remuxedAudio: true }),
    /Copied video and audio$/,
  );
  assert.match(
    label({ remuxedVideo: true }),
    /Copied video · converted audio$/,
  );
  assert.match(
    label({ remuxedAudio: true }),
    /Converted video · copied audio$/,
  );
  assert.match(
    label({ audioTrack: null, remuxedVideo: true }),
    /silent · Copied video$/,
  );
  assert.match(label({ audioTrack: null }), /silent · Converted video$/);
  assert.doesNotMatch(cutLabel(cut, cut.endMs), /Copied|Converted/);
});

test("each screen must advertise the exact AVC profile for direct and grouped playback", () => {
  const media = (videoCodec) => ({
    ...library,
    clips: [{ ...clip, cuts: [{ ...cut, videoCodec }] }],
  });
  const screens = videoCases
    .filter(([, flag]) => flag)
    .map(([, flag], idx) => ({
      target: idx + 1,
      mediaCapabilities: { audio: true, video: false, [flag]: true },
    }));
  const route = { poster: false, audioTarget: 0, tracks: {} };
  for (const [codec, flag] of videoCases) {
    for (const screen of screens) {
      const direct = singleScreenRoute(mixed, screen, undefined, media(codec));
      assert.deepEqual(
        direct,
        flag && screen.mediaCapabilities[flag] ? route : undefined,
        codec,
      );
    }
    assert.equal(
      playbackOptions(mixed, screens, route, media(codec)).unavailable.length,
      screens.length - (flag ? 1 : 0),
    );
    assert.deepEqual(
      playbackOptions(mixed, screens, { ...route, poster: true }, media(codec))
        .unavailable,
      [],
    );
    if (!flag) continue;
    const reduced = {
      target: 1,
      mediaCapabilities: { audio: true, [flag]: true, reducedMotion: true },
    };
    assert.equal(
      singleScreenRoute(mixed, reduced, undefined, media(codec)),
      undefined,
    );
  }
});

test("direct screen preview needs compatible playback and respects excluded tracks", () => {
  const caps = { audio: true, video: true, reducedMotion: false };
  const screen = { target: 1, mediaCapabilities: caps };
  const defaults = { audioTarget: 0, tracks: {}, poster: false };
  assert.deepEqual(singleScreenRoute(mixed, screen), defaults);
  const still = { ...defaults, poster: true };
  assert.deepEqual(singleScreenRoute(mixed, screen, still), still);
  assert.deepEqual(
    singleScreenRoute({ ...mixed, tracks: [movie] }, { target: 1 }, still),
    still,
  );
  for (const change of [
    { video: false },
    { audio: false },
    { reducedMotion: true },
  ]) {
    assert.equal(
      singleScreenRoute(mixed, {
        ...screen,
        mediaCapabilities: { ...caps, ...change },
      }),
      undefined,
    );
  }
  assert.equal(singleScreenRoute(mixed, { target: 1 }), undefined);
  assert.equal(
    singleScreenRoute(mixed, screen, {
      ...defaults,
      tracks: { [music.id]: [] },
    }),
    undefined,
  );
  assert.deepEqual(
    singleScreenRoute(mixed, screen, { ...defaults, tracks: { old: [] } }),
    defaults,
  );
});

test("adding or adjusting audio is a reversible private edit, independent of pictures", () => {
  const start = openDraft(saved);
  const first = edit(start, { tracks: [music] });
  assert.equal(first.scene.version, 3);
  assert.ok(samePicture(saved, first.scene));
  assert.ok(!sameLayout(saved, first.scene));
  assert.equal(undo(first).scene, saved);
  assert.equal(redo(undo(first)).scene, first.scene);
  assert.equal(edit(first, { name: "other" }).scene.version, 3);
  assert.equal(edit(first, { tracks: [] }).scene.version, 3);
  assert.equal(pagedSource(first.scene, {}), undefined);
  const copy = duplicate(mixed, 5);
  assert.notEqual(copy.tracks[0].id, music.id);
  assert.notEqual(copy.tracks[1].id, movie.id);
  assert.equal(copy.tracks[0].cutId, cut.id);
  assert.ok(references(copy, clip.id));
  assert.ok(references(mixed, clip.id));
  assert.ok(!references(saved, clip.id));
  for (const patch of [
    { level: 0.4 },
    { pan: 1 },
    { delayMs: 500 },
    { manual: true },
    { fadeInMs: 200 },
    { loop: false },
    { cutId: "other" },
    { muted: true },
    { name: "chant" },
  ]) {
    const next = { ...mixed, tracks: [{ ...music, ...patch }, movie] };
    assert.ok(!sameLayout(mixed, next));
    assert.ok(samePicture(mixed, next));
    assert.notEqual(
      previewRevision(mixed, library),
      previewRevision(next, library),
    );
  }
  assert.ok(!sameMix(mixed, { ...mixed, master: 0.2 }));
  assert.ok(!sameMix(mixed, { ...mixed, crossfadeMs: 3000 }));
  const wire = {
    ...mixed,
    tracks: [
      { ...music, video: null, loopStartMs: null, overlap: false },
      movie,
    ],
  };
  assert.ok(sameLayout(mixed, wire));
});

test("video geometry, visibility and replacement update the scene without adding a visual layer", () => {
  const scene = { ...mixed, items: [] };
  assert.equal(scene.tracks[1].video.audio, false);
  assert.ok(hasSceneOutput(scene));
  for (const patch of [
    { hidden: true },
    { rect: [0.1, 0.1, 0.2, 0.3] },
    { fit: "contain" },
    { posterMs: 541 },
  ]) {
    const next = {
      ...scene,
      tracks: [music, { ...movie, video: { ...movie.video, ...patch } }],
    };
    assert.ok(!sameLayout(scene, next));
    assert.ok(!samePicture(scene, next));
  }
  const next = replaceTake(
    {
      ...movie,
      video: { ...movie.video, posterMs: 450, audio: true },
      loopEndMs: 1000,
    },
    { clip, cut: { ...cut, id: "two", audioTrack: null } },
  );
  assert.equal(next.id, movie.id);
  assert.equal(next.video.audio, false);
  assert.equal(next.video.posterMs, 0);
  assert.equal(next.loopEndMs, null);
  assert.ok(
    !hasSceneOutput({
      ...scene,
      tracks: [{ ...movie, video: { ...movie.video, hidden: true } }],
    }),
  );
});

test("every visible video participates in placement, redraw and playback routing", () => {
  const second = newTrack(
    { clip, cut: { ...cut, id: "other" } },
    "video",
    true,
  );
  const scene = { ...mixed, ...appendTrack(mixed, second) };
  const [base, inset] = visibleVideos(scene);
  assert.equal(base, movie);
  assert.equal(inset.video.audio, false);
  assert.deepEqual(inset.video.rect, [0.57, 0.03, 0.4, 0.4]);
  assert.deepEqual(second.video.rect, [0, 0, 1, 1]);
  assert.ok(!samePicture(mixed, scene));
  assert.ok(!samePicture(scene, { ...scene, tracks: [music, inset, base] }));
  assert.ok(
    !samePicture(scene, {
      ...scene,
      tracks: [music, base, { ...inset, cutId: "changed" }],
    }),
  );
  const hidden = {
    ...scene,
    tracks: [
      music,
      base,
      { ...inset, video: { ...inset.video, hidden: true } },
    ],
  };
  assert.ok(samePicture(mixed, hidden));
  const legacy = { target: 1, mediaCapabilities: { audio: true, video: true } };
  const modern = {
    ...legacy,
    mediaCapabilities: { ...legacy.mediaCapabilities, multiVideo: true },
  };
  const still = { audioTarget: 0, tracks: {}, poster: true };
  assert.equal(singleScreenRoute(scene, legacy), undefined);
  assert.ok(singleScreenRoute(hidden, legacy));
  assert.ok(singleScreenRoute(scene, modern));
  assert.equal(
    singleScreenRoute(scene, modern, undefined, { media: [], scenes: [] }),
    undefined,
  );
  const combined = {
    ...library,
    clips: [
      {
        ...clip,
        cuts: [cut, { ...cut, id: "other", videoCodec: "avc1.640028" }],
      },
    ],
  };
  assert.equal(
    singleScreenRoute(scene, modern, undefined, combined),
    undefined,
  );
  assert.ok(
    singleScreenRoute(
      scene,
      {
        ...modern,
        mediaCapabilities: { ...modern.mediaCapabilities, avcHigh40: true },
      },
      undefined,
      combined,
    ),
  );
  assert.deepEqual(singleScreenRoute(scene, legacy, still), still);
  assert.equal(
    playbackOptions(scene, [modern, legacy], { ...still, poster: false })
      .unavailable.length,
    1,
  );
  assert.deepEqual(playbackOptions(scene, [legacy], still).tracks, [music]);
});

test("approval and file changes invalidate only the reviewed copies", () => {
  const rev = previewRevision(mixed, library);
  assert.equal(trackCut(music, library), cut);
  for (const patch of [
    { approved: false },
    { status: "missing" },
    { status: "changed" },
  ]) {
    const changed = {
      ...library,
      clips: [{ ...clip, cuts: [{ ...cut, ...patch }] }],
    };
    assert.notEqual(previewRevision(mixed, changed), rev);
    assert.equal(trackCut(music, changed), undefined);
    assert.equal(availableTakes(changed, true).length, 0);
  }
  const other = {
    ...library,
    clips: [{ ...clip, cuts: [cut, { ...cut, id: "x" }] }],
  };
  assert.equal(previewRevision(mixed, other), rev);
  const silent = {
    ...library,
    clips: [{ ...clip, cuts: [{ ...cut, audioTrack: null }] }],
  };
  assert.equal(availableTakes(silent, false).length, 0);
  assert.equal(availableTakes(silent, true).length, 1);
});

test("mix defaults check scene, base revision, exact tracks and selected authored fields", () => {
  const live = {
    sceneId: mixed.id,
    revision: mixed.revision,
    master: 0.3,
    tracks: mixed.tracks.map((t) => ({
      ...t,
      pan: -0.5,
      muted: true,
      level: 0.4,
      solo: true,
      position: 9232,
    })),
  };
  assert.equal(
    mixDefaults({ ...mixed, id: "cellar" }, mixed, live, [music.id]),
    undefined,
  );
  const silent = {
    ...live,
    tracks: live.tracks.map((t) => ({ ...t, hasAudio: !t.video })),
  };
  assert.equal(mixDefaults(mixed, mixed, silent, [movie.id]), undefined);
  assert.ok(mixDefaults(mixed, mixed, silent, [music.id]));
  assert.equal(
    mixDefaults(mixed, { ...mixed, revision: "new" }, live, [music.id]),
    undefined,
  );
  assert.equal(
    mixDefaults(mixed, mixed, { ...live, revision: "new" }, [music.id]),
    undefined,
  );
  assert.equal(
    mixDefaults({ ...mixed, tracks: [movie] }, mixed, live, [music.id]),
    undefined,
  );
  assert.equal(
    mixDefaults(
      { ...mixed, tracks: [movie, { ...music, cutId: "new" }] },
      mixed,
      live,
      [music.id],
    ),
    undefined,
  );
  const patch = mixDefaults(mixed, mixed, live, [music.id]);
  const locked = { ...movie, video: { ...movie.video, locked: true } };
  const draft = { ...mixed, tracks: [music, locked] };
  assert.equal(
    mixDefaults(draft, mixed, live, [music.id, movie.id]),
    undefined,
  );
  assert.equal(mixDefaults(draft, mixed, live, [music.id]).tracks[1], locked);
  const routed = { ...live, tracks: [live.tracks[0]] };
  assert.deepEqual(mixDefaults(mixed, mixed, routed, [music.id]), patch);
  assert.equal(mixDefaults(mixed, mixed, routed, [movie.id]), undefined);
  assert.equal(
    mixDefaults({ ...mixed, tracks: [music] }, mixed, routed, [music.id]),
    undefined,
  );
  assert.equal(patch.master, undefined);
  assert.equal(patch.tracks[1], movie);
  assert.deepEqual(patch.tracks[0], {
    ...music,
    level: 0.4,
    pan: -0.5,
    muted: true,
  });
  assert.equal(undo(edit(openDraft(mixed), patch)).scene, mixed);
});

test("saving group levels checks membership and copies only the selected live controls", () => {
  const score = {
    id: "score",
    name: "Music",
    mode: "playlist",
    repeat: true,
    level: 0.6,
  };
  const cues = { id: "cues", name: "Effects", mode: "cues" };
  const song = { ...music, groupId: score.id };
  const cue = { ...newTrack({ clip, cut }, "effect"), groupId: cues.id };
  const locked = { ...movie, video: { ...movie.video, locked: true } };
  const scene = {
    ...mixed,
    version: 4,
    audioGroups: [score, cues],
    tracks: [song, cue, locked],
  };
  const group = { ...score, level: 0.25, paused: true, positionMs: 10 };
  const track = { ...song, level: 0.15, solo: true };
  const live = {
    sceneId: scene.id,
    revision: scene.revision,
    master: 0.5,
    audioGroups: [group],
    tracks: [track, locked],
  };
  const apply = (channels, patch = {}, draft = scene) =>
    mixDefaults(draft, scene, { ...live, ...patch }, channels);
  const patch = apply([score.id]);
  assert.deepEqual(patch.audioGroups, [{ ...score, level: 0.25 }, cues]);
  assert.equal(patch.tracks[0], song);
  assert.equal(patch.master, undefined);
  assert.equal(apply([song.id]).audioGroups, undefined);
  const both = apply([song.id, score.id, "master"]);
  assert.equal(both.master, 0.5);
  assert.deepEqual(both.audioGroups, patch.audioGroups);
  assert.deepEqual(both.tracks[0], { ...song, level: 0.15 });
  assert.equal(undo(edit(openDraft(scene), both)).scene, scene);
  assert.equal(apply([score.id, locked.id]), undefined);
  assert.equal(apply([cues.id]), undefined, "unrouted group");
  assert.equal(apply([score.id], { audioGroups: [] }), undefined);
  assert.equal(
    apply([score.id], { audioGroups: [{ ...group, mode: "together" }] }),
    undefined,
  );
  assert.equal(
    apply([score.id], { audioGroups: [{ ...group, level: 1.1 }] }),
    undefined,
  );
  assert.equal(
    apply([score.id], { tracks: [{ ...track, hasAudio: false }] }),
    undefined,
  );
  assert.equal(
    apply([score.id], { tracks: [{ ...track, groupId: cues.id }] }),
    undefined,
  );
  const moved = {
    ...scene,
    tracks: [song, { ...cue, groupId: score.id }, locked],
  };
  assert.equal(
    apply([score.id], {}, moved),
    undefined,
    "membership changed in another destination",
  );
});
