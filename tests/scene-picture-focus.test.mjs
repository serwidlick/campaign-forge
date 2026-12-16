import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const [{ visibleArea, pictureView }, { frameSize, viewport }] =
  await loadModule([
    "/src/features/scenes/picture-focus.ts",
    "/src/features/scenes/editor-layers.ts",
  ]);
const full = { fit: "contain", rect: [0, 0, 1, 1] };
const photo = { width: 1080, height: 1920 };

test("changing the aspect ratio keeps pictures covered without restricting maps", () => {
  const view = { zoom: 1, center: [0.5, 0.2] };
  for (const kind of ["image", "portrait", "map"]) {
    const { y } = viewport({ kind, fit: "cover", view }, 1080, 1920, photo);
    assert.equal(y, kind === "map" ? 576 : 0);
  }
});

test("fit centres letterboxed artwork and clears an old crop at 1×", () => {
  const area = visibleArea([16, 9], full, photo, 1);
  assert.deepEqual(area, { width: 1, height: 1 });
  assert.equal(pictureView([0.8, 0.1], 1, area), null);
  const enlarged = visibleArea([16, 9], full, photo, 2);
  assert.deepEqual(enlarged, { width: 1, height: 0.5 });
  assert.deepEqual(pictureView([0.8, 0.1], 2, enlarged), {
    center: [0.5, 0.25],
    zoom: 2,
  });
});

test("a cropped photo still covers the whole tile at each focus limit", () => {
  const frame = { fit: "cover", rect: [0.15, 0.04, 0.57, 0.81] };
  for (const canvas of [
    [16, 9],
    [9, 16],
  ]) {
    const { width, height } = frameSize(canvas, frame.rect);
    for (const zoom of [1, 1.6, 8]) {
      const area = visibleArea(canvas, frame, photo, zoom);
      for (const point of [
        [-1, 1],
        [2, -1],
        [0.5, 0.5],
      ]) {
        const view = pictureView(point, zoom, area);
        const rendered = viewport({ ...frame, view }, width, height, photo);
        assert.ok(rendered.x < 1e-6 && rendered.y < 1e-6);
        assert.ok(rendered.x + rendered.width >= width - 1e-6);
        assert.ok(rendered.y + rendered.height >= height - 1e-6);
      }
    }
  }
});
