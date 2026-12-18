import assert from "node:assert/strict";
import test from "node:test";
import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { act } from "react";
import { loadModule } from "./load-module.mjs";
import { mount } from "./react-probe.mjs";

globalThis.document = { activeElement: null };
globalThis.HTMLElement = class {};

async function presentation(
  t,
  duringValidation,
  {
    silentShow,
    fromStill = false,
    wholeBody = false,
    reviewRequired = false,
    pendingRoll,
    variant,
    display = "showing",
    pendingPlayback,
    supersedePlayback = true,
  } = {},
) {
  const scene = { id: "road", name: "Hill road", items: [{ kind: "text" }] };
  if (fromStill) scene.tracks = [{ id: "soundtrack" }];
  const session = { type: "session", id: "trip", beats: [{ id: "gate" }] };
  const playlist = {
    id: "circle",
    revision: "one",
    data: {
      kind: "playlist",
      cues: [
        { id: "start", sceneId: scene.id },
        { id: "end", sceneId: scene.id, sessionId: session.id, beatId: "gate" },
      ],
    },
  };
  const input = {
    scenes: [scene],
    records: [playlist],
    sceneVersion: 14,
    playbackRevision: 3,
    trash: [],
    media: [],
  };
  const requests = [];
  const destinations = [];
  const replacements = [];
  const screen = {
    target: 1,
    revision: 1,
    phase: "connected",
    display,
    pendingPlayback,
    dimensions: [1280, 720],
    sceneId: scene.id,
    variant,
    presentationId: "show-first",
    playback: { id: "first", sceneId: scene.id, tracks: [] },
  };
  const screens = [screen];
  if (fromStill) {
    screen.sceneId = "still";
    screen.playback = undefined;
    screen.mediaCapabilities = { audio: true };
  }
  if (silentShow) {
    screen.mediaShow = screen.playback.id;
    screens.push({
      ...screen,
      target: 2,
      playback: undefined,
      presentationId: "show-" + silentShow,
      mediaShow: silentShow,
    });
  }
  const status = (target = 1) =>
    structuredClone({
      ...screen,
      epoch: "host",
      supersedePlayback,
      target,
      groupRevision: screens.length,
      revision: target === 0 ? screens.length : screen.revision,
      screens,
    });
  let usePlayback, useSceneTarget, useShowCue, controller, entry, live, cue;
  await mount(
    t,
    () => {
      live = useSceneTarget(usePlayback(controller));
      cue = useShowCue(live, pendingRoll);
    },
    async () => {
      mockIPC(() => globalThis.structuredClone(input), {
        shouldMockEvents: true,
      });
      const [
        playback,
        target,
        show,
        { createScreenController },
        { useCampaignStore },
        { cueList },
      ] = await loadModule([
        "/src/features/table/use-playback.ts",
        "/src/features/table/use-scene-target.ts",
        "/src/features/table/use-show-cue.ts",
        "/src/features/table/screen-controller.ts",
        "/src/stores/campaign-store.ts",
        "/src/features/scenes/cue-list.ts",
      ]);
      usePlayback = playback.usePlayback;
      useSceneTarget = target.useSceneTarget;
      useShowCue = show.useShowCue;
      useCampaignStore.setState({ elements: [session] });
      entry = cueList(input.scenes, playlist, [session])[1];
      controller = createScreenController(
        async (request) => {
          const { action, target, supersedePlaybackId } = request;
          if (action === "preview" || action === "show") {
            requests.push(request);
            destinations.push(target);
            replacements.push(supersedePlaybackId);
          }
          if (action === "preview") {
            await duringValidation?.({
              useCampaignStore,
              playlist,
              screens,
              showAgain: () => cue.show(entry),
            });
            return {
              ...status(target),
              preview: {
                proof: "checked",
                wholeBody,
                reviewRequired,
                data: "private frame",
              },
            };
          }
          if (action === "show")
            for (const tv of screens)
              if (!target || tv.target === target)
                tv.pendingPlayback = { id: "next", sceneId: scene.id };
          return status(target);
        },
        async () => assert.fail("Quick Show must never flush a private draft"),
      );
      controller.state.setState({ status: status() });
    },
  );
  if (silentShow && silentShow !== "first") {
    assert.equal(live.target, undefined);
    await act(() =>
      live.choose(
        live.playback.scenes.find((s) => s.presentationId === "show-first").key,
      ),
    );
  }
  await act(() => cue.show(entry));
  return {
    requests,
    commands: requests.map((c) => c.action),
    destinations,
    replacements,
    targets: () => cue.targets,
    mixer: () => live.target?.group.map((s) => s.target),
    refusal: cue.refused,
    playing: () => live.state?.mix.id,
    silent: () => cue.silent,
    async finish(id, { playbackId = id, pairingRevision } = {}) {
      for (const tv of screens) {
        if (!tv.pendingPlayback) continue;
        delete tv.pendingPlayback;
        tv.mediaShow = id;
        tv.presentationId = "show-" + id;
        tv.revision++;
        if (pairingRevision) tv.pairingRevision = pairingRevision;
      }
      screen.playback = { ...screen.playback, id: playbackId };
      await act(() => controller.poll());
    },
  };
}

