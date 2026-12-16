import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const [
  { cueList },
  { useSceneQueueStore, cuePlace, recordShownCue, shownPosition },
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
function fixture() {
  useSceneQueueStore.setState(useSceneQueueStore.getInitialState());
  const status = {
    epoch: "host",
    screens: [1, 2].map((target) => ({
      phase: "connected",
      target,
      pairingRevision: 1,
      playback: { id: "music" },
    })),
  };
  const position = (targets, list = queue) =>
    shownPosition(
      list,
      useSceneQueueStore.getState().shown,
      status,
      targets,
      "road",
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
  delete screen.pendingPlayback;
  assert.equal(position([1]), 0);
});

test("a silent TV follows the same repeated cue as the TV playing the soundtrack", () => {
  const { status, position } = fixture();
  const [speaker, silent] = status.screens;
  for (const screen of status.screens)
    screen.pendingPlayback = { id: "return", sceneId: "road" };
  recordShownCue(queue[2], [1, 2], status);
  assert.equal(position([1, 2]), 0, "The pending scene has not taken over yet");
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
