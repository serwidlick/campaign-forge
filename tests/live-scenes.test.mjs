import test from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./load-module.mjs";

const { createScreenController } = await loadModule(
  "/src/features/table/screen-controller.ts",
);
const original = {
  id: "inn",
  name: "Inn",
  canvas: [16, 9],
  notes: "GM only",
  items: [{ id: "caption", kind: "text", text: "Door", rect: [0, 0, 1, 1] }],
};
const edit = (text) => ({
  ...original,
  items: [{ ...original.items[0], text }],
});
const settle = () => new Promise((resolve) => setImmediate(resolve));

async function host(target = 1, sceneChecks = false) {
  const commands = [];
  const pending = [];
  let revision = 8;
  const dimensions = new Map();
  const snapshot = () => ({
    ...(sceneChecks && { sceneChecks }),
    target,
    epoch: "a",
    revision,
    phase: "connected",
    display: "showing",
    liveEligibility: "ready",
    tableMarks: true,
    screens: [1, 2].map((t) => ({
      target: t,
      phase: "connected",
      display: "showing",
      liveEligibility: "ready",
      revision,
      presentationId: "show-A",
      sceneId: "inn",
      dimensions: dimensions.get(t) ?? [1920, 1080],
    })),
  });
  const controller = createScreenController(
    async (request) => {
      commands.push(request);
      switch (request.action) {
        case "status":
          return { ...snapshot(), target: request.target ?? 1 };
        case "beginTool":
          return { ...snapshot(), toolProof: "tool" + revision };
        case "editLive":
          return {
            ...snapshot(),
            live: original,
            liveProof: "proof" + revision,
          };
        case "updateLive": {
          const next = Promise.withResolvers();
          pending.push(next);
          return next.promise;
        }
        case "blank":
          revision++;
          return { ...snapshot(), display: "blank" };
        case "cancelShow":
          if (request.revision === revision) {
            revision++;
            return { ...snapshot(), cancelledRevision: request.revision };
          }
          break;
      }
      return snapshot();
    },
    async () => {
      throw Error("A live edit must leave the active field focused");
    },
  );
  await controller.poll();
  if (target === 0) {
    // The initial status poll always addresses the first screen.
    await controller.select(controller.state.getState().status, 0);
  }
  const open = async () =>
    controller.startLive(snapshot(), async () => () => true);
  const paint = (change = (s) => s) => {
    revision++;
    pending
      .shift()
      .resolve({ ...change(snapshot()), liveProof: "proof" + revision });
  };
  const publish = (scene) => controller.updateLive(original, scene);
  return {
    controller,
    commands,
    open,
    publish,
    resize(tv = 1) {
      dimensions.set(tv, [800, 600]);
    },
    paint,
    pending,
    snapshot,
    otherGm() {
      revision++;
    },
  };
}

const editRejected = {
  code: "text",
  itemId: "caption",
  message: "Check the caption.",
};

test("a recoverable refusal keeps the same receipt and the latest corrected draft", async () => {
  const { controller, open, publish, pending, snapshot, commands, paint } =
    await host(1, true);
  await open();
  const rejected = publish(edit("1/"));
  assert.equal(commands.at(-1).sceneChecks, true);
  await publish(edit("1/2"));
  pending.shift().resolve({
    ...snapshot(),
    liveProof: "proof8",
    editRejected,
  });
  await rejected;
  assert.equal(controller.state.getState().liveEdit.confirmed, original);
  assert.equal(commands.at(-1).scene.items[0].text, "1/2");
  assert.equal(commands.at(-1).proof, "proof8");
  paint();
  await settle();
  assert.equal(
    controller.state.getState().liveEdit.confirmed.items[0].text,
    "1/2",
  );
  assert.equal(controller.state.getState().uncertain, false);
});

test("discarding a rejected edit clears only its own error without repainting", async () => {
  const { controller, open, publish, pending, snapshot, commands } = await host(
    1,
    true,
  );
  await open();
  const reject = async () => {
    const sending = publish(edit("1/"));
    pending
      .shift()
      .resolve({ ...snapshot(), liveProof: "proof8", editRejected });
    await sending;
    assert.equal(
      controller.state.getState().error,
      "Not sent · Check the caption.",
    );
  };
  await reject();
  await publish(edit("Door"));
  assert.equal(controller.state.getState().error, null);
  assert.equal(controller.state.getState().liveEdit.confirmed, original);
  await reject();
  controller.state.setState({ error: "Another command failed." });
  await publish(original);
  assert.equal(controller.state.getState().error, "Another command failed.");
  assert.equal(commands.filter((c) => c.action === "updateLive").length, 2);
});

