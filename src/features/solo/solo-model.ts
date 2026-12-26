/**
 * What the Oracle rolls and the Markdown each result becomes. No React,
 * store or disk. The odds live only in the tables.
 */
import { Lexer, walkTokens } from "marked";

import {
  escapeLine,
  rollChoice,
  rollLine,
} from "@/features/improvise/table-choice";
import {
  gapText,
  rollTable,
  type ReadPage,
  type TableRoll,
} from "@/features/tables/roll-table";
import { parseRandomTable } from "@/features/tables/table-model";
import type { RulesId } from "@/features/templates/rulesets";
import { templateFor } from "@/features/templates/templates";
import type { RandomSource } from "@/lib/dice.js";
import { RANDOM_TABLE_KIND, elementHref } from "@/lib/types";

import {
  PROMPTS,
  type Likelihood,
  type Oracle,
  type OracleTables,
} from "./solo-setting";
import { STARTER_ORACLES } from "./starter-oracles";

export const ORACLE_LABELS: Record<Oracle, string> = {
  unlikely: "Unlikely",
  even: "Even",
  likely: "Likely",
  actions: "Actions",
  themes: "Themes",
};

/** What was asked, kept so that it can be rolled again. */
export type Source =
  | { kind: "ask"; question: string; likelihood: Likelihood }
  | { kind: "prompt" }
  | { kind: "table"; id: string };

export interface Answer {
  /** What was asked, as plain text. */
  title: string;
  /** The result as one line of inline Markdown. */
  text: string;
  /** What the dice showed: `d20: 10`, or `row 3` for a table without dice. */
  came: string;
  /** Why a chosen table or a linked one was not used. */
  note?: string;
  /** The block that Add to entry writes. */
  block: string;
}

/**
 * Typed text as it reads, on one line. A word joiner, which nobody sees,
 * keeps a typed address from turning itself into a link.
 */
function literal(text: string): string {
  return escapeLine(text.replace(/\s+/g, " ").trim()).replace(
    /(?<=\b(?:https?|ftp):)(?=\/\/)|(?<=\bwww)(?=\.)|(?<=\S)(?=@\S)/gi,
    "\u2060",
  );
}

const quote = (...lines: string[]) =>
  lines.map((line) => `> ${line}`).join("\n>\n");

/** Bold, unless marks of the result's own would clash with it. */
function strong(text: string): string {
  let marked = false;
  walkTokens(Lexer.lexInline(text), (token) => {
    if (/^(?:strong|em|del|codespan)$/.test(token.type)) marked = true;
  });
  // The label keeps a result such as "1. Run" from starting a list.
  return marked ? `Result: ${text}` : `**${text}**`;
}

function cameUp(roll: TableRoll, body: string): string {
  const { method } = parseRandomTable(body);
  return method.kind === "dice"
    ? `${method.dice.text}: ${roll.came}`
    : roll.came;
}

const joined = (notes: (string | undefined)[]) => {
  const note = [...new Set(notes.filter(Boolean))].join(" ");
  return note ? { note } : {};
};

async function consult(
  oracle: Oracle,
  tables: OracleTables,
  read: ReadPage,
  random?: RandomSource,
) {
  const starter = STARTER_ORACLES[oracle];
  const chosen = tables[oracle];
  let body = "";
  const { roll, note } = await rollChoice(
    chosen,
    starter,
    async (id) => {
      const page = await read(id);
      if (id === chosen) body = page.body;
      return page;
    },
    random,
  );
  const { markdown, problems } = rollLine(roll);
  return {
    text: markdown,
    came: cameUp(roll, note || !chosen ? starter.table : body),
    notes: [note && `${ORACLE_LABELS[oracle]}: ${note}`, ...problems],
  };
}

export async function ask(
  question: string,
  likelihood: Likelihood,
  tables: OracleTables,
  read: ReadPage,
  random?: RandomSource,
): Promise<Answer> {
  const { text, came, notes } = await consult(likelihood, tables, read, random);
  const label = ORACLE_LABELS[likelihood];
  const asked = literal(question);
  return {
    title: [question.replace(/\s+/g, " ").trim(), label]
      .filter(Boolean)
      .join(" · "),
    text,
    came,
    ...joined(notes),
    block: quote(
      asked ? `**${asked}** ${label}` : label,
      `${strong(text)} (${came})`,
    ),
  };
}

export async function prompt(
  tables: OracleTables,
  read: ReadPage,
  random?: RandomSource,
): Promise<Answer> {
  const rolled = [];
  for (const oracle of PROMPTS)
    rolled.push(await consult(oracle, tables, read, random));
  const text = rolled.map((r) => r.text).join(" · ");
  const came = rolled.map((r) => r.came).join(", ");
  return {
    title: "Prompt",
    text,
    came,
    ...joined(rolled.flatMap((r) => r.notes)),
    block: quote("Prompt", `${strong(text)} (${came})`),
  };
}

/** Rolls one of the campaign's own tables. Rejects when it gives nothing. */
export async function rollPage(
  id: string,
  read: ReadPage,
  random?: RandomSource,
): Promise<Answer> {
  const page = await read(id).catch(() => {
    throw new Error("That table is missing or could not be read.");
  });
  if (page.type !== RANDOM_TABLE_KIND)
    throw new Error(`“${page.name}” is no longer a random table.`);
  if (!parseRandomTable(page.body).ready)
    throw new Error(`“${page.name}” has no row to roll.`);
  const roll = await rollTable(page, read, random);
  if (roll.row === null) throw new Error(`“${page.name}”: ${gapText(roll)}`);
  const { markdown, problems } = rollLine(roll);
  const came = cameUp(roll, page.body);
  return {
    title: page.name,
    text: markdown,
    came,
    ...joined(problems),
    block: quote(`**${literal(page.name)}** (${came}): ${markdown}`),
  };
}

/** A paragraph that links to a page, such as an NPC the player just kept. */
export function linkBlock(page: { id: string; name: string }): string {
  const label = escapeLine(page.name.replace(/\s+/g, " ").trim());
  return `[${label}](${elementHref(page.id)})`;
}

/** A starter table as an editable page, with the usual private sections. */
export function oraclePage(oracle: Oracle, rules: RulesId) {
  const { name, table } = STARTER_ORACLES[oracle];
  const { body } = templateFor(rules, RANDOM_TABLE_KIND);
  return {
    kind: RANDOM_TABLE_KIND,
    name,
    body: `${table}\n${body.slice(body.indexOf("## Notes"))}`,
  };
}
