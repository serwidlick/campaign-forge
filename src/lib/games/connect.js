/**
 * Connect Four: seven columns of six, listed row by row from the top.
 * State is `{ cols, rows, board: (0|1|null)[], last, line }`; a move is
 * `{ col }`: pressing anywhere in a column drops a disc there.
 */

import { el } from "./dom.js";

export function render(root, room, ctx) {
  const state = room.state ?? {};
  const cols = state.cols ?? 7;
  const rows = state.rows ?? 6;
  const board = Array.isArray(state.board)
    ? state.board
    : Array(cols * rows).fill(null);
  const line = new Set(Array.isArray(state.line) ? state.line : []);
  const grid = el("div", {
    class: "grid connect",
    role: "grid",
    style: `--cols: ${cols}`,
  });
  // Each column is one control: the disc lands where gravity takes it.
  const full = (col) => board[col] != null;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const cell = row * cols + col;
      const who = board[cell];
      const playable = ctx.canPlay && !full(col);
      const disc = el(
        "button",
        {
          type: "button",
          class:
            "cell disc" +
            (who == null ? " empty" : "") +
            (state.last === cell ? " last" : "") +
            (line.has(cell) ? " win" : "") +
            (playable ? " playable" : ""),
          disabled: !playable,
          "aria-label":
            who == null
              ? `Column ${col + 1}` + (full(col) ? ", full" : "")
              : `${ctx.names[who] ?? "Disc"} in column ${col + 1}`,
          style: who == null ? null : `--disc: ${ctx.colour(who)}`,
          onclick: () => ctx.move({ col }),
        },
        who == null ? "" : el("span", { class: "dot" }),
      );
      grid.appendChild(disc);
    }
  }
  root.appendChild(grid);
}
