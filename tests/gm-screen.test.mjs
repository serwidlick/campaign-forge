import assert from "node:assert/strict";
import test from "node:test";
import { playbackRevision } from "../src-tauri/web/playback-revision.js";
import { loadModule } from "./load-module.mjs";

globalThis.HTMLElement ??= class {};
globalThis.customElements ??= { define() {}, get() {} };

const { createScreenController, displayLabel, nextScreen } = await loadModule(
  "/src/features/table/screen-controller.ts",
);
const { networkNotice, tableAddresses } = await loadModule(
  "/src/features/table/table-address.ts",
);

const connected = {
  target: 1,
  screens: [],
  expiredTargets: [],
  epoch: "session-a",
  revision: 4,
  phase: "connected",
  display: "blank",
  title: null,
  phrase: null,
  page: 0,
  pages: 0,
};
const preview = {
  title: "A clue",
  text: "Follow the river",
  proof: "signed-preview",
  wholeBody: true,
};

test("screen and phone QR share the selected host, including HTTPS and non-standard ports", () => {
  const host = {
    hostName: "forge.local",
    port: 47530,
    addresses: ["192.168.1.40:47530"],
    code: "000714",
  };
  assert.equal(
    tableAddresses(host, null).screenUrl,
    "http://forge.local:47530/screen",
  );
  assert.equal(
    tableAddresses(host, "http://192.168.1.40:47530/").screenUrl,
    "http://192.168.1.40:47530/screen",
  );
  assert.equal(
    tableAddresses({ addresses: ["https://gm.example:8243"] }, null).screenUrl,
    "https://gm.example:8243/screen",
  );
  assert.equal(tableAddresses({}, null).screenUrl, null);
  assert.equal(
    tableAddresses(
      { addresses: ["http://", "https://gm.example/path?code=111111"] },
      null,
    ).screenUrl,
    "https://gm.example/screen",
  );
});

test("the QR code follows the host to a new address, and a missing choice falls back", () => {
  const at = (...addresses) => ({ hostName: null, port: 47530, addresses });
  const chosen = "http://10.0.0.7:47530/";
  const before = at("192.168.1.40:47530", "10.0.0.7:47530");
  const after = at("172.20.10.2:47530");
  assert.equal(
    tableAddresses(before, null).browserUrl,
    "http://192.168.1.40:47530/",
  );
  assert.equal(tableAddresses(before, chosen).browserUrl, chosen);
  for (const choice of [null, chosen])
    assert.equal(
      tableAddresses(after, choice).browserUrl,
      "http://172.20.10.2:47530/",
    );
  assert.equal(tableAddresses(at(), chosen).browserUrl, null);
});

test("a GM who chose a number address gets the new number, not the name", () => {
  const at = (...addresses) => ({
    hostName: "forge.local",
    port: 47530,
    addresses,
  });
  const name = "http://forge.local:47530/";
  const chosen = "http://192.168.1.40:47530/";
  const moved = at("172.20.10.2:47530", "10.8.0.3:47530");
  const codes = tableAddresses(moved, chosen);
  assert.equal(codes.browserUrl, "http://172.20.10.2:47530/");
  assert.equal(codes.screenUrl, "http://172.20.10.2:47530/screen");
  // Without such a choice the name stays first, and it is all there is
  // while the computer has no address.
  for (const choice of [null, name])
    assert.equal(tableAddresses(moved, choice).browserUrl, name);
  assert.equal(tableAddresses(at(), chosen).browserUrl, name);
});

test("the panel says when the host moved or has no network", () => {
  const host = { addresses: ["172.20.10.2:47530"], onNetwork: true };
  // An older host says nothing about its network.
  for (const quiet of [null, { addresses: [] }, host])
    assert.equal(networkNotice(quiet), null);
  assert.equal(
    networkNotice({ ...host, addresses: [], onNetwork: false }).title,
    "This computer isn't on a network. Players can't reach the table.",
  );
  const moved = (people, connected, addresses = host.addresses) =>
    networkNotice({
      ...host,
      addresses,
      addressChange: { people, connected },
    });
  assert.equal(moved(3, 2).title, "Your address changed");
  assert.deepEqual(moved(3, 2).details, [
    "Phones that opened a number address need to scan the new code.",
    "3 people were connected before. 2 connected since.",
  ]);
  assert.match(moved(1, 0).details[1], /^1 person was connected/);
  assert.equal(moved(0, 0).details.length, 1);
  assert.match(moved(0, 0, ["https://gm.example"]).details[0], /HTTPS name/);
});

const capabilities = { playbackRevision };

