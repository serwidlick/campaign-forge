import assert from "node:assert/strict";
import test from "node:test";
import { Editor } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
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
const [{ applySourceEdit, needsMarkdownSource }, { editorExtensions }] =
  await loadModule([
    "/src/features/bible/markdown-source.ts",
    "/src/features/bible/editor-extensions.ts",
  ]);
// The editor as it ships, without the mention popup.
const open = (content) =>
  new Editor({
    element: null,
    extensions: editorExtensions(),
    contentType: "markdown",
    content,
  });
/** What a page holds once it is opened and written back with no edit. */
function reopen(body) {
  const editor = open(body);
  const saved = editor.getMarkdown();
  editor.destroy();
  return saved;
}
test("bypass lossy editor conversion for unsupported Markdown, including nested tokens", () => {
  for (const body of [
    "| HP | AC |\n|---|---|\n| 5 | 10 |",
    "See ![cat](cat.jpg) here",
    "> - [x] Found",
    "before\n\n<!-- GM only -->\n\nafter",
    "[map][link]\n\n[link]: scene.png",
    "Ask [[Ivel]]",
    "- **see** [[Places/*Inn*|the inn]]",
    "![[map.canvas]]",
    "> [!warning] Traps\n> Two of them",
    "A claim[^1]",
    "%%\n\nThe butler_did it\n\n%%",
    "so ==very_loud==",
    "$a_b$ and\n\n$\nx\n$",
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
    "`[[Ivel]]` costs $5, or $6 for two",
    "```md\n[[Ivel]] %%x%%\n```",
    "if a == b == c",
    "`\\## Players know`",
    "```md\n\\- Example\n&#35;# Players know\n```",
    "\`![example](example.png)\`",
    "\`\`\`md\n- [x] test\n\`\`\`",
  ])
    assert.equal(needsMarkdownSource(body), false, body);
});