test("an undo queued before rejection restores the confirmed picture without a warning", async () => {
  const { controller, open, publish, pending, snapshot, commands } = await host(
    1,
    true,
  );
  await open();
  const sending = publish(edit("1/"));
  await publish(original);
  pending.shift().resolve({ ...snapshot(), liveProof: "proof8", editRejected });
  await sending;
  const { liveEdit, error, busy } = controller.state.getState();
  assert.equal(liveEdit.proof, "proof8");
  assert.equal(error, null);
  assert.equal(busy, null);
  assert.equal(commands.filter((c) => c.action === "updateLive").length, 1);
});

test("Blank retires a delayed refusal and the correction waiting behind it", async () => {
  const { controller, open, publish, pending, snapshot, commands } = await host(
    1,
    true,
  );
  await open();
  const sending = publish(edit("1/"));
  await publish(edit("1/2"));
  const reply = { ...snapshot(), liveProof: "proof8", editRejected };
  await controller.blank(snapshot(), 1);
  pending.shift().resolve(reply);
  await sending;
  const { liveEdit, status, error } = controller.state.getState();
  assert.equal(liveEdit, null);
  assert.equal(status.display, "blank");
  assert.equal(error, null);
  assert.equal(commands.filter((c) => c.action === "updateLive").length, 1);
});

test("a superseded queued frame cannot be published after validation fails", async () => {
  const { controller, open, publish, commands, paint } = await host();
  await open();
  const inFlight = publish(edit("first"));
  await publish(edit("second"));
  controller.cancelQueuedFrame(original);
  paint();
  await inFlight;
  assert.equal(commands.filter((c) => c.action === "updateLive").length, 1);
  assert.equal(
    controller.state.getState().liveEdit.confirmed.items[0].text,
    "first",
  );
});

test("a rejection with an altered proof is never recoverable", async () => {
  const { controller, open, publish, pending, snapshot } = await host(1, true);
  await open();
  const request = publish(edit("1/"));
  pending.shift().resolve({
    ...snapshot(),
    liveProof: "changed",
    editRejected,
  });
  await request;
  assert.equal(controller.state.getState().liveEdit, null);
});

test("opening another TV checks the last live copy before the next status poll", async () => {
  const first = {
    target: 1,
    phase: "connected",
    display: "showing",
    liveEligibility: "ready",
    revision: 5,
    variant: "only-copy",
  };
  const second = {
    target: 2,
    phase: "connected",
    display: "showing",
    liveEligibility: "ready",
    revision: 6,
  };
  const seen = { ...second, epoch: "host", screens: [first, second] };
  const receipt = { epoch: seen.epoch, targets: [first] };
  const mirror = { ...first, target: 3, revision: 3 };
  for (const [other, recoverable] of [
    [null, false],
    [first, true],
    [mirror, true],
    [{ ...first, pairingRevision: 77 }, false],
    [{ ...first, revision: first.revision + 1 }, false],
    [{ ...first, display: "sending" }, false],
    [{ ...mirror, display: "sending" }, false],
    [{ ...first, phase: "closing" }, false],
    [{ ...first, variant: "new", revision: 7 }, false],
  ]) {
    const reply = { ...seen, screens: other ? [second, other] : [second] };
    const controller = createScreenController(async ({ action }) =>
      action === "editLive"
        ? { ...reply, live: original, liveProof: "proof" }
        : reply,
    );
    controller.state.setState({ status: seen });
    let opened = false;
    const pending = controller.startLive(
      seen,
      async () => () => {
        opened = true;
        return true;
      },
      receipt,
    );
    if (recoverable) {
      assert.equal(await pending, original);
      assert.equal(opened, true);
    } else {
      await assert.rejects(pending, /previous live copy/i);
      assert.equal(opened, false);
      assert.equal(controller.state.getState().liveEdit, null);
    }
  }
});

