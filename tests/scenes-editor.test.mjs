import assert from "node:assert/strict";
import test from "node:test";
import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { act, Children, createElement, StrictMode } from "react";

import { loadModule } from "./load-module.mjs";
import { find, mount } from "./react-probe.mjs";

// Mirror the current host's two list responses in editing tests.
function mockSceneHost(reply, options) {
  mockIPC(async (name, args) => {
    const response = await reply(name, args);
    if (name !== "scene_command" || args.input.action !== "list")
      return response;
    const data = {
      sceneVersion: 14,
      playbackRevision: 3,
      records: [],
      trash: [],
      ...response,
    };
    if (args.input.layoutsOnly) {
      delete data.media;
      delete data.clips;
      delete data.builtInSounds;
      delete data.mediaWarnings;
    }
    return data;
  }, options);
}

const {
  newItem,
  newScene,
  catalog,
  describe,
  duplicate,
  edit,
  moveLayer,
  openDraft,
  pagedSource,
  pan,
  playOrder,
  previewRevision,
  redo,
  references,
  sameLayout,
  samePicture,
  searchByName,
  swap,
  transform,
  undo,
} = await loadModule("/src/features/scenes/model.ts");

test("live comparisons ignore private metadata but detect public geometry, crops, appearance and order", () => {
  const map = newItem("map", "village");
  const text = { ...newItem("text"), text: "North" };
  const a = { ...newScene(), items: [map, text] };
  const change = (patch) => ({ ...a, items: [{ ...map, ...patch }, text] });
  assert.equal(
    samePicture(a, change({ view: null, locked: true, id: "another" })),
    true,
  );
  assert.equal(
    samePicture(a, {
      ...a,
      notes: "draft",
      items: [map, { ...text, hidden: true }, text],
    }),
    true,
  );
  for (const patch of [
    { view: { center: [0, 0], zoom: 1 } },
    { annotations: { ...map.annotations, pins: !map.annotations.pins } },
    { sourceId: "city" },
    { fit: "cover" },
    { transparent: true },
    { rect: [0.1, 0, 0.9, 1] },
    { hidden: true },
  ])
    assert.equal(samePicture(a, change(patch)), false);
  assert.equal(samePicture(a, { ...a, canvas: [9, 16] }), false);
  assert.equal(samePicture(a, { ...a, items: [text, map] }), false);
  assert.equal(samePicture(a, { ...a, items: [map] }), false);
});

test("only a structured board can supply a turn order layer", async (t) => {
  const board = { names: ["Now · Scout", "Mira"], current: 1, cellWidth: 8 };
  const handout = { text: "Handout\n\nRead aloud", wholeBody: false };
  let reply, read;
  await mount(
    t,
    () => {},
    async () => {
      mockSceneHost(() => reply);
      const { createLayerReader, layerKey } = await loadModule(
        "/src/features/scenes/editor-layers.ts",
      );
      read = (kind, response) => {
        reply = response;
        const key = layerKey("campaign", kind, { id: "page" });
        return new Promise((resolve) =>
          createLayerReader().subscribe(key, resolve),
        );
      };
    },
  );
  assert.deepEqual(await read("initiative", { board }), { board });
  assert.deepEqual(await read("handout", handout), handout);
  for (const bad of [
    handout,
    { board: null },
    { board: { ...board, current: 2 } },
    { board: { ...board, names: [] } },
    { board: { ...board, cellWidth: 0 } },
  ])
    assert.match((await read("initiative", bad)).error, /turn order board/);
});

test("a paged handout can use a private page but must be the only visible layer", () => {
  const scene = { ...newScene(), items: [newItem("handout", "door")] };
  const page = { id: "door", name: "Door", shared: true };
  const sources = catalog([page], []);
  assert.deepEqual(pagedSource(scene, sources), { id: "door" });
  for (const audience of [null, "p", ["p"], [""], [0]]) {
    assert.deepEqual(pagedSource(scene, catalog([{ ...page, audience }], [])), {
      id: "door",
    });
  }
  assert.deepEqual(
    pagedSource(scene, catalog([{ ...page, shared: false }], [])),
    { id: "door" },
  );
  assert.equal(
    pagedSource(scene, catalog([{ ...page, fog: null }], [])),
    undefined,
  );
  assert.equal(pagedSource(scene, catalog([], [])), undefined);
  scene.items.push(newItem("text"));
  assert.equal(pagedSource(scene, sources), undefined);
  scene.items[1].hidden = true;
  assert.deepEqual(pagedSource(scene, sources), { id: "door" });
  scene.items[0].hidden = true;
  assert.equal(pagedSource(scene, sources), undefined);
});

test("paged text accepts one visible clue within the host's Unicode character limit", () => {
  const sources = catalog([], []);
  const clue = { ...newItem("text"), text: "  Look up!  " };
  const hidden = { ...newItem("text"), text: "The secret", hidden: true };
  const source = (...items) => pagedSource({ ...newScene(), items }, sources);
  assert.deepEqual(source(hidden, clue), { message: "Look up!" });
  assert.equal(source(hidden), undefined);
  assert.equal(source(clue, clue), undefined);
  assert.equal(source(clue, newItem("map", "town")), undefined);
  const message = "🌙".repeat(2000);
  assert.deepEqual(source({ ...clue, text: message }), { message });
  for (const text of [undefined, "", "  \n ", message + "!"]) {
    assert.equal(source({ ...clue, text }), undefined);
  }
});

test("a pending pages preview belongs to one draft, even when two drafts use the same handout", async (t) => {
  const { createScreenController } = await loadModule(
    "/src/features/table/screen-controller.ts",
  );
  const first = { ...newScene(), items: [newItem("handout", "door")] };
  const second = { ...first, name: "Another scene" };
  const library = { scenes: [], media: [] };
  const status = { epoch: "host", target: 1, revision: 4, display: "blank" };
  const slow = Promise.withResolvers();
  const reply = (proof) => ({
    ...status,
    preview: { proof, text: "Door", title: "Gate" },
  });
  let attempts = 0;
  const controller = createScreenController(
    async ({ action }) => {
      if (action === "status") return status;
      assert.equal(action, "preview");
      return ++attempts === 1 ? slow.promise : reply("current");
    },
    async () => true,
  );
  await controller.poll();
  let useScenePreview, preview;
  const render = await mount(
    t,
    ({ scene = first }) => {
      preview = useScenePreview(controller, scene, library, { id: "door" });
    },
    async () => {
      ({ useScenePreview } = await loadModule(
        "/src/features/scenes/use-scene-preview.ts",
      ));
    },
  );
  let pending;
  await act(async () => {
    pending = preview.request(status, true);
  });
  assert.equal(controller.state.getState().busy, "preview");
  assert.equal(preview.preparing, "pages");
  await render({ scene: second });
  assert.equal(controller.state.getState().busy, null);
  assert.equal(preview.preparing, null);
  await act(() => preview.request(status, true));
  assert.equal(preview.pages.proof, "current");
  await act(async () => {
    slow.resolve(reply("stale"));
    await pending;
  });
  assert.equal(preview.pages.proof, "current");
  await render({ scene: first });
  assert.equal(controller.state.getState().preview, null);
  await render({ scene: second });
  assert.equal(preview.frame, undefined);
});

test("mixed displays can show a clue only with the proof for the current draft", async (t) => {
  const { createScreenController } = await loadModule(
    "/src/features/table/screen-controller.ts",
  );
  const status = {
    epoch: "host",
    target: 0,
    revision: 9,
    display: "blank",
    screens: [
      { target: 1, phase: "connected" },
      { target: 2, phase: "connected", dimensions: [1920, 1080] },
    ],
  };
  const calls = [];
  const controller = createScreenController(
    async (request) => {
      if (request.action === "status")
        return { ...status, target: request.target ?? 1 };
      calls.push(request);
      if (request.action === "show") return { ...status, revision: 10 };
      if (request.message.includes("<")) throw new Error("Use plain text.");
      return {
        ...status,
        preview: {
          proof: "reviewed",
          title: "Quick message",
          text: request.message,
        },
      };
    },
    async () => true,
  );
  await controller.poll();
  await controller.select(controller.state.getState().status, 0);
  const version = { epoch: status.epoch, target: 0, revision: status.revision };
  const library = { scenes: [], media: [] };
  const sources = catalog([], []);
  const clue = (text) => ({
    ...newScene(),
    notes: "GM only",
    items: [
      { ...newItem("text"), text },
      { ...newItem("text"), hidden: true, text: "Private" },
    ],
  });
  const first = clue("Wait here");
  let useScenePreview, preview;
  const render = await mount(
    t,
    ({ scene = first }) => {
      preview = useScenePreview(
        controller,
        scene,
        library,
        pagedSource(scene, sources),
      );
    },
    async () => {
      ({ useScenePreview } = await loadModule(
        "/src/features/scenes/use-scene-preview.ts",
      ));
    },
  );
  await act(() => preview.request(status, true));
  assert.deepEqual(calls, [
    { ...version, action: "preview", message: "Wait here" },
  ]);
  assert.equal(preview.pages.text, "Wait here");
  await render({ scene: clue("<em>Wait</em>") });
  assert.equal(controller.state.getState().preview, null);
  await act(() => preview.request(status, true));
  assert.equal(preview.pages, null);
  assert.equal(controller.state.getState().preview, null);
  await render({ scene: clue("Go now") });
  await act(() => preview.request(status, true));
  const approved = preview.pages;
  assert.equal(approved.text, "Go now");
  await act(async () => {
    await controller.run(status, { action: "show" });
  });
  assert.deepEqual(calls.at(-1), {
    ...version,
    action: "show",
    message: "Go now",
    proof: approved.proof,
  });
  assert.equal(preview.frame, undefined);
});

