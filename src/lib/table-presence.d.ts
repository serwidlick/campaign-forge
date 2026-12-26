import type {
  ElementSummary,
  RosterEntry,
  TableChange,
  TableCommand,
} from "./types";

export const TAG: "table-presence";

/** The floating, draggable "who is at the table" bubbles. */
export class TablePresence extends HTMLElement {
  /** Everyone at the table, host first. Names are only ever set as text. */
  roster: RosterEntry[];
  /** How far this device's clock is ahead of the host's, in ms. */
  clockOffset: number;
  /** The roster key of the person at this device: their bubble is marked
   *  "you" and never folded into "+N". */
  you: string | null;
  /** True while this device cannot reach the host: the host shows as
   *  disconnected, everyone else as last seen. Only changes act. */
  offline: boolean;
  /** Plays an activity (see `defineActivity`) on someone's bubble; `null`
   *  stops it. */
  setActivity(key: string, activity: string | null): void;
  /** Hands a card section its state (`TableChat` does this for messages). */
  setSectionState(id: string, value: unknown): void;
  /** Unread messages by person key (the general conversation under
   *  `"general"`), and in all. */
  setUnread(per: Record<string, number>, total?: number): void;
  /** Conversations this person has muted, by person key or `"general"`:
   *  their bubbles say so. */
  setMuted(keys: string[]): void;
  /** Messages arrived live from `from`: an envelope travels to your bubble
   *  unless their card is open. */
  messageArrived(from: string, count?: number): void;
  /** Opens someone's card, as pressing their bubble does. */
  openCard(key: string): void;
  closeCard(): void;
}

/**
 * Table messages for a page: conversation state, resends, Seen and unread,
 * and the card's events. Lives with the connection; attach it to the
 * bubbles whenever they exist.
 */
export class TableChat {
  constructor(options: {
    /** Hands one command to the table: true/false for went out or not, or
     *  a promise of that, or of the ack for a send. */
    send: (command: TableCommand) => unknown;
    now?: () => number;
  });
  /** This device's person, when the frames do not say ("host" hosting). */
  you: string | null;
  /** Every frame from the table. */
  receive(frame: Partial<TableChange> | null | undefined): void;
  /** The socket dropped (false) or a new one is up (true). */
  connected(on: boolean): void;
  sendMessage(to: string, text: string): string | null;
  /** Mutes (or unmutes) a conversation for this person on all their
   *  devices: `cid` is its id, or the key it is with (`"general"` for the
   *  table's). False when nothing could be sent. */
  mute(cid: string, on: boolean): boolean;
  attach(element: TablePresence | null): void;
  detach(): void;
  dispose(): void;
}

/** Context card sections and actions are given. */
export interface CardContext {
  you: string | null;
  me: RosterEntry | null;
  now: number;
  offset: number;
  state(id: string): unknown;
}

export interface CardApi {
  /** Dispatches `table-presence:<name>` with `detail`, plus `section` and
   *  `reply(text)` (shows the outcome on the card). */
  emit(name: string, detail?: Record<string, unknown>): void;
  state(id: string): unknown;
  announce(text: string): void;
  /** Shows a short line at the foot of the card and announces it. */
  note(text: string): void;
  signal: AbortSignal | null;
}

/** One answer to an action's question. */
export interface CardChoice {
  id: string;
  label: string;
  /** Styled as destructive; Cancel then takes the focus. */
  danger?: boolean;
  /** Fixed when asked, handed to `run`. */
  value?: unknown;
}

/** Indexes the visible character summaries for the person cards. */
export function characterCards(
  elements: readonly ElementSummary[],
  options?: {
    you?: string | null;
    playerId?: string | null;
    playerName?: string | null;
    gm?: boolean;
  },
): Map<string, { id: string; name: string }[]>;

/** Adds or replaces a section of the person card. */
export function defineCardSection<H = unknown>(
  id: string,
  def: {
    order?: number;
    /** Goes in the header panel, beside the actions, and never scrolls. */
    pinned?: boolean;
    when?: (
      entry: RosterEntry & { self?: boolean },
      ctx: CardContext,
    ) => boolean;
    mount: (root: HTMLElement, entry: RosterEntry, api: CardApi) => H;
    update?: (handle: H, entry: RosterEntry, ctx: CardContext) => void;
    unmount?: (handle: H) => void;
  },
): void;