test("unconfirmed, whole-body and poster screens allow recovery without entering live", async () => {
  for (const state of [undefined, "wholeBody", "poster"]) {
    const commands = [];
    const status = {
      target: 1,
      epoch: "table",
      display: "showing",
      revision: 4,
      screens: [
        {
          target: 1,
          phase: "connected",
          revision: 4,
          display: "showing",
          sceneId: "inn",
          variant: "a",
          liveEligibility: state,
        },
      ],
    };
    const controller = createScreenController(async (cmd) => {
      commands.push(cmd.action);
      return {
        ...status,
        live: original,
      };
    });
    controller.state.setState({ status });
    await assert.rejects(
      controller.startLive(status, async () => () => true),
      state === "poster"
        ? /first frame only/i
        : /whole body|wait for the screen/i,
    );
    assert.equal(await controller.live(status, status.screens[0]), original);
    assert.deepEqual(commands, ["readLive"]);
    assert.equal(controller.state.getState().liveEdit, null);
  }
});

test("a pending media switch keeps the previous confirmation until the new picture arrives", async () => {
  const { displayRows, onScreens } = await loadModule(
    "/src/features/scenes/display-status.ts",
  );
  const { controller, snapshot, commands } = await host();
  const status = snapshot();
  const next = { id: "proposal", sceneId: "dock", name: "The dock" };
  for (const [index, screen] of status.screens.entries()) {
    screen.title = "Inn";
    screen.pendingPlayback = { ...next, status: index ? "ready" : "buffering" };
  }
  const rows = displayRows(status);
  assert.equal(rows[0].confirmed, "Inn");
  assert.equal(rows[0].pendingCue, "Buffering · The dock");
  assert.equal(rows[1].pendingCue, "Ready · The dock");
  assert.equal(onScreens(rows, "inn"), "Screen 1, Screen 2");
  assert.equal(onScreens(rows, "dock"), "");
  assert.equal(displayRows(status, true)[0].pendingCue, undefined);
  controller.state.setState({ status });
  await assert.rejects(
    controller.startLive(status, async () => () => true),
    /wait for the scene switch/i,
  );
  assert.ok(!commands.some((c) => c.action === "editLive"));
});

test("status rows distinguish two copies, tentative frames and a replacement pairing", async () => {
  const { displayRows, onScreens } = await loadModule(
    "/src/features/scenes/display-status.ts",
  );
  const one = {
    phase: "connected",
    target: 1,
    display: "showing",
    title: "Road",
    revision: 4,
    pairingRevision: 1,
    sceneId: "road",
    variant: null,
  };
  const two = { ...one, target: 2, variant: "different" };
  const status = { target: 2, epoch: "a", screens: [one, two] };
  const rows = displayRows(status);
  assert.equal(
    onScreens(rows, "road"),
    "Screen 1 · Saved, Screen 2 · Live only",
  );
  assert.equal(onScreens(displayRows(status, true), "road"), "");
  const pending = displayRows({
    ...status,
    screens: [
      one,
      {
        ...two,
        title: "Ferry",
        display: "sending",
        revision: 5,
        lastPaint: two,
      },
    ],
  });
  assert.equal(pending[1].confirmed, "Road");
  assert.equal(pending[1].proposal, "Ferry");
  assert.equal(pending[1].state, "Live only");
  assert.equal(onScreens(pending, "road"), "Screen 1 · Saved");
  const fresh = displayRows({
    ...status,
    screens: [{ ...one, pairingRevision: 7, display: "offline", title: null }],
  })[0];
  assert.notEqual(fresh.key, rows[0].key);
  assert.equal(fresh.confirmed, "No confirmation");
});

test("temporary empty captions do not replace the live picture or break its link", async () => {
  const { open, publish, commands, controller } = await host();
  await open();
  await publish(edit("  "));
  assert.equal(controller.state.getState().liveEdit.confirmed, original);
  assert.equal(
    commands.some((c) => c.action === "updateLive"),
    false,
  );
});

test("Stay or a screen change during Discard never replaces the private draft", async () => {
  const { controller, commands, snapshot, otherGm } = await host();
  assert.equal(
    await controller.startLive(snapshot(), async () => undefined),
    undefined,
  );
  const decision = Promise.withResolvers();
  const opening = controller.startLive(snapshot(), () => decision.promise);
  otherGm();
  await controller.poll();
  decision.resolve(() => assert.fail("must not replace the draft"));
  await assert.rejects(opening, /screen changed/i);
  assert.equal(controller.state.getState().liveEdit, null);
  assert.ok(commands.every((c) => c.action === "status"));
});

