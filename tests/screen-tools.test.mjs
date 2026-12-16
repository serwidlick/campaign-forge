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
  const scene = { id: "inn", name: "Inn", canvas: [16, 9], items: [] };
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
