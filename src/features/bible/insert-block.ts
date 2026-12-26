/**
 * Puts a finished block, such as an Oracle answer, on the open page. It goes
 * after the block holding the caret, or at the end when there is no caret
 * yet, and never into the part written for players. Every other block stays
 * as it is, or nothing is inserted.
 */
import type { JSONContent } from "@tiptap/core";
import type { MarkdownManager } from "@tiptap/markdown";
import { closeHistory } from "@tiptap/pm/history";
import {
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";

import {
  opensPlayerSection,
  playerSectionStatus,
} from "@/features/player/player-model";
import type { InsertOutcome } from "@/stores/campaign-store";

import { markdownParser } from "./markdown-source";
import { typeOver } from "./page-link";

type Refusal = Exclude<InsertOutcome, "inserted">;

interface Block {
  type: string;
  raw: string;
  start: number;
  end: number;
  depth: number;
  /** The heading above the part players can read. */
  opens: boolean;
}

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
function publicPart(blocks: Pick<Block, "depth" | "opens">[]) {
  const from = blocks.findIndex((b) => b.opens);
  if (from < 0) return null;
  const to = blocks.findIndex(
    (b, i) => i > from && b.depth > 0 && b.depth <= blocks[from]!.depth,
  );
  return { from, to: to < 0 ? blocks.length : to };
}

const written = (blocks: Block[]) => blocks.map((b) => `${b.type} ${b.raw}`);

/** What players could read, as the host finds it: without GFM extensions. */
function publicText(text: string): string {
  const blocks = blocksOf(text, false);
  const part = publicPart(blocks);
  return JSON.stringify(
    part && written(blocks.slice(part.from, part.to)).map((b) => b.trimEnd()),
  );
}

function keepsPrivate(before: string, after: string): boolean {
  return (
    playerSectionStatus(after) === playerSectionStatus(before) &&
    publicText(after) === publicText(before)
  );
}

/** Where a block goes in Markdown source and what to type there. */
export function placeInSource(
  text: string,
  caret: number | null,
  block: string,
): { offset: number; typed: string; caret: number } | Refusal {
  const status = playerSectionStatus(text);
  if (status === "check") return "unclear";
  const readings = [true, false].map((gfm) => blocksOf(text, gfm));
  let offset = caret ?? text.length;
  // Never split a block, in either reading.
  for (;;) {
    const inside = readings
      .flat()
      .find((b) => b.start < offset && offset < b.end);
    if (!inside) break;
    offset = inside.end;
  }
  const host = readings[1]!;
  const part = publicPart(host);
  if ((status === "section") !== !!part) return "failed";
  if (part) {
    const start = host[part.from]!.start;
    const end = host[part.to]?.start ?? Infinity;
    // At the end it would still be above the heading that closes the part.
    if (start < offset && offset <= end) offset = start;
  }

  const head = text.slice(0, offset);
  const tail = text.slice(offset);
  const before = head.trim()
    ? "\n".repeat(Math.max(0, 2 - /\n*$/.exec(head)![0].length))
    : "";
  // Room for a paragraph of its own below, where the writer goes on.
  const after = "\n".repeat(
    Math.max(0, (tail.trim() ? 4 : 2) - /^\n*/.exec(tail)![0].length),
  );
  const typed = before + block + after;
  const next = head + typed + tail;
  if (!keepsPrivate(text, next)) return "failed";
  const intact = [true, false].every((gfm, i) => {
    const blocks = readings[i]!;
    const at = blocks.filter((b) => b.start < offset).length;
    const expected = [
      ...written(blocks.slice(0, at)),
      ...written(blocksOf(block, gfm)),
      ...written(blocks.slice(at)),
    ];
    return (
      JSON.stringify(written(blocksOf(next, gfm))) === JSON.stringify(expected)
    );
  });
  if (!intact) return "failed";
  return { offset, typed, caret: offset + before.length + block.length + 2 };
}

/** Types the block into a Markdown text area as one step that can be undone. */
export function insertIntoSource(
  field: HTMLTextAreaElement,
  block: string,
  placed: boolean,
): InsertOutcome {
  const place = placeInSource(
    field.value,
    placed ? field.selectionEnd : null,
    block,
  );
  if (typeof place === "string") return place;
  typeOver(field, place.offset, place.offset, place.typed);
  field.setSelectionRange(place.caret, place.caret);
  return "inserted";
}

/** The change that puts a block into the rich editor's document. */
export function placeInEditor(
  state: EditorState,
  markdown: MarkdownManager,
  block: string,
  placed: boolean,
): Transaction | Refusal {
  const { doc, schema, selection } = state;
  const write = (content: JSONContent) => markdown.serialize(content);
  const text = write(doc.toJSON() as JSONContent);
  const status = playerSectionStatus(text);
  if (status === "check") return "unclear";

  const parsed = markdown.parse(block);
  // Marks may be written in another order, but nothing may go missing.
  const bare = (value: string) => value.replace(/[*~\s]/g, "");
  if (bare(write(parsed)) !== bare(block)) return "failed";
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
  if ((status === "section") !== !!part) return "failed";
  // The first block that ends up below the new one.
  let index = placed
    ? Math.min(selection.$to.index(0) + 1, doc.childCount)
    : doc.childCount;
  if (part && part.from < index && index <= part.to) index = part.from;

  let to = 0;
  for (let i = 0; i < index; i++) to += doc.child(i).nodeSize;
  const isEmpty = (i: number) => {
    const node = i >= 0 && i < doc.childCount ? doc.child(i) : null;
    return node?.type.name === "paragraph" && node.childCount === 0;
  };
  // Take the place of an empty line, and leave one below to go on writing.
  const from = isEmpty(index - 1) ? to - doc.child(index - 1).nodeSize : to;
  const size = nodes.reduce((sum, node) => sum + node.nodeSize, 0);
  if (!isEmpty(index)) nodes.push(schema.nodes.paragraph!.create());
  const tr = state.tr.replaceWith(from, to, nodes);
  if (!keepsPrivate(text, write(tr.doc.toJSON() as JSONContent)))
    return "failed";
  tr.setSelection(TextSelection.create(tr.doc, from + size + 1));
  // Typing just before it must not be undone along with it.
  return closeHistory(tr).setMeta("preventAutolink", true).scrollIntoView();
}

/** Inserts the block into the rich editor as one step that can be undone. */
export function insertIntoEditor(
  editor: Editor,
  block: string,
  placed: boolean,
): InsertOutcome {
  if (!editor.markdown) return "failed";
  const change = placeInEditor(editor.state, editor.markdown, block, placed);
  if (typeof change === "string") return change;
  editor.view.dispatch(change);
  // Nor may the typing that follows.
  editor.view.dispatch(closeHistory(editor.state.tr));
  editor.commands.focus();
  return "inserted";
}
