# Campaign Forge feature plans

The [roadmap](../../ROADMAP.md) lists what version 0.8.0 has and what comes next. For step-by-step instructions, use the [campaign guide](../README.md). This index covers features that had a written plan. Many of the features in 0.8.0 did not, and are described in the guide and the roadmap only.

## Feature plans

| Plan                                                            | Implementation status                                                                                                              | Next work                                                                                        |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| [GM-controlled screens](screen-mode.md)                         | Available. Pair up to eight displays and present maps, pictures or handouts on one or all of them.                                 | Verify live updates and recovery on physical TVs with different resolutions.                     |
| [Scenes](scenes.md)                                             | Available. Save layouts offline, swap items, explore maps and edit a scene live.                                                   | Test the new [session controls](../playing-at-the-table.md#run-a-session) with two physical TVs. |
| [Scene item quality](scene-item-quality.md)                     | Available. Eleven foreground item types have editor controls, host checks and private preview workflows.                           | Rehearse the mixed encounter and video scene on two physical displays.                           |
| [Scenes from preparation to play](scene-workflows.md)           | Available. Recovery, editing, playlists, [motion](scene-performance.md), tabletop tools and presentation.                          | Measure the real displays and check Wi-Fi loss, reconnect and emergency blanking.                |
| [Scene audio and video](scene-media.md)                         | Local preparation, routing, mixing, video, coordinated playback and [desktop YouTube import](scene-media-import.md) are available. | Verify authorised online import, physical TV timing, sustained playback and Wi-Fi recovery.      |
| [Visual cues for scenes](scene-visual-cues.md)                  | Available. Repeated effects and Together groups play on one overlay.                                                               | Follow the [shared overlay plan](shared-visual-overlay.md) and verify physical TVs over Wi-Fi.   |
| [Effect library and creator](effect-library.md)                 | Browse, create and reuse campaign effects. Combine cue rows in a Together group.                                                   | Test independent copies of a custom effect alongside Waves.                                      |
| [Faster media preparation](scene-media-performance.md)          | Indexed review, reuse, per-track timing and adaptive encoding are available. Remuxing is experimental.                             | Verify physical displays and decide which compressed streams can be shared.                      |
| [5e character sheets and PDF import](character-sheet-import.md) | Implemented. Synthetic import, storage, React and paired browser checks cover the reported issues.                                 | Verify the original character files and a physical phone when available.                         |
| [Command palette](command-palette.md)                           | Proposed. Existing page search covers names, tags and notes.                                                                       | Use the new page retry controls when adding Ctrl+K or Cmd+K and GM commands.                     |
| [Campaign and handout exports](campaign-and-handout-exports.md) | Proposed. Campaign backups contain private material.                                                                               | Start with a printable public handout and PDF, then add recaps, arcs and an offline HTML folder. |
| [Map fog of war](map-fog-of-war.md)                             | Available. The host renders saved reveals for compatible players and screens.                                                      | Verify device recovery. Future public exports need their own filtered output tests.              |

## Local table reliability

Three plans keep a table on the local network running when something goes wrong. Build them in this order. The third needs the first step of the recovery plan, which gives the host an identity that clients can check.

| Plan                                              | Implementation status                                                                                                             | Next work                                                                           |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| [Recover after a host restart](table-recovery.md) | Proposed. A restart sends every player back to the join form.                                                                     | Add the host's identity, then return paired devices, then add **Resume table**.     |
| [Keep devices awake](keep-devices-awake.md)       | Built and checked on an Android phone. The hosting computer stays awake, and so does a seated Android player's phone if they ask. | Run the checks by hand: Windows sleep and battery, macOS and Linux.                 |
| [Follow network changes](network-changes.md)      | Partly built. The panel, QR code and phone page handle it.                                                                        | Try it on two real networks. Finding the table in the app waits for table recovery. |

## Combat on players' devices

Neither plan depends on the other. Both work better once player screens stay awake. Turn alerts are the smaller of the two and need nothing new from the host.

| Plan                                             | Implementation status                                                   | Next work                                                              |
| ------------------------------------------------ | ----------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| ["You're up" and "you're next"](turn-alerts.md)  | Available. A banner and a buzz on every page, in the app and on phones. | Run three rounds on the Android phone and in a phone browser.          |
| [Initiative and roll requests](roll-requests.md) | Proposed. The GM types every initiative value.                          | Add **Roll for the rest**, then initiative requests, then other rolls. |

## Engineering work

The [Now playing controls plan](now-playing-controls.md) covers the running scene controls, private TV copies, and safeguards for switching between prepared scenes.

The [scene playback unification plan](scene-playback-unification.md) describes the current format and playback protocol for Scenes, Screens, Audio and Cues, with an offline upgrade and recovery checks for existing campaigns.

The [project structure plan](project-structure.md) tracks work on playback consistency, library refreshes, editor navigation and shared storage rules. The [architecture guide](../architecture.md) describes where each responsibility belongs.

## Delivery order

1. **Verify current presentation.** Begin with [scene reliability](scene-workflows.md#phase-1-reliability). Follow the [pairing guide](../playing-at-the-table.md#pair-each-screen), [present a map or image](screen-mode.md#show-a-map-or-image-directly) and run the [two-screen example](scenes.md#one-evening-at-the-table). Check that a disconnect stops queued updates and that an unsaved layout survives losing its last live copy.
2. **Protect drafts before adding shortcuts.** Check failed reads, pane changes and unsaved work. The palette can then open [screen controls](screen-mode.md#available-on-development) or a saved scene in the editor without publishing anything.
3. **Reuse the public renderer for exports.** Start with handouts, comparing private previews to the public output with hosting turned off. This work can proceed independently of the palette.
4. **Keep protected maps private across versions.** [Map tools](../../ROADMAP.md#foundations) and [host-rendered fog](map-fog-of-war.md) are available. Repeat the legacy-host checks on release builds and verify each new output before enabling it.

## Public content rules

Keep [share.rs](../../src-tauri/src/table/share.rs) responsible for each output and use Rust storage for reads. A GM preview may explain omissions privately. Only approved fields and rendered bytes belong in the result.

- **Check identity.** Read all candidate files before the normal index chooses between duplicate IDs. Block ambiguous selections and dependencies. Check each page, child, mention and asset independently.
- **Screens follow GM choices.** A visible layer can use a private or restricted page. Placed tokens and selected turn names follow the encounter’s own controls. Keep hidden and restricted rows off the TV. Require a verified reveal shared with everyone for fogged maps. Check indirect links and map details against the whole table.
- **Player access and exports follow page sharing.** Showing a scene grants no page or download access. Check each player’s own permissions. For group exports use `viewer = None` and exclude private pages, author-only notes, named audiences and malformed restrictions.
- **Parse the original body once.** [Player sharing and screen handouts](../../src-tauri/src/table/share/markdown.rs) select the same Markdown section. Use the original document for each new output. Ignore headings in fenced code and honour valid indented closing headings. An absent section means the whole body with a warning. A present section contributes only its contents, even when empty. Block ambiguous boundaries.
- **Resolve mentions before removing links.** Player sharing replaces the entire mention with neutral text when the viewer cannot open its target. For exports, apply that rule to the whole table. A public page omitted by choice may keep its label. Escape text and exclude raw HTML, remote resources, local paths and unapproved fields.
- **Check the source of each image.** Look for aliases of protected files across all raw elements, even private ones, retained map fields after a kind change and document attachments. Check file identity and digest. Use fresh static images with neutral names, no metadata or extra frames and only permitted pixels. Omit any image that cannot be rendered safely.
- **Recheck before delivery.** Bind approval to the campaign, GM authority, selected IDs, dependencies, relevant source revisions, recipients and image digests. Revalidate on the host before sending or publishing. A change to player access alone leaves an unchanged scene on screen. If the host cannot verify or renew the picture, clear affected displays and require a fresh preview.

Use the same test campaign for screens and exports. Include a fenced example before a real `## Players know`, a secret after an indented closing heading, an empty public section, a restricted mention, a malformed audience and a portrait that points to a covered map. Compare transmitted bytes and exported files, then change a permission or image after preview. Verify that a separately selected private portrait can appear on the TV while remaining absent from player downloads and group exports. Neither output may disclose the fixture secrets. A [campaign backup](../your-files.md#backups-and-cloud-drives) must still preserve the originals.

## Existing table design notes

- [LAN connections and live updates](table-communication.md)
- [Players and presence](table-roster.md)
- [Table messages](table-messages.md)
- [Table games](table-games.md)
