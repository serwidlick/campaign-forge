import test from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./load-module.mjs";

const { createScreenController } = await loadModule(
  "/src/features/table/screen-controller.ts",
);
const settle = () => new Promise((resolve) => setImmediate(resolve));

function host(t, intercept = () => {}) {
  const commands = [];
  let now = 100;
  t.mock.method(performance, "now", () => now);
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const screens = [1, 2].map((target) => ({
    target,
    phase: "connected",
    display: "showing",
    liveEligibility: "ready",
    revision: target,
    pairingRevision: target,
    presentationId: "one",
    sceneId: "inn",
    dimensions: [1280, 720],
    tableMarks: true,
  }));
  const scene = {
    id: "inn",
    name: "Inn",
    canvas: [16, 9],
    items: [{ kind: "map", sourceId: "map", rect: [0, 0, 1, 1] }],
  };
  const status = (target = 2) => ({
    ...screens[target === 0 ? 0 : target - 1],
    target,
    epoch: "a",
    revision:
      target === 0
        ? screens[0].revision + screens[1].revision
        : screens[target - 1].revision,
    groupRevision: screens[0].revision + screens[1].revision,
    screens: structuredClone(screens),
    markOwnership: true,
  });
  const controller = createScreenController(async (input) => {
    commands.push(input);
    const target = input.target ?? 1;
    const override = intercept(input);
    if (override) return override;
    if (input.action === "beginTool")
      return { ...status(target), toolProof: "mark" + commands.length };
    if (input.action === "editLive")
      return { ...status(target), live: scene, liveProof: "layout" };
    if (input.action === "updateLive") {
      for (const s of screens) if (!target || s.target === target) s.revision++;
      return {
        ...status(target),
        liveProof: "layout-" + status(target).revision,
      };
    }
    return status(target);
  });
  const refresh = () => controller.state.setState({ status: status() });
  refresh();
  t.after(() => controller.stopTool());
  const tick = async (ms) => {
    now += ms;
    t.mock.timers.tick(ms);
    await settle();
  };
  return { screens, scene, controller, status, commands, refresh, tick };
}

test("tool destinations ignore the private editor selection and its mark capabilities", async (t) => {
  const { controller, commands, screens, refresh } = host(t);
  screens[1].tableMarks = false;
  refresh();
  controller.setTool({ kind: "ping" }, 1);
  await settle();
  controller.point([0.4, 0.3], { kind: "ping" });
  assert.equal(commands[0].action, "beginTool");
  assert.equal(commands[1].action, "pointer");
  assert.ok(commands.every((c) => c.target === 1 && c.revision === 1));
  assert.equal(commands[1].proof, "mark1");
  assert.equal(
    commands[1].sample.id,
    controller.toolFeedback.getState().sampleId,
  );
  assert.equal(controller.state.getState().status.target, 2);
  assert.equal(controller.state.getState().liveEdit, null);
  controller.stopTool("edit");
  assert.equal(commands.length, 2);
  controller.stopTool("monitor");
  assert.equal(commands[2].sample.op, "release");
  controller.setTool({ kind: "ink" }, 0);
  controller.setTool({ kind: "ping" }, 2);
  assert.equal(commands.length, 3);
});

test("an all-TV map session cannot redirect a single ping, and survives the monitor stopping", async (t) => {
  const { controller, commands, status } = host(t);
  await controller.startLive(status(), async () => () => true, undefined, {
    target: 0,
    signal: new AbortController().signal,
  });
  const map = controller.state.getState().liveEdit;
  assert.equal(map.destination, 0);
  controller.setTool({ kind: "ping" }, 1);
  await settle();
  controller.point([0.3, 0.1], { kind: "ping" });
  controller.stopTool("monitor");
  assert.equal(controller.state.getState().liveEdit, map);
  assert.deepEqual(
    commands.map((c) => [c.action, c.target]),
    [
      ["editLive", 0],
      ["beginTool", 1],
      ["pointer", 1],
      ["pointer", 1],
    ],
  );
});

