import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const [
  { createScreenController },
  { presentationChoices, stillPlaying },
  { visualBlock, visualSound, sampleHostClock },
] = await loadModule([
  "/src/features/table/screen-controller.ts",
  "/src/features/table/now-playing-screens.ts",
  "/src/features/table/screen-visuals.ts",
]);

const bell = {
  id: "bell",
  name: "Wake the inn",
  text: "Private draft",
  trackId: "chime",
  kind: "edge",
  icon: "bell",
  color: "#eeccdd",
  durationMs: 2000,
};
function seat(target, presentationId = "show-A") {
  return {
    target,
    presentationId,
    pairingRevision: target * 3,
    revision: 11,
    display: "showing",
    phase: "connected",
    sceneId: "inn",
    title: "Inn",
    visualSeq: 3,
    visualCuesV1: true,
    visualCues: [{ ...bell, speaker: target === 1 }],
  };
}
function host(screens) {
  const sent = [];
  let nowMs = 300;
  const controller = createScreenController(
    async (cmd) => {
      if (cmd.action !== "status") sent.push(cmd);
      return {
        epoch: "table",
        nowMs: ++nowMs,
        screens,
        ...screens[(cmd.target ?? 1) - 1],
      };
    },
    async () => {
      throw Error("Visual actions must not flush an editor");
    },
  );
  return { controller, sent };
}

test("same still twice, silent TVs and a live pan use the confirmed picture audience", () => {
  const screens = [seat(1), seat(2), seat(3, "show-B")];
  const [joint, other] = presentationChoices(screens, "table");
  assert.deepEqual(joint.targets, [1, 2]);
  assert.deepEqual(other.targets, [3]);
  assert.equal(stillPlaying({ screens }, joint), true);
  const panned = [
    { ...screens[0], presentationId: "split" },
    ...screens.slice(1),
  ];
  assert.equal(stillPlaying({ screens: panned }, joint), false);
  assert.equal(presentationChoices(panned, "table").length, 3);
  assert.ok(
    !presentationChoices(panned, "table").some((s) => s.key === joint.key),
  );
  assert.notEqual(joint.key, presentationChoices(screens, "new table")[0].key);
  assert.equal(
    presentationChoices([{ ...seat(1), sceneId: "" }]).length,
    1,
    "An unsaved version can still have visual cues",
  );
});

test("a late response from a previous host cannot reset the current visual clock", async () => {
  const old = Promise.withResolvers();
  const clock = sampleHostClock(async (cmd) =>
    cmd.target === 1 ? old.promise : { epoch: "current", nowMs: 400 },
  );
  const delayed = clock.send({ action: "status", target: 1 });
  await clock.send({ action: "status", target: 2 });
  old.resolve({ epoch: "old", nowMs: 60000 });
  await delayed;
  assert.ok(clock.deadline("current") >= 3400);
  assert.throws(() => clock.deadline("old"), /fresh screen status/);
});

test("an older host must match both the media show and the silent scene", () => {
  const one = {
    target: 1,
    playback: { id: "one", sceneId: "inn", name: "Inn" },
  };
  const other = { target: 2, mediaShow: "one", sceneId: "elsewhere" };
  assert.deepEqual(presentationChoices([one, other])[0].targets, [1]);
  assert.deepEqual(
    presentationChoices([one, { ...other, sceneId: "inn" }])[0].targets,
    [1, 2],
  );
});

test("a subgroup stays pinned to the approved speakers and never changes the editor choice", async () => {
  const screens = [seat(1), seat(2), seat(3, "show-B")];
  const { controller, sent } = host(screens);
  await controller.poll();
  // First status uses the default destination. Use an explicit GM selection for this test.
  const status = { ...screens[2], epoch: "table", screens };
  controller.state.setState({ status, uncertain: false });
  const [picture] = presentationChoices(screens);
  await controller.visual("table", picture.picture, "one", { cueId: "bell" });
  const { acceptByMs, ...payload } = sent[0];
  assert.ok(acceptByMs >= 3300 && acceptByMs < 5300);
  assert.deepEqual(payload, {
    action: "triggerVisual",
    epoch: "table",
    presentationId: "show-A",
    requestId: "one",
    cueId: "bell",
    visualTargets: [
      { target: 1, revision: 11, pairingRevision: 3, seq: 3 },
      { target: 2, revision: 11, pairingRevision: 6, seq: 3 },
    ],
  });
  assert.equal(controller.state.getState().status.target, 3);
  assert.equal(visualSound(picture.picture, "bell"), undefined);
  assert.match(visualSound([screens[1]], "bell"), /No linked speaker/);
  await assert.rejects(
    controller.visual("table", [screens[1]], "two", { cueId: "bell" }),
    /No linked speaker/,
  );
  await controller.visual("table", [screens[1]], "three", {
    cueId: "bell",
    visualOnly: true,
  });
  assert.equal(sent[1].visualOnly, true);
  assert.equal(sent[1].visualTargets.length, 1);
  assert.equal(sent[1].visualTargets[0].target, 2);
});

test("a late trigger or clear cannot substitute a newer picture, pairing, sequence or table", async () => {
  const screens = [seat(1), seat(2), seat(3)];
  const { controller, sent } = host(screens);
  controller.state.setState({
    status: { ...screens[2], epoch: "table", screens },
  });
  await controller.poll();
  for (const patch of [
    { revision: 10 },
    { pairingRevision: 2 },
    { presentationId: "older" },
    { visualSeq: 2 },
  ]) {
    const stale = [{ ...screens[0], ...patch }];
    await assert.rejects(
      controller.visual("table", stale, "one", { cueId: "bell" }),
      /changed/,
    );
    await assert.rejects(controller.visual("table", stale, "two"), /changed/);
  }
  await assert.rejects(controller.visual("old", screens, "three"), /select/);
  assert.equal(sent.length, 0);
});

test("redrawing or incompatible TVs block a trigger but leave an exact clear available", async () => {
  const screens = [{ ...seat(1), visualBusy: true }, seat(2), seat(3)];
  assert.match(visualBlock(screens), /Screen 1/);
  assert.match(
    visualBlock([seat(1), { ...seat(2), visualCuesV1: false }]),
    /Screen 2/,
  );
  const { controller, sent } = host(screens);
  controller.state.setState({
    status: { ...screens[2], epoch: "table", screens },
  });
  await controller.poll();
  await assert.rejects(
    controller.visual("table", screens, "first", { cueId: "bell" }),
    /confirm/,
  );
  await controller.visual("table", screens, "second");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].action, "clearVisual");
});

test("a split picture scopes group audio even when all players retain the original program ID", async () => {
  const screens = [seat(1, "split"), seat(2), seat(3)].map((s) => ({
    ...s,
    playback: { id: "sameProgram", sceneId: "inn", seq: 1 },
  }));
  const [, rest] = presentationChoices(screens);
  const { controller, sent } = host(screens);
  controller.state.setState({
    status: { ...screens[2], epoch: "table", screens },
  });
  await controller.playback(
    controller.state.getState().status,
    screens[1],
    { op: "pause" },
    rest.group,
  );
  assert.equal(sent[0].presentationId, "show-A");
  assert.deepEqual(sent[0].playback.sequences, { 2: 1, 3: 1 });
  await controller.playback(controller.state.getState().status, screens[1], {
    op: "trigger",
    trackId: "chime",
  });
  assert.equal(sent[1].target, 2);
  assert.equal(
    sent[1].presentationId,
    "show-A",
    "A delayed single-speaker cue must also stay on this Show",
  );
});
