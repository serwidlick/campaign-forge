import test from "node:test";
import assert from "node:assert/strict";
import { mockIPC } from "@tauri-apps/api/mocks";
import { act } from "react";
import { loadModule } from "./load-module.mjs";
import { mount } from "./react-probe.mjs";

const { createScreenController } = await loadModule(
  "/src/features/table/screen-controller.ts",
);
const { showSnapshot, switchLoss, clocksAtRisk, pendingSwitch } =
  await loadModule("/src/features/table/now-playing-screens.ts");

const map = { id: "map", kind: "map", sourceId: "road", rect: [0, 0, 1, 1] };
const scene = { id: "road", name: "High road", items: [map], canvas: [16, 9] };
const preview = { action: "preview", source: { scene } };
const show = { action: "show" };

function table(
  selected = 1,
  {
    before,
    flush = async () => true,
    afterMediaCommit,
    liveScene = scene,
  } = {},
) {
  const commands = [];
  const screens = [1, 2].map((target) => ({
    target,
    revision: target * 3,
    pairingRevision: target,
    phase: "connected",
    display: "showing",
    dimensions: [1280, 720],
    liveEligibility: "ready",
    sceneId: scene.id,
    playback: { id: "playing", sceneId: scene.id, seq: 1 },
  }));
  function snapshot(target = selected) {
    const groupRevision = screens.reduce((sum, s) => sum + s.revision, 0);
    return globalThis.structuredClone({
      ...(screens[target - 1] ?? screens[0]),
      epoch: "test",
      target,
      screens,
      groupRevision,
      revision: target ? screens[target - 1].revision : groupRevision,
    });
  }
  const controller = createScreenController(async (cmd) => {
    commands.push(cmd);
    await before?.(cmd);
    const { action, target } = cmd;
    if (action === "preview")
      return { ...snapshot(target), preview: { proof: "approved" } };
    if (action === "editLive")
      return { ...snapshot(target), live: liveScene, liveProof: "start" };
    if (action === "show" && afterMediaCommit) {
      // The reply captures the proposal. The next status read sees the cut.
      const group = screens.filter(
        (s) => s.phase === "connected" && (!target || s.target === target),
      );
      for (const tv of group)
        tv.pendingPlayback = { id: "next", sceneId: scene.id };
      const reply = snapshot(target);
      for (const tv of group) {
        delete tv.pendingPlayback;
        tv.mediaShow = "next";
        tv.playback = { ...tv.playback, id: "next" };
        tv.revision++;
      }
      afterMediaCommit(group);
      return reply;
    }
    if (action !== "status" && cmd.revision === snapshot(target).revision) {
      for (const s of screens)
        if (!target || s.target === target) {
          s.revision++;
          if (action === "blank") s.display = "blank";
        }
    }
    return action === "updateLive"
      ? { ...snapshot(target), liveProof: "next" }
      : snapshot(target);
  }, flush);
  const { state } = controller;
  state.setState({ status: snapshot() });
  const selections = [];
  state.subscribe(({ status }) => selections.push(status.target));
  const status = () => state.getState().status;
  const run = (intent, scope) => controller.run(status(), intent, scope);
  function checkSelection() {
    assert.deepEqual([...new Set(selections)], [selected]);
    assert.equal(status().target, selected);
    assert.equal(status().revision, snapshot().revision);
    assert.equal(state.getState().uncertain, false);
  }
  return {
    controller,
    commands,
    status,
    run,
    checkSelection,
    screens,
    snapshot,
  };
}

test("quick Show keeps the editor selection and Blank audience, even between commands", async () => {
  for (const [selected, target] of [
    [1, 0],
    [1, 2],
    [0, 2],
  ]) {
    const { run, controller, status, commands, checkSelection, snapshot } =
      table(selected);
    const scope = { target, valid: () => true };
    const revision = snapshot(target).revision;
    await run(preview, scope);
    await controller.poll();
    assert.equal(
      await run(show),
      undefined,
      "editor cannot consume scoped proof",
    );
    assert.equal(
      await run(show, { ...scope }),
      undefined,
      "only the original request can use it",
    );
    const shown = await run(show, scope);
    assert.equal(shown.target, target);
    await controller.blank(status(), selected);
    checkSelection();
    const sent = commands.filter((cmd) => cmd.action !== "status");
    assert.deepEqual(
      sent.map((cmd) => [cmd.action, cmd.target]),
      [
        ["preview", target],
        ["show", target],
        ["blank", selected],
      ],
    );
    assert.equal(sent[0].revision, revision);
    assert.equal(sent[1].revision, revision);
    assert.equal(sent[1].proof, "approved");
  }
});

