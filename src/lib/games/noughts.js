/**
 * Noughts and crosses: a 3×3 grid. State is `{ board: (0|1|null)[9],
 * last, line }`; a move is `{ cell }`.
 */

import { el } from "./dom.js";

const MARKS = ["×", "○"];

export function render(root, room, ctx) {
  const state = room.state ?? {};
  const board = Array.isArray(state.board) ? state.board : Array(9).fill(null);
  const line = new Set(Array.isArray(state.line) ? state.line : []);
  const grid = el("div", {
    class: "grid noughts",
    role: "grid",
    style: "--cols: 3",
  });
  board.forEach((who, cell) => {
    const empty = who == null;
    const playable = empty && ctx.canPlay;
    const button = el(
      "button",
      {
        type: "button",
        class:
          "cell" +
          (state.last === cell ? " last" : "") +
          (line.has(cell) ? " win" : "") +
          (playable ? " playable" : ""),
        disabled: !playable,
        "aria-label": empty
          ? `Square ${cell + 1}, empty`
          : `Square ${cell + 1}, ${ctx.names[who] ?? MARKS[who]}`,
        style: empty ? null : `color: ${ctx.colour(who)}`,
        onclick: () => ctx.move({ cell }),
      },
      empty ? "" : (MARKS[who] ?? "?"),
    );
    grid.appendChild(button);
  });
  root.appendChild(grid);
}
