export const LIVE_PROTOCOL = "table.ws.v1";

/** Frames a slow page may fall behind by before the socket is dropped and a
 * fresh one (with a fresh snapshot) takes over. */
const QUEUE_FRAMES = 64;
const QUEUE_BYTES = 2 * 1024 * 1024;

/** One reader per joined browser tab. Queue overflow forces a fresh snapshot.
 *  Message commands go the other way with `send`. */
export function tableSocket(ticket, player = false) {
  const { location, WebSocket, clearTimeout, setTimeout } = globalThis;
  if (location.protocol !== "https:" && location.protocol !== "http:")
    throw new Error("Unsupported table URL");
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(
    scheme + "//" + location.host + "/api/live",
    LIVE_PROTOCOL,
  );
  const queue = [];
  let queued = 0;
  let waiting;
  let shutdown;
  let ended = false;
  /** The hello is out: commands may follow it. */
  let ready = false;
  let timer;
  function close() {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    queue.length = 0;
    queued = 0;
    socket.close();
    waiting?.reject(new Error("Table disconnected"));
    waiting = undefined;
  }
  function deadline(ms) {
    clearTimeout(timer);
    timer = setTimeout(close, ms);
  }
  deadline(10000);
  socket.onopen = () => {
    if (ended || socket.protocol !== LIVE_PROTOCOL) return close();
    socket.send(JSON.stringify({ ticket, player }));
    ready = true;
  };
  socket.onclose = socket.onerror = close;
  socket.onmessage = ({ data }) => {
    if (ended) return;
    deadline(55000);
    if (data === "heartbeat") return;
    try {
      const change = JSON.parse(data);
      if (typeof change.version !== "number" || typeof change.gm !== "boolean")
        return close();
      if (change.closed === true) {
        // The host can close the wire before the UI finishes its previous event.
        if (waiting) waiting.resolve(change);
        else shutdown = change;
        waiting = undefined;
        close();
        return;
      }
      if (waiting) {
        waiting.resolve(change);
        waiting = undefined;
      } else if (
        queue.length < QUEUE_FRAMES &&
        queued + data.length <= QUEUE_BYTES
      ) {
        queue.push([change, data.length]);
        queued += data.length;
      } else close();
    } catch {
      close();
    }
  };
  return {
    close() {
      shutdown = undefined;
      close();
    },
    next() {
      if (shutdown) {
        const change = shutdown;
        shutdown = undefined;
        return Promise.resolve(change);
      }
      if (ended || waiting)
        return Promise.reject(new Error("Table disconnected"));
      if (queue.length) {
        const [change, size] = queue.shift();
        queued -= size;
        return Promise.resolve(change);
      }
      return new Promise((resolve, reject) => {
        waiting = { resolve, reject };
      });
    },
    /** Sends one message command (send, typing, seen). False when the
     *  socket is not (or no longer) open; the caller tries again later. */
    send(command) {
      if (ended || !ready || socket.readyState !== WebSocket.OPEN) return false;
      try {
        socket.send(JSON.stringify(command));
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** Host frames carry complete replacement summaries for each updated id. */
export function applyDelta(elements, delta) {
  const visible = new Map((delta.reset ? [] : elements).map((e) => [e.id, e]));
  for (const id of delta.removed) visible.delete(id);
  for (const e of delta.upserts) visible.set(e.id, e);
  return [...visible.values()].sort(
    (a, b) =>
      a.type.localeCompare(b.type) ||
      a.name.localeCompare(b.name) ||
      a.id.localeCompare(b.id),
  );
}

/** Keep the exact name on unrelated roster updates. If an older host changes
 * the player ID without sending a name, wait for the matching roster entry. */
export function livePlayerName(name, playerId, frame) {
  if (typeof frame.playerName === "string") return frame.playerName;
  const id = frame.playerId === undefined ? playerId : frame.playerId;
  if (id === playerId && name) return name;
  const key = frame.you;
  if (id ? key !== `player:${id}` : !key?.startsWith("guest:")) return "";
  return frame.roster?.find((entry) => entry.key === key)?.name ?? "";
}

/** The paired players a joined device can name. The host lists them once, on
 * joining; anyone paired since, this device included, is named by the frames.
 * Returns the same list when there is nobody to add. */
export function pairedPlayers(players, playerId, playerName, frame) {
  const known = new Map((players ?? []).map((p) => [p.id, p.name]));
  let changed = false;
  const name = (id, value) => {
    if (!id || !value || known.get(id) === value) return;
    known.set(id, value);
    changed = true;
  };
  name(playerId, playerName);
  for (const { key, name: shown } of frame.roster ?? []) {
    // The roster's names are tidied for display, so a listed one stays.
    const id = key.startsWith("player:") ? key.slice(7) : "";
    if (!known.has(id)) name(id, shown);
  }
  return changed ? [...known].map(([id, name]) => ({ id, name })) : players;
}

/**
 * Roster icon backgrounds, shared by the app and the phone page so a person
 * has the same colour everywhere. Each meets WCAG 4.5:1 with white initials
 * (tests/table-live.test.mjs checks it).
 */
export const ROSTER_PALETTE = Object.freeze([
  "#b42318",
  "#b54708",
  "#027a48",
  "#107569",
  "#026aa2",
  "#175cd3",
  "#5925dc",
  "#c11574",
]);

function firstGrapheme(word) {
  const { Intl } = globalThis;
  if (Intl && typeof Intl.Segmenter === "function") {
    const first = new Intl.Segmenter(undefined, { granularity: "grapheme" })
      .segment(word)
      [Symbol.iterator]()
      .next();
    return first.done ? "" : first.value.segment;
  }
  return Array.from(word)[0] ?? "";
}

/** Up to two letters, whole graphemes, from the first and last words. */
export function rosterInitials(name) {
  const words = String(name ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return "?";
  const first = firstGrapheme(words[0]);
  const last = words.length > 1 ? firstGrapheme(words[words.length - 1]) : "";
  return (first + last).toLocaleUpperCase();
}

/** 32-bit FNV-1a of the roster key into the palette: stable everywhere. */
export function rosterColour(key) {
  let hash = 0x811c9dc5;
  const text = String(key);
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return ROSTER_PALETTE[hash % ROSTER_PALETTE.length];
}
