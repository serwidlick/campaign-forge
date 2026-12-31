import type {
  GameInfo,
  GameRoom,
  GameRules,
  GamesFrame,
  RosterEntry,
  TableChange,
  TableCommand,
} from "./types";

export const TAG: "table-games";

/** What the controller publishes and the element draws from. */
export interface TableGamesView {
  you: string | null;
  online: boolean;
  enabled: boolean;
  /** A first frame has arrived. */
  ready: boolean;
  rules: GameRules;
  /** The games the GM offers, in the host's order. */
  catalogue: GameInfo[];
  rooms: GameRoom[];
  roster: RosterEntry[];
  /** The room being looked at, or null for the lobby. */
  open: GameRoom | null;
  game: GameInfo | null;
  /** The room this person is seated in and still playing, if any. */
  mine: GameRoom | null;
  busy: boolean;
  error: string | null;
}

/** `<table-games>`: the lobby and boards. */
export class TableGamesElement extends HTMLElement {
  setState(state: TableGamesView): void;
}

export function defineTableGames(): void;
export function mountTableGames(options?: {
  stylesheet?: string;
  parent?: Element;
}): TableGamesElement;

/** Binds the table's games to a page; see games/controller.js. */
export class TableGames {
  constructor(options: {
    send: (
      command: TableCommand,
    ) => boolean | Promise<boolean | void | undefined>;
    now?: () => number;
  });
  attach(element: TableGamesElement | null): void;
  detach(): void;
  /** Invitations on the presence bubbles: the card's action and the Join
   *  button on an invitation received. */
  bindPresence(bubbles: HTMLElement | null): void;
  unbindPresence(): void;
  dispose(): void;
  onChange(fn: (games: TableGames) => void): () => void;
  /** The page should bring the games into view (an invitation taken up). */
  onShow(fn: (games: TableGames) => void): () => void;
  invite(
    to: string,
    room?: string | null,
    reply?: ((text: string) => void) | null,
  ): string | null;
  joinInvite(
    room: string,
    reply?: ((text: string) => void) | null,
    game?: string | null,
  ): string | null;
  /** A fresh room of the same game, with everyone from `room` invited. */
  again(room: string): string | null;
  inviteRoom(): GameRoom | null;
  you: string | null;
  readonly enabled: boolean;
  readonly frame: GamesFrame | null;
  readonly openRoom: string | null;
  readonly attention: { turns: number; open: number };
  readonly busy: boolean;
  receive(frame: TableChange): void;
  connected(on: boolean): void;
  create(game: string): string | null;
  join(room: string): string | null;
  start(room: string): string | null;
  leave(room: string): string | null;
  close(room: string): string | null;
  move(room: string, move: unknown): string | null;
  open(room: string | null): void;
  view(): TableGamesView;
}

export type GameRenderer = (
  root: HTMLElement,
  room: GameRoom,
  ctx: {
    you: string | null;
    seat: number;
    yourTurn: boolean;
    canPlay: boolean;
    /** This seat may send something, its turn or not. */
    canAct: boolean;
    roster: RosterEntry[];
    names: string[];
    colour: (seat: number) => string;
    move: (move: unknown) => void;
  },
) => void;

export function defineRenderer(id: string, render: GameRenderer): void;
export function rendererOf(id: string): GameRenderer | null;

export function playerCount(game: GameInfo | null): string;
export function roomStatus(
  room: GameRoom,
  game: GameInfo | null,
  roster: RosterEntry[],
  you: string | null,
): string;
export function roomActions(
  room: GameRoom,
  game: GameInfo | null,
  you: string | null,
  seatedElsewhere?: boolean,
): {
  join: boolean;
  start: boolean;
  leave: boolean;
  close: boolean;
  invite: boolean;
  watch: boolean;
};
/** What a successful invitation is answered with. */
export const INVITED: "Invited.";
export function canInvite(entry: RosterEntry, room: GameRoom | null): boolean;
export function invitable(
  room: GameRoom | null,
  roster: RosterEntry[],
  you?: string | null,
): RosterEntry[];
export function sortedRooms(rooms: GameRoom[], you: string | null): GameRoom[];
export function yourTurn(room: GameRoom | null, you: string | null): boolean;
