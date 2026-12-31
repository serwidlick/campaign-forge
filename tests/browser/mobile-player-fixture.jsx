import "@/index.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "@/App";
import { table } from "@/lib/tauri";
import { useTableStore } from "@/stores/table-store";
import initial from "../fixtures/phone-character.json";

// The whole mobile app at a table. Only the network is mocked: the test hands
// over the host's frames, and reads what the app sent.
const waiting = [];
const queue = [];
const params = new URLSearchParams(location.search);
window.sent = [];
window.saved = [];
window.asked = [];
table.nextEvent = () =>
  queue.length
    ? Promise.resolve(queue.shift())
    : new Promise((resolve, reject) => waiting.push({ resolve, reject }));
window.frame = (change) => {
  const frame = { version: 1, gm: false, spotlightSeq: seq, ...change };
  if (waiting.length) waiting.shift().resolve(frame);
  else queue.push(frame);
};
window.drop = () => waiting.shift().reject(Error("offline"));
// The host answers again without knowing this seat. `window.host` is what it
// says about itself then, and `window.rejoin` what it says to this phone.
window.lose = () => waiting.shift().reject("TABLE_UNAUTHORIZED");
window.host = { run: "two", table: "ashen" };
table.hostInfo = async () => window.host;
table.rejoin = async () => {
  const { session } = useTableStore.getState();
  const answer = window.rejoin ?? {};
  if (answer.refused) return answer;
  setTimeout(() => window.back(), 0);
  return {
    session: {
      ...session,
      ...answer,
      info: { ...session.info, ...window.host },
    },
  };
};
let seq = 0;
window.show = (id) => window.frame({ spotlight: id, spotlightSeq: ++seq });

const info = {
  run: "one",
  table: "ashen",
  name: "The Ashen Reach",
  version: 1,
  system: "D&D 5e",
  players: [
    { id: "p-priya", name: "Priya" },
    { id: "p-kofi", name: "Kofi" },
    { id: "p-sam", name: "Sam" },
    { id: "p-lena", name: "Lena" },
  ],
  searchV1: true,
};
const session = (name) => ({
  address: "192.168.1.20:51234",
  playerName: name,
  playerId: "p-priya",
  gm: params.has("gm"),
  info,
});
table.session = async () => null;
table.hostStatus = async () => null;
table.discover = async () => window.rooms ?? [];
table.discoverStop = async () => {};
table.join = async (address, name, code) => {
  window.asked.push({ address, name, code });
  if (window.needsCode && code !== window.needsCode)
    throw Error("This table needs the code from the GM.");
  // A table that lets anyone in keeps its list from a wrong code.
  window.listed = !window.rightCode || code === window.rightCode;
  setTimeout(() => window.seat(), 0);
  const room = window.rooms?.find((r) => r.addresses.includes(address));
  const seat = session(name);
  return { ...seat, info: { ...info, name: room?.name ?? info.name } };
};
table.leave = async () => {
  // The connection is gone, and with it whoever listened to it.
  for (const listener of waiting.splice(0)) listener.reject(Error("left"));
  queue.length = 0;
};
table.reportPresence = async () => {};
table.liveSend = async (command) => {
  window.sent.push(command);
  return true;
};