for (const interrupt of ["stopLive", "closePanel"]) {
  test(
    interrupt + " cancels a late Edit live response without opening the draft",
    async () => {
      const { snapshot } = await host();
      const status = snapshot();
      const late = Promise.withResolvers();
      const commands = [];
      const controller = createScreenController(async ({ action }) => {
        commands.push(action);
        if (action === "status") return status;
        if (commands.length === 2) return late.promise;
        return { ...status, live: original, liveProof: "fresh" };
      });
      await controller.poll();
      let opened = 0;
      const enter = () =>
        controller.startLive(status, async () => () => {
          opened++;
          return true;
        });
      const pending = enter();
      await settle();
      assert.deepEqual(commands, ["status", "editLive"]);
      // The workspace stops editing on Manage screens, then closes the panel
      // when returning to Scenes. Either event must retire a pending entry.
      controller[interrupt]();
      assert.equal(
        await Promise.race([pending, settle().then(() => "still waiting")]),
        undefined,
      );
      late.resolve({ ...status, live: original, liveProof: "stale" });
      await settle();
      assert.equal(opened, 0);
      assert.equal(controller.state.getState().liveEdit, null);
      await controller.updateLive(original, edit("Keep private"));
      assert.deepEqual(commands, ["status", "editLive"]);
      await enter();
      assert.equal(opened, 1);
      assert.equal(controller.state.getState().liveEdit.proof, "fresh");
    },
  );
}

test("opening Manage screens cancels Edit live during preparation without fetching a frame", async () => {
  const { controller, commands, snapshot } = await host();
  const decision = Promise.withResolvers();
  const pending = controller.startLive(snapshot(), () => decision.promise);
  controller.stopLive();
  controller.closePanel();
  decision.resolve(() => assert.fail("must not replace the draft"));
  assert.equal(await pending, undefined);
  assert.deepEqual(
    commands.map((c) => c.action),
    ["status"],
  );
});

test("reconnecting retires a pending live frame before accepting new commands", async () => {
  const { controller, commands, open, publish, pending, snapshot } =
    await host();
  await open();
  const sending = publish(edit("On the way"));
  await publish(edit("Queued before disconnect"));
  controller.disconnected();
  assert.equal(controller.state.getState().uncertain, true);
  assert.equal(controller.state.getState().liveEdit, null);
  await controller.poll();
  assert.deepEqual(commands.at(-1), {
    action: "cancelShow",
    epoch: "a",
    target: 1,
    revision: 8,
  });
  assert.equal(controller.state.getState().uncertain, false);
  assert.equal(controller.state.getState().status.revision, 9);
  await open();
  pending.shift().resolve({ ...snapshot(), liveProof: "old response" });
  await sending;
  assert.equal(controller.state.getState().liveEdit.proof, "proof9");
  assert.equal(controller.state.getState().status.revision, 9);
  assert.equal(commands.filter((c) => c.action === "updateLive").length, 1);
});

for (const target of [1, 0]) {
  test(
    "resizing a selected TV mid-paint drops queued edits for target " + target,
    async () => {
      const { controller, commands, open, paint, publish, resize } =
        await host(target);
      await open();
      const sending = publish(edit("sending"));
      await publish(edit("keep private"));
      resize(target || 2);
      paint();
      await sending;
      const { liveEdit, busy, uncertain, error } = controller.state.getState();
      assert.equal(liveEdit, null);
      assert.equal(busy, null);
      assert.equal(uncertain, false);
      assert.equal(
        error,
        "Scene update unconfirmed. The screen did not confirm this edit. Check the TV.",
      );
      assert.equal(commands.filter((c) => c.action === "updateLive").length, 1);
    },
  );

  test(
    "live updates use one immediate request and one latest draft for " +
      (target ? "one TV" : "all matching TVs"),
    async () => {
      const { controller, commands, open, paint, publish } = await host(target);
      await publish(edit("Private"));
      assert.equal(
        commands.some((c) => c.action === "updateLive"),
        false,
      );
      await open();
      const initial = publish(edit("A"));
      assert.equal(commands.at(-1).action, "updateLive");
      assert.equal(commands.at(-1).proof, "proof8");
      for (let i = 0; i < 80; i++) await publish(edit(String(i)));
      assert.equal(commands.filter((c) => c.action === "updateLive").length, 1);
      assert.equal(controller.state.getState().liveEdit.confirmed, original);
      paint();
      await initial;
      const second = commands.at(-1);
      assert.equal(second.target, target);
      assert.equal(second.revision, 9);
      assert.equal(second.proof, "proof9");
      assert.equal(second.scene.items[0].text, "79");
      assert.equal(
        controller.state.getState().liveEdit.confirmed.items[0].text,
        "A",
      );
      paint();
      await settle();
      assert.equal(
        controller.state.getState().liveEdit.confirmed.items[0].text,
        "79",
      );
      assert.equal(controller.state.getState().busy, null);
      assert.equal(commands.filter((c) => c.action === "updateLive").length, 2);
    },
  );
}