test("a scoped media Show may commit while restoring All screens, but only for the proposed cut", async () => {
  for (const [scenario, change] of [
    ["matching commit", undefined],
    ["other show", { mediaShow: "someone-else" }],
    ["reused slot", { pairingRevision: 3 }],
    ["another revision", { revision: 8 }],
    ["resized", { dimensions: [800, 600] }],
  ]) {
    const { run, status, checkSelection } = table(0, {
      afterMediaCommit: ([tv]) => Object.assign(tv, change),
    });
    const scope = { target: 2, valid: () => true };
    await run(preview, scope);
    const reply = await run(show, scope);
    assert.equal(!!reply, !change, scenario);
    if (!change) {
      assert.equal(reply.screens[1].pendingPlayback.id, "next");
      assert.equal(status().screens[1].mediaShow, "next");
    }
    checkSelection();
  }
});

test("restoring a pairing slot requires every member to commit the same group Show", async () => {
  for (const partial of [false, true]) {
    const { run, controller, screens, snapshot, checkSelection } = table(1, {
      afterMediaCommit([speaker, silent]) {
        assert.deepEqual([speaker.target, silent.target], [2, 3]);
        delete silent.playback;
        if (partial) delete silent.mediaShow;
      },
    });
    screens[0].phase = "pairing";
    screens.push({ ...screens[1], target: 3 });
    controller.state.setState({ status: snapshot() });
    const scope = { target: 0, valid: () => true };
    await run(preview, scope);
    const reply = await run(show, scope);
    assert.equal(!!reply, !partial);
    checkSelection();
  }
});

test("recovery retires only the failed Show's original revision and restores editor status", async () => {
  for (const [selected, target] of [
    [1, 0],
    [1, 2],
    [0, 2],
  ]) {
    const { run, commands, checkSelection } = table(selected, {
      before(cmd) {
        if (cmd.action === "show") throw Error("connection lost");
      },
    });
    const scope = { target, valid: () => true };
    await run(preview, scope);
    assert.equal(await run(show, scope), undefined);
    checkSelection();
    const attempted = commands.find((c) => c.action === "show");
    const retired = commands.find((c) => c.action === "cancelShow");
    assert.equal(retired.target, target);
    assert.equal(retired.revision, attempted.revision);
  }
});

test("a scoped Show checks approval again after the save and Blank interrupts it immediately", async () => {
  for (const blank of [false, true]) {
    const save = Promise.withResolvers();
    let saved = false;
    const { run, controller, status, commands, checkSelection } = table(1, {
      flush: async () => (saved ? save.promise : (saved = true)),
    });
    let approved = true;
    const scope = { target: 2, valid: () => approved };
    await run(preview, scope);
    const pending = run(show, scope);
    if (blank) await controller.blank(status(), 2);
    else approved = false;
    save.resolve(true);
    assert.equal(await pending, undefined);
    assert.ok(!commands.some((c) => c.action === "show"));
    checkSelection();
  }
});

test("Blank on the selected screen retires a delayed Show on its own audience", async () => {
  const sent = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  const { run, controller, status, commands, checkSelection } = table(1, {
    before(cmd) {
      if (cmd.action === "show") {
        sent.resolve();
        return delayed.promise;
      }
    },
  });
  const scope = { target: 2, valid: () => true };
  await run(preview, scope);
  const pending = run(show, scope);
  await sent.promise;
  await controller.blank(status(), 1);
  delayed.resolve();
  assert.equal(await pending, undefined);
  assert.deepEqual(
    commands.slice(-2).map((cmd) => [cmd.action, cmd.target]),
    [
      ["blank", 1],
      ["cancelShow", 2],
    ],
  );
  assert.equal(status().display, "blank");
  checkSelection();
});

