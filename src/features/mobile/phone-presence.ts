import type { ChatState } from "@/lib/presence/conversation.js";
import type { GameRoom, RosterEntry } from "@/lib/types";

export interface PresenceState {
  /** The conversations; null until the chat is there. */
  chat: ChatState | null;
  /** Unread messages by person key, and in all. */
  unread: Readonly<Record<string, number>>;
  total: number;
  /** The room this person can ask others into, and the rules for asking. */
  invites: { room: GameRoom | null; rules?: unknown } | null;
}

const NOTHING: PresenceState = {
  chat: null,
  unread: {},
  total: 0,
  invites: null,
};

/**
 * Stands in for the presence bubbles on a phone, which shows the same people
 * and messages in screens of its own. The chat and the games write to it as
 * they do to `<table-presence>`, and take the same events from it.
 */
export class PhonePresence extends EventTarget {
  /** The conversation on screen: its messages don't buzz. */
  openCardKey: string | null = null;
  roster: readonly RosterEntry[] = [];
  #state = NOTHING;
  #listeners = new Set<() => void>();

  readonly state = () => this.#state;
  readonly subscribe = (onChange: () => void) => {
    this.#listeners.add(onChange);
    return () => void this.#listeners.delete(onChange);
  };

  /** Who is here, for the names the chat puts to messages. */
  seat(roster: readonly RosterEntry[]) {
    this.roster = roster;
  }

  look(key: string | null) {
    this.openCardKey = key;
  }

  /** What a card says: `send`, `typing`, `seen`, `mute`, `retry`, `discard`,
   *  `game-invite` or `game-join`. */
  emit(name: string, detail: Record<string, unknown>) {
    this.dispatchEvent(new CustomEvent("table-presence:" + name, { detail }));
  }

  setSectionState(id: string, value: unknown) {
    if (id === "message")
      this.#set({ chat: (value as ChatState | undefined) ?? null });
    if (id === "game-invites")
      this.#set({
        invites: (value as PresenceState["invites"] | undefined) ?? null,
      });
  }

  setUnread(unread: Record<string, number>, total = 0) {
    this.#set({ unread, total });
  }

  #set(change: Partial<PresenceState>) {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }
}
