/**
 * An improvised NPC: a name, a want and a quirk, and the page they become.
 * No React or storage.
 */
import { Lexer } from "marked";

import { withPageLink } from "@/features/bible/page-link";
import {
  opensPlayerSection,
  playerSectionStatus,
} from "@/features/player/player-model";
import { bySessionNumber } from "@/features/sessions/session-model";
import type { ReadPage } from "@/features/tables/roll-table";
import type { RulesId } from "@/features/templates/rulesets";
import { templateFor } from "@/features/templates/templates";
import type { RandomSource } from "@/lib/dice.js";
import {
  RANDOM_TABLE_KIND,
  elementHref,
  elementIdFromHref,
  type CampaignMeta,
  type ElementSummary,
} from "@/lib/types";

import { STARTER_NPC } from "./starter-tables";
import {
  escapeLine,
  plainLine,
  rollChoice,
  rollLine,
  tidyLine,
} from "./table-choice";

export const NPC_LINES = ["name", "want", "quirk"] as const;
export type NpcLine = (typeof NPC_LINES)[number];

export const LINE_LABELS: Record<NpcLine, string> = {
  name: "Name",
  want: "Want",
  quirk: "Quirk",
};

/** The table chosen for each line. Null means the starter list. */
export type NpcTables = Record<NpcLine, string | null>;

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** Reads `improvise.npc` from campaign.json. Anything odd is no choice. */
export function readNpcTables(campaign: CampaignMeta | null): NpcTables {
  const saved = asRecord(asRecord(campaign?.improvise).npc);
  const id = (line: NpcLine) =>
    typeof saved[line] === "string" &&
    elementIdFromHref(elementHref(saved[line]))
      ? saved[line]
      : null;
  return { name: id("name"), want: id("want"), quirk: id("quirk") };
}

/** The new `improvise` setting. Keys this version does not know survive. */
export function withNpcTables(
  campaign: CampaignMeta | null,
  change: Partial<NpcTables>,
): Record<string, unknown> | null {
  const improvise = { ...asRecord(campaign?.improvise) };
  const npc = { ...asRecord(improvise.npc) };
  for (const line of NPC_LINES) {
    if (change[line]) npc[line] = change[line];
    else if (change[line] === null) delete npc[line];
  }
  if (Object.keys(npc).length) improvise.npc = npc;
  else delete improvise.npc;
  return Object.keys(improvise).length ? improvise : null;
}

export interface RolledLine {
  /** Plain text for the name, inline Markdown for the others. */
  text: string;
  note?: string;
}

export async function rollNpcLine(
  line: NpcLine,
  chosen: string | null,
  read: ReadPage,
  random?: RandomSource,
): Promise<RolledLine> {
  const { roll, note } = await rollChoice(
    chosen,
    STARTER_NPC[line],
    read,
    random,
  );
  // First and family names from two columns or tables make one name.
  const { markdown, problems } = rollLine(roll, line === "name" ? " " : ", ");
  const notes = [note, ...problems].filter(Boolean).join(" ");
  return {
    text: line === "name" ? plainLine(markdown) : markdown,
    ...(notes ? { note: notes } : {}),
  };
}

export type NpcText = Record<NpcLine, string>;

/** The name as it is written to disk: plain text on one line. */
export function npcName(text: NpcText): string {
  return text.name.replace(/\s+/g, " ").trim();
}

function glance(text: NpcText): string {
  return (["want", "quirk"] as const)
    .map((line) => [LINE_LABELS[line], tidyLine(text[line])])
    .filter(([, value]) => value)
    .map(([label, value]) => `- **${label}:** ${value}\n`)
    .join("");
}

/** The whole NPC as Markdown, for pasting into a page by hand. */
export function npcCopy(text: NpcText): string {
  return `**${tidyLine(npcName(text))}**\n\n${glance(text)}`;
}

/** An ordinary private NPC. Nothing on it says that it was improvised. */
export function npcPage(text: NpcText, rules: RulesId) {
  const template = templateFor(rules, "character");
  const lines = glance(text);
  return {
    kind: "character",
    name: npcName(text),
    body: (lines ? `## At a glance\n\n${lines}\n` : "") + template.body,
    extra: { ...template.extra, role: "npc" },
  };
}

/** A starter list as an editable page, with the usual private sections. */
export function starterPage(line: NpcLine, rules: RulesId) {
  const { name, table } = STARTER_NPC[line];
  const { body } = templateFor(rules, RANDOM_TABLE_KIND);
  return {
    kind: RANDOM_TABLE_KIND,
    name,
    body: `${table}\n${body.slice(body.indexOf("## Notes"))}`,
  };
}

/** The session on screen, or else the latest one, unless the GM picks. */
export function sessionInPlay(
  elements: ElementSummary[],
  open: (string | null)[],
): ElementSummary | undefined {
  const sessions = elements
    .filter((e) => e.type === "session")
    .sort(bySessionNumber);
  for (const id of open) {
    const found = sessions.find((e) => e.id === id);
    if (found) return found;
  }
  return (
    sessions.filter((e) => typeof e.number === "number").at(-1) ??
    sessions.at(-1)
  );
}

/**
 * A session's text with a link to a page at the end of its Notes, or at the
 * end of the GM's own part when it has none. The link never lands in the
 * part written for players.
 */
export function linkFromSession(
  body: string,
  page: { id: string; name: string },
): string {
  if (body.includes(elementHref(page.id))) return body;
  if (playerSectionStatus(body) === "check")
    throw new Error(
      "The headings on that session are unclear. Check them in Preview, then add the link by hand.",
    );
  const text = body.replace(/\r\n/g, "\n");
  let offset = 0;
  let publicLevel = 0;
  let inNotes = false;
  let end: number | undefined;
  for (const token of Lexer.lex(text, { gfm: false })) {
    if (token.type === "heading") {
      if (inNotes) {
        end = offset;
        break;
      }
      if (token.depth <= publicLevel) publicLevel = 0;
      if (opensPlayerSection(token)) publicLevel = token.depth;
      inNotes = !publicLevel && /^notes$/i.test(token.text.trim());
    }
    offset += token.raw.length;
  }
  if (inNotes) end ??= text.length;
  const link = `[${escapeLine(page.name)}](${elementHref(page.id)})`;
  return withPageLink(text, link, end);
}
