import assert from "node:assert/strict";
import test from "node:test";
import { act, Children } from "react";
import { loadModule } from "./load-module.mjs";
import { find, mount } from "./react-probe.mjs";

const [model, cues, records] = await loadModule([
  "/src/features/scenes/model.ts",
  "/src/features/scenes/visual-cues.ts",
  "/src/features/scenes/records.ts",
]);
const original = {
  ...model.newScene(),
  id: model.itemId(),
  revision: "saved",
  items: [{ ...model.newItem("text"), text: "A public clue" }],
};
const ring = cues.newVisualCue();
const title = {
  ...cues.changePreset(cues.newVisualCue([ring]), "title"),
  name: "GM shortcut",
  text: "The lighthouse",
};

test("visual cues opt in to v5 on first edit, undo and redo, then stay v5 when removed", () => {
  const draft = model.openDraft(original);
  const withCue = model.edit(draft, { visualCues: [ring] });
  assert.equal(withCue.scene.version, 5);
  assert.deepEqual(model.pagedSource(original, {}), {
    message: "A public clue",
  });
  assert.equal(model.pagedSource(withCue.scene, {}), undefined);
  assert.equal(model.undo(withCue).scene, original);
  assert.equal(model.redo(model.undo(withCue)).scene, withCue.scene);
  const removed = model.edit(withCue, { visualCues: [] });
  assert.equal(removed.scene.version, 5);
  assert.equal(model.edit(removed, { notes: "edit" }).scene.version, 5);
  assert.equal(
    model.edit(removed, { audioGroups: [{ id: "group" }] }).scene.version,
    5,
  );
});

test("rich presets require v6, reset incompatible choices and retain manual sounds", () => {
  for (const kind of ["image", "portrait", "highlight", "rain", "mist"]) {
    const cue = cues.changePreset({ ...title, cueEvent: "show" }, kind);
    const withCue = model.edit(model.openDraft(original), {
      visualCues: [ring, cue],
    });
    assert.equal(withCue.scene.version, 6);
    assert.equal(model.undo(withCue).scene, original);
    assert.equal(model.edit(withCue, { visualCues: [title] }).scene.version, 6);
    assert.equal(cue.text, undefined);
    const manual = !["rain", "mist"].includes(kind);
    assert.equal(cue.cueEvent, manual ? undefined : "show");
    assert.equal(!!cues.cueProblem(cue), manual);
    assert.equal(
      cues.changePreset({ ...ring, trackId: "bell" }, kind).trackId,
      "bell",
    );
    assert.equal(
      cues.changePreset({ ...cue, sourceId: "picture" }, "edge").sourceId,
      undefined,
    );
  }
});

test("card approvals and media deletion checks include cue-only pictures", async () => {
  const { changesPreview } = await loadModule(
    "/src/features/scenes/use-scene-preview.ts",
  );
  const image = { ...cues.changePreset(ring, "image"), sourceId: "pic" };
  const portrait = { ...cues.changePreset(title, "portrait"), sourceId: "npc" };
  const scene = { ...original, version: 6, visualCues: [image, portrait] };
  const media = { id: "pic", approved: true, revision: "a" };
  const revision = (item) =>
    model.previewRevision(scene, { scenes: [scene], media: [item] });
  assert.equal(model.references(scene, "pic"), true);
  assert.equal(model.references(scene, "npc"), false);
  assert.notEqual(revision(media), revision({ ...media, approved: false }));
  assert.notEqual(revision(media), revision({ ...media, revision: "b" }));
  assert.ok(changesPreview({ elementIds: ["npc"] }, scene));
  assert.ok(!changesPreview({ elementIds: ["other"] }, scene));
  assert.ok(
    cues.cueProblem(image, scene, { image: [{ id: "pic", available: false }] }),
  );
  assert.equal(
    cues.cueProblem(image, scene, { image: [{ id: "pic", available: true }] }),
    undefined,
  );
});

