/** The key of the conversation everyone at the table shares. */
export const GENERAL: "general";

export interface ChatItem {
  id: string;
  seq?: number;
  from: string;
  mine: boolean;
  text: string;
  at?: number;
  invite?: { room: string; game: string } | null;
  pending?: "sending" | "sent" | "failed";
  clientId?: string;
  error?: string;
}

/** What a card shows for one conversation. */
export interface ChatView {
  cid: string | null;
  general: boolean;
  muted: boolean;
  items: ChatItem[];
  /** Earlier messages are no longer kept. */
  trimmed: boolean;
  status: "sending" | "sent" | "seen" | "failed" | "unsure" | null;
  statusFor: string | null;
  typers: string[];
  unread: number;
  lastSeq: number;
  seenByMe: number;
  generation: number;
}

/** The section state `TableChat` hands over under `"message"`. */
export interface ChatState {
  you: string | null;
  online: boolean;
  synced: boolean;
  rules: unknown;
  /** The table has a conversation for everyone. */
  general: boolean;
  nameOf(key: string): string;
  view(withKey: string): ChatView;
}

export interface TimeLine {
  kind: "time";
  id: string;
  /** On this device's clock. */
  at: number;
}

export function withTimeBreaks(
  items: ChatItem[],
  options?: { offset?: number; gap?: number },
): (ChatItem | TimeLine)[];
