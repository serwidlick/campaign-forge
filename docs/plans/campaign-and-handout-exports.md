# Campaign and handout exports

**Proposed · 13 December 2026 · [Roadmap item 16](../../ROADMAP.md#exports-and-recovery)**

A GM can print a letter, save a session recap or an arc as a PDF, or give the group a folder they can browse offline. Everything in the export must be suitable for **everyone at the table**. The desktop host can prepare it without starting a table.

For a complete, restorable campaign, use [Back up now](../your-files.md#backups-and-cloud-drives). Keep that ZIP private because it contains GM notes, conversations and recently deleted files. Keep the backup and player export actions separate.

## What the GM chooses

| Entry point                               | Result                                                                                                                                     |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **Export handout** on an element          | Title, kind and player-facing text for that element. Include an eligible portrait if selected.                                             |
| **Export recap** on a session             | Session number, date and player-facing body. Offer shared journal entries scoped to this session as optional additions.                    |
| **Export arc** on an arc                  | Arc introduction followed by its shared sessions in play order. Default to played sessions and let the GM include planned ones explicitly. |
| **Export player campaign** in the sidebar | A static HTML folder with an index grouped by kind, one page per included element and local assets. Allow the GM to deselect pages.        |

1. Commit focused fields on blur and wait for [`flushCampaignSaves`](../../src/stores/campaign-store.ts). Stop on unresolved conflicts. Explain private or restricted selections and offer to open sharing settings. Export never changes sharing or a live screen.
2. Preview the exact pages and assets in order. Show omissions, redactions and whole-body warnings to the GM outside the printable area. Disable confirmation when the selection is empty.
3. Confirm **Print / Save as PDF** or **Save HTML folder**. Explain that existing copies remain readable after permissions change. Cancelling leaves the campaign and earlier exports intact.

## One source for preview and output

Use the [public content rules](README.md#public-content-rules) shared with [screen mode](screen-mode.md). Call [share.rs](../../src-tauri/src/table/share.rs) locally with `viewer = None`. The Rust storage layer supplies files and image bytes. No export step starts a server, requests a LAN asset or needs a player session.

- **Selection.** Scan once per validation pass. Detect duplicate IDs before [the normal index](../../src-tauri/src/storage/elements.rs) chooses a copy. Block ambiguous selections and dependencies until the GM reconciles them. Follow [`sessionsOfArc`](../../src/features/sessions/session-model.ts) ordering. Check each session, journal entry and attachment independently. Exclude named audiences, malformed restrictions and author-only notes.
- **Text.** Extract the player section once from the original Markdown and keep its status. Ignore example headings inside fences and honour valid indented closing headings. An explicitly empty section stays empty. Only a genuinely absent section permits the whole body with a warning. Withhold ambiguous pages. Include only the fields listed above. Keep beats, GM stats, unknown frontmatter and paths out of the output.
- **Mentions.** Resolve targets by ID before stripping links. Replace private, restricted or unresolved references with neutral text, including their labels, which may contain a secret name. Keep plain visible labels for deselected public pages. Link included pages with relative URLs in HTML.
- **Images.** Check for aliases of protected originals across the entire campaign, including private maps and retained fields after a kind change. Reject those portraits. Re-encode approved portraits as static rasters with neutral filenames and no source metadata. Omit animated images. Preview the actual output bytes. Omit protected maps with a warning until the [local masking renderer](map-fog-of-war.md) can provide safe pixels and public overlays. A Document handout includes its public notes only.

Bind the preview to the campaign ID and path, ordered selection, content versions, permissions, linked targets, image digests and any reveal revisions. Revalidate from disk immediately before opening the print dialogue or staging HTML. For HTML, repeat the check just before publishing. Require a fresh preview on any mismatch or read error. Changes after the print job reaches the operating system cannot recall it.

## Delivery sequence

1. **Preview and print a handout.** Register desktop-only [commands](../../src-tauri/src/commands.rs) in [lib.rs](../../src-tauri/src/lib.rs) and wrap them in [tauri.ts](../../src/lib/tauri.ts). Use a dedicated print view under `src/features/exports/` with print CSS. Escape text and suppress raw HTML, embedded URLs and external resources in every output. Wait for fonts and images to load.
2. **Add recaps and arcs.** Reuse the preview with a page list, optional journal selections and page breaks between sessions. Keep headings with their first paragraph and repeat table headers across sheets. Show an empty state if all children are excluded.
3. **Write the offline campaign.** Add `src-tauri/src/storage/exports.rs` to produce `index.html`, local CSS, `pages/<id>.html` and an assets directory. Validate IDs as unique safe filenames. Ship no scripts, credentials or raw Markdown. Stage beside a new destination outside the campaign. Reject links or junctions back into the source. Publish without overwriting or merging. Remove staged output on cancellation or failure.

## Release checks

- Compare preview, print and HTML for a fenced `## Players know` example before a real section, an indented private heading, an empty section, a renamed private mention and a shared arc with hidden children. Search all bytes and filenames for private fixture values.
- Export offline with a portrait containing private JPEG metadata and a second portrait pointing to a protected map. Inspect the encoded files. After masking ships, verify covered pixels are absent with no table running.
- Test pending saves, empty selection and cancellation. After preview, introduce conflicting copies of an ID, revoke a child, replace an image in place or fail a write. Verify that no new export appears and earlier exports survive.
- Print a long recap with a table, Unicode text and a wide map on Windows, macOS and Linux. Inspect the PDF for clipping and local paths. Move the HTML folder to another machine, disconnect the network and open the index without Campaign Forge installed.