test("a highlight is bound to one visible layer, source and stable feature through copies", () => {
  const layer = model.newItem("map", "island");
  const cue = {
    ...cues.changePreset(ring, "highlight"),
    sourceId: "island",
    layerId: layer.id,
    featureId: "main-pier",
  };
  const scene = { ...original, version: 6, items: [layer], visualCues: [cue] };
  assert.equal(cues.cueProblem(cue, scene), undefined);
  for (const key of ["sourceId", "layerId", "featureId"]) {
    const changed = { ...scene, visualCues: [{ ...cue, [key]: "other" }] };
    assert.equal(model.sameLayout(scene, changed), false);
    assert.equal(model.samePicture(scene, changed), true);
    assert.ok(cues.cueProblem({ ...cue, [key]: undefined }, scene));
  }
  const copy = model.duplicate(scene, 25);
  const highlight = copy.visualCues[0];
  assert.notEqual(highlight.layerId, layer.id);
  assert.equal(highlight.layerId, copy.items[0].id);
  assert.equal(highlight.featureId, cue.featureId);
  assert.equal(
    cues.copyVisualCue(cue, "import", [], copy).layerId,
    highlight.layerId,
  );
  const ambiguous = { ...copy, items: [layer, ...copy.items] };
  for (const target of [original, ambiguous]) {
    const imported = cues.copyVisualCue(cue, "import", [], target);
    assert.equal(imported.layerId, undefined);
    assert.equal(imported.featureId, undefined);
  }
  for (const items of [
    [],
    [{ ...layer, hidden: true }],
    [{ ...layer, sourceId: "elsewhere" }],
  ])
    assert.ok(cues.cueProblem(cue, { ...scene, items }));
});

test("cue order and private settings change the approved layout without changing the base picture", () => {
  const scene = { ...original, version: 5, visualCues: [ring, title] };
  const library = { scenes: [scene] };
  const rev = model.previewRevision(scene, library);
  const wire = JSON.parse(JSON.stringify(scene));
  assert.ok(model.sameLayout(wire, scene));
  for (const visualCues of [
    [title, ring],
    [ring],
    [{ ...ring, center: [0.1, 0.5] }, title],
    [{ ...ring, radius: 0.3 }, title],
    [ring, { ...title, text: "Another place" }],
    [ring, { ...title, name: "New private label" }],
    [ring, { ...title, durationMs: 9000 }],
    [ring, { ...title, cueEvent: "show" }],
    [ring, { ...title, trackId: "sound" }],
  ]) {
    const changed = { ...scene, visualCues };
    assert.ok(!model.sameLayout(changed, scene));
    assert.ok(model.samePicture(changed, scene));
    assert.notEqual(model.previewRevision(changed, library), rev);
  }
});

test("variants recreate cue ids and links to independent sounds while templates omit all visual content", () => {
  const trackId = model.itemId();
  const scene = {
    ...original,
    version: 5,
    tracks: [{ id: trackId }],
    visualCues: [ring, { ...title, trackId }],
  };
  const variant = model.duplicate(scene, 20);
  assert.notEqual(variant.visualCues[0].id, ring.id);
  assert.notEqual(variant.visualCues[1].id, title.id);
  assert.notEqual(variant.visualCues[1].trackId, trackId);
  assert.equal(variant.visualCues[1].trackId, variant.tracks[0].id);
  const layout = records.templateFor(scene, "Layout");
  assert.doesNotMatch(
    JSON.stringify(layout),
    /lighthouse|GM shortcut|visualCues/,
  );
});

test("switching to a title never copies GM text and duplicating a trigger leaves automation on the original", () => {
  const next = cues.changePreset({ ...ring, name: "Secret" }, "title");
  assert.equal(next.text, "");
  assert.equal(next.center, undefined);
  assert.ok(cues.cueProblem(next));
  assert.ok(cues.cueProblem({ ...next, text: "A\nB\nC" }));
  assert.ok(cues.cueProblem({ ...next, text: "A\tB" }));
  assert.ok(cues.cueProblem({ ...next, text: "🌊".repeat(101) }));
  assert.equal(cues.cueProblem({ ...next, text: "🌊".repeat(100) }), undefined);
  const copy = cues.copyVisualCue({ ...title, cueEvent: "show" });
  assert.equal(copy.cueEvent, undefined);
  assert.notEqual(copy.id, title.id);
  assert.equal(copy.text, title.text);
  assert.equal(cues.changePreset(copy, "edge").text, undefined);
});

