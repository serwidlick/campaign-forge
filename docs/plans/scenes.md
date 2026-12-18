# Scenes for the GM

**Core features on [development at `b237cce`](https://github.com/serwidlick/campaign-forge/commit/b237cce16bd8db3fdfb2ef9a8189b32df3306bc4) · 14 December 2026 · [Roadmap item 21](../../ROADMAP.md#playing-together) · [Screen mode](screen-mode.md)**

The six [scene workflow phases](scene-workflows.md#implementation-and-verification) are on development. This checkout adds [scene audio and video](scene-media.md). See the [GM guide](../playing-at-the-table.md#run-a-session) for session controls.

A scene is a reusable arrangement of content for a shared display. A GM can prepare a tavern map, a portrait and a clue before the session, show the scene on Screen 1 and change just the portrait when someone else enters. Screen 2 can keep showing a letter throughout.

[Preparing and switching scenes](../playing-at-the-table.md#prepare-and-switch-scenes) works from the GM workspace. For [direct presentation](screen-mode.md#show-a-map-or-image-directly), choose **Show on screen…** on a map or portrait, or place an approved picture in an empty scene. This opens a private draft. You can present it without saving, or choose **Save scene** to reuse the layout.

The GM can present selected content from a private or restricted page without granting players access to it. Check older scenes and playlists before showing them. Use **Now playing → Scene controls** to hide a layer or **Blank** to clear the TV. [Fog, indirect links and imported media](README.md#public-content-rules) retain their own checks.

## One evening at the table

| GM action                                                                                        | Screen 1 · projector                       | Screen 2 · table TV  |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------ | -------------------- |
| Prepare **The Lantern Inn** and **Cellar** before hosting                                        | No connection needed                       | No connection needed |
| Pair the displays and show **The Lantern Inn** on Screen 1                                       | Inn map with the innkeeper's portrait      | Blank                |
| Preview and show the intercepted letter as a handout on Screen 2                                 | Inn and innkeeper                          | Letter               |
| Reopen the inn in **Library**, select Screen 1, choose **Swap item** for the captain and preview | Inn and innkeeper                          | Letter               |
| Choose **Show on Screen 1**                                                                      | Same map and framing, now with the captain | Letter               |
| Save a copy of the inn if needed, then open **Cellar** privately                                 | Inn and captain                            | Letter               |
| Preview **Cellar** for **All screens**, then show it                                             | Cellar entrance                            | Cellar entrance      |
| Blank Screen 2, select Screen 1, choose **Now playing** and zoom in                              | Close-up of the staircase                  | Blank                |

## Build a scene before play

1. Open **Scenes** in the GM workspace, or choose **Go to scene editor** after pairing in **Manage screens**. The searchable library shows layout thumbnails, reference warnings and an **On screen** indicator. You can create, duplicate, rename, reorder and delete scenes offline.
2. Choose **New scene**, give it a private name and pick **Blank**, **Full screen**, **Map + side panel**, **Split view**, **Character introduction**, **Encounter**, **Video** on the desktop host or a saved template. Choose landscape or portrait and select **Prepare scene**.
3. Add up to 16 layers. Select **Add item** for a **Map**, **Image**, **Portrait**, **Handout**, **Turn order**, **Battle map**, **Text**, **Countdown**, **Progress tracker**, **World date** or **Dice result** item, or drag a source from **Campaign sources**. On the desktop holding the campaign, **PDF page** creates an approved Image from a cropped page and **Video** adds a background track. Make room among the 16 shared audio and video tracks to add one. Import and approve loose artwork in [Media](../playing-at-the-table.md#import-and-preview-media) on the host or **Pictures** as a remote GM. Add a text layer for any caption players should see.
4. In **Arrange**, drag, resize, align, lock, hide or reorder layers. Expand **Position & size** to enter percentages or **Image fit** to choose **Fit** or **Fill · crop**. Use the arrow keys to move a layer, Alt with arrows to resize and **Undo** or **Redo** to step through edits. **Transparent** lets lower layers show through empty space and transparent pixels. A [turn board](../encounters.md#turn-order-on-a-tv) placed over other content starts transparent.
5. Switch to **Interact** to [explore a map](../playing-at-the-table.md#explore-a-map-in-a-scene) inside its frame. Pan, zoom, reset the view or follow a shared pin or territory into a nested map. Going back restores the parent view. Linked pages open privately. New maps include shared annotations by default. Each layer controls **Pins**, **Routes** and **Territories** independently in the editor and on screens.
6. Check the picture in preview. A draft may retain missing or protected sources, but every visible item must pass the host's checks before presentation. Hidden items contribute no pixels or labels. For a text-only display, leave a single **Text** clue of up to 2,000 characters or a reviewed **Handout** visible and choose **Preview as pages**.
7. Choose **Save scene** to keep the layout. Open **Scene actions** and choose **Duplicate scene** for a separate copy. Leaving with unsaved edits offers **Save**, **Discard** or **Stay**. A failed save or file conflict keeps the draft available.

The wide editor shows **Library** or **Queue** on the left, the canvas in the centre and the inspector on the right. Narrow screens offer **Library**, **Queue**, **Scene**, **Audio** where available and **Inspector**. Each Inspector section folds independently. Folding a section leaves the canvas, edit history and live output unchanged. The destination strip below the editor keeps its height as screens connect, disconnect or change selection. Until a destination is selected, **Private preview** leaves every display alone.

Use **Picture focus** for image and portrait crops. Captions, handouts and turn boards share quick frame layouts. The host supplies the editor with the filtered turn labels and their measured width. The editor and public picture use the same board styles. Starting or advancing an encounter saves the source independently of the scene draft.

### Example workspace

Here the GM has selected a new portrait. Both TVs still show the last confirmed content.

```text
Library | Queue    The Lantern Inn · Scene | Audio     Selected item
                   +------------------+----------+
> The Lantern Inn  |                  | Captain  |     Portrait
  Cellar           |     Inn map      |          |     [Swap item]
  Market square    |                  |          |     [Fit] [Fill · crop]
                   +------------------+----------+
[New scene]        [Save scene]                         [Solid] [Transparent]

Destination   (x) Screen 1   ( ) Screen 2   ( ) All screens    [Add screen]
              [Open TV copy]   [Blank]   [Blank all]   [Preview for Screen 1]
```

## Run and swap during play

Choose how players should see the change. Private preview lets you check the finished result before sending it. Use [Now playing](now-playing-controls.md) for changes during play. Typing, dragging and swapping sources in Scenes stay private.

| Control                        | Result                                                                                                                                                                     |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Library entry or **Open next** | Open the layout privately. Switching drafts leaves the displayed pictures in place.                                                                                        |
| **Preview for Screen 1**       | Check the public picture, destination and current content. Changing the draft, artwork or destination invalidates the preview.                                             |
| **Show on Screen 1**           | Send the approved picture to that TV. Other screens and player spotlights stay unchanged.                                                                                  |
| **Show on all screens**        | Replace the full picture on each reviewed TV. Check each receipt separately. Newly paired TVs start blank.                                                                 |
| **Open TV copy**               | Recover the selected TV's confirmed scene privately. For **All screens**, every selected TV must be showing the same presentation.                                         |
| **Swap item**                  | Keep the layer's frame, background and stacking position. Reset the new source to **Fit** and clear the previous map view. Other layers keep their framing.                |
| **Show pointer**               | Show a coloured cursor on the selected screens. Moving off the canvas hides it. Choose **Pointer on** to turn it off. Every live session starts with the pointer off.      |
| **Now playing**                | Operate a confirmed scene. Closing controls leaves playback and the last frame on the TV.                                                                                  |
| **Blank** or **Blank all**     | Cancel pending presentation and clear the selected TV or all displays. Pairings and saved layouts remain. **Disconnect** and **Replace screen** are in **Manage screens**. |

**Live only** means the confirmed layout differs from the saved scene. It can be recovered through **Open TV copy** while still on a TV. Before replacing the last live copy in preview, use **Save as new scene** to preserve it. **Blank** acts immediately. The [recovery guard](scene-workflows.md#1a-protect-the-last-live-copy) checks the exact confirmed copy before switching. A TV still loading the picture cannot protect a draft. A whole-body handout permits private recovery without starting live edits.

Saving a newer layout privately can make the displayed version the last copy of the original. The [screen controls](screen-mode.md#available-on-development) recheck the save-copy offer before **Show**, **Replace screen** and **Disconnect**. If the last copy changes after preview, preview again before showing the replacement. Wait for a second TV to confirm the picture before relying on it as a spare. Emergency **Blank** always takes priority.

When entering **Open TV copy** with unsaved changes, **Discard** opens the confirmed picture, **Save** keeps the private draft on disk first and **Stay** keeps it open privately. A handout that would expose its entire body still requires private preview and an explicit **Show**.

The controller sends one live update at a time and keeps discrete actions in order. Camera motion can be coalesced. The host waits for every selected TV to paint. A changed audience, a resized target or an unconfirmed update stops publication and leaves queued edits private. The receiver can smooth eligible moves and map changes between approved frames. Replacements and clears take effect in a single step.

A failed preview leaves the current authorised picture alone. The TV checks a replacement before drawing it. A failed decode or expired permission clears that display. Check **Last confirmed** while a change is pending. If one TV fails after a group presentation, select that TV and preview again. Successful TVs keep their pictures.

## Files and ownership

Campaign Forge writes `scenes/<slug>-<scene-id>.md` outside the player element index. The versioned layout lives in YAML frontmatter and the Markdown body holds GM notes. A rename preserves the file path and scene ID. A duplicate gets a new scene ID and new layer IDs and reuses the underlying sources.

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
    annotations: true
    view: { center: [0.5, 0.5], zoom: 1 }
  - id: 03236427-b13a-4112-8f88-4db61bfbf46a
    kind: portrait
    sourceId: 7a7a5f8e-7654-437c-a9ec-a8fefade120b
    rect: [0.7, 0, 0.3, 1]
    fit: contain
    transparent: true
---
The captain is waiting behind the bar.
```

- The original `annotations` boolean enables or disables all three categories. Mixed choices use a complete mapping such as `annotations: { pins: true, routes: false, territories: true }`. A host advertising `mapAnnotationsV1` supports separate controls.
- This is a historical version 1 example. The [offline converter](../../src-tauri/src/storage/scenes/upgrade.rs) prepares a separate copy with scene v14 and template v3. Current playback requires revision 3 on all connected apps.
- `rect` stores left, top, width and height as fractions of the canvas. Array order runs back to front within each group. Saved countdowns sit above other artwork. Map centres use source image fractions, with zoom from 1× to 8×. TVs fit the entire canvas and leave margins where proportions differ. A missing `transparent` flag means a solid background, so older scenes keep their appearance.
- Each `sourceId` identifies an element or [screen media record](screen-mode.md#screen-media-library) by ID. Text layers store their literal text. Use **Relink** or **Remove item** to repair missing references.
- [Rust storage](../../src-tauri/src/storage/scenes.rs) validates layer IDs, bounds and versions. Writes check the full document revision and retain unknown scene and layer fields on updates. The [campaign backup](../your-files.md#backups-and-cloud-drives) includes layouts, imported pictures and their approval records. Remote GM operations go through the host.
- A changed saved revision invalidates a pending presentation. A confirmed live snapshot can still be edited under its own display approval. Saving a stale draft over a newer file is blocked. Use **Save as new scene** to keep both versions.
- The table host holds each approved snapshot in memory. Saving a layout leaves live pictures alone. Deleting the scene or revoking required media approval clears affected displays. Pairings, credentials, preview approvals and rendered pictures stay out of scene files.
- [Version 3](scene-media.md) adds up to 16 audio and video tracks. Multiple videos can play together behind the foreground layers. Scenes keep clip and cut IDs, layer order, the default mix and timing. The host keeps routing, calibration and temporary controls with the current presentation.
- [Version 4](scene-media.md#independent-audio-groups) saves independent audio groups, including playlist order, levels, playback options and cue triggers. Existing layouts can continue using scene-wide playback.
- TVs receive a flattened picture, a transparent foreground over a prepared silent video, approved sound channels or paged text. Scene records, GM notes, hidden layers and the library stay private. Direct items and scenes share [public content checks](README.md#public-content-rules) and [recovery rules](screen-mode.md#failure-and-recovery).

## Delivery and acceptance

All five milestones are available on development, including [last-copy protection](scene-workflows.md#phase-1-reliability) and protected maps. The [physical display checks](screen-mode.md#delivery-and-acceptance) remain open.

| Milestone          | Acceptance test                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Direct media    | Without saving a scene, show a portrait from a private page, an approved import and a private map without fog. Check that player access stays unchanged. Run the [media acceptance cases](screen-mode.md#delivery-and-acceptance).                                                                                                                                                                                                        |
| 2. Private builder | Build the inn offline, close and reopen, rename the map, duplicate the scene and restore a backup. Verify placement, notes, layer backgrounds and links. Older layouts must open with solid backgrounds. Exercise keyboard editing, missing files, conflicts and a failed save.                                                                                                                                                           |
| 3. Present scenes  | Run the two-TV example from the desktop and an authorised GM browser. Verify a portrait TV and a landscape TV, independent updates, all-screen approval, a new pairing during preview and a replacement in the same numbered slot and stable canvas dimensions when no TV is selected.                                                                                                                                                    |
| 4. Live swaps      | Swap a portrait while the saved layout and second TV retain the original. Have a second GM edit the saved scene. Verify a stale live copy cannot overwrite it. Save a variant without publishing. Blank during slow rendering, revoke the GM or replace the artwork. Verify no partial frame or stale acknowledgement can restore old content. Clear the only unsaved copy while another TV is loading and check that the draft survives. |
| 5. Protected maps  | With [fog of war](map-fog-of-war.md), test an explicit reveal while two scenes use the same map with different framing. Verify every visible pixel and annotation, including thumbnails. Repeat with a private change, failed render and simultaneous Blank.                                                                                                                                                                              |

[Queue](scene-workflows.md#phase-3-scene-queue) supports private navigation and [session beats](../sessions-and-journals.md). **Now playing** follows the live position separately and offers **Show next** for the playing screens. [Presentation](scene-workflows.md#phase-6-presentation) includes a brief optional fade from black. [Palette](command-palette.md) integration is future work. Interactive tabletop tokens stay outside the current scope.
