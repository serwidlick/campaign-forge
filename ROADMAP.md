# Campaign Forge roadmap

Reviewed on 13 December 2026 against [development at `bcbcbdc`](https://github.com/serwidlick/campaign-forge/commit/bcbcbdc8621ecf8cb0e7193b345d9f8529e34ab1). **Available** means present on that branch. Installed versions may differ. See the [user guide](docs/README.md) for instructions and [Releases](https://github.com/serwidlick/campaign-forge/releases) for published builds.

## What comes next

Extend [screen mode](docs/plans/screen-mode.md) with direct image and map presentation. Reuse that renderer in [Scenes](docs/plans/scenes.md) so a GM can prepare layouts, switch scenes and change one item during play. Keep protected maps unavailable until [fog of war](docs/plans/map-fog-of-war.md) is safe to publish.

Continue the [command palette](docs/plans/command-palette.md), Markdown safeguards and [player exports](docs/plans/campaign-and-handout-exports.md) alongside this work.

The [feature plans](docs/plans/README.md) give the delivery order, shared privacy rules and acceptance tests. The numbers below preserve earlier roadmap references. They do not set a release date.

## Foundations

| Item                          | Status    | Current behaviour and remaining work                                                                                                                                                                                                                |
| ----------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Themes and character roles | Available | Choose a [theme](docs/getting-started.md#themes) per device and distinguish [player characters and NPCs](docs/world-bible.md#creating-a-character).                                                                                                 |
| 2. Markdown preservation      | Partial   | [Source mode](docs/world-bible.md#writing) preserves complex syntax, escapes and unusual headings. Extend round-trip tests and handle fenced examples, indented headings and empty public sections consistently across editor, preview and sharing. |
| 3. Frontend tests             | Partial   | `pnpm test` runs Node tests in CI for areas including navigation, saves, Markdown, calendars and the live table. Add coverage for failed page changes, map geometry and derived 5e values.                                                          |
| 4. Folder changes             | Partial   | The app watches campaign files and reports competing edits. Detect image replacement in place and refresh dependent views even when the Markdown is unchanged.                                                                                      |
| 5. Recover deleted pages      | Available | [Recently deleted](docs/your-files.md#recently-deleted) restores elements. Opening a campaign clears entries older than 30 days.                                                                                                                    |
| 6. Separate map tools         | Planned   | Extract the Leaflet lifecycle, drawing tools, side panels and image import. Verify coordinates, distance, area and travel time before item 13.                                                                                                      |

## Daily GM tools

| Item                                                                    | Status    | Current behaviour and remaining work                                                                                                                                                                                           |
| ----------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 7. [Command palette](docs/plans/command-palette.md)                     | Planned   | Protect drafts and preserve the current layout on failed reads. Then add Ctrl+K or Cmd+K, side-column navigation and GM commands.                                                                                              |
| 8. Full-text search                                                     | Available | [In notes](docs/world-bible.md#finding-things) shows body matches with excerpts in the filtered list. It works offline without the assistant.                                                                                  |
| 9. [Encounters](docs/encounters.md)                                     | Available | Link an encounter to a session beat. Track initiative, turns, HP and conditions in the encounter file and share the turn order.                                                                                                |
| 10. Dice                                                                | Backlog   | The sheet explains [what to roll](docs/world-bible.md#what-to-roll). A general roller, inline rolls, history and optional table broadcasts remain open.                                                                        |
| 11. [5e creature stat blocks](docs/world-bible.md#creature-stat-blocks) | Available | The stat block holds traits and actions. Encounters use HP, AC and the Dexterity modifier. Generic campaigns can use plain Markdown.                                                                                           |
| 18. Assistant session helpers                                           | Partial   | [The assistant](docs/assistant.md) accepts manual prompts, supports stopping a response and estimates cost. Add shortcuts for recaps, player knowledge and completed beats, plus a campaign spend limit.                       |
| 19. Keyboard and accessibility                                          | Partial   | Existing [shortcuts](docs/getting-started.md#keyboard-and-mouse-habits-worth-learning) cover core interactions. Audit focus order, theme contrast, button labels and keyboard access. Include a shortcut guide in the palette. |

## Playing together

[Sharing](docs/playing-at-the-table.md#what-players-see) supports named audiences, preview by player and a private default for malformed restrictions. Review section boundaries and private link labels before adding shared outputs. The [public content rules](docs/plans/README.md#public-content-rules) cover cases a GM must be able to trust on a TV or in a permanent copy.

| Item                                                   | Status    | Current behaviour and remaining work                                                                                                                                                                                   |
| ------------------------------------------------------ | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 12. Player contributions                               | Partial   | [Notes](docs/playing-at-the-table.md#notes) save to the campaign. [Chat](docs/playing-at-the-table.md#messages) lasts for the session. Promoting a note to a journal entry and broadcasting rolls remain open.         |
| 13. [Map fog of war](docs/plans/map-fog-of-war.md)     | Planned   | Current sharing exposes the complete base image. After item 6, mask pixels on the host, filter annotations and protect originals from older clients and duplicate references.                                          |
| 14. Browser access                                     | Available | Players can [join by phone](docs/playing-at-the-table.md#phones-and-tablets) or use the Android app. A paired GM can [work in a browser](docs/playing-at-the-table.md#from-a-browser-with-nothing-installed) at `/gm`. |
| 15. Instant handouts                                   | Backlog   | [Show to players](docs/playing-at-the-table.md#showing-something-to-everyone) offers an existing page to its audience. Sending a standalone image or one rendered PDF page is still open.                              |
| 20. [GM-controlled screens](docs/plans/screen-mode.md) | Partial   | [Pair up to eight TVs](docs/playing-at-the-table.md#controlling-tvs-and-projectors) and show text on one or all from the host or a remote GM. Add portraits, standalone pictures and maps with zoom and movement.      |
| 21. [Scenes](docs/plans/scenes.md)                     | Planned   | Prepare reusable layouts offline. Show a scene on a selected TV or all approved screens. Swap one item or switch the whole scene while other displays keep their content.                                              |

## Exports and recovery

| Item                                                                           | Status    | Current behaviour and remaining work                                                                                                                                      |
| ------------------------------------------------------------------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 16. [Campaign and handout exports](docs/plans/campaign-and-handout-exports.md) | Planned   | Preview and print public handouts, recaps and arcs, save as PDF and export a browsable offline HTML folder.                                                               |
| 17. [Campaign snapshots](docs/your-files.md#backups-and-cloud-drives)          | Available | **Back up now** creates an unencrypted ZIP. Keep it private. The host can enable a reminder before play. Restore by extracting into a new folder and checking the result. |

## Outside the current scope

- Hosted accounts, a central campaign server and built-in cloud sync. Campaign folders stay under the GM’s control.
- A general-purpose virtual tabletop with tokens and grid combat. The map and encounter tracker remain separate tools.
- Additional rulesets while the generic templates and 5e tools still need work.
