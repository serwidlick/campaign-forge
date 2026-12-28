/**
 * Edits the rows of a random table in place. The page's Markdown stays the
 * source of truth: every change replaces whole row lines and nothing else, so
 * line endings, the heading rows and the rest of the page keep their bytes.
 *
 * Everything here is pure. A function returns null when the change could not
 * be made without disturbing something else, and the page is left as it was.
 */
import { markdownParser } from "@/features/bible/markdown-source";
import { publicParts } from "@/features/bible/page-link";
import { playerSectionStatus } from "@/features/player/player-model";
import type { Dice } from "@/lib/dice.js";

import { countCells, methodOf, type RollMethod } from "./table-model";

export interface SourceRow {
  /** The line as written, without its line ending. */
  line: string;
  /** Cells as Markdown, with `\|` shown as the `|` it stands for. */
  cells: string[];
  /** More cells than headings: it can move or go, but not be typed in. */
  tooLong: boolean;
}

export interface TableSource {
  headers: string[];
  method: RollMethod;
  rows: SourceRow[];
  /** Every line of the page, and the line ending after each one. */
  lines: string[];
  ends: string[];
  /** Index of the line holding the first row, or where it would go. */
  first: number;
}

/** Where each cell of a line starts and ends, split as `countCells` counts. */
function cellSpans(line: string): [number, number][] {
  const from = line.length - line.trimStart().length;
  const to = line.trimEnd().length;
  const spans: [number, number][] = [];
  let start = line[from] === "|" ? from + 1 : from;
  let closed = false;
  for (let i = start; i < to; i++) {
    closed = false;
    if (line[i] === "\\") i++;
    else if (line[i] === "|") {
      spans.push([start, i]);
      start = i + 1;
      closed = true;
    }
  }
  if (!closed) spans.push([start, Math.max(start, to)]);
  return spans;
}

/** Reads backslash pairs from the left, so `\\|` is not taken for `\|`. */
const shown = (source: string) =>
  source
    .trim()
    .replace(/\\([^])/g, (pair, next) => (next === "|" ? "|" : pair));

/** Typed text as it is written in a cell: one line, with its pipes escaped. */
export function cellSource(text: string): string {
  return text
    .replace(/[\r\n]+/g, " ")
    .trim()
    .replace(/\\[^]|\|/g, (part) => (part === "|" ? "\\|" : part));
}

/** What a cell shows after `text` was typed into it. */
export const cellShows = (text: string) => shown(cellSource(text));

const joinCells = (cells: string[]) =>
  // A backslash at the end would escape the pipe if there were no space.
  `| ${cells.map(cellSource).join(" | ")} |`;

/**
 * Finds the rows of the table that is rolled. Null when they cannot be tied
 * to lines of the page exactly, or when a host that reads no tables could see
 * a heading among them. Such a table can only be edited as text.
 */
export function readRows(body: string): TableSource | null {
  // The parser takes a lone CR for a line ending and the host does not.
  if (/\r(?!\n)/.test(body)) return null;
  const text = body.replace(/\r\n/g, "\n");
  const tokens = markdownParser.lexer(text);
  if (tokens.map((token) => token.raw).join("") !== text) return null;
  const at = tokens.findIndex((token) => token.type === "table");
  const token = tokens[at];
  if (token?.type !== "table") return null;
  const start = tokens.slice(0, at).reduce((n, t) => n + t.raw.length, 0);
  const raw = token.raw.replace(/\n+$/, "");
  if (start && text[start - 1] !== "\n") return null;

  // The host reads without tables. To it these lines must be plain text.
  let offset = 0;
  const plain = markdownParser.lexer(text, { gfm: false }).some((block) => {
    const from = offset;
    offset += block.raw.length;
    return (
      block.type === "paragraph" &&
      from <= start &&
      start + raw.trimEnd().length <= from + block.raw.trimEnd().length
    );
  });
  if (!plain) return null;

  const parts = body.split(/(\r\n|\n)/);
  const lines = parts.filter((_, i) => i % 2 === 0);
  const ends = parts.filter((_, i) => i % 2 === 1);
  const first = text.slice(0, start).split("\n").length + 1;
  const rowLines = raw.split("\n").slice(2);
  if (rowLines.length !== token.rows.length) return null;

  const columns = token.header.length;
  const rows = rowLines.map((line): SourceRow => {
    const cells = cellSpans(line).map(([a, b]) => shown(line.slice(a, b)));
    return { line, cells, tooLong: cells.length > columns };
  });
  const exact = rows.every(
    ({ line, cells }, r) =>
      line === lines[first + r] &&
      cells.length === countCells(line) &&
      token.rows[r]!.every(
        (cell: { text: string }, c: number) => cell.text === (cells[c] ?? ""),
      ),
  );
  if (!exact) return null;
  const headers = token.header.map((cell: { text: string }) => cell.text);
  return { headers, method: methodOf(headers[0]!), rows, lines, ends, first };
}

const pageText = (lines: string[], ends: string[]) =>
  lines.map((line, i) => line + (ends[i] ?? "")).join("");