test("an abandoned private preview never reopens on undo and ordinary edits skip media scans", async (t) => {
  const { createScreenController } = await loadModule(
    "/src/features/table/screen-controller.ts",
  );
  const controller = createScreenController(async () =>
    assert.fail("private preview contacted the host"),
  );
  const slow = Promise.withResolvers();
  const original = { ...newScene(), items: [newItem("image", "cover")] };
  const edited = { ...original, name: "After" };
  let reads = 0;
  const library = {
    scenes: [],
    get media() {
      reads++;
      return [];
    },
  };
  let useScenePreview, preview;
  const render = await mount(
    t,
    ({ scene = original }) => {
      preview = useScenePreview(controller, scene, library, undefined);
    },
    async () => {
      mockSceneHost(() => slow.promise, { shouldMockEvents: true });
      ({ useScenePreview } = await loadModule(
        "/src/features/scenes/use-scene-preview.ts",
      ));
    },
  );
  await render({ scene: edited });
  await render({ scene: original });
  assert.equal(reads, 0);
  let pending;
  await act(async () => {
    pending = preview.request(null, false);
  });
  await render({ scene: edited });
  assert.equal(preview.preparing, null);
  await act(async () => {
    slow.resolve({ data: "obsolete", wholeBody: false });
    await pending;
  });
  await render({ scene: original });
  assert.equal(preview.frame, undefined);
});

test("an in-flight private preview cannot return after the GM loses the host and reconnects", async (t) => {
  const { createScreenController } = await loadModule(
    "/src/features/table/screen-controller.ts",
  );
  const controller = createScreenController(async () =>
    assert.fail("unexpected screen action"),
  );
  const scene = newScene();
  const slow = Promise.withResolvers();
  let useScenePreview,
    preview,
    reads = 0;
  const render = await mount(
    t,
    ({ offline = false }) => {
      preview = useScenePreview(
        controller,
        scene,
        { scenes: [], media: [] },
        undefined,
        offline,
      );
    },
    async () => {
      mockSceneHost(
        (name) => {
          if (name === "scene_command") {
            reads++;
            return slow.promise;
          }
        },
        { shouldMockEvents: true },
      );
      ({ useScenePreview } = await loadModule(
        "/src/features/scenes/use-scene-preview.ts",
      ));
    },
  );
  let pending;
  await act(async () => {
    pending = preview.request(null, false);
  });
  assert.equal(preview.preparing, "preview");
  await render({ offline: true });
  assert.equal(preview.preparing, null);
  await act(() => preview.request(null, false));
  await render({});
  await act(async () => {
    slow.resolve({ data: "old", wholeBody: false });
    await pending;
  });
  assert.equal(reads, 1);
  assert.equal(preview.frame, undefined);
});

test("a preview survives an unrelated save but expires when its artwork changes", async (t) => {
  const { createScreenController } = await loadModule(
    "/src/features/table/screen-controller.ts",
  );
  const controller = createScreenController(async () =>
    assert.fail("private preview contacted the host"),
  );
  const scene = { ...newScene(), items: [newItem("image", "cover")] };
  let preview, useScenePreview;
  const render = await mount(
    t,
    ({ revision = "first", scenes = [] }) => {
      const media = [{ id: "cover", approved: true, revision }];
      preview = useScenePreview(
        controller,
        scene,
        { scenes, media },
        undefined,
      );
    },
    async () => {
      mockSceneHost(() => ({ data: "cover", wholeBody: false }), {
        shouldMockEvents: true,
      });
      ({ useScenePreview } = await loadModule(
        "/src/features/scenes/use-scene-preview.ts",
      ));
    },
  );
  await act(() => preview.request(null, false));
  await render({ scenes: [{ ...newScene(), id: "copy" }] });
  assert.equal(preview.frame.data, "cover");
  await render({ revision: "second" });
  assert.equal(preview.frame, undefined);
  assert.match(preview.problem, /preview this scene again/i);
  await render({ revision: "first" });
  assert.equal(preview.frame, undefined);
});

test("refreshing an edited scene preserves other rows and the media catalog until they change", async (t) => {
  const library = {
    scenes: ["inn", "road"].map((id) => ({
      ...newScene(),
      id,
      revision: "one",
    })),
    media: [{ id: "door", name: "Door", approved: true, revision: "a" }],
  };
  let editor, useScenes;
  await mount(
    t,
    () => {
      editor = useScenes();
    },
    async () => {
      mockSceneHost(() => globalThis.structuredClone(library), {
        shouldMockEvents: true,
      });
      ({ useScenes } = await loadModule("/src/features/scenes/use-scenes.ts"));
    },
  );
  const { scenes, media } = editor.library;
  const version = editor.thumbnailVersion;
  library.scenes[0].revision = "two";
  await act(() => editor.refresh());
  assert.equal(editor.library.scenes[0].revision, "two");
  assert.equal(editor.library.scenes[1], scenes[1]);
  assert.equal(editor.library.media, media);
  assert.equal(editor.thumbnailVersion, version);
  library.media[0].name = "New door";
  await act(() => editor.refresh());
  assert.equal(editor.library.media[0].name, "New door");
  assert.equal(editor.thumbnailVersion, version);
  library.media[0].approved = false;
  await act(() => editor.refresh());
  assert.equal(editor.library.media[0].approved, false);
  assert.equal(editor.thumbnailVersion, version + 1);
});

test("a duplicate keeps the selected layers and mixer track under their new IDs", async (t) => {
  const initial = {
    ...newScene(),
    version: 3,
    id: "inn",
    revision: "original",
    items: [newItem("map", "city"), newItem("text"), newItem("image", "door")],
    tracks: [
      { id: "first" },
      { id: "second" },
      { id: "film", video: { hidden: false } },
    ],
  };
  const [map, text, image] = initial.items;
  let editor, useScenes, copy;
  await mount(
    t,
    () => {
      editor = useScenes(initial);
    },
    async () => {
      mockSceneHost(
        (_cmd, { input }) => {
          if (input.action === "save") {
            copy = { ...input.scene, id: "copy", revision: "copy-version" };
            return copy;
          }
          return { scenes: copy ? [initial, copy] : [initial], media: [] };
        },
        { shouldMockEvents: true },
      );
      ({ useScenes } = await loadModule("/src/features/scenes/use-scenes.ts"));
    },
  );

  await act(() => {
    editor.layers.toggle(text.id);
    editor.layers.toggle(image.id);
    editor.layers.toggle(map.id);
    editor.selectTrack("second");
  });
  assert.deepEqual(editor.layers.group, [text.id, image.id]);
  assert.equal(editor.selected, image.id);
  await act(() => editor.setSelected(text.id));
  await act(() => editor.copy());
  assert.notEqual(copy.items[1].id, text.id);
  assert.equal(editor.selected, copy.items[1].id);
  assert.deepEqual(
    editor.layers.group,
    copy.items.slice(1).map((item) => item.id),
  );
  assert.equal(editor.track.id, copy.tracks[1].id);
  await act(() => editor.layers.toggle(copy.tracks[2].id));
  assert.deepEqual(editor.layers.group, []);
  assert.equal(editor.selected, copy.tracks[2].id);
  assert.equal(editor.track.id, copy.tracks[1].id);
  await act(() => editor.setSelected());
  await act(() => editor.save());
  assert.equal(editor.selected, undefined);
  assert.deepEqual(editor.layers.group, []);
  await act(() => editor.navigate(initial));
  assert.equal(editor.selected, map.id);
  assert.deepEqual(editor.layers.group, [map.id]);
  assert.equal(editor.track.id, "first");
});