test("closing a map during live entry frees the editor and discards the late reply", async () => {
  const sent = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  const { controller, status, checkSelection } = table(1, {
    before(cmd) {
      if (cmd.action === "editLive" && cmd.target === 0) {
        sent.resolve();
        return delayed.promise;
      }
    },
  });
  const dialog = new globalThis.AbortController();
  const pending = controller.startLive(
    status(),
    async () => () => assert.fail("closed map must not become live"),
    undefined,
    { target: 0, signal: dialog.signal },
  );
  await sent.promise;
  dialog.abort();
  const editor = await controller.startLive(status(), async () => () => true);
  assert.equal(editor, scene);
  delayed.resolve();
  assert.equal(await pending, undefined);
  assert.equal(controller.state.getState().liveEdit.destination, undefined);
  checkSelection();
});

test("a map edit stays addressed to the playing screens across frames and polling", async () => {
  for (const [selected, target] of [
    [1, 0],
    [1, 2],
    [0, 2],
  ]) {
    const { controller, status, commands, checkSelection, snapshot, screens } =
      table(selected);
    const revision = snapshot(target).revision;
    const origin = await controller.startLive(
      status(),
      async () => () => true,
      undefined,
      { target },
    );
    assert.equal(origin, scene);
    for (const zoom of [1.25, 1.5]) {
      await controller.updateLive(origin, {
        ...scene,
        items: [{ ...map, view: { zoom, center: [0.5, 0.5] } }],
      });
      await controller.poll();
      assert.equal(controller.state.getState().liveEdit?.origin, origin);
    }
    checkSelection();
    assert.deepEqual(
      commands
        .filter((cmd) => cmd.action !== "status")
        .map((cmd) => [cmd.action, cmd.target, cmd.revision]),
      [
        ["editLive", target, revision],
        ["updateLive", target, revision],
        ["updateLive", target, revision + (target === 0 ? 2 : 1)],
      ],
    );
    screens[1].revision++;
    await controller.poll();
    assert.equal(
      controller.state.getState().liveEdit,
      null,
      "a changed recipient invalidates the link",
    );
    checkSelection();
  }
});

async function mountMap(
  t,
  { base = scene, liveScene = base, before, checkLayer } = {},
) {
  const { controller, commands } = table(1, { liveScene, before });
  let useLiveMap, view, setRoadSharing;
  const render = await mount(
    t,
    ({ offline = false }) => {
      view = useLiveMap({ controller, targets: [1, 2], base, offline });
    },
    async () => {
      mockIPC(
        (_, { input }) =>
          input?.action === "checkLayer" ? checkLayer() : undefined,
        { shouldMockEvents: true },
      );
      const [maps, { useCampaignStore }] = await loadModule([
        "/src/features/table/use-live-map.ts",
        "/src/stores/campaign-store.ts",
      ]);
      useLiveMap = maps.useLiveMap;
      setRoadSharing = (shared) =>
        useCampaignStore.setState(({ elements }) => ({
          elements: elements.map((page) =>
            page.id === "road" ? { ...page, shared } : page,
          ),
        }));
      useCampaignStore.setState({
        elements: ["road", "hill"].map((id) => ({
          type: "map",
          name: id,
          id,
          image: id + ".png",
          shared: true,
        })),
      });
    },
  );
  return {
    setRoadSharing,
    render,
    change: (next, continuing) => view.change(next, continuing),
    select: (id) => view.select(id),
    map: () => view.item,
    scene: () => view.scene,
    entries: () => commands.filter((c) => c.action === "editLive").length,
    updates: () =>
      commands.filter((c) => c.action === "updateLive").map((c) => c.scene),
    frames: () =>
      commands
        .filter((c) => c.action === "updateLive")
        .map((c) => c.scene.items[0]),
    live: () => controller.state.getState().liveEdit,
  };
}

const zoom = { ...map, view: { zoom: 2, center: [0.5, 0.5] } };
const hill = { ...map, id: "second", sourceId: "hill", rect: [0.5, 0, 0.5, 1] };
const split = { ...scene, items: [map, hill] };

test("the live map keeps its camera and editing session when page sharing changes", async (t) => {
  const view = await mountMap(t);
  await act(() => view.change(zoom));
  const active = view.live().origin;
  for (const shared of [false, true]) {
    await act(() => view.setRoadSharing(shared));
    assert.deepEqual(view.map(), zoom);
    assert.equal(view.live().origin, active);
  }
  assert.equal(view.entries(), 1);
  assert.deepEqual(view.frames(), [zoom]);
});