test("a whole handout stays off the TVs and directs the GM to Scenes", async (t) => {
  const result = await presentation(t, undefined, {
    wholeBody: true,
    variant: "temporary",
  });
  assert.deepEqual(result.commands, ["preview"]);
  assert.match(result.refusal.reason, /handout/i);
  assert.match(result.refusal.reason, /Scenes/);
});

test("Show keeps a silent TV in the audience without adding it to the mixer", async (t) => {
  const result = await presentation(t, undefined, { silentShow: "first" });
  assert.deepEqual(result.destinations, [0, 0]);
  assert.deepEqual(result.targets(), [1, 2]);
  assert.deepEqual(result.mixer(), [1]);
  await result.finish("next");
  assert.deepEqual(result.targets(), [1, 2]);
  assert.deepEqual(result.mixer(), [1]);
  assert.equal(result.playing(), "next");
});

test("the same scene shown separately on a silent TV stays independent", async (t) => {
  const result = await presentation(t, undefined, { silentShow: "another" });
  assert.deepEqual(result.destinations, [1, 1]);
  assert.deepEqual(result.targets(), [1]);
});

test("deleting a playlist cue during host validation prevents dispatch", async (t) => {
  const result = await presentation(t, async ({ playlist }) => {
    playlist.data.cues.pop();
    await emit("campaign-files-changed", {
      scenesChanged: true,
      sceneFilesOnly: true,
      sceneLayoutsOnly: true,
      elementIds: [],
    });
  });
  assert.deepEqual(result.commands, ["preview"]);
  assert.match(result.refusal.reason, /playlist/i);
});

test("losing the linked beat before dispatch invalidates the switch", async (t) => {
  const result = await presentation(t, ({ useCampaignStore }) => {
    useCampaignStore.setState({
      elements: [{ type: "session", id: "trip", beats: [] }],
    });
  });
  assert.deepEqual(result.commands, ["preview"]);
  assert.match(result.refusal.reason, /beat/i);
});

test("a repeat keeps the old mixer during buffering and follows the exact accepted playback", async (t) => {
  const result = await presentation(t, () =>
    emit("campaign-files-changed", { elementIds: ["unrelated"] }),
  );
  assert.deepEqual(result.commands, ["preview", "show"]);
  assert.equal(result.playing(), "first");
  await result.finish("next");
  assert.equal(result.playing(), "next");
  assert.equal(result.silent(), false);
});

test("a second activation during host validation sends only one Show", async (t) => {
  let repeated = false;
  const result = await presentation(t, ({ showAgain }) => {
    if (repeated) return;
    repeated = true;
    return showAgain();
  });
  assert.deepEqual(result.commands, ["preview", "show"]);
  assert.equal(result.requests[1].proof, "checked");
  assert.ok(!JSON.stringify(result.requests).includes("private frame"));
});

test("a saved scene with private source layers switches directly", async (t) => {
  const result = await presentation(t, undefined, { reviewRequired: true });
  assert.deepEqual(result.commands, ["preview", "show"]);
  assert.equal(result.refusal, undefined);
});

