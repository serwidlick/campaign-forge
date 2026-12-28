import { MarkdownManager } from "@tiptap/markdown";

export const markdownParser = new MarkdownManager().instance;

// Only these escapes are restored by Tiptap's escapeMarkdownSyntax.
const RICH_TEXT_ESCAPES = "\\`*_[]~";

// The editor restores only &amp;, &lt; and &gt;. Other references can become
// literal Markdown syntax or acquire an extra &amp; on save.
const LOSSY_REFERENCE =
  /&(?!(?:amp|lt|gt);)(?:#\d+|#[xX][\da-fA-F]+|[A-Za-z][A-Za-z\d]+);/;

// Tiptap writes a bare destination and a double-quoted title without
// restoring the original escapes. Check the decoded values the writer sees.
function linkNeedsSource(href: string, title?: string | null): boolean {
  if (/[\s\\]/.test(href) || (title && /["\\]/.test(title))) return true;

  let depth = 0;
  for (const char of href) {
    if (char === "(") depth++;
    if (char === ")") {
      if (depth === 0) return true;
      depth--;
    }
  }
  return depth !== 0;
}

// A textarea presents every line ending as LF. A lone CR, however, is not a
// line break to the host. Keep it outside the edited range so changing one
// paragraph cannot promote a literal "## Players know" elsewhere on the page.
export function applySourceEdit(previous: string, input: string): string {
  if (!/\r(?!\n)/.test(previous)) return input;
  const source = previous.replace(/\r\n/g, "\n");
  const rendered = source.replace(/\r/g, "\n");
  let start = 0;
  const limit = Math.min(source.length, input.length);
  while (start < limit && rendered[start] === input[start]) start++;
  let end = 0;
  while (end < limit - start && rendered.at(-1 - end) === input.at(-1 - end))
    end++;
  return (
    source.slice(0, start) +
    input.slice(start, input.length - end) +
    source.slice(source.length - end)
  );
}

// Markdown from other apps that the editor would escape or reformat:
// [[links]], [!callouts], [^footnotes], %%comments%%, ==highlights== and maths.
const FOREIGN_SYNTAX =
  /\[\[[^\]\n]+\]\]|\[![\w-]+\]|\[\^[^\]\s]+\]|%%|==[^\s=][^=\n]*==|\$\$|\$(?=\S)[^$\n]*[^\s$]\$(?!\d)/;

type Inline = { type: string; raw: string; tokens?: Inline[] };

// Emphasis inside a link splits it into several tokens, so check the joined
// text. Code and escaped markers are literal and never count.
function inlineText(tokens: Inline[]): string {
  return tokens
    .map((token) =>
      token.type === "codespan" || token.type === "escape"
        ? "\0"
        : token.tokens
          ? inlineText(token.tokens)
          : token.raw,
    )
    .join("");
}

/** Decide once on open. Unsupported nodes can disappear during the initial
 * parse, before the GM has even made the first edit. */
export function needsMarkdownSource(body: string): boolean {
  if (/\r(?!\n)/.test(body)) return true;
  const tokens = markdownParser.lexer(body);
  if (Object.keys(tokens.links).length) return true;
  let source = false;
  markdownParser.walkTokens(tokens, (token) => {
    if (
      ((token.type === "paragraph" ||
        token.type === "heading" ||
        token.type === "text") &&
        token.tokens &&
        FOREIGN_SYNTAX.test(inlineText(token.tokens))) ||
      token.type === "table" ||
      token.type === "image" ||
      token.type === "html" ||
      // Decoding a literal marker can turn text into a list or heading.
      (token.type === "escape" && !RICH_TEXT_ESCAPES.includes(token.text)) ||
      (token.type === "text" && LOSSY_REFERENCE.test(token.raw)) ||
      // Preserve unusual headings verbatim so an edit elsewhere cannot
      // change how the host identifies the public section.
      (token.type === "heading" &&
        (!/^#{1,6}(?: |\n|$)/.test(token.raw) ||
          /#[ \t]+#+\s*$/.test(token.raw))) ||
      (token.type === "link" && linkNeedsSource(token.href, token.title)) ||
      // A new fence can move indented example headings to column zero or
      // end prematurely when the example contains a three-backtick line.
      (token.type === "code" &&
        (token.codeBlockStyle === "indented" ||
          /^[ \t]*`{3,}[ \t]*$/m.test(token.text))) ||
      (token.type === "list_item" && token.task)
    )
      source = true;
  });
  return source;
}
