import assert from "node:assert/strict";
import { test } from "node:test";
import {
  openPieces,
  piecesIn,
  supportsPieces,
} from "../src-tauri/web/screen-pieces.js";
import { picture } from "./piece-picture.mjs";

// A canvas of letters. Dots are transparent, as they are in a sprite.
class Letters {
  constructor(rows = [""]) {
    this.rows = rows.map((row) => [...row]);
  }
  set width(width) {
    this.columns = width;
  }
  set height(height) {
    this.rows = Array.from({ length: height }, () =>
      Array(this.columns).fill("."),
    );
  }
  get naturalWidth() {
    return this.named?.[0] ?? this.rows[0].length;
  }
  set naturalWidth(width) {
    this.named = [width];
  }
  get naturalHeight() {
    return this.rows.length;
  }
  set naturalHeight(height) {
    assert.equal(height, this.rows.length);
  }
  toString() {
    return this.rows.map((row) => row.join("")).join("\n");
  }
  getContext() {
    const saved = [];
    let clip;
    let mode;
    let path = [];
    const put = (x, y, letter) => {
      if (this.rows[y]?.[x] === undefined) return;
      if (
        clip &&
        !clip.some(([l, t, w, h]) => x >= l && x < l + w && y >= t && y < t + h)
      )
        return;
      this.rows[y][x] = letter;
      this.painted = (this.painted ?? 0) + 1;
    };
    const each = ([x, y, w, h], fn) => {
      for (let row = 0; row < h; row++)
        for (let column = 0; column < w; column++)
          fn(x + column, y + row, column, row);
    };
    const empty = () =>
      each([0, 0, this.rows[0].length, this.rows.length], (x, y) =>
        put(x, y, "."),
      );
    return {
      set globalCompositeOperation(value) {
        mode = value;
      },
      save: () => saved.push([clip, mode]),
      restore: () => ([clip, mode] = saved.pop()),
      beginPath: () => (path = []),
      rect: (...rect) => path.push(rect),
      clip: () => (clip = path),
      clearRect: (...rect) => each(rect, (x, y) => put(x, y, ".")),
      drawImage(image, ...at) {
        // Draw from a copy, because a canvas can be drawn on itself.
        const rows = image.rows.map((row) => [...row]);
        const whole = [0, 0, rows[0].length, rows.length];
        if (at.length === 4) at = at.slice(0, 2);
        const [sx, sy, sw, sh, x, y] = at.length < 8 ? [...whole, ...at] : at;
        if (mode === "copy") empty();
        each([x, y, sw, sh], (x, y, column, row) => {
          const letter = rows[sy + row][sx + column];
          if (letter !== ".") put(x, y, letter);
        });
      },
    };
  }
}

const still = ["--------", "--------", "--------"];

function browser(sheets) {
  const frames = new Map();
  let now = 0,
    last = 0;
  const window = {
    document: { createElement: () => new Letters() },
    performance: { now: () => now },
    atob,
    URL: {
      createObjectURL: (blob) => blob,
      revokeObjectURL() {},
    },
    Image: class extends Letters {
      async decode() {
        const sheet = sheets[await this.src.text()];
        if (!sheet) throw new Error("Not a picture");
        this.rows = sheet.map((row) => [...row]);
      }
    },
    requestAnimationFrame(fn) {
      frames.set(++last, fn);
      return last;
    },
    cancelAnimationFrame: (id) => frames.delete(id),
  };
  return {
    window,
    get moving() {
      return frames.size > 0;
    },
    tick(ms) {
      now += ms;
      for (const [id, fn] of [...frames]) if (frames.delete(id)) fn(now);
    },
  };
}

const sheets = { sheet: ["AABoo"], more: ["CC"], strip: ["1", "2"] };
const sprites = [
  [11, 0, 0, 2, 1],
  [12, 2, 0, 1, 1],
  [13, 3, 0, 2, 1],
];

