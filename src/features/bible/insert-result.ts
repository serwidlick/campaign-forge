/**
 * Puts a rolled result on the open page as a block of its own. It goes after
 * the block holding the caret, or at the end of the GM's own text when there
 * is no caret yet, and never splits a heading, a table or a list.
 */
import type { Editor } from "@tiptap/core";

import {
  isPlayerHeading,
  opensPlayerSection,
  playerSectionStatus,
} from "@/features/player/player-model";
import { plainText } from "@/features/tables/table-model";

import { markdownParser } from "./markdown-source";
import { isPublic, typeOver } from "./page-link";

export type InsertOutcome = "private" | "public" | "failed";

export function insertNotice(outcome: InsertOutcome): string {
  if (outcome === "failed")
    return "This page cannot hold the result as it is. Use Copy instead.";
  return outcome === "public"
    ? "Inserted under Players know, where players can read it once the page is shared."
    : "Inserted into the page.";
}

// The host reads headings without tables and other GFM extensions.
const readings = [{ gfm: true }, { gfm: false }];

/** The page's blocks as written, with each item of a list on its own. */
function blocks(text: string, options: { gfm: boolean }): string[] {
  return markdownParser.lexer(text, options).flatMap((token) => {
    if (token.type === "space") return [];
    if (token.type === "list")
      return token.items.map(
        (item: { raw: string }) => "item " + item.raw.trim(),
      );
    return [`${token.type} ${token.raw.trim()}`];
  });
}

/** Offsets between top-level blocks, both ends of the page included. */
function boundaries(text: string, options: { gfm: boolean }): number[] {
  let offset = 0;
  const found = [0];
  for (const token of markdownParser.lexer(text, options)) {
    offset += token.raw.length;
    // Blank lines belong to the gap, not to the block before it.
    if (token.type !== "space")
      found.push(offset - /\n*$/.exec(token.raw)![0].length);
  }
  return found;
}

/**
 * Where a block goes in Markdown source, and the text to type there. Null
 * when no place leaves every other block, and what players receive, alone.
 */
export function placeBlock(
  text: string,
  caret: number | null,
  block: string,
): { offset: number; typed: string; public: boolean } | null {
  const [marked, plain] = readings.map((r) => boundaries(text, r));
  const common = marked!.filter((offset) => plain!.includes(offset));
  const status = playerSectionStatus(text);
  let at = caret ?? text.length;
  if (caret === null) {
    let offset = 0;
    for (const token of markdownParser.lexer(text, { gfm: false })) {
      if (opensPlayerSection(token)) {
        at = offset;
        break;
      }
      offset += token.raw.length;
    }
  }
  const secret = status !== "whole" && !isPublic(text, at);
  // With no caret the block goes before the heading that was found.
  const later = common.filter((offset) => offset >= at);
  const earlier = common.filter((offset) => offset < at).reverse();
  const order =
    caret === null ? [...earlier, ...later] : [...later, ...earlier];
  if (caret === null && at === text.length) order.unshift(...later);

  const fits = (offset: number, next: string, start: number) =>
    playerSectionStatus(next) === status &&
    !(secret && isPublic(next, start)) &&
    readings.every((options) => {
      const before = blocks(text.slice(0, offset), options);
      const after = blocks(text.slice(offset), options);
      const whole = blocks(text, options);
      return (
        whole.length === before.length + after.length &&
        JSON.stringify(blocks(next, options)) ===
          JSON.stringify([...before, ...blocks(block, options), ...after])
      );
    });

  for (const offset of order) {
    const head = text.slice(0, offset);
    const tail = text.slice(offset);
    const before = !head.trim()
      ? ""
      : "\n".repeat(Math.max(0, 2 - /\n*$/.exec(head)![0].length));
    const after = !tail.trim()
      ? tail
        ? ""
        : "\n"
      : "\n".repeat(Math.max(0, 2 - /^\n*/.exec(tail)![0].length));
    const typed = before + block + after;
    const start = offset + before.length;
    if (fits(offset, head + typed + tail, start))
      return {
        offset,
        typed,
        public: status === "section" && isPublic(head + typed + tail, start),
      };
  }
  return null;
}

/** Types the block into a Markdown text area as one step that can be undone. */
export function insertIntoSource(
  field: HTMLTextAreaElement,
  block: string,
  placed: boolean,
): InsertOutcome {
  const place = placeBlock(
    field.value,
    placed ? field.selectionEnd : null,
    block,
  );
  if (!place) return "failed";
  typeOver(field, place.offset, place.offset, place.typed);
  const caret = place.offset + place.typed.trimEnd().length;
  field.setSelectionRange(caret, caret);
  return place.public ? "public" : "private";
}

/** What a reader would see and could follow, however it is written. */
function meaning(markdown: string): string {
  const text: string[] = [];
  const marks: string[] = [];
  markdownParser.walkTokens(markdownParser.lexer(markdown), (token) => {
    if (token.type === "link" || token.type === "image")
      marks.push(token.type, token.href, token.title ?? "");
    else if (/^(?:strong|em|del|codespan|list_item)$/.test(token.type))
      marks.push(token.type);
    if (/^(?:space|list|list_item)$/.test(token.type)) return;
    if (!("tokens" in token && token.tokens?.length))
      text.push(plainText([token]));
  });
  return JSON.stringify([text.join("").replace(/\s+/g, ""), marks]);
}

/** Inserts the block into the rich editor, if it can hold all of it. */
export function insertIntoEditor(
  editor: Editor,
  block: string,
  placed: boolean,
): InsertOutcome {
  const { markdown } = editor;
  if (!markdown) return "failed";
  const content = markdown.parse(block);
  // A picture, for one, would be dropped without a word.
  if (meaning(markdown.serialize(content)) !== meaning(block)) return "failed";

  const { doc, selection } = editor.state;
  const isOpening = (index: number) => {
    const node = doc.child(index);
    return (
      node.type.name === "heading" &&
      isPlayerHeading(node.textContent.toLowerCase())
    );
  };
  let first = 0;
  while (first < doc.childCount && !isOpening(first)) first++;
  // The first block that ends up below the result.
  let index = first;
  if (placed) {
    index = Math.min(selection.$from.index(0), doc.childCount - 1);
    // On the heading itself the caret is still in the GM's part.
    if (!isOpening(index)) index++;
  }
  let from = 0;
  for (let i = 0; i < index; i++) from += doc.child(i).nodeSize;
  let to = from;
  // Take the place of an empty line instead of leaving it above.
  const above = index > 0 ? doc.child(index - 1) : null;
  if (above?.type.name === "paragraph" && above.childCount === 0)
    from -= above.nodeSize;
  to = Math.max(to, from);

  if (
    !editor
      .chain()
      .insertContentAt({ from, to }, content.content ?? [])
      .scrollIntoView()
      .run()
  )
    return "failed";
  let level = 0;
  for (let i = 0; i < index; i++) {
    const node = doc.child(i);
    if (node.type.name !== "heading") continue;
    if (level && node.attrs.level <= level) level = 0;
    if (isOpening(i)) level = node.attrs.level;
  }
  return level ? "public" : "private";
}