/** The text under player headings, with the table's own lines left out. */
function publicText({ lines, first, rows }: TableSource): string {
  const text = lines.join("\n");
  const from = lines.slice(0, first).join("\n").length;
  const to = lines.slice(0, first + rows.length).join("\n").length;
  return JSON.stringify([
    playerSectionStatus(text),
    publicParts(text).map(([a, b]) => [
      a <= from,
      b > from,
      text.slice(a, Math.min(b, from)),
      text.slice(Math.max(a, to), b),
    ]),
  ]);
}

/**
 * Writes the page with these row lines, then reads it back. The rows must
 * come out as intended and what players receive must not have changed.
 */
function withRows(source: TableSource, next: SourceRow[]): string | null {
  const { lines, ends, first, rows } = source;
  // Endings belong to places, not rows: a row moved to the end of a file
  // without a final line ending does not add one.
  const added = next.length - rows.length;
  const after = first + rows.length;
  const eol = ends[first - 1] ?? ends[0] ?? "\n";
  const nextEnds =
    added > 0
      ? [
          ...ends.slice(0, after - 1),
          ...Array<string>(added).fill(eol),
          ...ends.slice(after - 1),
        ]
      : [...ends.slice(0, after - 1 + added), ...ends.slice(after - 1)];
  const body = pageText(
    [
      ...lines.slice(0, first),
      ...next.map((row) => row.line),
      ...lines.slice(after),
    ],
    nextEnds,
  );
  const result = readRows(body);
  if (
    !result ||
    result.first !== first ||
    JSON.stringify(result.rows) !== JSON.stringify(next) ||
    publicText(result) !== publicText(source)
  )
    return null;
  return body;
}

/** Replaces one cell, keeping the spacing around it and every other cell. */
function writeCell(
  source: TableSource,
  row: SourceRow,
  column: number,
  text: string,
): SourceRow[] {
  const cells = [...row.cells];
  while (cells.length < Math.min(column + 1, source.headers.length))
    cells.push("");
  cells[column] = cellShows(text);
  const whole = { line: joinCells(cells), cells, tooLong: row.tooLong };
  const span = cellSpans(row.line)[column];
  if (!span) return [whole];
  const old = row.line.slice(...span);
  const value = cellSource(text);
  const lead = old.trim() ? /^\s*/.exec(old)![0] : " ";
  const trail = old.trim() ? /\s*$/.exec(old)![0] : " ";
  const line =
    row.line.slice(0, span[0]) + lead + value + trail + row.line.slice(span[1]);
  // Outer pipes come in when the line does not read back without them.
  return [{ line, cells, tooLong: row.tooLong }, whole];
}

export function setCell(
  body: string,
  row: number,
  column: number,
  text: string,
): string | null {
  const source = readRows(body);
  const old = source?.rows[row];
  if (!source || !old) return null;
  if (old.cells[column] === cellShows(text)) return body;
  for (const changed of writeCell(source, old, column, text)) {
    const next = withRows(
      source,
      source.rows.map((r, i) => (i === row ? changed : r)),
    );
    if (next !== null) return next;
  }
  return null;
}

/** Adds an empty row at the end. A weight starts at 1, so it can come up. */
export function addRow(body: string): string | null {
  const source = readRows(body);
  if (!source) return null;
  const cells = source.headers.map((_, i) =>
    i === 0 && source.method.kind === "weight" ? "1" : "",
  );
  return withRows(source, [
    ...source.rows,
    { line: joinCells(cells), cells, tooLong: false },
  ]);
}

export function removeRow(body: string, row: number): string | null {
  const source = readRows(body);
  if (!source?.rows[row]) return null;
  return withRows(
    source,
    source.rows.filter((_, i) => i !== row),
  );
}

export function moveRow(body: string, from: number, to: number): string | null {
  const source = readRows(body);
  if (!source?.rows[from] || !source.rows[to]) return null;
  const rows = [...source.rows];
  rows.splice(to, 0, ...rows.splice(from, 1));
  return withRows(source, rows);
}

/** Why ranges cannot be shared out, or null when they can. */
export function fillProblem(rows: number, dice: Dice): string | null {
  const totals = dice.max - dice.min + 1;
  return rows > totals
    ? `${dice.text} has ${totals} totals, too few for ${rows} rows.`
    : null;
}

/** Shares the totals out in order. Earlier rows take what is left over. */
export function evenRanges(rows: number, dice: Dice): string[] {
  const totals = dice.max - dice.min + 1;
  let next = dice.min;
  return Array.from({ length: rows }, (_, i) => {
    const from = next;
    next += Math.floor(totals / rows) + (i < totals % rows ? 1 : 0);
    return next - 1 === from ? String(from) : `${from}-${next - 1}`;
  });
}

export function fillRanges(body: string): string | null {
  const source = readRows(body);
  if (source?.method.kind !== "dice" || !source.rows.length) return null;
  const { dice } = source.method;
  if (fillProblem(source.rows.length, dice)) return null;
  const ranges = evenRanges(source.rows.length, dice);
  const options = source.rows.map((row, i) =>
    row.cells[0] === ranges[i] ? [row] : writeCell(source, row, 0, ranges[i]!),
  );
  return (
    withRows(
      source,
      options.map((o) => o[0]!),
    ) ??
    withRows(
      source,
      options.map((o) => o.at(-1)!),
    )
  );
}
