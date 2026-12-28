# GM-controlled screen mode

**Core features on [development at `b237cce`](https://github.com/serwidlick/campaign-forge/commit/b237cce16bd8db3fdfb2ef9a8189b32df3306bc4) · 14 December 2026 · [Roadmap item 20](../../ROADMAP.md#playing-together) · [Scenes](scenes.md)**

A GM can show a map, picture or clue on one TV while another keeps showing a letter. The [table guide](../playing-at-the-table.md#controlling-tvs-and-projectors) covers the controls. This plan records how the screens work, what to verify and which outputs remain planned.

## Available on development

[PR #60](https://github.com/serwidlick/campaign-forge/pull/60) introduced multi-screen control. [PR #61](https://github.com/serwidlick/campaign-forge/pull/61) added the scene editor, media, live editing and the installed receiver. [PR #62](https://github.com/serwidlick/campaign-forge/pull/62) added layer backgrounds and improved preview, layout and live update handling.

[PR #64](https://github.com/serwidlick/campaign-forge/pull/64) added paged text clues, cancelled pending live edits on leaving the controls and improved checks for changed artwork and unsaved copies. [PR #68](https://github.com/serwidlick/campaign-forge/pull/68) added the six [scene workflow phases](scene-workflows.md#implementation-and-verification) including recovery, session controls and [measured movement changes](scene-performance.md).

| Address                 | Purpose                                                                                                                            |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `/`                     | Players browse shared content. **Show to players** offers a spotlight and leaves TVs alone.                                        |
| `/gm`                   | An authorised GM can prepare and present from a second device. The hosting computer controls access and delivery.                  |
| `/screen` or `/screen/` | A browser on the same network displays the approved content. The installed app also offers **Join as screen** on its welcome page. |

- **Pair.** In **Scenes**, choose **Connect a screen**. While hosting, you can also open **Manage screens**. Select the table in the installed app, or scan the QR code or open the screen URL and press **Join this table**. Typing the six-digit room code, with any leading zeroes, works too. Keep the address scheme and port. Check the screen number and matching phrase, then choose **Allow screen** within two minutes. The TV starts blank.
- **Add screens.** Pair up to eight TVs one at a time. **Add screen** leaves existing displays alone. Pick a numbered TV or **All screens**. Only displays in the reviewed group receive the presentation. A replacement needs separate approval.
- **Present text.** Choose **Go to scene editor** after pairing. Add a **Text** item for a clue or a **Handout** for a campaign page, including a private page. **Preview as pages** accepts one visible handout or one plain text clue of up to 2,000 characters. Review the whole body if the handout lacks a recognised **Players know** heading. Choose **Show**, then use **Previous** and **Next** in **Manage screens** for each TV. Page counts depend on the display size.
- **Clear.** **Blank** clears the selected TV and **Blank all** clears every approved TV. Both keep pairings. **Disconnect** ends one pairing. **Replace screen** waits for the old display's clear receipt or permission expiry before reopening that slot. A warning about a possibly frozen TV stays visible until dismissed.

## Show a map or image directly

1. Open a map or a page with a portrait and choose **Show on screen…**. This opens a one-item scene in the private editor. You can also add a **Map**, **Portrait** or **Image** in **Scenes**. Presenting requires no saved layout. If nothing is paired, use **Private preview** or **Connect a screen**.
2. Choose **Arrange** to position the frame. **Fit** shows the whole image and **Fill** crops it. Each layer has a **Solid** or **Transparent** background. Under **Shared map details**, the GM can toggle **Pins**, **Routes** and **Territories** independently for each map layer. With fog, the host limits them to the saved reveal.
3. Switch to **Interact** to pan, zoom, reset the view or follow a map location. Following a linked page opens it privately for the GM. A nested map replaces the map in the frame. Framing changes leave the campaign map intact.
4. Select a numbered screen or **All screens**. Preview the public picture at each destination aspect ratio and check what it will replace. Choose **Show on Screen 2** or **Show on all screens**. TVs fit the same frame and letterbox spare space. A group presentation is confirmed when every selected TV has acknowledged its revision.
5. To change the view privately, stay in the private editor, adjust the map and preview the replacement. For immediate updates choose **Now playing**. Closing it keeps the last picture on the TV. **Save scene** keeps the layout for later without assigning a TV.

The [Scenes workspace](scenes.md#run-and-swap-during-play) also supports layered arrangements, swaps, a live pointer and separate drafts for a saved scene and its live copy.

## Screen media library

Campaign maps and portraits use stable element IDs and roles. For loose artwork, choose **Media → Import files** on the host or **Pictures → Import picture** as a remote GM. [Rust storage](../../src-tauri/src/storage/scenes/media.rs) assigns a media ID, keeps the original under `assets/screen/` and writes a private record to `screen-media/<id>.md`. The scene stores the ID. Private backups include these files.

[Audio and video](scene-media.md) use playback copies made with **Prepare for scenes**. The GM previews the selected destinations. After Show, compatible displays buffer silently and switch together when ready. The host can send silent video to every screen and its soundtrack to just one. Playback has its own receipts and command sequence. A picture redraw leaves its timeline alone. Use **Now playing** to pause or adjust it, **Stop all audio** to silence it or **Blank** to clear the selected display.

- Imports start private. Review the picture and mark it **Available for screens**. Approval binds to the file digest. Replacing the file requires another review even if the name and dimensions match. Removing permission clears affected displays. The library identifies saved scenes that reference a picture before deletion.
- The GM can select artwork from private or restricted pages. Only the chosen field on that page is authorised. The host checks aliases and matching file digests across campaign assets, including private and reclassified elements. An imported copy cannot bypass a protected source. Even approved imports and matching copies stay off player download routes.
- Imports accept static PNG and JPEG files up to 16 MiB, 8,192 pixels per side and 16,777,216 pixels in total. The decoder applies image orientation before cropping. Reject unsupported formats, animation, oversized images and remote sources. Keep rendered frames in memory.

## Rendering and delivery

The [Rust scene renderer](../../src-tauri/src/table/share/scene.rs) handles both single pictures and complete scenes, including offline preparation. Authorisation goes through [share.rs](../../src-tauri/src/table/share.rs). Future outputs must follow the [public content rules](README.md#public-content-rules).

1. Resolve visible dependencies from disk. Include map details only when the detail and any linked page are shared with everyone. A protected map requires a [verified reveal](map-fog-of-war.md#what-leaves-the-host) published for everyone. The original is never a fallback.
2. Encode a fresh PNG from visible, approved layers. Ordinary scenes use an opaque background. [Moving video](scene-media.md#7-add-looping-video-behind-scene-layers) uses a transparent foreground over an independently approved clip. Keep hidden pixels, source files, local paths, map geometry, page IDs and GM notes off the TV. Limit each scene to 16 items, each rendered picture to 10 MiB and concurrent host renders to two.
3. Bind preview approval to the campaign, controller, exact paired devices, revisions, destination dimensions, sources and rendered content. Recheck before **Show**. A failed validation cannot publish a replacement. A preview for one TV cannot authorise a broadcast.
4. The authenticated poll may carry the approved PNG directly. A receiver can also fetch it with the opaque frame reference and display credential. The receiver checks permission after decoding and reports paint separately. Only that second receipt confirms display. Keep credentials out of URLs and logs. Use `Cache-Control: no-store`, same-origin browser requests and `img-src blob:` for the TV. Release object URLs on clear, replacement or expiry.
5. A compatible TV reports its dimensions. If any selected TV is **Text only**, require **Preview as pages** for one eligible handout or plain clue. Reconnect or update incompatible TVs before sending pictures to the group. Resizing fits the approved frame within the new bounds without requesting additional source pixels.

## Pairing and access

The [host](../../src-tauri/src/table/server/screen.rs) runs a separate long poll for each display. It rate-limits room-code attempts and issues an in-memory credential after a valid code. While the GM is connecting a screen, a device on the same network can also ask without the code. The GM’s phrase check decides either way. A device the GM denies after it asked needs the code, and after 32 such devices everyone does. A page opened under a name other than the table’s own cannot ask, so a website cannot take the place by pointing its name at the host. Until approval, the credential permits waiting for that pairing only. It never creates a player seat or grants access to the library, raw assets or GM commands. Use HTTPS throughout on a secure table and require the TV to trust the certificate.

A TV's credential selects its session. A screen number is a GM-facing label. Reusing that number must never revive a previous credential or approval. Reloading, an expired pairing, a campaign switch or a host restart requires fresh approval.

The `preflight` reply says `joinable` while the place is open. The [screen page](../../src-tauri/web/screen.js) and the [app’s lists](../../src/features/table/use-ready-tables.ts) ask for it every few seconds to offer **Join**. A host without the field gets the code form only. An unlisted table [announces itself](../../src-tauri/src/table/discovery.rs) for as long as the place is open, marked `screens` so that players’ lists leave it out. It uses a host name of its own, so ending it does not disturb `forge.local`.

## Keeping controllers in sync

The [GM controller](../../src/features/table/screen-controller.ts) checks status every two seconds and on focus. The host tracks the hosting session, revisions, destinations, presentation source, page and last acknowledgement. Keep the saved layout, working draft and each TV's live snapshot separate. Never preload future scenes or private previews on a TV.

- **Now playing** starts from the confirmed picture. Each group shares a single presentation. While an update is pending, retain ordered actions and combine adjacent camera movements. The host checks the controller and selected TVs before accepting the frame and waits for all selected TVs to confirm paint before approving another edit. A handout that would reveal its whole body requires a private preview and an explicit **Show**.
- A change to the selected displays, a failed acknowledgement or another GM taking over stops live editing. Queued edits stay private. Resizing an unrelated TV leaves the link intact. The [recovery check](scene-workflows.md#1a-protect-the-last-live-copy) requires a confirmed copy before relying on a spare TV.
- **Show pointer** shares a position on the approved picture. Pings, drawings and countdowns also expire. None of these tools renew display permission. The [receiver](../../src-tauri/web/screen.js) smooths eligible moves between approved pictures. It cancels obsolete animation and receipt callbacks. Reduced-motion displays can opt in to smoothing at pairing. Only compatible picture receivers can use lower-resolution frames during a simple map pan. The final image needs a full-resolution receipt. An optional 180 ms fade on **Show** starts from black so the old image can be released immediately.

## Failure and recovery

The screen poll targets a four-second interval, including validation. Display permission lasts **at most 15 seconds** from the start of the TV request on its monotonic clock. Recheck content, audience, controller and media bytes before renewal, even without a watcher event. A download or paint cannot extend permission. Reject stale replies, late decodes and acknowledgements from earlier revisions.

On connection loss, expiry, render failure, page exit, freeze or revocation of screen access, clear the affected display. Reconnect with a fresh authenticated snapshot. A missing or inaccessible source requires a fresh preview. So does changed artwork. Making the chosen portrait’s page private leaves it on screen. To withdraw it, hide the layer in **Edit live** or use **Blank**.

**Background tabs.** A paired receiver that is hidden but still running removes the picture and keeps polling for the current scene's playback controls and permission. It skips image downloads and paint receipts because browsers can suspend animation frames. The host reports **In background** and can renew a previously confirmed scene through verified source edits. A new Show still needs its own confirmation. **Blank** and disconnect take effect while hidden. On return, fetch and validate the latest picture before reporting it as shown.

Cancel a timed-out **Show** before treating a status read as confirmation. A later **Blank**, replacement, disconnect or loss of access wins over a queued render. Acknowledge clearing only after removing the old frame. **Clear unconfirmed** remains until acknowledgement or expiry. Expiry cannot prove that a frozen display cleared or recall a screenshot.

**Map and encounter edits.** Saving a map or encounter in the app updates the confirmed scenes that use it. Recheck the prior approval, saved revision, artwork, linked sources, permissions and recipients. Keep each screen’s framing, layer settings and fog. Keep its paint receipt for identical pixels. A retry or a second edit during a redraw preserves the confirmed scene without extending its paint deadline. Recheck indirect links and protected map permissions when player access changes.

**Rapid redraws.** When another edit overtakes a frame, the host can identify the last confirmed picture for that display. The receiver discards the pending image and requests the newest one immediately. It can keep the matching picture visible for up to 1.5 seconds or the rest of its original lease, whichever is shorter. Further retries share that deadline. If the overlay times out, remove its stale pixels while already approved media continues on its own permission timer. Blank, disconnection, loss of permission and conflicts without a matching revision stop playback and clear the picture.

**Turn order.** Show only eligible names or aliases selected with **Show on screen**. Mark the current turn only when its row is visible. Changing HP or a linked sheet’s sharing leaves the picture unchanged. If the last name is cleared, keep the heading and all other layers. A new presentation still needs an eligible name.

**Rapid turn changes.** The encounter editor applies each click immediately. While one save runs, the [campaign store](../../src/stores/campaign-store.ts) keeps one pending save of the latest draft. After writing the file and publishing a changed picture, the [host](../../src-tauri/src/table/server/screen/source_save.rs) gives active screens up to one second to request it. Once issued, each TV has the rest of its seven-second request window to confirm the paint. These waits run in parallel, with a seven-second maximum for the save. Blank, replacement or moving to the background releases the wait for that screen. A timeout leaves the save intact and grants no extra display time.

**Protected maps.** Only a successful, deliberate **Apply to map** may automatically refresh a reveal on live views. Record the verified old and new reveal revisions with the save. Recompute permitted pixels and overlays separately for each approved composition and viewport. Recheck the other dependencies, controller, screens and presentation revisions. Withhold renewal of the old frame during the update. If permission expires first, cancel the render, clear and require another preview. A newer **Blank** or replacement always wins.

## Delivery and acceptance

The [automated checks](scene-workflows.md#implementation-and-verification) use synthetic content, simulated receivers and [two real browser pages](../../tests/browser/displays.mjs) connected to a loopback host. A rendered PDF page is still a future format.

**Open device checks.** Run the [two-TV walkthrough](scenes.md#one-evening-at-the-table) on a LAN with a browser and the installed Android TV app. Drop Wi-Fi on one TV during a live edit. Verify that it clears on expiry, the other TV keeps its confirmed picture and queued edits stay private. Reconnect and check the new state before resuming live edits.

**Regression checks.** Close **Manage screens** while **Open TV copy** is loading and confirm that a late response leaves the draft private. Replace a map image on disk before the next live edit and require a fresh preview. Save a new layout privately and verify the original can be saved from the last TV before replacement. Test paged clues with mixed display capabilities and confirm that editing the clue invalidates approval.

| Milestone              | Evidence required                                                                                                                                                                                                                                                                         |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Text and controls      | Retain room-code, HTTPS, host and remote GM, public-section, two-TV isolation, timeout and recovery tests. Exercise a real LAN with two physical displays and a player. Check 720p and 1080p, spotlight isolation, revoked GM access and Wi-Fi loss.                                      |
| Pictures and portraits | Show a private portrait and an approved standalone image. Render with the real TV content security policy. Inspect bytes for metadata and hidden pixels. Test private aliases and reapproval after replacement. Revoke import approval or change bytes during preview, fetch and renewal. |
| Direct maps            | Show a private map without fog. Verify shared annotations, fit, zoom, movement, reset and independent views on two TVs. Confirm a protected map cannot fall back to the original.                                                                                                         |
| Prepared scenes        | Run the [two-TV walkthrough](scenes.md#one-evening-at-the-table). Exercise a swap, partial device failure, group membership change, a late image after Blank and a slow render racing a newer scene. Clear the last live copy while another screen loads and check the draft survives.    |
| Protected maps         | Inspect a two-colour fixture for hidden pixels and annotations. Apply a reveal to multiple live views. Repeat during renewal, after a concurrent edit and while another GM blanks a screen.                                                                                               |
| Turn order and tools   | Toggle a linked character sheet between Shared and Private. Keep the token and [selected name or alias](../encounters.md#turn-order-on-a-tv) visible. Check that turns still advance. Test timer expiry, disconnect during drawing, a reduced-motion cut and Blank during a fade.         |

The [table guide](../playing-at-the-table.md#controlling-tvs-and-projectors) describes current behaviour. Update it with each delivered milestone.
