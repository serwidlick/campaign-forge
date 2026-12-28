# Security policy

## Supported versions

Only the [latest release](https://github.com/serwidlick/campaign-forge/releases/latest) is supported. Fixes go into a new release, not into older versions. Please check that the problem still happens in the latest release, or on the `development` branch, before you report it.

## Reporting a vulnerability

Report it privately, through GitHub. Open the repository's [**Security** tab](https://github.com/serwidlick/campaign-forge/security) and choose **Report a vulnerability**. Please do not describe it in a public issue, discussion or pull request.

Include:

- the version of Campaign Forge and the operating system or device, on each side if a table is involved
- what someone could read, change or run that they should not be able to
- what they need first, such as being on the same network, having the join code, being a paired player or getting you to open a file
- the steps to reproduce it, with a small made-up campaign or file if one is needed
- whether the table was using HTTP or HTTPS

Leave out your own campaign content, API keys and join codes.

## What the app protects, and what it does not

**Your files.** A campaign is a folder of plain files on your computer. The app does not encrypt it, or its backups. Anyone who can read the folder can read everything in it, GM notes included.

**The LAN table speaks plain HTTP by default.** It is meant for trusted home networks. Join codes, session credentials and campaign traffic are sent without encryption, so someone else on the network may be able to read them, and a device cannot check that it is talking to your computer. Do not host an HTTP table on public or shared Wi-Fi, or expose it to the internet. You can [host over HTTPS](docs/playing-at-the-table.md#secure-table-connections) with a certificate your players' devices already trust.

**What players see.** The host decides what a player is sent. A player or screen getting hold of something that was not shared with them is a vulnerability, please report it. A shared picture or PDF is sent as the whole file, including anything inside it. The exception is a map protected with Fog of war: players get a new picture of the revealed areas only, so covered areas or the original file reaching a player is a vulnerability too. A device you pair as a GM can see and change the campaign.

**The assistant's API key.** The desktop app keeps it in your operating system's credential store, not in the campaign folder. The GM page in a browser keeps it in that tab's session storage.

**Updates.** The desktop app installs an update only when its signature matches the public key built into the app. The Android app is updated by hand, from the download page.

**What goes over the network.** See [Network use](README.md#network-use).