test("a new Show, changed audience or stale picture cancels outstanding gestures without replay", async (t) => {
  const { screens, controller, refresh, commands, tick } = host(t);
  for (const change of [
    () => screens[1].pairingRevision++,
    () => screens[0].revision++,
    () => (screens[1].presentationId = "other"),
    () => (screens[0].pendingPlayback = { id: "next" }),
  ]) {
    controller.setTool({ kind: "ink" }, 0);
    await settle();
    controller.point([0.1, 0.2], { kind: "ink", path: [[0.1, 0.2]] });
    assert.ok(controller.toolFeedback.getState());
    change();
    refresh();
    assert.equal(controller.state.getState().activeTool, undefined);
    assert.equal(controller.toolFeedback.getState(), undefined);
    assert.equal(commands.at(-1).sample.op, "release");
    const count = commands.length;
    await tick(2500);
    assert.equal(commands.length, count);
    screens[1].presentationId = "one";
    refresh();
  }
});

test("a cancelled activation cannot steal the next one or draw late", async (t) => {
  const late = Promise.withResolvers();
  const { controller, commands, status } = host(
    t,
    (input) => input.tool === "ink" && late.promise,
  );
  controller.setTool({ kind: "ink" }, 1);
  controller.setTool({ kind: "ping" }, 1);
  controller.point([0.5, 0.5], { kind: "ink", path: [[0.5, 0.5]] });
  late.resolve({ ...status(1), toolProof: "old" });
  await settle();
  assert.deepEqual(
    commands.map((c) => c.tool || c.sample.op),
    ["ink", "release", "ping"],
  );
  assert.equal(commands[1].proof, "old");
  assert.equal(controller.state.getState().activeTool.tool.kind, "ping");
  assert.equal(controller.state.getState().activeTool.ready, true);
});

test("a refused sample rolls back optimistic feedback, an idle tool renews without replaying marks", async (t) => {
  let fail = false;
  const { controller, commands, tick } = host(t, (input) => {
    if (fail && input.sample?.op === "send") throw Error("Lost grant");
  });
  controller.setTool({ kind: "ping" }, 1);
  await settle();
  controller.point([0, 0], { kind: "ping" });
  await settle();
  await tick(500);
  assert.equal(commands.at(-1).sample.op, "renew");
  assert.equal(commands.filter((c) => c.mark).length, 1);
  fail = true;
  controller.point([0, 0], { kind: "ping" });
  await settle();
  assert.equal(controller.state.getState().activeTool, undefined);
  assert.equal(controller.toolFeedback.getState(), undefined);
  assert.match(controller.state.getState().toolError.message, /Lost grant/);
});

test("the editor can resume its timer on its own redraw, with the same deadline and a new proof", async (t) => {
  const { controller, commands, status, tick, scene } = host(t);
  await controller.startLive(status(), async () => () => true);
  const timer = { kind: "timer", until: performance.now() + 3000 };
  controller.setTool(timer);
  await settle();
  await tick(1000);
  await controller.updateLive(scene, {
    ...scene,
    items: [{ kind: "text", text: "new", rect: [0, 0, 1, 1] }],
  });
  await settle();
  assert.equal(controller.state.getState().activeTool.tool, timer);
  await tick(40); // The sender coalesces samples at 30 Hz across grants.
  const proofs = commands
    .filter((c) => c.mark?.kind === "timer")
    .map((c) => c.proof);
  assert.equal(new Set(proofs).size, 2);
  assert.equal(commands.at(-1).mark.seconds, 2);
  await tick(500);
  await tick(500);
  await tick(500);
  await tick(500);
  assert.equal(controller.state.getState().activeTool, undefined);
  assert.equal(commands.at(-1).sample.op, "release");
  assert.equal(controller.state.getState().liveEdit.proof, "layout-3");
});

const pan = (controller, scene, x) =>
  controller.updateLive(
    scene,
    {
      ...scene,
      items: [{ ...scene.items[0], view: { center: [x, 0.5], zoom: 2 } }],
    },
    true,
  );

