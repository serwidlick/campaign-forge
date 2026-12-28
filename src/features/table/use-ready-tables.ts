import { useEffect, useState } from "react";

import type { FoundTable } from "@/lib/types";
import { playbackRevision } from "../../../src-tauri/web/playback-revision.js";
import { screenTransport } from "./screen-transport";

const EVERY = 2500;

async function isReady(
  address: string,
  endpoints: string[],
  signal: AbortSignal,
) {
  try {
    const send = screenTransport({ address, endpoints });
    const response = await send("preflight", {}, signal);
    if (!response.ok) return false;
    const host = (await response.json()) as Record<string, unknown>;
    return host.joinable === true && host.playbackRevision === playbackRevision;
  } catch {
    // Not reachable just now. The row still opens the table's own page.
    return false;
  }
}

/** The tables whose GM is connecting a screen right now, by ID. One press on
 *  such a table asks to join it, without the room code. */
export function useReadyTables(tables: FoundTable[]): ReadonlySet<string> {
  const [ready, setReady] = useState<ReadonlySet<string>>(new Set());
  // Discovery returns new objects every time. Start again only when a table
  // comes, goes or moves.
  const known = JSON.stringify(
    tables
      .filter((t) => t.addresses[0])
      .map((t) => [t.id, t.addresses[0], t.endpoints]),
  );
  useEffect(() => {
    const stop = new AbortController();
    const timers = new Map<string, number>();
    const rooms = JSON.parse(known) as [string, string, string[]][];
    // Each on its own, so one that does not answer holds up no other.
    const look = async (id: string, address: string, endpoints: string[]) => {
      const open = await isReady(address, endpoints, stop.signal);
      if (stop.signal.aborted) return;
      setReady((old) => {
        if (old.has(id) === open) return old;
        const next = new Set(old);
        if (open) next.add(id);
        else next.delete(id);
        return next;
      });
      timers.set(
        id,
        window.setTimeout(() => void look(id, address, endpoints), EVERY),
      );
    };
    for (const room of rooms) void look(...room);
    return () => {
      stop.abort();
      for (const timer of timers.values()) window.clearTimeout(timer);
    };
  }, [known]);
  return ready;
}
