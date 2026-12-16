# Built-in ambience

These original loops were synthesised offline for Campaign Forge. They use no recordings, third-party samples or remote assets.

| File          | Duration | Sound design                                                                     |
| ------------- | -------: | -------------------------------------------------------------------------------- |
| `rain.m4a`    | 29.056 s | Filtered rain wash with individual drop impacts and subtle gusts                 |
| `waves.m4a`   | 31.104 s | Uneven swells, breaking surf, foam and receding water                            |
| `thunder.m4a` | 34.048 s | A first crack about 240 ms in, followed by rolling echoes and more distant peals |

Each source uses circular synthesis and a quiet zero crossing at the join. The bundled AAC files decode at 48 kHz. If replacing one, keep a whole number of AAC frames, check the decoded length for encoder padding and listen across the join.

## Replacing a loop

Keep the clip and cut IDs in `storage/scenes/clips/builtin.rs` stable. Saved scenes use these IDs. The app calculates a new playback revision from the encoded bytes.

1. Encode mono AAC-LC with audio from the opposite ends of the loop as pre-roll and post-roll. Trim the warm-up, encoder delay and padding in whole AAC packets.
2. Mux the retained packets into an ordinary MP4 first so the AAC decoder configuration is available before writing the fragmented header.
3. Remux as one fragment with zero-based timestamps. The expected MP4 boxes are `ftyp`, `moov`, `sidx`, `moof` and `mdat` in that order. Keeping the entire loop in one fragment lets displays reuse the buffered audio when the track repeats.
4. Run the built-in sound storage test and the optional `native_clip_preview_seeks_in_webview2` and `browser_media_walkthrough` tests. The latter checks that all three tracks wrap independently on two displays.
