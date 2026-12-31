import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PropsWithChildren,
} from "react";

import { isShared } from "@/features/player/player-model";
import { RollDialog } from "@/features/rolls/RollDialog";
import {
  GM_TOOLS,
  registerGmCardActions,
  type GmEventBase,
  type GmRemoveDetail,
  type GmSetGmDetail,
  type GmShowDetail,
  type GmTools,
} from "@/lib/gm-card-tools.js";
import { inTauri } from "@/lib/platform";
import presenceStylesheet from "@/lib/table-presence.css?url";
import {
  mountTablePresence,
  watchIdle,
  type TablePresence,
} from "@/lib/table-presence.js";
import { errorMessage, table } from "@/lib/tauri";
import { usePhone } from "@/lib/use-phone";
import { useCampaignStore } from "@/stores/campaign-store";
import {
  useRosterOffset,
  useRosterYou,
  useTableChat,
  useTableGames,
  useTableOffline,
  useTableRoster,
  useTableStore,
} from "@/stores/table-store";

import { onlyPlayerApp, playersOf, withGm } from "./players-model";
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
 *
 * For a GM it also puts their tools on each person's card (Show to, Make
 * or Revoke GM, Remove from table: src/lib/gm-card-tools.js) and carries
 * them out when pressed.
 *
 * On a phone a player gets no bubbles: they would cover the page. The
 * table's people and messages have screens there (src/features/mobile/).
 */
export function PresenceBar({ children }: PropsWithChildren) {
  const roster = useTableRoster();
  const offset = useRosterOffset();
  const you = useRosterYou();
  const offline = useTableOffline();
  const chat = useTableChat();
  const games = useTableGames();
  const tools = useGmTools();
  // The person whose card said Ask for a roll.
  const [askFor, setAskFor] = useState<string | null>(null);
  const bubbles = useRef<TablePresence | null>(null);
  const activeReader = useRef<{
    connect: ConnectPresence;
    disconnect?: () => void;
  } | null>(null);
  const atTable = roster.length > 0;
  const gm = useTableStore((s) => s.session?.gm === true);
  const floating = !usePhone() || gm;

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
    if (!floating) return;
    registerGmCardActions();
    const node = mountTablePresence({ stylesheet: presenceStylesheet });
    bubbles.current = node;
    if (activeReader.current) {
      activeReader.current.disconnect = activeReader.current.connect(node);
    }
    const listen = <T,>(name: string, run: (detail: T) => Promise<void>) => {
      const handler = (event: Event) => {
        void run((event as CustomEvent<T>).detail);
      };
      node.addEventListener("table-presence:" + name, handler);
      return () => node.removeEventListener("table-presence:" + name, handler);
    };
    const stops = [
      listen("gm-show", showTo),
      listen("gm-roll", async ({ key }: GmEventBase) => setAskFor(key)),
      listen("gm-set-gm", setGm),
      listen("gm-remove", removeFromTable),
    ];
    return () => {
      for (const stop of stops) stop();
      if (activeReader.current) {
        activeReader.current.disconnect?.();
        activeReader.current.disconnect = undefined;
      }
      node.remove();
      bubbles.current = null;
    };
  }, [floating]);

  useEffect(() => {
    if (!bubbles.current) return;
    bubbles.current.clockOffset = offset;
    bubbles.current.you = you;
    bubbles.current.offline = offline;
    bubbles.current.roster = roster;
  }, [floating, roster, offset, you, offline]);

  useEffect(() => {
    bubbles.current?.setSectionState(GM_TOOLS, tools);
  }, [floating, tools]);

  // Table messages show on the bubbles: their cards, unread counts and
  // typing. The chat itself lives in the store, with the connection.
  useEffect(() => {
    const node = bubbles.current;
    if (!node || !chat) return;
    chat.attach(node);
    return () => chat.detach();
  }, [floating, chat]);

  // Game invitations go through the cards too: an Invite action on a
  // person, and Join on an invitation they sent.
  useEffect(() => {
    const node = bubbles.current;
    if (!node || !games) return;
    games.bindPresence(node);
    return () => games.unbindPresence();
  }, [floating, games]);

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
    <PresenceContext.Provider value={bind}>
      {children}
      {askFor !== null && tools?.rolls && (
        <RollDialog person={askFor} close={() => setAskFor(null)} />
      )}
    </PresenceContext.Provider>
  );
}

/**
 * What this window may do to people at the table, for their cards. The
 * hosting window may do everything; a GM's device at someone else's table
 * only what the host lets it run through `/api/gm/call` (the card leaves
 * out the rest). Anyone else gets null: no tools.
 */
function useGmTools(): GmTools | null {
  const host = useTableStore(
    (s) => inTauri && s.hosting !== null && s.session === null,
  );
  const remote = useTableStore((s) => s.session?.gm === true);
  const rolls = useTableStore((s) => s.hostRolls !== null);
  const campaign = useCampaignStore((s) => s.campaign);
  const selectedId = useCampaignStore((s) => s.selectedId);
  const elements = useCampaignStore((s) => s.elements);
  const open = selectedId ? elements.find((e) => e.id === selectedId) : null;
  const shown = open && isShared(open) ? open : null;
  const elementId = shown?.id ?? null;
  const elementName = shown?.name ?? null;
  return useMemo(() => {
    if (!host && !remote) return null;
    return {
      host,
      remote,
      players: playersOf(campaign).map((p) => ({
        id: p.id,
        gm: p.gm,
        playerApp: onlyPlayerApp(p),
      })),
      element:
        elementId !== null && elementName !== null
          ? { id: elementId, name: elementName }
          : null,
      rolls,
    };
  }, [host, remote, campaign, elementId, elementName, rolls]);
}

async function showTo(detail: GmShowDetail) {
  if (!detail.element) {
    detail.reply("Open a shared element to show it.");
    return;
  }
  try {
    const store = useTableStore.getState();
    await store.showTo(detail.element, detail.everyone ? null : detail.key);
    // A host from before per-person spotlights ignores `to` and shows
    // everyone: say what actually happened.
    const to = useTableStore.getState().hosting?.spotlightTo ?? null;
    detail.reply(
      !detail.everyone && to === detail.key
        ? `Offered to ${detail.name}.`
        : "Offered to everyone at the table.",
    );
  } catch (err) {
    detail.reply(errorMessage(err));
  }
}

async function setGm(detail: GmSetGmDetail) {
  // The campaign as it is now: the save replaces the whole player list.
  const campaign = useCampaignStore.getState();
  const registry = playersOf(campaign.campaign);
  const id = detail.playerId;
  if (!id || !registry.some((p) => p.id === id)) {
    detail.reply(`${detail.name} is not a paired player any more.`);
    return;
  }
  const saved = await campaign.updateCampaignSettings({
    players: withGm(registry, id, detail.gm),
  });
  if (!saved) {
    detail.reply(
      useCampaignStore.getState().error ?? "That could not be saved.",
    );
    return;
  }
  detail.reply(
    detail.gm
      ? `${detail.name} is now a GM.`
      : `${detail.name} is a player again.`,
  );
}

async function removeFromTable(detail: GmRemoveDetail) {
  try {
    // Their card then says they have left, and folds away.
    await useTableStore.getState().removeFromTable(detail.key);
  } catch (err) {
    detail.reply(errorMessage(err));
  }
}
