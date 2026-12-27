/**
 * The GM's poll, as a player answers it: a card at the foot of the page
 * with the question, its answers and the votes so far. The phone page and
 * the app use this one file.
 *
 *   const poll = new TablePoll({ send });  // hands a command to the table
 *   poll.receive(frame);                   // every frame, from the first
 *   poll.connected(false);                 // the socket dropped (true once back)
 *   poll.attach(document.body);            // show it here; detach() to stop
 *
 * It lives with the connection, so a poll that arrives before the page is
 * ready is not lost. The card is ordinary page DOM (table-poll.css), so a
 * TV remote's arrows can reach its buttons. Text only goes in as text.
 */

import { haptic } from "./presence/haptics.js";

/** How long a tap shows as chosen before the table has confirmed it. */
const CONFIRM_FOR = 4000;

export const letterOf = (index) => String.fromCharCode(65 + index);

/** Each answer's share of the votes, and whether it won a closed poll (a
 *  tie has several winners). */
export function tally(poll) {
  const most = Math.max(...poll.options.map((o) => o.votes));
  return poll.options.map(({ text, votes }) => ({
    text,
    votes,
    percent: poll.voted ? Math.round((100 * votes) / poll.voted) : 0,
    won: !poll.open && votes > 0 && votes === most,
  }));
}

export function turnout({ open, voted, voters }) {
  if (open) return `${voted} of ${voters} voted`;
  return `Voting closed · ${voted} ${voted === 1 ? "vote" : "votes"}`;
}

function part(tag, name, text = "") {
  const node = document.createElement(tag);
  node.className = name;
  node.textContent = text;
  return node;
}

function button(name, text, onclick) {
  const node = part("button", name, text);
  node.type = "button";
  node.addEventListener("click", onclick);
  return node;
}

export class TablePoll {
  #send;
  #poll = null;
  #epoch = 0;
  #online = true;
  /** The option tapped and not yet confirmed. */
  #pending = null;
  #timer = 0;
  #failed = false;
  /** Folded to one line, or put away once closed. Both are for one poll. */
  #folded = false;
  #dismissed = null;
  #parent = null;
  #card = null;
  /** The poll the card was built for, and the parts that change. */
  #drawn = null;
  #parts = null;

  constructor({ send }) {
    this.#send = send;
  }

  get poll() {
    return this.#poll;
  }

  receive(frame) {
    if (frame.epoch !== undefined) this.#epoch = frame.epoch;
    if (!frame.poll) return;
    const before = this.#poll;
    this.#poll = frame.poll.current ?? null;
    this.#settle();
    this.#failed = false;
    if (this.#poll && this.#poll.id !== before?.id) {
      this.#folded = false;
      if (this.#poll.open && this.#poll.canVote) haptic("notice");
    }
    this.#paint();
  }

  connected(on) {
    if (on === this.#online) return;
    this.#online = on;
    if (!on) this.#settle();
    this.#paint();
  }

  attach(parent) {
    this.detach();
    this.#parent = parent;
    this.#paint();
  }

  detach() {
    this.#card?.remove();
    this.#card = this.#drawn = this.#parts = this.#parent = null;
  }

  dispose() {
    this.#settle();
    this.detach();
    this.#poll = null;
  }

  vote(option) {
    const poll = this.#poll;
    if (!poll?.open || !poll.canVote || !this.#online) return;
    if (option === (this.#pending ?? poll.mine)) return;
    this.#settle();
    this.#failed = false;
    this.#pending = option;
    haptic("tap");
    const lost = () => {
      if (this.#poll?.id !== poll.id || this.#pending !== option) return;
      this.#settle();
      this.#failed = true;
      this.#paint();
    };
    this.#timer = setTimeout(lost, CONFIRM_FOR);
    this.#paint();
    Promise.resolve(
      this.#send({ t: "pollVote", epoch: this.#epoch, poll: poll.id, option }),
    ).then((sent) => {
      if (sent === false) lost();
    }, lost);
  }

  #settle() {
    clearTimeout(this.#timer);
    this.#pending = null;
  }

  #paint() {
    const poll = this.#poll;
    if (!this.#parent || !poll || poll.id === this.#dismissed) {
      this.#card?.remove();
      this.#card = this.#drawn = this.#parts = null;
      return;
    }
    if (this.#drawn !== poll.id) this.#build(poll);
    const { fold, close, answers, status } = this.#parts;
    const mine = this.#pending ?? poll.mine ?? null;
    this.#card.classList.toggle("folded", this.#folded);
    fold.textContent = this.#folded ? "Open" : "Hide";
    fold.setAttribute("aria-expanded", String(!this.#folded));
    fold.hidden = !poll.open;
    close.hidden = poll.open;
    tally(poll).forEach(({ votes, percent, won }, index) => {
      const { node, bar, count } = answers[index];
      node.setAttribute("aria-pressed", String(index === mine));
      // Not `disabled`: that would drop focus from the answer just chosen.
      node.setAttribute(
        "aria-disabled",
        String(!poll.open || !poll.canVote || !this.#online),
      );
      node.classList.toggle("won", won);
      bar.style.width = percent + "%";
      count.textContent = String(votes);
    });
    status.textContent = !this.#online
      ? "Reconnecting to the table…"
      : this.#failed
        ? "Your vote did not get through. Try again."
        : poll.open && poll.canVote && mine === null
          ? `Tap an answer · ${turnout(poll)}`
          : poll.open && poll.canVote
            ? `You can still change your vote · ${turnout(poll)}`
            : turnout(poll);
  }

  #build(poll) {
    this.#card?.remove();
    const card = part("section", "table-poll");
    card.setAttribute("aria-label", "Poll");
    const head = part("div", "head");
    const question = part("h2", "question", poll.question);
    question.dir = "auto";
    const fold = button("plain", "", () => {
      this.#folded = !this.#folded;
      this.#paint();
    });
    const close = button("plain", "Close", () => {
      this.#dismissed = poll.id;
      this.#paint();
    });
    head.append(question, fold, close);
    const list = part("div", "answers");
    const answers = poll.options.map((option, index) => {
      const node = button("answer", "", () => this.vote(index));
      const bar = part("span", "bar");
      const label = part("span", "label", option.text);
      label.dir = "auto";
      const count = part("span", "count");
      node.append(bar, part("span", "letter", letterOf(index)), label, count);
      list.append(node);
      return { node, bar, count };
    });
    const status = part("p", "note");
    status.setAttribute("role", "status");
    card.append(head, list, status);
    this.#card = card;
    this.#drawn = poll.id;
    this.#parts = { fold, close, answers, status };
    this.#parent.append(card);
  }
}
