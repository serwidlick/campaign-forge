# GM-controlled screen mode

**Partly implemented · 13 December 2026 · [Roadmap item 20](../../ROADMAP.md#playing-together) · [Scenes](scenes.md)**

A GM should be able to show the party a map, picture or clue without exposing the rest of the workspace. For a quick reveal, choose the content and a display. For a prepared encounter, [compose a scene](scenes.md) and switch it in when the party arrives.

## Available on development

[PR #60](https://github.com/serwidlick/campaign-forge/pull/60) added the [screen controls](../playing-at-the-table.md#controlling-tvs-and-projectors) in `bcbcbdc`. The first version supports quick messages and public text handouts. Pictures, map images, PDF pages and scenes are proposed below.

| Address                 | Purpose                                                                                                                          |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `/`                     | Players browse shared content. **Show to players** offers an optional spotlight and leaves TVs alone.                            |
| `/gm`                   | An authorised GM can prepare and present from a second device. The hosting computer remains responsible for access and delivery. |
| `/screen` or `/screen/` | A TV or projector displays only its approved content. A browser on the same network is enough.                                   |

- **Pair.** Open **Screen**, use the selected table address or scan its QR code and enter the six-digit room code. Preserve leading zeroes, the address scheme and port. Even a discoverable table requires the code. The GM checks the matching phrase and presses **Allow** within the two-minute pairing window. The TV starts blank and can enter full screen.
- **Add screens.** Pair up to eight TVs one at a time. **Add screen** leaves existing displays alone. Pick a numbered TV or **All screens**. Only approved displays in the reviewed set receive a group presentation. A replacement must be approved separately.
- **Present.** Commit focused edits, wait for saves and stop on conflicts. Preview the public text privately. A missing public heading triggers a whole-body warning. Check the destination and choose **Show**. Each TV acknowledges its own revision after painting. Use **Previous** and **Next** on an individual TV because text pagination depends on display size.
- **Clear.** **Blank** clears the selected TV and **Blank all** clears every approved TV. Both keep pairings. **Disconnect** ends one pairing. **Replace screen** waits for the old display's clear receipt or permission expiry before reopening that slot. Keep the warning about a possibly frozen TV until dismissed.
- **Keep preparing.** Quick messages live only in memory. Opening another page, preparing a replacement or changing the player spotlight leaves the current display alone. The GM status bar stays available with the Table panel closed.

## Show a map or image directly

**Proposed next milestone.** Put **Show on screen…** beside a map, a character portrait and an element picture. In **Screen**, offer **Map**, **Image** and **Portrait** alongside messages and handouts. Use this flow without creating a scene or changing the source's sharing settings.

1. Select a source and a numbered screen or **All screens**. Show which displays will change and what they currently show. If nothing is paired, allow private preparation and offer **Connect a screen**.
2. Start at **Fit** on a neutral background. Show the exact public render with no editor chrome. For a map, offer **Move**, **Zoom**, **Reset view** and a toggle for permitted shared annotations. Use the saved source, independent of the map editor's current pan, draft tools and GM-only markers.
3. Adjust the view privately with drag, keyboard or zoom buttons. Frame in image-relative coordinates. Preview each distinct destination aspect ratio. For a group, fit the same approved frame on every TV and letterbox unused space. Never silently crop a map to fill a different TV.
4. Choose **Show on Screen 2** or **Show on all screens**. Keep the previous valid picture until the replacement can be displayed. Report **Sending**, **On screen**, failed or unconfirmed per TV. A group is complete only when every intended TV has acknowledged its revision.
5. To focus on a doorway, adjust a private copy of the live map and choose **Update on Screen 2**. Leave the other TVs alone. **Save as scene** preserves the source and framing for later. It never writes a map edit or assigns a future TV.

A GM who only wants a portrait should be able to select it, preview it and show it in one visit. The [Scenes workspace](scenes.md#run-and-swap-during-play) adds arrangements, multiple layers and fast item swaps.

## Screen media library

Use existing campaign sources by element ID and role, such as a character's portrait or a map's base image. Offer **Import picture** for loose artwork that has no world-bible page. The Rust storage layer copies it into the campaign and gives it a stable media ID. Keep the original under `assets/screen/` with a GM-only record under `screen-media/<id>.md`. A scene stores the media ID. Neither a filename nor a local path identifies a scene item.

- A new import starts private. The GM reviews the image and explicitly marks it **Available for screens** before presentation. Bind that permission to the reviewed file digest. A file replaced in place becomes private again until explicitly reapproved, even if the name and dimensions match. Exclude these files and their aliases from player asset routes and exports. Show every scene using an item before deletion. Removing its permission clears affected live presentations and marks saved references unavailable.
- A campaign page must already be visible to everyone. Restricted or malformed audiences stay blocked. Never let a private or protected source bypass that rule through an imported copy, portrait, linked document or alternate path. Check file identity and digest against campaign assets, including private and reclassified elements. Block duplicates with conflicting permissions.
- Start with bounded static PNG and JPEG imports. Correct orientation before re-encoding. Reject remote URLs, animated files, unsupported formats and oversized decodes with an actionable GM message. Preserve the originals in private backups. Do not create a permanent cache of rendered frames.

## Rendering and delivery

Use one Rust rendering path for a direct picture, a map and every [scene](scenes.md) item. Authorise with [share.rs](../../src-tauri/src/table/share.rs) and the [public content rules](README.md#public-content-rules). The same renderer must work for offline GM preparation.

1. Resolve every visible dependency from disk. Apply the saved map reveal and remove unapproved overlays before framing. A shared map without fog can be shown with eligible shared annotations. Block a protected map until the [fog renderer](map-fog-of-war.md#what-leaves-the-host) can supply a verified result. Never substitute a raw base image.
2. Render the final composition on the host. Flatten onto an opaque background and encode a fresh static image without metadata. No hidden RGB values may survive in transparent pixels. Never send covered pixels, hidden layers, full-resolution originals, local paths, map geometry, page IDs or GM notes. Clipping an original in CSS would disclose the rest of it. Limit decoded pixels, layer count, concurrent renders and in-memory frame bytes.
3. Bind the preview proof to the campaign, controller, exact paired devices, revisions, resolved sources and digests, effective audiences, viewports, layer order, visible text, annotations, reveal state and rendered output. Invalidate it on any relevant change. Revalidate the entire target set after rendering and before committing. A failed validation changes no TV.
4. Extend the existing authenticated poll response with an opaque frame reference. Fetch the bytes separately with the display credential, current revision and same-origin checks. Return `Cache-Control: no-store`. Recheck authorisation at fetch time. Scope every reference to one approved TV and revision, even when several TVs share rendered bytes. Keep credentials out of URLs and logs. Permit only `img-src blob:` for the TV image in its content security policy. Fetch with the existing same-origin restriction and display a local object URL. Revoke references and release object URLs on clear, replacement or expiry.
5. Advertise media support and the display dimensions when polling. Older or incompatible TVs keep text support. Identify incompatible targets before Show and block the group operation until the GM picks a compatible destination. A resized TV may fit the approved frame within its new bounds. It cannot request additional source pixels.

## Pairing and access

The [host implementation on development](https://github.com/serwidlick/campaign-forge/blob/bcbcbdc/src-tauri/src/table/server/screen.rs) uses a separate, same-origin long poll for each display. It rate-limits room-code attempts and issues a memory-only credential after a valid code. Until approval, the credential permits waiting for that pairing only. It never creates a player seat or grants access to the library, raw assets or GM commands. Use HTTPS throughout on a secure table and require the TV to trust the certificate.

A TV's credential selects its session. A screen number is a GM-facing label. Reusing that number must never revive a previous credential or approval. Reloading, an expired pairing, a campaign switch or a host restart requires fresh approval.

## Keeping controllers in sync

The GM workspace polls status every two seconds and on focus. The host tracks the hosting epoch, individual revisions, target set, presentation source, page and last acknowledgement. Preserve the existing typed commands and stale-response checks. A TV learns nothing about other screens.

For scenes, keep the saved layout, the GM's working copy and each TV's live snapshot separate. Revalidate GM authority and source permissions after slow work. A later Blank, replacement, disconnect or loss of access wins over a queued render. Cancel a timed-out Show before treating a status read as confirmation. Never send private previews or future scenes to the TV for preloading.

## Failure and recovery

The current screen poll targets a four-second interval, including validation. Keep display permission to **15 seconds at most** from the start of the TV request on its monotonic clock. Check content, audience, controller and media bytes before renewing, even without a watcher event. A download or paint cannot extend a lease. Reject replayed replies, late decodes and acknowledgements from earlier revisions.

Clear on connection loss, expiry, render failure, page hide or revocation. Reconnect with a fresh authenticated snapshot. Require a fresh preview after a changed, missing or inaccessible source. Unrelated edits and saving another layout leave valid displays alone. Track dependencies across direct displays and scenes. If a portrait becomes private, blank every TV using it and leave unrelated TVs alone.

Acknowledge clearing only after removing the previous frame. Show **Clear unconfirmed** until acknowledgement or expiry. Expiry alone cannot prove that a frozen screen cleared or recall a screenshot.

**Fog is the one automatic visual update.** Only a successful, deliberate **Apply to map** may refresh the reveal on live views of that map. Record the verified old and new reveal revisions with the save. Recompute permitted pixels and overlays separately for each approved composition and viewport. Recheck the other dependencies and controller, screen and presentation revisions. Withhold renewal of the old frame during the update. If permission expires first, cancel the render, clear and require another preview. Any other source change requires a fresh preview. A newer Blank or replacement always wins.

## Delivery and acceptance

| Milestone                  | Evidence required                                                                                                                                                                                                                                                                              |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Existing text and controls | Retain room-code, HTTPS, host and remote GM, public-section, two-TV isolation, timeout and recovery tests. Exercise a real LAN with two physical displays and a player. Check 720p and 1080p, spotlight isolation, revoked GM access and Wi-Fi loss.                                           |
| Pictures and portraits     | Show one public portrait and one approved standalone image. Render with the real TV content security policy. Inspect bytes for metadata and hidden pixels. Test private aliases and reapproval after replacement. Revoke access or change the file in place during preview, fetch and renewal. |
| Direct maps                | Show a shared map without fog. Verify shared annotations, fit, zoom, movement, reset and independent views on two TVs. Confirm a protected map cannot fall back to the original.                                                                                                               |
| Prepared scenes            | Run the [two-TV walkthrough](scenes.md#one-evening-at-the-table). Exercise a swap, partial device failure, group membership change, a late image after Blank and a slow render racing a newer scene.                                                                                           |
| Protected maps             | Inspect a two-colour fixture for hidden pixels and annotations. Apply a reveal to multiple live views. Repeat during renewal, after a concurrent edit and while another GM blanks a screen.                                                                                                    |
| Later formats              | Add one rendered PDF page and public turn order separately. Never send a whole PDF, private initiative entries or GM combat notes.                                                                                                                                                             |

The [table guide](../playing-at-the-table.md#controlling-tvs-and-projectors) describes current behaviour. Update it with each delivered milestone.
