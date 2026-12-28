/**
 * A random table is an ordinary page whose first top-level Markdown table is
 * the thing to roll. Everything here is pure: it reads the body, lists what is
 * wrong with it and picks a row. Nothing is ever rewritten to fix a table.
 *
 * The first header says how a row is chosen: dice (`d6`, `2d6+1`), `Weight`,
 * or anything else for equally likely rows.
 */
import ReactMarkdown from "react-markdown";

import { markdownParser } from "@/features/bible/markdown-source";
import {
  diceProblem,
  parseDice,
  randomInt,
  rollFormula,
  type Dice,
  type RandomSource,
} from "@/lib/dice.js";
import { elementIdFromHref } from "@/lib/types";

type Token = ReturnType<typeof markdownParser.lexer>[number];
type TableToken = Extract<Token, { type: "table" }> & {
  header: Cell[];
  rows: Cell[][];
};
interface Cell {
  text: string;
  tokens: Token[];
}

export interface TableRow {
  /** Counted from 1 below the header, as the GM sees them. */
  number: number;
  /** Every cell as plain text, for showing the table. */
  cells: string[];
  /** Parsed result cells, in header order. */
  results: { header: string; tokens: Token[] }[];
  /** Totals this row covers, for dice. */
  from: number;
  to: number;
  /** Share of the rolls, when not using dice. */
  weight: number;
  /** False when the row is listed as a problem and never comes up. */
  usable: boolean;
}

export type RollMethod =
  { kind: "dice"; dice: Dice } | { kind: "weight" } | { kind: "equal" };

export interface RandomTable {
  method: RollMethod;
  headers: string[];
  rows: TableRow[];
  problems: string[];
  /** Whether at least one row can come up. */
  ready: boolean;
}

export interface DiceRoll {
  formula: string;
  rolls: number[];
  modifier: number;
  total: number;
}

export interface ResultCell {
  header: string;
  /** Inline Markdown with its dice already rolled. */
  markdown: string;
  text: string;
}

export interface RowResult {
  cells: ResultCell[];
  dice: DiceRoll[];
  /** Links to other pages in reading order, repeats included. */
  links: { id: string; label: string }[];
}

export const NO_TABLE =
  "There is no table on this page yet. Start the page with a Markdown table.";

const MAX_WEIGHT = 1000;

/**
 * Counts the cells in a row as written. The Markdown parser pads short rows
 * and drops extra cells, which would hide lost text.
 */
export function countCells(line: string): number {
  const row = line.trim();
  let cells = 1;
  let last = -1;
  for (let i = row.startsWith("|") ? 1 : 0; i < row.length; i++) {
    if (row[i] === "\\") i++;
    else if (row[i] === "|") {
      cells++;
      last = i;
    }
  }
  return last === row.length - 1 && last > 0 ? cells - 1 : cells;
}

function childrenOf(token: Token): Token[] {
  return ("tokens" in token && token.tokens) || [];
}

/** Inline tokens as a reader sees them, with links reduced to labels. */
export function plainText(tokens: Token[]): string {
  return tokens
    .map((token) => {
      if (isLineBreak(token)) return " ";
      if (token.type === "html") return token.raw;
      if (token.type === "image") return token.text || "picture";
      const children = childrenOf(token);
      if (children.length) return plainText(children);
      const text = "text" in token ? String(token.text) : token.raw;
      return token.type === "text" ? decodeEntities(text) : text;
    })
    .join("");
}

function isLineBreak(token: Token): boolean {
  return (
    token.type === "br" ||
    (token.type === "html" && /^<\/?br\b[^>]*>$/i.test(token.raw.trim()))
  );
}