test("source mode preserves heading syntax and the editor flags duplicate public sections", async () => {
  const { playerSectionStatus } = await loadModule(
    "/src/features/player/player-model.ts",
  );
  for (const [literal, before, after] of [
    ["\\## Players know", "whole", "section"],
    ["## Players know\\:", "section", "check"],
    ["&#35;# Players know", "whole", "section"],
    ["&#x23;# Players know", "whole", "section"],
    ["&num;# Players know", "whole", "section"],
    ["## Players know&colon;", "section", "check"],
    ["## Players know # #", "check", "section"],
    ["  ## Players know", "section", "check"],
    ["    ## Players know", "check", "section"],
    ["\t## Players know", "check", "section"],
    ["Private\r## Players know", "check", "check"],
    ["##\tPlayers know", "section", "check"],
    ["Players know\n---", "section", "check"],
  ]) {
    const privatePart = literal + "\n\nThe key is under the floor.";
    const body = privatePart + "\n\n## Players know\n\nThe gate is locked.";
    assert.equal(playerSectionStatus(privatePart), before, literal);
    assert.equal(playerSectionStatus(body), after, literal);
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
    ["Ask [[Ivel|her]] and ![[ivel.png]]", true],
    ["> [!warning]- Traps\n> Two of them", true],
    ["A claim[^1] and ^[inline]", true],
    ["%%the butler_did it%%", true],
    ["$a_b$", true],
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

test("a paragraph that starts with an abbreviation is not a numbered list", () => {
  for (const body of [
    "Mr. Jones arrived at dusk.",
    "Dr. Vale keeps the ledger.",
    "St. Mary's bell rang twice.",
    "No. 5 is the haunted room.",
    "Ms. Okoro pays in silver.",
    "ab. two letters and a full stop",
    "a. one letter",
    "iv. a roman numeral",
    "I) said the captain",
    "Intro\n\nMr. Jones arrived at dusk.\n\nOutro",
    "1. First\nMr. Jones objects",
    "- Clue\n\n  Dr. Vale lied",
    "> No. 5 is locked",
  ]) {
    assert.equal(needsMarkdownSource(body), false, body);
    assert.equal(reopen(body), body);
  }
  for (const body of [
    "1. First\n2. Second",
    "5. Fifth\n6. Sixth",
    "1. First\n   - nested\n2. Second",
    "1. First\n   1. nested\n   2. more\n2. Second",
    "- Clue\n  1. nested\n  2. more",
    "1. First\n\n   Still first\n2. Second",
  ]) {
    const editor = open(body);
    assert.equal(
      editor.state.doc.firstChild.type.name,
      body[0] === "-" ? "bulletList" : "orderedList",
      body,
    );
    assert.equal(editor.getMarkdown(), body);
    editor.destroy();
  }
});

test("opening a page that ends in a list, heading, quote or code block changes nothing", () => {
  for (const body of [
    "Text\n\n- one\n- two",
    "Text\n\n1. one\n2. two",
    "Text\n\n## Heading",
    "Text\n\n> quote",
    "Text\n\n```js\ncode\n```",
    "Text\n\n---",
    "Tom & Jerry\n\n- 1 < 2",
  ]) {
    const editor = open(body);
    assert.equal(editor.getMarkdown(), body);
    // A headless editor has no plugins. Give the document the ones the
    // window would, then place the caret as a click does.
    const state = EditorState.create({
      doc: editor.state.doc,
      plugins: editor.extensionManager.plugins,
    });
    const clicked = state.applyTransaction(
      state.tr.setMeta("pointer", true),
    ).state;
    assert.ok(clicked.doc.eq(editor.state.doc), body);
    assert.equal(editor.markdown.serialize(clicked.doc.toJSON()), body);
    editor.destroy();
  }
});

test("ampersands and angle brackets in prose are saved as typed", () => {
  for (const body of [
    "Tom & Jerry",
    "AT&T, R&D and Q&A",
    "1 < 2 > 0",
    "HP <= 0 or AC >= 18",
    "I <3 this -> that => other",
    "a < constructor > b & toString > valueOf",
    "**Bold** > plain & *more*",
    "- cost & weight\n- 2 > 1",
    "## Fire & Ice",
    "> Smith & Sons",
    "`a<b>&amp;` stays code",
    "```html\n<b>&amp;</b>\n```",
  ]) {
    assert.equal(needsMarkdownSource(body), false, body);
    assert.equal(reopen(body), body);
  }
});

test("characters that would become Markdown or HTML are still written as entities", () => {
  // Typed into the rich editor as plain text, they must come back as text.
  for (const [text, saved] of [
    ["a <b>bold</b> c", "a &lt;b>bold&lt;/b> c"],
    ["<!-- hidden -->", "&lt;!-- hidden -->"],
    ["> not a quote", "&gt; not a quote"],
    ["&amp; &lt; &#35; &copy;", "&amp;amp; &amp;lt; &amp;#35; &amp;copy;"],
    ["x<y", "x&lt;y"],
    ["<constructor>", "&lt;constructor>"],
  ]) {
    const editor = open("placeholder");
    editor.commands.setContent({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    });
    assert.equal(editor.getMarkdown(), saved);
    assert.equal(needsMarkdownSource(saved), false, saved);
    const reopened = open(saved);
    assert.deepEqual(reopened.getJSON(), editor.getJSON(), text);
    editor.destroy();
    reopened.destroy();
  }
  // After a line break inside a paragraph a ">" would start a quote too.
  const broken = open("one  \n&gt; two");
  assert.equal(broken.getMarkdown(), "one  \n&gt; two");
  assert.equal(broken.state.doc.childCount, 1);
  broken.destroy();
  // Entities already in a file read as the same characters afterwards.
  const encoded = "Dungeons &amp; Dragons, 1 &lt; 2 &gt; 0";
  const editor = open(encoded);
  assert.equal(editor.getText(), "Dungeons & Dragons, 1 < 2 > 0");
  assert.equal(reopen(editor.getMarkdown()), editor.getMarkdown());
  editor.destroy();
});
