/**
 * Minesweeper for one. State is `{ size, mines, flags, cells: number[],
 * exploded }` where a cell is -1 hidden, -2 flagged, 0..8 an open count
 * and 9 a mine (shown once it is over). A move is `{ act: "reveal", cell }`
 * or `{ act: "flag", cell }`. A press reveals; a long press, a right click
 * or the Flag switch flags.
 */

import { el } from "./dom.js";

const HIDDEN = -1;
const FLAGGED = -2;
const MINE = 9;
const LONG_PRESS_MS = 350;

/** The Flag switch's setting, kept across repaints of the same room. */
const flagging = new WeakMap();

export function render(root, room, ctx) {
  const state = room.state ?? {};
  const size = state.size ?? 9;
  const cells = Array.isArray(state.cells)
    ? state.cells
    : Array(size * size).fill(HIDDEN);
  const mines = state.mines ?? 10;
  const flags = state.flags ?? 0;
  const over = room.phase === "over";
  const mode = flagging.get(root) ?? { flag: false };
  flagging.set(root, mode);

  const counter = el(
    "div",
    { class: "tally" },
    el("span", { class: "score" }, `Mines left: ${Math.max(0, mines - flags)}`),
    ctx.canPlay
      ? el(
          "label",
          { class: "switch" },
          el("input", {
            type: "checkbox",
            checked: mode.flag,
            onchange: (event) => {
              mode.flag = event.target.checked;
              grid.classList.toggle("flagging", mode.flag);
            },
          }),
          "Place flags",
        )
      : null,
  );
  root.appendChild(counter);

  const grid = el("div", {
    class: "grid mines" + (mode.flag ? " flagging" : ""),
    role: "grid",
    style: `--cols: ${size}`,
  });
  cells.forEach((value, cell) => {
    const hidden = value === HIDDEN || value === FLAGGED;
    const playable = ctx.canPlay && hidden;
    let label;
    let text = "";
    if (value === FLAGGED) {
      label = "flagged";
      text = "⚑";
    } else if (value === HIDDEN) {
      label = "hidden";
    } else if (value === MINE) {
      label = "mine";
      text = "✸";
    } else {
      label = value === 0 ? "clear" : `${value} nearby`;
      text = value === 0 ? "" : String(value);
    }
    const button = el(
      "button",
      {
        type: "button",
        class:
          "cell mine-cell" +
          (hidden ? " hidden" : " open") +
          (value === FLAGGED ? " flag" : "") +
          (value === MINE ? " mine" : "") +
          (state.exploded === cell ? " exploded" : "") +
          (value > 0 && value < MINE ? ` n${value}` : "") +
          (playable ? " playable" : ""),
        disabled: !playable,
        "aria-label": `Cell ${cell + 1}, ${label}`,
      },
      text,
    );
    if (playable) {
      let pressTimer = 0;
      let longPressed = false;
      const flag = () => ctx.move({ act: "flag", cell });
      const reveal = () => ctx.move({ act: "reveal", cell });
      button.addEventListener("click", () => {
        if (longPressed) {
          longPressed = false;
          return;
        }
        if (mode.flag || value === FLAGGED) flag();
        else reveal();
      });
      button.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        flag();
      });
      button.addEventListener("pointerdown", (event) => {
        if (event.pointerType === "mouse") return;
        clearTimeout(pressTimer);
        pressTimer = setTimeout(() => {
          longPressed = true;
          flag();
        }, LONG_PRESS_MS);
      });
      const cancel = () => clearTimeout(pressTimer);
      button.addEventListener("pointerup", cancel);
      button.addEventListener("pointerleave", cancel);
      button.addEventListener("pointercancel", cancel);
    }
    grid.appendChild(button);
  });
  root.appendChild(grid);
  if (over)
    root.appendChild(
      el("p", { class: "turn-line" }, "Press Play again for a new field."),
    );
}
