/**
 * Inviting people to your game from their card: a header action on the
 * presence bubbles' person card (presence/card-sections.js), shown while
 * you sit in a waiting room with a seat to spare and they are a player who
 * is not in it yet. Pressing it emits `table-presence:game-invite`
 * {key, name, reply}; the games controller sends the invitation as a table
 * message and answers on the card.
 *
 * The controller hands the card what it knows with
 * `el.setSectionState(GAME_INVITES, { room })`: the room you can invite
 * to (`{ id, game, seats }`), or null, and `rules`, the message rules
 * this device was told: an invitation is a message, so the action is not
 * offered for someone you may not message.
 */

import { defineCardAction } from "../presence/card-sections.js";
import { defineIcon } from "../presence/icons.js";
import { canInvite } from "./lobby.js";

export { canInvite };

/** The section-state id the controller hands its room under. */
export const GAME_INVITES = "game-invites";

export const INVITE_ACTION = "game-invite";

let registered = false;

export function registerGameCardActions() {
  if (registered) return;
  registered = true;
  // Lucide's dices, like the rest of the bubbles' icons.
  defineIcon("dices", [
    "M4 10h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z",
    "m17.92 14 3.5-3.5a2.24 2.24 0 0 0 0-3l-5-4.92a2.24 2.24 0 0 0-3 0L10 6",
    "M6 18h.01",
    "M10 14h.01",
    "M15 6h.01",
    "M18 9h.01",
  ]);
  defineCardAction(INVITE_ACTION, {
    label: (entry) => `Invite ${entry.name} to your game`,
    icon: "dices",
    when: (entry, ctx) => {
      const known = ctx.state(GAME_INVITES);
      return canInvite(entry, known?.room, {
        me: ctx.me,
        rules: known?.rules,
      });
    },
    run: (entry, api) =>
      api.emit("game-invite", { key: entry.key, name: entry.name }),
  });
}