async function stage(items, animated = true, rows = still) {
  const tv = browser(sheets);
  const layout = await piecesIn(
    picture({
      tag: "one",
      base: rows === map ? "map" : undefined,
      sprites,
      items,
    }),
  );
  const pieces = await openPieces(
    tv.window,
    new Letters(rows),
    layout,
    () => animated,
  );
  return { tv, pieces, shown: () => String(pieces.canvas).split("\n") };
}

test("a picture says which pieces it has, and an ordinary picture has none", async () => {
  const items = [[11, 1, 1, 1]];
  const found = await piecesIn(picture({ tag: "one", sprites, items }));
  assert.equal(found.tag, "one");
  assert.deepEqual(found.items, items);
  assert.equal(String(Buffer.from(found.sheet)), "sheet");
  assert.equal(await piecesIn(picture()), undefined);
  assert.equal(await piecesIn(new Blob(["not a picture"])), undefined);
  await assert.rejects(piecesIn(picture("{")));
  // Older WebViews have no Blob.arrayBuffer and get ordinary pictures.
  class Old {}
  const canvas = { CanvasRenderingContext2D: class {} };
  assert.equal(supportsPieces({ ...canvas, Blob: Old }), false);
  assert.equal(supportsPieces({ Blob }), false);
  assert.equal(supportsPieces({ ...canvas, Blob }), true);
});

test("pieces are drawn in order, and the still picture can cover them again", async () => {
  const { pieces, shown } = await stage([
    [13, 0, 1],
    [11, 1, 1, 1],
    [12, 5, 0, 2],
    [0, 2, 0, 2, 3],
  ]);
  assert.deepEqual(shown(), ["-----B--", "oA------", "--------"]);
  assert.equal(pieces.canvas.naturalWidth, 8);
  assert.equal(pieces.canvas.naturalHeight, 3);
});

test("a turn mark moves at once and a token slides from where it was drawn", async () => {
  const { tv, pieces, shown } = await stage([
    [13, 0, 2],
    [11, 0, 0, 1],
    [12, 7, 0, 2],
  ]);
  const next = {
    tag: "two",
    items: [
      [13, 4, 2],
      [11, 6, 0, 1],
      [12, 7, 0, 2],
    ],
  };
  assert.equal(await pieces.receive(next), true);
  assert.equal(pieces.tag, "two");
  assert.deepEqual(shown(), ["AA-----B", "--------", "----oo--"]);
  tv.tick(40);
  const halfway = shown()[0].indexOf("AA");
  assert.ok(halfway > 0 && halfway < 6, shown()[0]);
  assert.equal(shown()[0].replaceAll("-", ""), "AAB");

  // The next move starts from there, not from the last square.
  await pieces.receive({ tag: "three", items: [[11, 0, 1, 1]] });
  assert.equal(shown().join("").replaceAll("-", ""), "AA");
  assert.equal(shown()[0].indexOf("AA"), halfway);
  tv.tick(1000);
  assert.equal(tv.moving, false);
  assert.deepEqual(shown(), ["--------", "AA------", "--------"]);

  // The same pieces again move nothing.
  await pieces.receive({ tag: "three", items: [[11, 0, 1, 1]] });
  assert.equal(tv.moving, false);
});

test("only the squares a token crosses are painted while it slides", async () => {
  const { tv, pieces } = await stage([
    [13, 0, 2],
    [11, 0, 0, 1],
  ]);
  await pieces.receive({
    tag: "two",
    items: [
      [13, 0, 2],
      [11, 3, 0, 1],
    ],
  });
  pieces.canvas.painted = 0;
  tv.tick(60);
  // Two places of two squares: cleared, the still picture, and the token.
  assert.ok(pieces.canvas.painted <= 2 * 2 * 3, String(pieces.canvas.painted));
});

// The frame of the map is all but the last two columns of the first two rows.
const map = ["abcdef|x", "ghijkl|y", "--------"];
const drag = {
  tag: "two",
  base: "dragged",
  still: {
    from: 0,
    to: 3,
    shift: [[0, 0, 6, 2, -1, 0]],
    patches: [[5, 0, 1, 2, btoa("strip")]],
  },
};