test("a resize on an unselected TV leaves the current live link intact", async () => {
  const { controller, open, paint, publish, resize } = await host();
  await open();
  const scene = edit("confirmed");
  const sending = publish(scene);
  resize(2);
  paint();
  await sending;
  await controller.poll();
  assert.equal(controller.state.getState().liveEdit.confirmed, scene);
});

test("a different TV of the same size cannot inherit a group live link", async () => {
  const { controller, open, paint, publish } = await host(0);
  await open();
  const sending = publish(edit("sending"));
  paint((status) => ({
    ...status,
    screens: status.screens.map((s) =>
      s.target === 2 ? { ...s, target: 3 } : s,
    ),
  }));
  await sending;
  assert.equal(controller.state.getState().liveEdit, null);
});

test("metadata, hidden edits and another editor opening the same ID stay private", async () => {
  const { controller, commands, open, publish } = await host();
  await open();
  await publish({ ...original, notes: "New notes", name: "Private" });
  await publish({
    ...original,
    items: [
      { ...original.items[0], locked: true },
      { kind: "text", hidden: true, text: "Secret" },
    ],
  });
  await controller.updateLive({ ...original }, edit("New private draft"));
  assert.equal(commands.at(-1).action, "editLive");
  controller.stopLive();
  await publish(edit("Private"));
  assert.equal(commands.at(-1).action, "editLive");
  assert.equal(controller.state.getState().liveEdit, null);
});

test("hiding the last item and undoing mid-paint both reach the TV in order", async () => {
  const { commands, open, publish, paint } = await host();
  await open();
  const hiding = publish({
    ...original,
    items: [{ ...original.items[0], hidden: true }],
  });
  await publish(original);
  paint();
  await hiding;
  assert.equal(commands.at(-1).scene, original);
  assert.equal(commands.at(-1).proof, "proof9");
  paint();
  await settle();
});

for (const interruption of ["blank", "stop", "failure"]) {
  test(
    interruption + " drops queued edits and prevents automatic resumption",
    async () => {
      const { controller, commands, open, publish, paint, pending, snapshot } =
        await host();
      await open();
      const first = publish(edit("one"));
      await publish(edit("never"));
      if (interruption === "blank") await controller.blank(snapshot(), 1);
      if (interruption === "stop") controller.stopLive();
      if (interruption === "failure")
        pending.shift().reject(Error("Permissions changed"));
      else paint();
      await first;
      await settle();
      await publish(edit("still private"));
      assert.equal(controller.state.getState().liveEdit, null);
      assert.equal(controller.state.getState().busy, null);
      assert.equal(commands.filter((c) => c.action === "updateLive").length, 1);
      if (interruption === "blank")
        assert.equal(controller.state.getState().status.display, "blank");
      if (interruption === "failure")
        assert.match(controller.state.getState().error, /Permissions changed/);
    },
  );
}
test("a temporary blank GM name during a drag stays local and keeps the link", async () => {
  const { controller, open, publish, paint, commands } = await host();
  await open();
  const draft = { ...edit("new"), name: "" };
  const updating = publish(draft);
  assert.equal(commands.at(-1).scene.name, "Inn");
  paint();
  await updating;
  assert.equal(draft.name, "");
  assert.equal(controller.state.getState().liveEdit.confirmed.name, "Inn");
});
test("resizing one of the linked screens pauses updates until the GM reconnects", async () => {
  const { controller, open, resize, publish, commands } = await host(0);
  await open();
  resize();
  await controller.poll();
  await publish(edit("stays here"));
  assert.equal(controller.state.getState().liveEdit, null);
  assert.equal(commands.at(-1).action, "status");
});