test("batched undo and redo use the newest draft without restoring a removed group", async (t) => {
  const [a, b] = [newItem("text"), newItem("image", "door")];
  const original = { ...newScene(), items: [a, b] };
  const { useScenes } = await loadModule("/src/features/scenes/use-scenes.ts");
  let editor;
  await mount(t, () => {
    editor = useScenes(original);
  });
  await act(() => {
    editor.layers.toggle(b.id);
    editor.patch({ name: "Changed" });
    editor.patch({ items: [a] });
    editor.setSelected();
    editor.undo();
  });
  assert.equal(editor.selected, b.id);
  assert.deepEqual(editor.layers.group, [b.id]);
  assert.equal(editor.scene.name, "Changed");
  await act(() => {
    editor.undo();
    editor.redo();
    editor.redo();
  });
  assert.equal(editor.scene.name, "Changed");
  assert.equal(editor.selected, undefined);
  assert.deepEqual(editor.layers.group, []);
  assert.equal(editor.past.length, 2);
  assert.equal(editor.future.length, 0);
});

test("all scene readers require current versions and the requested list shape", async (t) => {
  let readSceneLibrary;
  const current = {
    sceneVersion: 14,
    playbackRevision: 3,
    records: [],
    trash: [],
    scenes: [],
  };
  let response;
  await mount(
    t,
    () => {},
    async () => {
      mockIPC(() => response, { shouldMockEvents: true });
      ({ readSceneLibrary } = await loadModule(
        "/src/features/scenes/library/read-library.ts",
      ));
    },
  );
  for (const patch of [
    { playbackRevision: 1 },
    { sceneVersion: 12 },
    { playbackRevision: undefined },
    { sceneVersion: undefined },
  ]) {
    response = { ...current, media: [], ...patch };
    await assert.rejects(
      readSceneLibrary("campaign"),
      /Update the campaign host/,
    );
  }
  response = { ...current, media: [] };
  assert.deepEqual(await readSceneLibrary("campaign"), response);
  await assert.rejects(readSceneLibrary("campaign", true), /Unexpected media/);
  response = current;
  await assert.rejects(
    readSceneLibrary("campaign"),
    /media library is missing/,
  );
  assert.deepEqual(await readSceneLibrary("campaign", true), current);
  response = { ...current, clips: [] };
  await assert.rejects(readSceneLibrary("campaign", true), /Unexpected media/);
  response = { ...current, trash: undefined, media: [] };
  await assert.rejects(readSceneLibrary("campaign"), /incomplete/);
});

test("layout refreshes reuse media until an asset event, including a change mid-save", async (t) => {
  let editor,
    useScenes,
    saved = { ...newScene(), id: "map", revision: "one" };
  const changes = (sceneLayoutsOnly) =>
    emit("campaign-files-changed", {
      elementIds: [],
      scenesChanged: true,
      sceneFilesOnly: true,
      sceneLayoutsOnly,
    });
  const scans = [];
  let clips = [{ id: "music", revision: "first" }];
  const builtInSounds = [{ id: "rain", revision: "bundled" }];
  let media = [{ id: "sun", revision: "first", approved: true }];
  let concurrentClipChange = false;
  await mount(
    t,
    () => {
      editor = useScenes(saved);
    },
    async () => {
      mockSceneHost(
        async (_cmd, { input }) => {
          if (input.action === "save") {
            saved = { ...input.scene, revision: saved.revision + "+" };
            await changes(true);
            if (concurrentClipChange) await changes(false);
            return saved;
          }
          const result = { scenes: [saved], warnings: ["layout"] };
          scans.push(input.layoutsOnly ? "layouts" : "full");
          if (input.layoutsOnly) return result;
          return {
            ...result,
            clips,
            builtInSounds,
            media,
            mediaWarnings: ["asset"],
            warnings: ["layout", "asset"],
          };
        },
        { shouldMockEvents: true },
      );
      ({ useScenes } = await loadModule("/src/features/scenes/use-scenes.ts"));
    },
  );
  const initial = editor.library;
  await act(() => editor.save());
  await act(() => changes(true));
  assert.deepEqual(scans, ["full", "layouts", "layouts"]);
  assert.equal(editor.library.clips, initial.clips);
  assert.deepEqual(editor.library.builtInSounds, builtInSounds);
  assert.equal(editor.library.builtInSounds, initial.builtInSounds);
  assert.equal(editor.library.media, initial.media);
  assert.deepEqual(editor.library.warnings, ["layout", "asset"]);
  concurrentClipChange = true;
  clips = [];
  await act(() => editor.save());
  assert.equal(scans.at(-1), "full");
  assert.deepEqual(editor.library.clips, []);
  media = [];
  await act(() => changes(undefined));
  assert.equal(scans.at(-1), "full");
  assert.deepEqual(editor.library.media, []);
  await act(() => editor.refresh());
  assert.equal(scans.at(-1), "full");
});

test("a local save and its event share one read while a later external edit wins", async (t) => {
  const initial = { ...newScene(), id: "inn", revision: "one" };
  const change = () =>
    emit("campaign-files-changed", {
      elementIds: [],
      scenesChanged: true,
      sceneFilesOnly: true,
    });
  const calls = [];
  const pending = Promise.withResolvers();
  let useScenes,
    editor,
    disk = initial;
  await mount(
    t,
    () => {
      editor = useScenes(initial);
    },
    async () => {
      mockSceneHost(
        async (_cmd, { input }) => {
          calls.push(input.action);
          if (input.action === "save") {
            disk = { ...input.scene, revision: "two" };
            await change();
            return disk;
          }
          if (disk.revision === "two") return pending.promise;
          return { scenes: [disk], media: [] };
        },
        { shouldMockEvents: true },
      );
      ({ useScenes } = await loadModule("/src/features/scenes/use-scenes.ts"));
    },
  );
  assert.deepEqual(calls, ["list"]);
  const version = editor.thumbnailVersion;
  await act(() => editor.patch({ name: "Updated" }));
  let saving;
  await act(async () => {
    saving = editor.save();
  });
  assert.deepEqual(calls, ["list", "save", "list"]);
  assert.equal(editor.pending, true);
  const saved = disk;
  disk = { ...disk, name: "External", revision: "three" };
  await act(change);
  assert.equal(editor.current.revision, "three");
  await act(async () => {
    pending.resolve({ scenes: [saved], media: [] });
    assert.equal(await saving, true);
  });
  assert.equal(editor.scene.revision, "two");
  assert.equal(editor.current.revision, "three");
  assert.equal(editor.conflict, true);
  assert.equal(editor.thumbnailVersion, version);
});

test("a write across reconnect stays pending through a superseding folder read", async (t) => {
  const initial = { ...newScene(), id: "inn", revision: "one" };
  const write = Promise.withResolvers();
  const reads = [];
  let editor, useScenes, saved, notifyFilesChanged;
  const render = await mount(
    t,
    ({ offline }) => {
      editor = useScenes(initial, false, undefined, offline);
    },
    async () => {
      mockSceneHost(
        async (_cmd, { input }) => {
          if (input.action === "save") {
            await write.promise;
            saved = { ...input.scene, revision: "two" };
            return saved;
          }
          if (!saved) return { scenes: [initial], media: [] };
          const pending = Promise.withResolvers();
          reads.push(pending);
          return pending.promise;
        },
        { shouldMockEvents: true },
      );
      [{ useScenes }, { notifyFilesChanged }] = await loadModule([
        "/src/features/scenes/use-scenes.ts",
        "/src/lib/tauri.ts",
      ]);
    },
  );
  await act(() => editor.patch({ name: "Changed" }));
  let saving;
  await act(async () => {
    saving = editor.save();
  });
  await render({ offline: true });
  await render({ offline: false });
  await act(async () => write.resolve());
  assert.equal(reads.length, 1);
  await act(() =>
    notifyFilesChanged({
      elementIds: [],
      scenesChanged: true,
      sceneFilesOnly: true,
    }),
  );
  assert.equal(reads.length, 2);
  await act(async () => reads[0].resolve({ scenes: [saved], media: [] }));
  assert.equal(editor.pending, true);
  assert.equal(editor.conflict, false);
  await act(async () => {
    reads[1].resolve({ scenes: [saved], media: [] });
    assert.equal(await saving, true);
  });
  assert.equal(editor.pending, false);
  assert.equal(editor.saved, true);
  assert.equal(editor.conflict, false);
});

