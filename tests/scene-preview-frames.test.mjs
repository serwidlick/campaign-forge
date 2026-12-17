import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./load-module.mjs";

const { PreviewFrames } = await loadModule(
  "/src/features/scenes/presentation/PreviewFrames.tsx",
);

function frames(targets, canvas = [1080, 1920], items = []) {
  return renderToStaticMarkup(
    createElement(PreviewFrames, {
      scene: { canvas, items },
      library: { scenes: [], media: [] },
      data: "frame",
      targets,
    }),
  );
}

test("countdown preview projects only the visible layers and no running clocks", async () => {
  const { countdownPreview } = await loadModule(
    "/src/features/scenes/presentation/countdown-preview.ts",
  );
  const rect = [0.2, 0.1, 0.4, 0.3];
  const style = { align: "right", placement: "top", border: "gold" };
  const items = [
    {
      id: "private-layer",
      kind: "countdown",
      rect,
      style,
      durationSeconds: 80,
      transparent: true,
    },
    { id: "hidden", kind: "countdown", durationSeconds: 32, hidden: true },
    { id: "other", kind: "text", text: "A clue" },
  ];
  assert.deepEqual(countdownPreview(items), {
    seq: 0,
    layers: [{ rect, ...style, remainingMs: 80000, transparent: true }],
  });
  const html = frames(undefined, [16, 9], items);
  assert.match(html, /id=&quot;countdowns&quot;/);
  assert.doesNotMatch(html, /private-layer/);
});

test("only exact aspect matches share a preview and each receiver keeps its dimensions", () => {
  const screens = [
    { target: 1, dimensions: [1280, 720] },
    { target: 4, dimensions: [1920, 1080] },
  ];
  const shared = frames(screens);
  assert.equal(shared.match(/<figure>/g).length, 1);
  assert.match(shared, /Screen 1 \(1280×720\), Screen 4 \(1920×1080\)/);
  const mixed = frames([
    ...screens,
    { target: 5, dimensions: [720, 1280] },
    { target: 6, dimensions: [1919, 1080] },
  ]);
  assert.equal(mixed.match(/<figure>/g).length, 3);
  assert.match(mixed, /Screen 5 \(720×1280\)/);
  assert.match(mixed, /Screen 6 \(1919×1080\)/);
});

test("private previews use the canvas and single-screen previews name the destination", () => {
  assert.match(frames(undefined, [16, 9]), /width:1920px;height:1080px/);
  assert.match(frames(undefined, [9, 16]), /width:1080px;height:1920px/);
  const local = frames();
  assert.match(local, /aria-label="Public frame at 1080\/1920"/);
  assert.doesNotMatch(local, /Screen |<figcaption|Connect this screen|<form/);
  assert.match(local, /iframe/);
  assert.match(local, /id=&quot;picture&quot;/);
  const single = frames([{ target: 3, dimensions: [3840, 2160] }]);
  assert.match(single, /aria-label="Public frame for Screen 3 \(3840×2160\)"/);
  assert.doesNotMatch(single, /<figcaption/);
});