test("another GM replacing the scene invalidates live editing", async () => {
  const { controller, commands, open, otherGm, publish } = await host();
  await open();
  otherGm();
  await controller.poll();
  await publish(edit("stays here"));
  assert.equal(controller.state.getState().liveEdit, null);
  assert.equal(commands.at(-1).action, "status");
  assert.match(controller.state.getState().error, /screen changed/);
});

test("pointer is opt-in for the current live edit and uses the latest group proof without editing the scene", async (t) => {
  const { controller, open, publish, paint, commands } = await host(0);
  const samples = () => commands.filter((c) => c.action === "pointer");
  let now = 50;
  t.mock.method(performance, "now", () => now);
  t.after(() => controller.stopLive());
  controller.togglePointer();
  controller.point([1, 1]);
  await open();
  controller.point([0.2, 0.3]);
  assert.deepEqual(samples(), []);
  controller.togglePointer();
  await settle();
  controller.point([0.25, 0.5]);
  assert.match(samples()[0].sample.id, /^[0-9a-f]{32}$/);
  assert.deepEqual(samples(), [
    {
      action: "pointer",
      epoch: "a",
      target: 0,
      revision: 8,
      proof: "tool8",
      sample: { op: "send", seq: 1, id: samples()[0].sample.id },
      point: [0.25, 0.5],
      color: "#ffb347",
    },
  ]);
  assert.equal(controller.state.getState().busy, null);
  const sending = publish(edit("Moved"));
  now += 40;
  paint();
  await sending;
  await settle();
  assert.equal(samples().at(-1).proof, "tool9");
  assert.equal(samples().at(-1).revision, 9);
  controller.point(null);
  assert.equal(samples().at(-1).point, null);
  await settle();
  now += 40;
  controller.point([0.8, 0.6]);
  controller.stopLive();
  await settle();
  assert.equal(samples().at(-1).point, null);
  const count = samples().length;
  await open();
  assert.equal(controller.state.getState().activeTool, undefined);
  controller.point([1, 0]);
  assert.equal(samples().length, count);
  assert.equal(commands.filter((c) => c.action === "updateLive").length, 1);
});

test("one live colour applies to the stationary pointer, pings and ink while timer and clear stay colourless", async (t) => {
  const { controller, commands, open, publish, paint } = await host();
  let now = 100;
  t.mock.method(performance, "now", () => now);
  t.after(() => controller.stopLive());
  await open();
  controller.togglePointer();
  await settle();
  const point = [0.3, 0.4];
  controller.point(point);
  await settle();
  const samples = () => commands.filter((c) => c.action === "pointer");
  for (const color of ["red", "url(private)", "#f00", "#01234567", "#ffb347"])
    controller.setToolColor(color);
  assert.equal(samples().length, 1);
  now += 50;
  controller.setToolColor("#09B3ee");
  await settle();
  assert.equal(samples().length, 2);
  assert.equal(samples().at(-1).color, "#09B3ee");
  assert.deepEqual(samples().at(-1).point, point);
  for (const mark of [{ kind: "ping" }, { kind: "ink", path: [point] }]) {
    controller.setTool({ kind: mark.kind });
    await settle();
    assert.equal(samples().at(-1).point, null);
    assert.equal("color" in samples().at(-1), false);
    now += 50;
    controller.point(point, mark);
    await settle();
    assert.deepEqual(samples().at(-1).mark, mark);
    assert.equal(samples().at(-1).color, "#09B3ee");
  }
  const sending = publish(edit("Scene with timer"));
  const timer = { kind: "timer", until: now + 90000 };
  controller.setTool(timer);
  await settle();
  now += 50;
  controller.point([0.5, 0], { kind: "timer", seconds: 90 });
  await settle();
  assert.equal(samples().at(-1).mark.seconds, 90);
  assert.equal("color" in samples().at(-1), false);
  paint();
  await sending;
  assert.equal(controller.state.getState().activeTool?.tool, timer);
  assert.equal(controller.state.getState().toolColor, "#09B3ee");
  controller.stopLive();
  await open();
  assert.equal(controller.state.getState().activeTool?.tool, undefined);
  assert.equal(controller.state.getState().toolColor, "#09B3ee");
});

