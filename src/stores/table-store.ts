import { applyDelta, livePlayerName, pairedPlayers } from "@/lib/table-live.js";
import { create } from "zustand";

import { ownsCharacter } from "@/features/player/player-model";
import {
  discardPlayerEditors,
  flushPlayerEditors,
} from "@/features/player/player-saves";
import { inTauri, isMobile } from "@/lib/platform";
import { ReadMarks } from "@/lib/read-marks.js";
import type { SharedStash } from "@/lib/stash-types";
import { TheoryBoard } from "@/lib/theories/board.js";
import { TableGames } from "@/lib/table-games.js";
import {
  TableChat,
  haptic,
  setHapticsEnabled,
  tableStirred,
} from "@/lib/table-presence.js";
import { TableRolls } from "@/lib/table-rolls.js";
import { ENDED, returnToTable } from "@/lib/table-return.js";
import { TableSafety } from "@/lib/table-safety.js";
import { TurnAlerts } from "@/lib/turn-alert.js";
import {
  errorMessage,
  notifyFilesChanged,
  rolls as rollsApi,
  safety as safetyApi,
  setRemoteGm,
  table,
} from "@/lib/tauri";
import type {
  ChatAck,
  ElementSummary,
  FoundTable,
  GoneTable,
  HostSafety,
  HostStatus,
  RollRequest,
  RosterEntry,
  SharedPlugin,
  TableChange,
  TableCommand,
  TableSession,
} from "@/lib/types";
import { flushCampaignSaves, useCampaignStore } from "@/stores/campaign-store";
import { leaveCaptures, useCaptureStore } from "@/stores/capture-store";

type Connection = "connected" | "reconnecting";

interface TableState {
  // ---- GM side ----
  /** The table this machine hosts, or, as a GM at someone's table, theirs. */
  hosting: HostStatus | null;
  hostBusy: boolean;
  remindBeforeHosting: boolean;
  setBackupReminder: (enabled: boolean) => void;
  /** The open campaign's table that went down while hosting, until the GM
   *  resumes it or says no. */
  gone: GoneTable | null;
  /** This computer's own choice: stay awake while it hosts. */
  keepAwake: boolean;
  setKeepAwake: (on: boolean) => Promise<void>;

  // ---- Player side ----
  found: FoundTable[];
  /** The table the join card is open for, picked there or from the rooms
   *  list at the foot of the welcome screen. */
  pickedRoom: FoundTable | null;
  session: TableSession | null;
  /** Counts the people this device has been: the player view starts afresh
   *  with each, so nobody inherits an open page or a draft. */
  seat: number;
  /** Where and as whom this device last sat, when it lost its seat without
   *  leaving: fills in the join form. */
  lostSeat: { address: string; name: string } | null;
  /** Shared elements as last received from the GM. */
  elements: ElementSummary[];
  /** The GM's change counter we are caught up to. */
  version: number;
  connection: Connection;
  joining: boolean;
  /** Why the player is back on the welcome screen, e.g. the GM ended the table. */
  notice: string | null;
  /** What the GM is showing everyone; `seq` distinguishes repeats. */
  spotlight: { id: string; seq: number } | null;
  /** Who is at the joined table, as its host last said. */
  roster: RosterEntry[];
  /** How far this clock is ahead of the joined host's, for "away for". */
  rosterOffset: number;
  /** Which roster entry is this device's person, as the joined host said. */
  rosterYou: string | null;
  /** Table messages for this window: the joined table's, or the hosting
   *  GM's own. Lives with the connection, so nothing is missed before the
   *  bubbles mount; PresenceBar attaches it to them. */
  chat: TableChat | null;
  /** The joined table's minigames: the GM's switches, the rooms and this
   *  seat's commands. Lives with the connection, like the chat, so the
   *  games screen can be opened and closed without losing a board. */
  games: TableGames | null;
  /** Whether the joined table's GM has the games on, and how many of this
   *  person's games wait for their move: for the Games button. Kept here so
   *  React re-renders when the controller changes. */
  gamesEnabled: boolean;
  gamesTurns: number;
  /** Grows when the games should come into view (an invitation taken up
   *  from someone's card). */
  gamesShow: number;
  /** The joined table's safety tools as a player has them: the pause, the
   *  agreed list and Ask the table. */
  safety: TableSafety | null;
  /** "You're up" and "you're next" at the joined table; null otherwise. */
  turns: TurnAlerts | null;
  /** The same for a GM's window, hosting or joined: whether the table is
   *  paused, and rounds. Never who paused it. */
  hostSafety: HostSafety | null;
  /** The joined table's roll requests, as a player answers them. */
  rolls: TableRolls | null;
  /** Every open request, in a GM's window. Null when there is no table or
   *  its host is older than roll requests. */
  hostRolls: RollRequest[] | null;
  /** The plugins the joined table's GM has switched on for players. */
  plugins: SharedPlugin[];
  /** The joined table's party stash, while the GM has it open to players. */
  stash: SharedStash | null;
  /** Which shared pages this device has opened, while seated at a table.
   *  Fed with the frames in order, so a list is never taken for complete
   *  when it is not, and never for someone else's. */
  readMarks: ReadMarks | null;
  /** The party's theory board, while the joined table's GM has it on. */
  theories: TheoryBoard | null;

