import assert from "node:assert/strict";
import test from "node:test";
import { Editor } from "@tiptap/core";
import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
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

test("editing another paragraph preserves links and nested code fences on reopen", () => {
  const open = (content) =>
    new Editor({
      element: null,
      extensions: [StarterKit, Markdown],
      contentType: "markdown",
      content,
    });
  for (const [block, source] of [
    ["[map](<assets/Red Keep.pdf>)", true],
    ["[map](<assets/keep).pdf>)", true],
    ["[map](<assets/keep(.pdf>)", true],
    ["[map](assets/keep\\).pdf)", true],
    ["[map](<assets/keep)(.pdf>)", true],
    ["[map](<assets/keep\\\\(2).pdf>)", true],
    ["[map](<assets/map.pdf> 'A \"B\" C')", true],
    ['[map](assets/map.pdf "A \\"B\\" C")', true],
    ["~~~md\n```\nexample\n```\n~~~", true],
    ["````md\n```ts\nexample\n```\n````", true],
    ["> ````md\n>   ```\n> example\n>   ```\n> ````", true],
    ["[map](assets/Red%20Keep.pdf)", false],
    ["[map](<assets/(keep).pdf> 'Castle map')", false],
    ["[map](assets/(keep(2)).pdf)", false],
    ["[Inn](cf://element/123)", false],
    ["```md\nUse ``` for code.\n```", false],
  ]) {
    const body = block + "\n\nLater";
    const original = open(body);
    const expected = original.getJSON().content[0];
    const useSource = needsMarkdownSource(body);
    assert.equal(useSource, source, block);
    let saved;
    if (useSource) {
      saved = body + " edit";
    } else {
      original.commands.insertContentAt(original.state.doc.content.size - 1, {
        type: "text",
        text: " edit",
      });
      saved = original.getMarkdown();
    }
    const reopened = open(saved);
    assert.deepEqual(reopened.getJSON().content[0], expected, block);
    assert.equal(reopened.state.doc.childCount, 2, block);
    assert.equal(reopened.state.doc.lastChild.textContent, "Later edit");
    original.destroy();
    reopened.destroy();
  }
});