test("native host and remote GM route the same screen input to the host", async (t) => {
  const invoke = t.mock.fn(async () => connected);
  globalThis.window = { __TAURI_INTERNALS__: { invoke } };
  t.after(() => {
    delete globalThis.window;
  });
  const native = await loadModule("/src/lib/tauri.ts");
  const input = { action: "status", target: 1 };
  const list = { action: "list", campaignId: "inn" };
  const scene = { canvas: [16, 9], items: [] };
  const check = {
    action: "checkScene",
    campaignId: "inn",
    scene,
    ...capabilities,
  };
  await native.sceneCommand(list);
  await native.checkSceneLayers("inn", scene);
  await native.table.screen(input);
  native.setRemoteGm(true);
  await native.table.screen(input);
  await native.sceneCommand(list);
  await native.checkSceneLayers("inn", scene);
  const live = {
    action: "editLive",
    target: 1,
    epoch: "session-a",
    revision: 4,
  };
  await native.table.screen(live);
  assert.deepEqual(
    invoke.mock.calls.map((call) => call.arguments.slice(0, 2)),
    [
      ["scene_command", { input: { ...list, ...capabilities } }],
      ["scene_command", { input: check }],
      ["table_screen", { input: { ...input, ...capabilities } }],
      [
        "table_gm_call",
        {
          command: "table_screen",
          args: { input: { ...input, ...capabilities } },
        },
      ],
      [
        "table_gm_call",
        {
          command: "scene_command",
          args: { input: { ...list, ...capabilities } },
        },
      ],
      ["table_gm_call", { command: "scene_command", args: { input: check } }],
      [
        "table_gm_call",
        {
          command: "table_screen",
          args: { input: { ...live, ...capabilities } },
        },
      ],
    ],
  );
});

test("the GM browser uses the existing GM endpoint", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json(connected),
  );
  const web = await loadModule("/src/lib/tauri.ts");
  web.setRemoteGm(true);
  const input = { action: "blank", target: 1, epoch: "session-a", revision: 4 };
  assert.deepEqual(await web.table.screen(input), connected);
  const [path, init] = fetch.mock.calls[0].arguments;
  assert.equal(path, "/api/gm/call");
  assert.equal(init.method, "POST");
  assert.deepEqual(JSON.parse(init.body), {
    command: "table_screen",
    args: { input: { ...input, ...capabilities } },
  });
});

test("show requires confirmation of exactly the saved preview and waits for the TV", async () => {
  for (const source of [
    { id: "river" },
    { scene: { id: "clue", items: [] } },
  ]) {
    const calls = [];
    let live = connected;
    const controller = createScreenController(
      async (input) => {
        calls.push(input);
        if (input.action === "preview") return { ...live, preview };
        if (input.action === "show")
          live = { ...live, revision: 5, display: "sending" };
        return live;
      },
      async () => {
        calls.push("flush");
        return true;
      },
    );
    await controller.poll();
    await controller.run(connected, { action: "show" });
    await controller.run(connected, { action: "preview", source });
    assert.deepEqual(controller.state.getState().preview, {
      ...preview,
      source,
    });
    const version = { target: 1, epoch: connected.epoch, revision: 4 };
    assert.deepEqual(calls, [
      { action: "status", target: 1 },
      "flush",
      { action: "preview", ...version, ...source },
    ]);
    await controller.poll();
    await controller.run(connected, { action: "show" });
    assert.deepEqual(calls.slice(-2), [
      "flush",
      { action: "show", ...version, ...source, proof: preview.proof },
    ]);
    assert.equal(controller.state.getState().preview, null);
    assert.equal(displayLabel(controller.state.getState().status), "Sending…");
    live = { ...live, display: "background" };
    await controller.poll();
    assert.equal(
      displayLabel(controller.state.getState().status),
      "In background",
    );
    live = { ...live, display: "showing", page: 1, pages: 3 };
    await controller.poll();
    assert.equal(displayLabel(controller.state.getState().status), "On screen");
    await controller.run(live, { action: "page", page: 2 });
    assert.deepEqual(calls.at(-1), {
      action: "page",
      page: 2,
      target: 1,
      epoch: live.epoch,
      revision: 5,
    });
  }
});

test("a failed save stops preview and a later conflict stops show", async () => {
  let saved = false;
  const calls = [];
  const controller = createScreenController(
    async ({ action }) => {
      if (action !== "status") calls.push(action);
      return action === "preview" ? { ...connected, preview } : connected;
    },
    async () => saved,
  );
  await controller.poll();
  const request = { action: "preview", source: { id: "river" } };
  await controller.run(connected, request);
  assert.match(controller.state.getState().error, /conflicts/);
  assert.deepEqual(calls, []);
  saved = true;
  await controller.run(connected, request);
  saved = false;
  await controller.run(connected, { action: "show" });
  assert.deepEqual(calls, ["preview"]);
  assert.equal(controller.state.getState().preview, null);
});

test("Blank interrupts a pending save and ignores a late presentation", async () => {
  for (const stage of ["flush", "show"]) {
    const slow = Promise.withResolvers();
    const started = Promise.withResolvers();
    const calls = [];
    let blockSave = false;
    const cleared = { ...connected, display: "clearing", revision: 6 };
    const controller = createScreenController(
      async ({ action }) => {
        calls.push(action);
        if (action === "preview") return { ...connected, preview };
        if (action === "show") {
          started.resolve();
          return slow.promise;
        }
        if (action === "blank") return cleared;
        return connected;
      },
      async () => {
        if (!blockSave) return true;
        started.resolve();
        return slow.promise;
      },
    );
    await controller.poll();
    await controller.run(connected, {
      action: "preview",
      source: { id: "river" },
    });
    blockSave = stage === "flush";
    const showing = controller.run(connected, { action: "show" });
    await started.promise;
    await controller.run(connected, { action: "blank" });
    slow.resolve(
      blockSave ? true : { ...connected, revision: 5, display: "showing" },
    );
    await showing;
    assert.equal(calls.includes("show"), !blockSave);
    assert.deepEqual(controller.state.getState().status, cleared);
    assert.equal(displayLabel(cleared), "Clear unconfirmed");
    assert.equal(displayLabel({ ...cleared, display: "expired" }), "Expired");
  }
});

