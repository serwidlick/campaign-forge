import { useCallback, useEffect, useRef, type PropsWithChildren } from "react";

import presenceStylesheet from "@/lib/table-presence.css?url";
import {
  mountTablePresence,
  watchIdle,
  type TablePresence,
} from "@/lib/table-presence.js";
import { table } from "@/lib/tauri";
import {
  useRosterOffset,
  useRosterYou,
  useTableChat,
  useTableOffline,
  useTableRoster,
} from "@/stores/table-store";

import {
  PresenceContext,
  type ConnectPresence,
} from "./table-character-shortcuts";

/**
 * Mounts the self-contained `<table-presence>` bubbles (src/lib/presence/)
 * once for the whole window and keeps them in step with the table: the
 * roster, the host's clock, which bubble is the person at this window,
 * whether the table can be reached, and whether that person has gone idle
 * (which the table then shows everyone as away). Rendered at the app
 * root, so the bubbles float over every screen and survive navigation.
 */
export function PresenceBar({ children }: PropsWithChildren) {
  const roster = useTableRoster();
  const offset = useRosterOffset();
  const you = useRosterYou();
  const offline = useTableOffline();
  const chat = useTableChat();
  const bubbles = useRef<TablePresence | null>(null);
  const activeReader = useRef<{
    connect: ConnectPresence;
    disconnect?: () => void;
  } | null>(null);
  const atTable = roster.length > 0;

  // An active reader can register before the presence element has mounted.
  const bind = useCallback((connect: ConnectPresence) => {
    activeReader.current?.disconnect?.();
    const reader = {
      connect,
      disconnect: bubbles.current ? connect(bubbles.current) : undefined,
    };
    activeReader.current = reader;
    return () => {
      if (activeReader.current === reader) {
        reader.disconnect?.();
        activeReader.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const node = mountTablePresence({ stylesheet: presenceStylesheet });
    bubbles.current = node;
    if (activeReader.current) {
      activeReader.current.disconnect = activeReader.current.connect(node);
    }
    return () => {
      if (activeReader.current) {
        activeReader.current.disconnect?.();
        activeReader.current.disconnect = undefined;
      }
      node.remove();
      bubbles.current = null;
    };
  }, []);

  useEffect(() => {
    if (!bubbles.current) return;
    bubbles.current.clockOffset = offset;
    bubbles.current.you = you;
    bubbles.current.offline = offline;
    bubbles.current.roster = roster;
  }, [roster, offset, you, offline]);

  // Table messages show on the bubbles: their cards, unread counts and
  // typing. The chat itself lives in the store, with the connection.
  useEffect(() => {
    const node = bubbles.current;
    if (!node || !chat) return;
    chat.attach(node);
    return () => chat.detach();
  }, [chat]);

  // While at a table, tell it when this window goes idle and comes back.
  // A failed report is not worth an error: the next change tries again.
  useEffect(() => {
    if (!atTable) return;
    const stop = watchIdle({
      onChange: (away) => void table.reportPresence(away).catch(() => {}),
    });
    return () => {
      stop();
      void table.reportPresence(false).catch(() => {});
    };
  }, [atTable]);

  return (
    <PresenceContext.Provider value={bind}>{children}</PresenceContext.Provider>
  );
}
