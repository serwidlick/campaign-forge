# Campaign Forge feature plans

The [roadmap](../../ROADMAP.md) tracks progress on [development at `b237cce`](https://github.com/serwidlick/campaign-forge/commit/b237cce16bd8db3fdfb2ef9a8189b32df3306bc4). For step-by-step instructions, use the [campaign guide](../README.md). New work marked **Implemented here** is in this checkout. Installed versions may differ.

## Feature plans

| Plan                                                            | Implementation status                                                                                                                             | Next work                                                                                           |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| [GM-controlled screens](screen-mode.md)                         | Available. Pair up to eight displays and present maps, pictures or handouts on one or all of them.                                                | Verify live updates and recovery on physical TVs with different resolutions.                        |
| [Scenes](scenes.md)                                             | Available. Save layouts offline, swap items, explore maps and edit a scene live.                                                                  | Test the new [session controls](../playing-at-the-table.md#run-a-session) with two physical TVs.    |
| [Scene item quality](scene-item-quality.md)                     | Implemented here. Eight item types have editor controls, host checks and private preview workflows.                                               | Rehearse the mixed encounter and video scene on two physical displays.                              |
| [Scenes from preparation to play](scene-workflows.md)           | Available. Recovery, editing, playlists, [motion](scene-performance.md), tabletop tools and presentation.                                         | Measure the real displays and check Wi-Fi loss, reconnect and emergency blanking.                   |
| [Scene audio and video](scene-media.md)                         | Local preparation, routing, mixing, video, coordinated playback and [desktop YouTube import](scene-media-import.md) implemented in this checkout. | Verify authorised online import, physical TV timing, sustained playback and Wi-Fi recovery.         |
| [Visual cues for scenes](scene-visual-cues.md)                  | This checkout supports repeated effects and Together groups on one overlay.                                                                       | Follow the [shared overlay plan](shared-visual-overlay.md) and verify physical TVs over Wi-Fi.      |
| [Effect library and creator](effect-library.md)                 | Browse, create and reuse campaign effects. Combine cue rows in a Together group.                                                                  | Test independent copies of a custom effect alongside Waves.                                         |
| [Faster media preparation](scene-media-performance.md)          | Indexed review, reuse, per-track timing and adaptive encoding in this checkout. Remuxing is experimental.                                         | Verify physical displays and decide which compressed streams can be shared.                         |
| [5e character sheets and PDF import](character-sheet-import.md) | Implemented. Synthetic import, storage, React and paired browser checks cover the reported issues.                                                | Verify the original character files and a physical phone when available.                            |
| [Command palette](command-palette.md)                           | Proposed. Existing page search covers names, tags and notes.                                                                                      | Protect drafts during navigation, then add Ctrl+K or Cmd+K, side-column navigation and GM commands. |
| [Campaign and handout exports](campaign-and-handout-exports.md) | Proposed. Campaign backups contain private material.                                                                                              | Start with a printable public handout and PDF, then add recaps, arcs and an offline HTML folder.    |
| [Map fog of war](map-fog-of-war.md)                             | Available. The host renders saved reveals for compatible players and screens.                                                                     | Verify device recovery. Future public exports need their own filtered output tests.                 |

## Engineering work

The [Now playing controls plan](now-playing-controls.md) covers the running scene controls, private TV copies, and safeguards for switching between prepared scenes.

The [scene playback unification plan](scene-playback-unification.md) describes the current format and playback protocol for Scenes, Screens, Audio and Cues, with an offline upgrade and recovery checks for existing campaigns.

The [project structure plan](project-structure.md) tracks work on playback consistency, library refreshes, editor navigation and shared storage rules. The [architecture guide](../architecture.md) describes where each responsibility belongs.

## Delivery order

1. **Verify current presentation.** Begin with [scene reliability](scene-workflows.md#phase-1-reliability). Follow the [pairing guide](../playing-at-the-table.md#pair-each-screen), [present a map or image](screen-mode.md#show-a-map-or-image-directly) and run the [two-screen example](scenes.md#one-evening-at-the-table). Check that a disconnect stops queued updates and that an unsaved layout survives losing its last live copy.
2. **Protect drafts before adding shortcuts.** Check failed reads, pane changes and unsaved work. The palette can then open [screen controls](screen-mode.md#available-on-development) or a saved scene in the editor without publishing anything.
3. **Reuse the public renderer for exports.** Start with handouts, comparing private previews to the public output with hosting turned off. This work can proceed independently of the palette.
4. **Keep protected maps private across versions.** [Map tools](../../ROADMAP.md#foundations) and [host-rendered fog](map-fog-of-war.md) are in this checkout. Repeat the legacy-host checks on release builds and verify each new output before enabling it.

## Public content rules

A shared TV and a file handed to the group have the same audience. Keep [share.rs](../../src-tauri/src/table/share.rs) responsible for deciding what everyone may see. Call it directly with `viewer = None` and use Rust storage for reads. A GM preview may explain omissions privately. Only approved fields and rendered bytes belong in the result.

- **Check identity and audience.** Read all candidate files before the normal index chooses between duplicate IDs. Block ambiguous selections and dependencies. Check each page, child, mention and asset independently. Exclude private pages, author-only notes, named audiences and malformed restrictions.
- **Parse the original body once.** The [screen handout renderer](../../src-tauri/src/table/share/handout.rs) already parses Markdown. General player sharing still uses the line-based `player_body`, which can mistake a fenced example for a real section or miss an indented closing heading. Recognise real Markdown headings outside code, including valid closing headings. Carry the result through preview and delivery. An absent section means the whole body with a warning. A present section contributes only its contents, even when empty. Block ambiguous boundaries.
- **Resolve mentions before removing links.** A private name can survive as plain text in general player sharing. Replace the entire mention with neutral text for private, restricted or unresolved targets. A public page omitted by choice may keep its label. Escape text and exclude raw HTML, remote resources, local paths and unapproved fields.
- **Check the source of each image.** Look for aliases of protected files across all raw elements, even private ones, retained map fields after a kind change and document attachments. Check file identity and digest. Use fresh static images with neutral names, no metadata or extra frames and only permitted pixels. Omit any image that cannot be rendered safely.
- **Recheck before delivery.** Bind approval to the campaign, GM authority, selected IDs, dependencies, source versions, audiences and image digests. Revalidate on the host before sending or publishing. On mismatch stop, clear the affected presentation and request a new preview.

Use the same test campaign for screens and exports. Include a fenced example before a real `## Players know`, a secret after an indented closing heading, an empty public section, a restricted mention, a malformed audience and a portrait that points to a covered map. Compare transmitted bytes and exported files, then change a permission or image after preview. Neither output may disclose the fixture secrets. A [campaign backup](../your-files.md#backups-and-cloud-drives) must still preserve the originals.

## Existing table design notes

- [LAN connections and live updates](table-communication.md)
- [Players and presence](table-roster.md)
- [Table messages](table-messages.md)
- [Table games](table-games.md)
