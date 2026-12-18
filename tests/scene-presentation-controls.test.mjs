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
  assert.match(all, /Select one TV to open its copy/);
  assert.match(all, /Preview for all screens/);
  assert.doesNotMatch(all, /Edit live|Blank Screen/);
});

test("private recovery and preview stay independent of Now playing permissions", () => {
  const liveEdit = { proof: "layout", confirmed: scene };
  const activeTool = {
    source: "monitor",
    tool: { kind: "pointer" },
    ready: true,
  };
  assert.match(dock(), /Open “Tavern” from Screen 1 privately/);
  const sending = dock({ liveEdit, activeTool, busy: "updateLive" });
  assert.match(sending, /Open TV copy/);
  assert.match(sending, /Preview for Screen 1/);
  assert.doesNotMatch(
    sending,
    /Edit live|Stop live|Pointer on|Blank Screen|Players see your edits/,
  );
  assert.match(
    sending,
    /disabled=""[^>]*title="Open|title="Open[^>]*disabled=""/,
  );
  for (const liveEligibility of ["poster", "wholeBody"]) {
    const held = { ...screen, liveEligibility, sceneId: "" };
    assert.match(
      dock({ status: { ...status, screens: [held] } }),
      /Open TV copy/,
    );
    assert.doesNotMatch(
      dock({
        status: { ...status, screens: [{ ...held, display: "sending" }] },
      }),
      /Open TV copy/,
    );
  }
  const tv1 = { ...screen, presentationId: "a" };
  const tv2 = { ...screen, target: 2, presentationId: "a" };
  const group = (t) =>
    dock({ status: { ...status, target: 0, screens: [tv1, t] } });
  assert.match(group(tv2), /Open TV copy/);
  assert.doesNotMatch(group({ ...tv2, presentationId: "b" }), /Open TV copy/);
  assert.doesNotMatch(group({ ...tv2, variant: "another" }), /Open TV copy/);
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