test("a delayed poll cannot undo a GM action or approve an old pairing", async () => {
  const pending = { ...connected, phase: "pending", phrase: "Blue moon" };
  const late = Promise.withResolvers();
  let reads = 0;
  const commands = [];
  const controller = createScreenController(
    async (input) => {
      if (input.action === "status")
        return ++reads === 1 ? pending : late.promise;
      commands.push(input);
      return { ...connected, revision: 5 };
    },
    async () => true,
  );
  await controller.poll();
  const poll = controller.poll();
  await controller.poll();
  assert.equal(reads, 2);
  await controller.run(pending, { action: "allow" });
  late.resolve(pending);
  await poll;
  await controller.run(pending, { action: "deny" });
  assert.equal(controller.state.getState().status.phase, "connected");
  assert.deepEqual(commands, [
    { action: "allow", target: 1, epoch: pending.epoch, revision: 4 },
  ]);
});

test("lost status, another GM or a new hosting session invalidates approval", async () => {
  for (const next of [
    null,
    { ...connected, revision: 5 },
    { ...connected, epoch: "b", revision: 1 },
  ]) {
    let live = connected;
    const calls = [];
    const controller = createScreenController(
      async ({ action }) => {
        calls.push(action);
        if (!live) throw new Error("offline");
        return action === "preview" ? { ...live, preview } : live;
      },
      async () => true,
    );
    await controller.poll();
    await controller.run(connected, {
      action: "preview",
      source: { id: "river" },
    });
    live = next;
    await controller.poll();
    assert.equal(controller.state.getState().uncertain, !next);
    assert.equal(controller.state.getState().preview, null);
    await controller.run(connected, { action: "show" });
    assert.equal(calls.includes("show"), false);
  }
});

test("replace waits for clearance and cancels across another pairing or a restarted host", async () => {
  const closing = {
    ...connected,
    phase: "closing",
    revision: 5,
    display: "clearing",
  };
  const cleared = {
    ...connected,
    phase: "idle",
    revision: 6,
    display: "offline",
  };
  for (const next of [
    cleared,
    { ...cleared, display: "expired" },
    { ...cleared, epoch: "new" },
    { ...cleared, revision: 8 },
  ]) {
    const commands = [];
    let live = connected;
    const controller = createScreenController(
      async (input) => {
        if (input.action !== "status") commands.push(input);
        if (input.action === "disconnect") live = closing;
        if (input.action === "open")
          live = { ...cleared, phase: "pairing", revision: 7 };
        return live;
      },
      async () => true,
    );
    await controller.poll();
    await controller.run(connected, { action: "disconnect", replace: true });
    await controller.poll();
    assert.deepEqual(commands, [
      { action: "disconnect", target: 1, epoch: connected.epoch, revision: 4 },
    ]);
    live = next;
    await controller.poll();
    if (next.epoch === connected.epoch && next.revision === 6) {
      assert.deepEqual(commands[1], {
        action: "open",
        target: 1,
        epoch: connected.epoch,
        revision: 6,
      });
    } else {
      assert.equal(commands.length, 1);
    }
  }
});

test("disconnect and replace only acknowledge a last copy shown to the GM", async () => {
  const first = {
    ...connected,
    target: 1,
    display: "showing",
    variant: "layout",
  };
  for (const display of ["showing", "sending"]) {
    const screens = [first, { ...first, target: 2, display }];
    const status = { ...first, screens };
    const commands = [];
    const controller = createScreenController(
      async (input) => {
        if (input.action !== "status") commands.push(input);
        return status;
      },
      async () => true,
    );
    await controller.poll();
    await controller.run(status, {
      action: "disconnect",
      replace: display === "sending",
    });
    assert.equal(commands.length, 1);
    assert.equal(
      commands[0].proof,
      display === "sending" ? "layout" : undefined,
    );
  }
});

test("closing a private preview discards late output without stopping GM status", async () => {
  const slow = Promise.withResolvers();
  const started = Promise.withResolvers();
  const controller = createScreenController(
    async ({ action }) => {
      if (action === "preview") {
        started.resolve();
        return slow.promise;
      }
      return connected;
    },
    async () => true,
  );
  await controller.poll();
  const pending = controller.run(connected, {
    action: "preview",
    source: { id: "river" },
  });
  await started.promise;
  controller.closePanel();
  await controller.poll();
  slow.resolve({ ...connected, preview });
  await pending;
  assert.equal(controller.state.getState().preview, null);
  assert.equal(controller.state.getState().busy, null);
  assert.deepEqual(controller.state.getState().status, connected);
});

test("a timed-out status read releases the next poll before the first reply arrives", async (t) => {
  const timer = t.mock.method(globalThis, "setTimeout", () => undefined);
  const slow = Promise.withResolvers();
  let next = slow.promise;
  const controller = createScreenController(
    async () => next,
    async () => true,
  );
  const pending = controller.poll();
  timer.mock.calls[0].arguments[0]();
  await pending;
  assert.equal(controller.state.getState().uncertain, true);
  assert.equal(controller.state.getState().status, null);
  next = connected;
  await controller.poll();
  assert.equal(controller.state.getState().uncertain, false);
  assert.equal(controller.state.getState().status.display, "blank");
  slow.resolve({ ...connected, display: "showing" });
  await slow.promise;
  assert.equal(controller.state.getState().status.display, "blank");
});

