/**
 * The table, spoken to from a browser. When the frontend runs as the `/gm`
 * page a GM's machine serves, there is no Rust side of its own: this module
 * does what `src-tauri/src/table/client.rs` does for the app, over `fetch`
 * against the page's own origin, and `lib/tauri.ts` routes the usual
 * commands here.
 *
 * The browser's device key is the one the phone page uses (same seed, same
 * place in `localStorage`), so pairing either page pairs the browser.
 */
import nacl from "tweetnacl";

import type { ClaimState, StashClaimInput } from "./stash-types";
import { LIVE_PROTOCOL, tableSocket } from "./table-live.js";
import { returnToTable, type Rejoined } from "./table-return.js";
import { playbackRevision } from "../../src-tauri/web/playback-revision.js";
import type {
  Element,
  NoteInput,
  TableChange,
  TableCommand,
  TableInfo,
  TableSession,
  TextMatch,
} from "./types";

/** Shared with the phone page, so both are the same device to the GM. */
const SEED_KEY = "cf.deviceSeed";
const SESSION_KEY = "cf.webSession";
/** The key of the host this browser last joined at this address. It outlives
 *  the seat, so a reload still knows the GM's computer from another one. */
const HOST_KEY = "cf.webHost";
/** Error text the table store recognises as "the table closed". */
export const CLOSED_ERROR = "TABLE_CLOSED";

interface JoinResponse {
  token: string;
  info: TableInfo;
  name: string;
  playerId?: string | null;
  recognized?: boolean;
  gm?: boolean;
}

interface Stored {
  token: string;
  session: TableSession;
  /** The key the host proved when this seat was taken, for knowing it again
   *  after a restart. Missing when it proved none. */
  hostKey?: string;
}

/** The answer to `/api/host-proof`: see src-tauri/src/table/proof.rs. */
interface HostProof {
  table: string;
  run: string;
  publicKey: string;
  signature: string;
}

function b64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromB64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** This browser's key pair, made on first use; null when it cannot have one. */
function deviceKey(): nacl.SignKeyPair | null {
  try {
    const stored = localStorage.getItem(SEED_KEY);
    let seed = stored ? fromB64(stored) : null;
    if (!seed || seed.length !== 32) {
      seed = nacl.randomBytes(32);
      localStorage.setItem(SEED_KEY, b64(seed));
    }
    return nacl.sign.keyPair.fromSeed(seed);
  } catch {
    return null;
  }
}

/** "Browser (Windows)", "Tablet (iOS)"... the same wording as the phone page. */
export function deviceLabel(): string {
  const ua = navigator.userAgent || "";
  const kind = /iPad|Tablet/i.test(ua)
    ? "Tablet"
    : /iPhone|Mobile/i.test(ua)
      ? "Phone"
      : "Browser";
  const os = /iPhone|iPad/i.test(ua)
    ? "iOS"
    : /Android/i.test(ua)
      ? "Android"
      : /Windows/i.test(ua)
        ? "Windows"
        : /Mac/i.test(ua)
          ? "Mac"
          : /Linux/i.test(ua)
            ? "Linux"
            : "";
  return os ? `${kind} (${os})` : kind;
}

function stored(): Stored | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as Stored) : null;
  } catch {
    return null;
  }
}

function remember(s: Stored | null): void {
  try {
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    /* no storage: the session lasts until the page is closed */
  }
}

const UNREACHABLE = "could not reach the table (is the GM still hosting?)";

let current: Stored | null = stored();
let live: ReturnType<typeof tableSocket> | undefined;

function closeLive() {
  live?.close();
  live = undefined;
}

/** The table's answer turned into the plain-string errors the stores expect. */
async function failure(resp: Response): Promise<string> {
  if (resp.status === 401) return "TABLE_UNAUTHORIZED";
  if (resp.status === 410) return CLOSED_ERROR;
  const body = (await resp.json().catch(() => ({}))) as { error?: unknown };
  return typeof body.error === "string"
    ? body.error
    : `the table answered ${resp.status}`;
}

