/**
 * What the lobby and boards work out from a games frame: who sits where,
 * whose move it is, what a room is called. Pure, so tested
 * (tests/table-games.test.mjs); the frame is never changed.
 *
 * A frame is `{ rules, catalogue, rooms }` as the host sends it
 * (src-tauri/src/table/server/games.rs). A room is
 * `{ id, game, creator, seats, phase, turn?, outcome?, state?, watching,
 *    seq, updatedAt, out? }`; `seats` are person keys in seat order and
 * `out` the seats a game under way goes on without; `awaits` are the
 * seats it waits for while nobody has the turn.
 */

import { mayMessage } from "../presence/messages.js";

export function roomOf(frame, id) {
  return frame?.rooms?.find((r) => r.id === id) ?? null;
}

export function gameOf(frame, id) {
  return frame?.catalogue?.find((g) => g.id === id) ?? null;
}

/** Where `you` sit in `room`, or -1. */
export function seatIndex(room, you) {
  if (!room || you == null) return -1;
  return room.seats.indexOf(you);
}

/** Whether `you` are out of a game in `room` that goes on without you
 *  (no dice left in Liar's Dice): still listed at your seat, but free to
 *  go and play something else. */
export function isOut(room, you) {
  const seat = seatIndex(room, you);
  return (
    seat >= 0 &&
    room.phase === "playing" &&
    Array.isArray(room.out) &&
    room.out.includes(seat)
  );
}

/** Whether `you` hold a seat in `room` that still counts: it is not
 *  over and you are not out of it. One such room at a time. */
export function holdsSeat(room, you) {
  return (
    room.phase !== "over" && seatIndex(room, you) >= 0 && !isOut(room, you)
  );
}

/** Whether `room` waits for `you` to move. */
export function yourTurn(room, you) {
  if (!room || room.phase !== "playing") return false;
  const seat = seatIndex(room, you);
  if (seat < 0) return false;
  if (typeof room.turn === "number") return seat === room.turn;
  // Nobody has the turn: the host says whom the game waits for (both
  // sides setting up in Battleships).
  return Array.isArray(room.awaits) && room.awaits.includes(seat);
}

/** How many players a game takes, in words: "2 players", "2–4 players",
 *  "1 player". */
export function playerCount(game) {
  if (!game) return "";
  const { min, max } = game;
  if (min === max) return `${min} player${min === 1 ? "" : "s"}`;
  return `${min}–${max} players`;
}

/** A person's shown name from the roster, or a stand-in. */
export function nameOf(roster, key, you = null) {
  if (key == null) return "";
  if (key === you) return "You";
  const entry = roster?.find((e) => e.key === key);
  if (entry?.name) return entry.name;
  if (key === "host") return "GM";
  return "Someone";
}

/** The names at a room's seats, and empty seats as "open". */
export function seatNames(room, game, roster, you) {
  const names = room.seats.map((key) => nameOf(roster, key, you));
  const open = Math.max(0, (game?.max ?? room.seats.length) - names.length);
  return { names, open };
}

/**
 * One line that says where a room stands, for its card in the lobby and the
 * board's heading. `you` is this device's person; names come from `roster`.
 */
export function roomStatus(room, game, roster, you) {
  const seated = room.seats.length;
  const min = game?.min ?? seated;
  const max = game?.max ?? seated;
  switch (room.phase) {
    case "waiting": {
      if (seated < min) {
        const need = min - seated;
        return `Waiting for ${need} more player${need === 1 ? "" : "s"}`;
      }
      if (seated < max) return `Ready: ${seated} of ${max} seated`;
      return "Ready to start";
    }
    case "playing": {
      if (typeof room.turn !== "number") {
        const awaited = Array.isArray(room.awaits) ? room.awaits : [];
        if (awaited.length === 0) return "Playing";
        if (awaited.some((seat) => room.seats[seat] === you)) {
          return "Waiting for you";
        }
        const names = awaited.map((seat) =>
          nameOf(roster, room.seats[seat], you),
        );
        return `Waiting for ${names.join(" and ")}`;
      }
      const key = room.seats[room.turn];
      if (key === you) return "Your move";
      return `${nameOf(roster, key, you)} to move`;
    }
    case "over":
      return outcomeText(room, roster, you);
    default:
      return "";
  }
}

