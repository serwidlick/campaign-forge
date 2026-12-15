import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createStore } from "zustand/vanilla";
import { loadModule } from "./load-module.mjs";

const [{ SceneScreens }, { SceneOutput }, { BlankButtons, PreviewButton }] =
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
const status = { ...screen, screens: [screen] };

function dock(snapshot, options) {
  const state = createStore(() => ({ status, ...snapshot }));
  return renderToStaticMarkup(
    createElement(
      SceneScreens.Provider,
      { value: { controller: { state }, hosting: true } },
      createElement(SceneOutput, {
        scene: { items: [{ kind: "text", text: "Welcome" }] },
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
  const liveEdit = { pointer: true };
  assert.match(dock(), /Edit “Tavern” live on Screen 1/);
  const sending = dock({ liveEdit, busy: "updateLive" }, { compact: true });
  assert.match(sending, /tabindex="-1" role="status"/);
  assert.match(sending, /Live · Screen 1 · Sending…/);
  assert.match(sending, /Sending changes…/);
  assert.match(sending, /Pointer on/);
  assert.equal(sending.match(/Blank Screen 1/g).length, 2);
  assert.equal(sending.match(/Stop live/g).length, 2);
  assert.doesNotMatch(sending, /Preview for Screen|Edit live|Confirmed/);
  assert.match(
    dock({ liveEdit, status: { ...status, motionFrame: true } }),
    /Full quality on release/,
  );
  assert.match(dock({ liveEdit }), /Confirmed/);
});

test("blank buttons and preview triggers preserve the intended destination and mode", () => {
  for (const [count, selected, expected] of [
    [0, undefined, []],
    [1, 4, [4]],
    [2, 4, [4, 0]],
    [2, undefined, [0]],
  ]) {
    const calls = [];
    const buttons = BlankButtons({
      count,
      selected,
      blank: (id) => calls.push(id),
    });
    for (const button of buttons ?? []) button.props.onClick();
    assert.deepEqual(calls, expected);
  }
  const calls = [];
  const review = (trigger, pages) => calls.push([trigger, pages]);
  PreviewButton({ review }).props.onClick({ currentTarget: "frame" });
  PreviewButton({ review, pages: true }).props.onClick({
    currentTarget: "pages",
  });
  assert.deepEqual(calls, [
    ["frame", false],
    ["pages", true],
  ]);
});
