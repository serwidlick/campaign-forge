/**
 * **Ask the table**, as a player answers it: the draft and its one answer.
 * Separate from the pause: its own frame field and command.
 *
 * Unlike a pause, an answer may be sent again after a lost connection. It
 * carries a random id made on this device, so the host counts it once
 * without knowing whose it is.
 */

export const MAX_ENTRIES = 5;
export const MAX_TEXT = 200;

export const ROUND_TITLE = "Ask the table";
export const ROUND_LEAD =
  "What should stay out of this game, or stay off-screen? Write up to five things, or send it empty.";
export const ROUND_CLOSED =
  "The GM closed this round before your answer arrived.";

/** What the form promises, for how many players there are. */
export function roundPrivacy(canPause) {
  return canPause <= 1
    ? "You’re the only player here, so the GM will know this is from you."
    : "The app won’t show the GM who wrote each entry. They may recognise your wording, or guess if few people are playing.";
}

/** A version 4 UUID. `crypto.randomUUID` is withheld on plain HTTP. */
export function randomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}

export class RoundControl {
  #send;
  #changed;
  #epoch = 0;
  #submission = null;
  #entries = [];

  /** The open round's id, or null. */
  id = null;
  /** "none", "writing", "sending" or "sent". */
  phase = "none";
  /** Whether the form is up; folded away, the bar offers it again. */
  shown = false;
  error = null;
  draft = [];

  constructor({ send, changed = () => {} }) {
    this.#send = send;
    this.#changed = changed;
  }

  receive(change) {
    if (typeof change?.epoch === "number") this.#epoch = change.epoch;
    let touched = false;
    for (const ack of change?.safetyAcks ?? []) {
      if (ack.submission !== this.#submission || this.phase !== "sending")
        continue;
      this.phase = ack.error ? "writing" : "sent";
      this.error = ack.error ?? null;
      touched = true;
    }
    if (change?.safetyRound) {
      const open = change.safetyRound.open ?? null;
      if (open !== this.id) {
        const lost = !open && this.phase === "sending";
        this.id = open;
        this.phase = open ? "writing" : "none";
        this.shown = !!open;
        this.error = lost ? ROUND_CLOSED : null;
        this.#submission = open ? randomId() : null;
        this.#entries = [];
        this.draft = Array(MAX_ENTRIES).fill("");
      } else if (open && this.phase === "sending") {
        // The first frame of a new socket: the answer may have been lost.
        this.#transmit();
      }
      touched = true;
    }
    if (touched) this.#changed();
  }

  /** **Send**, even with nothing written. */
  submit() {
    if (this.phase !== "writing" || !this.id) return;
    this.#entries = this.draft
      .map((text) => text.trim())
      .filter((text) => text !== "");
    this.phase = "sending";
    this.error = null;
    this.#transmit();
    this.#changed();
  }

  show(on) {
    this.shown = on && this.phase !== "none";
    if (!on) this.error = null;
    this.#changed();
  }

  dispose() {
    this.id = null;
    this.phase = "none";
    this.shown = false;
    this.draft = [];
    this.#entries = [];
    this.#submission = null;
  }

  #transmit() {
    try {
      const sent = this.#send({
        t: "safetyAnswer",
        epoch: this.#epoch,
        round: this.id,
        submission: this.#submission,
        entries: this.#entries,
      });
      // Not sent: the next connection's first frame sends it again.
      Promise.resolve(sent).catch(() => {});
    } catch {
      /* the same */
    }
  }
}
