import { MarkdownManager } from "@tiptap/markdown";

const parser = new MarkdownManager().instance;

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

/** Decide once on open. Unsupported nodes can disappear during the initial
 * parse, before the GM has even made the first edit. */
export function needsMarkdownSource(body: string): boolean {
  const tokens = parser.lexer(body);
  if (Object.keys(tokens.links).length) return true;
  let source = false;
  parser.walkTokens(tokens, (token) => {
    if (
      token.type === "table" ||
      token.type === "image" ||
      token.type === "html" ||
      (token.type === "link" && linkNeedsSource(token.href, token.title)) ||
      // The rich serializer always uses a three-backtick fence.
      (token.type === "code" && /^[ \t]*`{3,}[ \t]*$/m.test(token.text)) ||
      (token.type === "list_item" && token.task)
    )
      source = true;
  });
  return source;
}
