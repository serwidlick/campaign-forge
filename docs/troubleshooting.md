# Troubleshooting

## Windows says the publisher is unknown

SmartScreen warns about any installer that is not code-signed. Choose **More info**, then **Run anyway**. The installer is the one from the download page or the GitHub releases page; nothing else should be run.

## macOS says the app is damaged

Gatekeeper refuses downloaded apps that are not notarised, and on recent macOS versions it says "damaged" rather than "unidentified developer". Clear the quarantine flag once and the app opens:

```bash
xattr -cr "/Applications/Campaign Forge.app"
```

If Terminal says the path does not exist, the app is still inside the disk image or in your personal Applications folder. Drag it to Applications first, or type the command, then drag the app icon from Finder into the Terminal window to paste its real path.

Notarised builds, when the Apple signing secrets are set up, do not need this.

## Players cannot see my table

- Both machines must be on the same network. A phone hotspot counts as a network; a venue's guest Wi-Fi usually isolates devices from each other, and then discovery cannot work.
- On the GM's Windows machine, the firewall prompt must have been accepted. If it was declined, open Windows Security, Firewall, Allow an app through firewall, and tick Campaign Forge for private networks.
- On a Mac, the app needs local-network access. If it was declined, System Settings, Privacy & Security, Local Network.
- Discovery is a best effort. The typed address always works when the network allows the connection at all: the hosting panel shows the addresses, players press **Enter an address instead**.

## The QR code opens an address that does not load

The machine has more than one network address, and the one in the code is not the Wi-Fi. A VPN such as ProtonVPN, a virtual machine switch or WSL each add an adapter. The hosting panel lists every address and, when there are several, lets you choose which one the code uses; pick the one that looks like your home network, usually 192.168.x.x. Switching the VPN off while hosting also works.

If the computer has moved to another network, a code scanned or photographed earlier holds the old address. The hosting panel follows the change within about ten seconds and says **Your address changed**. Scan the code it shows now. If it says **This computer isn't on a network**, connect to Wi-Fi or a cable first. The table stays open meanwhile.

## A paired device is asked for the code again

The GM removed the device or the player, the player reinstalled the app or cleared the credential store (which makes a new key), or the campaign folder was restored from a backup made before the pairing. Join with the code once and the GM pairs the device again.

## A player is stuck on "trying to reconnect"

The GM's machine stopped answering without ending the table: it went to sleep, changed network, or the app crashed. The player's app keeps trying. Leave it open: once the GM presses **Resume table**, it [sits back down by itself](playing-at-the-table.md#after-a-crash). You can also press **Leave table** and join again once the GM is back.

If the GM's computer went to sleep, check **Keep this computer awake while hosting** in its Table panel and plug the laptop in: on battery, many go to sleep anyway. Closing the lid always ends in sleep unless the system's own settings say otherwise. See [Keep the computer awake](playing-at-the-table.md#keep-the-computer-awake).

If the GM moved to another network, such as a phone hotspot, the player's device has to join that network too. Then:

- **In the app**, press **Leave table** and join again. The app keeps trying the address it joined with and does not look for the new one yet.
- **In a browser at `forge.local`**, wait. The page reconnects when the name points to the new address.
- **In a browser at a number address**, such as `192.168.1.20`, scan the new code or open `forge.local`. The page says so after 30 seconds. The browser counts as a new device there, so the GM may have to pair it again.

If it is only one phone that keeps dropping out, its screen probably locked. In the Android app, switch on [**Keep the screen on at the table**](playing-at-the-table.md#phones-and-tablets). In a browser, set a longer screen timeout on the phone.

## My table closed when the app or computer crashed

Open the same campaign again within 12 hours and press **Resume table**. See [After a crash](playing-at-the-table.md#after-a-crash) for what comes back.

- **It says that players have to join again by hand.** Campaign Forge can't find the key that players' devices know this table by, or can't use the computer's credential store. **Resume table** still keeps the join code. Players join again from their join form. To have them come back by themselves after the next crash, set up a keyring or credential store, then host again.
- **It is not offered.** The table was stopped or the app was quit normally, more than 12 hours have passed, another campaign is open, or the panel had said "This table can't be resumed after a crash". Press **Start hosting** instead. Paired devices still come back by themselves; guests join again as usual.
- **Phones on a browser do not come back.** If the panel says the table is on another port, the old address no longer works. They scan the new QR code, and may count as a new device.
- **A device says it couldn't be seated again.** The reason is on its join form, with the name filled in. A device you took off the table has to join by hand. So does one that cannot confirm it reached the same GM's computer.

## The update banner never appears

The dev build never checks. On a release build, the banner needs a newer version on GitHub Releases, which also needs the installed version to be 0.1.1 or later. Press **Check for updates** on the welcome screen to see the result of a check, including any error.

## An element lost a link

Links point at ids, so a rename never breaks them. A link does break if the target file was deleted, or if its frontmatter `id` was edited by hand. The link text stays in the body; make the link again with @.

## The folder is in a cloud drive and I see a "conflicted copy" file

Two machines edited the same file before the sync finished. Campaign Forge shows one file per ID. It blocks deletion or restoration if another file with the same ID would remain in the campaign. Back up both files, compare their contents and sharing settings, then move the extra copy outside the campaign folder before retrying.

## Something else

The app writes nothing outside the campaign folder except its own settings, two keys and one short-lived file:

- recent campaigns and the assistant's settings
- in your operating system's credential store, the assistant's API key, the key that identifies this device to a table, and the key that identifies this computer when it hosts one
- while you host, `table-session.json` in the app's data folder, so the table can be resumed after a crash. It holds the campaign's ID, the join code, port and start time, whether the table is listed, the names and device fingerprints of seated guests, and the fingerprints of devices you removed. It holds no messages or campaign text. Stopping, quitting or choosing **Don't resume** deletes it.
- `table-removed.json` beside it, if you had removed devices from a table that has ended. It holds the campaign's ID and those devices' fingerprints, so they are not let back in by themselves. It is deleted when you host that campaign again, and ignored after 12 hours.

Removing and reinstalling the app never touches a campaign.