test("staging a cue retires the previous output once and respects pending choices", async (t) => {
  const scenes = ["inn", "road"].map((id) => ({
    ...newScene(),
    id,
    revision: "one",
  }));
  const calls = [];
  const status = { busy: null };
  const controller = {
    state: { getState: () => status },
    stopLive: () => calls.push("stop"),
    closePanel: () => calls.push("close"),
  };
  let useScenes, useSceneQueue, SceneScreens, editor, session;
  await mount(
    t,
    () => {
      editor = useScenes(scenes[0], false, controller);
      session = useSceneQueue(editor, false, () => {});
    },
    async () => {
      mockSceneHost(
        (_cmd, { input }) => {
          if (input.action === "save") {
            calls.push("save");
            scenes[1] = { ...input.scene, revision: "two" };
            return scenes[1];
          }
          if (scenes[1].revision === "two") calls.push("list");
          return { scenes: structuredClone(scenes), media: [] };
        },
        { shouldMockEvents: true },
      );
      [{ useScenes }, { useSceneQueue }, { SceneScreens }] = await loadModule([
        "/src/features/scenes/use-scenes.ts",
        "/src/features/scenes/use-scene-queue.ts",
        "/src/features/scenes/screen-context.ts",
      ]);
    },
    (view) => createElement(SceneScreens, { value: { controller } }, view),
  );
  status.busy = "select";
  await act(() => session.stage(1));
  assert.deepEqual(calls, []);
  status.busy = null;
  await act(() => session.stage(1));
  assert.equal(editor.scene.id, "road");
  assert.deepEqual(calls.splice(0), ["stop", "close"]);
  await act(() => editor.patch({ name: "Private changes" }));
  await act(() => session.stage(1, true));
  assert.equal(session.preview.scene.name, "Private changes");
  assert.deepEqual(calls.splice(0), ["stop", "close"]);
  let switching;
  await act(async () => {
    switching = session.stage(0);
  });
  await act(async () => {
    editor.prompt.resolve("stay");
    await switching;
  });
  assert.deepEqual(calls, ["stop", "close"]);
  assert.equal(session.preview, undefined);
  assert.equal(editor.scene.name, "Private changes");
  calls.length = 0;
  await act(async () => {
    switching = session.stage(0);
  });
  await act(async () => {
    editor.prompt.resolve("save");
    await switching;
  });
  assert.deepEqual(calls, ["stop", "close", "save", "list"]);
  assert.equal(editor.scene.id, "inn");
  assert.equal(editor.library.scenes[1].revision, "two");
});

// Exercise the actual editor and queue hooks, including the development
// mount/cleanup cycle. Only the library read is synthetic.
async function queueEditor(t) {
  const scenes = ["inn", "road"].map((id) => ({
    ...newScene(),
    id,
    name: id,
    revision: "one",
  }));
  const place = { playlistId: "tour", cueId: "return", sceneId: "inn" };
  const playlist = {
    id: place.playlistId,
    revision: "one",
    name: "Tour",
    data: {
      kind: "playlist",
      cues: [
        { id: "arrival", sceneId: "inn", note: "First visit" },
        { id: place.cueId, sceneId: place.sceneId, note: "Second visit" },
      ],
    },
  };
  const library = { scenes, records: [playlist], media: [] };
  let useScenes, useSceneQueue, store, editor, browser, hold;
  const render = await mount(
    t,
    ({ modal, initial }) => {
      editor = useScenes(initial, modal);
      browser = useSceneQueue(editor, false, () => {});
    },
    async () => {
      mockSceneHost(
        async () => {
          if (hold) await hold.promise;
          return structuredClone(library);
        },
        { shouldMockEvents: true },
      );
      [{ useScenes }, { useSceneQueue }, { useSceneQueueStore: store }] =
        await loadModule([
          "/src/features/scenes/use-scenes.ts",
          "/src/features/scenes/use-scene-queue.ts",
          "/src/stores/scene-queue-store.ts",
        ]);
      store.setState({
        active: place.playlistId,
        inQueue: true,
        privateCue: place,
      });
    },
    (view) => createElement(StrictMode, null, view),
  );
  return {
    get editor() {
      return editor;
    },
    get browser() {
      return browser;
    },
    render,
    store,
    playlist,
    place,
    scenes,
    delay() {
      hold = Promise.withResolvers();
      return hold;
    },
    async request(request) {
      await act(() => store.setState({ request }));
      await act(() => new Promise((resolve) => setTimeout(resolve)));
    },
  };
}

test("opening a reassigned cue from Library protects dirty edits before replacing the scene", async (t) => {
  const q = await queueEditor(t);
  await act(() => q.browser.setInQueue(false));
  await act(() => q.editor.patch({ name: "Private inn" }));
  q.playlist.data.cues[1].sceneId = "road";
  q.playlist.revision = "two";
  await act(() => q.editor.refresh());
  const wanted = { ...q.place, sceneId: "road" };
  await q.request(wanted);
  assert.equal(q.editor.prompt?.title, "Unsaved scene");
  await act(() => q.editor.prompt.resolve("stay"));
  assert.equal(q.editor.scene.name, "Private inn");
  assert.equal(q.browser.inQueue, false);
  assert.equal(q.browser.blocked, false);
  await q.request(wanted);
  await act(() => q.editor.prompt.resolve("discard"));
  assert.equal(q.editor.scene.id, "road");
  assert.equal(q.browser.current.cue.id, "return");
  assert.equal(q.browser.inQueue, true);
});

test("returning through Media defers the private cue until close and respects an explicit initial draft", async (t) => {
  const q = await queueEditor(t);
  await q.render(null);
  await q.render({ modal: true });
  assert.equal(q.editor.scene.id, "");
  assert.deepEqual(q.store.getState().privateCue, q.place);
  await q.render({ modal: false });
  assert.equal(q.editor.scene.id, "inn");
  assert.equal(q.browser.current.cue.note, "Second visit");
  await q.render(null);
  const initial = { ...newScene(), name: "Explicit map" };
  await q.render({ modal: true, initial });
  await q.render({ modal: false, initial });
  assert.equal(q.editor.scene.name, initial.name);
});

test("an Open in editor request belongs only to the receiving mount, including during a delayed read", async (t) => {
  const q = await queueEditor(t);
  await q.render(null);
  const read = q.delay();
  const request = { ...q.place, cueId: "arrival" };
  q.store.setState({ request });
  await q.render({});
  assert.equal(q.editor.loaded, false);
  await q.render(null);
  read.resolve();
  await q.render({});
  await act(() => new Promise((resolve) => setTimeout(resolve)));
  assert.equal(q.browser.current?.cue.note, "Second visit");
  await q.render(null);
  q.store.setState({ request });
  await q.render({});
  await act(() => new Promise((resolve) => setTimeout(resolve)));
  assert.equal(q.browser.current?.cue.note, "First visit");
});

test("opening a live scene outside the playlist keeps the selected list and the usual private draft guard", async (t) => {
  const q = await queueEditor(t);
  await act(() => q.editor.patch({ name: "Private inn" }));
  await q.request({ sceneId: "road" });
  assert.equal(q.editor.prompt?.title, "Unsaved scene");
  await act(() => q.editor.prompt.resolve("discard"));
  assert.equal(q.editor.scene.id, "road");
  assert.equal(q.browser.inQueue, false);
  assert.equal(q.browser.active, "tour");
  assert.equal(q.store.getState().privateCue, undefined);
  await act(() => q.editor.patch({ name: "Private road" }));
  await q.request({ sceneId: "road" });
  assert.equal(q.editor.scene.name, "Private road");
  assert.equal(q.editor.prompt, null);
});

