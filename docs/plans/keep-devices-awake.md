# Keep devices awake at the table

**Built, checked on an Android phone, not yet on computers · 28 December 2026 · Second of three [local table reliability](README.md#local-table-reliability) plans**

The GM talks through a long negotiation without touching the laptop. It stays awake, so the table does. A player's phone lies face up beside their dice with the character sheet still showing, because they asked it to.

## Before this plan

- Nothing asks the operating system to stay awake while hosting. When the computer sleeps, every player sees "trying to reconnect". The [troubleshooting guide](../troubleshooting.md#a-player-is-stuck-on-trying-to-reconnect) lists it as a cause.
- [`MainActivity.kt`](../../src-tauri/gen/android/app/src/main/java/dev/campaignforge/app/MainActivity.kt) keeps the screen on only when the app is a TV display. A seated player's phone follows its normal timeout.
- When a phone sleeps, its page stops running. It cannot buzz for a [turn](turn-alerts.md) or show a [roll request](roll-requests.md) until somebody wakes it.

## What this can and cannot do

| Device                     | Behaviour                                                                                                                                                 |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GM's computer, plugged in  | Stays awake while hosting. Its display may still turn off.                                                                                                |
| GM's laptop on battery     | Stays awake where the system allows. Many Windows laptops stop honouring the request on battery, so the panel says **Plug in to keep the table running**. |
| Lid closed or Sleep chosen | The computer sleeps. The app does not try to override the user.                                                                                           |
| Player in the Android app  | If the player asks for it, the screen stays on while they are seated and the app is in front.                                                             |
| Player in a browser        | Not possible on the usual unencrypted table. The help text suggests a longer screen timeout or the Android app.                                           |
| TV display                 | Unchanged.                                                                                                                                                |

Two platform rules shape this:

- Windows ends "stay awake" requests about five minutes after the sleep timeout on Modern Standby machines running on battery, and clears them when the user chooses to sleep. See [PowerSetRequest](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-powersetrequest).
- Browsers offer the [Screen Wake Lock API](https://developer.mozilla.org/en-US/docs/Web/API/Screen_Wake_Lock_API) only on secure pages. The default table uses plain HTTP. Do not work around this with a hidden looping video.

## Design

### The hosting computer

Add `src-tauri/src/awake.rs` with one type, `KeepAwake`, that holds the request and releases it on drop. Store it in `Host` in [`table/mod.rs`](../../src-tauri/src/table/mod.rs). Stopping, quitting and a failed start then release it with no extra code.

| System  | Method                                                                                                                                                                                                                                 |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows | `PowerCreateRequest` and `PowerSetRequest` with `PowerRequestSystemRequired`. The request belongs to a handle, unlike `SetThreadExecutionState`, which belongs to a thread. Add the features to the existing `windows-sys` dependency. |
| macOS   | An IOKit power assertion that prevents idle sleep but lets the display turn off.                                                                                                                                                       |
| Linux   | The desktop's session manager where there is one (GNOME and its relatives), otherwise a `systemd-logind` sleep inhibitor. Without either, report that it is unavailable. See [As built](#as-built).                                    |

Before writing the macOS and Linux parts, check whether a maintained crate covers them at a reasonable size. Windows goes first either way, since it needs no new dependency.

Report one of three states in `HostStatus`: `on`, `off` or `unavailable`, plus whether the computer is on battery. A failure is a note in the panel and never blocks hosting.

The setting **Keep this computer awake while hosting** sits in the Table panel and is on by default. It belongs to this computer, so store it with the app's settings, not in `campaign.json`.

### The Android app

Add a second message channel, `campaignForgeAwake`, that accepts `on` and `off` from the same trusted origins. Do not add a mode to `campaignForgeDisplay`: that channel also controls full-screen mode and the Back button.

`MainActivity` keeps both answers and holds the window's `FLAG_KEEP_SCREEN_ON` while either is true. The WebView's own `keepScreenOn` will not do: Chromium uses it for its own screen locks, and clears it when one ends. Leaving a table must not switch off a TV's lock, and leaving display mode must not switch off a player's.

The frontend sends `on` when a player who switched the setting on is seated and connected. It sends `off` when they leave, turn the setting off, or have been disconnected for five minutes. That last rule stops a phone burning its battery overnight at a table that is gone. Send `off` on startup too, as [`main.tsx`](../../src/main.tsx) already does for display mode.

The setting **Keep the screen on at the table** goes in the player's own menu, off by default, saved on the device. Say beside it that it uses more battery. Android clears the flag itself when the app goes to the background.

The iOS build is still being set up on another branch. When it lands, use the same `on` and `off` messages there.

## As built

- **Crates.** [keepawake](https://crates.io/crates/keepawake) is maintained, but on Linux it only asks logind, and it brings a builder macro along. The macOS part is four IOKit calls and the Linux part two D-Bus calls, so `awake.rs` makes them itself with `core-foundation` and `zbus` 5, which Tauri, the opener plugin and keyring already build.
- **Linux asks GNOME first.** GNOME decides about idle sleep from its own session manager, and before systemd 257 a logind lock does not stop a suspend asked for by the same user. A logind lock alone would report `on` and still let such a computer sleep.
- **The logind lock covers `sleep` only.** KDE reads an `idle` lock as "keep the display on".
- **Known limit.** From systemd 257 a logind lock may also refuse a **Sleep** the user chose, on desktops that use it. GNOME is not affected.
- **Windows is asked again when the display comes on.** It drops the request when the user chooses to sleep, so a request made once would be gone after a dinner break while the panel still said it was on. The display coming on means somebody is there. A resume alone does not: a laptop can wake by itself in a bag. macOS and Linux keep their locks through a sleep.
- **The player's setting** is in the **At the table** sheet on a phone. On a tablet it is under a gear beside **Leave table**, since the shared player view had no menu. It shows only where `campaignForgeAwake` exists.
- **Both settings** are in `localStorage`, like the backup reminder in the same panel.

## Order of work

1. Windows request, status and setting.
2. Android channel and player setting.
3. macOS and Linux.
4. Guides: hosting and phones in [playing at the table](../playing-at-the-table.md), and the sleep advice in [troubleshooting](../troubleshooting.md).

Steps 1 and 2 are independent and can ship separately.

## Tests

- **Rust:** a fake backend counts requests. Starting takes one, starting twice still holds one, and stopping, a failed start and dropping `Host` release it. An error leaves the table running and reports `unavailable`.
- **Frontend:** joining, leaving, the five-minute timer, reconnecting and the setting send the right messages. Display and seated states do not cancel each other.
- **Windows by hand:** `powercfg /requests` lists the app while hosting and not afterwards. Set sleep to one minute and leave the machine alone for ten with a player seated, once plugged in and once on battery. Record what the battery run does.
- **On the connected Android phone:** set the screen timeout to 30 seconds. Check it stays on while seated, times out after leaving, and times out while another app is in front.

The automated tests are in place. On 28 December 2026 a Pixel 8a with a 30-second timeout stayed on while seated, and slept about 30 seconds after leaving or switching the setting off. Both settings worked in the running apps.

**Still to check by hand:** the Windows sleep and battery runs, a phone with another app in front, and any run on macOS or Linux, where the code has only been compiled.

## Decided

**Player screens do not stay on by default** (28 December 2026). Each player switches it on for their own phone. Until they do, the phone sleeps as usual and shows no turn alert or roll request while it does. The hosting computer's setting is on by default.
