# Scene media from YouTube

**Implemented on desktop.** The GM can [import one authorised video](../playing-at-the-table.md#import-from-youtube) from the campaign computer. Verification against the live service and installed release builds is still open.

## Workflow

1. In **Scenes → Media**, choose **Import from YouTube**. Paste one HTTPS link, choose video with sound, silent video or audio only, and select a maximum picture quality of 360p, 720p or 1080p.
2. Confirm permission for automated access, download and reuse, including any soundtrack. Review the [YouTube terms](https://www.youtube.com/static?gl=GB&template=terms) first. Editing the URL clears the confirmation. Only **Import** starts the online request.
3. Choose **Run in background** or close Media to keep editing. The scene library and campaign sidebar show progress. Select the progress button to reopen Media and check or cancel the job. Keep the campaign open until it finishes.
4. Select the private original and choose [Prepare for scenes](../playing-at-the-table.md#prepare-a-playback-copy). When the copy is ready, add it to a scene. Importing and preparation leave screens unchanged.

**Import files** remains available offline. Use a creator-supplied file or [export your own uploads](https://support.google.com/youtube/answer/56100?hl=en-GB) if the source or runtime is unsupported.

## Desktop implementation

- Rust validates the request and extracts a single video ID from a watch, short, embed or youtu.be link. The desktop helper receives the ID and import options. No campaign path, account, browser cookies or URL parameters are needed. A link containing a playlist imports only its selected video.
- The [Node helper](../../src-tauri/youtube/import.mjs) uses a pinned [DisTube ytdl-core](https://github.com/distubejs/ytdl-core) and limits requests to HTTPS YouTube and supporting media hosts. It selects compatible recorded MP4 streams. Live, upcoming, age-restricted and protected streams are unsupported.
- The helper selects streams at the requested quality without a file size cap. At 2 GiB or above, or when any length is unknown, it returns only the metadata header. After confirmation, the helper checks the selected size again before downloading. [Rust storage](../../src-tauri/src/storage/scenes/clips/youtube.rs) verifies the header, reads bounded packets into temporary files and checks declared byte totals.
- FFmpeg copies compatible H.264 and stereo AAC streams directly into the private MP4 and converts other supported inputs as needed. Audio-only imports use MP3. The four-hour recording limit still applies. Download and conversion can each run for up to 12 hours. They stop after two and five minutes without progress respectively.
- The library hashes temporary output in bounded chunks. When the campaign and temporary folder share a volume, the importer moves the output into staging to avoid a second full write. Files picked by the GM always stay in place.
- The ordinary library import validates the file and reuses duplicate content. Cancellation or a campaign change stops work. Campaigns store local media and approval records. Preview, playback and reconnect use the local copy without contacting YouTube.
- Desktop development and builds run `pnpm stage:youtube` to copy pinned dependencies, worker files and notices into app resources. Mobile builds omit the helper. Node.js and FFmpeg are [separate prerequisites](../playing-at-the-table.md#import-from-youtube) for the desktop GM. Receivers need neither tool.

## Verification

- `pnpm test` covers format selection, stream framing, source eligibility and size confirmation. Redirect tests check the actual bytes of successive chunks and reject conflicting ranges. `pnpm test:scenes` exercises the form, confirmation, progress, cancellation, retry and duplicate handling with a simulated desktop host.
- `pnpm rust:test` covers URL validation, filenames and malformed streams. With Node.js, installed dependencies and FFmpeg available, run `pnpm rust:test youtube -- --include-ignored` to exercise the real downloader against synthetic responses, conversion, privacy, cancellation, duplicate reuse and campaign changes. These tests do not contact YouTube.
- Before release, install a desktop build and try an authorised short video in each mode. Check failure and retry with missing tools or a network interruption. Disconnect the internet, reopen the campaign, preview, show and reconnect a browser and an Android TV. Confirm that the original stays private and playback uses the approved copy.
