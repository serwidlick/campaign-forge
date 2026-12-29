/**
 * What a seated device does when the host no longer knows its seat (a 401).
 * Shared by the app and the phone page (served by the host), so both draw
 * the line between "the GM took you off the table" and "the host was
 * restarted" in the same place.
 *
 * The host says two things about itself: `run` is new each time hosting
 * starts, and `table` stays the same for one host and one campaign. See
 * `src-tauri/src/table/proof.rs`.
 */

/** A full table comes back over this long rather than all at once. */
export const RETURN_SPREAD_MS = 2000;

export const ENDED = "Your table session has ended. Join the table again.";
const OTHER_TABLE =
  "The GM is hosting a different table now. Join it to sit down there.";
const REFUSED = "You couldn’t be seated again automatically: ";

/**
 * `seat` is what the host said when this device sat down, `host` what it
 * says now.
 * - "removed": the same run, so the seat was taken away.
 * - "restarted": the same table, started again.
 * - "other": another campaign or another host.
 * - "unknown": a host too old to say.
 */
export function afterLostSeat(seat, host) {
  if (!seat?.run || !seat.table || !host?.run || !host.table) return "unknown";
  if (seat.run === host.run) return "removed";
  return seat.table === host.table ? "restarted" : "other";
}

/**
 * Sits this device back down after a restart, once, or says why not.
 *
 * - `seat`: `{ run, table }` from when it sat down.
 * - `host()`: resolves to what the host says about itself now, and throws
 *   when it cannot be reached.
 * - `rejoin()`: asks for the seat back. Resolves to `{ session }` or
 *   `{ refused: why }`, and throws when the host cannot be reached.
 * - `current()`: false once the person has left or joined elsewhere.
 *
 * Resolves to `{ outcome }`:
 * - "seated", with the new `session`
 * - "leave", with the `why` for the join form
 * - "retry": the host went away again, so go on trying to reconnect
 * - "stale": no longer this device's table, so do nothing
 */
export async function returnToTable({
  seat,
  host,
  rejoin,
  current,
  wait = (ms) => new Promise((done) => globalThis.setTimeout(done, ms)),
  random = Math.random,
}) {
  let now;
  try {
    now = await host();
  } catch {
    return { outcome: current() ? "retry" : "stale" };
  }
  if (!current()) return { outcome: "stale" };
  const verdict = afterLostSeat(seat, now);
  if (verdict !== "restarted")
    return { outcome: "leave", why: verdict === "other" ? OTHER_TABLE : ENDED };
  await wait(random() * RETURN_SPREAD_MS);
  if (!current()) return { outcome: "stale" };
  let back;
  try {
    back = await rejoin();
  } catch {
    return { outcome: current() ? "retry" : "stale" };
  }
  if (!current()) return { outcome: "stale" };
  return back.session
    ? { outcome: "seated", session: back.session }
    : { outcome: "leave", why: REFUSED + back.refused };
}