for (const target of [1, 0, undefined]) {
  const audience =
    target === undefined ? "in Edit" : target ? "on TV 1" : "on both TVs";
  test(`a map frame rotates the timer grant ${audience} without interrupting it`, async (t) => {
    const previousSample = Promise.withResolvers();
    const { controller, commands, status, screens, tick, scene } = host(
      t,
      (cmd) => {
        if (cmd.mark && cmd.sample.seq === 2) return previousSample.promise;
        if (cmd.action !== "updateLive") return;
        for (const screen of screens)
          if (!cmd.target || screen.target === cmd.target) screen.revision++;
        const next = status(cmd.target);
        return {
          ...next,
          liveProof: "layout-" + next.revision,
          toolProof: "rotated-" + next.revision,
        };
      },
    );
    const editing = target === undefined;
    await controller.startLive(
      status(),
      async () => () => true,
      undefined,
      editing ? undefined : { target: 0 },
    );
    const timer = { kind: "timer", until: performance.now() + 3000 };
    controller.setTool(timer, target);
    await settle();
    const notReady = [];
    controller.state.subscribe(({ activeTool }) => {
      if (!activeTool?.ready) notReady.push(activeTool);
    });
    for (const [x, seconds] of [
      [0.4, 2],
      [0.3, 1],
    ]) {
      await tick(1000);
      const previous = commands.at(-1).proof;
      await pan(controller, scene, x);
      const frame = commands.findLast((cmd) => cmd.action === "updateLive");
      assert.deepEqual(frame.timer, { target: target ?? 2, proof: previous });
      // The previous heartbeat was still in flight when the frame arrived.
      if (seconds === 2) previousSample.reject(Error("Old picture"));
      await tick(40);
      const sample = commands.at(-1);
      assert.equal(sample.target, target ?? 2);
      assert.equal(sample.proof, "rotated-" + status(frame.target).revision);
      assert.equal(sample.revision, status(target).revision);
      assert.equal(sample.mark.seconds, seconds);
      assert.equal(controller.state.getState().activeTool.tool, timer);
      assert.equal(controller.state.getState().status.toolProof, undefined);
    }
    assert.deepEqual(notReady, []);
    assert.equal(
      commands.filter((cmd) => cmd.action === "beginTool").length,
      1,
    );
    await tick(920);
    assert.equal(controller.state.getState().activeTool, undefined);
    assert.equal(commands.at(-1).sample.op, "release");
    assert.equal(commands.at(-1).proof, commands.at(-2).proof);
  });
}

for (const mixed of [false, true]) {
  test(`two fast battle pans preserve the same timer deadline ${mixed ? "alongside map and turn order" : "on their own"}`, async (t) => {
    const { controller, commands, status, screens, tick, scene } = host(
      t,
      (cmd) => {
        if (cmd.action !== "updateLive") return;
        for (const screen of screens)
          if (!cmd.target || screen.target === cmd.target) screen.revision++;
        const next = status(cmd.target);
        return {
          ...next,
          liveProof: "layout-" + next.revision,
          toolProof: "rotated-" + next.revision,
        };
      },
    );
    const board = {
      ...scene.items[0],
      id: "board",
      kind: "battle",
      sourceId: "fight",
    };
    const rest = mixed
      ? [scene.items[0], { ...board, kind: "initiative", id: "order" }]
      : [];
    scene.items = [board, ...rest];
    await controller.startLive(status(), async () => () => true);
    const timer = { kind: "timer", until: performance.now() + 3000 };
    controller.setTool(timer);
    await settle();
    for (const x of [0.4, 0.3]) {
      await tick(40);
      const previous = commands.at(-1).proof;
      await controller.updateLive(
        scene,
        {
          ...scene,
          items: [{ ...board, view: { center: [x, 0.5], zoom: 2 } }, ...rest],
        },
        true,
      );
      const sent = commands.findLast((cmd) => cmd.action === "updateLive");
      assert.deepEqual(sent.timer, { target: 2, proof: previous });
      assert.equal(controller.state.getState().activeTool.tool, timer);
    }
    assert.equal(
      commands.filter((cmd) => cmd.action === "beginTool").length,
      1,
    );
    await tick(2920);
    assert.equal(controller.state.getState().activeTool, undefined);
  });
}

