/**
 * The rich editor's Markdown configuration, shared with the round-trip
 * tests so they exercise what ships. Files are the source of truth: opening
 * a page, or editing one paragraph of it, must not rewrite the rest.
 */
import type { Extensions, JSONContent } from "@tiptap/core";
import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";

type EncodeText = (
  text: string,
  node: JSONContent,
  parent?: JSONContent,
) => string;

// Tiptap's own ordered-list tokenizer also accepts letters and roman
// numerals as markers, so "Mr. Jones" or "No. 5" opened as item 1 of a list
// and was saved as "1. Jones". Without it marked reads lists itself, and
// only digits start one.
const Kit = StarterKit.extend({
  addExtensions() {
    return (this.parent?.() ?? []).map((extension) =>
      extension.name === "orderedList"
        ? extension.extend({ markdownTokenizer: null })
        : extension,
    );
  },
});

const REFERENCE = /^&(?:#\d{1,7}|#[xX][\da-fA-F]{1,6}|[A-Za-z][A-Za-z\d]*);/;

/** Whether the `&`, `<` or `>` at `offset` would be read as Markdown or HTML
 * rather than as the character itself. */
function needsEntity(text: string, offset: number, lineStart: boolean) {
  switch (text[offset]) {
    case "&":
      return REFERENCE.test(text.slice(offset));
    case "<":
      // A tag, comment, processing instruction or autolink.
      return /[A-Za-z/!?]/.test(text[offset + 1] ?? "");
    default: {
      // A block quote marker.
      const line = text.slice(text.lastIndexOf("\n", offset - 1) + 1, offset);
      return /^[ \t]*$/.test(line) && (lineStart || line.length !== offset);
    }
  }
}

const ENTITY = new Map([
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
]);

// Tiptap writes every "&", "<" and ">" in prose as an entity, which turned
// "Tom & Jerry" into "Tom &amp; Jerry" on the first save. Keep the character
// wherever Markdown reads it as itself.
const ProseMarkdown = Markdown.extend({
  onBeforeCreate(event) {
    this.parent?.(event);
    const manager = this.editor.markdown as unknown as
      { encodeTextForMarkdown?: EncodeText } | undefined;
    const stock = manager?.encodeTextForMarkdown?.bind(manager);
    if (!manager || !stock) return;
    manager.encodeTextForMarkdown = (text, node, parent) => {
      // Code is written as typed, and Tiptap alone knows what counts as code.
      if (!/[&<>]/.test(text) || stock("&", node, parent) === "&")
        return stock(text, node, parent);
      const index = parent?.content?.indexOf(node) ?? -1;
      const lineStart =
        index <= 0 || parent?.content?.[index - 1]?.type === "hardBreak";
      return text.replace(/[&<>]|[^&<>]+/g, (part, offset: number) => {
        const entity = ENTITY.get(part);
        if (entity === undefined) return stock(part, node, parent);
        return needsEntity(text, offset, lineStart) ? entity : part;
      });
    };
  },
});

/** Everything but the mention popup, which needs the component's state. */
export function editorExtensions(): Extensions {
  return [
    Kit.configure({
      link: {
        openOnClick: false,
        autolink: true,
        protocols: [{ scheme: "cf", optionalSlashes: true }],
      },
      // It adds an empty paragraph after a closing list, heading, quote or
      // code block on the first click, which counted as an edit and saved
      // the whole page again.
      trailingNode: false,
    }),
    ProseMarkdown,
  ];
}
