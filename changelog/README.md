# Changelog entries

One file for each pull request that somebody would notice, named after its branch, such as `fix-table-reconnect.md`. Separate files keep pull requests from conflicting with each other. A release moves them into [CHANGELOG.md](../CHANGELOG.md) and deletes them, so do not edit that file for a change.

```markdown
### Fixed

- A table that could not be announced when hosting started is announced once the network allows it.

### For developers

- `pnpm example` does something new (#123).
```

Use only the headings the change needs: **Before you update**, **New**, **Improved**, **Fixed** and **For developers**. What to write under each is in [Changelog entries](../README.md#changelog-entries). `pnpm changelog` prints what the next version will say.
