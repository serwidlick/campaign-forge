import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const [
  { cueList, cuePlace, cueUnchanged },
  { useSceneQueueStore, recordShownCue, shownPosition },
  { useCampaignStore },
] = await loadModule([
  "/src/features/scenes/cue-list.ts",
  "/src/stores/scene-queue-store.ts",
  "/src/stores/campaign-store.ts",
]);

const scenes = [{ id: "road" }, { id: "ferry" }];
const queue = cueList(scenes, {
  id: "crossing",
  data: {
    cues: [
      { id: "there", sceneId: "road" },
      { id: "stop", sceneId: "ferry" },
      { id: "back", sceneId: "road" },
    ],
  },
});

test("the editor shortcut follows a moved occurrence but never a changed version", () => {
  const entry = queue[2];
  assert.equal(cueUnchanged([entry, queue[0]], entry), true);
  for (const change of [
    { playlistId: "another" },
    { playlistRevision: "new" },
    { cue: queue[0].cue },
    { cue: { ...entry.cue, sceneId: "ferry" } },
    { scene: { ...entry.scene, revision: "new" } },
    { missing: "Missing beat" },
  ])
    assert.equal(cueUnchanged([{ ...entry, ...change }], entry), false);
});

test("hundreds of repeated cues resolve the session once per library projection", () => {
  let reads = 0;
  const beats = [{ id: "gate", title: "At the gate" }];
  const session = {
    type: "session",
    id: "town",
    get beats() {
      reads++;
      return beats;
    },
  };
  const playlist = {
    id: "route",
    data: {
      cues: Array.from({ length: 500 }, (_, n) => ({
        id: String(n),
        sceneId: "road",
        sessionId: "town",
        beatId: "gate",
      })),
    },
  };
  const rows = cueList(scenes, playlist, [session]);
  assert.ok(rows.every((row) => row.beat === "At the gate"));
  assert.ok(reads <= 2);
  beats.push({ id: "gate", title: "Duplicate" });
  assert.ok(
    cueList(scenes, playlist, [session]).every(
      (row) => row.missing === "Missing beat",
    ),
  );
});

function fixture() {
  useSceneQueueStore.setState(useSceneQueueStore.getInitialState());
  const status = {
    epoch: "host",
    screens: [1, 2].map((target) => ({
      phase: "connected",
      target,
      pairingRevision: 1,
      mediaShow: "music",
      playback: { id: "music" },
    })),
  };
  const position = (targets, list = queue, pendingId) =>
    shownPosition(
      list,
      useSceneQueueStore.getState().shown,
      status,
      targets,
      "road",
      pendingId,
    );
  return { status, position };
}

test("only the current playback moves a repeated cue, including during failed buffering", () => {
  const { status, position } = fixture();
  const screen = status.screens[0];
  recordShownCue(queue[2], [1], status);
  assert.equal(position([1]), 2);
  assert.equal(position([2]), 0);
  screen.pendingPlayback = { id: "next" };
  recordShownCue(queue[0], [1], status);
  assert.equal(position([1]), 2);
  delete screen.pendingPlayback;
  assert.equal(
    position([1]),
    2,
    "Failed media never displaced the original cue",
  );
  screen.pendingPlayback = { id: "retry" };
  recordShownCue(queue[0], [1], status);
  screen.playback = screen.pendingPlayback;
  screen.mediaShow = screen.pendingPlayback.id;
  delete screen.pendingPlayback;
  assert.equal(position([1]), 0);
});

test("an unconfirmed playback channel cannot move the queue on its own", () => {
  const { status, position } = fixture();
  delete status.screens[0].mediaShow;
  recordShownCue(queue[2], [1], status);
  assert.equal(position([1]), 0);
  assert.equal(useSceneQueueStore.getState().shown[1], undefined);
});

test("a silent TV follows the same repeated cue as the TV playing the soundtrack", () => {
  const { status, position } = fixture();
  const [speaker, silent] = status.screens;
  for (const screen of status.screens)
    screen.pendingPlayback = { id: "return", sceneId: "road" };
  recordShownCue(queue[2], [1, 2], status);
  assert.equal(position([1, 2]), 0, "The pending scene has not taken over yet");
  assert.equal(
    position([1, 2], queue, "return"),
    2,
    "Next and Previous immediately use the requested occurrence",
  );
  assert.equal(
    position([1, 2], queue, "other"),
    0,
    "Only its own proposal has this receipt",
  );
  for (const screen of status.screens) {
    delete screen.pendingPlayback;
    screen.mediaShow = "return";
  }
  speaker.playback = { id: "return" };
  delete silent.playback;
  assert.equal(position([1]), 2);
  assert.equal(position([2]), 2);
  assert.equal(position([1, 2]), 2);

  // A reply can already include the committed picture. A later Show of
  // the same scene must no longer inherit this silent recipient's place.
  recordShownCue(queue[2], [1, 2], status);
  assert.equal(position([1, 2]), 2);
  silent.mediaShow = "elsewhere";
  assert.equal(position([2]), 0);
  assert.equal(position([1, 2]), 0);
});

test("a still keeps its queue position across redraw and buffering but not a separate Show", () => {
  const { status, position } = fixture();
  const [left, right] = status.screens;
  for (const screen of status.screens) {
    delete screen.playback;
    delete screen.mediaShow;
    screen.presentationId = "both";
  }
  recordShownCue(queue[2], [1, 2], status);
  left.revision = 18;
  assert.equal(position([1, 2]), 2);
  left.pendingPlayback = { id: "next" };
  recordShownCue(queue[0], [1], status);
  assert.equal(position([1]), 2);
  delete left.pendingPlayback;
  assert.equal(position([1]), 2);
  right.presentationId = "separate";
  assert.equal(position([2]), 0);
  assert.equal(position([1, 2]), 0);
  assert.equal(position([1]), 2);
});

test("cue positions belong to the same playlist, host, pairing and playing group", () => {
  const { status, position } = fixture();
  recordShownCue(queue[2], [1, 2], status);
  assert.equal(position([1, 2]), 2);
  assert.equal(position([2, 1]), 2);
  assert.equal(
    position(
      [1],
      queue.map((entry) => ({ ...entry, playlistId: "elsewhere" })),
    ),
    0,
  );
  status.screens[0].pairingRevision++;
  assert.equal(position([1]), 0);
  assert.equal(position([2]), 2);
  assert.equal(position([1, 2]), 0);
  status.epoch = "new host";
  assert.equal(position([2]), 0);
  assert.equal(
    position([2], [{ ...queue[0], missing: "Missing beat" }, queue[2]]),
    1,
  );
});

test("changing campaign drops the private place, live positions, pending open and library", () => {
  const { status } = fixture();
  const place = cuePlace(queue[2]);
  useSceneQueueStore.setState({
    privateCue: place,
    active: "crossing",
    inQueue: true,
    editor: { scenes },
    request: place,
  });
  recordShownCue(queue[2], [1, 2], status);
  useCampaignStore.setState({ campaign: { id: "another-campaign" } });
  assert.deepEqual(
    useSceneQueueStore.getState(),
    useSceneQueueStore.getInitialState(),
  );
});