for (const stop of ["stopTool", "stopLive"]) {
  test(`${stop} during a group pan releases the returned timer grant on the original TV`, async (t) => {
    const redraw = Promise.withResolvers();
    const { controller, commands, status, screens, scene, tick } = host(
      t,
      (cmd) => (cmd.action === "updateLive" ? redraw.promise : undefined),
    );
    controller.setTool({ kind: "timer", until: performance.now() + 3000 }, 1);
    await settle();
    await controller.startLive(status(), async () => () => true, undefined, {
      target: 0,
    });
    const moving = pan(controller, scene, 0.45);
    controller[stop]();
    for (const screen of screens) screen.revision++;
    redraw.resolve({ ...status(0), liveProof: "layout-5", toolProof: "late" });
    await moving;
    await tick(600);
    assert.equal(controller.state.getState().activeTool, undefined);
    const late = commands.filter((cmd) => cmd.proof === "late");
    assert.equal(late.length, 1);
    assert.equal(late[0].sample.op, "release");
    assert.equal(late[0].target, 1);
    assert.equal(late[0].revision, status(1).revision);
  });
}

for (const [map, target] of [
  [1, 1],
  [0, 1],
  [0, 0],
]) {
  test(`monitor timer on target ${target} follows its own map on ${map} until the original deadline`, async (t) => {
    const { controller, commands, status, tick, scene } = host(t);
    const timer = { kind: "timer", until: performance.now() + 3000 };
    controller.setTool(timer, target);
    await settle();
    await controller.startLive(status(), async () => () => true, undefined, {
      target: map,
    });
    for (const [x, seconds] of [
      [0.45, 2],
      [0.4, 1],
    ]) {
      await tick(1000);
      await pan(controller, scene, x);
      await tick(40);
      const { activeTool } = controller.state.getState();
      assert.equal(activeTool?.tool, timer);
      assert.equal(activeTool.source, "monitor");
      assert.equal(activeTool.ready, true);
      assert.equal(commands.at(-1).revision, status(target).revision);
      assert.equal(commands.at(-1).mark.seconds, seconds);
    }
    const samples = commands.filter((c) => c.mark?.kind === "timer");
    assert.ok(samples.every((c) => c.target === target));
    assert.equal(new Set(samples.map((c) => c.proof)).size, 3);
    await tick(920);
    assert.equal(controller.state.getState().activeTool, undefined);
    assert.equal(commands.at(-1).sample.op, "release");
  });
}

test("a stale heartbeat during the monitor's own map paint can only resume after confirmation", async (t) => {
  const redraw = Promise.withResolvers();
  const { controller, commands, status, screens, scene, tick, refresh } = host(
    t,
    (cmd) => {
      if (cmd.action === "updateLive") return redraw.promise;
      if (cmd.mark && cmd.revision === 1 && screens[0].revision > 1)
        throw Error("Old picture");
    },
  );
  controller.setTool({ kind: "timer", until: performance.now() + 60000 }, 1);
  await settle();
  await controller.startLive(status(), async () => () => true, undefined, {
    target: 1,
  });
  const painting = pan(controller, scene, 0.45);
  screens[0].revision++;
  await tick(500);
  assert.equal(commands.at(-1).mark.kind, "timer");
  assert.equal(commands.at(-1).revision, 1);
  redraw.resolve({ ...status(1), liveProof: "moved" });
  await painting;
  await tick(40);
  assert.equal(commands.at(-1).mark.kind, "timer");
  assert.equal(commands.at(-1).revision, 2);
  // A poll reporting another GM's camera change has no new live proof.
  screens[0].revision++;
  refresh();
  assert.equal(controller.state.getState().activeTool, undefined);
  await tick(1000);
  assert.equal(commands.at(-1).sample.op, "release");
  assert.equal(commands.filter((c) => c.action === "beginTool").length, 2);
});

test("following a link to a different map ends the monitor timer", async (t) => {
  const { controller, status, commands, scene } = host(t);
  await controller.startLive(status(), async () => () => true, undefined, {
    target: 1,
  });
  controller.setTool({ kind: "timer", until: performance.now() + 60000 }, 1);
  await settle();
  await controller.updateLive(scene, {
    ...scene,
    items: [{ ...scene.items[0], sourceId: "town" }],
  });
  assert.equal(controller.state.getState().activeTool, undefined);
  assert.equal(commands.at(-1).sample.op, "release");
  assert.equal(
    commands.find((cmd) => cmd.action === "updateLive").timer,
    undefined,
  );
});