  error: string | null;

  /** Re-attach to a hosted or joined table after a reload. */
  restore: () => Promise<void>;
  /** Starts hosting, listed on the network unless `broadcast` is false. */
  startHosting: (
    broadcast?: boolean,
    backup?: "save" | "skip",
  ) => Promise<void>;
  stopHosting: () => Promise<void>;
  /** Looks for a table the open campaign was hosting when it went down. */
  findGoneTable: () => Promise<void>;
  /** Hosts it again. True once it is up. */
  resumeHosting: () => Promise<boolean>;
  forgetGoneTable: () => Promise<void>;
  refreshHost: () => Promise<void>;
  /** GM: show an element to every player, or clear with null. */
  showToPlayers: (id: string | null) => Promise<void>;
  /** GM: show an element to one person (roster key) or, with null, to
   *  everyone. Throws why it could not, for the caller to say. */
  showTo: (id: string, to: string | null) => Promise<void>;
  /** Hosting GM: take a person (roster key) away from the table. Throws
   *  why it could not. */
  removeFromTable: (key: string) => Promise<void>;

  discover: () => Promise<void>;
  /** Forget earlier results so a new search starts clean. */
  clearFound: () => void;
  stopDiscovery: () => Promise<void>;
  /** Opens the join card for a table (null closes it). */
  pickRoom: (room: FoundTable | null) => void;
  /** Keeps `found` up to date with the tables broadcasting on the network
   *  until the returned function is called. While anyone listens, a search
   *  ending or starting neither stops discovery nor empties the list. */
  listenForRooms: () => () => void;
  join: (
    address: string,
    name: string,
    code?: string,
    endpoints?: string[],
  ) => Promise<boolean>;
  /** GM: pair a connected device with a player (existing id, or new by name). */
  bindDevice: (
    token: string,
    playerId: string | null,
    name: string | null,
  ) => Promise<void>;
  leave: () => Promise<void>;
  /** GM: pause the table, or end the pause `id`. Both throw when the table
   *  can't be told. */
  pauseTable: () => Promise<void>;
  resumeTable: (id: string) => Promise<void>;

  clearError: () => void;
  clearNotice: () => void;
}

const REMINDER_KEY = "cf.remindBeforeHosting";

function loadBackupReminder() {
  try {
    return localStorage.getItem(REMINDER_KEY) === "1";
  } catch {
    return false;
  }
}

const AWAKE_KEY = "cf.keepAwakeWhileHosting";

function loadKeepAwake() {
  try {
    return localStorage.getItem(AWAKE_KEY) !== "0";
  } catch {
    return true;
  }
}

const RETRY_MS = 3000;
/** Error text the Rust client uses when the GM ended the table. */
const CLOSED_ERROR = "TABLE_CLOSED";
const CLOSED_NOTICE = "The GM ended the table.";
const REVOKED_NOTICE =
  "The GM took back this browser's GM standing. Ask them to press Make GM again, then try again.";

