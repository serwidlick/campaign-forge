import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "@tiptap/markdown";
const { appendPlayerSection, shareDraft } = await loadModule(
  "/src/features/bible/player-section.ts",
);
test("the new section comes after every existing paragraph and is published with the draft", async () => {
  const editor = new Editor({
    element: null,
    extensions: [StarterKit, Markdown],
    contentType: "markdown",
    content: "Secret opening.\n\n## Lore\n\nMore secrets.",
  });
  appendPlayerSection(editor);
  const body = editor.getMarkdown();
  assert.match(
    body,
    /More secrets\.\s+## Players know\s+What the party has learned so far\.$/,
  );
  const pending = { current: { body, name: "Updated" } };
  const writes = [];
  await shareDraft(
    (patch) => Object.assign(pending.current, patch),
    true,
    async () => {
      writes.push(pending.current);
    },
  );
  assert.deepEqual(writes, [{ name: "Updated", body, shared: true }]);
  editor.destroy();
});
test("the section indicator matches the host's heading rules", async () => {
  const { hasPlayersSection } = await loadModule(
    "/src/features/player/player-model.ts",
  );
  assert.ok(hasPlayersSection("## Players know: ##"));
  assert.equal(hasPlayersSection("##\tPlayers know"), false);
  assert.ok(hasPlayersSection("Notes\r\n## \u0085PLAYERS KNOW. ##\r\nPublic"));
  for (const body of [
    "GM secret\n\n## \uFEFFPlayers know\n\nPublic",
    "GM secret\u2028## Players know\nPublic",
    "## Players know\u2029GM secret",
    "## Players \u212Anow",
    "GM secret\r## Players know",
  ])
    assert.equal(hasPlayersSection(body), false, JSON.stringify(body));
});