test("a dragged map slides in its frame, and its tokens stay on it", async () => {
  const token = [[11, 2, 1, 1]];
  const { tv, pieces, shown } = await stage(token, true, map);
  assert.equal(pieces.still, 0);
  assert.equal(await pieces.receive({ ...drag, items: [[11, 1, 1, 1]] }), true);
  assert.deepEqual(shown(), ["bcdef1|x", "hAAkl2|y", "--------"]);
  assert.equal(tv.moving, false);
  assert.equal(pieces.still, 3);

  // The exact pixels can follow under the same pieces.
  const exact = { from: 3, to: 4, shift: [], patches: drag.still.patches };
  exact.patches = [[0, 0, 1, 2, btoa("strip")]];
  const next = { ...drag, base: "dragged", still: exact };
  assert.equal(await pieces.receive({ ...next, items: [[11, 1, 1, 1]] }), true);
  assert.deepEqual(shown(), ["1cdef1|x", "2AAkl2|y", "--------"]);
  assert.equal(pieces.still, 4);
});

test("a token that moves on a dragged map slides from where it was on it", async () => {
  const { tv, pieces, shown } = await stage([[11, 4, 0, 1]], true, map);
  // Three squares to the left, and one of them is the drag.
  await pieces.receive({ ...drag, items: [[11, 1, 0, 1]] });
  assert.equal(shown()[0], "bcdAA1|x");
  tv.tick(1000);
  assert.equal(shown()[0], "bAAef1|x");
  // A map that changed all over takes its tokens along at once.
  const patches = [[0, 0, 1, 2, btoa("strip")]];
  const zoom = { from: 3, to: 5, shift: [], patches };
  await pieces.receive({ tag: "three", still: zoom, items: [[11, 4, 0, 1]] });
  assert.equal(tv.moving, false);
  assert.equal(shown()[0], "1cdeAA|x");
});

test("a change to a still picture that this screen does not have is refused", async () => {
  const { pieces, shown } = await stage([[11, 2, 1, 1]], true, map);
  const items = [[11, 1, 1, 1]];
  const before = shown();
  const other = { ...drag.still, from: 1 };
  assert.equal(await pieces.receive({ ...drag, items, still: other }), false);
  // The pieces of another still picture, without the change that makes it.
  const { still: _, ...alone } = drag;
  assert.equal(await pieces.receive({ ...alone, items }), false);
  const patches = [[5, 0, 1, 2, btoa("broken")]];
  const broken = { ...drag.still, patches };
  await assert.rejects(pieces.receive({ ...drag, items, still: broken }));
  assert.deepEqual(shown(), before);
  assert.equal(pieces.tag, "one");
  assert.equal(pieces.still, 0);
});

test("without animation, and when another picture takes over, tokens jump", async () => {
  const move = { tag: "two", items: [[11, 6, 0, 1]] };
  const reduced = await stage([[11, 0, 0, 1]], false);
  await reduced.pieces.receive(move);
  assert.equal(reduced.tv.moving, false);
  assert.equal(reduced.shown()[0], "------AA");

  const { tv, pieces, shown } = await stage([[11, 0, 0, 1]]);
  await pieces.receive(move);
  assert.equal(tv.moving, true);
  pieces.settle();
  assert.equal(tv.moving, false);
  assert.equal(shown()[0], "------AA");
});

test("a changed token brings its own sprite, and a missing one asks for the picture", async () => {
  const { pieces, shown } = await stage([[11, 0, 0, 1]]);
  const items = [[14, 0, 0, 1]];
  assert.equal(await pieces.receive({ tag: "two", items }), false);
  assert.equal(pieces.tag, "one");
  assert.equal(shown()[0], "AA------");
  const fresh = { sheet: btoa("more"), sprites: [[14, 0, 0, 2, 1]] };
  assert.equal(await pieces.receive({ tag: "two", items, fresh }), true);
  assert.equal(pieces.tag, "two");
  assert.equal(shown()[0], "CC------");
  const broken = { sheet: btoa("broken"), sprites: [[15, 0, 0, 2, 1]] };
  await assert.rejects(
    pieces.receive({ tag: "three", items: [[15, 0, 0]], fresh: broken }),
  );
  assert.equal(shown()[0], "CC------");
});
