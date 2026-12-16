# Project structure and refactoring plan

**All six phases implemented locally** · [Architecture guide](../architecture.md) · [Roadmap](../../ROADMAP.md) · [Scene workflows](scene-workflows.md) · [Media plan](scene-media.md)

The refactor preserves campaign files, audience rules and compatibility with older editors and screens. Automated checks cover the code paths below. Physical speaker timing, Wi-Fi recovery and TV compatibility still need the [two-display walkthrough](screen-mode.md#delivery-and-acceptance).

## Progress in this checkout

| Phase                    | What changed                                                                                                                                   | Where to start                                                                                                                                                                                                                          |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Playback and recovery | The private player and receiver share gain calculations. Recovery compares saved layout defaults consistently.                                 | [Playback gain](../../src-tauri/web/playback-gain.js) and [layout fixtures](../../tests/scene-layout.json)                                                                                                                              |
| 2. Library and previews  | Layout reads skip media scans. Identical preview frames and stream checks are shared within a single operation.                                | [Library reads](../../src/features/scenes/library/use-scene-library.ts), [preview frames](../../src/features/scenes/presentation/PreviewFrames.tsx) and [group validation](../../src-tauri/src/table/server/screen/playback/program.rs) |
| 3. Navigation            | Draft state, selection, history, file revisions and prompts have separate owners. Staging checks the destination before replacing a draft.     | [Editor hooks](../../src/features/scenes/editor) and [navigation](../../src/features/scenes/use-scenes.ts)                                                                                                                              |
| 4. Presentation          | Destination controls, preview and live status share one controller for pairing, edits, recovery and playback.                                  | [Presentation](../../src/features/scenes/presentation) and [controller](../../src/features/table/screen-controller.ts)                                                                                                                  |
| 5. Media and storage     | Reference checks cover saved and trashed scenes. Unreadable copies identify the affected file. Import, routing and playback share codec cases. | [Storage checks](../../src-tauri/src/storage/scenes/references.rs) and [AVC cases](../../tests/video-profiles.json)                                                                                                                     |
| 6. Other editors         | GM editors share draft timing. Document reads, element links and character controls have common implementations. Heavy views load when opened. | [Draft hook](../../src/features/bible/use-element-draft.ts), [storage](../../src-tauri/src/storage) and [panel loader](../../src/components/deferred-panel.tsx)                                                                         |

## 1. Make playback and recovery consistent

- Compare private and live gain at different playback rates, loop boundaries and overlapping fades. Use one calculation for both players.
- Keep a triggered sound effect until the calibrated speaker has finished it. Check the active clock separately from the scheduled time of the next cue. Preserve the receiver channel limit.
- Make omitted audio defaults equivalent to explicit defaults for saved layouts. A real mix change, hidden layer edit or GM note must still trigger live-copy protection. Preserve revision conflict checks.
- Use the same media eligibility decision for search labels, default selection and the action available to the GM. Cover silent video and audio-only copies.

## 2. Reduce repeated work

- Coordinate successful writes and folder notifications. A local save and its matching event should cause at most one library read. An unrelated external edit during the read must still reach the editor.
- Separate layout refreshes from asset checks. Index clips by stable ID for the lifetime of each library snapshot. Verify that replaced and revoked copies cannot survive a refresh.
- Group preview frames by aspect ratio and keep the screen names visible. Measure mounted video elements with two equivalent landscape screens and a portrait display.
- Profile repeated validation across screens. If it is significant, share checks for an identical cut and revision within a single validation pass. Retain per-controller checks and checks around segment reads.

## 3. Give navigation a single owner

Move library reads, draft transitions and selection out of the editor coordinator in small steps. Give staging one teardown path. Test missing cues, repeated occurrences, cancelled changes, a pending target choice and delayed live-edit replies. Count local controller calls separately from commands sent to the host.

## 4. Separate presentation and screen control

Extract destination controls, preview frames and live status from the output panel. Split pairing, live session management and transport commands behind the existing controller interface. Keep one source of truth for the selected display, session epoch and revision. Rehearse replacing the last live copy and disconnecting while a command is pending.

The [controller tests](../../tests/gm-screen.test.mjs) and [live scene tests](../../tests/live-scenes.test.mjs) cover replies that arrive after a display switch or a reconnect. The [presentation tests](../../tests/scene-presentation-controls.test.mjs) cover focus, blanking and the two preview modes.

## 5. Reconcile media and storage rules

Report active and trashed references through one inventory. Keep explicit confirmation for picture deletion and block deletion of referenced playback copies. List unreadable copy records so the GM can repair files that prevent deletion. Use common codec cases for import, routing, receiver support and delivery. Test restoring a scene after managing its media.

The [browser regression](../../tests/browser/scene-media.mjs) changes a trash revision while the GM is reviewing a picture and checks that confirmation expires. The [storage tests](../../src-tauri/src/storage/scenes/tests.rs) cover a restore after confirmed picture deletion. The restored scene retains its source ID so the missing picture can be replaced.

## 6. Extend the structure across the app

Consolidate repeated GM draft timers in sessions, encounters and stat blocks. Keep the player save queue and version checks intact. Test closing during a pending write, retry after a failed save and immediate structural edits. Then consolidate document size checks, link parsing and repeated controls where their behaviour matches.

## Verification

The first regressions measure work in a synthetic campaign. They are reproducible with the checks below.

| Scenario                                                                                            | Before                                                                | Expected after the change                                                                                                                      |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| [Save and immediate local notification](../../tests/scenes-editor.test.mjs)                         | Two library reads                                                     | One read. A later external change still supersedes the result.                                                                                 |
| [Stage one saved cue](../../tests/scenes-editor.test.mjs)                                           | Three local calls to stop live editing and two to close the panel     | One of each, with no teardown during a pending target selection.                                                                               |
| [Resolve media in a 16-track mix with 500 clips](../../tests/scene-media-index.test.mjs)            | Repeated linear searches when adjusting a level                       | One traversal per list for the snapshot. A new list rebuilds the index.                                                                        |
| [Preview two video layers on 720p and 1080p landscape screens](../../tests/browser/scene-media.mjs) | Four preview video elements                                           | Two. Adding a portrait screen brings the total to four.                                                                                        |
| [Compare private and live audio](../../tests/audition-gain.test.mjs)                                | Fades diverged on loops, overlapping fades and changed playback rates | Equal gain at each sampled time, including a loop shorter than the mixer interval.                                                             |
| [Save a layout with a loaded media library](../../tests/scenes-editor.test.mjs)                     | Every save listed clips and hashed every picture.                     | No catalog scan on a layout-only save. A clip change during the write forces a full read.                                                      |
| [Commit one cut to eight screens](../../src-tauri/src/table/server/live/tests/screens/playback.rs)  | One check per destination for the same stream.                        | One per group operation. Eight independent polls still perform eight checks, and reading a fragment still performs two.                        |
| [Save while editing a GM panel](../../tests/element-draft.test.mjs)                                 | Three independent timer implementations.                              | One draft hook flushes on close and preserves pending text through structural edits and retries.                                               |
| [Open the production workspace](../../tests/browser/built-workspace.mjs)                            | The minified entry script was 2,780,291 bytes.                        | The measured entry script was 424,569 bytes. The largest chunk was 453,536 bytes. These measurements exclude other scripts, styles and assets. |

Run focused regressions with each extraction. Before integrating, run the repository checks for the affected surfaces.

After `pnpm build`, run `node tests/browser/built-workspace.mjs` to exercise the built files with a synthetic campaign. It opens the Markdown editor, interrupts the first scene download, retries and verifies that a second visit reuses the downloaded code.

| Surface                             | Checks                                                                                                                                                                                         |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TypeScript, React and browser logic | `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm build`                                                                                                                  |
| Editor and receiver                 | `pnpm test:scenes` and `node tests/browser/screen-playback.mjs` with the media test prerequisites                                                                                              |
| Storage and host                    | `pnpm rust:test`, `pnpm rust:check`, `pnpm rust:clippy` and `cargo fmt --all -- --check` inside `src-tauri`                                                                                    |
| Physical playback                   | Follow the [two-display acceptance checks](screen-mode.md#delivery-and-acceptance). Record speaker delay, Wi-Fi recovery, display sizes and device versions separately from automated results. |

Track the original symptom and a measurable outcome for each step. A synthetic operation count can demonstrate eliminated work. Report device latency only when measured on a device.
