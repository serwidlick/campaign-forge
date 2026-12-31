# Initiative and roll requests

**Implemented here · checks by hand pending · 27 December 2026 · [Roadmap items 9 and 10](../../ROADMAP.md#daily-gm-tools)**

All five steps are built, with their Rust, loopback, frontend and browser tests. The [checks by hand](#tests) are still to do: timing four combatants against typing, a real Android phone, a screen reader and large text on a device. The guides are [Rolling initiative](../encounters.md#rolling-initiative) and [Rolls the GM asks for](../playing-at-the-table.md#rolls-the-gm-asks-for). The rest of this page is the plan as it was agreed.

Two details the plan left open: **Use** on a single late roll fills in the value without sorting, and a shared result names the character only to players who can see that page, otherwise the person.

The GM presses **Ask for initiative**. Each phone shows "Roll initiative for Ayla · d20 + 3". One player taps **Roll for me**. Another rolls a real die and types 17. The numbers appear beside the rows in the encounter. The GM presses **Use rolls and sort**, then **Start encounter**.

## What happens today

- The GM types every initiative value into the [encounter panel](../../src/features/encounters/EncounterPanel.tsx).
- The [dice tray](../../src/features/plugins/DiceTray.tsx) rolls on one device and sends nothing. The phone page has no tray.
- The [phone guide](../playing-at-the-table.md#phones-and-tablets) already says players see "roll requests". No code does this. Correct the sentence now if this plan is not next.

## Asking for rolls

**Initiative.** In an encounter, **Ask for initiative** covers every combatant that is a character with an owner at the table. The GM sees who will be asked and can untick anyone. Rows that already have a value, or a roll that is waiting or not used yet, start unticked. **Roll for the rest** fills blank rows for creatures and one-offs on the GM's device, using `initiativeBonus` or 0. It works with no table running.

The encounter can still be private. The request shows only the character's own name and the words "Roll initiative". It never names the encounter, the other combatants or how many there are.

**Any other roll.** From the Table panel or a person's card, choose **Ask for a roll**. The GM types a label such as "Perception", the dice (`d20` unless changed), who rolls and who sees the results:

- **Only me**, the default. Each player sees their own result.
- **Everyone.** Each result appears at the table as it arrives.
- **Hidden from the player.** The host rolls and the player sees "Sent to the GM". Typing a result is not offered.

A target number stays out of the request. The GM can write it in a private box that never leaves the GM's devices.

## Answering

The request is a card at the bottom of the app and the phone page, above the bubbles. It never covers the page or takes the keyboard. It has three parts:

- **Roll for me.** The host rolls, so the GM knows the die was not made up on the phone. The modifier is filled in from the 5e sheet and can be changed. Other systems start at 0. **Advantage** and **Disadvantage** appear for a single d20.
- **Type my total.** For real dice. The number typed includes the modifier.
- **Not now.** Folds the card into a small button. The GM still sees them as waiting.

A typed total can be corrected until the GM uses it or closes the request. A roll by the host is final unless the GM presses **Ask again**. The GM's list marks each result **rolled in the app** or **typed**.

Someone with two characters gets a line for each. Someone on two devices answers once, and the other device updates.

## Design

### Results never write to the encounter by themselves

The GM usually has the encounter open and unsaved for a moment at a time. If the host wrote initiative into the same file, the two saves would collide and raise a conflict in the middle of a fight. Instead:

1. Answers wait in memory on the host.
2. The open encounter shows each one beside its row, matched by combatant ID.
3. **Use rolls and sort** applies them through `patchCombatant` and `sortByInitiative` in the [encounter model](../../src/features/encounters/encounter-model.ts) as one edit, saved like any other.

If the GM typed a value after asking, keep it and show the roll next to it. Late answers wait to be used one by one, so the order never changes mid-turn without the GM asking for it.

Requests and results are never written to disk, so a host restart loses them. The GM asks again. Initiative already used is in the file.

### On the host

Add `server/rolls.rs` with a `RollHub`, modelled on [`safety_rounds.rs`](../../src-tauri/src/table/server/safety_rounds.rs): state behind a mutex and a `watch` revision that wakes the sockets.

- What each viewer receives is decided in a new `share/rolls.rs`, as the [project rules](../../CLAUDE.md) require. A player gets their own requests, their own results and any results shared with everyone. A GM gets everything.
- Address people by roster key and check ownership with `can_edit_sheet` when asking and again when answering. If a sheet changes hands or a device is paired again, the old request closes.
- `Command::RollAnswer` carries the seat epoch, request, target, a random submission ID and either a typed total or a modifier with normal, advantage or disadvantage. Repeating a submission after a reconnect counts once.
- Roll with the operating system's randomness and the same limits as [`dice.js`](../../src/lib/dice.js): up to 20 dice, 2 to 1,000 sides, no d66. Keep a shared set of test cases for both parsers.
- Limit labels to 60 characters, modifiers and typed totals to sensible ranges, open requests to 20 and answers with the existing `Rate`. Treat labels as plain text everywhere.
- Asking, closing and **Ask again** are commands for the hosting window and for a second GM through `gm_call`.

Put an optional `rolls` field in `TableChange`, sent on the first frame and whenever that viewer's part changes. An answer to a GM-only request must not wake other players' sockets with an empty frame, because its timing would show that somebody answered.

**Older versions.** An older host closes the socket when it gets a command it does not know. Clients may answer only after receiving a `rolls` frame. Add `rollsV1` to `JoinRequest`, so the GM's list can say "Ayla's app needs an update" rather than wait for an answer that cannot come.

### On players' devices

Write the card once as a plain module, as [`table-safety.js`](../../src/lib/table-safety.js) is, and use it in the app and the phone page. Use the `notice` buzz when a request arrives. While the game is paused for [safety](../playing-at-the-table.md#safety), hold new cards and buzzes until it resumes. Displays and second GMs get no card.

## Order of work

1. **Roll for the rest**, on the GM's device only. Small, and useful with no table.
2. Host hub, sharing rules and initiative requests in the app and the phone page.
3. Other rolls, with **Only me** and **Everyone**.
4. **Hidden from the player** and **Ask again**.
5. Guides: [encounters](../encounters.md), [playing at the table](../playing-at-the-table.md) and the roadmap.

## Tests

- **Rust:** a player never receives another person's request, a GM-only result, the target number, the encounter's name or a hidden result. Answers for someone else's character, a closed request or an old epoch are refused. A repeated submission counts once. Test the dice limits and the kept die for advantage.
- **Frontend:** using rolls keeps values the GM typed, keeps the current turn when sorting, saves once and handles a combatant deleted while waiting. Rolling for the rest leaves filled rows alone.
- **Browser and loopback:** answer from the app and the phone page, drop the connection before the reply arrives and check for one result. Join an old client and an old host.
- **By hand:** four combatants, the Android phone and a phone browser. Time initiative from asking to starting and compare it with typing. Check the card with a screen reader, with large text and while a note is being written.

## Not included

A saved roll history, 3D dice, attack and damage automation, applying damage to HP, and sending results to a TV. Scenes already have their own [dice result](../playing-at-the-table.md#track-progress-dates-and-dice) layer.
