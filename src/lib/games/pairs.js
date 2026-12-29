/**
 * Pairs: twenty cards, ten pictures twice. State is `{ cols, rows, cards:
 * (number | null)[], owner: (seat | null)[], up: number[], scores }`: a
 * card's picture is there only while it is face up or taken; `up` are the
 * cards face up and not taken (one mid-turn, or the two that did not match
 * last turn, which stay until the next card is turned). A move is
 * `{ cell }`.
 */

import { el } from "./dom.js";

const PICTURES = [
  ["⚔️", "swords"],
  ["🛡️", "shield"],
  ["🗝️", "key"],
  ["🐉", "dragon"],
  ["🧪", "potion"],
  ["📜", "scroll"],
  ["👑", "crown"],
  ["🕯️", "candle"],
  ["🏹", "bow"],
  ["💎", "gem"],
];

export function render(root, room, ctx) {
  const state = room.state ?? {};
  const cols = state.cols ?? 5;
  const rows = state.rows ?? 4;
  const cards = Array.isArray(state.cards)
    ? state.cards
    : Array(cols * rows).fill(null);
  const owner = Array.isArray(state.owner) ? state.owner : [];
  const up = Array.isArray(state.up) ? state.up : [];
  const scores = Array.isArray(state.scores) ? state.scores : [];
  const missed = up.length === 2;

  root.appendChild(
    el(
      "div",
      { class: "tally" },
      scores.map((score, seat) =>
        el(
          "span",
          {
            class:
              "score" +
              (room.phase === "playing" && room.turn === seat
                ? " current"
                : ""),
            style: `--seat: ${ctx.colour(seat)}`,
          },
          el("span", { class: "swatch" }),
          `${ctx.names[seat] ?? `Seat ${seat + 1}`}: ${score}`,
        ),
      ),
    ),
  );

  const grid = el("div", {
    class: "grid pairs",
    role: "grid",
    style: `--cols: ${cols}`,
  });
  cards.forEach((face, cell) => {
    const taken = owner[cell] != null;
    const shown = face != null;
    // A card turned this turn cannot be turned again; last turn's two can.
    const playable = ctx.canPlay && !taken && (missed || !up.includes(cell));
    const [picture, word] = PICTURES[face] ?? ["?", "a card"];
    const where = `Card ${cell + 1}`;
    grid.appendChild(
      el(
        "button",
        {
          type: "button",
          class:
            "cell card" +
            (shown ? " up" : " down") +
            (taken ? " taken" : "") +
            (shown && !taken && missed ? " missed" : "") +
            (playable ? " playable" : ""),
          disabled: !playable,
          "aria-label": taken
            ? `${where}, ${word}, taken by ${ctx.names[owner[cell]] ?? "someone"}`
            : shown
              ? `${where}, ${word}`
              : `${where}, face down`,
          style: taken ? `--seat: ${ctx.colour(owner[cell])}` : null,
          onclick: () => ctx.move({ cell }),
        },
        shown ? picture : "",
      ),
    );
  });
  root.appendChild(grid);
  if (room.phase === "playing")
    root.appendChild(
      el(
        "p",
        { class: "turn-line" },
        missed
          ? "No match. These two turn back with the next card."
          : up.length === 1
            ? "One card up: find its twin."
            : "Turn two cards. A pair is kept and earns another go.",
      ),
    );
}