test("a scene with sound can follow a still in one action", async (t) => {
  const result = await presentation(t, undefined, { fromStill: true });
  assert.deepEqual(result.commands, ["preview", "show"]);
  assert.deepEqual(result.destinations, [1, 1]);
});

test("an unpublished roll does not interrupt a direct switch", async (t) => {
  const result = await presentation(t, undefined, {
    pendingRoll: () => "unpublished-roll-token",
  });
  assert.deepEqual(result.commands, ["preview", "show"]);
  assert.ok(
    !JSON.stringify(result.requests).includes("unpublished-roll-token"),
  );
});

test("a new roll during host validation cancels a stale direct switch", async (t) => {
  let token = "first";
  const result = await presentation(
    t,
    () => {
      token = "new";
    },
    { pendingRoll: () => token },
  );
  assert.deepEqual(result.commands, ["preview"]);
  assert.match(result.refusal.reason, /changed/i);
});

test("a temporary variant changing on one TV still switches both directly", async (t) => {
  const result = await presentation(
    t,
    ({ screens }) => {
      screens[1].variant = "other";
    },
    { silentShow: "first", variant: "temporary" },
  );
  assert.deepEqual(result.commands, ["preview", "show"]);
  assert.deepEqual(result.destinations, [0, 0]);
  assert.equal(result.refusal, undefined);
});

test("a clock change on the silent TV invalidates a direct switch", async (t) => {
  const result = await presentation(
    t,
    ({ screens }) => {
      screens[1].countdownSeq = 1;
    },
    { silentShow: "first", variant: "temporary" },
  );
  assert.deepEqual(result.commands, ["preview"]);
  assert.deepEqual(result.destinations, [0]);
  assert.match(result.refusal.reason, /changed/i);
});

test("a paint receipt arriving during Preview does not block the next Show", async (t) => {
  const result = await presentation(
    t,
    ({ screens }) => {
      screens[0].display = "showing";
    },
    { display: "sending" },
  );
  assert.deepEqual(result.commands, ["preview", "show"]);
  assert.deepEqual(result.replacements, [undefined, undefined]);
});

const pendingPlayback = { id: "buffering", sceneId: "ferry" };
test("Show can replace the exact pending proposal on both screens", async (t) => {
  const result = await presentation(t, undefined, {
    silentShow: "first",
    pendingPlayback,
  });
  assert.deepEqual(result.commands, ["preview", "show"]);
  assert.deepEqual(result.replacements, ["buffering", "buffering"]);
  assert.deepEqual(result.destinations, [0, 0]);
  assert.equal(result.playing(), "first");
  await result.finish("next");
  assert.equal(result.playing(), "next");
});

test("refusing a whole handout leaves a buffering Show intact", async (t) => {
  const result = await presentation(t, undefined, {
    wholeBody: true,
    pendingPlayback,
  });
  assert.deepEqual(result.commands, ["preview"]);
  assert.deepEqual(result.replacements, ["buffering"]);
  assert.match(result.refusal.reason, /handout/i);
});

test("a split pending group during validation cannot supersede either proposal", async (t) => {
  const result = await presentation(
    t,
    ({ screens }) => {
      screens[1].pendingPlayback = { ...pendingPlayback, id: "other" };
    },
    { silentShow: "first", pendingPlayback },
  );
  assert.deepEqual(result.commands, ["preview"]);
  assert.deepEqual(result.replacements, ["buffering"]);
  assert.match(result.refusal.reason, /changed/i);
});

test("an older host cannot safely replace a pending switch", async (t) => {
  const result = await presentation(t, undefined, {
    pendingPlayback,
    supersedePlayback: false,
  });
  assert.deepEqual(result.commands, []);
  assert.match(result.refusal.reason, /update the host/i);
});

for (const [problem, patch] of [
  ["old mixer", { playbackId: "first" }],
  ["reused slot", { pairingRevision: 2 }],
]) {
  test(
    "a matching media receipt cannot authorize the " + problem,
    async (t) => {
      const result = await presentation(t, undefined, {
        silentShow: "first",
        pendingPlayback,
      });
      await result.finish("next", patch);
      assert.equal(result.playing(), undefined);
      assert.equal(result.targets(), undefined);
    },
  );
}
