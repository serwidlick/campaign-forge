# Campaign Forge

A local-first desktop campaign manager for tabletop game masters (world bible, map, sessions, timeline, journals). Everything the user writes lives as plain Markdown files in a folder they choose. No accounts, no server.

## Stack

- **Shell:** Tauri 2 (Rust) — `src-tauri/`
- **UI:** React 19 + TypeScript + Vite + Tailwind 4 — `src/`
- **Editor:** Tiptap 3 with `@tiptap/markdown` (Markdown in, Markdown out)
- **Layout:** `react-resizable-panels`
- **State:** zustand
- **Package manager:** pnpm (see `packageManager` in `package.json`)

## Layout

- `src-tauri/src/storage/` — Rust storage layer. Owns all file IO. Elements are `elements/<kind>/<slug>.md` with YAML frontmatter; campaign metadata is `campaign.json`; saved assistant conversations are `conversations/<id>.json` (GM-only, never served to players); the party stash is `stash/party.md` (GM-only; `table/share/stash.rs` decides what players get of it).
- `src-tauri/src/commands.rs` — Tauri commands exposed to the frontend. Thin wrappers over `storage`.
- `src-tauri/src/table/` — hosting and joining a table over the LAN (axum server, mDNS discovery, reqwest client, sharing rules).
- `src/lib/tauri.ts` — typed `invoke` wrappers. The only place the frontend calls Rust.
- `src/features/<area>/` — one folder per screen area (`campaign`, `bible`, later `map`, `sessions`, `agent`).
- `src/stores/` — zustand stores.

## Rules

- **Files are the source of truth.** Never cache campaign content anywhere the user cannot see. Every write goes through the Rust storage layer, never `plugin-fs` from the frontend.
- **Link by ID, never by title.** Every element has a stable `id` in its frontmatter. Renames must not break links.
- **Markdown must round-trip.** If the editor cannot represent something, preserve it rather than drop it.
- **No new network calls.** The app contacts only: the opt-in AI agent (Anthropic, user's own API key); the LAN table (`src-tauri/src/table/`: the GM hosts an HTTP API for players on the same network; what it serves is decided only by `table/share.rs`); the desktop update check and download (GitHub Releases, `plugins.updater` in `tauri.conf.json`); the YouTube importer, when the GM uses it (`storage/scenes/clips/youtube.rs`); and an image address the GM drags onto a map (`import_map_image_from_url`).

## Conventional Commits

Commit subjects follow `type: subject` and are enforced by commitlint + husky. Types: feat, fix, docs, style, refactor, perf, test, build, ci, chore, revert. Scopes are allowed by commitlint but not used here: write `feat: subject`, not `feat(map): subject`. Keep subjects imperative, lower-case, no trailing full stop. CI lints every PR's commits.

## Changelog

The changelog serves users and developers. When either would notice a change, add `changelog/<branch name>.md` in the same pull request, as described in README.md, "Changelog entries". Do not edit `CHANGELOG.md` for a change: every pull request would conflict there, and a release fills it from those files. Write the user sections in plain words from the user's side, and put technical changes under **For developers**. Release notes are taken from `CHANGELOG.md`. `pnpm test` fails when an entry file is written wrongly, when `CHANGELOG.md` has an **Unreleased** section, and when the current version has no section.

## Git

Start work on a feature branch from `origin/development` and target `development` when opening a PR. Promote a tested release with a PR from `development` to `master`. A repository ruleset protects `master`: changes land only through a pull request that is squash-merged, up to date with `master` and passing every CI job, and the branch cannot be force-pushed or deleted. After the squash lands, merge `origin/master` back into `development` so the next promotion shows only new work. Tag releases on `master` after promotion.

Do not commit, push, tag, merge, rebase, or open PRs unless the user asks for it in the current session. Stop at "files edited, checks pass" and summarise. When asked to commit, use the format above. Commits are authored only by real people: never add a `Co-Authored-By` trailer for Codex or any other AI tool to a commit message or PR description, including messages drafted for the user to paste.

## Checks

```bash
pnpm typecheck && pnpm lint && pnpm format:check
pnpm test               # browser live transport tests
pnpm rust:test          # Rust library and loopback transport tests
pnpm rust:check        # needs a Rust toolchain
pnpm tauri:dev         # run the app
```
