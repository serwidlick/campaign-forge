# Campaign Forge project structure

Use this guide to decide where a change belongs and which tests should exercise it. The [refactoring plan](plans/project-structure.md) tracks the migration. The [repository layout](../README.md#project-layout) describes the existing checkout.

## Follow a change through the app

| Concern                           | Owner                                                  | Responsibility                                                                                                                    |
| --------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| A field, list or dialog           | [Feature components](../src/features)                  | Show a view of the current state and send user actions to the feature. Keep keyboard focus, selection and measurements local.     |
| A private draft                   | Feature model and editor hooks                         | Apply edits, undo and redo. Coordinate leaving the editor, saving a copy and resolving a conflict.                                |
| A campaign or table session       | [Stores](../src/stores)                                | Share the current campaign, pending writes and live connection across pages. Own work that survives closing a panel.              |
| A native or remote command        | [Typed bridge](../src/lib/tauri.ts)                    | Translate a feature request to a command and its result. Keep platform differences out of the view.                               |
| A file or its revision            | [Rust storage](../src-tauri/src/storage)               | Validate, read, merge and write the campaign files. Preserve unrecognised Markdown and metadata. Resolve references by stable ID. |
| What an audience can see          | [Table sharing](../src-tauri/src/table/share.rs)       | Apply audience and source rules before producing a player response, scene image or overlay. Recheck changes before delivery.      |
| Who is connected and what is live | [Screen host](../src-tauri/src/table/server/screen.rs) | Own pairing, presentation revisions, group commands, playback clocks and delivery acknowledgements.                               |
| What a TV paints or plays         | [Receiver](../src-tauri/web/screen.js)                 | Render the approved output, follow the host clock, report progress and release retired resources.                                 |

### Returning after a host restart

A host tells clients two things about itself: `run` is new each time hosting starts, and `table` stays the same for one host key and one campaign. [One module](../src/lib/table-return.js) shared by the app and the browser pages uses them on a 401 to tell a removed seat from a restarted host. The app, the phone page and the GM's browser page then check a [proof signed by the host key](../src-tauri/src/table/proof.rs) before they ask for the seat back with a name, device key or signature. The GM's browser page remembers the key after the seat is gone, so a reload does not sign in to another computer either. [recovery.rs](../src-tauri/src/table/recovery.rs) owns `table-session.json` and decides who may come back without a code. A device says whether it was `paired` when it lost its seat; if the GM has unpaired it since, it is refused rather than seated as a guest. New state that lives only in the host's memory is lost in a restart, so say so in the resume message or give it a place on disk.

### Saving an edit

The editor changes a draft in memory. Saving sends the current revision through the bridge to storage. Storage compares it to the file, preserves unknown fields and returns the new revision. A conflicting write leaves the draft available for recovery. The library reconciles the response with folder notifications, including edits by other GMs. A local index may speed up lookups while the library is open. The campaign folder remains authoritative.

The [draft hook](../src/features/scenes/editor/use-scene-draft.ts) applies edits and history to the same selection state. The [selection rules](../src/features/scenes/editor/selection.ts) keep foreground layers separate from the selected audio track and remap IDs when duplicating a scene. The [document hook](../src/features/scenes/editor/use-scene-document.ts) owns writes and compares the draft with the saved revision and live copy.

[Navigation](../src/features/scenes/use-scenes.ts) checks the active draft again after a prompt, library read or live reply. A save can produce a new revision while the destination loads. Further edits, invalid dimensions or the loss of a confirmed live copy can invalidate the earlier decision. Closing the editor cancels an unanswered prompt.

The [cue list](../src/features/scenes/cue-list.ts) resolves playlist entries and linked session beats for both Scenes and Now playing. The [queue store](../src/stores/scene-queue-store.ts) tracks the private selection separately from the confirmed occurrence on each display. Track a repeated scene by playlist, cue and scene ID together.

The [scene library reader](../src/features/scenes/library/read-library.ts) validates the current schema and playback revision for Scenes, the queue, Show and Save Mix. Full responses include the media list, even when it is empty. Responses to layout-only requests must omit all media fields.

When a [library read](../src/features/scenes/library/use-scene-library.ts) has established a media catalog, a layout-only save can reuse it. A clip edit can leave thumbnails unchanged while still requiring a full catalog scan. Keep the two change hints separate. A missing hint, focus change, manual refresh or reconnect triggers a full read. A layout refresh racing a media update must include the media update.

### Visual cues and sound effects

[Campaign open](../src-tauri/src/storage/upgrade.rs) checks active scenes, deleted scenes and templates before normal folder maintenance. The desktop [converter](../src-tauri/src/storage/scenes/upgrade.rs) is the only reader for earlier formats. It writes a separate verified copy. The running editor and host use scene v14 and template v3. Non-video audio tracks belong to stable groups. A manual repeating cue has an explicit `repeatUntilStopped` setting, independent of a track's loop preference in a Together group. Screen commands name the presentation and target screens. Playback revision 3 is separate from the ordinary player protocol.

The editor and Rust host share the [visual preset catalogue](../src-tauri/visual-presets.json). Each preset selects a family of settings. Private trials and TVs use the same drawing code. See [Extending scene effects](scene-effects.md) for the steps to add a variation, renderer, control or built-in sound.

The [GM gallery](../src/features/scenes/effects/EffectBrowser.tsx) combines those built-ins with copies from saved scenes and an on-demand [campaign library](../src-tauri/src/storage/scenes/effects.rs). The library lives under `scenes/effects/`. Each Markdown definition has a stable ID and revision. Shared favourites live in `favourites.md`. Effect-only changes refresh the gallery independently of layouts and media. The host publishes imports by renaming a complete staged folder into `packs/<batch-id>/`. A verified interrupted batch can finish when the campaign reopens. Incomplete or changed files stay in the staging folder for review.

A scene stores a snapshot of each cue. The live host resolves the reviewed snapshot, never a library pointer. Only the [public projection](../src-tauri/src/table/share/scene/visual.rs) reaches a display. The [host](../src-tauri/src/table/server/screen/visual.rs) tracks up to 12 active cues per screen by row ID. A Together group shares a start time. Each play has a sequence, deadline or hold, paint receipt and optional linked voice. The [shared overlay](../src-tauri/web/screen-cues.js) uses those sequences to keep repeated effects independent. Only TVs acknowledge paint. Cards and transparent artwork travel separately as bounded, revalidated PNGs tied to the occurrence. The [playback revision](../src-tauri/web/playback-revision.js) is checked before pairing a TV or admitting a GM. Scene file versions and the player socket remain independent.

### Taking a scene live

The GM selects one or more displays. The host prepares the public scene from its sources, checks the intended audience and associated media, then sends the approved result to receivers. A request to show a scene and a receiver confirming that it painted the scene are separate events. A spare screen only protects a live copy once it has confirmed the picture. Preserve that distinction through navigation, reconnect and replacement.

Private audition and TV playback have different device lifecycles. They should use the same timing rules for the same authored track. The host owns the shared start time, delays and channel membership. Keep Web Audio nodes, timers and decoder state local to the player that created them.

The [GM controller](../src/features/table/screen-controller.ts) gives each workspace one [screen session](../src/features/table/screen-session.ts). It shares the selected destination, host status and command generation across [live edits](../src/features/table/screen-live.ts), [copy recovery](../src/features/table/screen-copies.ts) and [playback controls](../src/features/table/screen-playback.ts). Use the same session to reject stale replies when switching screens. The [scene editor](../src/features/scenes/SceneOutput.tsx) uses read-only recovery to open a confirmed TV copy, then private Preview and explicit Show to replace a layout. Its editing gestures never request an update proof. [Now playing](../src/features/table/NowPlaying.tsx) owns [running scene controls](../src/features/table/use-running-scene.ts). The selected presentation determines the layout and clock audience independently of the watched screen. The host validates the exact picture before approving another update. Camera movement can be coalesced. Discrete changes must build on the last confirmed result.

[Now playing](../src/features/table/use-show-cue.ts) follows the selected presentation. The [presentation command](../src/features/table/present-cue.ts) rechecks the saved cue and intended screens before dispatch. The host’s presentation ID groups TVs that share a picture, including those with no local channels. Only receivers with playback participate in the mixer.

All prepared media use [playback copy v3](../src-tauri/src/storage/scenes/clips/prepared.rs). The desktop [media upgrade](../src-tauri/src/storage/scenes/clips/upgrade.rs) verifies each affected recording, copy and approval before rewriting metadata in the staged campaign. When an old index lacks sample timing, the upgrade verifies the fragments and derives their timing from the MP4. Approval stays bound to the verified bytes. Revoked or private copies stay unavailable to displays. The live manifest supplies explicit video profiles, sample boundaries and cue volume behaviour. Private rehearsal reads the same video sample times from the local copy. Neither player estimates a final frame from the trim duration.

The [Rust profile definitions](../src-tauri/src/storage/scenes/clips/avc.rs) and [browser profile definitions](../src-tauri/web/video-profiles.js) use the same [codec fixtures](../tests/video-profiles.json). A group command checks a stream once per path, cut and revision. Each owner is still checked separately. Independent operations never reuse a prior validation result.

### Changing what players see

Add player-visible behaviour to the [shared display](../src-tauri/web/screen-display.js) and its playback, visual or mark modules. The [TV](../src-tauri/web/screen.js) owns pairing, speakers and paint reports. [PlayerDisplay](../src/features/table/PlayerDisplay.tsx) mounts the same document and drawing code in the GM window. Its [observer](../src-tauri/web/screen-observer.js) accepts either a silent live snapshot or a private rehearsal. Resizing Now playing keeps the same display and video players. Edit keeps authoring guides, selection and GM-only artwork outside the player image.

For new data, start with the [host output](../src-tauri/src/table/server/screen/observer.rs) and the existing sharing rules. Include changes in the output version. Send approved resource references separately from bytes and bind each read to the paired TV and current presentation. Keep GM-only hit areas, write permissions and receiver credentials out of the display. Watching a TV never confirms its picture. Rehearsals use local time and private assets without joining the live watch.

Keep the last approved picture visible while decoding a redraw of the same Show on the same paired TV. Swap it in one paint. A burst of changes shares one 1.5-second deadline. Blank, a different Show or loss of the watch clears the old picture immediately. Keep timers on their original clocks and suspend new gestures until the picture and tool permissions are current. For a new live control, extend the [Now playing browser test](../tests/browser/monitor-continuity.mjs) to check every animation frame while the watch or image is delayed. Checking only the final picture can miss a flash.

The [shared tool controller](../src/features/table/screen-tools.ts) owns permission, colour, deadlines and cancellation in Now playing. Map gestures and scene controls share a separate picture proof. A GM can watch one TV, move a shared map on both TVs and send a ping only to the watched TV.

Extend the [display fixture](../tests/fixtures/display-output.json) and [browser checks](../tests/browser/display-parity.mjs) with an expected visible result. Rust checks the fixture against the host output. The browser checks the receiver, both sizes of Now playing and the private player preview. The opt-in Rust test `browser_media_walkthrough` runs two receivers and a joined browser GM against a temporary table.

### Changing a picture that a TV shows

A change to a running Show does not send the picture again. Everything that makes one, a live edit, a turn, a drag, the next day or a saved page, ends in `Session::update_picture` in [pieces.rs](../src-tauri/src/table/server/screen/pieces.rs). It picks the quickest route that is right for each display:

1. **Pieces.** A new turn or a token's move is a few positions, and any sprite the display lacks.
2. **A change to the still picture.** Anything else in the picture: a counter, dice, a date, text, a layer that is shown, hidden or resized, a dragged map.
3. **The whole picture**, for a display that can do neither. That is an older app, another film, or a clock that runs over the picture and has to change with it. Lit places on a map also need it when they move.

A new kind of layer gets the second route without any code of its own:

1. Draw it in [scene.rs](../src-tauri/src/table/share/scene.rs) from its scene item and its approved sources, and nothing else. The same input has to give the same pixels, because the host finds a change by comparing two pictures.
2. Add it to `LAYER_KINDS` in [scenes.rs](../src-tauri/src/storage/scenes.rs). The test [kinds.rs](../src-tauri/src/table/server/live/tests/screens/pictures/pieces/kinds.rs) then fails until you add an example of it. It moves, hides and shows every kind on a TV and in a GM's preview, and fails if one needs a whole picture. Only add to its list of exceptions with a reason.
3. If the GM can change its value from **Now playing**, add that to `classify` in [change.rs](../src-tauri/src/table/server/screen/change.rs). `Change::Value` draws the picture again from memory and lets the GM press on. `Change::Review` waits until the TV shows it.
4. Do not send bytes to a display, or replace its picture, in any other way. For something that moves by itself, like a pointer, an effect or a clock, use an overlay with its own small numbers in the poll.

[stage.rs](../src-tauri/src/table/share/scene/stage.rs) splits every scene into a still picture and sprites, and flattens the same pieces for a display that cannot draw them, so both show the same thing. A display that sends `pieces` in its poll downloads the sprites inside the PNG, in a private `cfPc` chunk that other readers skip. [screen-pieces.js](../src-tauri/web/screen-pieces.js) draws them. The picture revision, its paint receipt and its lease stay as they are for the TV, so a change never waits for one and cannot keep a withdrawn picture alive. A GM's app still sees a new revision for every change, so a tool, an approval or a second press made for the one before is refused as it always was. Pieces are named by their content: a lost or skipped reply corrects itself on the next poll.

When the display polls, [change.rs](../src-tauri/src/table/share/scene/change.rs) works out the change from the picture that display confirmed: which map to slide, how far, and the parts that are new. A slow display therefore skips steps instead of falling behind. Maps lie on whole pixels, so a pan moves their pixels by whole numbers. Large parts come at lower quality first, and exact once the picture has rested for a moment. The display never holds a part of the map outside its frame, and gets no change once its own source check is due until that check has passed. One that keeps asking without applying a change gets the whole picture.

A GM's preview asks for the same change with `from`, the name of the picture it shows. The host keeps the last few pictures that previews read, and sends the whole one when it no longer has that name or the change is as large. A preview keeps the GM's own copy of a map on top until it has the picture of where the drag ended.

A display must never hold what the flattened picture hides. Pixels under a solid layer are cut out of the sprites, a compact turn order sends only the names it shows, and hidden combatants have no sprite or position. Tokens are numbered at random, so a missing number says nothing either. Keep that true for a new kind of layer and extend the [stage tests](../src-tauri/src/table/share/scene/tests/stage.rs).

### Keeping new private data private

A player's copy of a page carries only the frontmatter keys that `player_fields` in [share.rs](../src-tauri/src/table/share.rs) names for its kind, so a new key is private until you add it there. `relations` is the one exception: [relations.rs](../src-tauri/src/table/share/relations.rs) puts back only the rows a player may see. The value goes whole for a sheet or stat block, so a new field inside one of those does reach players. A test compares that list with the fields in [fields.rs](../src-tauri/src/storage/import/fields.rs) and fails until a new one is named as the players' or the GM's. Hosts before 0.8.0 send every key they don't know to be private. Until few people run those, don't store something private in a page's frontmatter without a release in between. Private data that isn't part of a page is safer in its own file outside `elements/`, as the [party stash](../src-tauri/src/storage/stash.rs) does. Ordinary sharing never reads it, and [one module](../src-tauri/src/table/share/stash.rs) decides what players get.

A player's response must also hide that a private edit happened. Its version and time come only from what that player can see.

### Adding a plugin

List the plugin in [plugins.rs](../src-tauri/src/storage/plugins.rs) with a stable ID, then give it a panel in [surfaces.ts](../src/features/plugins/surfaces.ts). The [sharing rule](../src-tauri/src/table/share/plugins.rs) tells players only about plugins that are on for them. Hiding a button is not a permission check: a plugin that sends anything over the table needs the host to read the setting for each request, as [chat](../src-tauri/src/table/share/chat.rs) and the stash do. The phone page is separate, so add the plugin there too if players need it.

### Importing many pages at once

The [vault](../src-tauri/src/storage/import/vault.rs) and [adventure pack](../src-tauri/src/storage/import/pack.rs) readers decide what to write. Both hand it to the same [batch](../src-tauri/src/storage/import/mod.rs), which stages complete files in a hidden folder and commits them with renames while holding the campaign lock. An interrupted commit is undone at once or finished when the campaign next opens. Use the batch for any new importer. Which files a pack may hold and an import may write is decided by one [list of places](../src-tauri/src/storage/import/place.rs).

### Removing media

The [editor inventory](../src/features/scenes/library/use-media-references.ts) identifies references in the open draft, saved files and Recently deleted. [Storage](../src-tauri/src/storage/scenes/references.rs) rechecks the files while holding the campaign lock. Picture confirmation names the saved and trashed revisions separately. Moving a scene between those lists requires a new review. A referenced playback copy cannot be removed until its tracks have been removed from recoverable scenes. The original clip and each playback copy are checked separately.

### Editing campaign elements

Sessions, encounters and stat blocks use [one draft hook](../src/features/bible/use-element-draft.ts). Typing waits 400 ms. Immediate edits include outstanding text. A drag waits for the drop. Closing the editor flushes the latest patch into the [campaign store](../src/stores/campaign-store.ts), which handles versions, failed writes and retries. Player edits continue through their own [save queue](../src/features/player/player-saves.ts).

[Import limits](../src-tauri/src/storage/assets.rs) apply before allocation and during the file read for both native and LAN imports. PDF extraction and slicing read the file on a worker. [Element targets](../src-tauri/src/storage/links.rs) share UUID validation across indexing and table views. Frontend navigation preserves the ID spelling stored in the link.

The [panel loader](../src/components/deferred-panel.tsx) starts large features on demand. Keep it inside the surrounding workspace so a missed download can be retried without reloading other panes. Character creation and the sheet use the same [choice button](../src/features/templates/ChoiceChip.tsx), including pressed and locked states.

## Organise by responsibility

Keep a feature together while it is small. Split a growing feature where a rule, lifecycle or test has a clear owner. For scenes, the following is a **target layout**. Migrate individual responsibilities as they change. Existing entry points can continue importing the extracted modules.

```text
src/features/scenes/
  ScenesPanel.tsx    Composes the workspace and connects commands
  editor/            Draft transitions, selection, history and navigation
  library/           Library refresh, reconciliation and media lookup
  canvas/            Layout, gestures and rendering the editable canvas
  inspector/         Layer properties and validation feedback
  audio/             Mixing, playlist authoring and private audition
  video/             Video placement, posters and playback settings
  presentation/      Preview, destinations and confirmation receipts
  session/           Cue ordering and run-session controls
  model/             Pure transformations, equality and geometry
```

| When adding a feature       | Choose this boundary                                                                                                                                                                                                                                                                            |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A new audio option          | Define its stored default, equality and playback meaning together. Check converted scenes with the field omitted as well as newly saved files.                                                                                                                                                  |
| A new map detail            | Extend [map selection](../src-tauri/src/table/share/map.rs) and its editor projection. Test both visible and hidden details in the player and scene views.                                                                                                                                      |
| A new live command          | Keep target selection and cancellation in the controller. Validate the screen revision and apply the operation on the host. Test a delayed reply after navigation.                                                                                                                              |
| A reusable UI control       | Start in its feature. Promote it to [shared components](../src/components) when a second feature needs the same behaviour and accessibility semantics.                                                                                                                                          |
| Dragging inside the page    | Use [`useListDrag`](../src/components/use-list-drag.ts) for the order of a list and [`useDragOnto`](../src/components/use-drag-onto.ts) for dropping on a surface. HTML drag and drop does nothing in the Windows app, whose window takes drops to accept files. Offer a click or keys as well. |
| A rule used by two runtimes | Share a pure module or data file where the runtimes can load it. When Rust and the browser must implement it separately, use paired test cases with the same inputs and expected outputs.                                                                                                       |

## Review a change

- Give each transition one owner. A toolbar and a keyboard shortcut should dispatch the same action.
- Separate comparisons for saved content, public appearance and file revision. A private note can affect recovery without requiring a TV repaint.
- Keep transient playback state out of scene files. Preserve per-display settings when changing the shared mix.
- Measure repeated work with command counts, lookups and mounted players. Record elapsed time separately on representative hardware.
- Exercise the appropriate boundary. Use pure model tests for rules, React tests for state transitions, browser tests for layout and media, and Rust storage or loopback tests for files and delivery. See the [verification checklist](plans/project-structure.md#verification).
