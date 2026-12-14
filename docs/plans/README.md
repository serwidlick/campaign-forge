# Campaign Forge feature plans

The [roadmap](../../ROADMAP.md) tracks progress against [development at `bcbcbdc`](https://github.com/serwidlick/campaign-forge/commit/bcbcbdc8621ecf8cb0e7193b345d9f8529e34ab1). The [user guide](../README.md) covers existing features. Screen pairing and text presentation are available. The plans below distinguish existing controls from proposed additions.

## Feature plans

| Plan                                                            | First usable milestone                                                                                            | What follows                                                                          |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| [Command palette](command-palette.md)                           | Find a page with Ctrl+K or Cmd+K and open it in the main or a side column.                                        | Run GM commands, search notes and open screen controls.                               |
| [GM-controlled screens](screen-mode.md)                         | Available now. Pair up to eight TVs. Show a message or handout on one or all from the host or a remote GM.        | Show a portrait, picture or map directly. Frame the view privately before presenting. |
| [Scenes](scenes.md)                                             | Prepare and save a layout of maps, pictures and text offline. Preview and send it to one or all approved screens. | Swap a single item during play, save a variant and refresh authorised map reveals.    |
| [Campaign and handout exports](campaign-and-handout-exports.md) | Preview and print a public handout or save it as a PDF.                                                           | Export recaps, arcs and an offline HTML campaign.                                     |
| [Map fog of war](map-fog-of-war.md)                             | Reveal an entrance, save and reopen the map. Verify that players receive only the revealed pixels.                | Brush and polygon editing, screen and export support.                                 |

## Delivery order

1. **Protect existing work.** Keep regression coverage for unsaved drafts, Markdown sharing boundaries and the [current multi-screen controls](screen-mode.md#available-on-development). Verify them on a real network with multiple displays.
2. **Extend public rendering in Rust.** Reuse the screen handout checks for offline [exports](campaign-and-handout-exports.md). Add a shared image renderer for portraits, imported pictures and public maps without fog. Test the same public output on a TV and with the LAN listener stopped.
3. **Present media directly.** Make it possible to [show one map or image](screen-mode.md#show-a-map-or-image-directly) without saving a layout. Verify framing, privacy and independent control of two TVs.
4. **Build Scenes.** Start with the [private editor](scenes.md#build-a-scene-before-play). Reuse the renderer for complete compositions. Add targeted presentation, scene changes and one-item swaps. Keep the current live picture independent from saved changes.
5. **Add protected maps.** Complete [roadmap item 6](../../ROADMAP.md#foundations) and verify older hosts keep protected originals private. Enable [host-rendered fog](map-fog-of-war.md) for direct presentation, scenes and exports only after each output passes its privacy tests.

The [command palette](command-palette.md) can be built independently. Its first screen command should open the existing controls. Add scene search when the editor is ready. Printing text handouts can also proceed independently of the visual editor.

## Public content rules

A shared TV and a file handed to the group have the same audience. Keep [share.rs](../../src-tauri/src/table/share.rs) responsible for deciding what everyone may see. Call it directly with `viewer = None` and use Rust storage for reads. A GM preview may explain omissions privately. Only approved fields and rendered bytes belong in the result.

- **Check identity and audience.** Read all candidate files before the normal index chooses between duplicate IDs. Block ambiguous selections and dependencies. Check each page, child, mention and asset independently. Exclude private pages, author-only notes, named audiences and malformed restrictions.
- **Parse the original body once.** Today `player_body` scans lines. An example heading inside a fence can start a section and an indented heading can fail to end it. Recognise real Markdown headings outside code, including valid closing headings. Carry the result through preview and delivery. An absent section means the whole body with a warning. A present section contributes only its contents, even when empty. Block ambiguous boundaries.
- **Resolve mentions before removing links.** A private name can survive as plain text today. Replace the entire mention with neutral text for private, restricted or unresolved targets. A public page omitted by choice may keep its label. Escape text and exclude raw HTML, remote resources, local paths and unapproved fields.
- **Check the source of each image.** Look for aliases of protected files across all raw elements, even private ones, retained map fields after a kind change and document attachments. Check file identity and digest. Use fresh static images with neutral names, no metadata or extra frames and only permitted pixels. Omit any image that cannot be rendered safely.
- **Recheck before delivery.** Bind approval to the campaign, GM authority, selected IDs, dependencies, source versions, audiences and image digests. Revalidate on the host before sending or publishing. On mismatch stop, clear the affected presentation and request a new preview.

Use the same test campaign for screens and exports. Include a fenced example before a real `## Players know`, a secret after an indented closing heading, an empty public section, a restricted mention, a malformed audience and a portrait that points to a covered map. Compare transmitted bytes and exported files, then change a permission or image after preview. Neither output may disclose the fixture secrets. A [campaign backup](../your-files.md#backups-and-cloud-drives) must still preserve the originals.

## Existing table design notes

- [LAN connections and live updates](table-communication.md)
- [Players and presence](table-roster.md)
- [Table messages](table-messages.md)
- [Table games](table-games.md)