/** This seat's identity epoch, for a joined GM's pause and resume. */
let seatEpoch = 0;

/** Bumped to cancel the running sync loop. */
let loopGeneration = 0;

/** How often the rooms list asks what discovery has found. */
const ROOM_POLL_MS = 2000;
/** Screens listening for rooms right now (the welcome screen's list). */
let roomListeners = 0;
let roomPoll: number | undefined;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export const useTableStore = create<TableState>((set, get) => {
  /**
   * A GM's device: route the campaign's commands to the host and load its
   * campaign into the GM screen, as if it had just been opened here.
   */
  async function enterGm() {
    setRemoteGm(true);
    const campaign = useCampaignStore.getState();
    campaign.closeCampaign();
    await campaign.restore();
    await get().refreshHost();
  }

  /** Whether a shared page is a character of the joined player's. */
  function isOwnCharacter(id: string): boolean {
    const { elements, session } = get();
    const page = elements.find((e) => e.id === id);
    return (
      !!page && ownsCharacter(page, session?.playerName, session?.playerId)
    );
  }

  /** A GM's window hears of the pause. A new one counts as input here too,
   *  as on every device, so no bubble tells who pressed. */
  function setHostSafety(next: HostSafety | null) {
    const id = next?.pause?.id;
    if (id && id !== get().hostSafety?.pause?.id) tableStirred();
    set({ hostSafety: next });
  }

  /** A joined GM reads the same from the live socket. */
  function receiveAsGm(next: TableChange) {
    if (next.rolls?.gm) set({ hostRolls: next.rolls.gm });
    const { safety, safetyRound } = next;
    if (!safety && !safetyRound) return;
    const now = get().hostSafety ?? NO_SAFETY;
    setHostSafety({
      pause: safety ? safety.pause : now.pause,
      canPause: safety ? safety.canPause : now.canPause,
      round: safetyRound ? safetyRound.open : now.round,
      review: safetyRound ? (safetyRound.review ?? []) : now.review,
    });
  }

  /** Back to this machine's own files (and no campaign open). */
  function exitGm() {
    setRemoteGm(false);
    useCampaignStore.getState().closeCampaign();
    set({ hosting: null, hostSafety: null, hostRolls: null });
  }

  /** Consume the host's initial snapshot, then process live changes in order. */
  async function runSyncLoop(generation: number) {
    let event = 0;
    let subscribe = true;
    while (generation === loopGeneration) {
      try {
        const next = await table.nextEvent(subscribe);
        subscribe = false;
        if (generation !== loopGeneration) return;
        if (next.closed) {
          await detach(CLOSED_NOTICE);
          return;
        }
        set({ connection: "connected" });
        // A frame came through: the socket is up, and its frames (the first
        // one carries the whole set of conversations) go to the chat, and
        // the games likewise.
        get().chat?.connected(true);
        get().chat?.receive(next);
        get().games?.connected(true);
        get().games?.receive(next);
        if (next.plugins) set({ plugins: next.plugins });
        get().theories?.receive(next);
        // Every socket and change of person starts over, so a reset without
        // a stash means there is none.
        if (next.stash) set({ stash: next.stash.open ? next.stash : null });
        else if (next.delta?.reset) set({ stash: null });
        const session = get().session;
        if (session) {
          const playerId =
            next.playerId === undefined ? session.playerId : next.playerId;
          const playerName = livePlayerName(
            session.playerName,
            session.playerId,
            next,
          );
          const { gm } = next;
          const players = pairedPlayers(
            session.info.players,
            playerId,
            playerName,
            next,
          );
          if (gm !== session.gm && !gm && !inTauri) {
            // The browser's GM page has no player view to fall back to.
            await detach(REVOKED_NOTICE);
            return;
          }
          if (
            playerId !== session.playerId ||
            playerName !== session.playerName ||
            players !== session.info.players ||
            gm !== session.gm
          ) {
            const info = { ...session.info, players };
            set({ session: { ...session, playerId, playerName, gm, info } });
          }
          if (gm !== session.gm) {
            // A phone app's seat is never a GM's; no campaign to load.
            if (gm) {
              if (!isMobile) await enterGm();
            } else {
              exitGm();
            }
            if (generation !== loopGeneration) return;
          }
          // Seated while the host was out of reach: the campaign could not
          // load then, and changes to files mean nothing without it.
          const campaign = useCampaignStore.getState();
          if (gm && !isMobile && !campaign.campaign) {
            campaign.clearError();
            await campaign.restore();
            await get().refreshHost();
            if (generation !== loopGeneration) return;
          }
        }
        if (next.epoch !== undefined) seatEpoch = next.epoch;
        if (next.gm) {
          // A seat that has just become a GM's puts the player's tools away.
          get().safety?.dispose();
          get().rolls?.dispose();
          receiveAsGm(next);
        } else {
          get().safety?.connected(true);
          get().safety?.receive(next);
          get().rolls?.connected(true);
          get().rolls?.receive(next);
        }
        if (next.delta) {
          set({ elements: applyDelta(get().elements, next.delta) });
        }
        // A GM's seat runs the turns and gets no alerts.
        if (next.gm) get().turns?.connected(false);
        else get().turns?.receive(next, get().elements, isOwnCharacter);
        // Every socket and every change of person starts with a reset: the
        // whole list. A GM's seat keeps no marks.
        const seated = get().session;
        if (seated?.gm) get().readMarks?.seat(null, "");
        else if (seated)
          get().readMarks?.seat(seated.playerId, seated.playerName);
        if (next.delta) get().readMarks?.sent(next.delta);
        if (next.delta?.reset) get().readMarks?.list(get().elements);
        // Frames on one socket arrive in order and each new socket starts
        // with the roster, so the latest one always replaces ours.
        if (next.roster) {
          set({
            roster: next.roster,
            rosterOffset:
              next.serverTime === undefined ? 0 : Date.now() - next.serverTime,
            rosterYou: next.you ?? null,
          });
        }
        if (!next.spotlight) set({ spotlight: null });
        if (
          next.spotlightSeq > event ||
          (!next.gm && next.spotlight && next.spotlight !== get().spotlight?.id)
        ) {
          event = next.spotlightSeq;
          if (next.gm) {
            void get().refreshHost();
          } else if (next.spotlight) {
            set({ spotlight: { id: next.spotlight, seq: next.spotlightSeq } });
          }
        }
        set({ version: next.version });
        if (next.gm && next.changes) notifyFilesChanged(next.changes);
      } catch (err) {
        if (generation !== loopGeneration) return;
        if (errorMessage(err) === "TABLE_UNAUTHORIZED") {
          // An old "You're up" must neither stay nor buzz while this waits.
          get().turns?.connected(false);
          const back = await comeBack(generation);
          if (generation !== loopGeneration) return;
          if (back === "seated") {
            // A new host counts from the start.
            event = 0;
            subscribe = true;
            continue;
          }
        }
        if (errorMessage(err) === CLOSED_ERROR) {
          await detach(CLOSED_NOTICE);
          return;
        }
        subscribe = true;
        // Keep sheet and note drafts intact. Maps must be reauthorised by
        // the next reset before any image, label or thumbnail can return.
        set((s) => ({
          connection: "reconnecting",
          elements: s.elements.filter((item) => item.type !== "map"),
          spotlight: null,
        }));
        get().chat?.connected(false);
        get().games?.connected(false);
        get().theories?.connected(false);
        get().safety?.connected(false);
        get().turns?.connected(false);
        get().rolls?.connected(false);
        await sleep(RETRY_MS + Math.random() * 1000);
      }
    }
  }

  /** The host does not know this seat. Sits down again if the host was
   *  restarted, and otherwise leaves (which ends the calling loop). */
  async function comeBack(generation: number): Promise<"seated" | "retry"> {
    const before = get().session;
    const back = await returnToTable({
      seat: before?.info,
      host: () => table.hostInfo(),
      rejoin: () => table.rejoin(Boolean(before?.playerId)),
      current: () => generation === loopGeneration,
    });
    if (back.outcome === "leave") {
      if (before && back.why !== ENDED)
        set({
          lostSeat: { address: before.address, name: before.playerName },
        });
      await detach(back.why);
    }
    if (back.outcome !== "seated") return "retry";
    // The phone app only has the player view, and the host sends it a player's
    // frames even when the player is also a GM. Taken as a change of role,
    // that would throw away what they had typed.
    const session = isMobile ? { ...back.session, gm: false } : back.session;
    if (
      before?.playerId === session.playerId &&
      before.playerName === session.playerName &&
      before.gm === session.gm
    ) {
      reseat(session);
      return "seated";
    }
    // Somebody else now, or the GM changed their role while the host was
    // down. Nothing typed as who they were may go out as who they are.
    discardPlayerEditors();
    if (before?.gm) exitGm();
    await attach(session);
    return "retry";
  }

  /** The same person on a new seat. The open page, its drafts, the chat, the
   *  board and the GM screen all stay: the new socket starts with a whole
   *  snapshot that brings each of them up to date. */
  function reseat(session: TableSession) {
    set({ session });
    if (session.gm && !isMobile) void get().refreshHost();
  }

  /** Leaves the table; with a notice, the welcome screen says why. */
  async function detach(notice: string | null) {
    loopGeneration += 1;
    get().chat?.dispose();
    get().games?.dispose();
    get().theories?.dispose();
    get().safety?.dispose();
    get().turns?.dispose();
    get().rolls?.dispose();
    set({
      chat: null,
      games: null,
      safety: null,
      turns: null,
      rolls: null,
      gamesEnabled: false,
      gamesTurns: 0,
      plugins: [],
      stash: null,
      readMarks: null,
      theories: null,
    });
    if (get().session?.gm) exitGm();
    set({
      session: null,
      elements: [],
      version: 0,
      notice,
      spotlight: null,
      roster: [],
      rosterYou: null,
    });
    try {
      await table.leave();
    } catch {
      /* already gone */
    }
  }

  /** `joinedAs`: the name typed to join; the GM may call the player another. */
  async function attach(
    session: TableSession,
    joinedAs: string = session.playerName,
  ) {
    const generation = ++loopGeneration;
    get().chat?.dispose();
    get().games?.dispose();
    get().theories?.dispose();
    get().safety?.dispose();
    get().turns?.dispose();
    get().rolls?.dispose();
    // Seated as joined, so a pairing in the first frame is seen as one.
    const readMarks = new ReadMarks();
    if (!session.gm)
      readMarks.seat(session.playerId, session.playerName, joinedAs);
    // Message and game commands go out on the joined table's live socket.
    const games = new TableGames({
      send: (command: TableCommand) => table.liveSend(command),
    });
    games.onChange((g) => {
      if (get().games !== g) return;
      const { enabled } = g;
      const { turns } = g.attention;
      if (enabled !== get().gamesEnabled || turns !== get().gamesTurns) {
        set({ gamesEnabled: enabled, gamesTurns: turns });
      }
    });
    games.onShow((g) => {
      if (get().games === g) set({ gamesShow: get().gamesShow + 1 });
    });
    set({
      chat: new TableChat({
        send: (command: TableCommand) => table.liveSend(command),
      }),
      games,
      gamesEnabled: false,
      gamesTurns: 0,
      gamesShow: 0,
      safety: new TableSafety({
        send: (command: TableCommand) => table.liveSend(command),
      }),
      turns: new TurnAlerts({ buzz: haptic, buzzing: setHapticsEnabled }),
      hostSafety: null,
      rolls: new TableRolls({
        send: (command: TableCommand) => table.liveSend(command),
      }),
      hostRolls: null,
      plugins: [],
      stash: null,
      readMarks,
      theories: new TheoryBoard({
        send: (board, edit) => table.theories(board, edit),
      }),
    });
    set({
      session,
      seat: get().seat + 1,
      lostSeat: null,
      elements: [],
      roster: [],
      rosterYou: null,
      version: session.info.version,
      connection: "connected",
      error: null,
    });
    if (session.gm && !isMobile) await enterGm();
    void runSyncLoop(generation);
  }

  // The hosting GM hears roster changes from Rust, between status polls.
  void table.onRoster((roster) => {
    const hosting = get().hosting;
    if (hosting) set({ hosting: { ...hosting, roster } });
  });
  void safetyApi.onChange((safety) => {
    if (!get().session) setHostSafety(safety);
  });
  void rollsApi.onChange((hostRolls) => {
    if (get().hosting && !get().session) set({ hostRolls });
  });

  return {
    chat: null,
    games: null,
    gamesEnabled: false,
    gamesTurns: 0,
    gamesShow: 0,
    safety: null,
    turns: null,
    hostSafety: null,
    rolls: null,
    hostRolls: null,
    plugins: [],
    stash: null,
    readMarks: null,
    theories: null,
    hosting: null,
    hostBusy: false,
    remindBeforeHosting: loadBackupReminder(),
    setBackupReminder(enabled) {
      set({ remindBeforeHosting: enabled });
      try {
        localStorage.setItem(REMINDER_KEY, enabled ? "1" : "0");
      } catch {
        // Keep the preference for this session if local storage is unavailable.
      }
    },
    keepAwake: loadKeepAwake(),
    async setKeepAwake(on) {
      set({ keepAwake: on });
      try {
        localStorage.setItem(AWAKE_KEY, on ? "1" : "0");
      } catch {
        // Keep the choice for this session if local storage is unavailable.
      }
      if (!get().hosting || get().session) return;
      try {
        set({ hosting: await table.setKeepAwake(on) });
      } catch (err) {
        set({ error: errorMessage(err) });
      }
    },
    found: [],
    gone: null,
    pickedRoom: null,
    session: null,
    seat: 0,
    lostSeat: null,
    elements: [],
    version: 0,
    connection: "connected",
    joining: false,
    notice: null,
    spotlight: null,
    roster: [],
    rosterOffset: 0,
    rosterYou: null,
    error: null,

    async restore() {
      try {
        const [hosting, session] = await Promise.all([
          table.hostStatus(),
          table.session(),
        ]);
        set({ hosting });
        if (hosting?.safety && !session) setHostSafety(hosting.safety);
        if (hosting?.rolls && !session) set({ hostRolls: hosting.rolls });
        if (session && !get().session) await attach(session);
      } catch {
        /* not running inside Tauri */
      }
    },

    async startHosting(broadcast = true, backup) {
      const { session, hosting, hostBusy, remindBeforeHosting } = get();
      const { campaign, busy, backingUp, backUp } = useCampaignStore.getState();
      if (session || hosting || hostBusy || !campaign || busy || backingUp)
        return;
      // "Continue & host" opens the Table panel. When reminders are on,
      // wait there for an explicit choice before opening the LAN table.
      if (remindBeforeHosting && !backup) return;
      set({ hostBusy: true, error: null });
      try {
        if (backup === "save" && !(await backUp())) return;
        const hosting = await table.startHosting(broadcast, get().keepAwake);
        set({ hosting, hostRolls: hosting.rolls ?? null, gone: null });
        setHostSafety(hosting.safety ?? null);
      } catch (err) {
        set({ error: errorMessage(err) });
      } finally {
        set({ hostBusy: false });
      }
    },

    async findGoneTable() {
      const { session, hosting } = get();
      const campaign = useCampaignStore.getState().campaign?.id;
      let gone: GoneTable | null = null;
      if (inTauri && !isMobile && !session && !hosting && campaign) {
        try {
          gone = await table.goneTable();
        } catch {
          /* nothing to offer */
        }
      }
      if (campaign === useCampaignStore.getState().campaign?.id)
        set({ gone: get().hosting ? null : gone });
    },

    async resumeHosting() {
      const { gone, session, hosting, hostBusy } = get();
      if (!gone || session || hosting || hostBusy) return false;
      set({ hostBusy: true, error: null });
      try {
        // No backup reminder: this table is already under way, and players
        // are waiting for it.
        const hosting = await table.resumeHosting(get().keepAwake);
        set({ hosting, hostRolls: hosting.rolls ?? null, gone: null });
        setHostSafety(hosting.safety ?? null);
        return true;
      } catch (err) {
        set({ error: errorMessage(err) });
        return false;
      } finally {
        set({ hostBusy: false });
      }
    },

    async forgetGoneTable() {
      try {
        await table.forgetGoneTable();
        set({ gone: null });
      } catch (err) {
        set({ error: errorMessage(err) });
      }
    },

    async stopHosting() {
      if (!get().hosting || get().session?.gm) return;
      set({ hostBusy: true });
      try {
        await table.stopHosting();
        set({ hosting: null, hostSafety: null, hostRolls: null });
      } catch (err) {
        set({ error: errorMessage(err) });
      } finally {
        set({ hostBusy: false });
      }
    },

    async bindDevice(token, playerId, name) {
      try {
        set({ hosting: await table.bindDevice(token, playerId, name) });
      } catch (err) {
        set({ error: errorMessage(err) });
      }
    },

    async showToPlayers(id) {
      try {
        set({ hosting: await table.spotlight(id) });
      } catch (err) {
        set({ error: errorMessage(err) });
      }
    },

    async showTo(id, to) {
      set({ hosting: await table.spotlight(id, to) });
    },

    async removeFromTable(key) {
      const status = await table.removePerson(key);
      // The status's roster is from before the roster task noticed; the
      // `table://roster` event that follows (or came first) is the truth,
      // so keep the roster this window already has.
      set((s) => ({
        hosting: { ...status, roster: s.hosting?.roster ?? status.roster },
      }));
    },

    async refreshHost() {
      try {
        set({ hosting: await table.hostStatus() });
      } catch {
        /* keep the last status */
      }
    },

    async discover() {
      try {
        set({ found: await table.discover() });
      } catch (err) {
        set({ error: errorMessage(err) });
      }
    },

    clearFound() {
      if (roomListeners > 0) return;
      set({ found: [] });
    },

    pickRoom(room) {
      set({ pickedRoom: room });
    },

    listenForRooms() {
      roomListeners += 1;
      if (roomListeners === 1) {
        // Quietly: a network without discovery just shows no rooms.
        const poll = () =>
          void table
            .discover()
            .then((found) => {
              if (roomListeners > 0) set({ found });
            })
            .catch(() => {});
        poll();
        roomPoll = window.setInterval(poll, ROOM_POLL_MS);
      }
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        roomListeners -= 1;
        if (roomListeners > 0) return;
        window.clearInterval(roomPoll);
        roomPoll = undefined;
        void table.discoverStop().catch(() => {});
      };
    },

    async stopDiscovery() {
      if (roomListeners > 0) return;
      try {
        await table.discoverStop();
      } catch {
        /* nothing to stop */
      }
    },

    async join(address, name, code, endpoints) {
      set({ joining: true, error: null });
      try {
        const session = await table.join(address, name, code, endpoints);
        set({ notice: null });
        await attach(session, name);
        void get().stopDiscovery();
        return true;
      } catch (err) {
        set({ error: errorMessage(err) });
        return false;
      } finally {
        set({ joining: false });
      }
    },

    async leave() {
      // Only voluntary departures can wait. The host may close the table
      // or revoke access while a save is still in flight.
      const generation = loopGeneration;
      const gm = get().session?.gm;
      const saved = await (gm
        ? flushCampaignSaves().then((done) => done && leaveCaptures())
        : flushPlayerEditors());
      if (saved && generation === loopGeneration && gm === get().session?.gm)
        await detach(null);
    },

    async pauseTable() {
      if (!get().session) return safetyApi.pause();
      await sendAsGm({ t: "safetyPause", epoch: seatEpoch });
    },

    async resumeTable(id) {
      if (!get().session) return safetyApi.resume(id);
      await sendAsGm({ t: "safetyResume", epoch: seatEpoch, id });
    },

    clearError() {
      set({ error: null });
    },

    clearNotice() {
      set({ notice: null });
    },
  };
});

