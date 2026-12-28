/**
 * The pause button's logic, without any DOM: what to show, and the one
 * command it sends.
 *
 * A pause is sent once and never again by itself. A press that lands late
 * would confuse the table and point at whoever has just reconnected, so
 * when no pause shows up within three seconds the player is told to say it
 * out loud instead. Nothing here tells the presser's screen apart from
 * anyone else's once the table is paused.
 */

import { holdReturns, tableStirred } from "../presence/idle.js";

/** How long to wait for the pause to show before saying "say it out loud". */
export const WAIT_FOR_PAUSE = 3000;
/** How long "The GM resumed the game" stays up. */
const SHOW_RESUMED = 12_000;

export class PauseControl {
  #send;
  #changed;
  #epoch = 0;
  #waiting = 0;
  #clearResumed = 0;

  /** The host's latest `safety` frame; null while it has sent none, which
   *  an older host never does, and nothing may be sent to it. */
  frame = null;
  online = false;
  /** null, "confirm", "offline", "unsure", "off", "paused" or "list". */
  panel = null;
  resumed = false;

  constructor({ send, changed = () => {} }) {
    this.#send = send;
    this.#changed = changed;
  }

  get paused() {
    return !!this.frame?.pause;
  }

  receive(change) {
    if (typeof change?.epoch === "number") this.#epoch = change.epoch;
    const next = change?.safety;
    if (!next) return;
    const before = this.frame?.pause?.id ?? null;
    const now = next.pause?.id ?? null;
    this.frame = next;
    if (now && now !== before) {
      this.#stopWaiting();
      this.#setResumed(false);
      this.panel = "paused";
      tableStirred();
    } else if (!now && before) {
      if (this.panel === "paused") this.panel = null;
      this.#setResumed(true);
    }
    if (!next.pauseEnabled && this.panel === "confirm") this.panel = "off";
    this.#update();
  }

  connected(online) {
    if (this.online === online) return;
    this.online = online;
    if (!online && this.panel === "confirm") this.panel = "offline";
    this.#update();
  }

  /** The Pause button, or the strip's button while paused. */
  press() {
    if (!this.frame || this.#waiting) return;
    if (this.paused) this.panel = "paused";
    else if (!this.frame.pauseEnabled) this.panel = "off";
    else this.panel = this.online ? "confirm" : "offline";
    this.#update();
  }

  /** **Pause for everyone**: the only thing here that sends anything. */
  confirm() {
    if (this.panel !== "confirm") return;
    this.panel = null;
    const attempt = setTimeout(() => this.#give("unsure"), WAIT_FOR_PAUSE);
    this.#waiting = attempt;
    // The dialog is gone before the command leaves: there is nothing on
    // this screen to tell it from the others.
    this.#update();
    let sent;
    try {
      sent = this.#send({ t: "safetyPause", epoch: this.#epoch });
    } catch {
      sent = undefined;
    }
    if (sent === false) {
      this.#give("offline");
      return;
    }
    const failed = () => {
      if (this.#waiting === attempt) this.#give("unsure");
    };
    // The app can't always say whether a failed send left the device.
    Promise.resolve(sent).then((ok) => ok === false && failed(), failed);
  }

  /** **Cancel**, **Keep reading**, Close, Escape and Back. */
  dismiss() {
    this.panel = null;
    this.#update();
  }

  showList() {
    if (!this.frame) return;
    this.panel = "list";
    this.#update();
  }

  dispose() {
    this.#stopWaiting();
    clearTimeout(this.#clearResumed);
    holdReturns(false);
    this.frame = null;
    this.panel = null;
    this.resumed = false;
    this.online = false;
  }

  #give(panel) {
    this.#stopWaiting();
    if (!this.paused) this.panel = panel;
    this.#update();
  }

  #stopWaiting() {
    clearTimeout(this.#waiting);
    this.#waiting = 0;
  }

  #setResumed(on) {
    clearTimeout(this.#clearResumed);
    this.resumed = on;
    if (!on) return;
    this.#clearResumed = setTimeout(() => {
      this.resumed = false;
      this.#update();
    }, SHOW_RESUMED);
  }

  #update() {
    // A phone picked up to press this must not turn active first.
    holdReturns(this.panel === "confirm" || this.#waiting !== 0);
    this.#changed();
  }
}
