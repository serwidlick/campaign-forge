/**
 * Reversi on an 8×8 board. State is `{ size, board: (0|1|null)[], last,
 * legal: number[], counts: [dark, light], passed }`; a move is `{ cell }`.
 * Legal squares are marked for the player whose move it is.
 */

import { el } from "./dom.js";

export function render(root, room, ctx) {
  const state = room.state ?? {};
  const size = state.size ?? 8;
  const board = Array.isArray(state.board)
    ? state.board
    : Array(size * size).fill(null);
  const legal = new Set(
    ctx.canPlay && Array.isArray(state.legal) ? state.legal : [],
  );
  const counts = Array.isArray(state.counts) ? state.counts : [0, 0];

  const tally = el(
    "div",
    { class: "tally" },
    counts.map((count, seat) =>
      el(
        "span",
        {
          class:
            "score" +
            (room.turn === seat && room.phase === "playing" ? " current" : ""),
          style: `--seat: ${ctx.colour(seat)}`,
        },
        el("span", { class: "swatch" }),
        `${ctx.names[seat] ?? `Seat ${seat + 1}`}: ${count}`,
      ),
    ),
  );
  if (typeof state.passed === "number") {
    tally.appendChild(
      el(
        "span",
        { class: "note" },
        `${ctx.names[state.passed] ?? "They"} had to pass`,
      ),
    );
  }
  root.appendChild(tally);

  const grid = el("div", {
    class: "grid reversi",
    role: "grid",
    style: `--cols: ${size}`,
  });
  board.forEach((who, cell) => {
    const playable = legal.has(cell);
    grid.appendChild(
      el(
        "button",
        {
          type: "button",
          class:
            "cell disc" +
            (who == null ? " empty" : "") +
            (state.last === cell ? " last" : "") +
            (playable ? " playable legal" : ""),
          disabled: !playable,
          "aria-label":
            who == null
              ? `Square ${cell + 1}` + (playable ? ", playable" : "")
              : `Square ${cell + 1}, ${ctx.names[who] ?? "disc"}`,
          style: who == null ? null : `--disc: ${ctx.colour(who)}`,
          onclick: () => ctx.move({ cell }),
        },
        who == null ? "" : el("span", { class: "dot" }),
      ),
    );
  });
  root.appendChild(grid);
}
