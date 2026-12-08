/**
 * Minigames at the table: the public face of the games lobby and boards.
 * The parts live in ./games/ (one job each); pages import from here.
 *
 *   import { TableGames, mountTableGames } from "./table-games.js";
 *   const games = new TableGames({ send });  // the controller (games/controller.js)
 *   games.receive(frame);                    // every frame from the table
 *   games.connected(false);                  // the socket dropped (true once back)
 *   const el = mountTableGames({ stylesheet: "/table-games.css", parent });
 *   games.attach(el);                        // show it; detach() when the view closes
 *   games.onChange(() => badge(games.attention.turns));
 *
 * Every game the host offers has a renderer in games/catalogue.js; add one
 * with `defineRenderer`. The host serves these same files to phones
 * (src-tauri/src/table/server.rs), so everything here is plain browser
 * JavaScript with no build step.
 */

export { TableGames } from "./games/controller.js";
export {
  TAG,
  TableGames as TableGamesElement,
  defineTableGames,
  mountTableGames,
} from "./games/element.js";
export { defineRenderer, rendererOf } from "./games/catalogue.js";
export {
  playerCount,
  roomActions,
  roomStatus,
  sortedRooms,
  yourTurn,
} from "./games/lobby.js";

// In development, a change to any of these files reloads the page instead
// of patching it in place: <table-games> is registered once per page.
if (import.meta.hot) import.meta.hot.decline();
