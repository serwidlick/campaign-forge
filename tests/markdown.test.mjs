import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";
const { needsMarkdownSource } = await loadModule(
  "/src/features/bible/markdown-source.ts",
);
test("bypass lossy editor conversion for unsupported Markdown, including nested tokens", () => {
  for (const body of [
    "| HP | AC |\n|---|---|\n| 5 | 10 |",
    "See ![cat](cat.jpg) here",
    "> - [x] Found",
    "before\n\n<!-- GM only -->\n\nafter",
    "[map][link]\n\n[link]: scene.png",
  ]) {
    assert.equal(needsMarkdownSource(body), true, body);
  }
});
test("ordinary prose, element links and literal code stay rich text", () => {
  for (const body of [
    "## Notes\n\n- **First**",
    "[Inn](cf://element/123)",
    "\`![example](example.png)\`",
    "\`\`\`md\n- [x] test\n\`\`\`",
  ])
    assert.equal(needsMarkdownSource(body), false, body);
});
