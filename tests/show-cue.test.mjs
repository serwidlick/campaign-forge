import assert from "node:assert/strict";
import test from "node:test";
import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { act } from "react";
import { loadModule } from "./load-module.mjs";
import { mount } from "./react-probe.mjs";

globalThis.document = { activeElement: null };
globalThis.HTMLElement = class {};

// The two saves in a quick Show are asynchronous. The second one happens
// after the preview's own checks, immediately before the host sees Show.
async function presentation(
  t,
  duringSave,
  {
    silentShow,
    wholeBody = false,
    reviewRequired = false,
    inspect = false,
    review,
    pendingRoll,
    variant,
  } = {},
) {
  const scene = { id: "road", name: "Hill road", items: [{ kind: "text" }] };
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
  const commands = [];
  const destinations = [];
  const screen = {
    target: 1,
    revision: 1,
    phase: "connected",
    display: "showing",
    dimensions: [1280, 720],
    sceneId: scene.id,
    variant,
    presentationId: "show-first",
    playback: { id: "first", sceneId: scene.id, tracks: [] },
  };
  const screens = [screen];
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
      target,
      groupRevision: screens.length,
      revision: target === 0 ? screens.length : screen.revision,
      screens,
    });
  let usePlayback, useSceneTarget, useShowCue, controller, entry, live, cue;
  let saves = 0;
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
        async ({ action, target }) => {
          if (action === "preview" || action === "show") {
            commands.push(action);
            destinations.push(target);
          }
          if (action === "preview")
            return {
              ...status(target),
              preview: {
                proof: "checked",
                wholeBody,
                reviewRequired,
                ...(review && { data: "private frame" }),
              },
            };
          if (action === "show")
            for (const tv of screens)
              if (!target || tv.target === target)
                tv.pendingPlayback = { id: "next", sceneId: scene.id };
          return status(target);
        },
        async () => {
          if (++saves === 2) await duringSave?.({ useCampaignStore, playlist });
          return true;
        },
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
  if (review) {
    let showing;
    await act(async () => {
      showing = cue.show(entry, inspect);
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.deepEqual(commands, ["preview"]);
    assert.ok(cue.reviewing);
    await act(async () => {
      review(cue.reviewing, controller);
      await showing;
    });
  } else await act(() => cue.show(entry));
  return {
    commands,
    destinations,
    targets: () => cue.targets,
    mixer: () => live.target?.group.map((s) => s.target),
    refusal: cue.refused,
    playing: () => live.state?.mix.id,
    silent: () => cue.silent,
    async finish(id) {
      for (const tv of screens) {
        if (!tv.pendingPlayback) continue;
        delete tv.pendingPlayback;
        tv.mediaShow = id;
        tv.presentationId = "show-" + id;
        tv.revision++;
      }
      screen.playback = { ...screen.playback, id };
      await act(() => controller.poll());
    },
  };
}

test("a whole handout needs a private preview and explicit Show", async (t) => {
  const result = await presentation(t, undefined, { wholeBody: true });
  assert.deepEqual(result.commands, ["preview"]);
  assert.match(result.refusal.reason, /handout/i);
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

test("deleting a playlist cue in the last save prevents dispatch", async (t) => {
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

test("losing the linked beat before dispatch invalidates the preview", async (t) => {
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

test("private inspection can be cancelled without authorising a public Show", async (t) => {
  const result = await presentation(t, undefined, {
    inspect: true,
    review({ preview, finish }) {
      assert.equal(preview.preview.data, "private frame");
      finish("cancel");
    },
  });
  assert.deepEqual(result.commands, ["preview"]);
  assert.equal(result.refusal, undefined);
});

test("a newly eligible private page requires review and one explicit Show", async (t) => {
  const result = await presentation(t, undefined, {
    reviewRequired: true,
    review({ preview, finish }) {
      assert.equal(preview.preview.reviewRequired, true);
      finish("show");
      finish("show");
    },
  });
  assert.deepEqual(result.commands, ["preview", "show"]);
});

test("changing a pending roll invalidates a reviewed loss without sending its value", async (t) => {
  let token = "first";
  const result = await presentation(t, undefined, {
    pendingRoll: () => token,
    review({ preview, finish }) {
      assert.ok(preview.pendingRoll);
      token = "new";
      assert.equal(preview.valid(), false);
      finish("show");
    },
  });
  assert.deepEqual(result.commands, ["preview"]);
  assert.match(result.refusal.reason, /changed/i);
});

test("review all outgoing screens for one shared variant and recheck before sending", async (t) => {
  const result = await presentation(t, undefined, {
    silentShow: "first",
    variant: "last",
    review({ preview, finish }, controller) {
      assert.equal(preview.copies.length, 1);
      assert.deepEqual(
        preview.targets.map((s) => s.target),
        [1, 2],
      );
      const status = structuredClone(controller.state.getState().status);
      status.screens[1].countdownSeq = 1;
      controller.state.setState({ status });
      assert.equal(preview.valid(), false);
      finish("show");
    },
  });
  assert.deepEqual(result.commands, ["preview"]);
});
