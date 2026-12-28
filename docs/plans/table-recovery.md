# Recover a table after a host restart

**Implemented, not yet checked by hand on real devices · 27 December 2026 · First of three [local table reliability](README.md#local-table-reliability) plans**

Ninety minutes into a session the GM's laptop crashes. They reopen the campaign, see **Your table closed unexpectedly at 20:14** and press **Resume table**. Every phone still showing "trying to reconnect" sits back down by itself, under the same name, with the same half-written note. Nobody reads out a code.

> **Status.** All four steps are built and covered by Rust, loopback, store and browser tests. The by-hand check at the end of [Tests](#tests) has not been done, so there are no measured return times yet. The section below describes the app before this plan.

## What happened before

- [`table_start_hosting`](../../src-tauri/src/table/mod.rs) makes a new code and the [server](../../src-tauri/src/table/server.rs) starts with no seats. Every old seat token gets a 401.
- The [table store](../../src/stores/table-store.ts) and the [phone page](../../src-tauri/web/player.html) treat that 401 as final: "Your table session has ended." The player returns to the join form.
- A paired device can join again without a code, but somebody has to press Join. A guest needs the new code unless the table is listed on the network.
- A device whose seat the GM removed gets the same 401. A client cannot tell being removed from a restart, so it must not simply rejoin on every 401.

## What the GM and players see

| Situation                                  | Result                                                                                                                                                                           |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The app crashed or the computer lost power | On opening that campaign: **Resume table** or **Don't resume**. Hosting never starts by itself.                                                                                  |
| The GM resumes                             | Same code, same listing choice and the same port when it is free. Paired devices and the guests who were seated come back.                                                       |
| The GM starts a fresh table instead        | New code. Paired devices still come back by themselves. Guests follow the usual rules for joining.                                                                               |
| The GM pressed **Stop hosting** or quit    | The table ended on purpose. Players are told so and nothing is offered later, as now.                                                                                            |
| A person was removed before the crash      | Their device is not let back in automatically. They can join by hand under today's rules.                                                                                        |
| A device cannot be let back in             | Its join form opens with the address and name filled in and says why.                                                                                                            |
| The port was taken                         | Resuming works on another port and the panel says that browsers must scan the new QR code. A browser keeps its device key per address and port, so it may count as a new device. |

Chat, minigames, typed-but-unsent messages, the spotlight and an active safety pause are in memory only and do not come back. The resume message says so. If a pause was in force, the GM would not know, so the message always adds: "If the game was paused, check with the table before going on."

TVs still need fresh approval. The [screen plan](screen-mode.md#pairing-and-access) forbids reviving a display credential, and this plan does not change that.

## Design

### 1. Tell one table and one run from another

Add two fields to `TableInfo`:

- **`run`**: a random ID made each time hosting starts. A 401 with the same `run` means "you were removed". A different `run` means "the host restarted".
- **`table`**: a stable, opaque ID for this host and campaign: a truncated SHA-256 of the host's public key and the campaign ID. It stops a client from rejoining when the GM comes back with a different campaign.

Give the hosting machine its own Ed25519 **host key**, kept beside the device key in the store in [`identity.rs`](../../src-tauri/src/identity.rs). It must be a separate key. A joining device signs whatever nonce a table sends it, so a hostile table could get the device key to sign a forged host proof.

Add `GET /api/host-proof`. The client sends 32 random bytes and gets back the host's public key and a signature over a fixed prefix, `table`, `run` and those bytes. Native clients remember the key at a successful join. Before any automatic rejoin they require a valid proof from that key.

This stops another machine from posing as the table later. It does not stop someone who can relay traffic between the two on an unencrypted network. That limit exists today and only [encryption](table-communication.md) removes it.

### 2. Keep just enough to resume

Write `table-session.json` in the app's data directory, not in the campaign folder, which may be synced or shared. Rust owns it. It holds:

- campaign ID, start time and last update
- join code, port and whether the table was listed
- for each seated guest with a device key: fingerprint, name and whether they entered the code
- fingerprints of devices the GM removed

It holds no seat tokens, messages, campaign text or safety state. Paired devices are left out because `campaign.json` already lists them.

Replace the file atomically when a guest joins or leaves, somebody is removed or the listing switch changes. Coalesce changes within a second, except a removal, which is written before the command returns. Delete it on **Stop hosting**, on a normal quit and when the GM declines to resume. Whenever it goes, move the removed devices to `table-removed.json` until that campaign is hosted again or 12 hours have passed. Ignore the file after 12 hours, for another campaign, or if it cannot be read. A failure to write it must never stop hosting: show "This table can't be resumed after a crash" in the panel.

Update "Something else" in the [troubleshooting guide](../troubleshooting.md#something-else), which lists everything the app writes outside the campaign folder.

### 3. Let devices back in

Add `rejoin: true` to `JoinRequest`. The usual signed challenge still applies. For a rejoin, the host:

1. refuses any device in the removed list, paired or not
2. seats a paired device through `seat_paired`, reading its role from the registry now
3. seats a listed guest under the saved name without a code, restoring `entered_code`
4. sends anyone else through the normal join rules

Every other check stays: name clashes, the 64-seat limit, playback version and join limits. A saved guest entry is spent only when the seat is granted.

### 4. Change the clients

On a 401, fetch `/api/table` before giving up.

- **Same `run`**: leave the table, as today.
- **New `run`, same `table`, valid proof**: rejoin once, with a random delay of up to two seconds so a full table does not arrive at once.
- **Anything else**: leave, with the join form filled in.

Do not reuse `attach` or `detach` for this. They clear the page list, chat, theories and the GM screen. Add a `reseat` step that swaps the Rust session underneath and keeps the open page and its drafts. The first frame on every socket is already a full snapshot. If the person or role differs after rejoining, fall back to the full `attach`.

On the phone page, put the same decision in a small module under `src/lib/` that the host serves, so both clients share one tested function. The page checks the host's proof too: after a [network change](network-changes.md), another computer may answer at the address it was opened at.

Where the credential store cannot be used, the host key lasts only for one run and nobody can come back by themselves. The key is not written anywhere less protected. The session file keeps the `table` ID, so the resume card can say when players have to join again by hand, and the panel says so while hosting.

An older host sends no `run`. Clients then behave as they do now. An older client ignores the new fields and shows its join form.

## Order of work

1. `run`, `table`, the host key and the proof, with tests. No visible change. [Following a network change](network-changes.md) needs this step too.
2. Automatic return of paired devices in the app and the phone page.
3. The session file, **Resume table** and returning guests.
4. Guides: [playing at the table](../playing-at-the-table.md) and [troubleshooting](../troubleshooting.md).

## Tests

- **Rust:** a removed device cannot rejoin before or after a restart. A listed guest can, once, and only with their own key. A copied fingerprint without the key fails. A proof signed by the device key fails. A corrupt, old or foreign session file is ignored. **Stop hosting** and quitting delete the file.
- **Loopback:** start a host, seat a paired player, a guest and a second GM, drop it without a close frame, start it again and check that all three return with the right roles. Repeat after revoking the GM role while the host is down.
- **Frontend:** a sheet edit and a note in progress survive `reseat`. A changed identity does not inherit them. A same-`run` 401 never triggers a rejoin.
- **By hand:** end the app from Task Manager with the Android phone, a phone browser and a second computer seated. Time how long each takes to return after **Resume table**.

## Decided: a crash keeps the join code

**A resumed table keeps its old join code** (decided 28 December 2026), so latecomers can use the code already on the whiteboard. A fresh start still makes a new one.
