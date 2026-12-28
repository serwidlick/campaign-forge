# Follow network changes while hosting

**Steps 1 and 2 built, not yet tried on two real networks · 27 December 2026 · Third of three [local table reliability](README.md#local-table-reliability) plans**

The café Wi-Fi drops, so the GM switches the laptop to a phone hotspot and the players follow. The Table panel shows the new address and QR code within ten seconds. Seated apps find the table again by themselves.

## Status

- **Built:** the host follows its own address ([`network.rs`](../../src-tauri/src/table/network.rs)) and updates the panel, the QR code and the announcement. The phone page explains itself at a number address. The guides describe both.
- **Waiting:** step 3, the app finding the table again. The host identity it needs, from step 1 of the [recovery plan](table-recovery.md#1-tell-one-table-and-one-run-from-another), is there now. Until step 3 is built, the app keeps trying the address it joined with.
- **Still to do by hand:** the two-network run under [Tests](#tests). The cause was confirmed in the code and the fix with a fake address source. Neither has been seen on real networks or devices.

Three details differ from the design below:

- After seeing a difference, the host looks again two seconds later instead of five. The panel should then change within ten seconds, its own three-second refresh included.
- The mDNS library checks for new adapters on its own timer and does not announce fixed addresses on one it finds. The host therefore registers again when the library reports the new address, which can put the announcement a few seconds behind the panel.
- The panel shows **Your address changed** for ten minutes, and only when the first address in the list has gone. It counts the people connected before the move and those who have connected since.

## What happened before steps 1 and 2

- [`table_start_hosting`](../../src-tauri/src/table/mod.rs) reads the computer's addresses once. The panel, the QR code and the network announcement keep that list until hosting stops.
- The server itself listens on every adapter, so it still works at the new address. Nobody is told what that address is.
- `forge.local` is announced with the same fixed list, so the name can point at a dead address too.
- The [native client](../../src-tauri/src/table/client.rs) keeps the address it joined with and retries it forever.
- If the network was down when hosting started and the announcement failed, it is never tried again.

This was found by reading the code. The run on two real networks is the acceptance test.

## What the GM and players see

| Change                                   | GM's Table panel                                                              | Players                                                                                     |
| ---------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| New address on the same or another Wi-Fi | **Your address changed**, the new QR code, and how many people have come back | The app reconnects by itself once it is on the same network                                 |
| No network                               | **This computer isn't on a network. Players can't reach the table.**          | "Trying to reconnect", as now                                                               |
| A VPN turns on                           | The Wi-Fi address stays first. The list gains the VPN's address.              | Nothing, if the VPN allows local traffic                                                    |
| Wi-Fi drops while a VPN stays up         | The same as no network                                                        | "Trying to reconnect", as now                                                               |
| A phone joined at `forge.local`          | Nothing to do                                                                 | The page reconnects when the name points to the new address                                 |
| A phone joined at a numeric address      | **Phones that opened a number address need to scan the new code**             | After 30 seconds: "The GM may have changed network. Scan the new code or open forge.local." |

A browser cannot follow a numeric address on its own. Its session and device key belong to the old address, and a paired phone that opens a new one counts as a new device. The page can only explain this. `forge.local` is already the first choice for the QR code, which avoids the problem where the name works.

## Design

### The host notices

Check `lan_ipv4_addresses()` every five seconds while hosting. The `if-addrs` crate also has a change notifier, but not for macOS, and a check this rare costs next to nothing. Act only after two checks agree, so a Wi-Fi reconnect does not flash through half-finished states.

When the list changes:

1. Replace `Host.addresses`. The panel already polls the status, so the QR code follows. If the GM picked a number address by hand and it is gone, use the first number address, not the name: they picked a number because the name does not open on some phones.
2. Update the announcement. Add `Registration::set_addresses`, which rebuilds the advert and registers it again. The `mdns-sd` documentation says that calling `register` again re-announces a changed service. Keep the same name and the same listed or unlisted choice.
3. If there was no announcement, try to make one. Apply the GM's listing choice only when it succeeds, since one-tap joining depends on being listed.
4. With no usable address, keep the server and all seats. Keep the last announcement rather than withdrawing it.
5. When the network drops, a VPN or virtual switch can stay up. If only virtual adapters are left and the first address is gone, treat it as no network. A computer whose first address was already on a virtual switch, as with a Hyper-V external switch, is back once any new address appears.

A table set up with a certificate keeps its fixed name in the panel. Update the addresses in its announcement. If the GM manages DNS for that name, say in the guide that they must update it.

### The app finds the table again

After three failed attempts, look for the table while still retrying the old address:

1. Tables found on the network whose announcement carries the same `table` ID. This is a new TXT entry.
2. `forge.local` on the same port. This also covers a table that is not listed, without announcing the campaign's name.

An announcement can be forged, so finding a candidate proves nothing. Ask it for the host proof described in [recovery](table-recovery.md#1-tell-one-table-and-one-run-from-another) and compare it with the key remembered at joining. **Send no seat token, name or device signature to a candidate that has not passed.**

After a valid proof:

- **Same `run`**: move the session to the new address and keep the seat token.
- **New `run`**: use the rejoin steps in the recovery plan.

`Session` holds its address and endpoints in several places, including the HTTP client's fixed resolution. Build a replacement session with the new client and swap it in one step, so requests never mix addresses. For a certificate table, keep checking the certificate name while changing only the address dialled.

Stop searching as soon as the table answers or the player leaves. Search again no more than every 15 seconds. Android already holds the multicast lock while the app is on screen.

### TVs

A display polls with a short permission and clears itself when it expires. The installed receiver may use the same search and proof while its credential is still valid in the same run. If that proves risky, leave TVs to pair again and say so. Settle this in review before writing the code.

## Order of work

1. **Built.** The host notices and updates the panel, QR code and announcement. This is useful alone.
2. **Built.** The phone page's message for numeric addresses.
3. The app finds the table again. Needs step 1 of the recovery plan.
4. **Built for steps 1 and 2.** Guides: "The QR code opens an address that does not load" and "trying to reconnect" in [troubleshooting](../troubleshooting.md).

## Tests

- **Rust:** a fake address source covers a change, a flicker, an empty list, a VPN joining, a VPN left behind and a late first announcement. Changing addresses never changes the port, code, seats or listing choice.
- **Loopback:** serve the same host on a second loopback address and check that the session moves with its token. Offer an impostor with the right `table` ID and the wrong key and assert that it receives only the proof request.
- **Frontend:** the QR code follows the status, a missing hand-picked number falls back to the new number, and leaving during a search cancels it.
- **By hand:** seat the Android phone, a phone browser at `forge.local`, a browser at the numeric address and a second computer. Move the host from home Wi-Fi to a hotspot and back. Repeat with the table unlisted and with a VPN on. Also move while connecting a TV to an unlisted table. Then host on Wi-Fi, plug in a cable to the same router, pull it after ten seconds and check that `forge.local` still opens on a phone: the second adapter could make mDNS rename the host. Record how long each takes, including devices where `forge.local` does not resolve.

## Not included

Different networks joined by a router, IPv6-only networks and play over the internet. Remote tables are being explored on their own branch.
