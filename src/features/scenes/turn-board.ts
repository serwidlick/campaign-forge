import theme from "../../../src-tauri/src/table/share/scene/board-style.json";
import type { TurnBoard } from "./editor-layers";

const { gap, maxSize, row, heading } = theme;
const rgb = (color: number[]) => "rgb(" + color.join(",") + ")";
export const boardStyle = {
  ...theme,
  accent: rgb(theme.accent),
  surface: rgb(theme.surface),
  ink: rgb(theme.ink),
  muted: rgb(theme.muted),
  paper: rgb(theme.paper),
};

// Mirror board.rs. Compare normalized sizes so the grid never depends on
// which row is active or whether the editor font has finished loading.
export function turnGrid(
  { names, cellWidth }: TurnBoard,
  w: number,
  h: number,
) {
  let best = { size: 0, cols: 1, width: 0, height: 0 };
  for (let cols = 1; cols <= names.length; cols++) {
    const width = cols * (cellWidth + gap) - gap;
    const height = heading + Math.ceil(names.length / cols) * (row + gap);
    const size = Math.min(
      maxSize,
      w / (width + 2 * gap),
      h / (height + 2 * gap),
    );
    if (size > best.size) best = { size, cols, width, height };
  }
  return best;
}
