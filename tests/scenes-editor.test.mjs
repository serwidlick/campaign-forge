import assert from "node:assert/strict";
import test from "node:test";
import { mockIPC } from "@tauri-apps/api/mocks";
import { act, Children, createElement, isValidElement } from "react";
import { createRoot } from "react-dom/client";

import { loadModule } from "./load-module.mjs";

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
    { annotations: !map.annotations },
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

test("a paged handout must be public and the only visible layer", () => {
  const scene = { ...newScene(), items: [newItem("handout", "door")] };
  const page = { id: "door", name: "Door", shared: true };
  const sources = catalog([page], []);
  assert.deepEqual(pagedSource(scene, sources), { id: "door" });
  for (const audience of [null, "p", ["p"], [""], [0]]) {
    assert.equal(
      pagedSource(scene, catalog([{ ...page, audience }], [])),
      undefined,
    );
  }
  assert.equal(
    pagedSource(scene, catalog([{ ...page, shared: false }], [])),
    undefined,
  );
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

// Mount a hook or a renderless inspector with React's real state and layout
// effects. No DOM elements, browser, campaign files or host are needed.
async function mount(t, inspect, setup) {
  const original = Object.getOwnPropertyDescriptors(globalThis);
  globalThis.window = Object.assign(new globalThis.EventTarget(), {
    crypto: globalThis.crypto,
    HTMLIFrameElement: class {},
  });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(
    Object.assign(new globalThis.EventTarget(), {
      nodeType: 1,
      tagName: "DIV",
      ownerDocument: new globalThis.EventTarget(),
    }),
  );
  t.after(async () => {
    await act(() => root.unmount());
    for (const key of ["window", "IS_REACT_ACT_ENVIRONMENT"]) {
      if (original[key]) Object.defineProperty(globalThis, key, original[key]);
      else delete globalThis[key];
    }
  });
  await setup?.();
  function Probe(props) {
    inspect(props);
    return null;
  }
  const render = (props) =>
    act(async () => root.render(props ? createElement(Probe, props) : null));
  await render({});
  return render;
}

function find(view, predicate) {
  if (!isValidElement(view)) return;
  if (predicate(view.props)) return view;
  for (const child of Children.toArray(view.props.children)) {
    const result = find(child, predicate);
    if (result) return result;
  }
}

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
      mockIPC(() => slow.promise, { shouldMockEvents: true });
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
      mockIPC(() => ({ data: "cover", wholeBody: false }), {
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
      mockIPC(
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
  const status = { epoch: "host", target: 1, revision: 8, display: "showing" };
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
      mockIPC(() => ({ scenes: [disk], media: [] }), {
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
      mockIPC(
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
  const action = (label) =>
    find(
      panel,
      (props) =>
        props.onClick && Children.toArray(props.children).includes(label),
    );
  assert.ok(action("Duplicate scene"));
  await act(() => action("Delete scene").props.onClick());
  assert.ok(find(panel, (props) => props.title === "Delete scene?"));
  await act(() => action("Stay").props.onClick());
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
      (props) => props.change,
    );
    const label = find(
      position.type(position.props),
      (props) => props.children?.[0] === "Width",
    );
    width = find(label, (props) => props.type === "number");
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
    controls = inspector.type(inspector.props);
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

test("a template's empty frames open the matching source picker in one click", async (t) => {
  const { SceneCanvas } = await loadModule(
    "/src/features/scenes/SceneCanvas.tsx",
  );
  const scene = newScene("side");
  const picked = [];
  let view;
  await mount(t, () => {
    view = SceneCanvas({
      scene,
      sources: catalog([], []),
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

test("new map layers include shared details, while stored opt-outs survive reopening and relinking", () => {
  const map = newItem("map", "harbour");
  assert.equal(map.annotations, true);
  const placeholder = { ...newScene("side").items[0], annotations: false };
  assert.equal(swap(placeholder, "map", "harbour").annotations, true);
  assert.equal(
    swap(newItem("portrait", "innkeeper"), "map", "harbour").annotations,
    true,
  );
  const previous = { ...map, annotations: false };
  const saved = { ...newScene(), items: [previous] };
  assert.equal(openDraft(saved).scene.items[0].annotations, false);
  assert.equal(duplicate(saved, 10).items[0].annotations, false);
  assert.equal(swap(previous, "map", "port").annotations, false);
  assert.equal(swap(map, "image", "ship").annotations, false);
});

test("swapping an item keeps the frame and stacking, clearing crop, text and map settings", () => {
  const source = {
    ...newItem("map", "first", [0.2, 0.1, 0.5, 0.3]),
    hidden: true,
    fit: "cover",
    view: { zoom: 3, center: [0.5, 0.7] },
    annotations: true,
  };
  const changed = swap(source, "portrait", "captain");
  assert.deepEqual(changed, {
    ...source,
    kind: "portrait",
    sourceId: "captain",
    fit: "contain",
    view: null,
    text: null,
    annotations: false,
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

test("private and missing layers stay repairable by source ID and role", () => {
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
  });
  assert.equal(
    describe(newItem("map", "char"), sources).warning,
    "Missing source",
  );
  assert.equal(
    describe(newItem("map", "Renamed"), sources).warning,
    "Missing source",
  );
  assert.equal(
    describe(newItem("portrait", "char"), sources).warning,
    "Private",
  );
  assert.equal(describe(newItem("handout", "bad"), sources).warning, "Private");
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
