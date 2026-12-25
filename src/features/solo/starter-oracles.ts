/**
 * The tables behind the Oracle in a campaign that has none of its own.
 * Written for this project: plain answers with odds worked out here, and
 * everyday words, taken from no published oracle. They are random tables like
 * any other, so they pass through the same parser and can be copied into a
 * campaign as they are.
 */
import type { StarterTable } from "@/features/improvise/starter-tables";

import type { Oracle } from "./solo-setting";

function answers(name: string, ranges: string[]): StarterTable {
  const said = [
    "No, and…",
    "No",
    "No, but…",
    "Yes, but…",
    "Yes",
    "Yes, and…",
  ].map((answer, i) => `| ${ranges[i]!.padEnd(5)} | ${answer.padEnd(9)} |\n`);
  return {
    name,
    table: `| d20   | Answer    |\n| ----- | --------- |\n${said.join("")}`,
  };
}

function words(name: string, header: string, list: string): StarterTable {
  const lines = [header, "---", ...list.trim().split(/\s+/)];
  return { name, table: lines.map((cell) => `| ${cell} |\n`).join("") };
}

export const STARTER_ORACLES: Record<Oracle, StarterTable> = {
  // Some kind of yes: 40%, 50% and 60%.
  unlikely: answers("Unlikely oracle", [
    "1-2",
    "3-9",
    "10-12",
    "13-14",
    "15-18",
    "19-20",
  ]),
  even: answers("Even oracle", [
    "1-2",
    "3-7",
    "8-10",
    "11-13",
    "14-18",
    "19-20",
  ]),
  likely: answers("Likely oracle", [
    "1-2",
    "3-6",
    "7-8",
    "9-11",
    "12-18",
    "19-20",
  ]),
  actions: words(
    "Prompt actions",
    "Action",
    `Conceal Mend Borrow Chase Barter Unearth Warn Gather Delay Confess
     Guard Imitate Scatter Repay Climb Forgive Measure Interrupt Smuggle Teach
     Abandon Celebrate Doubt Rescue Trade Untangle Follow Provoke Bury Invite
     Refuse Sharpen Wait Replace Accuse Carry Wake Divide Remember Settle`,
  ),
  themes: words(
    "Prompt themes",
    "Theme",
    `Debt Weather Kinship Hunger Rumour Harvest Boundary Pride Shelter Rivalry
     Silence Craft Inheritance Illness Tradition Distance Luck Duty Fire Memory
     Envy Water Homecoming Secrecy Law Machinery Mourning Friendship Disguise Trade
     Youth Ruin Music Faith Boredom Tools Darkness Reputation Animals Time`,
  ),
};