test("a timed-out save never sends Show and a timed-out Show cannot commit after recovery", async (t) => {
  const timers = t.mock.method(globalThis, "setTimeout", () => undefined);
  for (const stall of ["save", "show"]) {
    const slow = Promise.withResolvers();
    const started = Promise.withResolvers();
    const calls = [];
    let saved = true;
    let live = connected;
    const controller = createScreenController(
      async ({ action, epoch, revision }) => {
        calls.push(action);
        if (action === "preview") return { ...connected, preview };
        if (action === "show") {
          started.resolve();
          await slow.promise;
          if (revision === live.revision)
            live = { ...connected, revision: 5, display: "showing" };
        }
        if (action === "cancelShow") {
          assert.equal(epoch, live.epoch);
          assert.equal(revision, live.revision);
          live = { ...live, revision: revision + 1 };
        }
        return live;
      },
      async () => {
        if (saved) return true;
        started.resolve();
        return slow.promise;
      },
    );
    await controller.poll();
    await controller.run(connected, {
      action: "preview",
      source: { id: "river" },
    });
    saved = stall !== "save";
    const pending = controller.run(connected, { action: "show" });
    await started.promise;
    timers.mock.calls.at(-1).arguments[0]();
    await pending;
    assert.equal(controller.state.getState().busy, null);
    assert.equal(controller.state.getState().preview, null);
    assert.equal(calls.at(-1), saved ? "cancelShow" : "status");
    assert.equal(controller.state.getState().uncertain, false);
    slow.resolve(true);
    await slow.promise;
    await controller.poll();
    assert.equal(calls.includes("show"), saved);
    assert.equal(live.display, "blank");
    assert.equal(controller.state.getState().status.display, "blank");
  }
});

test("a lost Show reply stays uncertain until recovery confirms a newer revision", async () => {
  const requests = [];
  let attempts = 0;
  const controller = createScreenController(
    async (input) => {
      requests.push(input);
      if (input.action === "preview") return { ...connected, preview };
      if (input.action === "show") throw new Error("Connection lost");
      if (input.action === "cancelShow") {
        if (++attempts === 1) throw new Error("Still offline");
        if (attempts === 2) return connected;
        return { ...connected, revision: 5, display: "showing" };
      }
      return connected;
    },
    async () => true,
  );
  await controller.poll();
  await controller.run(connected, {
    action: "preview",
    source: { id: "river" },
  });
  await controller.run(connected, { action: "show" });
  assert.equal(controller.state.getState().uncertain, true);
  await controller.poll();
  assert.equal(controller.state.getState().uncertain, true);
  await controller.poll();
  assert.equal(controller.state.getState().uncertain, false);
  assert.equal(controller.state.getState().status.display, "showing");
  assert.deepEqual(
    requests.slice(-3),
    Array(3).fill({
      action: "cancelShow",
      target: 1,
      epoch: connected.epoch,
      revision: 4,
    }),
  );
});

test("only an unconfirmed clear leaves a warning after automatic screen replacement", async () => {
  for (const display of ["expired", "offline"]) {
    let live = connected;
    const controller = createScreenController(
      async ({ action }) => {
        if (action === "disconnect")
          live = {
            ...connected,
            revision: 5,
            phase: "closing",
            display: "clearing",
          };
        if (action === "open")
          live = { ...live, revision: 7, phase: "pairing", display: "offline" };
        return live;
      },
      async () => true,
    );
    await controller.poll();
    await controller.run(connected, { action: "disconnect", replace: true });
    live = {
      ...live,
      revision: 6,
      phase: "idle",
      display,
      expiredTargets: display === "expired" ? [1] : [],
    };
    await controller.poll();
    await new Promise(setImmediate);
    assert.equal(controller.state.getState().status.phase, "pairing");
    controller.closePanel();
    live = { ...connected, revision: 9 };
    await controller.poll();
    assert.equal(
      controller.state.getState().checkPreviousScreen,
      display === "expired",
    );
    controller.state.setState({ checkPreviousScreen: false });
    await controller.poll();
    assert.equal(controller.state.getState().checkPreviousScreen, false);
  }
});

test("dismissal applies only to one expiry and the warning ends with hosting", async () => {
  let live = {
    ...connected,
    phase: "idle",
    display: "expired",
    expiredTargets: [1],
  };
  const controller = createScreenController(
    async () => live,
    async () => true,
  );
  await controller.poll();
  assert.equal(controller.state.getState().checkPreviousScreen, true);
  controller.state.setState({ checkPreviousScreen: false });
  await controller.poll();
  assert.equal(controller.state.getState().checkPreviousScreen, false);
  live = { ...connected, revision: 8 };
  await controller.poll();
  live = {
    ...live,
    revision: 9,
    phase: "idle",
    display: "expired",
    expiredTargets: [1],
  };
  await controller.poll();
  assert.equal(controller.state.getState().checkPreviousScreen, true);
  live = { ...connected, epoch: "host-b", revision: 1 };
  await controller.poll();
  assert.equal(controller.state.getState().checkPreviousScreen, false);
});