test("copy from scene reuses only the visual and private name with a fresh id", () => {
  const linked = { ...title, trackId: model.itemId() };
  const imported = cues.copyVisualCue(linked, "import");
  assert.notEqual(imported.id, title.id);
  assert.equal(imported.name, title.name);
  assert.equal(imported.text, title.text);
  assert.equal(imported.trackId, undefined);
  assert.notEqual(
    cues.copyVisualCue(linked, "import", [imported]).name,
    imported.name,
  );
  assert.equal(cues.copyVisualCue(linked).trackId, linked.trackId);
  assert.equal(
    cues.copyVisualCue({ ...title, cueEvent: "show" }, "import").cueEvent,
    undefined,
  );
});

test("a deletion or repeated duplicate never creates identical default buttons", () => {
  const second = cues.newVisualCue([ring]);
  assert.equal(cues.newVisualCue([second]).name, "Cue 3");
  const long = { ...ring, name: "🌊".repeat(160) };
  const copy = cues.copyVisualCue(long, "duplicate", [long]);
  const repeated = cues.copyVisualCue(long, "duplicate", [long, copy]);
  assert.notEqual(copy.name, repeated.name);
  assert.equal(Array.from(repeated.name).length, 160);
});

test("only manual, unautomated sounds with immediate starts can be paired", () => {
  const sound = { id: "bell", kind: "effect", delayMs: 0 };
  const tracks = [
    sound,
    { ...sound, id: "delay", delayMs: 1 },
    { ...sound, id: "video", video: {} },
    { ...sound, id: "auto", cueEvent: "show" },
    { ...sound, id: "turn", cueEvent: "turn" },
    { ...sound, id: "loop", loop: true },
  ];
  assert.deepEqual(cues.linkableSounds({ tracks }), [sound]);
  const grouped = { ...sound, loop: true, groupId: "effects" };
  for (const mode of ["cues", "playlist", "together"]) {
    const scene = { audioGroups: [{ id: "effects", mode }], tracks: [grouped] };
    assert.deepEqual(
      cues.linkableSounds(scene),
      mode === "cues" ? [grouped] : [],
    );
  }
});

test("a private trial stops when the map moves even if the cue is unchanged", async (t) => {
  const { useVisualCues } = await loadModule(
    "/src/features/scenes/use-visual-cues.tsx",
  );
  const map = model.newItem("map", "island");
  const scene = { ...original, version: 5, items: [map], visualCues: [ring] };
  const library = { scenes: [scene], sceneVersion: 5, visualCuesV1: true };
  let view;
  const render = await mount(t, ({ draft = scene, live = false }) => {
    view = useVisualCues({ scene: draft, library, endBurst() {} }, live);
  });
  await act(() => find(view.inspector, (p) => p.open).props.open(ring.id));
  function tryHere() {
    const button = find(
      view.inspector,
      (p) => p.onClick && Children.toArray(p.children).includes("Try here"),
    );
    return act(() => button.props.onClick());
  }
  await tryHere();
  assert.equal(view.canvas.props.cue, ring);
  const moved = {
    ...scene,
    items: [{ ...map, view: { center: [0.4, 0.4], zoom: 2 } }],
  };
  await render({ draft: moved });
  assert.equal(view.canvas.props.cue, null);
  assert.equal(view.editing, ring.id);
  await tryHere();
  await render({ draft: moved, live: true });
  assert.ok(!view.canvas && !view.inspector);
  await render({ draft: moved });
  assert.equal(view.editing, undefined);
});