/** Adds or replaces a button in the person card's header. */
export function defineCardAction(
  id: string,
  def: {
    /** Its accessible name and tip. */
    label: string | ((entry: RosterEntry, ctx: CardContext) => string);
    icon?: string | null;
    when?: (
      entry: RosterEntry & { self?: boolean; stale?: boolean },
      ctx: CardContext,
    ) => boolean;
    /** Asks first: it runs only once a choice is pressed (Cancel is always
     *  offered). Null runs at once. */
    confirm?:
      | ((
          entry: RosterEntry,
          ctx: CardContext,
        ) => { text: string; choices: CardChoice[] } | null)
      | null;
    run: (entry: RosterEntry, api: CardApi, choice: CardChoice | null) => void;
  },
): void;

/** Registers `<table-presence>` once; safe to call more than once. */
export function defineTablePresence(): void;

/** Adds the presence bubbles to the page and returns the element; set `.roster` to fill it. */
export function mountTablePresence(options?: {
  /** URL of table-presence.css, loaded into the element's shadow root. */
  stylesheet?: string;
  parent?: HTMLElement;
}): TablePresence;

/** Context for words that depend on time: this clock and its lead on the host's. */
export interface StatusContext {
  now: number;
  offset: number;
}

export interface StatusDefinition {
  /** A short word for the status. */
  label?: string;
  /** A face style from the stylesheet: "idle" or "gone", or your own. */
  face?: string;
  /** The corner badge: a dot or an icon, in a tone ("here", "muted", "off"). */
  badge?: { dot?: boolean; icon?: string; tone?: string } | null;
  /** Words after the person's name, e.g. "away for 7 min". */
  detail?: (entry: RosterEntry, ctx: StatusContext) => string;
  /** The badge's own hover tip, if any. */
  badgeTip?: ((entry: RosterEntry, ctx: StatusContext) => string) | null;
  /** True when `detail` changes with time, so it is refreshed. */
  ticks?: boolean;
}

/** Adds or replaces how a roster state looks and reads. */
export function defineStatus(id: string, def: StatusDefinition): void;
export function statusOf(id: string): Required<StatusDefinition>;

export interface ActivityDefinition {
  /** Added to the person's name while running, e.g. "sending a message". */
  label?: string;
  /** An icon name for the badge, top right. */
  badge?: string | null;
  /** What moves: the face (default) or the whole bubble. */
  target?: "face" | "bubble";
  /** Web Animations keyframes, or a function of where the bubbles are
   *  docked (`inward` points towards the middle of the screen). */
  keyframes:
    | Keyframe[]
    | ((ctx: { side: string; inward: { x: number; y: number } }) => Keyframe[]);
  /** Duration, iterations (Infinity loops until stopped), easing, ... */
  options?: KeyframeAnimationOptions;
  /** A buzz (see `defineHaptic`) when it starts on your own bubble. */
  haptic?: string | null;
}

/** Adds or replaces an activity bubbles can play. */
export function defineActivity(id: string, def: ActivityDefinition): void;
export function activityOf(id: string): ActivityDefinition | null;

/** Adds an icon by name: SVG path data on a 24×24 grid. */
export function defineIcon(name: string, paths: string[]): void;

/** How long without input counts as away: five minutes. */
export const IDLE_AFTER: number;

/** The table paused: every device counts as just used, so nobody's bubble
 *  tells who pressed. */
export function tableStirred(): void;

/** Calls `onChange(true)` after `timeout` without input, `onChange(false)`
 *  a random 10 to 20 seconds after the next input. Returns a function that
 *  stops watching. */
export function watchIdle(options: {
  onChange: (idle: boolean) => void;
  timeout?: number;
  target?: EventTarget;
}): () => void;

/** "just now", "7 min", "2 h 5 min", "3 days". */
export function formatDuration(ms: number): string;

/** Adds or replaces a kind of buzz: a vibration pattern in ms. Built in:
 *  "pick", "snap", "tap", "notice", "warn". */
export function defineHaptic(kind: string, pattern: number | number[]): void;
/** Buzzes for `kind` if it is known and haptics are on. Never throws. */
export function haptic(kind: string): boolean;
/** Replaces how a buzz is made (say, a native bridge); `null` restores the
 *  Vibration API. */
export function setHapticDriver(
  driver: ((kind: string, pattern: number[]) => void) | null,
): void;
export function setHapticsEnabled(on: boolean): void;