test("screen dialog keeps Escape and Enter away from map shortcuts without cancelling native actions", async () => {
  const { Children, createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { ScreenControls } = await loadModule(
    "/src/features/table/ScreenControls.tsx",
  );
  function InspectDialog() {
    const view = ScreenControls({ open: true, host: { code: "000714" } });
    const dialog = Children.toArray(view.props.children).find(
      (child) => child.type === "dialog",
    );
    assert.ok(dialog);
    for (const key of ["Escape", "Enter"]) {
      const event = new Event("keydown", { bubbles: true, cancelable: true });
      Object.assign(event, { key });
      dialog.props.onKeyDown(event);
      assert.equal(event.cancelBubble, true);
      assert.equal(event.defaultPrevented, false);
    }
    return view;
  }
  renderToStaticMarkup(createElement(InspectDialog));
});

function multi(
  target,
  screens = [1, 2].map((target) => ({ ...connected, target })),
) {
  return { ...connected, target, screens, expiredTargets: [] };
}

test("failed emergency commands survive polls and only the latest attempt per TV wins", async () => {
  let status = { ...multi(1), groupRevision: 8 };
  let reject = true;
  const late = Promise.withResolvers();
  let delay = true;
  const controller = createScreenController(async ({ action, target }) => {
    if (action === "status") return status;
    if (action === "blank" && delay) {
      delay = false;
      return late.promise;
    }
    if (reject) throw Error("Transport failed");
    return { ...status, target };
  });
  await controller.poll();
  const failures = () =>
    controller.state
      .getState()
      .emergencyFailures.map((f) => [f.action, f.screens.map((s) => s.target)]);
  const first = controller.blank(status, 0);
  await controller.stopAudio(status);
  await controller.blank(status, 1);
  await controller.poll();
  assert.deepEqual(failures(), [
    ["blank", [1]],
    ["stopAudio", [1, 2]],
  ]);
  reject = false;
  await controller.blank(status, 1);
  late.reject(Error("Delayed blank failed"));
  await first;
  assert.deepEqual(failures(), [
    ["blank", [2]],
    ["stopAudio", [1, 2]],
  ]);
  await controller.stopAudio(status);
  assert.deepEqual(failures(), [["blank", [2]]]);
  status = { ...status, epoch: "another host" };
  await controller.poll();
  assert.deepEqual(failures(), []);
});

test("an old audio failure does not undo a confirmed stop or leak to a new host", async () => {
  for (const reconnect of [false, true]) {
    let status = multi(1);
    const late = Promise.withResolvers();
    let first = true;
    const controller = createScreenController(async ({ action }) => {
      if (action === "stopAudio" && first) {
        first = false;
        return late.promise;
      }
      return status;
    });
    await controller.poll();
    const waiting = controller.stopAudio(status);
    assert.equal(first, false);
    if (reconnect) {
      status = { ...status, epoch: "replacement" };
      await controller.poll();
    } else {
      await controller.stopAudio(status);
    }
    late.reject(Error("Older audio failure"));
    await waiting;
    assert.deepEqual(controller.state.getState().emergencyFailures, []);
    assert.equal(controller.state.getState().error, null);
  }
});

test("a late group playback reply refreshes the selected screen without replacing its preview", async () => {
  const first = multi(1);
  const second = multi(2);
  const group = first.screens.map((screen) => ({
    ...screen,
    presentationId: "shared",
    playback: { id: "show", seq: 10 + screen.target },
  }));
  const pending = Promise.withResolvers();
  const calls = [];
  const controller = createScreenController(
    async (input) => {
      calls.push(input);
      if (input.action === "playback") return pending.promise;
      if (input.action === "preview") return { ...second, preview };
      return input.target === 2 ? second : first;
    },
    async () => true,
  );
  await controller.poll();
  const pause = controller.playback(first, group[0], { op: "pause" }, group);
  assert.deepEqual(calls.at(-1), {
    action: "playback",
    epoch: first.epoch,
    target: 0,
    revision: 4,
    presentationId: "shared",
    playback: { id: "show", seq: 11, op: "pause", sequences: { 1: 11, 2: 12 } },
  });
  await controller.select(first, 2);
  const source = { id: "river" };
  await controller.run(second, { action: "preview", source });
  pending.resolve(first);
  await pause;
  assert.deepEqual(calls.at(-1), { action: "status", target: 2 });
  assert.equal(controller.state.getState().status.target, 2);
  assert.equal(controller.state.getState().preview.source, source);
});

test("a late playback command cannot mutate a buffering presentation", async () => {
  const group = multi(1).screens.map((s) => ({
    ...s,
    display: "showing",
    presentationId: "shared",
    playback: { id: "old", seq: 2 },
  }));
  const before = multi(1, group);
  const now = multi(1, [
    group[0],
    { ...group[1], pendingPlayback: { id: "new" } },
  ]);
  const sent = [];
  const controller = createScreenController(async (input) => {
    if (input.action !== "status") sent.push(input.playback.op);
    return now;
  });
  await controller.poll();
  await assert.rejects(
    controller.playback(before, group[0], { op: "level", value: 0.2 }),
    /finish switching/,
  );
  await assert.rejects(
    controller.playback(
      before,
      group[0],
      { op: "trigger", trackId: "door" },
      group,
    ),
    /finish switching/,
  );
  await controller.playback(now, now.screens[1], { op: "cancel", id: "new" });
  await controller.playback(now, now.screens[0], {
    op: "calibrate",
    muted: true,
  });
  assert.deepEqual(sent, ["cancel", "calibrate"]);
});

test("playback cannot span two presentations or infer one from the media ID", async () => {
  const seen = multi(1);
  const controller = createScreenController(async () => seen);
  controller.state.setState({ status: seen });
  const speaker = { ...seen.screens[0], playback: { id: "shared", seq: 3 } };
  const first = { ...speaker, presentationId: "first" };
  const second = { ...speaker, target: 2, presentationId: "second" };
  await assert.rejects(
    controller.playback(seen, speaker, { op: "pause" }),
    /presentation changed/,
  );
  await assert.rejects(
    controller.playback(seen, first, { op: "pause" }, [first, second]),
    /presentation changed/,
  );
});

test("the sound check targets one blank TV or all eligible TVs with a single command", async () => {
  const first = { ...connected, target: 1, soundTest: "ready" };
  const second = { ...first, target: 2 };
  const calls = [];
  let status = multi(1, [first, { ...second, display: "showing" }]);
  const controller = createScreenController(
    async (input) => {
      if (input.action !== "status") calls.push(input);
      return status;
    },
    () => assert.fail("sound check should not flush the scene"),
  );
  const testSound = { action: "testSound" };
  await controller.poll();
  await controller.run(status, testSound);
  const command = { ...testSound, epoch: status.epoch, revision: 4 };
  assert.deepEqual(calls, [{ ...command, target: 1 }]);
  const previous = status;
  status = multi(0, status.screens);
  await controller.select(previous, 0);
  await controller.run(status, testSound);
  for (const soundTest of [undefined, "unsupported", "buffering", "playing"]) {
    status = multi(0, [first, { ...second, soundTest }]);
    await controller.poll();
    await controller.run(status, testSound);
  }
  assert.equal(calls.length, 1);
  status = multi(0, [
    { ...first, soundTest: "timedOut" },
    { ...second, soundTest: "finished" },
  ]);
  await controller.poll();
  await controller.run(status, testSound);
  assert.deepEqual(calls.slice(1), [{ ...command, target: 0 }]);
});

test("a sound test delayed past the watchdog cannot start after recovery", async (t) => {
  const timers = t.mock.method(globalThis, "setTimeout", () => undefined);
  const slow = Promise.withResolvers();
  const calls = [];
  const ready = multi(1, [{ ...connected, target: 1, soundTest: "ready" }]);
  let live = ready;
  let started = false;
  const controller = createScreenController(async (input) => {
    calls.push(input);
    if (input.action === "testSound") {
      await slow.promise;
      started = input.revision === live.revision;
    }
    if (input.action === "cancelShow" && input.revision === live.revision)
      live = { ...live, revision: live.revision + 1 };
    return live;
  });
  await controller.poll();
  const pending = controller.run(ready, { action: "testSound" });
  timers.mock.calls.at(-1).arguments[0]();
  await pending;
  assert.deepEqual(calls.at(-1), {
    action: "cancelShow",
    epoch: ready.epoch,
    target: ready.target,
    revision: ready.revision,
  });
  assert.equal(controller.state.getState().uncertain, false);
  slow.resolve();
  await slow.promise;
  await controller.poll();
  assert.equal(started, false);
});

test("a rejected sound check leaves the original screen revision alone", async () => {
  const calls = [];
  const ready = multi(1, [{ ...connected, target: 1, soundTest: "ready" }]);
  const controller = createScreenController(async ({ action }) => {
    calls.push(action);
    if (action === "testSound") throw new Error("Wait for a blank screen.");
    return ready;
  });
  await controller.poll();
  await controller.run(ready, { action: "testSound" });
  assert.deepEqual(calls, ["status", "testSound", "status"]);
  assert.match(controller.state.getState().error, /blank screen/);
});

test("Blank interrupts a slow sound check and never follows it onto a new picture", async () => {
  const pending = Promise.withResolvers();
  const calls = [];
  const ready = multi(1, [{ ...connected, target: 1, soundTest: "ready" }]);
  let status = ready;
  const controller = createScreenController(async (input) => {
    if (input.action !== "status") calls.push(input.action);
    if (input.action === "testSound") return pending.promise;
    if (input.action === "blank") status = { ...ready, revision: 6 };
    return status;
  });
  await controller.poll();
  const testing = controller.run(ready, { action: "testSound" });
  await controller.run(ready, { action: "blank" });
  pending.resolve({ ...ready, revision: 5, soundTest: "buffering" });
  await testing;
  assert.equal(controller.state.getState().status.revision, 6);
  status = { ...ready, revision: 7, display: "showing" };
  await controller.poll();
  await controller.run(ready, { action: "blank" });
  assert.deepEqual(calls, ["testSound", "blank"]);
});

test("unchanged screen polls stay silent while paint, size and connection changes still publish", async () => {
  const status = multi(1);
  const second = status.screens[1];
  second.display = "sending";
  second.dimensions = [720, 1280];
  let reads = 0;
  let offline = false;
  const controller = createScreenController(
    async () => {
      reads++;
      if (offline) throw new Error("offline");
      return structuredClone(status);
    },
    async () => true,
  );
  await controller.poll();
  const initial = controller.state.getState();
  const updates = [];
  const unsubscribe = controller.state.subscribe((state) =>
    updates.push(state),
  );
  for (let i = 0; i < 5; i++) await controller.poll();
  assert.equal(reads, 6);
  assert.equal(controller.state.getState(), initial);
  assert.equal(updates.length, 0);

  // An unselected display can acknowledge paint or rotate without a new revision.
  second.display = "showing";
  await controller.poll();
  second.dimensions = [1280, 720];
  await controller.poll();
  await controller.poll();
  assert.equal(updates.length, 2);
  assert.equal(updates[0].status.screens[1].display, "showing");
  assert.deepEqual(updates[1].status.screens[1].dimensions, [1280, 720]);

  offline = true;
  await controller.poll();
  offline = false;
  await controller.poll();
  assert.deepEqual(
    updates.slice(2).map((state) => state.uncertain),
    [true, false],
  );
  unsubscribe();
});

test("scene previews are private, size-bound, and invalid after a changed destination", async () => {
  const calls = [];
  const scene = { name: "Unsent", items: [], notes: "my notes" };
  let status = multi(0);
  status.screens.forEach((s) => (s.dimensions = [1920, 1080]));
  const controller = createScreenController(
    async (input) => {
      calls.push(input);
      return input.action === "preview"
        ? { ...status, preview: { ...preview, data: "abc" } }
        : status;
    },
    async () => true,
  );
  // Start with an individual display then explicitly switch to the group.
  status = { ...status, target: 1 };
  await controller.poll();
  status = { ...status, target: 0 };
  await controller.select({ ...status, target: 1 }, 0);
  await controller.run(status, { action: "preview", source: { scene } });
  assert.equal(controller.state.getState().preview.data, "abc");
  assert.equal(controller.state.getState().status.preview, undefined);
  status = {
    ...status,
    screens: status.screens.map((s) =>
      s.target === 2 ? { ...s, dimensions: [720, 1280] } : s,
    ),
  };
  await controller.poll();
  assert.equal(controller.state.getState().preview, null);
  await controller.run(status, { action: "show" });
  assert.equal(
    calls.some((c) => c.action === "show"),
    false,
  );
  await controller.run(status, { action: "preview", source: { scene } });
  await controller.run(status, { action: "show" });
  assert.deepEqual(calls.at(-1), {
    action: "show",
    target: 0,
    scene,
    proof: preview.proof,
    epoch: status.epoch,
    revision: status.revision,
  });
});

test("connect opens an idle screen and resumes a pending phrase without creating another pairing", async () => {
  const calls = [];
  const waiting = {
    ...connected,
    phase: "pending",
    target: 2,
    phrase: "green fox",
  };
  let status = { ...multi(1, []), phase: "idle" };
  const controller = createScreenController(
    async (command) => {
      calls.push([command.action, command.target]);
      if (command.target === 2)
        return { ...status, ...waiting, screens: status.screens };
      return status;
    },
    async () => true,
  );
  await controller.poll();
  await controller.connect();
  status = multi(1, [{ ...connected, target: 1 }, waiting]);
  await controller.poll();
  await controller.connect();
  await controller.connect();
  assert.equal(controller.state.getState().status.phrase, waiting.phrase);
  assert.deepEqual(calls, [
    ["status", 1],
    ["open", 1],
    ["status", 1],
    ["status", 2],
  ]);
});

test("a temporary picture never flushes editor drafts or needs a save before quick Show", async () => {
  const status = multi(1);
  const screen = status.screens[0];
  Object.assign(screen, { display: "showing", variant: "inn" });
  const calls = [];
  const controller = createScreenController(
    async ({ action }) => {
      calls.push(action);
      return action === "preview" ? { ...status, preview } : status;
    },
    async () => assert.fail("Now playing must not flush any private edits"),
  );
  await controller.poll();
  const source = { id: "river" };
  const approval = await controller.inspect(status, source, 1, () => true);
  await controller.run(
    status,
    { action: "show" },
    {
      target: 1,
      valid: () => true,
      approval: { source, proof: approval.proof },
    },
  );
  assert.deepEqual(calls, ["status", "preview", "show"]);
  assert.equal(controller.state.getState().error, null);
  assert.equal("saveLiveScene" in controller, false);
});

test("reading a confirmed live scene and blanking the group use their own screen revisions", async () => {
  const calls = [];
  const scene = { id: "inn", name: "Inn" };
  const status = { ...multi(1), groupRevision: 17 };
  const second = {
    ...status.screens[1],
    revision: 9,
    sceneId: "inn",
    display: "showing",
  };
  status.screens[1] = second;
  const controller = createScreenController(
    async (input) => {
      calls.push(input);
      if (input.action === "readLive")
        return { ...status, ...second, live: scene };
      return status;
    },
    async () => true,
  );
  await controller.poll();
  assert.deepEqual(await controller.live(status, second), scene);
  assert.deepEqual(calls.at(-1), {
    action: "readLive",
    target: 2,
    epoch: status.epoch,
    revision: 9,
  });
  assert.equal(controller.state.getState().status.live, undefined);
  await controller.blank(status, 0);
  assert.deepEqual(calls.at(-2), {
    action: "blank",
    target: 0,
    epoch: status.epoch,
    revision: 17,
  });
  await assert.rejects(
    () => controller.live(status, { ...second, revision: 8 }),
    /picture changed/,
  );
});

test("Add screen checks the free slot before opening one pairing window", async () => {
  const first = multi(1, [{ ...connected, target: 1 }]);
  const free = { ...multi(2, first.screens), phase: "idle", revision: 0 };
  const pairing = { ...free, phase: "pairing", revision: 1 };
  pairing.screens = [...first.screens, { target: 2, phase: "pairing" }];
  const calls = [];
  const controller = createScreenController(
    async (input) => {
      calls.push(input);
      if (input.action === "open") return pairing;
      return input.target === 2 ? free : first;
    },
    async () => true,
  );
  await controller.poll();
  await controller.select(first, "add");
  await controller.select(pairing, "add");
  assert.deepEqual(calls, [
    { action: "status", target: 1 },
    { action: "status", target: 2 },
    { action: "open", epoch: first.epoch, revision: 0, target: 2 },
  ]);
  assert.equal(controller.state.getState().status.phase, "pairing");
  assert.equal(nextScreen(multi(3, [{ target: 3, phase: "pending" }])), null);
  assert.equal(
    nextScreen(
      multi(
        1,
        Array.from({ length: 8 }, (_, i) => ({ target: i + 1 })),
      ),
    ),
    null,
  );
});

test("switching targets discards the preview, stale GM actions and late polls even at matching revisions", async () => {
  const first = multi(1);
  const late = Promise.withResolvers();
  const calls = [];
  const controller = createScreenController(
    async (input) => {
      calls.push(input);
      if (input.action === "preview") return { ...first, preview };
      if (calls.length > 1 && input.action === "status" && input.target === 1)
        return late.promise;
      return multi(input.target ?? 1);
    },
    async () => true,
  );
  await controller.poll();
  await controller.run(first, {
    action: "preview",
    source: { id: "river" },
  });
  const stale = controller.poll();
  await controller.select(first, 2);
  late.resolve(first);
  await stale;
  const second = controller.state.getState().status;
  assert.equal(second.target, 2);
  assert.equal(controller.state.getState().preview, null);
  await controller.run(first, { action: "blank" });
  await controller.run(second, { action: "show" });
  assert.equal(calls.at(-1).action, "status");
  await controller.run(second, { action: "page", page: 2 });
  assert.deepEqual(calls.at(-1), {
    action: "page",
    epoch: second.epoch,
    revision: 4,
    target: 2,
    page: 2,
  });
});

test("All screens sends one targeted preview, Show and Blank, with individual actions unavailable", async () => {
  const calls = [];
  const group = { ...multi(0), revision: 12, display: "mixed" };
  const controller = createScreenController(
    async (input) => {
      calls.push(input);
      if (input.action === "preview") return { ...group, preview };
      if (input.action === "show")
        return { ...group, revision: 13, display: "sending" };
      if (input.action === "blank")
        return { ...group, revision: 14, display: "clearing" };
      return input.target === 0 ? group : multi(1);
    },
    async () => true,
  );
  await controller.poll();
  await controller.select(multi(1), 0);
  assert.equal(
    displayLabel(controller.state.getState().status),
    "Different items",
  );
  await controller.run(group, { action: "page", page: 2 });
  await controller.run(group, { action: "disconnect" });
  await controller.run(group, { action: "preview", source: { id: "river" } });
  await controller.run(group, { action: "show" });
  await controller.run(controller.state.getState().status, { action: "blank" });
  const version = { epoch: group.epoch, revision: 12, target: 0 };
  assert.deepEqual(calls.slice(1), [
    { action: "status", target: 0 },
    { action: "preview", ...version, id: "river" },
    { action: "show", ...version, id: "river", proof: preview.proof },
    { action: "blank", ...version, revision: 13 },
  ]);
});

test("group approval expires on a roster change and recovery remains bound to all screens", async () => {
  let group = multi(0);
  const calls = [];
  const controller = createScreenController(
    async (input) => {
      calls.push(input);
      if (input.action === "preview") return { ...group, preview };
      if (input.action === "show") throw new Error("Lost reply");
      if (input.action === "cancelShow") return { ...group, revision: 6 };
      return input.target === 0 ? group : multi(1);
    },
    async () => true,
  );
  await controller.poll();
  await controller.select(multi(1), 0);
  const prepare = { action: "preview", source: { id: "river" } };
  await controller.run(group, prepare);
  group = { ...group, revision: 5, screens: group.screens.slice(1) };
  await controller.poll();
  await controller.run(group, { action: "show" });
  assert.equal(calls.at(-1).action, "status");
  await controller.run(group, prepare);
  await controller.run(group, { action: "show" });
  assert.deepEqual(calls.at(-1), {
    action: "cancelShow",
    epoch: group.epoch,
    target: 0,
    revision: 5,
  });
  assert.equal(controller.state.getState().status.target, 0);
});

test("an expired TV remains dismissible while another screen is selected", async () => {
  let live = { ...multi(1), expiredTargets: [3] };
  const controller = createScreenController(
    async (input) => ({ ...live, target: input.target ?? 1 }),
    async () => true,
  );
  await controller.poll();
  await controller.select(live, 2);
  assert.deepEqual(controller.state.getState().previousTargets, [3]);
  controller.state.setState({ checkPreviousScreen: false });
  await controller.poll();
  assert.equal(controller.state.getState().checkPreviousScreen, false);
  live = { ...live, expiredTargets: [3, 4] };
  await controller.poll();
  assert.deepEqual(controller.state.getState().previousTargets, [4]);
});

test("external revisions invalidate the approved handout for the selected audience", async () => {
  for (const target of [1, 0]) {
    let live = multi(1);
    const controller = createScreenController(
      async (input) => {
        if (input.action === "preview") return { ...live, preview };
        if (input.action === "blank") return { ...live, revision: 6 };
        live = { ...live, target: input.target ?? 1 };
        return live;
      },
      async () => true,
    );
    await controller.poll();
    if (target === 0) await controller.select(live, 0);
    await controller.run(live, { action: "preview", source: { id: "river" } });
    live = {
      ...live,
      revision: 5,
      screens: [...live.screens, { target: 3, phase: "pending" }],
    };
    await controller.poll();
    assert.equal(controller.state.getState().preview, null);
  }
});
