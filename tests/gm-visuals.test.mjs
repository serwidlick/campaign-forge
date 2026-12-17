import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const [
  { createScreenController },
  { presentationChoices, stillPlaying },
  {
    activeWeather,
    layeredWeather,
    visualBlock,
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

test("a mixed audience only blocks unsupported effects, and explains revoked artwork", () => {
  const modern = { ...seat(1), visualCuesV2: true };
  const old = seat(2);
  const rain = { ...bell, id: "rain", kind: "rain" };
  modern.visualCues.push(rain);
  old.visualCues.push(rain);
  assert.equal(visualIssue([modern, old], "bell"), undefined);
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

test("visual-only weather is separately ordered and clears only the selected display", async () => {
  const screens = [seat(1), seat(2)].map((screen) => ({
    ...screen,
    visualCuesV2: true,
    weatherSeq: 7,
    visualCues: [
      ...screen.visualCues,
      { ...bell, id: "rain", kind: "rain", speaker: false },
    ],
  }));
  const { controller, sent } = host(screens);
  await controller.poll();
  const keep = (group, id = "rain") =>
    controller.visual(
      "table",
      group,
      "start",
      { cueId: id, visualOnly: true },
      "weather",
    );
  const stop = (group) =>
    controller.visual("table", group, "stop", undefined, "weather");
  await keep(screens);
  assert.equal(sent[0].weather, true);
  assert.equal(sent[0].visualOnly, true);
  assert.deepEqual(
    sent[0].visualTargets.map(({ seq }) => seq),
    [7, 7],
  );
  await assert.rejects(
    keep(screens, "bell"),
    /Only weather effects can stay on/,
  );
  await assert.rejects(
    keep([screens[0], { ...screens[1], weatherSeq: undefined }]),
    /Screen 2/,
  );
  await assert.rejects(stop([{ ...screens[0], weatherSeq: 6 }]), /changed/);
  await assert.rejects(keep([{ ...screens[0], weatherSeq: 6 }]), /changed/);
  await assert.rejects(stop([{ ...screens[0], revision: 10 }]), /changed/);
  assert.equal(sent.length, 1);
  // The other channel's sequence may have advanced in the meantime.
  await stop([{ ...screens[1], visualSeq: 1 }]);
  assert.equal(sent[1].weather, true);
  assert.equal(sent[1].action, "clearVisual");
  assert.deepEqual(sent[1].visualTargets, [
    { target: 2, revision: 11, pairingRevision: 6, seq: 7 },
  ]);
  await controller.visual(
    "table",
    [{ ...screens[0], weatherSeq: 6 }],
    "normal",
    { cueId: "bell" },
  );
  assert.equal(sent[2].weather, undefined);
  assert.equal(sent[2].visualTargets[0].seq, 3);
});

function weatherSeat(target) {
  const screen = seat(target);
  return {
    ...screen,
    visualCuesV2: true,
    weatherSeq: 27,
    weatherCues: [
      { id: "rain", requestId: "start-rain", painted: true },
      { id: "fog", requestId: "start-fog", painted: true, remainingMs: 3000 },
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

test("Play all addresses a confirmed group with one command and both sequences", async () => {
  const screens = [groupedSeat(1), groupedSeat(2)];
  const { controller, sent } = host(screens);
  await controller.poll();
  const play = (targets, flags) =>
    controller.visual("table", targets, "start", {
      groupId: "arrival",
      weatherTimed: true,
      ...flags,
    });
  await play(screens);
  assert.equal(sent.length, 1);
  const { acceptByMs, ...command } = sent[0];
  assert.ok(acceptByMs >= 3300);
  assert.deepEqual(command, {
    action: "triggerVisual",
    epoch: "table",
    presentationId: "show-A",
    requestId: "start",
    groupId: "arrival",
    weatherTimed: true,
    visualTargets: [
      { target: 1, revision: 11, pairingRevision: 3, seq: 3, weatherSeq: 27 },
      { target: 2, revision: 11, pairingRevision: 6, seq: 3, weatherSeq: 27 },
    ],
  });
  for (const patch of [
    { weatherSeq: 26 },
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
    { weatherCues: undefined },
    { visualCueGroups: [] },
    { visualCues: screens[1].visualCues.slice(1) },
    { visualCueGroups: [{ id: "arrival", mode: "individual" }] },
    { visualCuesV2: false },
  ])
    await assert.rejects(
      play([screens[0], { ...screens[1], ...patch }]),
      /Screen 2/,
    );
  await assert.rejects(play([screens[1]]), /No linked speaker/);
  await play([screens[1]], { weatherTimed: false, visualOnly: true });
  assert.equal(sent.length, 2);
  assert.equal(sent[1].weatherTimed, false);
  assert.equal(sent[1].visualOnly, true);
});

test("groups reject duplicate slots and allow an explicit silent fallback for shared sounds", () => {
  const screen = groupedSeat(1);
  const extra = {
    ...screen.visualCues[0],
    id: "other",
    name: "Another title",
    kind: "title",
  };
  screen.visualCues.push(extra);
  assert.match(visualGroupIssue([screen], "arrival", false), /Foreground/);
  extra.kind = "rain";
  assert.match(visualGroupIssue([screen], "arrival", true), /Rain/);
  extra.kind = "waves";
  screen.weatherVersion = 8;
  assert.match(visualGroupIssue([screen], "arrival", true), /same sound/);
  assert.equal(visualGroupIssue([screen], "arrival", false), undefined);
});

test("a group stop uses only TVs still running its members and never adopts a solo restart", async () => {
  const first = groupedSeat(1);
  const second = groupedSeat(2);
  first.weatherCues[1].groupId = "arrival";
  const { controller, sent } = host([first, second]);
  await controller.poll();
  assert.equal(playingGroup(first, "arrival"), true);
  assert.equal(playingGroup(second, "arrival"), false);
  const stop = (targets) =>
    controller.visual("table", targets, "stop", { stopGroupId: "arrival" });
  await assert.rejects(stop([first, second]), /changed/);
  await assert.rejects(stop([{ ...first, visualSeq: 1 }]), /changed/);
  await assert.rejects(stop([{ ...first, weatherSeq: 26 }]), /changed/);
  await stop([first]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].action, "clearVisual");
  assert.equal(sent[0].groupId, "arrival");
  assert.ok(!("cueId" in sent[0]));
  assert.ok(!("weather" in sent[0]));
  assert.deepEqual(sent[0].visualTargets, [
    { target: 1, revision: 11, pairingRevision: 3, seq: 3, weatherSeq: 27 },
  ]);
});

test("group delivery tracks both receipts and every layer when another weather request intervenes", () => {
  const screen = groupedSeat(1);
  const action = { groupId: "arrival", weatherTimed: true };
  const request = visualRequest("all", [screen], "group", action);
  assert.equal(visualProgress(request, [screen]).awaitingSequence, true);
  const started = {
    ...screen,
    visualSeq: 4,
    weatherSeq: 30,
    visualResult: { requestId: "all", state: "painted" },
    weatherResult: { requestId: "all", state: "pending" },
    weatherCues: ["rain", "fog", "storm"].map((id) => ({
      id,
      requestId: "all",
      groupId: "arrival",
      painted: id !== "storm",
    })),
  };
  const { next, awaitingSequence } = visualProgress(request, [started]);
  assert.equal(awaitingSequence, false);
  assert.deepEqual(
    next.waiting.map((r) => r.channel),
    ["weather"],
  );
  assert.deepEqual(next.missing, []);
  const updated = {
    ...started,
    weatherSeq: 31,
    weatherResult: { requestId: "later", state: "painted" },
  };
  assert.equal(visualProgress(next, [updated]).next.waiting.length, 1);
  const replaced = { ...updated, weatherCues: updated.weatherCues.slice(0, 2) };
  assert.deepEqual(visualProgress(next, [replaced]).next.missing, [1]);
  updated.weatherCues[2].painted = true;
  const painted = visualProgress(next, [updated]).next;
  assert.deepEqual(painted.waiting, []);
  assert.deepEqual(painted.missing, []);
  assert.deepEqual(
    visualProgress(request, [{ ...started, revision: 12 }]).next.missing,
    [1],
  );

  const stopping = visualRequest("clear", [started], "group", {
    stopGroupId: "arrival",
  });
  assert.deepEqual(
    stopping.waiting.map((r) => r.channel),
    ["weather"],
  );
  const after = {
    ...started,
    weatherSeq: 32,
    weatherCues: [],
    weatherResult: { requestId: "clear", state: "cleared" },
  };
  const cleared = visualProgress(stopping, [after]).next;
  assert.deepEqual(cleared.waiting, []);
  assert.deepEqual(cleared.missing, []);

  // A timed foreground can expire without advancing visualSeq. The solo
  // rain left on the same TV cannot count as a member of the group stop.
  const groupTitle = {
    ...screen,
    visualCue: { id: "bell", groupId: "arrival", requestId: "all" },
  };
  const last = visualRequest("stop", [groupTitle], "group", {
    stopGroupId: "arrival",
  });
  assert.deepEqual(
    last.waiting.map((r) => r.channel),
    ["visual"],
  );
  assert.equal(visualProgress(last, [groupTitle]).awaitingSequence, true);
  const expired = visualProgress(last, [screen]).next;
  assert.deepEqual(expired.waiting, []);
  assert.deepEqual(expired.missing, []);
});

test("a second Play all cannot erase a first group's pending paint or timeout", () => {
  const screen = groupedSeat(1);
  screen.visualCues = screen.visualCues.map((cue) => ({
    ...cue,
    groupId: cue.id === "bell" ? "arrival" : "storm",
  }));
  const storm = visualRequest("first", [screen], "group", { groupId: "storm" });
  const pending = {
    ...screen,
    weatherSeq: 30,
    weatherResult: { requestId: "first", state: "pending" },
  };
  const { next, awaitingSequence } = visualProgress(storm, [pending]);
  assert.equal(awaitingSequence, false);
  const arrival = visualRequest("second", [pending], "group", {
    groupId: "arrival",
  });
  const requests = addVisualRequest([next], arrival);
  const painted = {
    ...pending,
    visualSeq: 4,
    visualResult: { requestId: "second", state: "painted" },
  };
  const [stillWaiting, done] = requests.map(
    (r) => visualProgress(r, [painted]).next,
  );
  assert.equal(done.waiting.length, 0);
  assert.equal(stillWaiting.id, "first");
  assert.equal(stillWaiting.waiting.length, 1);
  assert.equal(visualWarning(stillWaiting, "group"), "");
  assert.equal(
    visualWarning(stillWaiting, "group", true),
    "Group playback unconfirmed on Screen 1.",
  );
  const missed = visualProgress(stillWaiting, [
    { ...painted, weatherResult: { requestId: "first", state: "missed" } },
  ]).next;
  assert.equal(
    visualWarning(missed, "group"),
    "Group playback unconfirmed on Screen 1.",
  );
});

test("a group stop cancels outstanding paint only on the selected screen", () => {
  const screens = [groupedSeat(1), groupedSeat(2)];
  const start = visualRequest("first", screens, "group", {
    groupId: "arrival",
  });
  const active = screens.map((s) => ({
    ...s,
    visualSeq: 4,
    weatherSeq: 30,
    visualResult: { requestId: "first", state: "pending" },
    weatherResult: { requestId: "first", state: "pending" },
    visualCue: { id: "bell", requestId: "first", groupId: "arrival" },
  }));
  const stop = visualRequest("stop", [active[0]], "group", {
    stopGroupId: "arrival",
  });
  const [remaining, stopping] = addVisualRequest(
    [visualProgress(start, active).next],
    stop,
  );
  assert.deepEqual(
    remaining.waiting.map((r) => r.before.target),
    [2, 2],
  );
  assert.equal(
    visualWarning(remaining, "group", true),
    "Group playback unconfirmed on Screen 2.",
  );
  assert.equal(
    visualWarning(stopping, "group", true),
    "Group stop unconfirmed on Screen 1.",
  );
});

test("layered weather can stop one cue or the whole stack without touching the foreground", async () => {
  const screens = [weatherSeat(1), weatherSeat(2)];
  const { controller, sent } = host(screens);
  await controller.poll();
  const stop = (group, stopCueId) =>
    controller.visual(
      "table",
      group,
      "stop",
      stopCueId ? { stopCueId } : undefined,
      "weather",
    );
  const second = screens[1];
  await stop([{ ...second, visualSeq: 1 }], "fog");
  assert.equal(sent[0].action, "clearVisual");
  assert.equal(sent[0].weather, true);
  assert.equal(sent[0].cueId, "fog");
  assert.deepEqual(sent[0].visualTargets, [
    { target: 2, revision: 11, pairingRevision: 6, seq: 27 },
  ]);
  await stop(screens);
  assert.equal(sent[1].action, "clearVisual");
  assert.equal(sent[1].weather, true);
  assert.ok(!("cueId" in sent[1]));
  assert.deepEqual(
    sent[1].visualTargets.map((t) => t.target),
    [1, 2],
  );
  await assert.rejects(stop(screens, "storm"), /changed/);
  await assert.rejects(stop([{ ...second, weatherSeq: 26 }], "fog"), /changed/);
  await assert.rejects(
    stop([{ ...second, weatherCues: undefined }], "fog"),
    /layered weather/,
  );
  assert.equal(sent.length, 2);
});

test("timed thunder and Keep on both respect linked speakers and visual-only playback", async () => {
  const screens = [weatherSeat(1), weatherSeat(2)];
  const { controller, sent } = host(screens);
  await controller.poll();
  const timed = { cueId: "storm", weatherTimed: true };
  await controller.visual("table", screens, "storm-1", timed, "weather");
  assert.equal(sent[0].weatherTimed, true);
  assert.equal(sent[0].weather, true);
  assert.ok(!sent[0].visualOnly);
  assert.equal(sent[0].cueId, "storm");
  assert.deepEqual(
    sent[0].visualTargets.map((t) => t.seq),
    [27, 27],
  );
  await assert.rejects(
    controller.visual("table", [screens[1]], "storm-2", timed, "weather"),
    /No linked speaker/,
  );
  await controller.visual(
    "table",
    [screens[1]],
    "storm-3",
    { ...timed, visualOnly: true },
    "weather",
  );
  assert.equal(sent[1].visualOnly, true);
  const hold = { cueId: "storm" };
  await assert.rejects(
    controller.visual("table", [screens[1]], "storm-4", hold, "weather"),
    /No linked speaker/,
  );
  await controller.visual("table", screens, "storm-5", hold, "weather");
  assert.ok(!sent[2].visualOnly);
  assert.ok(!sent[2].weatherTimed);
  await controller.visual(
    "table",
    [screens[1]],
    "storm-6",
    { ...hold, visualOnly: true },
    "weather",
  );
  assert.equal(sent[3].visualOnly, true);
  assert.equal(sent.length, 4);
});

test("mixed displays never drop a layer, while a legacy screen can still play ordinary rain", async () => {
  const modern = weatherSeat(1);
  const legacy = {
    ...weatherSeat(2),
    weatherCues: undefined,
    weatherCue: modern.weatherCues[0],
  };
  const screens = [modern, legacy];
  assert.equal(layeredWeather([modern]), true);
  assert.equal(layeredWeather(screens), false);
  assert.deepEqual(activeWeather(legacy), [legacy.weatherCue]);
  assert.deepEqual(activeWeather({ ...legacy, weatherCues: [] }), []);
  for (const id of ["rain", "fog", "storm"]) {
    assert.match(visualIssue(screens, id), /Screen 2/);
    assert.match(visualIssue(screens, id, "weather"), /Screen 2/);
    assert.equal(visualIssue([modern], id, "weather"), undefined);
  }
  assert.equal(visualIssue(screens, "bell"), undefined);
  assert.match(visualIssue([legacy], "fog"), /Screen 2/);
  assert.match(visualIssue([legacy], "storm"), /Screen 2/);
  const { controller, sent } = host(screens);
  await controller.poll();
  const rain = { cueId: "rain" };
  await assert.rejects(
    controller.visual("table", screens, "mixed", rain),
    /Screen 2/,
  );
  await controller.visual("table", [legacy], "timed", rain);
  assert.equal(sent[0].weather, undefined);
  assert.equal(sent[0].visualTargets[0].seq, 3);
  await controller.visual("table", [legacy], "held", rain, "weather");
  assert.equal(sent[1].weather, true);
  assert.equal(sent[1].visualTargets[0].seq, 27);
  await assert.rejects(
    controller.visual(
      "table",
      [legacy],
      "invalid",
      { ...rain, weatherTimed: true },
      "weather",
    ),
    /layered weather/,
  );
  assert.equal(sent.length, 2);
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

test("recipe buttons require the whole audience and a layered request independently of weather version", async () => {
  const screens = [weatherSeat(1), weatherSeat(2)];
  for (const tv of screens) {
    tv.recipeLevel = 2;
    tv.weatherVersion = 7;
    tv.visualCues.push({
      id: "forest",
      name: "Haunted forest",
      kind: "atmosphere",
      recipeLevel: 2,
      durationMs: 5500,
      color: "#acf472",
    });
  }
  const issue = (patch) =>
    visualIssue([screens[0], { ...screens[1], ...patch }], "forest", "weather");
  assert.equal(issue({}), undefined);
  assert.match(
    issue({ recipeLevel: undefined, weatherVersion: 99 }),
    /Screen 2/,
  );
  assert.match(issue({ recipeLevel: 1 }), /Screen 2/);
  assert.match(issue({ weatherCues: undefined }), /Screen 2/);
  assert.match(visualIssue(screens, "forest", "visual"), /Screen 1/);
  const { controller, sent } = host(screens);
  await controller.poll();
  const run = (targets) =>
    controller.visual(
      "table",
      targets,
      "test-forest",
      { cueId: "forest", weatherTimed: true },
      "weather",
    );
  await assert.rejects(
    run([screens[0], { ...screens[1], recipeLevel: 0 }]),
    /Screen 2/,
  );
  assert.equal(sent.length, 0);
  await run(screens);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].weather, true);
  assert.equal(sent[0].weatherTimed, true);
  assert.deepEqual(
    sent[0].visualTargets.map((t) => t.target),
    [1, 2],
  );
  assert.equal(sent[0].recipe, undefined);
});
