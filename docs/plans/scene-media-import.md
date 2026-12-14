# Scene media from YouTube

**Implemented on desktop.** The GM can [import one authorised video](../playing-at-the-table.md#import-from-youtube) from the campaign computer. Verification against the live service and installed release builds is still open.

## Workflow

1. In **Scenes → Media**, choose **Import from YouTube**. Paste one HTTPS link, choose video with sound, silent video or audio only, and select a maximum picture quality of 360p, 720p or 1080p.
2. Confirm permission for automated access, download and reuse, including any soundtrack. Review the [YouTube terms](https://www.youtube.com/static?gl=GB&template=terms) first. Editing the URL clears the confirmation. Only **Import** starts the online request.
3. Review the private original. [Prepare and approve a playback copy](../playing-at-the-table.md#prepare-a-playback-copy) before adding it to a scene. Importing never sends a new clip straight to a screen.

**Import files** remains available offline. Use a creator-supplied file or [export your own uploads](https://support.google.com/youtube/answer/56100?hl=en-GB) if the source or runtime is unsupported.

## Desktop implementation

- Rust validates the request and extracts a single video ID from a watch, short, embed or youtu.be link. The desktop helper receives the ID and import options. No campaign path, account, browser cookies or URL parameters are needed. A link containing a playlist imports only its selected video.
- The [Node helper](../../src-tauri/youtube/import.mjs) uses a pinned [DisTube ytdl-core](https://github.com/distubejs/ytdl-core) and limits requests to HTTPS YouTube and supporting media hosts. It selects compatible recorded MP4 streams. Live, upcoming, age-restricted and protected streams are unsupported.
- [Rust storage](../../src-tauri/src/storage/scenes/clips/youtube.rs) bounds streamed input to 2 GiB and uses temporary files. FFmpeg converts local streams to H.264 MP4 with optional AAC sound or MP3. The output is limited to four hours and 2 GiB. Download and conversion each time out after an hour.
- The ordinary library import validates the file and reuses duplicate content. Cancellation or a campaign change stops work. Campaigns store local media and approval records. Preview, playback and reconnect use the local copy without contacting YouTube.
- Desktop development and builds run `pnpm stage:youtube` to copy pinned dependencies, worker files and notices into app resources. Mobile builds omit the helper. Node.js and FFmpeg are [separate prerequisites](../playing-at-the-table.md#import-from-youtube) for the desktop GM. Receivers need neither tool.

## Verification

- `pnpm test` covers format selection, stream framing, source eligibility and byte limits. `pnpm test:scenes` exercises the form, confirmation, progress, cancellation, retry and duplicate handling with a simulated desktop host.
- `pnpm rust:test` covers URL validation, filenames and malformed streams. With Node.js, installed dependencies and FFmpeg available, run `pnpm rust:test youtube -- --include-ignored` to exercise the real downloader against synthetic responses, conversion, privacy, cancellation, duplicate reuse and campaign changes. These tests do not contact YouTube.
- Before release, install a desktop build and try an authorised short video in each mode. Check failure and retry with missing tools or a network interruption. Disconnect the internet, reopen the campaign, preview, show and reconnect a browser and an Android TV. Confirm that the original stays private and playback uses the approved copy.