async function request(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (current) headers.set("Authorization", `Bearer ${current.token}`);
  let resp: Response;
  try {
    resp = await fetch(path, { ...init, headers });
  } catch {
    throw UNREACHABLE;
  }
  if (resp.status === 405 && init.method === "PATCH" && path.endsWith("/sheet"))
    throw "This host needs an update for sheet edits. Keep your draft and retry after upgrading.";
  if (!resp.ok) throw await failure(resp);
  return resp;
}

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  return (await request(path, init)).json() as Promise<T>;
}

function postJson(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

export const UNPROVEN =
  "this browser can't tell whether it is the same GM's computer";

/** Asks who answers at this address without saying who is asking: until it
 *  has proved itself, it may not be the host this page came from. */
async function ask(path: string): Promise<Response> {
  try {
    return await fetch(path, {
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw UNREACHABLE;
  }
}

/** What the host proves about itself, or null when it proves nothing.
 *  Throws only when it cannot be reached. */
async function hostProof(): Promise<HostProof | null> {
  const nonce = nacl.randomBytes(32);
  const hex = Array.from(nonce, (b) => b.toString(16).padStart(2, "0"));
  const resp = await ask(`/api/host-proof?nonce=${hex.join("")}`);
  if (!resp.ok) return null;
  try {
    const proof = (await resp.json()) as HostProof;
    const said = new TextEncoder().encode(
      `campaign-forge host-proof v1\n${proof.table}\n${proof.run}\n`,
    );
    const message = new Uint8Array(said.length + nonce.length);
    message.set(said);
    message.set(nonce, said.length);
    return nacl.sign.detached.verify(
      message,
      fromB64(proof.signature),
      fromB64(proof.publicKey),
    )
      ? proof
      : null;
  } catch {
    return null;
  }
}

function knownHost(): string | null {
  try {
    return localStorage.getItem(HOST_KEY);
  } catch {
    return null;
  }
}

function rememberHost(key: string) {
  try {
    localStorage.setItem(HOST_KEY, key);
  } catch {
    /* no storage: every visit is the first */
  }
}

const isFrom = (info: TableInfo, proof: HostProof) =>
  info.run === proof.run && info.table === proof.table;

const UPGRADE_HOST =
  "Update the GM’s host and your client to compatible WebSocket versions to join this table.";

function requireLiveHost(info: TableInfo) {
  if (info.liveProtocol !== LIVE_PROTOCOL) throw UPGRADE_HOST;
  if (info.playbackRevision !== playbackRevision)
    throw "Update the host and reload this page to join as a GM.";
}

/** Sits down as a GM and remembers the seat. `rejoin` asks for it back
 *  after the host was restarted. */
async function sitDown(name: string, rejoin: boolean): Promise<Stored> {
  const key = deviceKey();
  if (!key) {
    throw "this browser cannot make a device key, so the GM cannot pair it; try another browser";
  }
  const challenge = await json<{ nonce: string }>("/api/challenge");
  const device = {
    publicKey: b64(key.publicKey),
    label: deviceLabel(),
    nonce: challenge.nonce,
    signature: b64(
      nacl.sign.detached(
        new TextEncoder().encode(challenge.nonce),
        key.secretKey,
      ),
    ),
  };
  const joined = await json<JoinResponse>(
    "/api/join",
    postJson({
      name,
      device,
      gmOnly: true,
      rejoin,
      playbackRevision,
      mapFogV1: true,
      safetyV1: true,
      rollsV1: true,
      liveProtocol: LIVE_PROTOCOL,
    }),
  );
  requireLiveHost(joined.info);
  return {
    token: joined.token,
    session: {
      address: location.host,
      playerName: joined.name,
      playerId: joined.playerId ?? null,
      recognized: joined.recognized ?? false,
      gm: joined.gm ?? false,
      info: joined.info,
    },
  };
}

export const web = {
  /**
   * Sits down at this page's own table as a GM. The browser's key is the
   * whole proof: the table seats this page only when the GM has paired the
   * browser (on the phone page) and made that player a GM, so there is no
   * code to give and the name on file is used.
   */
  async join(name: string): Promise<TableSession> {
    closeLive();
    current = null;
    requireLiveHost(await json<TableInfo>("/api/table"));
    // Without a proof the seat still works, for this run.
    const host = await hostProof().catch(() => null);
    const seat = await sitDown(name, false);
    if (host && isFrom(seat.session.info, host)) {
      seat.hostKey = host.publicKey;
      rememberHost(host.publicKey);
    }
    current = seat;
    remember(current);
    return current.session;
  },

  /**
   * Why this page should not sign in by itself: another computer than the
   * one it knows here may be answering, or none is. Null when it may, as on
   * a first visit.
   */
  async hostDoubt(): Promise<string | null> {
    const known = knownHost();
    if (!known) return null;
    try {
      return (await hostProof())?.publicKey === known ? null : UNPROVEN;
    } catch {
      return UNREACHABLE;
    }
  },

  /** What the host says about itself now. */
  async hostInfo(): Promise<TableInfo> {
    const resp = await ask("/api/table");
    if (!resp.ok) throw await failure(resp);
    return resp.json() as Promise<TableInfo>;
  },

  /**
   * Asks a restarted host for this seat back. Nothing about this browser is
   * sent until the host has proved the key it had when the seat was taken:
   * after a change of network, another computer may answer at this address.
   * Throws only when the host cannot be reached, or was started yet again.
   */
  async rejoin(): Promise<Rejoined<TableSession>> {
    const seat = current;
    if (!seat) return { refused: "this browser has left the table" };
    const host = await hostProof();
    if (current !== seat) return { refused: "this browser has left the table" };
    const { run, table } = seat.session.info;
    if (
      !host ||
      host.publicKey !== seat.hostKey ||
      host.table !== table ||
      host.run === run
    )
      return { refused: UNPROVEN };
    let back: Stored;
    try {
      back = await sitDown(seat.session.playerName, true);
    } catch (err) {
      if (err === UNREACHABLE) throw err;
      return { refused: String(err) };
    }
    if (current !== seat) return { refused: "this browser has left the table" };
    if (!isFrom(back.session.info, host)) throw UNREACHABLE;
    back.hostKey = host.publicKey;
    closeLive();
    current = back;
    remember(back);
    return { session: back.session };
  },

  /** The table joined before a reload, if its token still works. */
  async session(): Promise<TableSession | null> {
    const seat = current;
    if (!seat) return null;
    // A seat from before this page became GM-only is no seat here.
    if (
      !seat.session.gm ||
      seat.session.info.liveProtocol !== LIVE_PROTOCOL ||
      seat.session.info.playbackRevision !== playbackRevision
    ) {
      current = null;
      remember(null);
      return null;
    }
    // The seat stays stored, for when its own host answers here again.
    if ((await web.hostDoubt()) === UNPROVEN) return null;
    if (current !== seat) return null;
    try {
      // A GM's call, so a seat that lost its GM standing is refused too.
      await web.gmCall("get_campaign", {});
    } catch (err) {
      if (current !== seat) return null;
      if (err === "TABLE_UNAUTHORIZED") {
        // The host may have been restarted since this page was last open.
        const back = await returnToTable({
          seat: seat.session.info,
          host: web.hostInfo,
          rejoin: web.rejoin,
          current: () => current !== null,
        });
        if (back.outcome === "seated") return back.session;
        // The sync loop goes on trying.
        if (back.outcome === "retry") return seat.session;
      }
      // Refused for any reason: joining afresh gets a new seat, or says why.
      if (err !== UNREACHABLE) {
        current = null;
        remember(null);
        return null;
      }
      // Unreachable right now: keep the session and let the sync loop retry.
    }
    return current === seat ? seat.session : null;
  },

  leave(): void {
    closeLive();
    current = null;
    remember(null);
  },

  async fetchElement(id: string): Promise<Element | null> {
    const resp = await fetch(`/api/elements/${id}`, {
      headers: current ? { Authorization: `Bearer ${current.token}` } : {},
    });
    if (resp.status === 404) return null;
    if (!resp.ok) throw await failure(resp);
    return resp.json() as Promise<Element>;
  },

  search(query: string): Promise<TextMatch[]> {
    return json("/api/search", postJson({ query }));
  },

  async fetchAsset(path: string): Promise<ArrayBuffer> {
    return (await request(`/api/assets/${path}`)).arrayBuffer();
  },

  claimStash(claim: StashClaimInput): Promise<{ state: ClaimState }> {
    return json("/api/stash/claims", postJson(claim));
  },

  returnStash(claim: string): Promise<{ state: ClaimState }> {
    return json(
      `/api/stash/claims/${encodeURIComponent(claim)}/return`,
      postJson({}),
    );
  },

  async moveToken(
    encounter: string,
    combatant: string,
    cell: [number, number],
  ): Promise<void> {
    await request(
      `/api/encounters/${encodeURIComponent(encounter)}/tokens/${encodeURIComponent(combatant)}`,
      { ...postJson({ cell }), method: "PUT" },
    );
  },

  updateSheet(
    id: string,
    sheet: unknown,
    baseVersion: string,
  ): Promise<Element> {
    return json(`/api/elements/${id}/sheet`, {
      ...postJson(sheet),
      headers: {
        "Content-Type": "application/json",
        "X-Base-Version": baseVersion,
      },
      method: "PATCH",
    });
  },

  createNote(input: NoteInput): Promise<Element> {
    return json("/api/notes", postJson(input));
  },

  updateNote(id: string, input: NoteInput): Promise<Element> {
    return json(`/api/notes/${id}`, { ...postJson(input), method: "PUT" });
  },

  async reportPresence(away: boolean): Promise<void> {
    if (!current) return;
    await request("/api/presence", postJson({ away }));
  },

  async deleteNote(id: string): Promise<void> {
    await request(`/api/notes/${id}`, { method: "DELETE" });
  },

  /** Sends one message command on the live socket; false when there is
   *  none open right now. */
  liveSend(command: TableCommand): boolean {
    return live?.send(command) ?? false;
  },

  async nextEvent(subscribe: boolean): Promise<TableChange> {
    if (subscribe) closeLive();
    const seat = current;
    if (!seat) throw "TABLE_UNAUTHORIZED";
    if (!live) {
      const { ticket } = await json<{ ticket: string }>("/api/live/ticket", {
        method: "POST",
        signal: AbortSignal.timeout(15000),
      });
      if (seat !== current) throw CLOSED_ERROR;
      live = tableSocket(ticket);
    }
    const socket = live;
    try {
      return await socket.next();
    } catch (err) {
      if (live === socket) closeLive();
      throw err;
    }
  },

  // ---- A GM's browser -------------------------------------------------------

  gmCall<T>(command: string, args: unknown, signal?: AbortSignal): Promise<T> {
    const request = postJson({ command, args });
    if (signal) request.signal = signal;
    if (command === "scene_command")
      request.signal = AbortSignal.timeout(30000);
    return json("/api/gm/call", request);
  },

  async gmScreenAsset(
    input: object,
    signal: AbortSignal,
  ): Promise<ArrayBuffer> {
    return (
      await request(`/api/gm/v${playbackRevision}/screen-asset`, {
        ...postJson({ ...input, playbackRevision }),
        signal,
      })
    ).arrayBuffer();
  },

  async gmAsset(path: string): Promise<ArrayBuffer> {
    return (await request(`/api/gm/assets/${path}`)).arrayBuffer();
  },

  async gmPreviewAsset(
    path: string,
    playerId: string | null,
  ): Promise<ArrayBuffer> {
    return (
      await request("/api/gm/preview-asset", postJson({ path, playerId }))
    ).arrayBuffer();
  },

  /** Sends a file the user picked in this browser to the hosting machine. */
  upload<T>(
    kind: "map" | "image" | "document",
    id: string | null,
    file: File,
  ): Promise<T> {
    const name = file.name.replace(/\.[^.]+$/, "");
    const query = new URLSearchParams({ name });
    if (id) query.set("id", id);
    return json(`/api/gm/upload/${kind}?${query}`, {
      method: "POST",
      body: file,
    });
  },
};
