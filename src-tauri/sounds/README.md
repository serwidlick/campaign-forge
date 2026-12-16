# Built-in sounds

These sounds were synthesised offline for Campaign Forge. Each can play once, loop or accompany a visual cue. They use no recordings, third-party samples or remote assets.

| File          | Duration | Sound design                                                                     |
| ------------- | -------: | -------------------------------------------------------------------------------- |
| `rain.m4a`    | 29.056 s | Filtered rain wash with individual drop impacts and subtle gusts                 |
| `waves.m4a`   | 31.104 s | Uneven swells, breaking surf, foam and receding water                            |
| `thunder.m4a` | 34.048 s | A first crack about 240 ms in, followed by rolling echoes and more distant peals |

Each source uses circular synthesis and a quiet zero crossing at the join. The bundled AAC files decode at 48 kHz. If replacing one, keep a whole number of AAC frames, check the decoded length for encoder padding and listen across the join.

## Adding a loop

Place the prepared `.m4a` here. Add one `Entry` to `SOUNDS` in [builtin.rs](../src/storage/scenes/clips/builtin.rs) with a display name, a fresh lowercase clip UUID, a separate cut UUID and the `include_bytes!` path. The picker, private previews and screen playback all use this list. Record the duration and provenance above.

Keep both UUIDs stable when replacing a recording. Saved scenes use these IDs. The app calculates a new playback revision from the encoded bytes.

## Preparing and checking audio

1. Encode mono AAC-LC with audio from the opposite ends of the loop as pre-roll and post-roll. Trim the warm-up, encoder delay and padding in whole AAC packets.
2. Mux the retained packets into an ordinary MP4 first so the AAC decoder configuration is available before writing the fragmented header.
3. Remux as one fragment of at most 2 MiB with zero-based timestamps. The expected MP4 boxes are `ftyp`, `moov`, `sidx`, `moof` and `mdat` in that order. Keeping the entire loop in one fragment lets displays reuse the buffered audio when the track repeats.
4. Run the Rust tests matching `built_in_sounds`. These check all registered files, both IDs and private and screen playback bytes. The optional `native_clip_preview_seeks_in_webview2` test seeks through every recording. The `browser_media_walkthrough` test checks that Rain, Waves and Thunder wrap independently on two displays.
