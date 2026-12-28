### For developers

- CI now audits JavaScript dependencies too: `pnpm js:audit` fails on a high or critical advisory, and temporary exceptions go in `pnpm-workspace.yaml`. Vite (8.3.7), DOMPurify (3.5.2, including the copies the phone page and website ship), cross-spawn and semver are updated past known advisories. (#199)