/** How a finished room ended, in words. */
export function outcomeText(room, roster, you) {
  const outcome = room.outcome;
  if (!outcome) return "Over";
  switch (outcome.kind) {
    case "win": {
      const key = room.seats[outcome.seat];
      if (key === you) return "You won";
      if (room.seats.length === 1) return `${nameOf(roster, key, you)} won`;
      return `${nameOf(roster, key, you)} won`;
    }
    case "draw":
      return "A draw";
    case "lost":
      return room.seats[0] === you
        ? "You lost"
        : `${nameOf(roster, room.seats[0], you)} lost`;
    case "abandoned":
      return outcome.by === you
        ? "You left"
        : `${nameOf(roster, outcome.by, you)} left`;
    default:
      return "Over";
  }
}

/**
 * What this person may do with a room: the buttons its card shows.
 * `seatedElsewhere` is true when they are in another room still going.
 */
export function roomActions(room, game, you, seatedElsewhere = false) {
  const seat = seatIndex(room, you);
  const seated = seat >= 0;
  const creator = room.creator === you;
  const max = game?.max ?? room.seats.length;
  const min = game?.min ?? room.seats.length;
  return {
    /** Take a seat in a waiting room. */
    join:
      room.phase === "waiting" &&
      !seated &&
      !seatedElsewhere &&
      you != null &&
      room.seats.length < max,
    /** Begin before every seat is taken (the opener's choice). */
    start:
      room.phase === "waiting" &&
      creator &&
      room.seats.length >= min &&
      room.seats.length < max,
    /** Stand up: from a waiting room freely (the opener leaving hands the
     *  room to whoever has been in it longest; the last one out closes
     *  it), from a game under way by abandoning it. Someone already out
     *  of the game has nothing to give up: they just go back. */
    leave: seated && room.phase !== "over" && !isOut(room, you),
    /** Clear a finished room: anyone seated in it (the GM can close any
     *  room at any time, from the host panel). */
    close: room.phase === "over" && seated,
    /** Ask people to it: seated in a waiting room with a seat to spare. */
    invite: room.phase === "waiting" && seated && room.seats.length < max,
    /** Look at it without playing. */
    watch: true,
  };
}

/** What the host's ack to an invitation is shown as (controller.js). */
export const INVITED = "Invited.";

/** Whether `entry` (a roster entry) can be asked to `room`. The GM runs
 *  the table and does not play; a GM's device shows the GM view.
 *
 *  An invitation is a table message, so `chat` (`{ me, rules }`: your
 *  roster entry and the message rules this device was told) leaves out
 *  anyone you may not message: everyone while chat is off for you. The
 *  host refuses those invitations; this keeps them from being offered.
 *  Without `chat` nothing is known to be in the way. */
export function canInvite(entry, room, chat = null) {
  if (!entry || !room || !Array.isArray(room.seats)) return false;
  if (entry.self || entry.stale) return false;
  if (entry.role === "host" || entry.role === "gm") return false;
  if (chat && !mayMessage(chat.me, entry, chat.rules)) return false;
  return !room.seats.includes(entry.key);
}

/** Everyone at the table who can be asked to `room`, in roster order:
 *  players and guests not in it yet whom you may message (`chat`, as for
 *  `canInvite`), never you or the GM. Empty unless the room is waiting
 *  for players. */
export function invitable(room, roster, you = null, chat = null) {
  if (!room || room.phase !== "waiting") return [];
  return (roster ?? []).filter(
    (entry) => entry.key !== you && canInvite(entry, room, chat),
  );
}

/** Rooms in the order the lobby lists them: yours, then those waiting for
 *  players, then those being played, then finished ones; newest first
 *  within a group. */
export function sortedRooms(rooms, you) {
  const rank = (room) => {
    if (holdsSeat(room, you)) return 0;
    if (room.phase === "waiting") return 1;
    if (room.phase === "playing") return 2;
    return 3;
  };
  return [...rooms].sort(
    (a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt,
  );
}
