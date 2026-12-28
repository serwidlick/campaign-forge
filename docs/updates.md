# Updates and releases

## Updating the app

A few seconds after launch, and every few hours after that, the app asks GitHub Releases whether a newer version exists. If one does, a strip appears across the top: **Install and restart** downloads it, installs it and reopens the app. The cross dismisses it until the next version. The welcome screen also has a **Check for updates** link next to the version number.

**What’s new**, beside that link, lists what changed in each version. It works offline. The Android app has it on its first screen too, on phones and TVs. When an update is offered, **What’s new** on the strip shows what it brings before you install it.

Updates are signed. The app installs a package only when its signature matches the key built into the app, so a tampered download is refused.

On Windows and with the Linux AppImage the update installs itself. The `.deb` is reinstalled by hand from the download page, and so is the Android app. Open the new `.apk` from the download page to install it over the old one. Player pairings carry over. Shared screens pair again each session.

Copies of 0.1.0 predate the updater and need one last manual download.

The same list is [on GitHub](https://github.com/serwidlick/campaign-forge/blob/master/CHANGELOG.md).

## Moving to 0.8.0

Update the computer that hosts, every GM and the installed player and TV apps together, and reload any browser that has the table open. Searching inside pages, **Updated** marks, **Pause**, the party stash and joining a TV from its list need a current version on both sides.

Hosts on 0.7.4 or older can send quest statuses, private relations, secrets and hidden theory pins to players. Don't open a campaign with those on an older version while players are connected.

**Look through your older encounters.** Combatants you ticked **Show on screen** now appear on a TV with their portrait and name, not one letter. [An alias](encounters.md) keeps the portrait hidden.

**Chat is now off until the GM switches it on.** To have it back in a campaign, open [**Plugins**](playing-at-the-table.md#plugins) and set **Chat** to **Everyone**. You do this once for each campaign.

The **Pause** button is on in every campaign, older ones included. Read [what it can and can't hide](playing-at-the-table.md#safety) with your players before the first session.

## For whoever makes releases

Installers are built on GitHub Actions for Windows, macOS (Apple Silicon) and Linux, plus the Android APK, by the Release workflow. To ship a version:

1. Bump the version in `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `src-tauri/Cargo.lock` to the same number, in a pull request to `development`. Then run `pnpm changelog:release`. It moves the entries in `changelog/` into `CHANGELOG.md` under the version and today's date, such as `## 0.9.0 - 2027-01-31`, and deletes them. Read the new section through and tidy it. The release page and **What’s new** in the app show it, and CI fails without it. A change merged after this step is listed under the next version, so do it last.
2. Open a pull request from `development` to `master` and merge it with **Squash and merge**.
3. Tag the promoted commit on `master` and push the tag:

```bash
git fetch origin
git tag v0.8.0 origin/master
git push origin v0.8.0
```

4. Merge `origin/master` back into `development`, so the next release shows only new work.
5. Wait roughly twenty minutes. The workflow publishes the release with installers, signed update packages and the `latest.json` manifest the app reads. The download page picks it up by itself.

The private signing key is a repository secret. Losing it means installed copies can never update again, so keep a copy somewhere safe. macOS builds are signed and notarised when the Apple secrets are set, and the Android APK with the release keystore when its secrets are set; see the repository README for both lists.
