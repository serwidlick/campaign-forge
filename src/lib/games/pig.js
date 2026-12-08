/**
 * Pig: one die, roll or hold. State is `{ target, scores, turnTotal,
 * rolls: number[] (this turn's), bust }`; a move is `{ act: "roll" }` or
 * `{ act: "hold" }`.
 */

import { el } from "./dom.js";

const FACES = ["", "⚀", "⚁", "⚂", "⚃", "⚄", "⚅"];

export function render(root, room, ctx) {
  const state = room.state ?? {};
  const target = state.target ?? 50;
  const scores = Array.isArray(state.scores) ? state.scores : [];
  const rolls = Array.isArray(state.rolls) ? state.rolls : [];
  const turnTotal = state.turnTotal ?? 0;

  root.appendChild(
    el(
      "ol",
      { class: "scoreboard" },
      scores.map((score, seat) => {
        const current = room.phase === "playing" && room.turn === seat;
        return el(
          "li",
          {
            class: "score-row" + (current ? " current" : ""),
            style: `--seat: ${ctx.colour(seat)}`,
          },
          el("span", { class: "swatch" }),
          el("span", { class: "who" }, ctx.names[seat] ?? `Seat ${seat + 1}`),
          el(
            "span",
            { class: "bar", "aria-hidden": "true" },
            el("span", {
              class: "fill",
              style: `width: ${Math.min(100, (score / target) * 100)}%`,
            }),
          ),
          el("span", { class: "points" }, `${score} / ${target}`),
        );
      }),
    ),
  );

  const lastRoll = rolls.length ? rolls[rolls.length - 1] : null;
  const die = el(
    "div",
    {
      class: "die" + (state.bust ? " bust" : "") + (lastRoll ? " rolled" : ""),
      "aria-label": lastRoll ? `Rolled ${lastRoll}` : "No roll yet",
      role: "img",
    },
    lastRoll ? (FACES[lastRoll] ?? String(lastRoll)) : "·",
  );
  const turnLine = state.bust
    ? "Rolled a 1: the turn's points are gone"
    : rolls.length
      ? `This turn: ${rolls.join(" + ")} = ${turnTotal}`
      : room.phase === "playing"
        ? "Nothing rolled yet this turn"
        : "";
  root.appendChild(
    el(
      "div",
      { class: "pig-turn" },
      die,
      el("p", { class: "turn-line" }, turnLine),
      room.phase === "playing"
        ? el(
            "div",
            { class: "actions" },
            el(
              "button",
              {
                type: "button",
                class: "action primary",
                disabled: !ctx.canPlay,
                onclick: () => ctx.move({ act: "roll" }),
              },
              "Roll",
            ),
            el(
              "button",
              {
                type: "button",
                class: "action",
                disabled: !ctx.canPlay || turnTotal === 0,
                onclick: () => ctx.move({ act: "hold" }),
              },
              turnTotal ? `Hold ${turnTotal}` : "Hold",
            ),
          )
        : null,
    ),
  );
}
