import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const { nearest, distance } = await loadModule("/src/lib/tv-navigation.ts");

const box = (left, top, width, height) => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
});

// The TV's first screen: two full-width tables over a row of two buttons.
const tableOne = box(48, 160, 860, 90);
const tableTwo = box(48, 260, 860, 90);
const address = box(48, 460, 170, 52);
const player = box(234, 460, 186, 52);
const home = [tableOne, tableTwo, address, player];
const from = (origin) => home.filter((item) => item !== origin);
const move = (origin, direction) =>
  from(origin)[nearest(origin, from(origin), direction)];

test("a remote walks the TV's first screen in reading order", () => {
  assert.equal(move(tableOne, "down"), tableTwo);
  assert.equal(move(tableTwo, "up"), tableOne);
  // Below a full-width row, the button that starts where the row does.
  assert.equal(move(tableTwo, "down"), address);
  assert.equal(move(address, "right"), player);
  assert.equal(move(player, "left"), address);
  assert.equal(move(player, "up"), tableTwo);
});

test("an arrow with nothing that way stays put", () => {
  assert.equal(move(tableOne, "up"), undefined);
  assert.equal(move(tableOne, "right"), undefined);
  // A row above reaches further right, but it is above, not to the right.
  assert.equal(move(player, "right"), undefined);
  assert.equal(move(address, "down"), undefined);
});

test("a lined-up control beats a nearer one off to the side", () => {
  const origin = box(300, 100, 100, 40);
  const aligned = box(300, 400, 100, 40);
  const aside = box(520, 160, 100, 40);
  assert.equal(nearest(origin, [aside, aligned], "down"), 1);
  // With nothing lined up, the one off to the side is still reachable.
  assert.equal(nearest(origin, [aside], "down"), 0);
});

test("a list of ragged buttons is not mistaken for nesting", () => {
  // Left-aligned rows of different widths, with a rail to their left.
  const long = box(322, 442, 96, 24);
  const short = box(322, 473, 70, 24);
  const rail = box(58, 407, 196, 43);
  assert.equal(distance(long, short, "left"), null);
  assert.equal(nearest(long, [short, rail], "left"), 1);
  assert.equal(nearest(long, [short, rail], "down"), 0);
});

test("a focused container hands focus to what it holds, never the reverse", () => {
  const map = box(100, 100, 600, 400);
  const zoom = box(640, 120, 40, 40);
  assert.equal(nearest(map, [zoom], "right"), 0);
  assert.equal(nearest(map, [zoom], "left"), -1);
  assert.equal(nearest(zoom, [map], "left"), -1);
  assert.equal(nearest(zoom, [map], "right"), -1);
});
