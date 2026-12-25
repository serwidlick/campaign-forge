/**
 * What a new element starts with, per ruleset and kind: a body skeleton of
 * headings and any structured fields (a character's `role`, a 5e sheet).
 * Every template ends with a "Players know" heading so a freshly shared
 * element reveals nothing until something is written there on purpose.
 */
import { DEFAULT_CHARACTER_ROLE } from "@/lib/types";

import { EMPTY_SHEET } from "./dnd5e-model";
import { EMPTY_STATBLOCK } from "./dnd5e-statblock";
import type { RulesId } from "./rulesets";

export interface ElementTemplate {
  body: string;
  extra: Record<string, unknown>;
}

const NONE: ElementTemplate = { body: "", extra: {} };

function body(...sections: string[]): string {
  return sections.map((s) => `## ${s}\n\n`).join("\n");
}

const PLAYERS = "Players know";

const GENERIC: Record<string, ElementTemplate> = {
  character: {
    body: body("Appearance", "Personality", "Backstory", "Notes", PLAYERS),
    extra: { role: DEFAULT_CHARACTER_ROLE },
  },
  creature: {
    body: body("Description", "Abilities", "Behaviour", "Lore", PLAYERS),
    extra: {},
  },
  location: {
    body: body("Overview", "Notable people", "Places within", "Hooks", PLAYERS),
    extra: {},
  },
  faction: {
    body: body(
      "Goals",
      "Leaders and members",
      "Resources",
      "Relationships",
      PLAYERS,
    ),
    extra: {},
  },
  item: {
    body: body("Description", "Properties", "History", PLAYERS),
    extra: {},
  },
  quest: {
    body: body(
      "Hook",
      "Objectives",
      "Complications",
      "Rewards",
      "Resolution",
      PLAYERS,
    ),
    extra: {},
  },
  lore: { body: body("Summary", "Details", PLAYERS), extra: {} },
  secret: { body: body("The truth", "Consequences", PLAYERS), extra: {} },
  event: { body: body("What happened", "Consequences", PLAYERS), extra: {} },
  session: { body: body("Recap", "Notes", "Loot and rewards"), extra: {} },
  arc: {
    body: body("Premise", "Stakes", "Key players", "How it could end"),
    extra: {},
  },
  "random-table": {
    body:
      "| d6  | Result |\n| --- | ------ |\n" +
      [1, 2, 3, 4, 5, 6].map((n) => `| ${n}   |        |\n`).join("") +
      "\n" +
      body("Notes", PLAYERS),
    extra: {},
  },
  encounter: {
    body: body("Setup", "Tactics", "Terrain and complications", "Aftermath"),
    extra: {},
  },
};

const DND5E: Record<string, ElementTemplate> = {
  ...GENERIC,
  character: {
    body: body("Appearance", "Personality", "Backstory", "Notes", PLAYERS),
    extra: { role: DEFAULT_CHARACTER_ROLE, sheet: EMPTY_SHEET },
  },
  creature: {
    body: body("Lore", "Tactics", PLAYERS),
    extra: { statblock: EMPTY_STATBLOCK },
  },
  item: {
    body:
      "## Description\n\n\n## Properties\n\nRarity: \nAttunement: no\n\n" +
      body("History", PLAYERS),
    extra: {},
  },
};

const BY_RULES: Record<RulesId, Record<string, ElementTemplate>> = {
  dnd5e: DND5E,
  generic: GENERIC,
};

export function templateFor(rules: RulesId, kind: string): ElementTemplate {
  return BY_RULES[rules][kind] ?? NONE;
}
