/**
 * The GM's tools on a person's card: Show to, Ask for a roll, Make GM or
 * Revoke GM, and Remove from table. They are header actions (presence/card-sections.js),
 * registered by the app's own window; the host never serves this file, so
 * phones and the player page do not have it.
 *
 * The page hands the card what it knows with
 * `el.setSectionState(GM_TOOLS, tools)`:
 *
 *   {
 *     host: true,     // this window hosts the table
 *     remote: false,  // this window is a GM's device at someone else's table
 *     players: [{ id, gm }],          // the campaign's paired players
 *     element: { id, name } | null,   // open here and shared: what Show to shows
 *     rolls: true,                    // the host knows roll requests
 *   }
 *
 * No state, no tools. What each window may do follows what the host lets
 * it: Show to is the spotlight command and Make or Revoke GM a campaign
 * update, both of which a GM's device may run through `/api/gm/call`;
 * removing someone is a command only the hosting window has.
 *
 * Pressing an action asks first, then emits `table-presence:<name>` on the
 * element for the page to carry out:
 *
 *   gm-show    { key, name, element, everyone }
 *   gm-roll    { key, name }
 *   gm-set-gm  { key, name, playerId, gm }
 *   gm-remove  { key, name, guest }
 *
 * each with `reply(text)` to show how it went on the card.
 */

import { defineCardAction } from "./presence/card-sections.js";
import { defineIcon } from "./presence/icons.js";

/** The section-state id the page hands its tools under. */
export const GM_TOOLS = "gm-tools";

const PLAYER_PREFIX = "player:";

/** A paired player's id from their roster key, or null (host, guests). */
export function playerIdOf(key) {
  return typeof key === "string" && key.startsWith(PLAYER_PREFIX)
    ? key.slice(PLAYER_PREFIX.length) || null
    : null;
}

/**
 * Which tools apply to `entry`, in header order, given the page's `tools`.
 * Pure, so the rules can be tested without a page.
 */
export function gmToolsFor(entry, tools) {
  if (!entry || !tools || (tools.host !== true && tools.remote !== true)) {
    return [];
  }
  // Nothing for yourself, the host, someone only last known (offline), or
  // the general conversation, which is nobody.
  if (entry.self || entry.stale || entry.general) return [];
  if (entry.key === "host" || entry.role === "host") return [];
  const out = [];
  // A GM already sees everything; Show to is for the people playing.
  if (tools.element && entry.role !== "gm") out.push("show-to");
  if (tools.rolls === true && entry.role !== "gm") out.push("ask-roll");
  // Only paired players can hold GM standing: a guest has no record (and
  // no device key) to grant it to. Role and record agree once the roster
  // has caught up; until then, neither is offered.
  const id = playerIdOf(entry.key);
  const record = id
    ? (Array.isArray(tools.players) ? tools.players : []).find(
        (p) => p && p.id === id,
      )
    : null;
  if (record) {
    // The phone app has no GM view, so it is not offered there.
    const could = record.gm !== true && record.playerApp !== true;
    if (entry.role === "player" && could) out.push("make-gm");
    if (entry.role === "gm" && record.gm === true) out.push("revoke-gm");
  }
  // Not reachable through /api/gm/call: the hosting window only.
  if (tools.host === true) out.push("remove");
  return out;
}

/** Action ids in the card registry, by tool. */
export const GM_ACTION_IDS = {
  "show-to": "gm-show-to",
  "ask-roll": "gm-ask-roll",
  "make-gm": "gm-make-gm",
  "revoke-gm": "gm-revoke-gm",
  remove: "gm-remove",
};

const CROWN =
  "M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z";

let registered = false;

