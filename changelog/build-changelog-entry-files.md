### For developers

- Changelog entries are now one file per pull request in `changelog/`, so merging one no longer leaves the others in conflict. Do not add to `CHANGELOG.md`. `pnpm changelog` prints what is waiting and `pnpm changelog:release` moves it under the new version (#226).
