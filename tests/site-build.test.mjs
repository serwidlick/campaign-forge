import assert from "node:assert/strict";
import test from "node:test";

import { staleFiles } from "../scripts/build-site.mjs";

test("the committed website matches its sources", async () => {
  assert.deepEqual(
    await staleFiles(),
    [],
    "site/ is out of date with site-src/. Run: pnpm site:build",
  );
});