test("a first drag on another map and subsequent gestures share one delayed live entry", async (t) => {
  const started = Promise.withResolvers();
  const enter = Promise.withResolvers();
  const hidden = { ...map, id: "hidden", hidden: true };
  const lockedFrame = { ...map, frameLocked: true };
  const liveScene = {
    ...split,
    notes: "host",
    items: [lockedFrame, hidden, hill],
  };
  const view = await mountMap(t, {
    base: split,
    liveScene,
    before(cmd) {
      if (cmd.action === "editLive") {
        started.resolve();
        return enter.promise;
      }
    },
  });
  assert.equal(view.map(), hill);
  await act(async () => {
    view.select(map.id);
    await view.change(zoom);
    await started.promise;
  });
  assert.equal(view.map().view, zoom.view);
  const latest = { zoom: 3, center: [0.25, 0.25] };
  await act(() => view.change({ ...map, view: latest }, true));
  await act(async () => {
    view.select(hill.id);
    await view.change({ ...hill, view: zoom.view });
  });
  await act(async () => enter.resolve());
  assert.equal(view.entries(), 1);
  assert.equal(view.live().origin, liveScene);
  assert.deepEqual(view.updates(), [
    {
      ...liveScene,
      items: [
        { ...lockedFrame, view: latest },
        hidden,
        { ...hill, view: zoom.view },
      ],
    },
  ]);
  assert.equal(view.scene().items[1], hidden);
  assert.equal(view.map().view, zoom.view);
  await act(() => view.change({ ...hill, view: latest }, true));
  assert.equal(view.updates().at(-1).items[2].view, latest);
  assert.equal(view.entries(), 1);
});

for (const [reason, changed] of [
  ["lock", { ...map, locked: true }],
  ["changed ID", { ...map, id: "replacement" }],
]) {
  test(`a second movable map cannot mask a ${reason} on the dragged map`, async (t) => {
    const view = await mountMap(t, {
      base: split,
      liveScene: { ...split, items: [changed, hill] },
    });
    await act(() => view.change(zoom));
    assert.deepEqual(view.updates(), []);
    assert.equal(view.live(), null);
  });
}

test("switching the selected map cancels a delayed link without moving either map", async (t) => {
  const started = Promise.withResolvers();
  const check = Promise.withResolvers();
  const view = await mountMap(t, {
    base: split,
    checkLayer() {
      started.resolve();
      return check.promise;
    },
  });
  let pending;
  await act(async () => {
    pending = view.change({ ...hill, sourceId: "road" });
    await started.promise;
  });
  await act(() => view.select(map.id));
  await act(async () => {
    check.resolve({ wholeBody: false });
    await pending;
  });
  assert.equal(view.map(), map);
  assert.deepEqual(view.updates(), []);
  await act(() => view.select());
  assert.equal(view.map(), undefined);
});

test("a stale map preview cannot undo a GM hiding that layer", async (t) => {
  const { change, live, frames } = await mountMap(t, {
    liveScene: { ...scene, items: [{ ...map, hidden: true }] },
  });
  await act(() => change(zoom));
  assert.deepEqual(frames(), []);
  assert.equal(live(), null);
});

test("a delayed live map link cannot overwrite a newer map movement", async (t) => {
  const started = Promise.withResolvers();
  const check = Promise.withResolvers();
  const view = await mountMap(t, {
    checkLayer() {
      started.resolve();
      return check.promise;
    },
  });
  let pending;
  await act(async () => {
    pending = view.change({ ...map, sourceId: "hill" });
    await started.promise;
  });
  await act(() => view.change(zoom));
  await act(async () => {
    check.resolve({ wholeBody: false });
    await pending;
  });
  assert.deepEqual(view.map(), zoom);
  assert.deepEqual(view.frames(), [zoom]);
});

