# Campaign Forge feature plans

The [roadmap](../../ROADMAP.md) tracks progress against [development at `f60b29c`](https://github.com/serwidlick/campaign-forge/commit/f60b29cafebd46b4e57c5597b4974d50eb1f617e). The [user guide](../README.md) covers existing features. These four proposals describe work still to build.

## Proposed work

| Plan                                                            | First usable milestone                                                                              | What follows                                                                |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| [Command palette](command-palette.md)                           | Find a page with Ctrl+K or Cmd+K and open it in the main or a side column.                          | Run GM commands, search notes and open screen controls.                     |
| [GM-controlled screen](screen-mode.md)                          | Join `/screen` on a TV with the room code and GM approval. Show or blank a message or text handout. | Control the display from a second GM device and present portraits and maps. |
| [Campaign and handout exports](campaign-and-handout-exports.md) | Preview and print a public handout or save it as a PDF.                                             | Export recaps, arcs and an offline HTML campaign.                           |
| [Map fog of war](map-fog-of-war.md)                             | Reveal an entrance, save and reopen the map. Verify that players receive only the revealed pixels.  | Brush and polygon editing, screen and export support.                       |

## Delivery order

1. **Protect existing work.** Add regression tests for failed page changes, unsaved drafts and Markdown sharing boundaries. Fix the failures and run these tests in CI before adding new ways to navigate or publish.
2. **Build the palette.** Start with page search and safe navigation, then add commands. Add **Open screen controls** once those controls exist.
3. **Prepare public content in Rust.** Implement the rules below. Test with the LAN listener stopped so the same logic works for desktop exports and hosted screens.
4. **Connect one screen.** Start with pairing, a quick message, paged text, **Blank** and recovery after disconnect. Then add control from an authorised GM browser.
5. **Print and export.** Use the same content for preview, print and offline HTML. Leave protected maps out until the renderer is ready.
6. **Separate the map tools, then add fog.** Complete [roadmap item 6](../../ROADMAP.md#foundations), prove older hosts keep protected originals private and test the masked output before enabling publication.
7. **Extend the screen and exports.** Add portraits and maps. Verify hidden pixels and annotations stay out of every output, including thumbnails.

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
