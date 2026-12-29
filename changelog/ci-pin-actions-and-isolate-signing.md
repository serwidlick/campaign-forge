### For developers

- Workflow actions are pinned to commit SHAs, with Dependabot proposing updates, and CI and releases build with Rust 1.101.0 and the Node version in `.nvmrc`. The Release workflow compiles the desktop app with no secret in the environment; only the `tauri bundle` step sees the updater key and the Apple credentials (#202).