test("a delayed map grant cannot revive a timer after its deadline", async (t) => {
  const delayed = Promise.withResolvers();
  const { controller, status, commands, scene, tick } = host(t, (cmd) =>
    cmd.action === "beginTool" && cmd.revision === 2
      ? delayed.promise
      : undefined,
  );
  await controller.startLive(status(), async () => () => true, undefined, {
    target: 1,
  });
  controller.setTool({ kind: "timer", until: performance.now() + 1000 }, 1);
  await settle();
  await pan(controller, scene, 0.45);
  assert.equal(controller.state.getState().activeTool.ready, false);
  await tick(1000);
  assert.equal(controller.state.getState().activeTool, undefined);
  delayed.resolve({ ...status(1), toolProof: "late" });
  await settle();
  assert.deepEqual(
    commands.filter((c) => c.proof === "late").map((c) => c.sample.op),
    ["release"],
  );
});

for (const kind of ["pointer", "timer"]) {
  test(
    "rapid confirmed edits keep the " + kind + " through a delayed tool grant",
    async (t) => {
      const delayed = Promise.withResolvers();
      const { controller, status, commands, scene, tick } = host(t, (cmd) =>
        cmd.action === "beginTool" && cmd.revision === 3
          ? delayed.promise
          : undefined,
      );
      await controller.startLive(status(), async () => () => true);
      const tool =
        kind === "timer"
          ? { kind, until: performance.now() + 60000 }
          : { kind };
      controller.setTool(tool);
      await settle();
      if (kind === "pointer") controller.point([0.33, 0.4]);
      const draw = (text) =>
        controller.updateLive(scene, {
          ...scene,
          items: [{ kind: "text", text, rect: [0, 0, 1, 1] }],
        });
      await draw("first");
      await settle();
      const pending = { ...status(), toolProof: "delayed" };
      assert.equal(controller.state.getState().activeTool.ready, false);
      await draw("second");
      await draw("latest");
      await tick(1100);
      assert.equal(controller.state.getState().activeTool?.tool, tool);
      delayed.resolve(pending);
      await settle();
      assert.equal(controller.state.getState().activeTool?.ready, true);
      assert.deepEqual(
        commands.filter((c) => c.action === "beginTool").map((c) => c.revision),
        [2, 3, 5],
      );
      assert.deepEqual(
        commands.filter((c) => c.proof === "delayed").map((c) => c.sample.op),
        ["release"],
      );
      const resumed = commands.filter((c) => c.sample?.op === "send").at(-1);
      assert.equal(resumed.revision, 5);
      if (kind === "pointer") assert.deepEqual(resumed.point, [0.33, 0.4]);
      else assert.equal(resumed.mark.seconds, 59);
    },
  );
}

async function monitorSession(t, tool, intercept, target = 1) {
  const session = host(t, intercept);
  const { controller, scene, screens, refresh, status } = session;
  for (const screen of screens)
    Object.assign(screen, { sceneControls: true, sceneSteps: true });
  refresh();
  controller.setTool(tool, target);
  await settle();
  await controller.startLive(status(), async () => () => true, undefined, {
    target: 0,
  });
  const step = (kind) =>
    controller.updateLive(scene, scene, false, undefined, { kind, id: "item" });
  return { ...session, step };
}

