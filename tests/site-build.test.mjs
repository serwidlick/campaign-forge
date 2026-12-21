import assert from "node:assert/strict";
import test from "node:test";

import { staleFiles, strayFiles } from "../scripts/build-site.mjs";

test("the committed website matches its sources", async () => {
  assert.deepEqual(
    await staleFiles(),
    [],
    "site/ is out of date with site-src/. Run: pnpm site:build",
  );
});

test("site/ holds only built files and the hand-written ones", async () => {
  assert.deepEqual(
    await strayFiles(),
    { orphans: [], missing: [] },
    "Everything in site/ is published. Delete what the build no longer " +
      "produces, or list a hand-written file in KEPT in scripts/build-site.mjs.",
  );
});
