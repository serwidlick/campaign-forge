/**
 * Dots and boxes on a grid of `size` boxes a side, drawn as SVG. State is
 * `{ size, edges: (seat|null)[], boxes: (seat|null)[], scores, last }`.
 * Edges are numbered as the host does: horizontal first, `row * size +
 * col` for row in 0..=size, then vertical, `size * (size + 1) + row *
 * (size + 1) + col` for col in 0..=size. A move is `{ edge }`.
 */

import { el, svg } from "./dom.js";

/** Pixels per box in the SVG's own units. */
const STEP = 60;
const DOT = 5;
const PAD = 12;
/** How wide the press target of an edge is. */
const HIT = 18;

export function render(root, room, ctx) {
  const state = room.state ?? {};
  const size = state.size ?? 4;
  const horizontal = (size + 1) * size;
  const edges = Array.isArray(state.edges)
    ? state.edges
    : Array(2 * horizontal).fill(null);
  const boxes = Array.isArray(state.boxes)
    ? state.boxes
    : Array(size * size).fill(null);
  const scores = Array.isArray(state.scores) ? state.scores : [];

  root.appendChild(
    el(
      "div",
      { class: "tally" },
      scores.map((count, seat) =>
        el(
          "span",
          {
            class:
              "score" +
              (room.turn === seat && room.phase === "playing"
                ? " current"
                : ""),
            style: `--seat: ${ctx.colour(seat)}`,
          },
          el("span", { class: "swatch" }),
          `${ctx.names[seat] ?? `Seat ${seat + 1}`}: ${count}`,
        ),
      ),
    ),
  );

  const span = size * STEP + PAD * 2;
  const picture = svg("svg", {
    class: "boxes",
    viewBox: `0 0 ${span} ${span}`,
    role: "img",
    "aria-label": "Dots and boxes board",
  });
  const at = (n) => PAD + n * STEP;

  // Claimed boxes first, under everything.
  boxes.forEach((who, index) => {
    if (who == null) return;
    const row = Math.floor(index / size);
    const col = index % size;
    picture.appendChild(
      svg("rect", {
        class: "box",
        x: at(col) + 3,
        y: at(row) + 3,
        width: STEP - 6,
        height: STEP - 6,
        rx: 6,
        fill: ctx.colour(who),
        "fill-opacity": 0.35,
      }),
    );
  });

  // Edges: drawn ones in their owner's colour, open ones as press targets.
  const line = (edge, x1, y1, x2, y2) => {
    const who = edges[edge];
    if (who != null) {
      picture.appendChild(
        svg("line", {
          class: "edge drawn" + (state.last === edge ? " last" : ""),
          x1,
          y1,
          x2,
          y2,
          stroke: ctx.colour(who),
          "stroke-width": 6,
          "stroke-linecap": "round",
        }),
      );
      return;
    }
    const open = svg("line", {
      class: "edge open" + (ctx.canPlay ? " playable" : ""),
      x1,
      y1,
      x2,
      y2,
      "stroke-width": HIT,
      "stroke-linecap": "round",
      tabindex: ctx.canPlay ? 0 : null,
      role: ctx.canPlay ? "button" : null,
      "aria-label": ctx.canPlay ? `Draw side ${edge + 1}` : null,
    });
    if (ctx.canPlay) {
      open.addEventListener("click", () => ctx.move({ edge }));
      open.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          ctx.move({ edge });
        }
      });
    }
    picture.appendChild(open);
  };
  for (let row = 0; row <= size; row++) {
    for (let col = 0; col < size; col++) {
      line(row * size + col, at(col), at(row), at(col + 1), at(row));
    }
  }
  for (let row = 0; row < size; row++) {
    for (let col = 0; col <= size; col++) {
      line(
        horizontal + row * (size + 1) + col,
        at(col),
        at(row),
        at(col),
        at(row + 1),
      );
    }
  }

  // Dots on top.
  for (let row = 0; row <= size; row++) {
    for (let col = 0; col <= size; col++) {
      picture.appendChild(
        svg("circle", { class: "dot", cx: at(col), cy: at(row), r: DOT }),
      );
    }
  }
  root.appendChild(picture);
}
