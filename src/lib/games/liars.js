/**
 * Liar's Dice: a cup of dice each that only its owner sees. State is
 * `{ sides, counts: number[], dice: (number[] | null)[], bid, reveal }`:
 * `dice[seat]` is there only for whoever is looking (and for all once it
 * is over), `counts` says how many are under every cup, `bid` is the
 * standing `{ count, face, seat }` or null, and `reveal` is what the last
 * call showed: `{ dice: number[][], bid, caller, actual, loser }`. A move
 * is `{ act: "bid", count, face }` or `{ act: "call" }`.
 */

import { el } from "./dom.js";

const FACES = ["", "⚀", "⚁", "⚂", "⚃", "⚄", "⚅"];

/** The bid being put together, kept across repaints of the same board. */
const picking = new WeakMap();

/** Whether `{ count, face }` may follow `bid` with `total` dice in play. */
export function raises(pick, bid, total, sides = 6) {
  if (!pick) return false;
  const { count, face } = pick;
  if (!(count >= 1 && count <= total && face >= 1 && face <= sides)) {
    return false;
  }
  if (!bid) return true;
  return count > bid.count || (count === bid.count && face > bid.face);
}

/** The smallest bid that may follow `bid`, or null when only a call can. */
export function lowestRaise(bid, total, sides = 6) {
  const pick = !bid
    ? { count: 1, face: 1 }
    : bid.face < sides
      ? { count: bid.count, face: bid.face + 1 }
      : { count: bid.count + 1, face: 1 };
  return raises(pick, bid, total, sides) ? pick : null;
}

function bidText(bid) {
  return `${bid.count} × ${FACES[bid.face] ?? bid.face}`;
}

/** "your" or "Bo's". */
function whose(name) {
  return name === "You" ? "your" : `${name}'s`;
}

function die(face, extra = "") {
  return el(
    "span",
    { class: "cup-die" + extra, role: "img", "aria-label": String(face) },
    FACES[face] ?? String(face),
  );
}

export function render(root, room, ctx) {
  const state = room.state ?? {};
  const sides = state.sides ?? 6;
  const counts = Array.isArray(state.counts) ? state.counts : [];
  const dice = Array.isArray(state.dice) ? state.dice : [];
  const bid = state.bid ?? null;
  const reveal = state.reveal ?? null;
  const total = counts.reduce((sum, n) => sum + n, 0);
  const playing = room.phase === "playing";
  const name = (seat) => ctx.names[seat] ?? `Seat ${seat + 1}`;

  // What the last call showed, until the next one.
  if (reveal) {
    const shown = Array.isArray(reveal.dice) ? reveal.dice : [];
    const were = reveal.actual === 1 ? "was" : "were";
    const loser = name(reveal.loser);
    root.appendChild(
      el(
        "div",
        { class: "reveal" },
        el(
          "p",
          { class: "turn-line" },
          `${name(reveal.caller)} called ${whose(name(reveal.bid.seat))} bid of ${bidText(reveal.bid)}. ` +
            `There ${were} ${reveal.actual}: ${loser === "You" ? "you" : loser} lost a die.`,
        ),
        el(
          "div",
          { class: "reveal-cups" },
          shown.map((cup, seat) =>
            cup.length
              ? el(
                  "span",
                  { class: "reveal-cup" },
                  el("span", { class: "who" }, name(seat)),
                  cup.map((face) =>
                    die(face, face === reveal.bid.face ? " match" : ""),
                  ),
                )
              : null,
          ),
        ),
      ),
    );
  }

  // Every cup: yours open, the others only counted.
  root.appendChild(
    el(
      "ol",
      { class: "scoreboard" },
      counts.map((count, seat) => {
        const current = playing && room.turn === seat;
        const open = Array.isArray(dice[seat]) ? dice[seat] : null;
        return el(
          "li",
          {
            class:
              "score-row cup" +
              (current ? " current" : "") +
              (count === 0 ? " out" : ""),
            style: `--seat: ${ctx.colour(seat)}`,
          },
          el("span", { class: "swatch" }),
          el("span", { class: "who" }, name(seat)),
          count === 0
            ? el("span", { class: "points" }, "out")
            : el(
                "span",
                {
                  class: "cup-dice",
                  role: open ? null : "img",
                  "aria-label": open ? null : `${count} dice, hidden`,
                },
                open
                  ? open.map((face) => die(face))
                  : Array.from({ length: count }, () =>
                      el("i", { class: "cup-die hidden" }),
                    ),
              ),
        );
      }),
    ),
  );

  if (!playing) return;

  root.appendChild(
    el(
      "p",
      { class: "bid-line" },
      bid
        ? `${name(bid.seat)} bid ${bidText(bid)}`
        : `No bid yet: ${total} dice on the table`,
    ),
  );

  // Bidding, for someone still in the game.
  if (!(ctx.seat >= 0)) return;
  if (!counts[ctx.seat]) {
    root.appendChild(
      el(
        "p",
        { class: "turn-line" },
        "You are out. Watch the rest, or go back and play something else.",
      ),
    );
    return;
  }
  const lowest = lowestRaise(bid, total, sides);
  // A pick lasts for one round: every call takes a die off the table, so
  // a new total means a new round, which starts from the lowest bid.
  const kept = picking.get(root);
  let pick = kept?.total === total ? kept.pick : null;
  if (!raises(pick, bid, total, sides)) pick = lowest;
  picking.set(root, { pick, total });
  const choose = (next) => {
    picking.set(root, { pick: next, total });
    root.replaceChildren();
    render(root, room, ctx);
  };
  const step = (by) => {
    const next = { count: pick.count + by, face: pick.face };
    return el(
      "button",
      {
        type: "button",
        class: "action step",
        disabled: !ctx.canPlay || !raises(next, bid, total, sides),
        "aria-label": by > 0 ? "One more die" : "One die fewer",
        onclick: () => choose(next),
      },
      by > 0 ? "+" : "−",
    );
  };
  root.appendChild(
    el(
      "div",
      { class: "bidding" },
      pick
        ? [
            el(
              "div",
              { class: "bid-count" },
              step(-1),
              el("span", { class: "count", "aria-live": "polite" }, pick.count),
              step(1),
            ),
            el(
              "div",
              { class: "bid-faces", role: "group", "aria-label": "Face" },
              Array.from({ length: sides }, (_, index) => {
                const face = index + 1;
                const next = { count: pick.count, face };
                return el(
                  "button",
                  {
                    type: "button",
                    class:
                      "action face" + (pick.face === face ? " pressed" : ""),
                    "aria-pressed": pick.face === face ? "true" : "false",
                    "aria-label": `${face}s`,
                    disabled: !ctx.canPlay || !raises(next, bid, total, sides),
                    onclick: () => choose(next),
                  },
                  FACES[face] ?? String(face),
                );
              }),
            ),
          ]
        : null,
      el(
        "div",
        { class: "actions" },
        pick
          ? el(
              "button",
              {
                type: "button",
                class: "action primary",
                disabled: !ctx.canPlay,
                onclick: () => ctx.move({ act: "bid", ...pick }),
              },
              `Bid ${bidText(pick)}`,
            )
          : null,
        el(
          "button",
          {
            type: "button",
            class: "action",
            disabled: !ctx.canPlay || !bid,
            onclick: () => ctx.move({ act: "call" }),
          },
          "Call liar",
        ),
      ),
    ),
  );
}
