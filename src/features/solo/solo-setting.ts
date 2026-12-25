/**
 * The `solo` key in campaign.json. Kept apart from the rolling code because
 * the campaign store reads it while a campaign opens.
 */
import { elementHref, elementIdFromHref, type CampaignMeta } from "@/lib/types";

export const LIKELIHOODS = ["unlikely", "even", "likely"] as const;
export type Likelihood = (typeof LIKELIHOODS)[number];

/** In the order `solo.prompt` lists them. */
export const PROMPTS = ["actions", "themes"] as const;

export const ORACLES = [...LIKELIHOODS, ...PROMPTS] as const;
export type Oracle = (typeof ORACLES)[number];

/** The table chosen for each oracle. Null means the starter table. */
export type OracleTables = Record<Oracle, string | null>;

export interface SoloSetting {
  enabled: boolean;
  tables: OracleTables;
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const asList = (value: unknown): unknown[] =>
  Array.isArray(value) ? (value as unknown[]) : [];

const asId = (value: unknown) =>
  typeof value === "string" && elementIdFromHref(elementHref(value))
    ? value
    : null;

/** Anything but a plain `true` is off, and anything odd is no choice. */
export function readSolo(campaign: CampaignMeta | null): SoloSetting {
  const solo = asRecord(campaign?.solo);
  const oracles = asRecord(solo.oracles);
  const prompt = asList(solo.prompt);
  return {
    enabled: solo.enabled === true,
    tables: {
      unlikely: asId(oracles.unlikely),
      even: asId(oracles.even),
      likely: asId(oracles.likely),
      actions: asId(prompt[0]),
      themes: asId(prompt[1]),
    },
  };
}

/** The new `solo` setting. Keys this version does not know survive. */
export function withSolo(
  campaign: CampaignMeta | null,
  change: { enabled?: boolean; tables?: Partial<OracleTables> },
): Record<string, unknown> {
  const solo = { ...asRecord(campaign?.solo) };
  if (change.enabled !== undefined) solo.enabled = change.enabled;
  const { tables = {} } = change;

  const oracles = { ...asRecord(solo.oracles) };
  for (const key of LIKELIHOODS) {
    if (tables[key]) oracles[key] = tables[key];
    else if (tables[key] === null) delete oracles[key];
  }
  if (Object.keys(oracles).length) solo.oracles = oracles;
  else delete solo.oracles;

  // Each place in the list has a meaning, so an empty one is kept as null.
  const prompt = [...asList(solo.prompt)];
  PROMPTS.forEach((key, i) => {
    if (tables[key] !== undefined) prompt[i] = tables[key];
    prompt[i] ??= null;
  });
  if (prompt.some((id) => id !== null)) solo.prompt = prompt;
  else delete solo.prompt;
  return solo;
}