test("saving a scene keeps the conflict banner hidden until the library catches up", async (t) => {
  const initial = { ...newScene(), id: "inn", revision: "one" };
  const refreshed = Promise.withResolvers();
  let editor, useScenes, updated;
  await mount(
    t,
    () => {
      editor = useScenes(initial);
    },
    async () => {
      mockSceneHost(
        (_command, { input }) => {
          if (input.action === "save") {
            updated = { ...input.scene, revision: "two" };
            return updated;
          }
          return updated ? refreshed.promise : { scenes: [initial], media: [] };
        },
        { shouldMockEvents: true },
      );
      ({ useScenes } = await loadModule("/src/features/scenes/use-scenes.ts"));
    },
  );
  assert.equal(editor.loaded, true);
  await act(() => editor.patch({ name: "Tavern" }));
  let saving;
  await act(async () => {
    saving = editor.save();
  });
  assert.equal(editor.pending, true);
  assert.equal(editor.scene.revision, "two");
  assert.equal(editor.current.revision, "one");
  assert.equal(editor.conflict, false);
  await act(async () => {
    refreshed.resolve({ scenes: [updated], media: [] });
    assert.equal(await saving, true);
  });
  assert.equal(editor.pending, false);
  assert.equal(editor.conflict, false);
  assert.equal(editor.saved, true);
  // A genuine revision mismatch still needs the conflict controls.
  await act(() => editor.navigate(initial));
  assert.equal(editor.conflict, true);
});

test("a stale scene dialog cannot answer a later prompt and closing cancels the wait", async (t) => {
  const { useScenes } = await loadModule("/src/features/scenes/use-scenes.ts");
  let editor, leaving;
  const render = await mount(t, () => {
    editor = useScenes();
  });
  await act(() => editor.patch({ name: "Draft" }));
  const leave = () =>
    act(async () => {
      leaving = editor.navigate(newScene(), "new");
    });
  await leave();
  const stale = editor.prompt;
  await act(async () => {
    stale.resolve("stay");
    assert.equal(await leaving, false);
  });
  await leave();
  const current = editor.prompt;
  assert.ok(current);
  await act(() => stale.resolve("discard"));
  assert.equal(editor.prompt, current);
  await render(null);
  assert.equal(await leaving, false);
});

test("an invalid field survives changes to the group and blocks a delayed live copy", async (t) => {
  const { useScenes } = await loadModule("/src/features/scenes/use-scenes.ts");
  let editor;
  await mount(t, () => {
    editor = useScenes();
  });
  const scene = newScene("side");
  await act(() => editor.navigate(scene));
  const [a, b] = scene.items;
  await act(() => editor.layers.toggle(b.id));
  const accept = await editor.prepareLive(() =>
    assert.fail("unexpected live reset"),
  );
  await act(() => editor.setInvalid(true));
  await act(() => editor.layers.toggle(a.id));
  assert.equal(editor.selected, b.id);
  assert.equal(editor.invalid, true);
  await act(() => {
    assert.equal(accept(newScene()), false);
  });
  assert.equal(editor.scene, scene);
});

test("a delayed live copy cannot replace newer edits, an undo or a picker", async (t) => {
  const { useScenes } = await loadModule("/src/features/scenes/use-scenes.ts");
  let editor;
  const render = await mount(t, ({ modal }) => {
    editor = useScenes(undefined, modal);
  });
  const incoming = newScene("full", "Live copy");
  const original = editor.scene;
  const stale = await editor.prepareLive(() => {});
  await act(() => editor.patch({ name: "Unfinished" }));
  await act(async () => {
    assert.equal(stale(incoming), false);
  });
  assert.equal(editor.scene.name, "Unfinished");
  assert.equal(editor.prompt, null);
  await act(() => editor.undo());
  assert.equal(editor.scene, original);
  await act(async () => {
    assert.equal(stale(incoming), false);
  });
  const beforePicker = await editor.prepareLive(() => {});
  await render({ modal: true });
  await act(async () => {
    assert.equal(beforePicker(incoming), false);
  });
  assert.equal(editor.scene, original);
  await render({ modal: false });
  await act(async () => {
    const accept = await editor.prepareLive(() => {});
    assert.equal(accept(incoming), true);
  });
  assert.equal(editor.scene, incoming);
  const afterUnmount = await editor.prepareLive(() => {});
  await render(null);
  assert.equal(afterUnmount(original), false);
});

test("close and library navigation recheck the last receipt and retain the draft when saving fails", async (t) => {
  let useScenes, leaveSceneEditor;
  let editor;
  const receipt = { epoch: "a", targets: [{ target: 1, revision: 1 }] };
  const checks = [];
  const controller = {
    stopLive() {},
    recoverable: async (seen) => {
      checks.push(seen);
      return false;
    },
  };
  await mount(
    t,
    () => {
      editor = useScenes(undefined, false, controller);
    },
    async () => {
      mockSceneHost(
        (_cmd, { input }) => {
          if (input.action === "save") throw Error("disk full");
          return { scenes: [], media: [] };
        },
        { shouldMockEvents: true },
      );
      [{ useScenes }, { leaveSceneEditor }] = await loadModule([
        "/src/features/scenes/use-scenes.ts",
        "/src/features/scenes/leave.ts",
      ]);
    },
  );
  await act(() => editor.patch({ name: "Live only" }));
  const draft = editor.scene;
  await act(() => editor.confirm(draft, receipt));
  for (const leave of [() => editor.navigate(newScene()), leaveSceneEditor]) {
    let leaving;
    await act(async () => {
      leaving = leave();
    });
    assert.equal(editor.prompt.destructive, undefined);
    assert.equal(editor.prompt.copy, true);
    await act(async () => {
      editor.prompt.resolve("save");
      assert.equal(await leaving, false);
    });
    assert.equal(editor.scene, draft);
    assert.match(editor.error, /disk full/);
  }
  assert.equal(checks[0], receipt);
});

test("losing the last live copy while opening another TV protects the unsaved draft", async (t) => {
  const { useScenes } = await loadModule("/src/features/scenes/use-scenes.ts");
  let editor;
  await mount(t, () => {
    editor = useScenes();
  });
  await act(() => editor.patch({ name: "Only on Screen 1" }));
  const original = editor.scene;
  await act(() => editor.confirm(original));
  assert.equal(editor.liveOnly, true);
  const accept = await editor.prepareLive(() => {});

  // Another GM blanks Screen 1 while Screen 2 is still answering.
  await act(() => editor.confirm(null));
  assert.equal(editor.dirty, true);
  await act(() => {
    assert.equal(accept(newScene("full", "Screen 2")), false);
  });
  assert.equal(editor.scene, original);
  assert.equal(editor.dirty, true);
  assert.match(editor.error, /choose edit live again/i);
});

test("discarding private edits resumes the confirmed picture without publishing the draft", async (t) => {
  const { createScreenController } = await loadModule(
    "/src/features/table/screen-controller.ts",
  );
  const incoming = {
    ...newScene(),
    id: "inn",
    revision: "before-save",
    items: [{ ...newItem("text"), text: "On screen" }],
  };
  const saved = { ...incoming, revision: "after-save" };
  let disk = incoming;
  const status = {
    epoch: "host",
    target: 1,
    revision: 8,
    display: "showing",
    screens: [
      {
        target: 1,
        revision: 8,
        phase: "connected",
        display: "showing",
        liveEligibility: "ready",
      },
    ],
  };
  const sent = [];
  const controller = createScreenController(async (request) => {
    sent.push(request);
    if (request.action === "editLive")
      return { ...status, live: incoming, liveProof: "eight" };
    if (request.action === "updateLive")
      return { ...status, revision: 9, liveProof: "nine" };
    return status;
  });
  await controller.poll();
  let editor, useScenes;
  await mount(
    t,
    () => {
      editor = useScenes(incoming);
    },
    async () => {
      mockSceneHost(() => ({ scenes: [disk], media: [] }), {
        shouldMockEvents: true,
      });
      ({ useScenes } = await loadModule("/src/features/scenes/use-scenes.ts"));
    },
  );
  const change = (text) =>
    editor.patch({ items: [{ ...incoming.items[0], text }] });
  await act(() => change("Private draft"));
  let pending;
  await act(() => {
    pending = controller.startLive(status, () => editor.prepareLive(() => {}));
  });
  assert.equal(editor.prompt.destructive, "Discard");
  assert.equal(sent.at(-1).action, "status");
  // A delayed library refresh can arrive during the prompt.
  disk = saved;
  await act(() => editor.refresh());
  await controller.poll();
  await act(async () => {
    editor.prompt.resolve("discard");
    await pending;
  });
  assert.equal(editor.scene.items[0].text, "On screen");
  assert.equal(editor.scene.revision, saved.revision);
  assert.equal(editor.conflict, false);
  assert.equal(editor.past.length, 0);
  assert.equal(editor.liveOrigin, incoming);
  assert.equal(editor.live, incoming);
  await controller.updateLive(editor.liveOrigin, editor.scene);
  assert.equal(sent.at(-1).action, "editLive");
  await act(() => change("New public edit"));
  await controller.updateLive(editor.liveOrigin, editor.scene);
  assert.equal(sent.at(-1).proof, "eight");
  assert.equal(sent.at(-1).scene.items[0].text, "New public edit");
  assert.equal(controller.state.getState().liveEdit.confirmed, editor.scene);
  assert.equal(sent.filter((r) => r.action === "updateLive").length, 1);
});

