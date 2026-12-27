import { useEffect, useRef } from "react";

import "@/lib/table-poll.css";
import { useTableStore } from "@/stores/table-store";

/** The GM's poll over the player view. The card is the shared component the
 *  phone page uses too (src/lib/table-poll.js); the store feeds it. */
export function PlayerPoll() {
  const poll = useTableStore((s) => s.poll);
  const host = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!poll || !host.current) return;
    poll.attach(host.current);
    return () => poll.detach();
  }, [poll]);
  return <div ref={host} />;
}