// Captured lines wait while a GM's device cannot reach the host.
useTableStore.subscribe((s) =>
  useCaptureStore
    .getState()
    .setOnline(!(s.session?.gm && s.connection === "reconnecting")),
);

/** Who is at the table this window is part of: the joined table's roster,
 *  or, on the hosting machine, the one it publishes. */
export function useTableRoster(): RosterEntry[] {
  return useTableStore((s) =>
    s.session ? s.roster : (s.hosting?.roster ?? NO_ONE),
  );
}

const NO_ONE: RosterEntry[] = [];
const NO_SAFETY: HostSafety = {
  pause: null,
  canPause: 0,
  round: null,
  review: [],
};

/** A joined GM's safety command. An older host would drop the connection
 *  over it, so it is only sent once the host has shown it knows them. */
async function sendAsGm(command: TableCommand) {
  if (
    useTableStore.getState().hostSafety === null ||
    !(await table.liveSend(command))
  )
    throw "The table can’t be reached. Say it out loud.";
}

/** How far this clock is ahead of the clock the roster's times use: the
 *  joined host's, or none on the hosting machine itself. */
export function useRosterOffset(): number {
  return useTableStore((s) => (s.session ? s.rosterOffset : 0));
}

/** Which roster entry is the person at this window: what the joined host
 *  said, or the host's own entry on the hosting machine. */
