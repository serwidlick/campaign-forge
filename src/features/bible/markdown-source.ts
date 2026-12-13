import { MarkdownManager } from "@tiptap/markdown";

const parser = new MarkdownManager().instance;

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
      // The rich serializer strips <...> around destinations and always
      // uses a three-backtick fence, even when the code contains one.
      (token.type === "link" && /\s/.test(token.href)) ||
      (token.type === "code" && /^[ \t]*`{3,}[ \t]*$/m.test(token.text)) ||
      (token.type === "list_item" && token.task)
    )
      source = true;
  });
  return source;
}
