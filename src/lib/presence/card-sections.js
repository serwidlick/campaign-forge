/**
 * What a person's card is made of: sections, top to bottom, and actions,
 * as buttons in its header. Both are registries, like statuses and
 * activities, so a feature adds itself without touching the card:
 *
 *   defineCardSection("dice", {
 *     order: 200,                          // where it sits, top to bottom
 *     pinned: false,                       // in the header panel, never scrolled
 *     when: (entry, ctx) => !entry.self,   // shown for this person? (each render)
 *     mount: (root, entry, api) => handle, // built once per (section, person)
 *     update: (handle, entry, ctx) => {},  // same person, new state
 *     unmount: (handle) => {},             // api.signal aborts first
 *   });
 *
 *   defineCardAction("kick", {
 *     label: (entry) => "Remove " + entry.name, // accessible name and tip
 *     icon: "x",                           // an icon name (icons.js)
 *     when: (entry, ctx) => Boolean(ctx.state("tools")),
 *     confirm: (entry, ctx) => ({          // optional: ask first
 *       text: "Remove " + entry.name + "?",
 *       choices: [{ id: "yes", label: "Remove", danger: true }],
 *     }),
 *     run: (entry, api, choice) => api.emit("kick", { key: entry.key }),
 *   });
 *
 * `ctx` is `{ you, me, now, offset, state(id) }`: your key and roster
 * entry, the clock, and whatever the page handed a section with
 * `el.setSectionState(id, value)`. `api` is `{ emit(name, detail),
 * state(id), announce(text), note(text), signal, motion, body }`: `emit`
 * dispatches `table-presence:<name>` on the element for the page to act
 * on, with a `reply(text)` in its detail that shows the outcome on the
 * card. An action with `confirm` runs only once one of its choices is
 * pressed (Cancel is always offered), and is told which. Sections build
 * their DOM with `textContent` only and style through the stylesheet,
 * which keeps the phone page's strict CSP happy.
 */

import { rosterColour, rosterInitials } from "../table-live.js";
import { icon } from "./icons.js";
import { statusOf } from "./statuses.js";

const SECTIONS = new Map();
const ACTIONS = new Map();

export function defineCardSection(id, def) {
  SECTIONS.set(id, {
    id,
    order: 100,
    pinned: false,
    when: () => true,
    update: () => {},
    unmount: () => {},
    ...def,
  });
}

export function defineCardAction(id, def) {
  ACTIONS.set(id, {
    id,
    label: id,
    icon: null,
    when: () => true,
    confirm: null,
    ...def,
  });
}

/** An action's label for `entry`: its text, or what its function says. */
export function actionLabel(action, entry, ctx) {
  try {
    const label =
      typeof action.label === "function"
        ? action.label(entry, ctx)
        : action.label;
    return typeof label === "string" && label ? label : action.id;
  } catch {
    return action.id;
  }
}

/**
 * What an action asks before it runs: `{ text, choices }`, or null to run
 * at once (no `confirm`, or one that answers null). A confirm that throws
 * or answers nonsense never lets the action through: it offers no choices,
 * only Cancel.
 */
export function actionConfirm(action, entry, ctx) {
  if (typeof action.confirm !== "function") return null;
  const refused = { text: "This cannot be done right now.", choices: [] };
  let ask;
  try {
    ask = action.confirm(entry, ctx);
  } catch {
    return refused;
  }
  if (ask === null || ask === undefined) return null;
  if (typeof ask !== "object" || typeof ask.text !== "string") return refused;
  const choices = (Array.isArray(ask.choices) ? ask.choices : [])
    .filter((c) => c && typeof c.id === "string" && typeof c.label === "string")
    .map((c) => ({
      id: c.id,
      label: c.label,
      danger: c.danger === true,
      value: c.value,
    }));
  return { text: ask.text, choices };
}

function pick(registry, entry, ctx) {
  const out = [];
  for (const def of registry.values()) {
    try {
      if (def.when(entry, ctx)) out.push(def);
    } catch {
      // A section that cannot decide is left out, never breaks the card.
    }
  }
  return out;
}

/** The sections to show for `entry`, in order. */
export function cardSections(entry, ctx) {
  return pick(SECTIONS, entry, ctx).sort(
    (a, b) => a.order - b.order || a.id.localeCompare(b.id),
  );
}

