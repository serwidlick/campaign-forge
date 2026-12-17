import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createStore } from "zustand/vanilla";
import { loadModule } from "./load-module.mjs";

const [{ SceneScreens }, { SceneOutput }, { PreviewControl }] =
  await loadModule([
    "/src/features/scenes/screen-context.ts",
    "/src/features/scenes/SceneOutput.tsx",
    "/src/features/scenes/presentation/DestinationControls.tsx",
  ]);

const screen = {
  target: 1,
  title: "Tavern",
  sceneId: "inn",
  phase: "connected",
  display: "showing",
  liveEligibility: "ready",
  dimensions: [1920, 1080],
};
const status = { ...screen, screens: [screen], sceneChecks: true };
const scene = {
  canvas: [16, 9],
  items: [{ id: "caption", kind: "text", text: "Welcome", rect: [0, 0, 1, 1] }],
};

function dock(snapshot, options) {
  const state = createStore(() => ({ status, ...snapshot }));
  return renderToStaticMarkup(
    createElement(
      SceneScreens.Provider,
      { value: { controller: { state }, hosting: true } },
      createElement(SceneOutput, {
        scene,
        library: { scenes: [], media: [] },
        ...options,
      }),
    ),
  );
}

test("destination controls distinguish private, text-only and group presentation", () => {
  const checking = dock({ status: null });
  assert.match(checking, /Checking screens…/);
  assert.match(checking, /Private preview/);
  assert.doesNotMatch(checking, /Edit live|Blank Screen/);
  const pages = dock(
    { status: { ...status, screens: [{ ...screen, dimensions: null }] } },
    { pageSource: { message: "Welcome" } },
  );
  assert.match(pages, /Preview as pages/);
  assert.match(pages, /Text only/);
  assert.doesNotMatch(pages, /Edit live|Preview for Screen/);
  const still = { ...screen, target: 2, liveEligibility: "poster" };
  const all = dock({
    status: { ...status, target: 0, screens: [screen, still] },
  });
  assert.match(all, /First frame only/);
  assert.match(all, /Preview for all screens/);
  assert.doesNotMatch(all, /Edit live|Blank Screen/);
});

test("live status keeps a focus target, separate sending and motion labels, and emergency controls", () => {
  const liveEdit = { proof: "layout", confirmed: scene };
  const activeTool = { source: "edit", tool: { kind: "pointer" }, ready: true };
  assert.match(dock(), /Edit “Tavern” live on Screen 1/);
  const sending = dock(
    { liveEdit, activeTool, busy: "updateLive" },
    { compact: true },
  );
  assert.match(sending, /tabindex="-1" role="status"/);
  assert.match(sending, /Live · Screen 1 · Sending…/);
  assert.match(sending, /Sending changes…/);
  assert.match(sending, /Pointer on/);
  assert.doesNotMatch(
    dock({ liveEdit, activeTool: { ...activeTool, source: "monitor" } }),
    /Pointer on/,
  );
  // Blank stays in the top bar's safety group, never in this dock.
  assert.doesNotMatch(sending, /Blank Screen 1/);
  assert.equal(sending.match(/Stop live/g).length, 2);
  assert.doesNotMatch(sending, /Preview for Screen|Edit live|Confirmed/);
  assert.match(
    dock({ liveEdit, status: { ...status, motionFrame: true } }),
    /Full quality on release/,
  );
  assert.match(dock({ liveEdit }), /Confirmed/);
  const checking = dock(
    { liveEdit },
    {
      scene: { ...scene, items: [{ ...scene.items[0], text: "Changed" }] },
      checks: { pending: true, issues: [], layouts: [] },
      compact: true,
    },
  );
  assert.match(checking, /Not sent · Checking layers…/);
  assert.doesNotMatch(checking, /Confirmed|Players see your edits/);
  assert.equal(checking.match(/Stop live/g).length, 2);
});

test("preview names its destination and offers pages only when they can be shown", () => {
  const review = () => {};
  const render = (props) =>
    renderToStaticMarkup(
      createElement(PreviewControl, {
        disabled: false,
        busy: false,
        review,
        ...props,
      }),
    );
  const single = render({ destination: "Screen 1" });
  assert.match(single, /aria-label="Preview for Screen 1"/);
  assert.match(single, /aria-label="More ways to preview"/);
  // Without a page source the item stays visible, disabled, with a reason.
  assert.match(single, /disabled=""[^>]*>Preview as pages/);
  assert.match(single, /For one handout or text layer/);
  const pages = render({
    destination: "Screen 1",
    pages: { busy: false, disabled: false },
  });
  assert.doesNotMatch(pages, /disabled=""[^>]*>Preview as pages/);
  assert.doesNotMatch(pages, /For one handout or text layer/);
  assert.match(render({}), /aria-label="Private preview"/);
});