export function useRosterYou(): string | null {
  return useTableStore((s) =>
    s.session ? s.rosterYou : s.hosting ? "host" : null,
  );
}

/** True while a joined table cannot be reached ("trying to reconnect"):
 *  the bubbles then show its host as disconnected. */
export function useTableOffline(): boolean {
  return useTableStore(
    (s) => s.session !== null && s.connection === "reconnecting",
  );
}

/** The table messages for this window, once there are any. */
export function useTableChat(): TableChat | null {
  return useTableStore((s) => s.chat);
}

/** The joined table's minigames, while seated as a player. */
export function useTableGames(): TableGames | null {
  return useTableStore((s) => s.games);
}

/** Hands a message command to the hosting machine's own message hub. */
function hostSend(command: TableCommand): Promise<ChatAck | void> {
  switch (command.t) {
    case "send":
      return table.sendMessage(
        command.to,
        command.text,
        command.clientId,
        command.cid,
      );
    case "typing":
      return table.setTyping(command.to, command.on);
    case "seen":
      return table.markSeen(command.cid, command.seq);
    case "mute":
      return table.muteChat(command.cid, command.on);
    default:
      // The hosting GM does not play from this window.
      return Promise.resolve();
  }
}

// The hosting GM's own messages: while this window hosts (and is not also
// joined to a table), its chat talks to the host's hub through commands and
// hears what changes through `table://chats`.
let hostChat: { chat: TableChat; stop: () => void } | null = null;
useTableStore.subscribe((s) => {
  const hosting = inTauri && s.hosting !== null && s.session === null;
  if (hosting && !hostChat) {
    const chat = new TableChat({ send: hostSend });
    chat.you = "host";
    let unlisten: (() => void) | null = null;
    let stopped = false;
    // Listen first, then take the snapshot: events from before it are held
    // and only those newer than the snapshot's revision are applied, so
    // nothing falls between the two and nothing old overwrites it.
    let base: number | null = null;
    const held: TableChange[] = [];
    const onChange = (frame: TableChange) => {
      if (base === null) held.push(frame);
      else if ((frame.revision ?? Infinity) > base) chat.receive(frame);
    };
    void table
      .onChats(onChange)
      .then((off) => {
        if (stopped) {
          off();
          return;
        }
        unlisten = off;
        return table.chats().then((snapshot) => {
          if (stopped) return;
          base = snapshot.revision ?? 0;
          chat.receive(snapshot);
          for (const frame of held.splice(0)) onChange(frame);
        });
      })
      .catch(() => {});
    hostChat = {
      chat,
      stop: () => {
        stopped = true;
        unlisten?.();
        chat.dispose();
      },
    };
    useTableStore.setState({ chat });
  } else if (!hosting && hostChat) {
    const { chat, stop } = hostChat;
    hostChat = null;
    stop();
    if (useTableStore.getState().chat === chat) {
      useTableStore.setState({ chat: null });
    }
  }
});