/** A tag as code: shown as written, with nothing in it able to act. */
function inertTag(raw: string): string {
  const longest = Math.max(
    0,
    ...(raw.match(/`+/g) ?? []).map((run) => run.length),
  );
  const fence = "`".repeat(longest + 1);
  return fence + raw + fence;
}

const entities = new Map<string, string>();

/** Decodes `&amp;` and the like with the parser that renders results. */
function decodeEntities(text: string): string {
  return text.replace(/&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/gi, (entity) => {
    let decoded = entities.get(entity);
    if (decoded === undefined) {
      const { props } = ReactMarkdown({ children: entity }) as {
        props: { children?: { props?: { children?: unknown } } };
      };
      const content = props.children?.props?.children;
      decoded = typeof content === "string" ? content : entity;
      entities.set(entity, decoded);
    }
    return decoded;
  });
}

/** Whether anything would be seen, zero-width characters aside. */
function isVisible(tokens: Token[]): boolean {
  return /[^\s\u200b-\u200d\u2060]/.test(plainText(tokens));
}

function cellText(cell: Cell): string {
  return plainText(cell.tokens).trim();
}

/** `4`, `4-5` or `4–5`. On a d100, `00` is 100. */
function parseRange(text: string, dice: Dice): [number, number] | null {
  const match = /^(-?\d{1,6})(?:\s*[-–—]\s*(-?\d{1,6}))?$/.exec(text);
  if (!match) return null;
  const percentile =
    dice.count === 1 && dice.sides === 100 && dice.modifier === 0;
  const value = (digits: string) =>
    percentile && digits === "00" ? 100 : Number(digits);
  const from = value(match[1]!);
  const to = value(match[2] ?? match[1]!);
  return from <= to ? [from, to] : null;
}

function rangeText([from, to]: [number, number]): string {
  return from === to ? String(from) : `${from}–${to}`;
}

export function methodOf(header: string): RollMethod {
  const dice = parseDice(header);
  if (dice) return { kind: "dice", dice };
  return { kind: /^weight$/i.test(header) ? "weight" : "equal" };
}

/** Totals no row covers, and rows that share totals with an earlier row. */
function checkCoverage(rows: TableRow[], dice: Dice, problems: string[]) {
  const taken: { row: number; range: [number, number] }[] = [];
  for (const row of rows) {
    if (!row.usable) continue;
    if (row.from < dice.min || row.to > dice.max)
      problems.push(
        `Row ${row.number}: ${rangeText([row.from, row.to])} goes outside ${dice.text}, which rolls ${rangeText([dice.min, dice.max])}.`,
      );
    const from = Math.max(row.from, dice.min);
    const to = Math.min(row.to, dice.max);
    if (from > to) continue;
    for (const other of taken) {
      const shared: [number, number] = [
        Math.max(from, other.range[0]),
        Math.min(to, other.range[1]),
      ];
      if (shared[0] <= shared[1]) {
        problems.push(
          `Row ${row.number} overlaps row ${other.row} on ${rangeText(shared)}. Row ${other.row} is used.`,
        );
        break;
      }
    }
    taken.push({ row: row.number, range: [from, to] });
  }
  if (!taken.length) return;
  const gaps: string[] = [];
  let next = dice.min;
  for (const { range } of taken.sort((a, b) => a.range[0] - b.range[0])) {
    if (range[0] > next) gaps.push(rangeText([next, range[0] - 1]));
    next = Math.max(next, range[1] + 1);
  }
  if (next <= dice.max) gaps.push(rangeText([next, dice.max]));
  if (gaps.length) problems.push(`No row covers ${gaps.join(", ")}.`);
}

export function parseRandomTable(body: string): RandomTable {
  // Only the page's own blocks: tables in quotes and lists sit deeper.
  const tables = markdownParser
    .lexer(body)
    .filter((token): token is TableToken => token.type === "table");
  const token = tables[0];
  if (!token)
    return {
      method: { kind: "equal" },
      headers: [],
      rows: [],
      problems: [NO_TABLE],
      ready: false,
    };

  const headers = token.header.map(cellText);
  const method = methodOf(headers[0]!);
  const problems: string[] = [];
  const stop = (problem: string): RandomTable => ({
    method,
    headers,
    rows: [],
    problems: [problem, ...problems],
    ready: false,
  });
  if (tables.length > 1)
    problems.push("Only the first table on this page is rolled.");
  // Without this, a d66 table would quietly become one of equal chances.
  const unsupported = diceProblem(headers[0]!);
  if (unsupported) return stop(unsupported);
  const firstResult = method.kind === "equal" ? 0 : 1;
  if (headers.length === firstResult)
    return stop(
      `The table only has a ${headers[0]} column. Add a second column with the results.`,
    );

  const lines = token.raw.split("\n").slice(2);
  const empty: number[] = [];
  const rows = token.rows.map((cells, index): TableRow => {
    const number = index + 1;
    const row: TableRow = {
      number,
      cells: cells.map(cellText),
      results: cells
        .slice(firstResult)
        .map((cell, i) => ({
          header: headers[i + firstResult]!,
          tokens: cell.tokens,
        }))
        .filter(({ tokens }) => isVisible(tokens)),
      from: 0,
      to: 0,
      weight: 1,
      usable: false,
    };
    const count = countCells(lines[index] ?? "");
    if (count !== headers.length) {
      problems.push(
        `Row ${number} has ${count} ${count === 1 ? "cell" : "cells"} instead of ${headers.length}.` +
          (count > headers.length
            ? " Write \\| for a line inside a cell."
            : ""),
      );
      return row;
    }
    const key = row.cells[0]!;
    if (method.kind === "dice") {
      const range = parseRange(key, method.dice);
      if (!range) {
        problems.push(
          `Row ${number}: ${key ? `“${key}” is not a` : "there is no"} number or range, such as 4 or 4-5.`,
        );
        return row;
      }
      [row.from, row.to] = range;
    } else if (method.kind === "weight") {
      if (!/^\d{1,6}$/.test(key) || Number(key) > MAX_WEIGHT) {
        problems.push(
          `Row ${number}: ${key ? `“${key}” is not a` : "there is no"} weight. Use a whole number from 0 to 1,000.`,
        );
        return row;
      }
      row.weight = Number(key);
    }
    if (!row.results.length) {
      empty.push(number);
      return row;
    }
    markdownParser.walkTokens(
      row.results.flatMap(({ tokens }) => tokens),
      (inline) => {
        const problem =
          inline.type === "codespan" ? diceProblem(inline.text) : null;
        if (problem) problems.push(`Row ${number}: ${problem}`);
      },
    );
    row.usable = true;
    return row;
  });

  if (empty.length)
    problems.push(
      `${empty.length > 1 ? "Rows" : "Row"} ${empty.join(", ")} ${empty.length > 1 ? "have" : "has"} no result.`,
    );
  if (method.kind === "dice") checkCoverage(rows, method.dice, problems);
  const ready = rows.some(
    (row) =>
      row.usable &&
      (method.kind === "dice"
        ? row.from <= method.dice.max && row.to >= method.dice.min
        : row.weight > 0),
  );
  if (!ready) problems.unshift("No row in this table can come up.");
  return { method, headers, rows, problems, ready };
}

/** Rolls for a row. With dice, `row` is null when no row covers the total. */
export function pickRow(
  table: RandomTable,
  random?: RandomSource,
): { total: number | null; row: TableRow | null } {
  const rows = table.rows.filter((row) => row.usable);
  if (table.method.kind === "dice") {
    const { total } = rollFormula(table.method.dice, random);
    const row = rows.find(({ from, to }) => from <= total && total <= to);
    return { total, row: row ?? null };
  }
  let left = randomInt(
    rows.reduce((sum, row) => sum + row.weight, 0),
    random,
  );
  const row = rows.find(({ weight }) => (left -= weight) < 0);
  return { total: null, row: row ?? null };
}

/** Rolls the dice written in a row's results and collects its page links. */
export function resolveRow(row: TableRow, random?: RandomSource): RowResult {
  const dice: DiceRoll[] = [];
  const links: RowResult["links"] = [];

  const write = (tokens: Token[]): { markdown: string; text: string } => {
    const parts = tokens.map((token) => {
      if (token.type === "codespan") {
        const formula = parseDice(token.text);
        if (formula) {
          const { rolls, total } = rollFormula(formula, random);
          dice.push({
            formula: formula.text,
            rolls,
            modifier: formula.modifier,
            total,
          });
          return { markdown: String(total), text: String(total) };
        }
      }
      if (isLineBreak(token)) return { markdown: " ", text: " " };
      if (token.type === "html")
        return { markdown: inertTag(token.raw), text: token.raw };
      const children = childrenOf(token);
      if (token.type === "image" || !children.length)
        return { markdown: token.raw, text: plainText([token]) };
      // Listed before its label is written, so links stay in reading order.
      const link =
        token.type === "link"
          ? { id: elementIdFromHref(token.href), label: "" }
          : null;
      if (link?.id) links.push(link as RowResult["links"][number]);
      const inner = write(children);
      if (link) link.label = inner.text;
      const source = children.map((child) => child.raw).join("");
      const at = token.raw.indexOf(source);
      // A reference link needs its definition, which stays on the page.
      const reference =
        token.type === "link" &&
        token.raw.startsWith("[") &&
        !token.raw.endsWith(")");
      const markdown = reference
        ? `[${inner.markdown}](<${token.href}>)`
        : at < 0
          ? token.raw
          : token.raw.slice(0, at) +
            inner.markdown +
            token.raw.slice(at + source.length);
      return { markdown, text: inner.text };
    });
    return {
      markdown: parts.map((part) => part.markdown).join(""),
      text: parts.map((part) => part.text).join(""),
    };
  };

  const cells = row.results.map(({ header, tokens }) => ({
    header,
    ...write(tokens),
  }));
  return { cells, dice, links };
}