test("Save before Edit live keeps private notes on disk and protects the newer version", async (t) => {
  const incoming = { ...newScene(), id: "inn", revision: "old" };
  let disk = incoming;
  let editor, useScenes;
  await mount(
    t,
    () => {
      editor = useScenes(incoming);
    },
    async () => {
      mockSceneHost(
        (_command, { input }) => {
          if (input.action === "save") {
            disk = { ...input.scene, revision: "new" };
            return disk;
          }
          return { scenes: [disk], media: [] };
        },
        {
          shouldMockEvents: true,
        },
      );
      ({ useScenes } = await loadModule("/src/features/scenes/use-scenes.ts"));
    },
  );
  await act(() => editor.patch({ notes: "New private notes" }));
  let pending;
  await act(() => {
    pending = editor.prepareLive(() => {});
  });
  await act(async () => {
    editor.prompt.resolve("save");
    const accept = await pending;
    assert.equal(accept(incoming), true);
  });
  assert.equal(disk.notes, "New private notes");
  assert.equal(editor.conflict, true);
  assert.equal(editor.current, disk);
  assert.equal(editor.scene, incoming);
  assert.equal(editor.liveOnly, true);
});

test("saved scene actions have visible labels and deletion still requires confirmation", async (t) => {
  const { ScenesPanel } = await loadModule(
    "/src/features/scenes/ScenesPanel.tsx",
  );
  const initial = { ...newScene(), id: "inn", name: "Inn", revision: "saved" };
  let panel;
  await mount(t, () => {
    panel = ScenesPanel({ initial });
  });
  // Duplicate and Delete live in the top bar's Scene options menu, each
  // item an icon beside its visible label.
  const labelled = (label) => (props) =>
    props.onClick &&
    Children.toArray(props.children).some(
      (child) => typeof child === "string" && child.trim() === label,
    );
  const options = () =>
    find(panel, (props) => props.editor && "options" in props).props.options;
  assert.ok(find(options(), labelled("Duplicate scene")));
  await act(() => find(options(), labelled("Delete scene")).props.onClick());
  assert.ok(find(panel, (props) => props.title === "Delete scene?"));
  await act(() => find(panel, labelled("Stay")).props.onClick());
  assert.equal(
    find(panel, (props) => props.editor).props.editor.scene,
    initial,
  );
});

test("Ctrl/Cmd+S sees focused percentage edits before blur and undo restores the original frame", async (t) => {
  const { ScenesPanel } = await loadModule(
    "/src/features/scenes/ScenesPanel.tsx",
  );
  const initial = newScene("side");
  let panel, editor, width;
  await mount(t, () => {
    panel = ScenesPanel({ initial });
    editor = find(panel, (props) => props.editor).props.editor;
    const inspector = find(panel, (props) => props.arrange);
    const position = find(
      inspector.type(inspector.props),
      (props) => props.change && props.invalid,
    );
    width = find(
      position.type(position.props),
      (props) => props.type === "number" && props["aria-label"] === "Width %",
    );
  });
  for (const text of ["", "4", "42.5"]) {
    await act(() =>
      width.props.onChange({
        currentTarget: { value: text, valueAsNumber: parseFloat(text) },
      }),
    );
  }
  for (const modifier of ["ctrlKey", "metaKey"]) {
    let saved;
    editor.save = () => {
      saved = editor.scene;
    };
    panel.props.onKeyDown({ key: "s", [modifier]: true, preventDefault() {} });
    assert.deepEqual(saved.items[0].rect, [0, 0, 0.425, 1]);
  }
  await act(() => width.props.onBlur());
  await act(() => editor.undo());
  assert.deepEqual(editor.scene.items[0].rect, initial.items[0].rect);
});

test("an out-of-bounds width keeps the old rectangle and blocks keyboard save until corrected", async (t) => {
  const { ScenesPanel } = await loadModule(
    "/src/features/scenes/ScenesPanel.tsx",
  );
  let panel, editor, width;
  const initial = newScene("side");
  initial.items = [initial.items[1]];
  await mount(t, () => {
    panel = ScenesPanel({ initial });
    editor = find(panel, (p) => p.editor).props.editor;
    const inspector = find(panel, (p) => p.arrange);
    const position = find(
      inspector.type(inspector.props),
      (p) => p.change && p.invalid,
    );
    width = find(
      position.type(position.props),
      (p) => p["aria-label"] === "Width %",
    );
  });
  const type = (value) =>
    act(() =>
      width.props.onChange({
        currentTarget: { value: String(value), valueAsNumber: value },
      }),
    );
  await type(80);
  assert.equal(width.props.max, 30);
  assert.ok(width.props["aria-invalid"]);
  assert.equal(editor.scene, initial);
  editor.save = () => assert.fail("invalid width was saved");
  panel.props.onKeyDown({ key: "s", ctrlKey: true, preventDefault() {} });
  await act(() => width.props.onBlur());
  assert.equal(editor.invalid, true);
  await type(20);
  assert.equal(editor.scene.items[0].rect[2], 0.2);
  assert.equal(editor.invalid, false);
});

test("undo restores a removed layer and its selection", async (t) => {
  const { useScenes } = await loadModule("/src/features/scenes/use-scenes.ts");
  const original = newScene("side");
  let editor;
  await mount(t, () => {
    editor = useScenes(original);
  });
  await act(() => {
    editor.patch({ items: original.items.slice(1) });
    editor.setSelected();
  });
  await act(() => editor.undo());
  assert.equal(editor.selected, original.items[0].id);
  await act(() => editor.redo());
  assert.equal(editor.selected, undefined);
});

test("background changes affect only the selected layer, support undo and survive a source swap", async (t) => {
  const { ScenesPanel } = await loadModule(
    "/src/features/scenes/ScenesPanel.tsx",
  );
  const initial = { ...newScene("side"), id: "inn", revision: "saved" };
  let editor, controls;
  await mount(t, () => {
    const panel = ScenesPanel({ initial });
    editor = find(panel, (props) => props.editor).props.editor;
    const inspector = find(panel, (props) => props.arrange);
    const background = find(
      inspector.type(inspector.props),
      (p) => typeof p.transparent === "boolean" && p.onChange,
    );
    controls = background.type(background.props);
  });
  const option = (label) =>
    find(
      controls,
      (props) =>
        props.onClick && Children.toArray(props.children).includes(label),
    ).props;
  assert.equal(option("Solid")["aria-pressed"], true);
  await act(() => option("Transparent").onClick());
  assert.equal(option("Transparent")["aria-pressed"], true);
  const [map, portrait] = editor.scene.items;
  assert.equal(map.transparent, true);
  assert.equal(portrait.transparent, false);
  assert.equal(sameLayout(editor.scene, initial), false);
  assert.equal(swap(map, "image", "river").transparent, true);
  assert.equal(duplicate(editor.scene, 2).items[0].transparent, true);
  await act(() => option("Transparent").onClick());
  await act(() => editor.undo());
  assert.equal(sameLayout(editor.scene, initial), true);
  await act(() => editor.redo());
  assert.equal(editor.scene.items[0].transparent, true);
  await act(() => option("Solid").onClick());
  assert.equal(sameLayout(editor.scene, initial), true);
});

test("the remote editor resolves video name collisions once for every layer control", async (t) => {
  const { ScenesPanel } = await loadModule(
    "/src/features/scenes/ScenesPanel.tsx",
  );
  const caption = { ...newItem("text"), text: "Harbour" };
  const initial = {
    ...newScene(),
    items: [caption],
    tracks: [
      { id: "film", name: "Harbour", kind: "video", video: { hidden: true } },
    ],
  };
  let panel;
  await mount(t, () => {
    panel = ScenesPanel({ initial });
  });
  const canvas = find(panel, (p) => "videoEditing" in p).props;
  const layers = find(panel, (p) => "updateVideo" in p).props;
  const inspector = find(panel, (p) => p.arrange).props;
  assert.deepEqual(layers.videos, []);
  assert.equal(layers.identities, canvas.identities);
  assert.equal(inspector.identities, canvas.identities);
  assert.equal(canvas.identities.get(caption.id).name, "Text · Harbour");
  assert.equal(canvas.identities.get("film").name, "Video · Harbour");
});

