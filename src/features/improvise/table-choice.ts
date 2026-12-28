/**
 * Rolls on the table a GM chose for something, or on the app's starter list
 * when there is no choice or it cannot be used, and turns the roll into one
 * line of text. Not tied to NPCs. No React, store or disk.
 */
import { Lexer, type Token } from "marked";

import {
  gapText,
  rollTable,
  type NextRoll,
  type ReadPage,
  type TableRoll,
} from "@/features/tables/roll-table";
import { parseRandomTable, plainText } from "@/features/tables/table-model";
import type { RandomSource } from "@/lib/dice.js";
import { RANDOM_TABLE_KIND, elementHref, elementIdFromHref } from "@/lib/types";

import type { StarterTable } from "./starter-tables";

export interface ChoiceRoll {
  roll: TableRoll;
  /** Why the chosen table was not used. The choice itself is left alone. */
  note?: string;
}

export async function rollChoice(
  chosen: string | null,
  starter: StarterTable,
  read: ReadPage,
  random?: RandomSource,
): Promise<ChoiceRoll> {
  let problem: string | undefined;
  if (chosen) {
    const page = await read(chosen).catch(() => null);
    if (!page) problem = "The chosen table is missing or could not be read.";
    else if (page.type !== RANDOM_TABLE_KIND)
      problem = `“${page.name}” is no longer a random table.`;
    else if (!parseRandomTable(page.body).ready)
      problem = `“${page.name}” has no row to roll.`;
    else {
      const roll = await rollTable(page, read, random);
      if (roll.row !== null) return { roll };
      problem = `“${page.name}”: ${gapText(roll)}`;
    }
  }
  const roll = await rollTable(
    {
      id: "",
      type: RANDOM_TABLE_KIND,
      name: starter.name,
      body: starter.table,
    },
    read,
    random,
  );
  return problem
    ? { roll, note: `${problem} Used the starter list.` }
    : { roll };
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** Plain text as Markdown, with only the escapes the rich editor keeps. */
export const escapeLine = (text: string) =>
  text
    .replace(/[\\`*_[\]~]/g, "\\$&")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

/** Page links and plain web links survive. Anything odder becomes its label. */
const keepsHref = (href: string) =>
  elementIdFromHref(href) !== null || /^https?:\/\/[^\s\\()<>]+$/i.test(href);

type ReplaceLink = (id: string, label: string) => string | null;

function write(tokens: Token[], replace?: ReplaceLink): string {
  return tokens
    .map((token) => {
      const inner = () =>
        write(("tokens" in token && token.tokens) || [], replace);
      switch (token.type) {
        case "strong":
          return `**${inner()}**`;
        case "em":
          return `*${inner()}*`;
        case "del":
          return `~~${inner()}~~`;
        case "codespan":
          return token.text.includes("`") ? escapeLine(token.text) : token.raw;
        case "br":
          return " ";
        case "link": {
          const id = elementIdFromHref(token.href);
          const label = plainText(token.tokens ?? []);
          if (!label.trim()) return "";
          return (
            (id && replace?.(id, label)) ??
            (keepsHref(token.href) ? `[${inner()}](${token.href})` : inner())
          );
        }
        default:
          return escapeLine(plainText([token]));
      }
    })
    .join("");
}

/**
 * One line of inline Markdown that the rich editor can hold, whatever was
 * typed or rolled: links and emphasis stay, HTML and pictures become text.
 */
export function tidyLine(markdown: string, replace?: ReplaceLink): string {
  return oneLine(write(Lexer.lexInline(oneLine(markdown)), replace));
}

/** What a reader sees: links reduced to their labels. */
export function plainLine(markdown: string): string {
  return oneLine(plainText(Lexer.lexInline(markdown)));
}

/**
 * A roll as one line of Markdown. Links to random tables give way to what
 * those tables rolled. A table that could not be rolled keeps its link, with
 * the reason in `problems`.
 */
export function rollLine(
  roll: TableRoll,
  separator = ", ",
): { markdown: string; problems: string[] } {
  const problems: string[] = [];
  const compose = (from: TableRoll): string => {
    // Listed in reading order, so links are matched up as they are met.
    const waiting = [...from.next];
    const replace: ReplaceLink = (id, label) => {
      const next = waiting[0];
      if (!next || !matches(next, id, label)) return null;
      waiting.shift();
      if (!("roll" in next)) {
        problems.push(`${next.label}: ${next.stopped}`);
        return null;
      }
      if (next.roll.row === null) {
        problems.push(`${next.roll.name}: ${gapText(next.roll)}`);
        return null;
      }
      return compose(next.roll);
    };
    return from.cells
      .map((cell) => tidyLine(cell.markdown, replace))
      .filter(Boolean)
      .join(separator);
  };
  return { markdown: compose(roll), problems };
}

function matches(next: NextRoll, id: string, label: string): boolean {
  if ("roll" in next)
    return (
      elementHref(next.roll.id).toLowerCase() === elementHref(id).toLowerCase()
    );
  return oneLine(next.label) === oneLine(label);
}
