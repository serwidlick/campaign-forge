import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const [
  { createScreenController },
  { presentationChoices, stillPlaying },
  {
    visualBlock,
    visualBinding,
    visualIssue,
    visualGroupIssue,
    playingGroup,
    visualSound,
    sampleHostClock,
  },
  { addVisualRequest, visualRequest, visualProgress, visualWarning },
] = await loadModule([
  "/src/features/table/screen-controller.ts",
  "/src/features/table/now-playing-screens.ts",
  "/src/features/table/screen-visuals.ts",
  "/src/features/table/use-visual-delivery.ts",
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
    activeVisuals: [],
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

test("a mixed audience needs all displays updated and explains revoked artwork", () => {
  const modern = seat(1);
  const old = { ...seat(2), activeVisuals: undefined };
  const rain = { ...bell, id: "rain", kind: "rain" };
  modern.visualCues.push(rain);
  old.visualCues.push(rain);
  assert.match(visualIssue([modern, old], "bell"), /Screen 2/);
  assert.match(visualIssue([modern, old], "rain"), /Screen 2/);
  assert.equal(visualIssue([modern], "rain"), undefined);
  modern.visualCues.push({
    ...rain,
    id: "card",
    kind: "image",
    unavailableVisual: "Approve the picture.",
  });
  assert.match(visualIssue([modern], "card"), /Screen 1.*Approve the picture/);
});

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

test("weather and foreground changes use one sequence and target the selected displays", async () => {
  const screens = [weatherSeat(1), weatherSeat(2)];
  const { controller, sent } = host(screens);
  await controller.poll();
  const keep = (group, id = "rain") =>
    controller.visual("table", group, "start", {
      cueId: id,
      visualOnly: true,
      holdWeather: true,
    });
  const stop = (group) =>
    controller.visual("table", group, "stop", { stopWeather: true });
  await keep(screens);
  assert.equal(sent[0].holdWeather, true);
  assert.equal(sent[0].visualOnly, true);
  assert.deepEqual(
    sent[0].visualTargets.map(({ seq }) => seq),
    [3, 3],
  );
  await assert.rejects(
    keep(screens, "bell"),
    /Only weather effects can stay on/,
  );
  await assert.rejects(
    keep([screens[0], { ...screens[1], activeVisuals: undefined }]),
    /Screen 2/,
  );
  await assert.rejects(stop([{ ...screens[0], visualSeq: 2 }]), /changed/);
  await assert.rejects(keep([{ ...screens[0], visualSeq: 2 }]), /changed/);
  await assert.rejects(stop([{ ...screens[0], revision: 10 }]), /changed/);
  assert.equal(sent.length, 1);
  await stop([screens[1]]);
  assert.equal(sent[1].weather, true);
  assert.equal(sent[1].action, "clearVisual");
  assert.deepEqual(sent[1].visualTargets, [
    { target: 2, revision: 11, pairingRevision: 6, seq: 3, plays: [2, 3] },
  ]);
  await controller.visual("table", [screens[0]], "normal", { cueId: "bell" });
  assert.equal(sent[2].holdWeather, undefined);
  assert.equal(sent[2].visualTargets[0].seq, 3);
});

function weatherSeat(target) {
  const screen = seat(target);
  return {
    ...screen,
    activeVisuals: [
      { id: "rain", seq: 2, requestId: "start-rain", painted: true },
      {
        id: "fog",
        seq: 3,
        requestId: "start-fog",
        painted: true,
        remainingMs: 3000,
      },
    ],
    visualCues: [
      ...screen.visualCues,
      { ...bell, id: "rain", kind: "rain", trackId: undefined },
      { ...bell, id: "fog", kind: "mist", trackId: undefined, strength: 80 },
      { ...bell, id: "storm", kind: "thunder", speaker: target === 1 },
    ],
  };
}

function groupedSeat(target) {
  const screen = weatherSeat(target);
  return {
    ...screen,
    visualCueGroups: [
      { id: "arrival", name: "Private group", mode: "together" },
    ],
    visualCues: screen.visualCues.map((cue) => ({
      ...cue,
      groupId: "arrival",
      ...(cue.id === "storm" && { trackId: "thunder" }),
    })),
  };
}

test("Play all addresses a confirmed group with one command and one sequence", async () => {
  const screens = [groupedSeat(1), groupedSeat(2)];
  const { controller, sent } = host(screens);
  await controller.poll();
  const play = (targets, flags) =>
    controller.visual("table", targets, "start", {
      groupId: "arrival",
      ...flags,
    });
  await play(screens);
  assert.equal(sent.length, 1);
  const { acceptByMs, ...command } = sent[0];
  assert.ok(acceptByMs >= 3300);
  assert.deepEqual(command, {
    action: "triggerVisual",
    target: 0,
    epoch: "table",
    presentationId: "show-A",
    requestId: "start",
    groupId: "arrival",
    visualTargets: [
      { target: 1, revision: 11, pairingRevision: 3, seq: 3 },
      { target: 2, revision: 11, pairingRevision: 6, seq: 3 },
    ],
  });
  for (const patch of [
    { visualSeq: 2 },
    { revision: 10 },
    { pairingRevision: 9 },
    { presentationId: "old" },
  ]) {
    await assert.rejects(
      play([screens[0], { ...screens[1], ...patch }]),
      /changed/,
    );
  }
  for (const patch of [
    { activeVisuals: undefined },
    { visualCueGroups: [] },
    { visualCues: screens[1].visualCues.slice(1) },
    { visualCueGroups: [{ id: "arrival", mode: "individual" }] },
    { visualCues: screens[1].visualCues.toReversed() },
  ])
    await assert.rejects(
      play([screens[0], { ...screens[1], ...patch }]),
      /Screen 2/,
    );
  await assert.rejects(play([screens[1]]), /No linked speaker/);
  await play([screens[1]], { holdWeather: true, visualOnly: true });
  assert.equal(sent.length, 2);
  assert.equal(sent[1].holdWeather, true);
  assert.equal(sent[1].visualOnly, true);
});

test("groups accept repeated effects and repeated links to the same sound", () => {
  const screen = groupedSeat(1);
  for (const kind of [
    "title",
    "title",
    "waves",
    "rain",
    "rain",
    "atmosphere",
    "atmosphere",
  ]) {
    const id = kind + "-" + screen.visualCues.length;
    screen.visualCues.push({
      ...screen.visualCues[0],
      id,
      kind,
      trackId: undefined,
    });
    assert.equal(visualGroupIssue([screen], "arrival", true), undefined);
  }
  screen.visualCues.at(-1).trackId = "chime";
  assert.equal(visualGroupIssue([screen], "arrival", true), undefined);
  assert.equal(visualGroupIssue([screen], "arrival", false), undefined);
});

test("a group stop uses only TVs still running its members and never adopts a solo restart", async () => {
  const first = groupedSeat(1);
  const second = groupedSeat(2);
  first.activeVisuals[1].groupId = "arrival";
  const { controller, sent } = host([first, second]);
  await controller.poll();
  assert.equal(playingGroup(first, "arrival"), true);
  assert.equal(playingGroup(second, "arrival"), false);
  const stop = (targets) =>
    controller.visual("table", targets, "stop", { stopGroupId: "arrival" });
  await assert.rejects(stop([first, second]), /changed/);
  await assert.rejects(stop([{ ...first, visualSeq: 1 }]), /changed/);
  await assert.rejects(stop([{ ...first, activeVisuals: [] }]), /changed/);
  await stop([first]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].action, "clearVisual");
  assert.equal(sent[0].groupId, "arrival");
  assert.ok(!("cueId" in sent[0]));
  assert.ok(!("weather" in sent[0]));
  assert.deepEqual(sent[0].visualTargets, [
    { target: 1, revision: 11, pairingRevision: 3, seq: 3, plays: [3] },
  ]);
});

function started(screen, requestId = "all") {
  const activeVisuals = screen.visualCues.map(({ id, groupId }, i) => ({
    id,
    seq: screen.visualSeq + i + 1,
    groupId,
    requestId,
    painted: id !== "storm",
  }));
  return {
    ...screen,
    visualSeq: screen.visualSeq + activeVisuals.length,
    visualResult: { requestId, state: "pending" },
    activeVisuals,
  };
}

test("group delivery remembers each member's paint even after another start or expiry", () => {
  const screen = groupedSeat(1);
  const request = visualRequest("all", [screen], { groupId: "arrival" });
  assert.equal(visualProgress(request, [screen]).awaitingSequence, true);
  const playing = started(screen);
  const { next, awaitingSequence } = visualProgress(request, [playing]);
  assert.equal(awaitingSequence, false);
  assert.deepEqual(
    next.waiting.map((r) => r.members),
    [["storm"]],
  );
  assert.deepEqual(next.missing, []);
  const updated = {
    ...playing,
    visualSeq: 8,
    visualResult: { requestId: "later", state: "painted" },
    activeVisuals: playing.activeVisuals.filter((c) => c.id === "storm"),
  };
  assert.equal(visualProgress(next, [updated]).next.waiting.length, 1);
  const replaced = {
    ...updated,
    activeVisuals: [
      { ...updated.activeVisuals[0], requestId: "later", painted: true },
    ],
  };
  assert.deepEqual(visualProgress(next, [replaced]).next.missing, [1]);
  updated.activeVisuals[0].painted = true;
  const painted = visualProgress(next, [updated]).next;
  assert.deepEqual(painted.waiting, []);
  assert.deepEqual(painted.missing, []);
  assert.deepEqual(
    visualProgress(request, [{ ...playing, revision: 12 }]).next.missing,
    [1],
  );

  const stopping = visualRequest("clear", [playing], {
    stopGroupId: "arrival",
  });
  assert.deepEqual(stopping.waiting[0].members, [
    "bell",
    "rain",
    "fog",
    "storm",
  ]);
  const after = {
    ...playing,
    visualSeq: 8,
    activeVisuals: [],
    visualResult: { requestId: "clear", state: "cleared" },
  };
  const cleared = visualProgress(stopping, [after]).next;
  assert.deepEqual(cleared.waiting, []);
  assert.deepEqual(cleared.missing, []);

  // An expired title leaves no group members even if a solo rain is still playing.
  const groupTitle = {
    ...screen,
    activeVisuals: [
      ...screen.activeVisuals,
      { id: "bell", groupId: "arrival", requestId: "all" },
    ],
  };
  const last = visualRequest("stop", [groupTitle], { stopGroupId: "arrival" });
  assert.deepEqual(last.waiting[0].members, ["bell"]);
  assert.equal(visualProgress(last, [groupTitle]).awaitingSequence, true);
  const expired = visualProgress(last, [screen]).next;
  assert.deepEqual(expired.waiting, []);
  assert.deepEqual(expired.missing, []);
});

test("a pan or turn can carry the same cue receipts to a newer frame", () => {
  const screen = groupedSeat(1);
  const request = visualRequest("all", [screen], { groupId: "arrival" });
  const pan = { ...started(screen), revision: 12, keepVisuals: true };
  const pending = visualProgress(request, [pan]).next;
  assert.deepEqual(pending.missing, []);
  assert.deepEqual(pending.waiting[0].members, ["storm"]);
  const storm = pan.activeVisuals.find((c) => c.id === "storm");
  const turn = {
    ...pan,
    revision: 13,
    visualResult: { requestId: "turn", state: "painted" },
    activeVisuals: [],
    visualReceipts: [{ ...storm, state: "painted" }],
  };
  const done = visualProgress(pending, [turn]).next;
  assert.deepEqual(done.waiting, []);
  assert.deepEqual(done.missing, []);
  for (const change of [
    { keepVisuals: false },
    { pairingRevision: 10 },
    { presentationId: "next-show" },
    { visualReceipts: [] },
    { revision: 10 },
  ]) {
    assert.deepEqual(
      visualProgress(pending, [{ ...turn, ...change }]).next.missing,
      [1],
    );
  }
  const stop = visualRequest("clear", [pan], { stopGroupId: "arrival" });
  assert.deepEqual(addVisualRequest([pending], stop), [stop]);
  const cleared = {
    ...turn,
    visualResult: { requestId: "clear", state: "cleared" },
  };
  assert.deepEqual(visualProgress(stop, [cleared]).next.missing, []);
});

test("a second Play all cannot erase a first group's pending paint or timeout", () => {
  const screen = groupedSeat(1);
  screen.visualCues = screen.visualCues.map((c) => ({
    ...c,
    groupId: c.id === "bell" ? "arrival" : "storm",
  }));
  const storm = visualRequest("first", [screen], { groupId: "storm" });
  const pending = started(screen, "first");
  const { next, awaitingSequence } = visualProgress(storm, [pending]);
  assert.equal(awaitingSequence, false);
  const arrival = visualRequest("second", [pending], { groupId: "arrival" });
  const requests = addVisualRequest([next], arrival);
  const painted = {
    ...pending,
    visualSeq: 8,
    visualResult: { requestId: "second", state: "painted" },
  };
  const [stillWaiting, done] = requests.map(
    (r) => visualProgress(r, [painted]).next,
  );
  assert.equal(done.waiting.length, 0);
  assert.equal(stillWaiting.id, "first");
  assert.equal(stillWaiting.waiting.length, 1);
  assert.equal(visualWarning(stillWaiting), "");
  assert.equal(
    visualWarning(stillWaiting, true),
    "Group playback unconfirmed on Screen 1.",
  );
  const missed = visualProgress(stillWaiting, [
    { ...painted, visualResult: { requestId: "first", state: "missed" } },
  ]).next;
  assert.equal(
    visualWarning(missed),
    "Group playback unconfirmed on Screen 1.",
  );
});

test("a group stop cancels outstanding paint only on the selected screen", () => {
  const screens = [groupedSeat(1), groupedSeat(2)];
  const start = visualRequest("first", screens, { groupId: "arrival" });
  const active = screens.map((s) => started(s, "first"));
  const stop = visualRequest("stop", [active[0]], { stopGroupId: "arrival" });
  const [remaining, stopping] = addVisualRequest(
    [visualProgress(start, active).next],
    stop,
  );
  assert.deepEqual(
    remaining.waiting.map((r) => r.before.target),
    [2],
  );
  assert.equal(
    visualWarning(remaining, true),
    "Group playback unconfirmed on Screen 2.",
  );
  assert.equal(
    visualWarning(stopping, true),
    "Group stop unconfirmed on Screen 1.",
  );
});

test("a solo stop or replay retires one pending group member and preserves all others", () => {
  const screen = groupedSeat(1);
  const start = visualRequest("first", [screen], { groupId: "arrival" });
  const playing = started(screen, "first");
  playing.activeVisuals.forEach((c) => {
    c.painted = false;
  });
  const group = visualProgress(start, [playing]).next;
  for (const action of [
    { stopCueId: "rain" },
    { cueId: "rain", holdWeather: true },
    { stopWeather: true },
  ]) {
    const [remaining] = addVisualRequest(
      [group],
      visualRequest("second", [playing], action),
    );
    assert.deepEqual(
      remaining.waiting[0].members,
      action.stopWeather ? ["bell"] : ["bell", "fog", "storm"],
    );
  }
});

test("stop targets precisely one visual, all weather, or all cues using the same revision", async () => {
  const screens = [weatherSeat(1), weatherSeat(2)];
  const { controller, sent } = host(screens);
  for (const screen of screens)
    screen.activeVisuals.push({
      id: "bell",
      seq: 1,
      requestId: "solo",
      painted: true,
      remainingMs: 1200,
    });
  await controller.poll();
  const stop = (group, action) =>
    controller.visual("table", group, "stop", action);
  const second = screens[1];
  for (const id of ["fog", "bell"]) {
    await stop([second], { stopCueId: id });
    assert.equal(sent.at(-1).action, "clearVisual");
    assert.equal(sent.at(-1).weather, undefined);
    assert.equal(sent.at(-1).cueId, id);
    assert.deepEqual(sent.at(-1).visualTargets, [
      {
        target: 2,
        revision: 11,
        pairingRevision: 6,
        seq: 3,
        plays: [id === "fog" ? 3 : 1],
      },
    ]);
  }
  await stop(screens, { stopWeather: true });
  assert.equal(sent[2].action, "clearVisual");
  assert.equal(sent[2].weather, true);
  assert.ok(!("cueId" in sent[2]));
  assert.deepEqual(
    sent[2].visualTargets.map((t) => t.target),
    [1, 2],
  );
  await stop(screens);
  assert.equal(sent[3].action, "clearVisual");
  assert.ok(!("weather" in sent[3]) && !("cueId" in sent[3]));
  await assert.rejects(stop(screens, { stopCueId: "storm" }), /changed/);
  await assert.rejects(
    stop([{ ...second, visualSeq: 2 }], { stopCueId: "fog" }),
    /changed/,
  );
  await assert.rejects(
    stop([{ ...second, activeVisuals: undefined }], { stopCueId: "fog" }),
    /changed/,
  );
  assert.equal(sent.length, 4);
});

test("timed thunder and Keep on both respect linked speakers and visual-only playback", async () => {
  const screens = [weatherSeat(1), weatherSeat(2)];
  const { controller, sent } = host(screens);
  await controller.poll();
  for (const holdWeather of [false, true]) {
    const trigger = { cueId: "storm", holdWeather };
    await controller.visual("table", screens, "together", trigger);
    const command = sent.at(-1);
    assert.equal(command.holdWeather, holdWeather);
    assert.ok(!command.visualOnly);
    assert.equal(command.cueId, "storm");
    assert.deepEqual(
      command.visualTargets.map((t) => t.seq),
      [3, 3],
    );
    await assert.rejects(
      controller.visual("table", [screens[1]], "none", trigger),
      /No linked speaker/,
    );
    await controller.visual("table", [screens[1]], "silent", {
      ...trigger,
      visualOnly: true,
    });
    assert.equal(sent.at(-1).visualOnly, true);
  }
  assert.equal(sent.length, 4);
});

test("an older screen never receives a partial trigger or an ambiguous clear", async () => {
  const modern = weatherSeat(1);
  const old = { ...weatherSeat(2), activeVisuals: undefined };
  const screens = [modern, old];
  const { controller, sent } = host(screens);
  await controller.poll();
  for (const id of ["rain", "fog", "storm", "bell"]) {
    assert.match(visualIssue(screens, id), /Screen 2/);
    assert.equal(visualIssue([modern], id), undefined);
    for (const targets of [screens, [old]]) {
      await assert.rejects(
        controller.visual("table", targets, "timed", { cueId: id }),
        /Screen 2/,
      );
      await assert.rejects(
        controller.visual("table", targets, "held", {
          cueId: id,
          holdWeather: true,
        }),
        /Screen 2/,
      );
      await assert.rejects(
        controller.visual("table", targets, "stop", { stopCueId: id }),
        /changed/,
      );
      await assert.rejects(
        controller.visual("table", targets, "clear"),
        /changed/,
      );
    }
  }
  assert.equal(sent.length, 0);
  await controller.visual("table", [modern], "timed", { cueId: "rain" });
  assert.deepEqual(
    sent[0].visualTargets.map((t) => t.target),
    [1],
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

test("a playback or scene ID never substitutes for a missing presentation ID", () => {
  const one = {
    target: 1,
    playback: { id: "one", sceneId: "inn", name: "Inn" },
  };
  const other = { target: 2, mediaShow: "one", sceneId: "inn" };
  assert.deepEqual(presentationChoices([one, other]), []);
  assert.deepEqual(
    presentationChoices([{ ...one, presentationId: "show" }, other])[0].targets,
    [1],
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
    target: 0,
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

test("a queued visual follows a redraw but never changes its pairing, Show, cue or sound", () => {
  const original = seat(1);
  const cue = original.visualCues[0];
  const bind = (patch) =>
    visualBinding([{ ...original, ...patch }], { cueId: "bell" });
  const before = bind({});
  assert.equal(bind({ revision: 12, visualSeq: 4, visualBusy: true }), before);
  for (const patch of [
    { pairingRevision: 6 },
    { presentationId: "next" },
    { sceneId: "yard" },
    { visualCues: [] },
    { visualCues: [{ ...cue, color: "#acf331" }] },
    { visualCues: [{ ...cue, trackId: "gong" }] },
    { visualCues: [{ ...cue, speaker: false }] },
  ])
    assert.notEqual(bind(patch), before);
});

test("waiting to dispatch cannot extend a visual's original sound deadline", async () => {
  const screens = [seat(1)];
  const { controller, sent } = host(screens);
  await controller.poll();
  const action = { cueId: "bell" };
  const now = performance.now();
  await assert.rejects(
    controller.visual("table", screens, "expired", action, now - 3100),
    /expired/,
  );
  assert.equal(sent.length, 0);
  await controller.visual("table", screens, "late", action, now - 1500);
  const remaining = sent[0].acceptByMs - controller.hostNow("table");
  assert.ok(remaining > 0 && remaining <= 1500, String(remaining));
});

test("redrawing or incompatible TVs block a trigger but leave an exact clear available", async () => {
  const screens = [{ ...seat(1), visualBusy: true }, seat(2), seat(3)];
  assert.match(visualBlock(screens), /Screen 1/);
  assert.match(
    visualBlock([seat(1), { ...seat(2), activeVisuals: undefined }]),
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

test("atmospheres use the same audience checks as titles and send no recipe data", async () => {
  const screens = [weatherSeat(1), weatherSeat(2)];
  for (const screen of screens)
    screen.visualCues.push({
      id: "forest",
      name: "Haunted forest",
      kind: "atmosphere",
      durationMs: 5500,
      color: "#acf472",
    });
  const issue = (patch) =>
    visualIssue([screens[0], { ...screens[1], ...patch }], "forest");
  assert.equal(issue({}), undefined);
  assert.match(issue({ activeVisuals: undefined }), /Screen 2/);
  assert.match(issue({ visualCues: [] }), /Screen 2/);
  const { controller, sent } = host(screens);
  await controller.poll();
  const run = (targets) =>
    controller.visual("table", targets, "test-forest", { cueId: "forest" });
  await assert.rejects(
    run([screens[0], { ...screens[1], activeVisuals: undefined }]),
    /Screen 2/,
  );
  assert.equal(sent.length, 0);
  await run(screens);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].weather, undefined);
  assert.equal(sent[0].holdWeather, undefined);
  assert.deepEqual(
    sent[0].visualTargets.map((t) => t.target),
    [1, 2],
  );
  assert.equal(sent[0].recipe, undefined);
});

test("delayed Stop keeps the captured plays across an unrelated change or solo replay", async () => {
  const original = [weatherSeat(1), weatherSeat(2)];
  const screens = original.map((s, i) => ({
    ...s,
    visualSeq: 4,
    activeVisuals: i
      ? [{ ...s.activeVisuals[0], seq: 4, requestId: "new" }]
      : [],
  }));
  const { controller, sent } = host(screens);
  await controller.poll();
  const action = { stopCueId: "rain" };
  await controller.visual("table", original, "stop", action);
  assert.deepEqual(
    sent[0].visualTargets.map((t) => t.plays),
    [[2], [2]],
  );
  const result = visualProgress(
    visualRequest("stop", original, action),
    screens,
  );
  assert.deepEqual(result.next.missing, []);
  assert.deepEqual(result.next.waiting, []);
});

test("short receipts survive an unrelated start before either GM polls", () => {
  const seat = groupedSeat(1);
  const request = visualRequest("first", [seat], { groupId: "arrival" });
  const update = started(seat, "first");
  const visualReceipts = update.activeVisuals.map(({ seq, requestId, id }) => ({
    seq,
    requestId,
    id,
    state: "painted",
  }));
  const tv = {
    ...update,
    activeVisuals: [],
    visualSeq: 9,
    visualReceipts,
    visualResult: { requestId: "later", state: "painted" },
  };
  assert.deepEqual(visualProgress(request, [tv]).next.missing, []);
  for (const state of ["missed", "cleared"]) {
    visualReceipts[0].state = state;
    assert.deepEqual(visualProgress(request, [tv]).next.missing, [1]);
  }
});
