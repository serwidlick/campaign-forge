# "You're up" and "you're next"

**Available on `development` · Planned 27 December 2026 · [Roadmap item 9](../../ROADMAP.md#daily-gm-tools)**

The GM presses **Next turn**. Bram's phone buzzes and shows **You're up, Bram**. Ayla's shows **You're next** and she starts choosing a spell. Neither had the encounter open.

The banner, buzz and settings are in the app and on the phone page, and are described in the [encounters guide](../encounters.md#turn-alerts). Automated tests cover the module and both clients. The [checks on real phones](#tests) are still to do.

## What happened before

- Every shared encounter reaches players live, with the round, the turn and the public combatants.
- A player learns it is their turn only by looking: a **Turn** label in the order, or "Your turn: drag your token to move" under the [battle map](../../src/features/battle/PlayerBoard.tsx).
- Nothing shows on other pages, nothing says who is next, and nothing buzzes.

## What players see

A slim banner at the top of the app and the phone page, on every page:

| State                                          | Banner                                | Buzz             |
| ---------------------------------------------- | ------------------------------------- | ---------------- |
| Their character acts now                       | **You're up, Bram**                   | Two short buzzes |
| Their character is next                        | **You're next, Bram**                 | One light buzz   |
| Tied on initiative with whoever acts           | **You're up, Bram**, for each of them | Two short buzzes |
| Their character is down, or it is someone else | None                                  | None             |

Tapping the banner opens the encounter. A small cross hides it until the next change. "You're up" stays until the turn moves on.

The banner uses the character's name, so a player with two characters knows which one. Players can turn off buzzing, or both alerts, on their own device. The banner is announced politely to screen readers and does not rely on colour.

## Limits to state in the guide

- **Only for shared encounters.** A private encounter sends players nothing, so it cannot alert them. While an encounter is private, the panel shows the GM "Players get turn alerts when you share this encounter."
- **The device must be awake.** A sleeping phone's page is not running. [Keeping devices awake](keep-devices-awake.md) covers the Android app.
- **Buzzing depends on the device.** Android supports it after the first touch on the page. iPhone browsers have no vibration, so they show the banner only.

## Design

### No new data from the host

Work everything out on the player's device from the public encounter it already has. This needs no protocol change, and it works with older hosts.

It is also the safe choice. If the host worked out "next" from the full order, a player who should be next but got no alert would learn that a hidden creature acts first. Using only the public order, the alert says nothing the shared page does not already show.

Add `src/lib/turn-alert.js`, a plain module with no imports that both the app and the phone page use. Give it the shared encounters and a function that says which characters belong to this player. It returns who is up and who is next, with a key made of encounter, round and combatant.

Rules:

1. Only encounters with status `running` count.
2. **Up** is the current public combatant, plus anyone standing with the same initiative. This matches `actingNow` in the [encounter model](../../src/features/encounters/encounter-model.ts) and `shares_turn` on the [host](../../src-tauri/src/table/share/battle.rs).
3. **Next** is the first standing public combatant after everyone who is up, wrapping to the start of the round. Someone who is up is never also next.
4. **When a hidden combatant acts, the host sends `turn: null`.** Then nobody is up, and the last "next" stays on screen without a new buzz. Do not pass `null` through `readEncounter` unguarded: it becomes 0 and would tell the first player in the order that they are up. `PlayerScreen` already works around this for the order view. Move that rule into the shared module.

### Buzz once, and only for a real change

- The first snapshot after opening the page, reconnecting or being paired sets the state with no buzz. A fight left running since last week must not buzz everyone as they sit down.
- Wait 700 ms for the turn to settle before buzzing. The GM often clicks **Next turn** several times. The banner itself updates at once.
- Buzz once for each key. Going **Back** and forward again within a round does not repeat it.
- Editing HP, moving a token or renaming a combatant changes nothing.
- If somebody goes from next to up, buzz again for up.
- While the game is paused for [safety](../playing-at-the-table.md#safety), hide the banner and stay silent. On resuming, show the current state without a buzz.
- After losing the host, hide the banner. An old "You're up" is worse than none.

If two shared encounters are running, show "up" before "next", then the most recently changed. More than one banner at a time is too much for a phone.

### Fitting in

Add `turn` and `next` patterns to [`haptics.js`](../../src/lib/presence/haptics.js) so the existing on/off setting applies. The banner shares the top strip with "The GM is showing…", with the turn below it if both are present. It appears for seated players only, never for GMs or on a TV display.

## Order of work

1. The shared module and its tests.
2. Banner, buzz and settings in the app.
3. The same on the phone page.
4. The GM's note on private encounters, and the guides for [encounters](../encounters.md) and [phones](../playing-at-the-table.md#phones-and-tablets).

## Tests

- **Module:** wrapping to a new round, downed combatants, ties, everyone tied, one combatant, two characters for one player, removal of the current combatant, a `null` turn, reordering and an ended encounter.
- **Timing:** five quick clicks give one buzz. A reconnect, a reload and a new pairing give none. A pause gives none, during it or after.
- **Privacy:** with a hidden creature between two players, compare what both devices show with the public page. Nothing may differ because of the hidden row.
- **Phone page:** the module is served under the page's content policy, and names are inserted as text.
- **On the connected Android phone and a phone browser:** run three rounds from another page and while typing a note. Check that the banner never moves the text being edited or takes the keyboard.

## As built

- [`turn-alert.js`](../../src/lib/turn-alert.js) decides who is up, who is next and when to buzz. [`turn-banner.js`](../../src/lib/turn-banner.js) draws the banner and the settings for both clients.
- While something is being typed, the banner lies over the page instead of taking a row, so the text stays where it is.
- The buzz setting had no switch before. The one behind the bell covers every buzz on the device, messages and games included.
- A PDF opened over the full window covers the banner. The phone still buzzes.

## Decision for the GM

**Should "you're next" buzz?** This plan uses one light buzz. If that proves distracting with six players, keep the banner and buzz only for "you're up".
