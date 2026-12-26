/**
 * Rolls a table and every random table its result links to. The page reader
 * and the random source are arguments, so this has no store, disk or clock.
 */
import type { RandomSource } from "@/lib/dice.js";
import { RANDOM_TABLE_KIND } from "@/lib/types";

import {
  parseRandomTable,
  pickRow,
  resolveRow,
  type DiceRoll,
  type ResultCell,
} from "./table-model";

/** A table may lead back to itself, so one press has to end somewhere. */
export const MAX_LEVELS = 5;
export const MAX_ROLLS = 20;

export interface TablePage {
  id: string;
  type: string;
  name: string;
  body: string;
}

/** Reads a linked page. Rejects when it is missing or unreadable. */
export type ReadPage = (id: string) => Promise<TablePage>;

export interface TableRoll {
  id: string;
  name: string;
  /** What came up: the dice total, or `row 3` for tables without dice. */
  came: string;
  /** Row number, or null when no row covers the total. */
  row: number | null;
  cells: ResultCell[];
  dice: DiceRoll[];
  /** The random tables this row led to, in reading order. */
  next: NextRoll[];
}

export type NextRoll =
  | { label: string; roll: TableRoll }
  /** Why the linked table was not rolled. Its link stays in the result. */
  | { label: string; stopped: string };

export async function rollTable(
  page: TablePage,
  read: ReadPage,
  random?: RandomSource,
): Promise<TableRoll> {
  let rolls = 0;
  // One press sees one version of each page, however often it comes up.
  const pages = new Map([[page.id, Promise.resolve(page)]]);
  const readOnce = (id: string) => {
    let found = pages.get(id);
    if (!found) pages.set(id, (found = read(id)));
    return found;
  };

  async function follow(
    id: string,
    level: number,
  ): Promise<{ roll: TableRoll } | { stopped: string } | null> {
    let target: TablePage;
    try {
      target = await readOnce(id);
    } catch {
      return { stopped: "This page is missing or could not be read." };
    }
    if (target.type !== RANDOM_TABLE_KIND) return null;
    if (level > MAX_LEVELS)
      return { stopped: `Stopped after ${MAX_LEVELS} levels.` };
    if (rolls >= MAX_ROLLS)
      return { stopped: `Stopped after ${MAX_ROLLS} rolls.` };
    const roll = await rollPage(target, level);
    return roll ? { roll } : { stopped: "This table has no row to roll." };
  }

  async function rollPage(
    target: TablePage,
    level: number,
  ): Promise<TableRoll | null> {
    const table = parseRandomTable(target.body);
    if (!table.ready) return null;
    rolls++;
    const { total, row } = pickRow(table, random);
    const result: TableRoll = {
      id: target.id,
      name: target.name,
      came: total === null ? `row ${row?.number}` : String(total),
      row: row?.number ?? null,
      cells: [],
      dice: [],
      next: [],
    };
    if (!row) return result;
    const { cells, dice, links } = resolveRow(row, random);
    result.cells = cells;
    result.dice = dice;
    for (const { id, label } of links) {
      const next = await follow(id, level + 1);
      if (next) result.next.push({ label, ...next });
    }
    return result;
  }

  const roll = await rollPage(page, 1);
  if (!roll) throw new Error("This table has no row to roll.");
  return roll;
}

/** Said in place of a result when the total falls in a gap. */
export function gapText(roll: TableRoll): string {
  return `No row covers ${roll.came}.`;
}

/** `Dockside rumours 6 → Dockside encounters 2` */
export function chainText(roll: TableRoll): string {
  const here = `${roll.name} ${roll.came}`;
  const next = roll.next.flatMap((n) => ("roll" in n ? chainText(n.roll) : []));
  if (!next.length) return here;
  return `${here} → ${next.length > 1 ? `(${next.join(", ")})` : next[0]}`;
}

export function diceText({ formula, rolls, modifier, total }: DiceRoll) {
  const sum = rolls.join(" + ");
  const extra = modifier
    ? ` ${modifier < 0 ? "-" : "+"} ${Math.abs(modifier)}`
    : "";
  return rolls.length > 1 || modifier
    ? `${formula}: ${sum}${extra} = ${total}`
    : `${formula}: ${total}`;
}

/** The whole result on one line, for the list of earlier rolls. */
export function plainResult(roll: TableRoll): string {
  const here = roll.row
    ? roll.cells.map((cell) => cell.text.trim()).join(", ")
    : gapText(roll);
  return [
    here,
    ...roll.next.map((n) =>
      "roll" in n ? plainResult(n.roll) : `${n.label}: ${n.stopped}`,
    ),
  ].join(" → ");
}

const escapeText = (text: string) => text.replace(/[\\`*_[\]<>|~&]/g, "\\$&");

/** The result as a nested Markdown list, ready to paste into notes. */
export function copyText(roll: TableRoll): string {
  const lines: string[] = [];
  const write = (r: TableRoll, indent: string) => {
    const result = r.row
      ? r.cells
          .map(({ header, markdown }) =>
            r.cells.length > 1 && header
              ? `${escapeText(header)}: ${markdown}`
              : markdown,
          )
          .join("; ")
      : gapText(r);
    lines.push(`${indent}- **${escapeText(r.name)}** (${r.came}): ${result}`);
    for (const n of r.next) {
      if ("roll" in n) write(n.roll, `${indent}  `);
      else lines.push(`${indent}  - ${escapeText(n.label)}: ${n.stopped}`);
    }
  };
  write(roll, "");
  return lines.join("\n");
}
