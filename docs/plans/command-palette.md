# Command palette and quick switcher

**Proposed · 13 December 2026 · [Roadmap item 7](../../ROADMAP.md#daily-gm-tools)**

A GM running an encounter wants to check the harbourmaster’s notes without losing the turn order. They press **Ctrl+K**, type `harb`, highlight **Harbourmaster Ivel · Character** and press **Ctrl+Enter**. The notes open beside the encounter. The list filter and the fight stay in place.

## Prerequisite — safe page changes

The [campaign store](../../src/stores/campaign-store.ts) now waits for a successful read and a final draft save before replacing an editor. **Retry opening page** reuses the original destination. The [navigation tests](../../tests/navigation.test.mjs) cover failed reads, fourth-pane eviction and delayed replies. Keep the following behaviours when connecting the palette.

1. Have `navigate(id, { pane })` report the actual destination and whether it opened, failed or was cancelled. Keep the current editors mounted while reading the target. Only reuse a pane with a successfully loaded page.
2. Before committing the change, recheck the campaign ID and path, GM access, current request and target ID. Ignore stale responses. Commit selection, loaded content and pane order together, then persist the layout. On failure keep the previous layout and offer **Retry** with the original destination.
3. For a main result, switch [BibleScreen](../../src/features/bible/BibleScreen.tsx) to the elements view after success, even if the page was already selected behind the table, graph, import panel or calendar settings. Preserve the list filter and focus the visible reader. If the page was in a side pane, remove that duplicate.
4. For a side result, focus an existing copy or append a pane without changing the main view. Reveal the reader if the target is already the main selection. With no main selection, open there instead. At three side panes, replace the oldest only after its edits are safe and the new page is ready. Drop its cached entry on eviction.

## Opening and choosing

Mount one palette in [BibleScreen](../../src/features/bible/BibleScreen.tsx) for the local GM and connected remote GMs. Provide a visible **Find pages and commands** button with the platform shortcut. A browser can reserve a key combination, so the button must support the entire workflow. Keep GM results out of player preview, player clients and the shared screen.

| Input                            | Result                                                                                |
| -------------------------------- | ------------------------------------------------------------------------------------- |
| Ctrl+K or Cmd+K                  | Open with an empty query and focus the input. Show open pages and available commands. |
| Text                             | Search page names across all kinds and show matching commands in a separate group.    |
| `>` followed by text             | Search commands only. A bare `>` lists all available commands.                        |
| Up or Down                       | Move the active row and keep it in view.                                              |
| Enter or click                   | Open the selected page in the main column or run the command.                         |
| Ctrl/Cmd+Enter or Ctrl/Cmd+click | Open a page alongside. Ignore this modifier shortcut on commands.                     |
| Escape                           | Cancel, restore the previous focus and preserve the editor selection.                 |

Use a labelled modal dialog with a combobox, grouped listbox and active descendant. Keep focus inside the dialog, announce result counts and provide a visible empty state. Ignore shortcut activation during text composition or key repeat. Respect an existing modal, mention picker or nested control that already handled the shortcut. Offer **Keyboard shortcuts** in the command list, starting with these bindings.

## Finding pages

Build a pure matcher under `src/features/bible/` over the campaign store’s `ElementSummary[]`. Normalise case, accents and whitespace for comparison while displaying the original names. Rank exact names first, then prefixes, word starts, substrings and ordered character matches with fewer gaps. Break ties by name, kind and stable ID. Show the kind and, for duplicates within a kind, the relative path. Limit the initial list to 30 pages with a way to show more.

Recompute when summaries change. Preserve the highlighted ID across renames. If it disappears, clear the selection and require a fresh choice. Keep queries in memory only. The existing **In notes** results already search bodies and highlight excerpts. Offer **Search notes for “…”** to transfer the query to the Everything list and reuse that search. Typing in the palette should perform no file reads, network requests or new Rust calls.

## Command routing

Define commands with stable IDs, labels, aliases, availability checks and callbacks. Recheck availability when invoked. Route actions through existing UI handlers so their normal safeguards still apply.

| Command                               | Behaviour                                                                                                                           |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| New character, location or other kind | Call `startNew` with the chosen kind and role and focus the name field. Submitting the existing form confirms creation.             |
| Open timeline or graph                | Switch the existing Bible view.                                                                                                     |
| Host table or manage table            | Open `HostPanel`. The host chooses broadcast and backup options there. Remote GMs can open table controls but cannot start hosting. |
| Toggle assistant                      | Call `toggleAgent` without sending a prompt.                                                                                        |
| Switch theme                          | List `THEMES` and call `useThemeStore.setTheme` for this device.                                                                    |
| Open screen controls                  | Open the authorised [screen controls](screen-mode.md#available-on-development) without changing a TV.                               |
| Open scene                            | Find a saved [scene](scenes.md) by its private name and open it privately in Scenes. Preview and Show remain separate GM actions.   |

## Protect unfinished work

Opening the palette commits blur-only fields. Before a command replaces or closes a panel, await `flushCampaignSaves()` while the controls remain mounted. Block double activation and recheck for edits made during a slow read. If saving fails, keep the view and focus its recovery controls. Cancel pending actions and clear the palette on campaign change, loss of GM access or disconnect.

- **Creation form.** Keep the draft name, kind and character role together, independent of the active list filter. **Search notes** can then switch to Everything without turning a player character into an NPC. Disable further creation commands until submission or cancellation.
- **Scenes.** Ask the [scene editor](../../src/features/scenes/leave.ts) before leaving a draft. Respect **Save**, **Discard** and **Stay**. Searching for another layout must never publish it or start a live edit.
- **Local drafts.** Unfinished [map drawings](../../src/features/map/MapPanel.tsx) and an [unsent assistant prompt](../../src/features/agent/AgentPane.tsx) live outside the save queue. Ask affected panels before unmounting them, including during pane eviction. Default to **Stay** and return focus to the draft. **Discard and continue** takes effect only when the destination is ready. Never send a prompt or apply a drawing implicitly.

## Delivery and acceptance

1. **Navigation first.** Extend [navigation tests](../../tests/navigation.test.mjs) with delayed saves, stale reads, repeated activation and failed main and fourth-pane reads. Verify selection, editor content and persisted layout survive failure. Retry must read again and succeed. Test main and fallback navigation from each view that hides the reader.
2. **Search and creation.** Test accented names, fuzzy ordering, duplicate titles, action-only queries and revoked permissions. Confirm a body-only term appears through **Search notes** while a partially named player character retains its role and name in a generic campaign.
3. **GM commands.** Attempt to evict a pane containing an unfinished route and close the assistant with an unsent prompt. Check **Stay**, failed loading and explicit discard. Test keyboard and pointer use, focus return, contrast, announcements and player preview on desktop and a remote GM browser. Document the shortcuts in [the world bible guide](../world-bible.md).
