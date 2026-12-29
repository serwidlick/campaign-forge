/**
 * Battleships: an 8×8 sea each and a fleet the other side cannot see.
 * State is `{ size, fleet: number[], ready: [bool, bool], seas: [sea, sea],
 * last: { seat, cell } | null }` where a sea is `{ cells: number[], sunk:
 * number[], ships: number[][] | null }`: a cell is 0 not fired at, 1 a
 * miss, 2 a hit and 3 part of a sunk ship; `sunk` indexes `fleet`; `ships`
 * is there only in the sea of whoever is looking, and in both once it is
 * over. Before the battle a move is `{ act: "shuffle" }` or
 * `{ act: "ready" }`; in it, `{ cell }` fires at the other sea.
 */

import { el } from "./dom.js";

const MISS = 1;
const HIT = 2;
const SUNK = 3;

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** A square as players call it: "C4" is the third column, fourth row. */
export function squareName(cell, size) {
  return `${LETTERS[cell % size] ?? "?"}${Math.floor(cell / size) + 1}`;
}

/** Whose sea it is, in words: "Your sea", "Bo's sea". */
function owner(name) {
  return name === "You" ? "Your sea" : `${name}'s sea`;
}

function seaOf(state, index) {
  const size = state.size ?? 8;
  const sea = state.seas?.[index] ?? {};
  return {
    size,
    cells: Array.isArray(sea.cells) ? sea.cells : Array(size * size).fill(0),
    sunk: new Set(Array.isArray(sea.sunk) ? sea.sunk : []),
    ships: new Set(Array.isArray(sea.ships) ? sea.ships.flat() : []),
  };
}

/** One sea with its title and the tally of its fleet. `fire` makes the
 *  squares not yet fired at into targets; `own` says it is the sea of
 *  whoever is looking. */
function drawSea(
  state,
  index,
  title,
  { fire = null, small = false, own = false } = {},
) {
  const sea = seaOf(state, index);
  // Without the ships (someone else's sea, mid-game) a square not fired
  // at may hold one: it is not known to be open water.
  const known = Array.isArray(state.seas?.[index]?.ships);
  const last = state.last?.seat === index ? state.last.cell : null;
  const grid = el("div", {
    class: "grid sea-grid",
    role: "grid",
    "aria-label": title,
    style: `--cols: ${sea.size}`,
  });
  sea.cells.forEach((value, cell) => {
    const ship = sea.ships.has(cell);
    const playable = fire !== null && value === 0;
    let label = !known
      ? "not fired at"
      : ship
        ? own
          ? "your ship"
          : "ship"
        : "open water";
    let text = "";
    if (value === MISS) {
      label = "miss";
      text = "•";
    } else if (value === HIT) {
      label = "hit";
      text = "✕";
    } else if (value === SUNK) {
      label = "sunk";
      text = "✕";
    }
    grid.appendChild(
      el(
        "button",
        {
          type: "button",
          class:
            "cell sea-cell" +
            (ship ? " ship" : "") +
            (value === MISS ? " miss" : "") +
            (value === HIT ? " hit" : "") +
            (value === SUNK ? " sunk" : "") +
            (last === cell ? " last" : "") +
            (playable ? " playable" : ""),
          disabled: !playable,
          "aria-label": `${squareName(cell, sea.size)}, ${label}`,
          onclick: playable ? () => fire(cell) : null,
        },
        text,
      ),
    );
  });
  const fleet = Array.isArray(state.fleet) ? state.fleet : [];
  const afloat = fleet.length - sea.sunk.size;
  const hulls = el(
    "div",
    {
      class: "hulls",
      role: "img",
      "aria-label": `${afloat} of ${fleet.length} ships afloat`,
    },
    fleet.map((length, ship) =>
      el(
        "span",
        { class: "hull" + (sea.sunk.has(ship) ? " sunk" : "") },
        Array.from({ length }, () => el("i")),
      ),
    ),
  );
  return el(
    "div",
    { class: "sea" + (small ? " small" : "") },
    el("span", { class: "sea-title" }, title),
    grid,
    hulls,
  );
}

/** What the last shot did, in words, or nothing before the first. */
function lastShot(state, names) {
  const last = state.last;
  if (!last) return null;
  const sea = seaOf(state, last.seat);
  const value = sea.cells[last.cell];
  const who = names[1 - last.seat] ?? "Someone";
  const shot = `${who} fired at ${squareName(last.cell, sea.size)}`;
  if (value === SUNK) return `${shot} and sank a ship.`;
  return `${shot}: ${value === HIT ? "a hit" : "a miss"}.`;
}

export function render(root, room, ctx) {
  const state = room.state ?? {};
  const ready = Array.isArray(state.ready) ? state.ready : [false, false];
  const over = room.phase === "over";
  const battle = ready[0] && ready[1];
  const seated = ctx.seat === 0 || ctx.seat === 1;
  const names = [ctx.names[0] ?? "Seat 1", ctx.names[1] ?? "Seat 2"];
  const line = (text) => el("p", { class: "turn-line" }, text);

  // Setting up: each side sees only its own sea, and nobody else any.
  if (!battle && !over) {
    if (!seated) {
      root.appendChild(
        line(
          names
            .map((name, seat) =>
              ready[seat] ? `${name}: ready` : `${name}: placing ships`,
            )
            .join(" · "),
        ),
      );
      return;
    }
    const mine = ready[ctx.seat];
    root.appendChild(
      el(
        "div",
        { class: "seas" },
        drawSea(state, ctx.seat, "Your fleet", { own: true }),
      ),
    );
    if (mine) {
      root.appendChild(line(`Waiting for ${names[1 - ctx.seat]} to be ready…`));
      return;
    }
    root.appendChild(
      el(
        "div",
        { class: "actions" },
        el(
          "button",
          {
            type: "button",
            class: "action",
            disabled: !ctx.canAct,
            onclick: () => ctx.move({ act: "shuffle" }),
          },
          "Shuffle",
        ),
        el(
          "button",
          {
            type: "button",
            class: "action primary",
            disabled: !ctx.canAct,
            onclick: () => ctx.move({ act: "ready" }),
          },
          "Ready",
        ),
      ),
    );
    root.appendChild(
      line("Shuffle until you like where your ships lie, then press Ready."),
    );
    return;
  }

  // The battle. A player's target comes first and large, their own sea
  // small beside it; someone watching sees both alike.
  const seas = el("div", { class: "seas" });
  if (seated) {
    const them = 1 - ctx.seat;
    seas.append(
      drawSea(state, them, owner(names[them]), {
        fire: ctx.canPlay ? (cell) => ctx.move({ cell }) : null,
      }),
      drawSea(state, ctx.seat, "Your sea", { small: true, own: true }),
    );
  } else {
    seas.append(
      drawSea(state, 0, owner(names[0])),
      drawSea(state, 1, owner(names[1])),
    );
  }
  root.appendChild(seas);
  const shot = lastShot(state, names);
  if (shot) root.appendChild(line(shot));
  else if (ctx.canPlay)
    root.appendChild(line("Press a square of their sea to fire at it."));
}