test("a delayed map link cannot publish underneath a private queue preview", async (t) => {
  const started = Promise.withResolvers();
  const check = Promise.withResolvers();
  const view = await mountMap(t, {
    checkLayer() {
      started.resolve();
      return check.promise;
    },
  });
  let pending;
  await act(async () => {
    pending = view.change({ ...map, sourceId: "hill" });
    await started.promise;
  });
  await view.render({ offline: true });
  await view.render({ offline: false });
  await act(async () => {
    check.resolve({ wholeBody: false });
    await pending;
  });
  assert.deepEqual(view.frames(), []);
  assert.equal(view.map().sourceId, "road");
});

test("a disconnected slot or empty selection cannot become a Show destination", () => {
  const { snapshot, screens } = table();
  screens[0].phase = "pairing";
  const status = snapshot();
  assert.equal(showSnapshot(status, []), undefined);
  assert.equal(showSnapshot(status, [1]), undefined);
  assert.equal(showSnapshot(status, [2]).destination, 2);
});

test("Now playing ignores live copy save status when switching scenes", () => {
  const { snapshot, screens } = table();
  const group = showSnapshot(snapshot(), [1, 2]);
  screens[0].variant = "one";
  screens[1].variant = "two";
  assert.equal(showSnapshot(snapshot(), [1, 2]).key, group.key);

  screens[1].variant = "one";
  const single = showSnapshot(snapshot(), [1]);
  screens[0].display = "sending";
  assert.equal(showSnapshot(snapshot(), [1]).key, single.key);
});

test("a Show stays tied to the selected playback, pairings and revisions", () => {
  const { snapshot, screens } = table();
  const receipt = (targets = [1, 2]) => showSnapshot(snapshot(), targets);
  const before = receipt();
  screens[1].playback.seq++;
  assert.equal(
    receipt([2, 1]).key,
    before.key,
    "volume or summary order is independent",
  );
  assert.notEqual(receipt([1]).key, before.key);
  for (const patch of [
    { revision: 9 },
    { pairingRevision: 12 },
    { playback: { id: "another" } },
    { mediaShow: "another" },
    { pendingPlayback: { id: "waiting" } },
  ]) {
    const old = screens[0];
    screens[0] = { ...old, ...patch };
    assert.notEqual(receipt().key, before.key);
    screens[0] = old;
  }
});

test("private inspection leaves the editor's approval and the active control session alone", async () => {
  const { controller, run, status, commands } = table(1);
  await run(preview);
  const approval = controller.state.getState().preview;
  const active = {
    origin: scene,
    confirmed: scene,
    proof: "active",
    destination: 0,
  };
  controller.state.setState({ liveEdit: active });
  const privatePreview = await controller.inspect(
    status(),
    { scene: { ...scene, id: "another" } },
    0,
  );
  assert.equal(privatePreview.proof, "approved");
  assert.equal(controller.state.getState().preview, approval);
  assert.equal(controller.state.getState().liveEdit, active);
  assert.deepEqual(
    commands.map((c) => [c.action, c.target]),
    [
      ["preview", 1],
      ["preview", 0],
    ],
  );
});

test("Blank immediately retires a private preview racing the host reply", async () => {
  const ready = Promise.withResolvers();
  const { controller, status, commands } = table(1, {
    before: (cmd) => (cmd.action === "preview" ? ready.promise : undefined),
  });
  const pending = controller.inspect(status(), preview.source, 0);
  await controller.blank(status(), 0);
  ready.resolve();
  await assert.rejects(pending, /changed/);
  assert.deepEqual(
    commands.filter((c) => c.action !== "status").map((c) => c.action),
    ["preview", "blank"],
  );
});

test("switch review ignores temporary variants and still binds each private roll", () => {
  const { screens, snapshot } = table(1);
  const inspect = (target, roll) => switchLoss(snapshot(), target, roll);
  const one = inspect(1);
  const both = inspect(0);
  for (const screen of screens) screen.variant = "copy";
  assert.deepEqual(inspect(0), both);
  assert.deepEqual(inspect(1), one);
  screens[1].variant = "different";
  assert.deepEqual(inspect(0), both);
  for (const patch of [
    { pendingPlayback: { id: "next" } },
    { background: true },
    { display: "sending" },
  ]) {
    screens[1] = { ...screens[1], ...patch };
    assert.deepEqual(
      inspect(1),
      one,
      "An unaddressed TV cannot block switching",
    );
  }
  assert.equal(inspect(1, "roll-one").pending, true);
  assert.equal(one.pending, false);
  assert.notEqual(inspect(1, "roll-one").key, inspect(1, "roll-two").key);
});

