/** What a host says about itself; older hosts say neither. */
export interface TableRun {
  run?: string | null;
  table?: string | null;
}
export const RETURN_SPREAD_MS: number;
/** Why a device whose seat is gone goes back to its join form. */
export const ENDED: string;
export function afterLostSeat(
  seat: TableRun | null | undefined,
  host: TableRun | null | undefined,
): "removed" | "restarted" | "other" | "unknown";

/** The host's answer to a rejoin: a seat, or why not. */
export interface Rejoined<S> {
  session?: S | null;
  refused?: string | null;
}
export function returnToTable<S>(options: {
  seat: TableRun | null | undefined;
  host: () => Promise<TableRun>;
  rejoin: () => Promise<Rejoined<S>>;
  current: () => boolean;
  wait?: (ms: number) => Promise<unknown>;
  random?: () => number;
}): Promise<
  | { outcome: "seated"; session: S }
  | { outcome: "leave"; why: string }
  | { outcome: "retry" }
  | { outcome: "stale" }
>;
