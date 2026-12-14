# Map fog of war

**Implemented in this checkout · 14 December 2026 · [Roadmap items 6](../../ROADMAP.md#foundations) and [13](../../ROADMAP.md#playing-together)**

A GM preparing a dungeon wants the players to see the entrance, then the next room as they explore. They should be able to inspect the player view before revealing a secret passage. The same exploration state should be there when the group meets again.

## Implementation and verification

Follow the [GM guide](../maps.md#fog-of-war). The [drawing tools](../../src/features/map/fog-drawing.ts) operate on a private draft. The [host](../../src-tauri/src/table/server/screen/fog.rs) grants one renewable 60-second edit lease per map. [Storage](../../src-tauri/src/storage/fog.rs) validates image bounds, digest and up to 256 regions with 2,048 vertices in total. The [public renderer](../../src-tauri/src/table/share/fog.rs) filters geometry, covers edges conservatively and emits freshly encoded pixels. [Screen renewal](../../src-tauri/src/table/server/screen/fog/renewal.rs) checks each existing layout independently.

- [Browser tests](../../tests/browser/maps.mjs) exercise drawing, keyboard input, preview, conflicts, disconnection and recovery. [Loopback tests](../../src-tauri/src/table/server/live/tests/screens/pictures/fog.rs) use two different views, coloured regions, alias checks, a legacy player and concurrent blanking. The [two-browser walkthrough](scene-workflows.md#implementation-and-verification) checks actual displayed pixels before and after Apply and a disconnect mid-pan.
- A compatibility check built the previous 0.7.0 host from `593203c` against a campaign saved by this checkout. Player summaries, element reads and asset lookup omitted the protected source. That host rejected a fog command and left an unsupported v2 scene unchanged after attempted saves. This exercised host code only.
- **Use an updated GM app for every edit.** Opening files in an older GM editor can undo protection if someone explicitly shares the original there. Installed-device testing and public file exports remain separate acceptance work. The export feature is still at the [planning stage](campaign-and-handout-exports.md).

## What the GM does

1. Open a [map](../maps.md) and choose **Fog of war**. The first draft starts fully covered. The GM sees a shaded copy with the original underneath. On a published map, explain that players retain the last saved view until **Apply**. Offer **Make private** immediately.
2. Choose **Reveal** or **Cover**. Paint with an adjustable brush or place polygon corners and finish with Enter. Escape cancels the unfinished shape. Keep pan and zoom available. Offer keyboard controls for brush size and moving the drawing cursor.
3. Check **Preview draft** and use **Undo** or **Redo** to correct a stroke. **Apply to map** saves the draft. Connected viewers see only the saved result. **Discard** abandons the draft. Prompt before navigating away with unapplied changes.
4. Use **Cover all** to reset exploration. Turning fog off requires confirmation and saves the map as private. The GM must explicitly share it again to expose the whole image. Covering an area cannot recall pixels someone has already seen or downloaded.

Start with one reveal state per map for all authorised viewers. Each sub-map keeps its own state. Leave token movement, line of sight and individual exploration histories out of this release.

## Store the reveal with the map

Use the [map model](../../src/features/map/map-model.ts) and the [fog model](../../src/features/map/fog-model.ts). Use the existing top-left image pixel coordinates. Combine strokes into polygons, retaining holes when covering part of an area. Keep bounded undo history in memory.

```yaml
shared: false
fog:
  version: 1
  published: false
  imageDigest: "<SHA-256 of the source image>"
  revealed:
    - outer: [[80, 120], [310, 120], [310, 260], [80, 260]]
      holes: []
```

With no `fog` field, existing maps retain normal sharing. Empty `revealed` means fully covered. An invalid or unsupported mask, missing source or digest mismatch withdraws the rendered image and annotations. Show a covered placeholder and offer the GM a repair prompt. Preserve unknown versions until opened with a compatible app.

On image replacement, **Cancel** keeps the original image and geometry. **Replace and cover all** binds the new digest to an empty reveal, even at identical dimensions. If an external tool already changed the file, keep the map covered until the GM restores the exact original or confirms a fresh covered map. Never transfer a reveal silently.

## Safe publication and compatibility

- **Save before sharing.** With an unapplied draft, block **Share**, **Share and show** and audience expansion in [ElementEditor](../../src/features/bible/ElementEditor.tsx). Keep unsharing available. Mark the map as being edited on the host so a second GM cannot widen access. Clear that marker on verified save, discard or loss of the editing session. A returning editor must recheck the saved version and access before resuming.
- **Apply atomically.** Drain existing saves, then use the per-element queue for a version-checked Rust command that validates the source digest, writes the mask and visibility together and verifies the saved revision. Preserve the body and unrelated fields. A failed or conflicted Apply retains the draft and keeps publication blocked in that session.
- **Keep older hosts private.** [Existing hosts](../../src-tauri/src/table/share.rs) require `shared: true`. Keep that field false on disk for every protected map. Only a capable host interprets `fog.published: true` for a valid map, applying the existing `audience` rules. Preserve the previous publication choice on first Apply. Reject inconsistent flags. Update GM badges, recipient checks, spotlight, link indexing and public projections to use the same effective visibility. Never set the legacy flag when publishing a protected map.
- **Require support.** Advertise `mapFogV1` to remote GMs and players. Disable remote fog commands without a capable host. Omit protected maps from unsupported player clients. Refuse generic writes that bypass protected-map checks. Block activation while another page could serve the original through an older host. Older releases can still republish files if a GM edits them there. Require an updated GM app for editing and document that limitation.

## What leaves the host

Follow the [public content rules](README.md#public-content-rules). [Sharing](../../src-tauri/src/table/share.rs) owns access decisions. Local previews use the Rust renderer without a LAN listener. Require the same for future public exports.

- **Protect originals.** Build a list of protected files from all raw elements before filtering for a viewer, including private and reclassified pages. Check canonical file identity and digest across map images, portraits and document files. Exclude aliases from `shared_asset_paths`, screens and exports. Refuse ambiguous paths. A [kind change](../../src-tauri/src/storage/elements.rs) keeps frontmatter for the GM. Reset publication and strip retained map fields from every other kind's public output, including summaries and live changes.
- **Authorise each request.** Issue an opaque reference tied to the map ID, image digest and reveal revision. Check current permission, digest and revision before serving rendered bytes through [the asset handler](../../src-tauri/src/table/server.rs). Return `Cache-Control: no-store`. Keep source paths, private fields and raw fog geometry off the wire.
- **Render safely.** Use Rust storage to read the source and a bounded worker to decode and mask it. Limit decoded pixels, polygon complexity and concurrent work. Replace hidden pixel values entirely and encode a fresh PNG without embedded metadata. Reject unsupported animated images or rendering failures with a covered placeholder. Recheck permission and revision before returning bytes.
- **Filter annotations.** Retain only shared pins within the reveal. Hide a route or territory unless its entire geometry fits inside the reveal, including edges and interior. Remove associated labels, portraits and links. Keep existing private-link filtering.
- **Refresh every view.** Extend [storage change detection](../../src-tauri/src/storage/mod.rs) to watch referenced images and periodically reconcile their digests. Bump affected [live revisions](../../src-tauri/src/table/server/live.rs) even when Markdown is unchanged. Invalidate drafts, evict [cached URLs](../../src/lib/asset-cache.ts), clear stale pixels and ignore late responses in [PlayerMap](../../src/features/player/PlayerMap.tsx), [thumbnails](../../src/features/player/PlayerHome.tsx), [preview](../../src/features/player/player-model.ts) and the [phone reader](../../src-tauri/web/player.html). Clear on revocation or disconnect. Reauthorise on reconnect. Draft previews stay GM-only.

[Direct screen presentation](screen-mode.md#show-a-map-or-image-directly), [scene layers](scenes.md#run-and-swap-during-play) and [player exports](campaign-and-handout-exports.md) must each support this output before using protected maps. Apply the same restrictions to imported screen pictures and private previews of the public render. Backups retain originals and must stay private.

On a TV, only a successful, explicit **Apply to map** for the displayed map may refresh its saved reveal automatically. Record the authorised reveal revision change alongside the verified save. Follow the [screen renewal rules](screen-mode.md#failure-and-recovery) while rendering. Immediately before presenting, verify the GM still has control and the screen, presentation revision, audience, image, underlying annotations and other source content still match. Recompute visible overlays for the new reveal. For a scene, validate every other visible source and keep the map's framing in each live copy. Never publish unsaved scene edits as part of a reveal. A newer **Blank**, item swap or scene change wins. A GM save limited to map details may redraw the overlays against the same saved reveal. Other changes to the displayed source require blanking and a fresh preview.

## Delivery and acceptance

1. **Extract map tools first.** Split [MapPanel](../../src/features/map/MapPanel.tsx) into Leaflet lifecycle, tool state, import and sidebar modules. Exercise the existing map guide and test coordinate conversion at different zooms, route length, territory area and scale before adding fog.
2. **Prove compatibility.** Reopen a protected, published campaign with the previous host. Confirm no map or raw image is served. Connect a new remote GM to that host and verify fog controls are unavailable. Test a legacy player on a new host. Fail the first Apply, then try to share or spotlight the draft.
3. **Verify filtered output.** Use a two-colour fixture in Rust loopback tests and offline export. Check hidden pixels, labels, portrait and document aliases, malformed masks and Map → Location → Map. Overwrite or delete the source alone. Check every view, including thumbnails, clears.
4. **Exercise the tools.** Test overlap, holes, undo, cancellation, conflicts and replacement. Reveal the entrance, reconnect a phone, cover it again and reopen the campaign. Apply a reveal on a displayed map, then repeat while another GM blanks the screen. Confirm late renders cannot restore it.
