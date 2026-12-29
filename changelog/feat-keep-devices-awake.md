### New

- The computer that hosts a table no longer goes to sleep by itself while it hosts. On battery many laptops still do, so the **Table** panel reminds you to plug in. Untick **Keep this computer awake while hosting** to go back.
- The Android app can keep a player's screen on while they sit at a table, so they don't miss a turn or a roll request. Switch on **Keep the screen on at the table**: on a phone, behind the faces at the top; on a tablet, under the gear beside **Leave table**. It is off until then, because it uses more battery.

### For developers

- `src-tauri/src/awake.rs` holds the request to stay awake for as long as the `Host` lives, and `HostStatus` reports it as `awake`. Linux builds now depend on `zbus` directly, and macOS builds on `core-foundation`; both were already in the tree (#192).
- `MainActivity.kt` has a second message channel, `campaignForgeAwake`, which takes `on` and `off` (#192).
