/**
 * Roll requests as a player answers them: the public face of the card. The
 * parts live in ./rolls/; pages import from here. The host serves these same
 * files to phones (src-tauri/src/table/server/rolls.rs), so everything is
 * plain browser JavaScript with no build step.
 *
 *   const rolls = new TableRolls({ send });
 *   rolls.receive(frame);       // every frame from the table
 *   rolls.connected(false);     // the socket dropped (true once back)
 *   const node = mountTableRolls({ parent });
 *   rolls.attach(node);         // detach() when the page goes
 *
 * Nothing is shown, and nothing sent, until the host has sent a `rolls`
 * frame: an older one would end the connection over a command it doesn't
 * know.
 */

import { RollControl } from "./rolls/control.js";

export { mountTableRolls, TableRollsElement } from "./rolls/element.js";
export { workings } from "./rolls/wording.js";

export class TableRolls {
  #node = null;

  constructor({ send, buzz }) {
    this.control = new RollControl({
      send,
      buzz,
      changed: () => this.#node?.paint(),
    });
  }

  receive(frame) {
    this.control.receive(frame);
  }

  connected(online) {
    this.control.connected(online);
  }

  attach(node) {
    this.#node = node;
    node.setControl(this.control);
  }

  detach() {
    this.#node?.setControl(null);
    this.#node = null;
  }

  dispose() {
    this.control.dispose();
    this.detach();
  }
}

// <table-rolls> is registered once per page: reload rather than patch.
if (import.meta.hot) import.meta.hot.decline();
