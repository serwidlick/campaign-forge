import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { characterCards, type TablePresence } from "@/lib/table-presence.js";
import { useCampaignStore } from "@/stores/campaign-store";
import { useTableStore } from "@/stores/table-store";

export type ConnectPresence = (bubbles: TablePresence) => () => void;
export const PresenceContext = createContext<
  ((connect: ConnectPresence) => () => void) | null
>(null);

type CharacterView = "gm" | "player";

function characterScope(view: CharacterView) {
  const { session, hosting, connection, roster, rosterYou, elements } =
    useTableStore.getState();
  const people = session ? roster : hosting?.roster;
  const you = session ? rosterYou : "host";
  if (!you || !people?.some((person) => person.key === you)) return null;

  if (session) {
    if (connection !== "connected" || session.gm !== (view === "gm")) {
      return null;
    }
    // Pairing changes the session identity before the new roster arrives.
    if (
      session.playerId
        ? you !== `player:${session.playerId}`
        : !you.startsWith("guest:")
    ) {
      return null;
    }
  }

  if (view === "player") {
    if (!session) return null;
    return {
      people,
      cards: characterCards(elements, {
        you,
        playerId: session.playerId,
        playerName: session.playerName,
      }),
    };
  }

  const workspace = useCampaignStore.getState();
  if (!workspace.campaign) return null;
  return {
    people,
    cards: characterCards(workspace.elements, { you, gm: true }),
  };
}

/** The mounted reader owns the shortcuts and clears them when that view ends. */
export function useTableCharacterShortcuts<Reader extends HTMLElement>(
  view: CharacterView | null,
  open: (id: string) => void,
) {
  const bind = useContext(PresenceContext);
  const readerRef = useRef<Reader>(null);
  const [shortcutOpens, setShortcutOpens] = useState(0);

  useLayoutEffect(() => {
    if (shortcutOpens > 0) readerRef.current?.focus({ preventScroll: true });
  }, [shortcutOpens]);

  useLayoutEffect(() => {
    if (!bind || !view) return;
    return bind((bubbles) => {
      const update = () => {
        bubbles.setSectionState(
          "characters",
          characterScope(view)?.cards ?? null,
        );
      };
      const stopTable = useTableStore.subscribe((next, previous) => {
        if (
          next.session !== previous.session ||
          next.connection !== previous.connection ||
          next.roster !== previous.roster ||
          next.rosterYou !== previous.rosterYou ||
          next.hosting?.roster !== previous.hosting?.roster ||
          next.elements !== previous.elements
        ) {
          update();
        }
      });
      const stopCampaign =
        view === "gm"
          ? useCampaignStore.subscribe((next, previous) => {
              if (
                next.campaign !== previous.campaign ||
                next.elements !== previous.elements
              ) {
                update();
              }
            })
          : undefined;
      const onOpen = (event: Event) => {
        const detail = (
          event as CustomEvent<{
            section?: unknown;
            id?: unknown;
            key?: unknown;
          }>
        ).detail;
        const { section, id, key } = detail ?? {};
        if (
          section !== "characters" ||
          typeof id !== "string" ||
          typeof key !== "string"
        ) {
          return;
        }
        const scope = characterScope(view);
        if (
          !scope?.people.some((person) => person.key === key) ||
          !scope.cards.get(key)?.some((row) => row.id === id)
        ) {
          return;
        }
        bubbles.closeCard();
        open(id);
        // The card's focused button is gone. Focus the reader after navigation
        // commits, even if this character was already selected.
        setShortcutOpens((count) => count + 1);
      };
      bubbles.addEventListener("table-presence:open-character", onOpen);
      update();
      return () => {
        bubbles.removeEventListener("table-presence:open-character", onOpen);
        stopTable();
        stopCampaign?.();
        bubbles.setSectionState("characters", null);
      };
    });
  }, [bind, view, open]);

  return readerRef;
}
