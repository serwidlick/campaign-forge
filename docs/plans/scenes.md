# Scenes for the GM

**Proposed · 13 December 2026 · [Roadmap item 21](../../ROADMAP.md#playing-together) · [Screen mode](screen-mode.md)**

A scene is a reusable arrangement of content for a shared display. A GM can prepare a tavern map, a portrait and a clue before the session, show the scene on Screen 1 and change just the portrait when someone else enters. Screen 2 can keep showing a letter throughout.

Use [direct presentation](screen-mode.md#show-a-map-or-image-directly) for a single map or picture. **Save as scene** makes that view the starting point for a reusable layout. Both paths use the same media renderer, preview and screen controls.

## One evening at the table

| GM action                                                         | Screen 1 · projector                       | Screen 2 · table TV  |
| ----------------------------------------------------------------- | ------------------------------------------ | -------------------- |
| Prepare **The Lantern Inn** and **Cellar** before hosting         | No connection needed                       | No connection needed |
| Pair the displays and show **The Lantern Inn** on Screen 1        | Inn map with the innkeeper's portrait      | Blank                |
| Show the intercepted letter directly on Screen 2                  | Inn and innkeeper                          | Letter               |
| Select the portrait, choose **Swap item** and preview the captain | Inn and innkeeper                          | Letter               |
| Choose **Update on Screen 1**                                     | Same map and framing, now with the captain | Letter               |
| Open **Cellar** privately and adjust the map                      | Inn and captain                            | Letter               |
| Preview **Cellar** for **All screens**, then show it              | Cellar entrance                            | Cellar entrance      |
| Blank Screen 2 and change the view on Screen 1                    | Close-up of the staircase                  | Blank                |

## Build a scene before play

1. Open **Scenes** in the GM workspace or choose **Prepare a scene** from the Screen panel. List this campaign's saved scenes in a searchable library with GM-only previews, names, a manual play order and badges for broken references or live destinations. Create, duplicate, rename, reorder or delete a scene. You can prepare and save scenes without hosting.
2. Choose **New scene**, give it a private name and start with a blank canvas, a full-screen item, a map with a side panel or a split view. Templates create editable layouts. Offer landscape and portrait canvases.
3. Add a **Map**, **Image**, **Portrait**, **Handout** or **Text** item from a picker or by dropping a campaign source on the canvas. A local picture can be imported through the host. Keep the scene name, layer labels and GM notes private. A visible caption must be a separate text item.
4. Drag, resize, align, lock, hide and reorder items. Provide numeric position and size, keyboard movement, undo and redo. Show the selected item's source, visibility, fit and crop in an inspector. Use **Fit** by default. Offer **Fill** with an explicit crop preview. Maps also have **Move**, **Zoom** and **Reset view** inside their frame.
5. Preview the public composition at the intended aspect ratio. A private or missing source may stay in the draft with a GM-only warning. Block presentation while any visible item is invalid. Hidden items contribute no pixels, labels or resources to the output. Turning one on requires a new preview.
6. **Save scene** writes the layout to the campaign. **Save as new scene** creates a separate copy. Leaving with unsaved edits offers Save, Discard or Stay. A failed save or external conflict keeps the draft available.

Keep **Prepare** and **On screen** visible together. Put the scene library on the left, the editable canvas in the centre and the item inspector on the right. Below the canvas, show one card per paired TV with its number, confirmed content, delivery state and **Blank**. On a narrow GM device, use tabs for the library and inspector and keep the destination and blank controls visible.

### Example workspace

Here the GM has selected a new portrait. Both TVs still show the last confirmed content.

```text
Scenes             Prepare · The Lantern Inn           Selected item
                   +------------------+----------+
> The Lantern Inn  |                  | Captain  |     Portrait
  Cellar           |     Inn map      |          |     [Swap item]
  Market square    |                  |          |     [Fit] [Fill]
                   +------------------+----------+
[New scene]        [Save scene]   [Preview for Screen 1]

On screen
  Screen 1    Inn map + innkeeper    On screen    [Edit live copy] [Blank]
  Screen 2    Intercepted letter     On screen    [Edit live copy] [Blank]

Destination   (x) Screen 1   ( ) Screen 2   ( ) All screens    [Blank all]
```

## Run and swap during play

| Control                    | Result                                                                                                                                                                                          |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Open** or **Next scene** | Load the chosen scene in Prepare. Navigating a session, beat, scene or encounter never changes a TV.                                                                                            |
| **Preview for Screen 1**   | Show the proposed public frame beside the current one. Identify the TV and any content it will replace. Disable Show if the preview becomes stale.                                              |
| **Show on Screen 1**       | Send that approved frame to Screen 1. Keep other screens and player spotlights unchanged.                                                                                                       |
| **Show on all screens**    | List the exact approved TVs in preview. Show the same composition on each. New pairings start blank. Report each TV's result separately.                                                        |
| **Edit live copy**         | Open the selected TV's last confirmed composition in Prepare. Require a confirmed current frame and bind the update to its live revision.                                                       |
| **Swap item**              | Pick a new source for one frame. Keep its position, size and stacking order. Reset the replacement's crop and map view to Fit. Leave every other item and its viewport intact.                  |
| **Update on Screen 1**     | After a fresh preview, replace the complete frame on that TV. The live change lasts until replaced, blanked or disconnected. Choose **Save scene** separately to reuse the change next session. |
| **Blank** or **Blank all** | Immediately cancel pending work and clear the selected displays. Keep the pairings and saved layouts. **Disconnect** and **Replace screen** still manage the physical pairing.                  |

If the same scene is on two TVs, updating one creates an independent live version. **All screens** always previews a complete replacement, even when the TVs started with different content. To change one item across identical displays, edit one live copy and confirm the full result for all. Never merge an edit into unseen layouts.

After a confirmed live-only update, mark the copy **Live only**. **Next scene** can move on without a save prompt because **Edit live copy** can recover that version while it remains on screen. Before replacing the last live copy, warn that the variant will disappear and offer **Save as new scene**. **Blank** always acts immediately. New unsent edits still get the save prompt. **Discard** affects only Prepare.

Keep the previous picture visible only until its own permission expires, even while decoding a replacement. A TV decodes a complete approved frame off screen, switches in one paint and acknowledges the new revision. A failed preview leaves the existing valid picture alone. After a committed switch, a failed decode or expired permission clears the TV and reports the failure. Never roll back automatically to an old picture.

Show **Last confirmed** separately from a pending or unconfirmed change. Keep **Blank** available and disable **Edit live copy** until the host confirms the current frame. If one TV fails after a group Show, keep successful TVs unchanged. **Retry on Screen 2** requires a fresh preview for that TV alone.

## Files and ownership

Use a private `scenes/<slug>.md` folder in the campaign. Keep it outside the player element index. Store a versioned layout in frontmatter and optional GM notes in the Markdown body. Keep scene IDs stable on rename. A duplicate receives a new scene ID and new item IDs, reusing the underlying campaign sources.

```yaml
---
version: 1
id: 73887020-dad4-40a6-ad8f-734b27c30f21
name: The Lantern Inn
order: 10
canvas: [16, 9]
items:
  - id: 79cde2f4-f283-4ccf-aad9-0538fc4aa422
    kind: map
    sourceId: db2fd801-a37a-4537-a58e-2522646bdfc5
    rect: [0, 0, 0.7, 1]
    fit: contain
    view: { center: [0.5, 0.5], zoom: 1 }
  - id: 03236427-b13a-4112-8f88-4db61bfbf46a
    kind: portrait
    sourceId: 7a7a5f8e-7654-437c-a9ec-a8fefade120b
    rect: [0.7, 0, 0.3, 1]
    fit: contain
---
The captain is waiting behind the bar.
```

- `rect` stores left, top, width and height as fractions of the canvas. Array order runs back to front. The map centre uses fractions of the source image. A zoom of 1 fits the map. Scale the whole canvas uniformly and letterbox mismatched TVs. Keep text readable and warn about overflow before Show. For longer handouts, select the excerpt or page explicitly or use the existing paged handout mode.
- Resolve `sourceId` by stable campaign ID and expected role. Imported pictures use the [screen media library](screen-mode.md#screen-media-library). A text item stores its literal text. Never resolve a missing ID by matching the title or filename. Offer **Relink** and **Remove item** privately.
- Use [Rust storage](../../src-tauri/src/storage/mod.rs) for atomic, version-checked writes, watcher updates, restore and backup tests. Reject duplicate IDs, invalid bounds and unsupported versions without overwriting a newer file. Keep unknown fields and Markdown intact. Route remote GM edits through the authorised host. Older hosts must leave scenes private and disable unsupported commands.
- Bind a saved scene preview to its file version. If another GM saves an edit, invalidate that preview and keep the confirmed live snapshot intact. **Edit live copy** retains the original scene ID and base version. When saving back, apply changes to that version and preserve hidden items, notes and unknown fields. On conflict, reconcile or **Save as new scene**. Never reconstruct a saved scene from a TV image.
- A saved layout contains no TV assignments, credentials, live overrides, preview proofs or rendered caches. The host retains a separate approved snapshot for each live TV in memory. Saving or renaming a layout leaves those snapshots alone. Confirm deletion of a live scene and clear its affected displays before removal. A missing scene or revoked dependency clears affected displays on revalidation.
- Never send scene records, GM notes, invisible layers or a library listing to a TV or player. Every visible dependency must independently pass the [public content checks](README.md#public-content-rules). Use the [same render and recovery rules](screen-mode.md#failure-and-recovery) for direct items and scenes.

## Delivery and acceptance

| Milestone          | Acceptance test                                                                                                                                                                                                                                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Direct media    | Show a public portrait, imported picture and map without a scene. Verify the [media acceptance cases](screen-mode.md#delivery-and-acceptance) before reusing this renderer.                                                                                                                                                                 |
| 2. Private builder | Build the inn offline, close and reopen, rename the map, duplicate the scene and restore a backup. Verify placement, notes and links. Exercise keyboard editing, missing files, conflicts and a failed save.                                                                                                                                |
| 3. Present scenes  | Run the two-TV example from the desktop and an authorised GM browser. Verify a portrait TV and a landscape TV, independent updates, all-screen approval, a new pairing during preview and a replacement in the same numbered slot.                                                                                                          |
| 4. Live swaps      | Swap a portrait while the saved layout and second TV retain the original. Have a second GM edit the saved scene. Verify a stale live copy cannot overwrite it. Save a variant without publishing. Blank during slow rendering, revoke the GM or unshare a source. Verify no partial frame or stale acknowledgement can restore old content. |
| 5. Protected maps  | After [fog of war](map-fog-of-war.md) is available, test an explicit reveal while two scenes use the same map with different framing. Verify every visible pixel and annotation, including thumbnails. Repeat with a private change, failed render and simultaneous Blank.                                                                  |

Later, let a [session beat](../sessions-and-journals.md) suggest a scene by ID and the [command palette](command-palette.md) open it in Prepare. Keep publishing explicit. Leave animation, timed slide shows and interactive tabletop tokens outside the first release.