test("a template's empty frames open the matching source picker in one click", async (t) => {
  const { layerNames } = await loadModule(
    "/src/features/scenes/layer-names.ts",
  );
  const { SceneCanvas } = await loadModule(
    "/src/features/scenes/SceneCanvas.tsx",
  );
  const scene = newScene("side");
  const picked = [];
  const sources = catalog([], []);
  let view;
  await mount(t, () => {
    view = SceneCanvas({
      scene,
      sources,
      identities: layerNames(scene.items, [], sources),
      swap: (item) => picked.push(item),
    });
  });
  find(view, (props) => props["aria-label"] === "Choose map").props.onClick({
    detail: 1,
  });
  find(
    view,
    (props) => props["aria-label"] === "Choose portrait",
  ).props.onClick({ detail: 0 });
  assert.deepEqual(picked, scene.items);
});

test("templates and copies have independent UUIDs on a LAN HTTP origin", (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  const { crypto } = globalThis;
  const getRandomValues = crypto.getRandomValues.bind(crypto);
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: { getRandomValues },
  });
  t.after(() => Object.defineProperty(globalThis, "crypto", original));
  const source = {
    ...newScene("side", "The Lantern Inn"),
    id: "scene",
    revision: "r1",
    notes: "Keep this private",
  };
  source.items[0].sourceId = "map-id";
  source.items[1].hidden = true;
  const copy = duplicate(source, 20);
  assert.equal(copy.id, "");
  assert.equal(copy.order, 20);
  assert.equal(copy.revision, null);
  assert.equal(copy.notes, source.notes);
  assert.equal(copy.items[0].sourceId, "map-id");
  assert.equal(copy.items[1].hidden, true);
  assert.equal(copy.items[0].rect[2], copy.items[1].rect[0]);
  const ids = [...source.items, ...copy.items].map((i) => i.id);
  assert.equal(new Set(ids).size, 4);
  for (const id of ids)
    assert.match(
      id,
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
    );
  assert.equal(newScene().items.length, 0);
  assert.deepEqual(newScene("full").items[0].rect, [0, 0, 1, 1]);
  assert.deepEqual(newScene("split").items[1].rect, [0.5, 0, 0.5, 1]);
});

test("all eight map detail combinations round-trip and only newly enabled categories require live checks", async () => {
  const { addsDetails, setDetail } = await loadModule(
    "/src/features/scenes/map-details.ts",
  );
  const map = newItem("map", "harbour");
  const saved = { ...newScene(), id: "scene", revision: "r1", items: [map] };
  for (let bits = 0; bits < 8; bits++) {
    const wanted = {
      pins: !!(bits & 1),
      routes: !!(bits & 2),
      territories: !!(bits & 4),
    };
    let annotations = map.annotations;
    for (const [key, on] of Object.entries(wanted))
      annotations = setDetail(annotations, key, on);
    assert.deepEqual(annotations, wanted);
    assert.equal(typeof annotations, "object");
    const item = { ...map, annotations };
    const draft = edit(openDraft(saved), { items: [item] });
    const copy = JSON.parse(JSON.stringify(draft.scene));
    assert.ok(sameLayout(draft.scene, copy));
    assert.ok(samePicture(draft.scene, copy));
    assert.equal(samePicture(saved, copy), bits === 7);
    assert.deepEqual(swap(item, "map", "quay").annotations, annotations);
    assert.deepEqual(duplicate(copy, 11).items[0].annotations, annotations);
    for (const [key, on] of Object.entries(wanted)) {
      const changed = setDetail(annotations, key, !on);
      assert.equal(addsDetails(annotations, changed), !on);
      assert.equal(
        samePicture(copy, {
          ...copy,
          items: [{ ...item, annotations: changed }],
        }),
        false,
      );
    }
  }
});

test("new map layers include shared details, while stored opt-outs survive reopening and relinking", () => {
  const map = newItem("map", "harbour");
  assert.deepEqual(map.annotations, {
    pins: true,
    routes: true,
    territories: true,
  });
  const placeholder = {
    ...newScene("side").items[0],
    annotations: { pins: false, routes: false, territories: false },
  };
  assert.deepEqual(swap(placeholder, "map", "harbour").annotations, {
    pins: true,
    routes: true,
    territories: true,
  });
  assert.deepEqual(
    swap(newItem("portrait", "innkeeper"), "map", "harbour").annotations,
    { pins: true, routes: true, territories: true },
  );
  const previous = {
    ...map,
    annotations: { pins: false, routes: false, territories: false },
  };
  const saved = { ...newScene(), items: [previous] };
  assert.deepEqual(openDraft(saved).scene.items[0].annotations, {
    pins: false,
    routes: false,
    territories: false,
  });
  assert.deepEqual(duplicate(saved, 10).items[0].annotations, {
    pins: false,
    routes: false,
    territories: false,
  });
  assert.deepEqual(swap(previous, "map", "port").annotations, {
    pins: false,
    routes: false,
    territories: false,
  });
  assert.deepEqual(swap(map, "image", "ship").annotations, {
    pins: false,
    routes: false,
    territories: false,
  });
});

test("swapping an item keeps the frame and stacking, clearing crop, text and map settings", () => {
  const source = {
    ...newItem("map", "first", [0.2, 0.1, 0.5, 0.3]),
    hidden: true,
    fit: "cover",
    view: { zoom: 3, center: [0.5, 0.7] },
    annotations: { pins: true, routes: true, territories: true },
  };
  const changed = swap(source, "portrait", "captain");
  assert.deepEqual(changed, {
    ...source,
    kind: "portrait",
    sourceId: "captain",
    fit: "contain",
    view: null,
    text: null,
    annotations: { pins: false, routes: false, territories: false },
  });
  assert.equal(source.sourceId, "first");
  assert.equal(source.view.zoom, 3);
  const locked = { ...source, locked: true };
  assert.equal(swap(locked, "portrait", "captain"), locked);
  const items = [source, changed];
  assert.deepEqual(moveLayer(items, 0, 1), [changed, source]);
  assert.equal(moveLayer(items, 0, -1), items);
  assert.deepEqual(items, [source, changed]);
});

test("placement fills unlocked template slots in place, including at capacity", async () => {
  const { placeLayer } = await loadModule("/src/features/scenes/placement.ts");
  const side = newScene("side");
  side.items[0].transparent = true;
  for (const pointer of [false, true]) {
    const map = placeLayer(side.items, {
      kind: "map",
      sourceId: "road",
      at: pointer ? [0.31, 0.4] : undefined,
    });
    const portrait = placeLayer(map.items, {
      kind: "portrait",
      sourceId: "rey",
      at: pointer ? [0.9, 0.5] : undefined,
    });
    assert.equal(portrait.items.length, 2);
    assert.deepEqual(
      portrait.items.map((i) => i.id),
      side.items.map((i) => i.id),
    );
    assert.deepEqual(
      portrait.items.map((i) => i.rect),
      side.items.map((i) => i.rect),
    );
    assert.equal(portrait.items[0].transparent, true);
    assert.equal(portrait.items[1].sourceId, "rey");
    assert.equal(undo(edit(openDraft(side), { items: map.items })).scene, side);
  }
  assert.match(
    placeLayer(side.items, { kind: "map", sourceId: "wrong", at: [0.9, 0.5] })
      .error,
    /portrait/i,
  );
  const stack = Array.from({ length: 16 }, () => newItem("image"));
  stack[15].hidden = true;
  stack[14].locked = true;
  const filled = placeLayer(stack, {
    kind: "image",
    sourceId: "picture",
    at: [0.1, 0.2],
  });
  assert.equal(filled.item.id, stack[13].id);
  assert.equal(filled.items.length, 16);
  assert.match(
    placeLayer(
      stack.map((i) => ({ ...i, sourceId: "taken" })),
      { kind: "map", sourceId: "road" },
    ).error,
    /16/,
  );
});