const pc = (id, name, owner, hp, sheet = {}) => ({
  id,
  name,
  type: "character",
  role: "pc",
  tags: ["Party"],
  links: [],
  version: "1",
  sheet: { owner, class: "Fighter", level: 5, hp, ...sheet },
});
const page = (id, name, type, extra = {}) => ({
  id,
  name,
  type,
  tags: [],
  links: [],
  version: "1",
  ...extra,
});
// Links in the text only take ids of this shape.
const IVEL = "3f1c9a52-7d1e-4b7a-9c55-0a6e2b8d4f10";
const at = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
let elements = [
  pc(
    "bram",
    "Bram Ashdown",
    "p-priya",
    { current: 31, max: 38, temp: 0 },
    {
      ...initial,
      owner: "p-priya",
      hp: { current: 31, max: 38, temp: 0 },
    },
  ),
  pc("sela", "Sela", "p-kofi", { current: 27, max: 33, temp: 0 }),
  pc("oren", "Oren", "p-sam", { current: 44, max: 49, temp: 0 }),
  pc("nim", "Nim", "p-lena", { current: 6, max: 26, temp: 0 }),
  page("bell", "The Drowned Bell", "location", {
    tags: ["Saltmere"],
    portrait: "assets/bell.svg",
    links: [IVEL],
  }),
  page(IVEL, "Harbourmaster Ivel", "character", { tags: ["Saltmere"] }),
  page("tide", "The bell rings at low tide", "secret", {
    tags: ["Session 11"],
  }),
  page("inn", "The Rusty Tankard", "location", { tags: ["Saltmere"] }),
  page("s11", "Low water", "session", {
    number: 11,
    status: "played",
    date: "2026-12-19",
  }),
  page("saltmere", "Saltmere harbour", "map", {
    image: "assets/harbour.svg",
    width: 1200,
    height: 1600,
    pins: [
      { id: "a", x: 420, y: 560, label: "", element: "bell", shared: true },
      { id: "b", x: 760, y: 900, label: "", element: "inn", shared: true },
      { id: "c", x: 520, y: 1160, label: "Old crane", shared: true },
    ],
  }),
  page("reach", "The Ashen Reach", "map", {}),
  page("fight", "Ambush on the quay", "encounter", {
    status: "prep",
    round: 3,
    turn: 0,
    combatants: [
      ["c1", "Drowned sailor", 19],
      ["c2", "Bram Ashdown", 17, "bram"],
      ["c3", "Sela", 14, "sela"],
      ["c4", "Nim", 11, "nim"],
      ["c5", "Drowned sailor 2", 8, undefined, { down: true }],
    ].map(([id, name, initiative, element, extra]) => ({
      id,
      name,
      initiative,
      element,
      conditions: id === "c4" ? ["Prone"] : [],
      down: false,
      ...extra,
    })),
  }),
  page("n1", "What Ivel is hiding", "note", {
    author: "p-priya",
    shared: false,
    updatedAt: at(30),
  }),
  page("n2", "Who rings the bell?", "note", {
    author: "p-kofi",
    shared: true,
    updatedAt: at(90),
  }),
];
const bodies = {
  bell: `A bronze bell, tall as a door, half sunk in the mud below the old quay. [Harbourmaster Ivel](cf://element/${IVEL}) says it was cut loose the night the ferry was lost.\n\n## What you saw\n\nIt rings when the tide is lowest, though nobody is there to pull the rope.`,
  s11: "Mirela sent you to the harbour after closing. Ivel was already there, counting boats that had not come back.",
  n1: "He counts the boats twice, and writes down a different number.",
  n2: "Not the tide. Somebody has to be down there.",
};
table.fetchElement = async (id) => {
  if (window.failure) throw Error(window.failure);
  const element = elements.find((e) => e.id === id);
  return element
    ? { slug: id, body: bodies[id] ?? "", ...structuredClone(element) }
    : null;
};
table.search = async (query) =>
  Object.entries(bodies)
    .filter(([, body]) => body.toLowerCase().includes(query.toLowerCase()))
    .map(([id, body]) => ({ id, excerpt: body.slice(0, 90) }));