test("ping clicks keep their own colours and positions through backpressure, with a bounded queue", async (t) => {
  const { createLivePointer } = await loadModule(
    "/src/features/table/live-pointer.ts",
  );
  let now = 0;
  t.mock.method(performance, "now", () => now);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = Promise.withResolvers();
  const seen = [];
  const pointer = createLivePointer(async ({ point, color }) => {
    seen.push([point, color]);
    if (seen.length === 1) return first.promise;
  });
  const link = { epoch: "a", revision: 1, proof: "current" };
  const expected = [];
  for (let i = 0; i < 15; i++) {
    const color = i % 2 === 0 ? "#1133aa" : "#55bbee";
    const point = [i / 15, 0.4];
    pointer.bind(link, true, color);
    pointer.move(point, { kind: "ping" });
    expected.push([point, color]);
  }
  assert.deepEqual(seen, expected.slice(0, 1));
  first.resolve();
  await settle();
  for (let i = 0; i < 15; i++) {
    now += 40;
    t.mock.timers.tick(40);
    await settle();
  }
  assert.deepEqual(seen, [expected[0], ...expected.slice(-12)]);
});

test("expired, cleared or superseded pings never drain onto the next frame", async (t) => {
  const { createLivePointer } = await loadModule(
    "/src/features/table/live-pointer.ts",
  );
  let now = 0;
  t.mock.method(performance, "now", () => now);
  for (const reason of ["expired", "hide", "new frame"]) {
    const first = Promise.withResolvers();
    const seen = [];
    const pointer = createLivePointer(async ({ point, proof }) => {
      seen.push([point, proof]);
      if (seen.length === 1) return first.promise;
    });
    const link = { epoch: "a", revision: 1, proof: "current" };
    pointer.bind(link);
    pointer.move([0, 0], { kind: "ping" });
    pointer.move([1, 1], { kind: "ping" });
    now += reason === "expired" ? 2100 : 80;
    if (reason === "hide") pointer.bind(null);
    if (reason === "new frame")
      pointer.bind({ ...link, revision: 2, proof: "next" });
    first.resolve();
    await settle();
    assert.deepEqual(
      seen.filter(([point]) => point),
      [[[0, 0], "current"]],
    );
    if (reason !== "expired") assert.equal(seen.at(-1)[0], null);
  }
});

test("a slow pointer send drops intermediate positions and hides immediately after the last in-flight sample", async (t) => {
  const { createLivePointer } = await loadModule(
    "/src/features/table/live-pointer.ts",
  );
  let now = 100;
  t.mock.method(performance, "now", () => now);
  const first = Promise.withResolvers();
  const seen = [];
  const pointer = createLivePointer(async (sample) => {
    seen.push(sample.point);
    if (seen.length === 1) return first.promise;
  });
  pointer.bind({ epoch: "session", revision: 8, target: 1, proof: "proof" });
  pointer.move([0, 0]);
  for (let i = 1; i <= 100; i++) pointer.move([i / 100, 0.5]);
  assert.deepEqual(seen, [[0, 0]]);
  now += 40;
  first.resolve();
  await settle();
  assert.deepEqual(seen, [
    [0, 0],
    [1, 0.5],
  ]);
  pointer.move([0.9, 0.6]);
  pointer.bind(null);
  await settle();
  assert.deepEqual(seen, [[0, 0], [1, 0.5], null]);
});