/** Adds the GM's actions to the card. Safe to call more than once. */
export function registerGmCardActions() {
  if (registered) return;
  registered = true;

  // Lucide's, like the rest of the bubbles' icons.
  defineIcon("presentation", [
    "M2 3h20",
    "M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3",
    "m7 21 5-5 5 5",
  ]);
  defineIcon("crown-off", [CROWN, "M5 21h14", "m2 2 20 20"]);
  defineIcon("user-x", [
    "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2",
    "M5 7a4 4 0 1 0 8 0a4 4 0 1 0-8 0",
    "m17 8 5 5",
    "m22 8-5 5",
  ]);

  defineIcon("dices", [
    "M4 10h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z",
    "m17.92 14 3.5-3.5a2.24 2.24 0 0 0 0-3l-5-4.92a2.24 2.24 0 0 0-3 0L10 6",
    "M6 18h.01",
    "M10 14h.01",
    "M15 6h.01",
    "M18 9h.01",
  ]);

  const toolsOf = (ctx) => ctx.state(GM_TOOLS) ?? null;
  const applies = (tool) => (entry, ctx) =>
    gmToolsFor(entry, toolsOf(ctx)).includes(tool);

  defineCardAction(GM_ACTION_IDS["show-to"], {
    label: (entry, ctx) => {
      const element = toolsOf(ctx)?.element;
      return element
        ? `Show “${element.name}” to ${entry.name}`
        : `Show to ${entry.name}`;
    },
    icon: "presentation",
    when: applies("show-to"),
    // Not destructive, but it asks who: this person or everyone. The
    // element is fixed when asked, so a later click elsewhere cannot
    // change what gets shown.
    confirm: (entry, ctx) => {
      const element = toolsOf(ctx)?.element;
      if (!element) {
        return { text: "Open a shared element to show it.", choices: [] };
      }
      return {
        text: `Show “${element.name}” to…`,
        choices: [
          { id: "person", label: `Only ${entry.name}`, value: element.id },
          { id: "everyone", label: "Everyone", value: element.id },
        ],
      };
    },
    run: (entry, api, choice) =>
      api.emit("gm-show", {
        key: entry.key,
        name: entry.name,
        element: choice?.value ?? null,
        everyone: choice?.id === "everyone",
      }),
  });

  // The page asks what to roll in a dialog of its own.
  defineCardAction(GM_ACTION_IDS["ask-roll"], {
    label: (entry) => `Ask ${entry.name} for a roll`,
    icon: "dices",
    when: applies("ask-roll"),
    run: (entry, api) =>
      api.emit("gm-roll", { key: entry.key, name: entry.name }),
  });

  defineCardAction(GM_ACTION_IDS["make-gm"], {
    label: (entry) => `Make ${entry.name} a GM`,
    icon: "crown",
    when: applies("make-gm"),
    confirm: (entry) => ({
      text: `Make ${entry.name} a GM? Their devices get your whole campaign, editable, at the table.`,
      choices: [{ id: "yes", label: "Make GM", danger: true }],
    }),
    run: (entry, api) =>
      api.emit("gm-set-gm", {
        key: entry.key,
        name: entry.name,
        playerId: playerIdOf(entry.key),
        gm: true,
      }),
  });

  defineCardAction(GM_ACTION_IDS["revoke-gm"], {
    label: (entry) => `Revoke GM from ${entry.name}`,
    icon: "crown-off",
    when: applies("revoke-gm"),
    confirm: (entry) => ({
      text: `Revoke GM from ${entry.name}? Their devices go back to the player view at once.`,
      choices: [{ id: "yes", label: "Revoke GM", danger: true }],
    }),
    run: (entry, api) =>
      api.emit("gm-set-gm", {
        key: entry.key,
        name: entry.name,
        playerId: playerIdOf(entry.key),
        gm: false,
      }),
  });

  defineCardAction(GM_ACTION_IDS.remove, {
    label: (entry) => `Remove ${entry.name} from the table`,
    icon: "user-x",
    when: applies("remove"),
    confirm: (entry) => ({
      text: playerIdOf(entry.key)
        ? `Remove ${entry.name} from the table? Their devices go back to the join screen. As a paired player they can sit down again without the code; to stop that, remove them under Players in the table panel.`
        : `Remove ${entry.name} from the table? Their device goes back to the join screen, and they need the code to come back.`,
      choices: [{ id: "yes", label: "Remove", danger: true }],
    }),
    run: (entry, api) =>
      api.emit("gm-remove", {
        key: entry.key,
        name: entry.name,
        guest: !playerIdOf(entry.key),
      }),
  });
}
