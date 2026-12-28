import {
  opensPlayerSection,
  playerSectionStatus,
} from "@/features/player/player-model";
import { countCells, methodOf } from "@/features/tables/table-model";
import { elementHref, type ElementSummary } from "@/lib/types";

import { markdownParser } from "./markdown-source";

type Token = ReturnType<typeof markdownParser.lexer>[number];

/** A link whose label survives inside a table cell and stays plain text. */
export function pageLink({ id, name }: Pick<ElementSummary, "id" | "name">) {
  const label = name
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\\[\]|`*_~<&]/g, "\\$&");
  return `[${label}](${elementHref(id)})`;
}

// Stands in for the link while placements are compared, so it can be told
// apart from every other link on the page.
const PROBE_HREF = "cf://probe";
const PROBE = `[x](${PROBE_HREF})`;

// The host reads headings without tables and other GFM extensions.
const readings = [{ gfm: true }, { gfm: false }];

/** Text as compared: without the probe, or the spacing that came with it. */
const bare = (text: string) => text.replaceAll(PROBE, "").replace(/\s+/g, "");

/**
 * Everything on the page a link could break: the blocks in order with their
 * text, the cells of each table and the other links. Two texts that differ
 * only by a safely placed probe have the same outline. With `keepKeys`, a
 * probe in the first column of a table counts as damage.
 */
function outline(text: string, keepKeys: boolean): string {
  return readings
    .map((options) => {
      const parts: unknown[] = [];
      const inline = (tokens: Token[] = []) =>
        markdownParser.walkTokens(tokens, (token) => {
          if (token.type === "link" || token.type === "image") {
            if (token.href !== PROBE_HREF) parts.push(token.type, token.href);
          } else if (/^(?:strong|em|del|codespan|html)$/.test(token.type))
            parts.push(token.type);
        });
      const block = (token: Token) => {
        switch (token.type) {
          case "space":
            return;
          case "list":
            parts.push("list", token.ordered, token.start);
            for (const item of token.items) {
              parts.push("item", item.task);
              item.tokens.forEach(block);
            }
            break;
          case "blockquote":
            parts.push("quote");
            token.tokens?.forEach(block);
            break;
          case "table": {
            const [head, , ...lines] = token.raw.split("\n");
            const key = methodOf(bare(token.header[0].text)).kind !== "equal";
            const rows: { text: string }[][] = [token.header, ...token.rows];
            parts.push("table");
            rows.forEach((cells, i) => {
              const extra =
                countCells((i ? lines[i - 1] : head) ?? "") > cells.length;
              parts.push(
                extra,
                cells.map((cell, column) =>
                  column === 0 && (key || keepKeys)
                    ? cell.text
                    : bare(cell.text),
                ),
              );
            });
            inline([token]);
            return;
          }
          default: {
            // A list item holds "text" where a looser list has paragraphs.
            const type = token.type === "text" ? "paragraph" : token.type;
            // Without GFM a table is part of the paragraph around it.
            if (type === "paragraph" && (!options.gfm || !bare(token.raw)))
              return;
            parts.push(type, bare(token.raw));
            if (type === "heading")
              parts.push(
                "depth" in token && token.depth,
                opensPlayerSection(token),
              );
            if (type === "paragraph" || type === "heading")
              inline("tokens" in token ? token.tokens : []);
            return;
          }
        }
        parts.push("end");
      };
      markdownParser.lexer(text, options).forEach(block);
      return JSON.stringify(parts);
    })
    .join("\n");
}

/** The headings and tables that deleting a selection must not take along. */
function landmarks(text: string): string {
  return JSON.stringify([
    playerSectionStatus(text),
    ...readings.map((options) =>
      markdownParser.lexer(text, options).flatMap((token) => {
        if (token.type === "heading")
          return [[token.depth, opensPlayerSection(token)]];
        return token.type === "table"
          ? [[token.header.length, methodOf(token.header[0].text)]]
          : [];
      }),
    ),
  ]);
}

/** Where the text under each player heading starts and ends. */
export function publicParts(text: string): [number, number][] {
  const parts: [number, number][] = [];
  let offset = 0;
  let level = 0;
  for (const token of markdownParser.lexer(text, { gfm: false })) {
    if (token.type === "heading") {
      if (level && token.depth <= level) {
        parts.at(-1)![1] = offset;
        level = 0;
      }
      if (opensPlayerSection(token)) {
        level = token.depth;
        // The heading line itself is the GM's.
        parts.push([offset + token.raw.trimEnd().length + 1, Infinity]);
      }
    }
    offset += token.raw.length;
  }
  return parts;
}

export function isPublic(text: string, offset: number): boolean {
  return publicParts(text).some(([from, to]) => from <= offset && offset < to);
}

/** Whether the probe is a working link, or at least text in a code example. */
function survives(text: string, codeAllowed: boolean): boolean {
  let found = false;
  markdownParser.walkTokens(markdownParser.lexer(text), (token) => {
    if (token.type === "link" && token.href === PROBE_HREF) found = true;
    if (
      codeAllowed &&
      (token.type === "code" ||
        token.type === "codespan" ||
        token.type === "html") &&
      token.text.includes(PROBE)
    )
      found = true;
  });
  return found;
}

interface Placement {
  offset: number;
  before: string;
  after: string;
}

/**
 * Finds where a link can go without changing any other block, the tables or
 * what players receive: at the caret, else elsewhere on its line, else at the
 * nearest place. A link meant for the GM's part never lands in the public one.
 */
function placeLink(text: string, caret: number, own: boolean): Placement {
  const isPrivate = !isPublic(text, caret);
  const status = playerSectionStatus(text);
  const outlines = new Map<string, string>();
  const outlineOf = (part: string, keepKeys: boolean) => {
    const key = `${keepKeys} ${part}`;
    let found = outlines.get(key);
    if (found === undefined)
      outlines.set(key, (found = outline(part, keepKeys)));
    return found;
  };
  /** The lines around an offset, up to the nearest blank ones. */
  const nearby = (offset: number): [number, number] => {
    const from = text.lastIndexOf("\n\n", offset - 1);
    const to = text.indexOf("\n\n", offset);
    return [from < 0 ? 0 : from, to < 0 ? text.length : to + 2];
  };
  const startsTable = (offset: number) =>
    (offset === 0 || text[offset - 1] === "\n") &&
    markdownParser.lexer(text.slice(offset, nearby(offset)[1]))[0]?.type ===
      "table";

  const fits = ({ offset, before, after }: Placement) => {
    const typed = before + PROBE + after;
    const moved = offset !== caret;
    const keepKeys = moved || startsTable(offset);
    const intact = (from: number, to: number) => {
      const next = text.slice(from, offset) + typed + text.slice(offset, to);
      return (
        survives(next, !moved && typed === PROBE) &&
        outline(next, keepKeys) === outlineOf(text.slice(from, to), keepKeys)
      );
    };
    // Reading a long page for every place tried would be slow.
    if (moved && !intact(...nearby(offset))) return false;
    if (!intact(0, text.length)) return false;
    const next = text.slice(0, offset) + typed + text.slice(offset);
    return (
      playerSectionStatus(next) === status &&
      !(isPrivate && isPublic(next, offset + before.length))
    );
  };

  const candidates = (offset: number): Placement[] => {
    const head = text.slice(0, offset);
    const tail = text.slice(offset);
    const inline = [
      { offset, before: "", after: "" },
      // After "!" a link would be a picture, and after "\" plain text.
      ...(/[!\\]$/.test(head) ? [{ offset, before: " ", after: "" }] : []),
    ];
    if (head && tail && !head.endsWith("\n") && !tail.startsWith("\n"))
      return inline;
    const paragraph = {
      offset,
      before:
        !head || /\n\n$/.test(head) ? "" : /\n$/.test(head) ? "\n" : "\n\n",
      after:
        !tail || /^\n\n/.test(tail) ? "" : /^\n/.test(tail) ? "\n" : "\n\n",
    };
    return own ? [paragraph, ...inline] : [...inline, paragraph];
  };

  const lineStart = text.lastIndexOf("\n", caret - 1) + 1;
  const lineEnd = (text + "\n").indexOf("\n", caret);
  const onLine = (offset: number) => offset >= lineStart && offset <= lineEnd;
  const byDistance = function* () {
    yield caret;
    for (const sameLine of [true, false])
      for (let d = 1; d <= text.length; d++)
        for (const offset of [caret + d, caret - d])
          if (offset >= 0 && offset <= text.length)
            if (onLine(offset) === sameLine) yield offset;
  };
  for (const offset of byDistance())
    for (const placement of candidates(offset))
      if (fits(placement)) return placement;
  // A paragraph of its own above everything else.
  return { offset: 0, before: "", after: "\n\n" };
}

/** The end of the GM's own text, for a page where no caret was placed yet. */
function defaultCaret(text: string): number {
  let offset = 0;
  for (const token of markdownParser.lexer(text, { gfm: false })) {
    if (opensPlayerSection(token)) return offset;
    offset += token.raw.length;
  }
  return text.length;
}

/**
 * The text with a link in a paragraph of its own at the given place, or at
 * the end of the GM's own text. The same checks apply as for a typed link.
 */
export function withPageLink(
  text: string,
  link: string,
  at = defaultCaret(text),
): string {
  const { offset, before, after } = placeLink(text, at, true);
  return text.slice(0, offset) + before + link + after + text.slice(offset);
}

/**
 * Types a link at the caret of a Markdown text area, replacing any selection,
 * or at the nearest place where it leaves the rest of the page as it is.
 * `placed` is false when the GM has not put the caret anywhere yet.
 *
 * It arrives as one input event like any other typing, so the text area's own
 * change handler, autosave and undo history all apply.
 */
export function insertPageLink(
  field: HTMLTextAreaElement,
  link: string,
  placed = true,
) {
  const { value } = field;
  const start = placed ? field.selectionStart : defaultCaret(value);
  const end = placed ? field.selectionEnd : start;
  let text = value.slice(0, start) + value.slice(end);
  // Replacing a selection may not take a heading or a table with it.
  if (start !== end && landmarks(text) !== landmarks(value)) text = value;
  const { offset, before, after } = placeLink(text, start, !placed);
  const next =
    text.slice(0, offset) + before + link + after + text.slice(offset);
  const caret = offset + before.length + link.length;

  // One replacement covering the selection and the link, so one undo step.
  const from = Math.min(start, offset);
  const kept = text.length - Math.max(start, offset);
  const typed = next.slice(from, next.length - kept);
  typeOver(field, from, value.length - kept, typed);
  field.setSelectionRange(caret, caret);
}

/** Replaces part of a text area as if it had been typed. */
export function typeOver(
  field: HTMLTextAreaElement,
  from: number,
  to: number,
  typed: string,
) {
  field.focus();
  field.setSelectionRange(from, to);
  // The only way to insert text that the browser's undo still understands.
  if (!field.ownerDocument.execCommand("insertText", false, typed)) {
    field.setRangeText(typed, from, to, "end");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }
}
