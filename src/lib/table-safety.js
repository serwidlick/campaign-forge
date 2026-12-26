/**
 * Safety tools at the table: the public face of the pause button, the
 * agreed list and Ask the table. The parts live in ./safety/; pages import
 * from here. The host serves these same files to phones
 * (src-tauri/src/table/server.rs), so everything is plain browser
 * JavaScript with no build step.
 *
 *   const safety = new TableSafety({ send });
 *   safety.receive(frame);       // every frame from the table
 *   safety.connected(false);     // the socket dropped (true once back)
 *   const node = mountTableSafety({ parent });
 *   safety.attach(node);         // detach() when the page goes
 *
 * Nothing is shown, and nothing sent, until the host has sent a `safety`
 * frame: an older one would end the connection over a command it doesn't
 * know.
 */

import { PauseControl } from "./safety/pause.js";
import { RoundControl } from "./safety/round.js";

export { mountTableSafety, TableSafetyElement } from "./safety/element.js";
export { WAIT_FOR_PAUSE } from "./safety/pause.js";
export * as safetyWords from "./safety/wording.js";

export class TableSafety {
  #node = null;

  constructor({ send }) {
    const changed = () => this.#node?.paint();
    this.pause = new PauseControl({ send, changed });
    this.round = new RoundControl({ send, changed });
  }

  receive(frame) {
    this.pause.receive(frame);
    this.round.receive(frame);
  }

  connected(online) {
    this.pause.connected(online);
  }

  attach(node) {
    this.#node = node;
    node.setControl(this);
  }

  detach() {
    this.#node?.setControl(null);
    this.#node = null;
  }

  dispose() {
    this.pause.dispose();
    this.round.dispose();
    this.detach();
  }
}

// <table-safety> is registered once per page: reload rather than patch.
if (import.meta.hot) import.meta.hot.decline();