test("clock approval survives ticking but changes on pause, reset and clock replacement", () => {
  const { screens, snapshot } = table(1);
  const clock = {
    id: "clock",
    number: 1,
    durationMs: 60000,
    remainingMs: 60000,
    untilMs: null,
  };
  screens[0].countdowns = [clock];
  const key = () => switchLoss(snapshot(), 0).key;
  const idle = key();
  assert.equal(clocksAtRisk(screens, 300).length, 0);
  clock.untilMs = 60300;
  screens[0].countdownSeq = 1;
  const running = key();
  assert.notEqual(running, idle);
  assert.equal(clocksAtRisk(screens, 300).length, 1);
  clock.remainingMs = 55000;
  assert.equal(key(), running);
  assert.equal(clocksAtRisk(screens, 60300).length, 0);
  clock.untilMs = null;
  const paused = key();
  assert.notEqual(paused, running);
  assert.equal(clocksAtRisk(screens, 60300).length, 1);
  clock.id = "new";
  assert.notEqual(key(), paused);
  clock.id = "clock";
  screens[0].countdownSeq++;
  assert.notEqual(key(), paused);
  clock.remainingMs = clock.durationMs;
  assert.equal(clocksAtRisk(screens, 60300).length, 0);
});

test("only an identical proposal on the exact audience can be replaced", () => {
  const { snapshot, screens } = table();
  screens[0].pendingPlayback = { id: "buffering", sceneId: "road" };
  assert.equal(pendingSwitch(snapshot(), [1]).id, "buffering");
  assert.equal(pendingSwitch(snapshot(), [1, 2]), undefined);
  screens[1].pendingPlayback = { id: "other", sceneId: "road" };
  assert.equal(pendingSwitch(snapshot(), [1, 2]), undefined);
  screens[1].pendingPlayback = { id: "buffering", sceneId: "ferry" };
  assert.equal(pendingSwitch(snapshot(), [1, 2]), undefined);
  screens[1].pendingPlayback = { id: "buffering", sceneId: "road" };
  assert.equal(pendingSwitch(snapshot(), [1]), undefined);
  assert.equal(pendingSwitch(snapshot(), [2, 1]).id, "buffering");
});

test("recovery retires the attempted Show proof while preserving an older proposal at the same revision", async () => {
  for (const [selected, target] of [
    [1, 0],
    [1, 2],
    [0, 2],
  ]) {
    const { snapshot, screens } = table(selected);
    for (const seat of screens)
      if (!target || seat.target === target)
        seat.pendingPlayback = { id: "older", sceneId: "ferry" };
    const requests = [];
    const host = (selection) => ({
      ...snapshot(selection),
      supersedePlayback: true,
    });
    const retirements = [undefined, 1, host(target).revision];
    const controller = createScreenController(
      async (cmd) => {
        requests.push(cmd);
        if (cmd.action === "show") throw Error("lost Show reply");
        const reply = host(cmd.target);
        if (cmd.action === "cancelShow")
          reply.cancelledRevision = retirements.shift();
        return reply;
      },
      async () => assert.fail("Quick Show must not flush a draft"),
    );
    controller.state.setState({ status: host(selected) });
    const scope = {
      target,
      valid: () => true,
      approval: {
        source: { scene, supersedePlaybackId: "older" },
        proof: "replacement",
      },
    };
    const result = await controller.run(host(selected), show, scope);
    assert.equal(result, undefined);
    assert.equal(
      controller.state.getState().uncertain,
      true,
      "Missing cancellation receipt",
    );
    await controller.poll();
    assert.equal(
      controller.state.getState().uncertain,
      true,
      "Wrong cancellation receipt",
    );
    await controller.poll();
    const { status, uncertain } = controller.state.getState();
    assert.equal(uncertain, false);
    assert.equal(status.target, selected);
    assert.equal(status.revision, host(selected).revision);
    assert.deepEqual(status.screens, host(selected).screens);
    assert.deepEqual(
      requests.filter((c) => c.action === "cancelShow"),
      Array(3).fill({
        action: "cancelShow",
        epoch: "test",
        target,
        revision: host(target).revision,
        proof: "replacement",
      }),
    );
  }
});
