/**
 * Which renderer draws which game. Every id the host's catalogue knows
 * (src-tauri/src/table/server/games.rs, `CATALOGUE`) has one here; a game
 * from a newer host without one shows its state as plain text, to look at
 * but not to play (`canDraw`).
 *
 * A renderer is `render(root, room, ctx)`: it fills `root` (a <div>) with
 * the board for `room.state`. `ctx` is `{ you, seat, yourTurn, canPlay,
 * canAct, roster, names, move(action), colour(seat) }`; `move` sends an
 * action for this seat. `canPlay` is true on this seat's turn; `canAct`
 * whenever this seat may send anything, for a game with moves outside
 * turns (setting up in Battleships).
 */

import { render as battleships } from "./battleships.js";
import { render as boxes } from "./boxes.js";
import { render as connect } from "./connect.js";
import { render as liars } from "./liars.js";
import { render as mines } from "./mines.js";
import { render as noughts } from "./noughts.js";
import { render as pairs } from "./pairs.js";
import { render as pig } from "./pig.js";
import { render as reversi } from "./reversi.js";

const RENDERERS = new Map([
  ["noughts", noughts],
  ["connect", connect],
  ["reversi", reversi],
  ["battleships", battleships],
  ["boxes", boxes],
  ["pairs", pairs],
  ["pig", pig],
  ["liars", liars],
  ["mines", mines],
]);

/** Adds or replaces the renderer for a game id. */
export function defineRenderer(id, render) {
  RENDERERS.set(id, render);
}

export function rendererOf(id) {
  return RENDERERS.get(id) ?? null;
}

/** Whether this copy has a board for a game. Without one nobody is offered
 *  a seat in it: they could make no move, only give up, which ends the game
 *  for everyone. */
export function canDraw(id) {
  return RENDERERS.has(id);
}

/** What is said in place of a seat. The app is updated; a page in a browser
 *  that was open before its host was updated only needs loading again. */
export const NO_BOARD =
  "This game needs a newer version. Update the app, or reload the page in a browser.";