const svg = (width, height, inside) =>
  new TextEncoder().encode(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${inside}</svg>`,
  ).buffer;
window.fetched = [];
table.fetchAsset = async (path) => {
  window.fetched.push(path);
  return path.includes("bell")
    ? svg(
        800,
        640,
        `<rect width="800" height="640" fill="#3a3140"/><circle cx="560" cy="170" r="90" fill="#f6cda6"/><path d="M280 520c20-60 30-230 120-230s100 170 120 230z" fill="#8a5a34"/><rect y="520" width="800" height="120" fill="#1d2430"/>`,
      )
    : svg(
        1200,
        1600,
        `<rect width="1200" height="1600" fill="#2b4a52"/><path d="M0 0h1200v700q-400 200-700 60T0 900z" fill="#b8a27a"/><path d="M300 900h700v120H300z" fill="#7a6a4c"/>`,
      );
};
// An SVG needs its type to show; the app's own pictures say theirs.
const plain = window.Blob;
window.Blob = class extends plain {
  constructor(parts, options) {
    super(parts, options?.type ? options : { type: "image/svg+xml" });
  }
};

function upsert(changed) {
  elements = [...elements.filter((e) => e.id !== changed.id), changed];
  window.frame({
    delta: {
      reset: false,
      removed: [],
      upserts: [changed],
      versions: { [changed.id]: changed.version },
      scheme: 1,
    },
  });
}
window.edit = (id, change) => {
  const now = elements.find((e) => e.id === id);
  upsert({ ...now, ...change, version: String(Number(now.version) + 1) });
};
table.updateSheet = async (id, patch, baseVersion) => {
  if (window.failure) throw Error(window.failure);
  window.saved.push({ id, patch, baseVersion });
  const now = elements.find((e) => e.id === id);
  const next = {
    ...now,
    version: String(Number(now.version) + 1),
    sheet: patched(now.sheet, patch),
  };
  upsert(next);
  return { slug: id, body: "", ...next };
};
// As the host applies a patch (sheet-edits.js).
function patched(sheet, { changes }) {
  const out = structuredClone(sheet);
  for (const { path, value, remove } of changes) {
    const keys = [...path];
    const last = keys.pop();
    const home = keys.reduce((at, key) => (at[key] ??= {}), out);
    if (remove) delete home[last];
    else home[last] = value;
  }
  return out;
}
const saveNote = (id, input) => {
  if (window.failure) throw Error(window.failure);
  const { body, ...rest } = input;
  // The host ends every file with a newline (storage/frontmatter.rs).
  if (body !== undefined)
    bodies[id] = body && body.replace(/^\n+|\n$/g, "") + "\n";
  const now = elements.find((e) => e.id === id);
  const next = {
    ...(now ?? page(id, input.name, "note", { author: "p-priya" })),
    ...rest,
    shared: input.shared ?? now?.shared ?? false,
    updatedAt: at(0),
    version: String(Number(now?.version ?? 0) + 1),
  };
  window.saved.push({ id, input });
  upsert(next);
  return { slug: id, body: bodies[id] ?? "", ...next };
};
table.createNote = async (input) => saveNote("new" + elements.length, input);
table.updateNote = async (id, input) => saveNote(id, input);
/** The GM stops sharing a page, or it is deleted. */
window.takeBack = (id) => {
  elements = elements.filter((e) => e.id !== id);
  window.frame({
    delta: {
      reset: false,
      removed: [id],
      upserts: [],
      versions: {},
      scheme: 1,
    },
  });
};

const versionsOf = (list) =>
  Object.fromEntries(list.map((e) => [e.id, e.version]));
const minute = 60_000;
const said = (id, n, from, text, ago) => ({
  id,
  seq: n,
  from,
  text,
  at: Date.now() - ago * minute,
});
// What every new connection starts with.
const hello = (list) =>
  window.frame({
    playerId: "p-priya",
    playerName: "Priya",
    epoch: 1,
    you: "player:p-priya",
    serverTime: Date.now(),
    roster: [
      { key: "host", name: "Dara", role: "host", state: "active" },
      { key: "player:p-priya", name: "Priya", role: "player", state: "active" },
      { key: "player:p-kofi", name: "Kofi", role: "player", state: "active" },
      {
        key: "player:p-sam",
        name: "Sam",
        role: "player",
        state: "away",
        awaySince: Date.now() - 7.5 * minute,
      },
      { key: "player:p-lena", name: "Lena", role: "player", state: "active" },
    ],
    messageRules: { playersMayMessage: true },
    chats: {
      snapshot: true,
      conversations: [
        {
          cid: "g",
          with: "general",
          messages: [
            said(
              "m1",
              1,
              "host",
              "Same place as last week, by the harbour.",
              48,
            ),
            said("m2", 2, "player:p-kofi", "Bringing crisps", 6),
            said(
              "m3",
              3,
              "player:p-priya",
              "I found the note about the tide",
              5,
            ),
            said("m4", 4, "player:p-lena", "Nim is NOT going in the water", 2),
          ],
          seenByMe: 3,
          seenByThem: 3,
          unread: 1,
          muted: false,
        },
      ],
    },
    safety: {
      pauseEnabled: true,
      pause: null,
      canPause: 5,
      listed: window.listed !== false,
      lines: window.listed !== false ? ["Harm to animals"] : [],
      veils: window.listed !== false ? ["Torture"] : [],
    },
    games: {
      rules: { enabled: true, games: [] },
      catalogue: [],
      rooms: [],
    },
    plugins: [
      { id: "dice-tray", name: "Dice tray" },
      { id: "party-stash", name: "Party stash" },
    ],
    stash: {
      open: true,
      entries: [
        { id: "e1", name: "Silver bell clapper", qty: 1, mine: [] },
        { id: "e2", name: "Healing potion", qty: 3, mine: [] },
      ],
      links: [],
    },
    delta: {
      reset: true,
      removed: [],
      upserts: list,
      versions: versionsOf(list),
      scheme: 1,
    },
  });
window.back = () => hello(elements);
window.seat = () => {
  // Shared a moment later, so these three are new to this device.
  const late = elements.filter((e) => [IVEL, "tide", "inn"].includes(e.id));
  hello(elements.filter((e) => !late.includes(e)));
  window.frame({
    delta: {
      reset: false,
      removed: [],
      upserts: late,
      versions: versionsOf(late),
      scheme: 1,
    },
  });
};
table.deleteNote = async (id) => window.takeBack(id);
/** Somebody says something to everyone. */
window.say = (id, n, from, text) =>
  window.frame({
    chats: {
      conversations: [
        {
          cid: "g",
          with: "general",
          messages: [said(id, n, from, text, 0)],
          seenByMe: 4,
          seenByThem: 4,
          unread: 1,
          muted: false,
        },
      ],
    },
  });
/** The GM offers a game. */
window.offer = (name) =>
  window.frame({
    games: {
      rules: { enabled: true, games: ["offered"] },
      catalogue: [{ id: "offered", name, blurb: "", min: 2, max: 4 }],
      rooms: [],
    },
  });
/** Another map, the newest. */
window.addMap = (id, name) => {
  const map = elements.find((e) => e.type === "map");
  upsert({ ...map, id, name, updatedAt: at(0), version: "1" });
};
/** The theories, with one page pinned to the board. */
window.pinBoard = () =>
  window.frame({
    plugins: [{ id: "theories", name: "Theories" }],
    theories: {
      view: "seat",
      rev: 1,
      id: "board",
      readOnly: false,
      cards: [{ id: "c1", element: "bell", x: 0, y: 0, by: "Kofi" }],
      threads: [],
    },
  });
window.table = useTableStore;
window.people = (roster) => window.frame({ roster, you: "player:p-priya" });

if (params.has("seated")) {
  localStorage.setItem("cf.playerName", "Priya");
  void useTableStore.getState().join("192.168.1.20:51234", "Priya");
}
createRoot(document.getElementById("board")).render(
  // As main.tsx has it: effects run twice, which has closed a sheet before.
  <StrictMode>
    <div className="min-h-0 flex-1 bg-ink-950 text-ink-100">
      <App />
    </div>
  </StrictMode>,
);