for (const target of [1, 0]) {
  test(`monitor target ${target} waits for its own receipt through a mixed sending/showing group`, async (t) => {
    const painting = Promise.withResolvers();
    const tool = { kind: "pointer" };
    const { controller, commands, screens, refresh, step, tick, status } =
      await monitorSession(
        t,
        tool,
        (cmd) => (cmd.action === "updateLive" ? painting.promise : undefined),
        target,
      );
    const point = [0.4, 0.2];
    controller.point(point);
    const updating = step("next");
    for (const screen of screens) screen.revision++;
    screens[0].display = "sending";
    delete screens[0].liveEligibility;
    refresh();
    assert.equal(controller.state.getState().activeTool?.tool, tool);
    controller.point([0.9, 0.8]);
    controller.setTool({ kind: "ink" }, target);
    screens[0].display = "showing";
    screens[0].liveEligibility = "ready";
    refresh();
    await tick(100);
    assert.equal(commands.at(-1).action, "updateLive");
    assert.deepEqual(controller.toolFeedback.getState().point, point);
    painting.resolve({ ...status(0), liveProof: "confirmed" });
    await updating;
    await settle();
    assert.equal(controller.state.getState().activeTool?.ready, true);
    assert.equal(commands.at(-1).target, target);
    assert.equal(commands.at(-1).revision, status(target).revision);
    assert.deepEqual(commands.at(-1).point, point);
    assert.equal(
      commands.some((cmd) => cmd.sample?.op === "release"),
      false,
    );
  });
}

for (const change of ["progress", "dice", "next", "day", "camera"]) {
  test(`a monitor pointer survives ${change} without drawing on a pending grant`, async (t) => {
    const grant = Promise.withResolvers();
    const tool = { kind: "pointer" };
    const { controller, commands, status, scene, step, tick } =
      await monitorSession(t, tool, (cmd) =>
        cmd.action === "beginTool" && cmd.revision === 2
          ? grant.promise
          : undefined,
      );
    const point = [0.25, 0.8];
    controller.point(point);
    const feedback = controller.toolFeedback.getState();
    if (change === "camera") await pan(controller, scene, 0.4);
    else if (change === "progress" || change === "dice") {
      const item = {
        id: "item",
        kind: change,
        rect: [0, 0, 1, 1],
        ...(change === "progress"
          ? { progress: { value: 1, total: 6 } }
          : { dice: { sides: 6, values: [1] } }),
      };
      scene.items = [item];
      const next =
        change === "progress"
          ? { ...item, progress: { value: 2, total: 6 } }
          : { ...item, dice: { sides: 6, values: [3] } };
      await controller.updateLive(scene, { ...scene, items: [next] });
    } else {
      // No map on the screen. A step leaves the editable layout unchanged.
      scene.items = [
        { kind: change === "day" ? "date" : "initiative", id: "item" },
      ];
      await step(change);
    }
    assert.equal(controller.state.getState().activeTool?.tool, tool);
    assert.equal(controller.state.getState().activeTool.ready, false);
    controller.point([0.9, 0.9]);
    await tick(200);
    assert.equal(controller.toolFeedback.getState(), feedback);
    assert.equal(commands.at(-1).action, "beginTool");
    assert.equal(commands.at(-1).revision, 2);
    grant.resolve({ ...status(1), toolProof: "fresh" });
    await settle();
    assert.equal(controller.state.getState().activeTool.ready, true);
    assert.deepEqual(commands.at(-1).point, point);
    assert.equal(commands.at(-1).proof, "fresh");
    assert.equal(commands.at(-1).target, 1);
    assert.equal(
      commands.some((c) => c.sample?.op === "release"),
      false,
    );
  });
}

test("leaving the monitor during a grant clears the point without deselecting the pointer", async (t) => {
  const grant = Promise.withResolvers();
  const { controller, commands, status, step } = await monitorSession(
    t,
    { kind: "pointer" },
    (cmd) =>
      cmd.action === "beginTool" && cmd.revision === 2
        ? grant.promise
        : undefined,
  );
  controller.point([0.2, 0.8]);
  await step("next");
  controller.point(null);
  grant.resolve({ ...status(1), toolProof: "fresh" });
  await settle();
  assert.equal(controller.state.getState().activeTool?.ready, true);
  assert.equal(controller.toolFeedback.getState(), undefined);
  assert.equal(
    commands.some((cmd) => cmd.proof === "fresh" && cmd.point),
    false,
  );
});