test("caption entry is private until Add and cannot place an empty box", async (t) => {
  const { ItemPicker } = await loadModule(
    "/src/features/scenes/SceneItems.tsx",
  );
  const { placeLayer } = await loadModule("/src/features/scenes/placement.ts");
  const sent = [];
  let view;
  await mount(t, () => {
    view = ItemPicker({
      sources: catalog([], []),
      choose: (...args) => sent.push(args),
      close() {},
    });
  });
  const button = (name) =>
    find(view, (p) => p.onClick && Children.toArray(p.children).includes(name));
  await act(() => button("Text").props.onClick());
  const enter = (text) =>
    act(() =>
      find(view, (p) => p["aria-label"] === "New caption").props.onChange({
        target: { value: text },
      }),
    );
  await enter(" ");
  assert.equal(button("Add").props.disabled, true);
  await enter("A clue");
  await act(() => button("Cancel").props.onClick());
  assert.deepEqual(sent, []);
  await act(() => button("Add").props.onClick());
  assert.deepEqual(sent, [["text", undefined, "A clue"]]);
  assert.ok(placeLayer([], { kind: "text", text: " " }).error);
  const layer = placeLayer([newItem("image", "road")], {
    kind: "text",
    text: "A clue",
  });
  assert.equal(layer.items[1].text, "A clue");
  assert.equal(layer.items.length, 2);
});

test("typing a paragraph remains one undo step with a separate previous move", () => {
  const original = newScene("side");
  let draft = edit(openDraft(original), { canvas: [9, 16] });
  const moved = draft.scene;
  for (let index = 0; index < 90; index++) {
    draft = edit(draft, { notes: "a".repeat(index + 1) }, "notes", index * 40);
  }
  assert.equal(undo(draft).scene, moved);
  assert.equal(undo(undo(draft)).scene, original);
  assert.equal(redo(redo(undo(undo(draft)))).scene, draft.scene);
  assert.equal(edit(draft, { notes: "later" }, "notes", 6500).past.length, 3);
  assert.equal(edit(draft, { name: "title" }, "name", 3601).past.length, 3);
});

test("pan, movement and resizing preserve normalised bounds", () => {
  const start = [0.2, 0.3, 0.5, 0.5];
  assert.deepEqual(transform(start, "move", 2, -1), [0.5, 0, 0.5, 0.5]);
  assert.deepEqual(transform(start, "resize", 1, -2), [0.2, 0.3, 0.8, 0.01]);
  const map = {
    ...newItem("map", "map"),
    view: { zoom: 2, center: [0.5, 0.5] },
  };
  assert.deepEqual(pan(map, 0.5, 5).view, { center: [0.25, 0], zoom: 2 });
  assert.equal(pan(map, -9, 0).view.center[0], 1);
  assert.deepEqual(pan(map, 0.2, 0.2, 2, 1).view.center, [0.3, 0.4]);
  assert.deepEqual(
    pan({ ...map, fit: "cover" }, 0.2, 0.2, 2, 1).view.center,
    [0.4, 0.45],
  );
});

test("one undo reverts a full drag and new edits discard redo", () => {
  const scene = { ...newScene("side"), id: "scene", revision: "base" };
  const before = openDraft(scene);
  const first = edit(before, { items: [scene.items[1]] });
  const last = edit(first, { items: [scene.items[1], scene.items[0]] }, true);
  assert.equal(undo(last).scene, scene);
  assert.equal(redo(undo(last)).scene, last.scene);
  const changed = edit(undo(last), { name: "Cellar" });
  assert.equal(redo(changed), changed);
  assert.equal(changed.scene.revision, "base");
  assert.equal(changed.saved, scene);
});

test("saving the last live copy keeps the proposed preview but changing its own scene or artwork invalidates it", () => {
  const scene = {
    ...newScene(),
    id: "inn",
    revision: "one",
    items: [newItem("image", "door")],
  };
  const picture = { id: "door", revision: "a", approved: true };
  const library = { scenes: [scene], media: [picture] };
  const before = previewRevision(scene, library);
  library.scenes.push({ ...scene, id: "inn-copy" });
  assert.equal(previewRevision(scene, library), before);
  for (const media of [
    [],
    [{ ...picture, approved: false }],
    [{ ...picture, revision: "b" }],
  ]) {
    assert.notEqual(previewRevision(scene, { ...library, media }), before);
  }
  assert.notEqual(
    previewRevision(scene, {
      ...library,
      scenes: [{ ...scene, revision: "two" }],
    }),
    before,
  );
});

test("a confirmed live scene must match the full saved layout including the base revision and private fields", () => {
  const saved = { ...newScene("full"), id: "scene", revision: "base" };
  const wire = globalThis.structuredClone(saved);
  Object.assign(wire.items[0], { view: null, sourceId: null, text: null });
  assert.ok(sameLayout(wire, saved));
  assert.ok(!sameLayout({ ...wire, revision: "stale" }, saved));
  assert.ok(!sameLayout({ ...wire, notes: "unsaved" }, saved));
  assert.ok(
    !sameLayout(
      { ...wire, items: [{ ...wire.items[0], hidden: true }] },
      saved,
    ),
  );
  assert.ok(!sameLayout(wire, undefined));
  assert.ok(!sameLayout(newScene(), newScene()));
});

test("library and picker searches preserve play order, private labels and unfiltered lists", () => {
  const entries = [
    { name: "South Gate", available: true },
    { name: "Market", available: true },
    { name: "North Gate", available: false },
  ];
  assert.equal(searchByName(entries, "   "), entries);
  assert.deepEqual(searchByName(entries, "  gaTe "), [entries[0], entries[2]]);
});

test("draft and presentation checks share one lookup per source list and respect replacement snapshots", () => {
  const pages = Array.from({ length: 500 }, (_, i) => ({
    id: String(i),
    name: String(i).padStart(3, "0"),
    shared: true,
  }));
  const sources = catalog(pages, []);
  let reads = 0;
  sources.handout = new Proxy(sources.handout, {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  const page = newItem("handout", "499");
  const scene = { ...newScene(), items: [page] };
  for (let i = 0; i < 100; i++) {
    assert.equal(describe(page, sources).label, "499");
    assert.deepEqual(pagedSource(scene, sources), { id: "499" });
  }
  assert.ok(reads <= pages.length, "should inspect each page at most once");
  const updated = catalog([{ ...pages.at(-1), shared: false }], []);
  assert.equal(describe(page, updated).warning, null);
  assert.equal(describe(page, updated).source.publicLink, false);
  assert.deepEqual(pagedSource(scene, updated), { id: "499" });
});

test("direct campaign layers use IDs and remain separate from link and imported media permissions", () => {
  const sources = catalog(
    [
      {
        name: "Renamed",
        type: "map",
        id: "map",
        image: "map.png",
        shared: true,
      },
      {
        name: "Renamed",
        id: "char",
        portrait: "p.png",
        shared: true,
        audience: ["player"],
      },
      { name: "Unclear", id: "bad", shared: true, audience: null },
    ],
    [{ name: "Picture", id: "image", approved: false }],
  );
  assert.deepEqual(describe(newItem("map", "map"), sources), {
    label: "Renamed",
    warning: null,
    source: sources.map[0],
  });
  assert.equal(
    describe(newItem("map", "char"), sources).warning,
    "Missing source",
  );
  assert.equal(
    describe(newItem("map", "Renamed"), sources).warning,
    "Missing source",
  );
  assert.equal(describe(newItem("portrait", "char"), sources).warning, null);
  assert.equal(describe(newItem("handout", "bad"), sources).warning, null);
  assert.equal(
    describe(newItem("handout", "bad"), sources).source.publicLink,
    false,
  );
  assert.equal(describe(newItem("image", "image"), sources).warning, "Private");
  assert.ok(
    references(
      {
        ...newScene(),
        items: [{ ...newItem("image", "image"), hidden: true }],
      },
      "image",
    ),
  );
  assert.ok(
    !references(
      { ...newScene(), items: [newItem("portrait", "image")] },
      "image",
    ),
  );
});

test("play order moves one file without rewriting its neighbours", () => {
  const scenes = [10, 20, 30, 40].map((order) =>
    newScene("blank", String(order), order),
  );
  assert.equal(playOrder(scenes, 0, -1), undefined);
  assert.equal(playOrder(scenes, 2, -1), 15);
  assert.equal(playOrder(scenes, 1, 1), 35);
  assert.equal(playOrder(scenes, 2, 1), 50);
  assert.equal(playOrder(scenes, 1, -1), 0);
  assert.deepEqual(
    scenes.map((s) => s.order),
    [10, 20, 30, 40],
  );
});

test("a stale guard unregister cannot remove the next scene editor's save check", async () => {
  const { registerSceneGuard, leaveSceneEditor } = await loadModule(
    "/src/features/scenes/leave.ts",
  );
  assert.equal(await leaveSceneEditor(), true);
  const stale = registerSceneGuard(async () => true);
  const current = registerSceneGuard(async () => false);
  stale();
  assert.equal(await leaveSceneEditor(), false);
  current();
  assert.equal(await leaveSceneEditor(), true);
});
