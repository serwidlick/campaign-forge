/**
 * What a person's card is made of: sections, top to bottom, and actions,
 * as buttons in its header. Both are registries, like statuses and
 * activities, so a feature adds itself without touching the card:
 *
 *   defineCardSection("dice", {
 *     order: 200,                          // where it sits, top to bottom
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
 * state(id), announce(text), note(text), signal, motion }`: `emit`
 * dispatches `table-presence:<name>` on the element for the page to act
 * on, with a `reply(text)` in its detail that shows the outcome on the
 * card. An action with `confirm` runs only once one of its choices is
 * pressed (Cancel is always offered), and is told which. Sections build
 * their DOM with `textContent` only and style through the stylesheet,
 * which keeps the phone page's strict CSP happy.
 */

import { rosterColour, rosterInitials } from "../table-live.js";
import { statusOf } from "./statuses.js";

const SECTIONS = new Map();
const ACTIONS = new Map();

export function defineCardSection(id, def) {
  SECTIONS.set(id, {
    id,
    order: 100,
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
    h.face.style.setProperty("--tp-colour", rosterColour(entry.key));
    h.face.textContent = rosterInitials(entry.name);
    h.name.textContent = entry.self ? entry.name + " (you)" : entry.name;
    const status = statusOf(entry.state).detail(entry, ctx);
    h.detail.textContent = [roleOf(entry), status].filter(Boolean).join(" · ");
  },
});