/** The header actions to show for `entry`. */
export function cardActions(entry, ctx) {
  return pick(ACTIONS, entry, ctx);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function roleOf(entry) {
  if (entry.role === "host") return "GM, hosting";
  if (entry.role === "gm") return "GM";
  if (entry.role === "guest") return "Guest";
  return "Player";
}

/* ---- Built in: who they are and how they are ------------------------- */

defineCardSection("header", {
  order: 0,
  pinned: true,
  mount(root) {
    const face = el("span", "card-face");
    face.setAttribute("aria-hidden", "true");
    const name = el("span", "card-name");
    const detail = el("span", "card-detail");
    const words = el("span", "card-words");
    words.append(name, detail);
    root.append(face, words);
    return { face, name, detail };
  },
  update(h, entry, ctx) {
    // The general conversation's card: everyone, not someone.
    if (entry.general) {
      h.face.classList.add("general");
      h.face.style.removeProperty("--tp-colour");
      h.face.replaceChildren(icon("users"));
      h.name.textContent = entry.name;
      const n = entry.people ?? 0;
      h.detail.textContent = n
        ? `Everyone at the table · ${n} ${n === 1 ? "person" : "people"}`
        : "Everyone at the table";
      return;
    }
    h.face.classList.remove("general");
    h.face.style.setProperty("--tp-colour", rosterColour(entry.key));
    h.face.textContent = rosterInitials(entry.name);
    h.name.textContent = entry.self ? entry.name + " (you)" : entry.name;
    const status = statusOf(entry.state).detail(entry, ctx);
    h.detail.textContent = [roleOf(entry), status].filter(Boolean).join(" · ");
  },
});

/** Index the character summaries already visible to this viewer by the
 * roster keys that can open them. A legacy name assignment is only useful
 * for the viewer's own card. Other people are matched by paired player ID. */
export function characterCards(
  elements,
  { you = null, playerId = null, playerName = null, gm = false } = {},
) {
  const cards = new Map();
  const ownName = gm ? "" : (playerName?.trim().toLowerCase() ?? "");
  const ownKey = playerId
    ? you === `player:${playerId}` && you
    : you?.startsWith("guest:") && you;
  const add = (key, character) => {
    if (!cards.has(key)) cards.set(key, []);
    cards.get(key).push(character);
  };
  for (const element of elements) {
    if (element.type !== "character") continue;
    const rawOwner = element.sheet?.owner;
    const owner = typeof rawOwner === "string" ? rawOwner.trim() : "";
    if (!owner) continue;
    const key = `player:${owner}`;
    const character = { id: element.id, name: element.name };
    // Legacy names can include whitespace and punctuation. Only keys in the
    // actual roster are rendered, so a name can never select a guest card.
    add(key, character);
    if (ownKey && ownKey !== key && owner.toLowerCase() === ownName) {
      add(ownKey, character);
    }
  }
  return cards;
}

const charactersOf = (entry, ctx) =>
  ctx.state("characters")?.get(entry.key) ?? [];

defineCardSection("characters", {
  order: 10,
  when: (entry, ctx) => charactersOf(entry, ctx).length > 0,
  mount(root, entry, api) {
    const heading = el("h3", "characters-title", "Characters");
    heading.id = "tp-characters";
    root.setAttribute("aria-labelledby", heading.id);
    const list = el("ul", "characters-list");
    root.append(heading, list);
    return { list, rows: new Map(), api };
  },
  update({ list, rows, api }, entry, ctx) {
    const characters = charactersOf(entry, ctx);
    const ids = new Set(characters.map(({ id }) => id));
    for (const [id, row] of rows) {
      if (!ids.has(id)) {
        row.remove();
        rows.delete(id);
      }
    }
    characters.forEach(({ id, name }, index) => {
      let row = rows.get(id);
      if (!row) {
        row = el("li");
        const button = el("button", "character-button");
        button.type = "button";
        button.addEventListener("click", () =>
          api.emit("open-character", { id, key: entry.key }),
        );
        row.append(button);
        rows.set(id, row);
      }
      const button = row.firstElementChild;
      if (button.textContent !== name) {
        button.textContent = name;
        button.setAttribute("aria-label", `Open ${name}`);
        // Its whole name, when the button cuts it short.
        button.dataset.tip = name;
        button.dataset.tipOverflow = "";
      }
      if (list.children[index] !== row) {
        const focused = list.getRootNode().activeElement === button;
        list.insertBefore(row, list.children[index] ?? null);
        if (focused) button.focus({ preventScroll: true });
      }
    });
  },
});