test("a fresh frame bypasses a stalled pointer but Hide waits for the current move", async (t) => {
  const { createLivePointer } = await loadModule(
    "/src/features/table/live-pointer.ts",
  );
  let now = 0;
  t.mock.method(performance, "now", () => now);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const seen = [];
  const pointer = createLivePointer(async ({ proof, point }) => {
    seen.push([proof, point]);
    if (seen.length === 1) return first.promise;
    if (seen.length === 2) return second.promise;
  });
  const link = { epoch: "session", revision: 8, target: 1, proof: "old" };
  pointer.bind(link);
  pointer.move([0, 0]);
  pointer.move([0.2, 0.3]);
  pointer.bind({ ...link, revision: 9, proof: "new" });
  pointer.move([0.7, 0.5]);
  now += 1500;
  t.mock.timers.tick(1500);
  await settle();
  assert.deepEqual(seen, [
    ["old", [0, 0]],
    ["new", [0.7, 0.5]],
  ]);

  // A late reply must not release the newer send or replay its queued move.
  pointer.move([1, 1]);
  first.resolve();
  await settle();
  assert.equal(seen.length, 2);
  pointer.bind(null);
  now += 1500;
  t.mock.timers.tick(1500);
  await settle();
  // Hide must never overtake the active move, even when its reply stalls.
  assert.equal(seen.length, 2);
  second.resolve();
  await settle();
  assert.deepEqual(seen[2], ["new", null]);
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(seen.length, 3);
});

test("stalled pointer frames retain at most one obsolete request and the newest pending position", async (t) => {
  const { createLivePointer } = await loadModule(
    "/src/features/table/live-pointer.ts",
  );
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const blocked = [Promise.withResolvers(), Promise.withResolvers()];
  const seen = [];
  const pointer = createLivePointer(async ({ revision, point }) => {
    seen.push([revision, point]);
    return blocked[seen.length - 1]?.promise;
  });
  for (let revision = 1; revision <= 8; revision++) {
    now += 50;
    pointer.bind({
      epoch: "session",
      target: 1,
      revision,
      proof: String(revision),
    });
    pointer.move([revision / 10, 0]);
  }
  assert.deepEqual(seen, [
    [1, [0.1, 0]],
    [2, [0.1, 0]],
  ]);
  blocked[0].resolve();
  await settle();
  assert.deepEqual(seen[2], [8, [0.8, 0]]);
  blocked[1].resolve();
  pointer.bind(null);
  await settle();
  assert.equal(seen.length, 4);
  assert.deepEqual(seen[3], [8, null]);
});

test("a pointer hidden during a paint is also cleared on the newly confirmed frame", async () => {
  const { createLivePointer } = await loadModule(
    "/src/features/table/live-pointer.ts",
  );
  const seen = [];
  const pointer = createLivePointer(async ({ proof, point }) => {
    seen.push([proof, point]);
    if (proof === "old" && !point) throw Error("stale");
  });
  const old = { epoch: "session", revision: 8, target: 1, proof: "old" };
  pointer.bind(old, true);
  pointer.move([0.5, 0.5]);
  pointer.bind(old, false);
  await settle();
  pointer.bind({ ...old, revision: 9, proof: "new" }, false);
  await settle();
  pointer.move([1, 0]);
  pointer.bind({ ...old, revision: 10, proof: "later" }, false);
  assert.deepEqual(seen, [
    ["old", [0.5, 0.5]],
    ["old", null],
    ["new", null],
  ]);
});

test("the last motion sample is settled only by the full-quality revision", async () => {
  const { open, controller, paint, commands } = await host(0);
  await open();
  const latest = edit("Last position");
  const motion = controller.updateLive(original, latest, true);
  await controller.updateLive(original, latest, false);
  paint((status) => ({ ...status, motionFrame: true }));
  await motion;
  assert.equal(controller.state.getState().busy, "updateLive");
  const frames = commands.filter((c) => c.action === "updateLive");
  assert.equal(frames.length, 2);
  assert.equal(frames[0].moving, true);
  assert.equal(frames[1].moving, undefined);
  assert.equal(frames[1].proof, "proof9");
  assert.equal(frames[1].scene, latest);
  paint();
  await settle();
  assert.equal(controller.state.getState().busy, null);
  await controller.updateLive(original, latest, false);
  assert.equal(commands.filter((c) => c.action === "updateLive").length, 2);
});

test("a Blank before a motion acknowledgement cancels the queued final frame", async () => {
  const { open, controller, paint, commands } = await host();
  await open();
  const latest = edit("Last position");
  const motion = controller.updateLive(original, latest, true);
  await controller.updateLive(original, latest, false);
  await controller.blank(controller.state.getState().status, 1);
  paint((status) => ({ ...status, motionFrame: true }));
  await motion;
  assert.equal(controller.state.getState().liveEdit, null);
  assert.equal(commands.filter((c) => c.action === "updateLive").length, 1);
});
