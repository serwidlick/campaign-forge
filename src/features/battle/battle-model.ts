import type { Cell } from "@/features/encounters/encounter-model";
import type { MapGrid, Point } from "@/features/map/map-model";

/**
 * Where tokens stand. A token's place is a grid cell, not a pixel, so the
 * board survives a grid that is nudged or resized on its map. Everything
 * here is in image pixels from the top left, like the rest of the map code.
 */

/** What a drag from the tray carries: the combatant's id. */
export const TOKEN_DRAG_TYPE = "application/x-campaign-forge-token";

export interface Token {
  id: string;
  name: string;
  cell: Cell;
  /** Asset path of the portrait, when the combatant's page has one. */
  portrait: string | null;
  /** Ring colour: which side the token is on. */
  color: string;
  down: boolean;
  /** It is this token's turn. */
  acting: boolean;
  /** The viewer may drag it. */
  movable: boolean;
}

/** The cell under a point. */
export function cellAt(grid: MapGrid, point: Point): Cell {
  return [
    Math.floor((point.x - grid.offsetX) / grid.size),
    Math.floor((point.y - grid.offsetY) / grid.size),
  ];
}

/** Top-left corner of a cell. */
export function cellCorner(grid: MapGrid, [col, row]: Cell): Point {
  return {
    x: grid.offsetX + col * grid.size,
    y: grid.offsetY + row * grid.size,
  };
}

export function cellCenter(grid: MapGrid, cell: Cell): Point {
  const corner = cellCorner(grid, cell);
  return { x: corner.x + grid.size / 2, y: corner.y + grid.size / 2 };
}

/** A token may stand on any cell whose centre is on the image. */
export function cellOnMap(
  grid: MapGrid,
  width: number,
  height: number,
  cell: Cell,
): boolean {
  const { x, y } = cellCenter(grid, cell);
  return x >= 0 && y >= 0 && x <= width && y <= height;
}

/**
 * The closest empty cell to `from` that is on the map, searching outwards
 * ring by ring, so tokens placed one after another do not pile up.
 */
export function freeCellNear(
  grid: MapGrid,
  width: number,
  height: number,
  from: Cell,
  taken: readonly Cell[],
): Cell | null {
  const used = new Set(taken.map(([col, row]) => `${col},${row}`));
  const reach = Math.ceil(Math.max(width, height) / grid.size) + 1;
  for (let ring = 0; ring <= reach; ring++) {
    for (let dy = -ring; dy <= ring; dy++) {
      for (let dx = -ring; dx <= ring; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
        const cell: Cell = [from[0] + dx, from[1] + dy];
        if (used.has(`${cell[0]},${cell[1]}`)) continue;
        if (cellOnMap(grid, width, height, cell)) return cell;
      }
    }
  }
  return null;
}