for (const end of ["stop", "expiry", "changed show"]) {
  test(`a delayed monitor pointer grant cannot resume after ${end}`, async (t) => {
    const grant = Promise.withResolvers();
    const { controller, commands, status, step, tick, screens, refresh } =
      await monitorSession(t, { kind: "pointer" }, (cmd) =>
        cmd.action === "beginTool" && cmd.revision === 2
          ? grant.promise
          : undefined,
      );
    controller.point([0.2, 0.8]);
    await step("next");
    const reply = { ...status(1), toolProof: "late" };
    if (end === "stop") controller.stopTool("monitor");
    else if (end === "expiry") await tick(2100);
    else {
      screens[0].presentationId = "other";
      refresh();
    }
    grant.resolve(reply);
    await settle();
    assert.equal(controller.state.getState().activeTool, undefined);
    assert.equal(controller.toolFeedback.getState(), undefined);
    assert.deepEqual(
      commands
        .filter((cmd) => cmd.proof === "late")
        .map((cmd) => cmd.sample.op),
      ["release"],
    );
  });
}

test("runtime steps rotate only the selected timer grant and preserve its deadline without a map", async (t) => {
  const timer = { kind: "timer", until: 3100 };
  const { controller, commands, screens, scene, status, step, tick } =
    await monitorSession(t, timer, (cmd) => {
      if (cmd.action !== "updateLive") return;
      for (const screen of screens) screen.revision++;
      return {
        ...status(0),
        liveProof: "live-" + cmd.sceneStep.kind,
        toolProof: "timer-" + cmd.sceneStep.kind,
      };
    });
  scene.items = [{ kind: "initiative", id: "item" }];
  let proof = commands.find((cmd) => cmd.mark)?.proof;
  for (const kind of ["start", "next", "previous", "day"]) {
    await tick(500);
    await step(kind);
    await tick(40);
    const cmd = commands.findLast((cmd) => cmd.action === "updateLive");
    assert.deepEqual(cmd.timer, { target: 1, proof });
    assert.equal(controller.state.getState().activeTool?.tool, timer);
    proof = "timer-" + kind;
    assert.equal(commands.at(-1).proof, proof);
    assert.equal(commands.at(-1).target, 1);
  }
  await tick(1000);
  assert.equal(controller.state.getState().activeTool, undefined);
  assert.equal(commands.at(-1).sample.op, "release");
});

// A control can inherit the timer only with the new grant for this frame.
// A caption is a reviewed change even when every source ID stays identical.
for (const outcome of ["accepted", "no grant", "caption"]) {
  test(
    "timer authority across a Now playing change · " + outcome,
    async (t) => {
      const { controller, commands, scene, screens, status, tick, refresh } =
        host(t, (cmd) => {
          if (cmd.action !== "updateLive") return;
          for (const screen of screens) screen.revision++;
          return {
            ...status(0),
            liveProof: "next",
            toolProof: outcome === "accepted" ? "rotated" : undefined,
          };
        });
      const item =
        outcome === "caption"
          ? { kind: "text", id: "item", rect: [0, 0, 1, 1], text: "Old" }
          : {
              kind: "progress",
              id: "item",
              rect: [0, 0, 1, 1],
              progress: { value: 2, total: 6 },
            };
      scene.items = [item];
      for (const screen of screens) screen.sceneControls = true;
      refresh();
      const timer = { kind: "timer", until: performance.now() + 3000 };
      controller.setTool(timer, 1);
      await settle();
      await controller.startLive(status(), async () => () => true, undefined, {
        target: 0,
      });
      await tick(1000);
      const next =
        outcome === "caption"
          ? { ...item, text: "Changed" }
          : { ...item, progress: { value: 3, total: 6 } };
      await controller.updateLive(
        scene,
        { ...scene, items: [next] },
        false,
        outcome === "caption" ? "review" : undefined,
      );
      const cmd = commands.findLast((c) => c.action === "updateLive");
      assert.equal(cmd.sceneControls, true);
      assert.equal(cmd.timer?.target, outcome === "caption" ? undefined : 1);
      assert.equal(
        controller.state.getState().activeTool?.tool,
        outcome === "accepted" ? timer : undefined,
      );
      assert.equal(commands.filter((c) => c.action === "beginTool").length, 1);
      await tick(2000);
      assert.equal(controller.state.getState().activeTool, undefined);
    },
  );
}
