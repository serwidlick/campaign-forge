# Campaign Forge roadmap

This roadmap covers [development at `f0175fd`](https://github.com/serwidlick/campaign-forge/commit/f0175fdcacfa8c4b451bdb260a1874f62ce53389) and the fixes in this checkout. **Available** means present on development. Installed versions may differ. See the [user guide](docs/README.md) and [published builds](https://github.com/serwidlick/campaign-forge/releases).

## What comes next

The [project structure plan](docs/plans/project-structure.md) tracks playback consistency, library reads, scene editing, screen controls and media recovery. See the [architecture guide](docs/architecture.md) for the responsibilities of each module.

[Screens](docs/plans/screen-mode.md) and [Scenes](docs/plans/scenes.md) support live presentation. The [six-phase scene plan](docs/plans/scene-workflows.md) delivered live copy recovery, playlists, reusable layouts, [measured motion improvements](docs/plans/scene-performance.md), protected maps and presentation controls. [Scene audio and video](docs/plans/scene-media.md) are in this checkout. The optional [desktop YouTube importer](docs/plans/scene-media-import.md) still needs a live service test. Complete the [two-display acceptance checks](docs/plans/screen-mode.md#delivery-and-acceptance) on a LAN with a browser and the Android TV app. Verify recovery after Wi-Fi loss during a live edit.

[Visual cues](docs/plans/scene-visual-cues.md) include titles, focus rings, edge warnings, approved cards and map highlights. **Cues** organises up to 12 effects into reusable groups. **Now playing** can start them together, including repeated effects, on one display or a group. Each cue keeps its own timing and stop control. A cue can play a linked sound, run on Show or follow a public turn change. Physical display timing remains open.

Use the new page navigation and retry controls when adding the [command palette](docs/plans/command-palette.md). Reuse the screen handout checks for [player exports](docs/plans/campaign-and-handout-exports.md). Keep [fog of war](docs/plans/map-fog-of-war.md) maps out of public file exports until the exporter uses the same host renderer.

The [feature plans](docs/plans/README.md) give the delivery order, shared privacy rules and acceptance tests. The numbers below preserve earlier roadmap references. They do not set a release date.

## Foundations

| Item                          | Status    | Current behaviour and remaining work                                                                                                                                          |
| ----------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Themes and character roles | Available | Choose a [theme](docs/getting-started.md#themes) per device and distinguish [player characters and NPCs](docs/world-bible.md#creating-a-character).                           |
| 2. Markdown preservation      | Partial   | [Source mode](docs/world-bible.md#writing) preserves complex syntax. Player sharing and TV handouts use the same Markdown boundaries. Extend rich-editor round-trip coverage. |
| 3. Frontend tests             | Partial   | Node tests now cover failed page changes, late reads, campaign asset switching, phone notes and 5e spell slots. Extend coverage of map geometry and editor interactions.      |
| 4. Folder changes             | Partial   | The app watches campaign files and reports competing edits. Detect image replacement in place and refresh dependent views even when the Markdown is unchanged.                |
| 5. Recover deleted pages      | Available | [Recently deleted](docs/your-files.md#recently-deleted) restores elements. Opening a campaign clears entries older than 30 days.                                              |
| 6. Separate map tools         | Available | Leaflet setup, tool state, the sidebar and image import are separate from [fog editing](docs/maps.md#fog-of-war).                                                             |

## Daily GM tools

| Item                                                                    | Status    | Current behaviour and remaining work                                                                                                                                                                                           |
| ----------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 7. [Command palette](docs/plans/command-palette.md)                     | Planned   | Failed reads keep the current layout and offer a retry. Add Ctrl+K or Cmd+K, keyboard focus controls and GM commands.                                                                                                          |
| 8. Full-text search                                                     | Available | [In notes](docs/world-bible.md#finding-things) shows body matches with excerpts in the filtered list. It works offline without the assistant.                                                                                  |
| 9. [Encounters](docs/encounters.md)                                     | Available | Link fights to session beats. Track turns, HP and conditions. Players can move their tokens on a grid during their turn. Shared battle boards still require a map without fog.                                                 |
| 10. Dice                                                                | Partial   | Scenes can show a chosen dice result. A general roller, inline rolls, history and optional table broadcasts remain open.                                                                                                       |
| 11. [5e creature stat blocks](docs/world-bible.md#creature-stat-blocks) | Available | The stat block holds traits and actions. Encounters use HP, AC and the Dexterity modifier. Generic campaigns can use plain Markdown.                                                                                           |
| 18. Assistant session helpers                                           | Partial   | [The assistant](docs/assistant.md) accepts manual prompts, supports stopping a response and estimates cost. Add shortcuts for recaps, player knowledge and completed beats, plus a campaign spend limit.                       |
| 19. Keyboard and accessibility                                          | Partial   | Existing [shortcuts](docs/getting-started.md#keyboard-and-mouse-habits-worth-learning) cover core interactions. Audit focus order, theme contrast, button labels and keyboard access. Include a shortcut guide in the palette. |

## Playing together

[Sharing](docs/playing-at-the-table.md#what-players-see) supports named audiences, preview by player and a private default for malformed restrictions. The host withholds ambiguous sections and hides inaccessible Markdown mentions. Check the [public content rules](docs/plans/README.md#public-content-rules) before adding any new shared output.

| Item                                                   | Status    | Current behaviour and remaining work                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------ | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 12. Player contributions                               | Partial   | [Notes](docs/playing-at-the-table.md#notes) save to the campaign. [Chat](docs/playing-at-the-table.md#messages) lasts for the session. Promoting a note to a journal entry and broadcasting rolls remain open.                                                                                                                                                 |
| 13. [Map fog of war](docs/plans/map-fog-of-war.md)     | Available | Draw and preview a reveal, then apply it to eligible players and screens. The host masks artwork and filters annotations. Test real device reconnects.                                                                                                                                                                                                         |
| 14. Browser access                                     | Available | Players can [join by phone](docs/playing-at-the-table.md#phones-and-tablets) or use the Android app. A paired GM can [work in a browser](docs/playing-at-the-table.md#from-a-browser-with-nothing-installed) at `/gm`.                                                                                                                                         |
| 15. Instant handouts                                   | Partial   | [Show to players](docs/playing-at-the-table.md#showing-something-to-everyone) offers an existing page. Scenes can show an approved picture or cropped PDF page. Sending either directly to player devices remains open.                                                                                                                                        |
| 20. [GM-controlled screens](docs/plans/screen-mode.md) | Available | [Pair up to eight TVs](docs/playing-at-the-table.md#controlling-tvs-and-projectors) from the installed app or a browser. Present to one or all. This checkout adds sound tests, per-screen speaker settings, coordinated starts and emergency audio controls.                                                                                                  |
| 21. [Scenes](docs/plans/scenes.md)                     | Available | [Prepare layouts](docs/playing-at-the-table.md#prepare-and-switch-scenes) offline, [queue scenes privately](docs/playing-at-the-table.md#run-a-session), present from Now playing, reveal maps and edit live. This checkout adds [approved local soundtracks, effects, video and live mixing](docs/plans/scene-media.md). Physical TV acceptance remains open. |

## Exports and recovery

| Item                                                                           | Status    | Current behaviour and remaining work                                                                                                                                      |
| ------------------------------------------------------------------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 16. [Campaign and handout exports](docs/plans/campaign-and-handout-exports.md) | Planned   | Preview and print public handouts, recaps and arcs, save as PDF and export a browsable offline HTML folder.                                                               |
| 17. [Campaign snapshots](docs/your-files.md#backups-and-cloud-drives)          | Available | **Back up now** creates an unencrypted ZIP. Keep it private. The host can enable a reminder before play. Restore by extracting into a new folder and checking the result. |

## Outside the current scope

- Hosted accounts, a central campaign server and built-in cloud sync. Campaign folders stay under the GM’s control.
- A general-purpose virtual tabletop beyond [encounter battle maps](docs/encounters.md#battle-map).
- Additional rulesets while the generic templates and 5e tools still need work.
