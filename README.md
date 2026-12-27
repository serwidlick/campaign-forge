# Campaign Forge

Campaign Forge is a local-first desktop campaign manager for tabletop game masters. Keep your world, sessions and journals in a folder of Markdown files. Work offline without an account, or host a table on your local network.

Built with Tauri 2, React, TypeScript and Tailwind.

## On the development branch

- **Prepare a campaign.** Organise the [world bible](docs/world-bible.md) with tags, stable links, backlinks, pictures and PDFs. Search names, tags and notes offline. Open pages side by side or explore connections in the graph.
- **Plan and run sessions.** Group [sessions](docs/sessions-and-journals.md) into arcs, link beats to [encounters](docs/encounters.md), track turns and conditions and record what happened in a journal. Use generic templates or D&D 5e character sheets, the character builder and creature stat blocks.
- **Explore the world.** Add pins, routes, territories and sub-maps to [image maps](docs/maps.md). Measure distances and travel times. Place events, sessions and journals on a [custom calendar](docs/timeline-and-calendar.md).
- **Host a LAN table.** [Share pages with everyone or selected players](docs/playing-at-the-table.md), preview their view and offer a page during play. Players can join by app or browser, write notes, edit assigned characters, chat and play optional minigames. A paired GM can run the session from a second device.
- **Present a scene.** [Prepare maps, pictures, handouts and text](docs/playing-at-the-table.md#prepare-and-switch-scenes) offline. [Pair up to eight displays](docs/playing-at-the-table.md#controlling-tvs-and-projectors) and send a scene or live edits to one screen or all of them.
- **Protect your files.** Review conflicting edits, restore recently deleted pages and [back up the campaign](docs/your-files.md#backups-and-cloud-drives) to a ZIP. Keep the archive private because it includes GM material.
- **Use the optional [assistant](docs/assistant.md).** Supply your own Anthropic API key and choose which operations to allow.

## Scene workflows in this checkout

[Run a session](docs/playing-at-the-table.md#run-a-session) from a private playlist. Reuse layouts, save camera positions, reveal [parts of a map](docs/maps.md#fog-of-war) and show [turn order](docs/encounters.md#turn-order-on-a-tv). Review the [six phases and outstanding device checks](docs/plans/scene-workflows.md#implementation-and-verification) before using a build at a live table.

[Prepare local soundtracks and video](docs/playing-at-the-table.md#prepare-a-playback-copy), review a trimmed copy and route its sound separately from the picture. Compatible whole MP4s can reuse compressed video and audio. Untick **Use fast preparation** for greater privacy or compatibility with older screens. Use **Now playing** to adjust a live mix while staging the next scene. Preparing new copies requires a local FFmpeg with AAC and libx264 on the campaign computer. The optional [YouTube importer](docs/playing-at-the-table.md#import-from-youtube) also requires Node.js and FFmpeg with MP3 encoding. See the [media plan and remaining device checks](docs/plans/scene-media.md).

## Roadmap and plans

The [roadmap](ROADMAP.md) tracks progress on `development`. The [plan index](docs/plans/README.md) links the designs for [screens](docs/plans/screen-mode.md), [Scenes](docs/plans/scenes.md) and [map fog of war](docs/plans/map-fog-of-war.md). Proposals cover the [command palette](docs/plans/command-palette.md) and [campaign and handout exports](docs/plans/campaign-and-handout-exports.md).

## On-disk format

```
<campaign folder>/
  campaign.json            name, system, and settings such as the calendar
  elements/
    character/
      the-rusty-tankard-keeper.md
    location/
      the-rusty-tankard.md
    map/
      sword-coast.md
  assets/
    maps/
      sword-coast.png
    screen/                artwork, original clips and prepared playback files
  screen-media/            private media records and screen approvals
  scenes/                  private layouts, notes, playlists, templates, collections, bookmarks and scene trash
  conversations/
    <id>.json              saved assistant conversations (GM-only)
  .trash/                  recently deleted elements
```

Each element is a Markdown file with YAML frontmatter:

```markdown
---
id: 7f0c6a2e-...
type: location
name: The Rusty Tankard
tags: [tavern, waterdeep]
createdAt: 2026-11-02T20:41:00Z
updatedAt: 2026-11-02T20:55:12Z
---

# The Rusty Tankard

A dockside tavern...
```

The `id` is the stable identity. File names are derived from the element's name at creation and never used for linking, so renaming is safe.

Links between elements are ordinary Markdown links with the `cf://element/<id>` scheme, for example `[The Rusty Tankard](cf://element/7f0c6a2e-...)`. The link text is a label chosen when the link was made; the id is what resolves.

Kind-specific fields live in the same frontmatter. A session, for example, carries `arc`, `number`, `date`, `status` and a `beats` list; unknown keys written by other tools are preserved on save.

## Installing

Send people to the download page: **https://serwidlick.github.io/campaign-forge/**. It offers the right installer for their system from the latest release. Every version is also on the [Releases](https://github.com/serwidlick/campaign-forge/releases) page.

- **Windows:** run `Campaign Forge_<version>_x64-setup.exe`. It installs for the current user only, so no admin rights are needed. Windows SmartScreen may warn that the publisher is unknown because the build is not code-signed; choose _More info → Run anyway_.
- **macOS (Apple Silicon):** open the `.dmg` and drag Campaign Forge to Applications. Releases are signed and notarised when the Apple secrets below are set; an unsigned build makes macOS call the app "damaged", which `xattr -cr "/Applications/Campaign Forge.app"` clears.
- **Linux:** the `.AppImage` runs on any distribution (`chmod +x` it first); the `.deb` is for Debian and Ubuntu.
- **Android** supports players and shared screens. Open `Campaign.Forge_<version>_arm64.apk` on a compatible phone, tablet or Android TV and allow installation from that source. Use **Join as screen** on the welcome page to [pair a display](docs/playing-at-the-table.md#controlling-tvs-and-projectors). Hosting requires a computer. Install the next version's APK over the existing app to update.

Players can join from a browser on the same network, the desktop app or the Android app. They do not need a campaign folder.

Read the [guide in this checkout](docs/README.md) or the [published guide](https://serwidlick.github.io/campaign-forge/guide/). The website reads the guide from `master`. Features on `development` can be ahead of the latest installer.

**Updates.** The app checks GitHub Releases a few seconds after launch and every few hours after that. When a newer version exists, a strip across the top offers _Install and restart_; the welcome screen also has a _Check for updates_ link. Update packages are signed, and the app only installs a package whose signature matches the public key built into it. Nothing else is contacted. On Windows and with the Linux AppImage the update installs itself; the `.deb` is reinstalled by hand.

### Making a release

Installers are built by the [Release workflow](.github/workflows/release.yml) on GitHub Actions for Windows, macOS (Apple Silicon) and Linux, plus the Android APK for players and displays and, when its secrets are set, an iOS build for TestFlight. Include the version bump in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml` in a PR to `development`. Once the release is ready, open a PR from `development` to `master` and merge it with **Squash and merge**: the `master` ruleset allows no other method, and it also requires the branch to be up to date with `master` and every CI job to pass. After it merges, tag the promoted commit on `master`, then merge `origin/master` back into `development` so the next release PR shows only new work. For example, for version `0.5.0`:

```bash
git fetch origin
git tag v0.5.0 origin/master
git push origin v0.5.0
```

**Update signing.** Every release must be signed with the updater key or the workflow fails, because installed copies would refuse the update. The key pair was made with `pnpm tauri signer generate`; the public half is in `src-tauri/tauri.conf.json`, the private half lives outside the repository and in these secrets:

| Secret                               | Value                                      |
| ------------------------------------ | ------------------------------------------ |
| `TAURI_SIGNING_PRIVATE_KEY`          | Contents of the private key file           |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Its password, or empty if the key has none |

Losing the private key means installed copies can never update again; a new key would need a fresh install from the download page.

**macOS signing.** The macOS build is signed and notarised when these repository secrets exist (Settings → Secrets and variables → Actions); without them it is built unsigned.

| Secret                       | Value                                                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `APPLE_CERTIFICATE`          | Your _Developer ID Application_ certificate exported from Keychain Access as a `.p12`, base64-encoded: `base64 -i cert.p12 \| pbcopy` |
| `APPLE_CERTIFICATE_PASSWORD` | The password you gave the `.p12` on export                                                                                            |
| `APPLE_SIGNING_IDENTITY`     | The certificate's name, e.g. `Developer ID Application: David Levey (TEAMID)`                                                         |
| `APPLE_ID`                   | The Apple ID of the developer account                                                                                                 |
| `APPLE_PASSWORD`             | An app-specific password for that Apple ID, made at appleid.apple.com                                                                 |
| `APPLE_TEAM_ID`              | The ten-character team ID from developer.apple.com → Membership                                                                       |

**Android signing.** The APK is signed with a release keystore when these secrets exist. Without them it is signed with a debug key made on the runner: it installs, but a phone will not upgrade from it to a properly signed build without uninstalling first, so set them before the first release you expect players to keep. Make the keystore once with `keytool -genkeypair -v -keystore campaign-forge.jks -alias campaign-forge -keyalg RSA -keysize 4096 -validity 10000` and keep it safe: a lost keystore means every phone must reinstall. For a local signed build, put the same values in `src-tauri/gen/android/keystore.properties` (gitignored; `storeFile` is relative to that folder).

| Secret                      | Value                                                           |
| --------------------------- | --------------------------------------------------------------- |
| `ANDROID_KEYSTORE_BASE64`   | The `.jks` file, base64-encoded: `base64 -i campaign-forge.jks` |
| `ANDROID_KEYSTORE_PASSWORD` | The keystore password                                           |
| `ANDROID_KEY_ALIAS`         | The key's alias, e.g. `campaign-forge`                          |
| `ANDROID_KEY_PASSWORD`      | The key's password (often the same as the keystore's)           |

**iOS signing.** The iOS player app is built and uploaded to TestFlight when these secrets exist; without them the job is skipped. It needs a paid Apple Developer Program membership, the bundle ID `dev.campaignforge.app` registered under Identifiers at developer.apple.com, and an app with that bundle ID created in App Store Connect. The Xcode project is generated on the runner on every build (`tauri ios init`), so there is no `src-tauri/gen/apple` in the repository; `src-tauri/Info.ios.plist` holds the local network permission text that gets merged into it. Each upload's build number is the workflow run number. A pull request's CI compiles the Rust for iOS without signing.

| Secret                  | Value                                                                                                            |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `APPLE_API_KEY_ID`      | The Key ID of an App Store Connect API key (Users and Access → Integrations → App Store Connect API, Admin role) |
| `APPLE_API_ISSUER`      | The Issuer ID shown above the keys on that page                                                                  |
| `APPLE_API_PRIVATE_KEY` | The contents of the key's `.p8` file, downloadable once when the key is made                                     |
| `APPLE_TEAM_ID`         | The same team ID as for macOS signing                                                                            |

The workflow publishes the release with all installers attached, and the download page picks it up by itself. The page lives in `site/` and is deployed to GitHub Pages by the [Pages workflow](.github/workflows/pages.yml) when changes reach `master`. For a manual Pages deployment, select `master` in **Run workflow**. Choosing another branch skips deployment. Both need the repository to be public. To build an installer for the current machine only, run `pnpm tauri:build`; it lands in `src-tauri/target/release/bundle/`.

## Development

Start each feature or fix from the latest `origin/development` and open its PR against `development`. For example:

```bash
git fetch origin
git switch -c feat/my-change origin/development --no-track
# Commit your changes, then publish the feature branch.
git push -u origin feat/my-change
gh pr create --base development
```

CI checks pull requests and pushes to both long-lived branches. GitHub administrators can enforce this workflow by setting `development` as the default branch, requiring pull requests on both `development` and `master`, and making the **branch target** check required on `master`.

Prerequisites: Node 22, pnpm, a Rust toolchain, and on Windows the Visual Studio C++ build tools. See the [Tauri prerequisites](https://tauri.app/start/prerequisites/).

```bash
pnpm install
pnpm tauri:dev       # run the desktop app with hot reload
pnpm tauri:build     # produce installers for the current OS
```

Checks:

```bash
pnpm typecheck
pnpm lint
pnpm format:check
pnpm test
pnpm test:scenes  # headless browser checks with Edge or Chrome (or set SCENE_BROWSER)
pnpm rust:test
pnpm rust:test browser_display_walkthrough -- --ignored --nocapture  # optional two-browser loopback
pnpm rust:check
pnpm rust:clippy
```

Husky runs lint-staged, typecheck and (when cargo is available) `cargo check` before each commit, and commitlint on the commit message.

## Commits

This repo uses [Conventional Commits](https://www.conventionalcommits.org/): `type: subject`. Allowed types are feat, fix, docs, style, refactor, perf, test, build, ci, chore and revert. Scopes are allowed by commitlint but not used here. CI lints every commit on a pull request.

## Project layout

See the [architecture guide](docs/architecture.md) for module responsibilities and the [refactoring plan](docs/plans/project-structure.md) for the migration order and verification steps.

- `src-tauri/src/storage/` — Rust storage layer. All file IO lives here.
- `src-tauri/src/commands.rs` — Tauri commands exposed to the frontend.
- `src/lib/tauri.ts` — typed wrappers for those commands.
- `src/features/` — one folder per screen area.
- `src/stores/` — zustand stores.
