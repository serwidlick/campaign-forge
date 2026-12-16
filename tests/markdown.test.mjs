import assert from "node:assert/strict";
import test from "node:test";
import { Editor } from "@tiptap/core";
import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { loadModule } from "./load-module.mjs";
test("element links validate UUIDs and preserve the exact ID for navigation", async () => {
  const { elementHref, elementIdFromHref } =
    await loadModule("/src/lib/types.ts");
  const id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  assert.equal(
    elementIdFromHref(elementHref(id.toUpperCase())),
    id.toUpperCase(),
  );
  for (const bad of [id.replace("-", "_"), id + "/more", "z".repeat(36), "x"]) {
    assert.equal(elementIdFromHref(elementHref(bad)), null);
  }
});
const { applySourceEdit, needsMarkdownSource } = await loadModule(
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
    "## Players know\n\nThe gate is open.",
    "## Players know\r\n\r\nThe gate is open.",
    "Dungeons &amp; Dragons, 1 &lt; 2 &gt; 0",
    "\\[note\\] and \\*literal stars\\*",
    "`\\## Players know`",
    "```md\n\\- Example\n&#35;# Players know\n```",
    "\`![example](example.png)\`",
    "\`\`\`md\n- [x] test\n\`\`\`",
  ])
    assert.equal(needsMarkdownSource(body), false, body);
});

test("escaped or nonstandard headings stay distinct from the real player section", async () => {
  const { hasPlayersSection } = await loadModule(
    "/src/features/player/player-model.ts",
  );
  for (const literal of [
    "\\## Players know",
    "## Players know\\:",
    "&#35;# Players know",
    "&#x23;# Players know",
    "&num;# Players know",
    "## Players know&colon;",
    "## Players know # #",
    "  ## Players know",
    "    ## Players know",
    "\t## Players know",
    "Private\r## Players know",
    "##\tPlayers know",
    "Players know\n---",
  ]) {
    const privatePart = literal + "\n\nThe key is under the floor.";
    const body = privatePart + "\n\n## Players know\n\nThe gate is locked.";
    assert.equal(hasPlayersSection(privatePart), false, literal);
    assert.equal(hasPlayersSection(body), true, literal);
    assert.equal(needsMarkdownSource(body), true, literal);
  }
});

test("source edits preserve lone carriage returns before and after the edit", () => {
  const before = "Private\r## Players know\n\nGM only\n\n";
  const after = "\n\n## Players know\n\nVisible\r## GM notes";
  const source = before + "Change me" + after;
  const rendered = source.replace(/\r/g, "\n");
  for (const replacement of ["", "Changed", "Extra\n\nparagraph"]) {
    const edited = rendered.replace("Change me", replacement);
    assert.equal(applySourceEdit(source, edited), before + replacement + after);
  }
});

test("editing another paragraph preserves Markdown on reopen", () => {
  const open = (content) =>
    new Editor({
      element: null,
      extensions: [StarterKit, Markdown],
      contentType: "markdown",
      content,
    });
  for (const [block, source] of [
    ["\\## Players know", true],
    ["\\- combat", true],
    ["\\+ bonus", true],
    ["1\\. first", true],
    ["&num;# Players know", true],
    ["## Players know&colon;", true],
    ["Dungeons &amp; Dragons", false],
    ["> \\- quoted", true],
    ["\\[draft\\] and \\*literal\\*", false],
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
      saved = applySourceEdit(body, body + " edit");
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
