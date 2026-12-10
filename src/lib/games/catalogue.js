/**
 * Which renderer draws which game. Every id the host's catalogue knows
 * (src-tauri/src/table/server/games.rs, `CATALOGUE`) has one here; a game
 * from a newer host without one shows its state as plain text.
 *
 * A renderer is `render(root, room, ctx)`: it fills `root` (a <div>) with
 * the board for `room.state`. `ctx` is `{ you, seat, yourTurn, canPlay,
 * roster, names, move(action), colour(seat) }`; `move` sends an action for
 * this seat.
 */

import { render as boxes } from "./boxes.js";
import { render as connect } from "./connect.js";
import { render as mines } from "./mines.js";
import { render as noughts } from "./noughts.js";
import { render as pig } from "./pig.js";
import { render as reversi } from "./reversi.js";

const RENDERERS = new Map([
  ["noughts", noughts],
  ["connect", connect],
  ["reversi", reversi],
  ["boxes", boxes],
  ["pig", pig],
  ["mines", mines],
]);

/** Adds or replaces the renderer for a game id. */
export function defineRenderer(id, render) {
  RENDERERS.set(id, render);
}

export function rendererOf(id) {
  return RENDERERS.get(id) ?? null;
}
