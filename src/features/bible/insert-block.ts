/**
 * Puts a finished block, such as an Oracle answer or a rolled result, on the
 * open page. It goes after the block holding the caret and never splits a
 * heading, a table or a list. Every other block stays as it is, or nothing
 * is inserted.
 *
 * Who asks decides what happens under **Players know**. An Oracle answer is
 * private: it never lands there. A rolled result follows the caret, and the
 * outcome says when players may read it.
 */
import type { JSONContent } from "@tiptap/core";
import type { MarkdownManager } from "@tiptap/markdown";
import { closeHistory } from "@tiptap/pm/history";
import {
  Selection,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";

import {
  opensPlayerSection,
  playerSectionStatus,
} from "@/features/player/player-model";
import { plainText } from "@/features/tables/table-model";

import { markdownParser } from "./markdown-source";
import { isPublic, typeOver } from "./page-link";

/** Which part of the page took the block. `unclear` means that it could not
 *  be told which part players can read. */
export type PlacedOutcome = "private" | "public" | "unclear" | "failed";
type Refusal = Extract<PlacedOutcome, "unclear" | "failed">;

/** `private` keeps the block out of the players' part, wherever the caret is.
 *  `caret` goes where the GM points. */
export type Placing = "private" | "caret";

export function insertNotice(outcome: PlacedOutcome): string {
  if (outcome === "failed" || outcome === "unclear")
    return "This page cannot hold the result as it is. Use Copy instead.";
  return outcome === "public"
    ? "Inserted under Players know, where players can read it once the page is shared."
    : "Inserted into the page.";
}

interface Block {
  type: string;
  raw: string;
  start: number;
  end: number;
  depth: number;
  /** The heading above the part players can read. */
  opens: boolean;
}

// The host reads headings without tables and other GFM extensions.
const readings = [true, false];

/** The page's own blocks. Blank lines belong to the gaps between them. */
function blocksOf(text: string, gfm: boolean): Block[] {
  let offset = 0;
  return markdownParser.lexer(text, { gfm }).flatMap((token) => {
    const start = offset;
    offset += token.raw.length;
    if (token.type === "space") return [];
    const raw = token.raw.replace(/\n+$/, "");
    return [
      {
        type: token.type,
        raw,
        start,
        end: start + raw.length,
        depth: token.type === "heading" ? token.depth : 0,
        opens: opensPlayerSection(token),
      },
    ];
  });
}

/** Index of the players' heading and of the first block after its part. */
function publicPart(blocks: Pick<Block, "depth" | "opens">[], after = 0) {
  const from = blocks.findIndex((b, i) => i >= after && b.opens);
  if (from < 0) return null;
  const to = blocks.findIndex(
    (b, i) => i > from && b.depth > 0 && b.depth <= blocks[from]!.depth,
  );
  return { from, to: to < 0 ? blocks.length : to };
}

/** The blocks as written, with each item of a list on its own, so that a
 *  list which joins the one next to it does not count as a change. */
function written(text: string, gfm: boolean): string[] {
  return markdownParser.lexer(text, { gfm }).flatMap((token) => {
    if (token.type === "space") return [];
    if (token.type === "list")
      return token.items.map(
        (item: { raw: string }) => "item " + item.raw.trim(),
      );
    return [`${token.type} ${token.raw.trim()}`];
  });
}

/** What players could read, as the host finds it: without GFM extensions. */
function publicText(text: string): string {
  const blocks = blocksOf(text, false);
  const part = publicPart(blocks);
  return JSON.stringify(
    part &&
      blocks
        .slice(part.from, part.to)
        .map((b) => `${b.type} ${b.raw}`.trimEnd()),
  );
}

function keepsPrivate(before: string, after: string): boolean {
  return (
    playerSectionStatus(after) === playerSectionStatus(before) &&
    publicText(after) === publicText(before)
  );
}

/** Whether the page with the block typed in holds the same blocks as before,
 *  and the new one between them. */
function leavesRest(
  text: string,
  offset: number,
  typed: string,
  block: string,
) {
  const head = text.slice(0, offset);
  const tail = text.slice(offset);
  return readings.every((gfm) => {
    const before = written(head, gfm);
    const after = written(tail, gfm);
    return (
      written(text, gfm).length === before.length + after.length &&
      JSON.stringify(written(head + typed + tail, gfm)) ===
        JSON.stringify([...before, ...written(block, gfm), ...after])
    );
  });
}

/** The blank lines a block needs around it to be a paragraph of its own. */
function spaced(text: string, offset: number, block: string, below: number) {
  const head = text.slice(0, offset);
  const tail = text.slice(offset);
  const before = head.trim()
    ? "\n".repeat(Math.max(0, 2 - /\n*$/.exec(head)![0].length))
    : "";
  const after = "\n".repeat(Math.max(0, below - /^\n*/.exec(tail)![0].length));
  return { start: offset + before.length, typed: before + block + after };
}

/** Where a private block goes in Markdown source and what to type there.
 *  `room` leaves the writer a paragraph of their own below it. */
export function placeInSource(
  text: string,
  caret: number | null,
  block: string,
  room = true,
): { offset: number; typed: string; caret: number } | Refusal {
  const status = playerSectionStatus(text);
  if (status === "check") return "unclear";
  const read = readings.map((gfm) => blocksOf(text, gfm));
  let offset = caret ?? text.length;
  // Never split a block, in either reading.
  for (;;) {
    const inside = read.flat().find((b) => b.start < offset && offset < b.end);
    if (!inside) break;
    offset = inside.end;
  }
  const host = read[1]!;
  const part = publicPart(host);
  if ((status === "section") !== !!part) return "failed";
  if (part) {
    const start = host[part.from]!.start;
    const end = host[part.to]?.start ?? Infinity;
    // At the end it would still be above the heading that closes the part.
    if (start < offset && offset <= end) offset = start;
  }
  // Room for a paragraph of its own below, where the writer goes on.
  const more = text.slice(offset).trim() !== "";
  const below = room ? (more ? 4 : 2) : more ? 2 : 1;
  const { start, typed } = spaced(text, offset, block, below);
  const next = text.slice(0, offset) + typed + text.slice(offset);
  if (!keepsPrivate(text, next) || !leavesRest(text, offset, typed, block))
    return "failed";
  return { offset, typed, caret: start + block.length + 2 };
}

/**
 * Where a block goes when it follows the caret: the nearest place that leaves
 * the rest alone. With no caret that is the end of the GM's own text. Only a
 * caret that is in the players' part puts it there.
 */
export function placeBlock(
  text: string,
  caret: number | null,
  block: string,
): { offset: number; typed: string; public: boolean } | null {
  const [marked, plain] = readings.map((gfm) => [
    0,
    ...blocksOf(text, gfm).map((b) => b.end),
  ]);
  const common = marked!.filter((offset) => plain!.includes(offset));
  const status = playerSectionStatus(text);
  const at =
    caret ?? blocksOf(text, false).find((b) => b.opens)?.start ?? text.length;
  const secret = status !== "whole" && !isPublic(text, at);
  // With no caret the block goes before the heading that was found.
  const later = common.filter((offset) => offset >= at);
  const earlier = common.filter((offset) => offset < at).reverse();
  const order =
    caret === null ? [...earlier, ...later] : [...later, ...earlier];
  if (caret === null && at === text.length) order.unshift(...later);

  for (const offset of order) {
    const tail = text.slice(offset);
    const below = tail.trim() ? 2 : tail ? 0 : 1;
    const { start, typed } = spaced(text, offset, block, below);
    const next = text.slice(0, offset) + typed + tail;
    const open = isPublic(next, start);
    if (
      playerSectionStatus(next) === status &&
      !(secret && open) &&
      leavesRest(text, offset, typed, block)
    )
      return { offset, typed, public: status === "section" && open };
  }
  return null;
}

/** Types the block into a Markdown text area as one step that can be undone. */
export function insertIntoSource(
  field: HTMLTextAreaElement,
  block: string,
  placed: boolean,
  placing: Placing,
): PlacedOutcome {
  const at = placed ? field.selectionEnd : null;
  if (placing === "private") {
    const place = placeInSource(field.value, at, block);
    if (typeof place === "string") return place;
    typeOver(field, place.offset, place.offset, place.typed);
    field.setSelectionRange(place.caret, place.caret);
    return "private";
  }
  const place = placeBlock(field.value, at, block);
  if (!place) return "failed";
  typeOver(field, place.offset, place.offset, place.typed);
  const caret = place.offset + place.typed.trimEnd().length;
  field.setSelectionRange(caret, caret);
  return place.public ? "public" : "private";
}

/** What a reader would see and could follow, however it is written. Marks on
 *  the same words may be written in another order. */
function meaning(markdown: string): string {
  const text: string[] = [];
  const marks: string[] = [];
  markdownParser.walkTokens(markdownParser.lexer(markdown), (token) => {
    if (token.type === "link" || token.type === "image")
      marks.push(`${token.type} ${token.href} ${token.title ?? ""}`);
    else if (
      /^(?:strong|em|del|codespan|list_item|blockquote)$/.test(token.type)
    )
      marks.push(token.type);
    if (/^(?:space|list|list_item)$/.test(token.type)) return;
    if (!("tokens" in token && token.tokens?.length))
      text.push(plainText([token]));
  });
  return JSON.stringify([text.join("").replace(/\s+/g, ""), marks.sort()]);
}

/** The change that puts a block into the rich editor's document. */
function changeEditor(
  state: EditorState,
  markdown: MarkdownManager,
  block: string,
  placed: boolean,
  placing: Placing,
): { tr: Transaction; public: boolean } | Refusal {
  const { doc, schema, selection } = state;
  const write = (content: JSONContent) => markdown.serialize(content);
  const text = write(doc.toJSON() as JSONContent);
  const status = playerSectionStatus(text);
  const own = placing === "private";
  if (own && status === "check") return "unclear";

  const parsed = markdown.parse(block);
  // A picture, for one, would be dropped without a word.
  if (meaning(write(parsed)) !== meaning(block)) return "failed";
  const nodes = (parsed.content ?? []).map((node) => schema.nodeFromJSON(node));
  if (!nodes.length) return "failed";

  const blocks = doc.children.map((node) => {
    const heading = node.type.name === "heading";
    return {
      depth: heading ? Number(node.attrs.level) : 0,
      opens:
        heading &&
        blocksOf(
          write({ type: "doc", content: [node.toJSON() as JSONContent] }),
          false,
        ).some((b) => b.opens),
    };
  });
  const part = publicPart(blocks);
  if (own && (status === "section") !== !!part) return "failed";
  // The first block that ends up below the new one.
  let index = placed
    ? Math.min(selection.$to.index(0) + 1, doc.childCount)
    : own
      ? doc.childCount
      : (part?.from ?? doc.childCount);
  if (own) {
    if (part && part.from < index && index <= part.to) index = part.from;
  } else if (index > 0 && placed && blocks[index - 1]!.opens) {
    // On the heading itself the caret is still in the GM's part.
    index--;
  }
  let open = false;
  for (let at = publicPart(blocks); at; at = publicPart(blocks, at.to))
    if (at.from < index && index <= at.to) open = true;

  let to = 0;
  for (let i = 0; i < index; i++) to += doc.child(i).nodeSize;
  const isEmpty = (i: number) => {
    const node = i >= 0 && i < doc.childCount ? doc.child(i) : null;
    return node?.type.name === "paragraph" && node.childCount === 0;
  };
  // Take the place of an empty line instead of leaving it above.
  const from = isEmpty(index - 1) ? to - doc.child(index - 1).nodeSize : to;
  const size = nodes.reduce((sum, node) => sum + node.nodeSize, 0);
  // A private answer leaves a line below to go on writing.
  if (own && !isEmpty(index)) nodes.push(schema.nodes.paragraph!.create());
  const tr = state.tr.replaceWith(from, to, nodes);
  if (!open && !keepsPrivate(text, write(tr.doc.toJSON() as JSONContent)))
    return "failed";
  tr.setSelection(
    own
      ? TextSelection.create(tr.doc, from + size + 1)
      : Selection.near(tr.doc.resolve(from + size), -1),
  );
  // Typing just before it must not be undone along with it.
  closeHistory(tr).setMeta("preventAutolink", true).scrollIntoView();
  return { tr, public: open };
}

/** The change that puts a private block into the rich editor's document. */
export function placeInEditor(
  state: EditorState,
  markdown: MarkdownManager,
  block: string,
  placed: boolean,
): Transaction | Refusal {
  const change = changeEditor(state, markdown, block, placed, "private");
  return typeof change === "string" ? change : change.tr;
}

/** Inserts the block into the rich editor as one step that can be undone. */
export function insertIntoEditor(
  editor: Editor,
  block: string,
  placed: boolean,
  placing: Placing,
): PlacedOutcome {
  if (!editor.markdown) return "failed";
  const change = changeEditor(
    editor.state,
    editor.markdown,
    block,
    placed,
    placing,
  );
  if (typeof change === "string") return change;
  editor.view.dispatch(change.tr);
  // Nor may the typing that follows.
  editor.view.dispatch(closeHistory(editor.state.tr));
  if (placing === "private") editor.commands.focus();
  return change.public ? "public" : "private";
}
