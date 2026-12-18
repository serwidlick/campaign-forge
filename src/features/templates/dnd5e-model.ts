import { rowId } from "@/lib/row-id";
import { characterLevel, modifier, proficiencyBonus } from "@/lib/sheet-5e.js";
export {
  ABILITY_NAMES,
  modifier,
  proficiencyBonus,
  passivePerception,
  attackAbility,
  parseBonus,
  attackRoll,
  classSummary,
  sheetSummary,
} from "@/lib/sheet-5e.js";

/**
 * A D&D 5e character sheet, stored on a character element as `sheet`.
 * Derived numbers (modifiers, proficiency bonus, skill and save totals) are
 * computed here from the stored scores so the file stays small and honest.
 */

export const ABILITIES = ["str", "dex", "con", "int", "wis", "cha"] as const;
export type Ability = (typeof ABILITIES)[number];

export interface Skill {
  id: string;
  name: string;
  ability: Ability;
}

export const SKILLS: Skill[] = [
  { id: "acrobatics", name: "Acrobatics", ability: "dex" },
  { id: "animal-handling", name: "Animal Handling", ability: "wis" },
  { id: "arcana", name: "Arcana", ability: "int" },
  { id: "athletics", name: "Athletics", ability: "str" },
  { id: "deception", name: "Deception", ability: "cha" },
  { id: "history", name: "History", ability: "int" },
  { id: "insight", name: "Insight", ability: "wis" },
  { id: "intimidation", name: "Intimidation", ability: "cha" },
  { id: "investigation", name: "Investigation", ability: "int" },
  { id: "medicine", name: "Medicine", ability: "wis" },
  { id: "nature", name: "Nature", ability: "int" },
  { id: "perception", name: "Perception", ability: "wis" },
  { id: "performance", name: "Performance", ability: "cha" },
  { id: "persuasion", name: "Persuasion", ability: "cha" },
  { id: "religion", name: "Religion", ability: "int" },
  { id: "sleight-of-hand", name: "Sleight of Hand", ability: "dex" },
  { id: "stealth", name: "Stealth", ability: "dex" },
  { id: "survival", name: "Survival", ability: "wis" },
];

export const ALIGNMENTS = [
  "Lawful good",
  "Neutral good",
  "Chaotic good",
  "Lawful neutral",
  "True neutral",
  "Chaotic neutral",
  "Lawful evil",
  "Neutral evil",
  "Chaotic evil",
  "Unaligned",
];

/**
 * For legacy rows the typed bonus is an extra when a kind is present.
 * A written total always wins when bonusMode is explicit.
 */
export type AttackKind =
  "" | "melee" | "finesse" | "ranged" | "thrown" | "spell";

export const ATTACK_KINDS: { id: AttackKind; label: string }[] = [
  { id: "", label: "Typed bonus" },
  { id: "melee", label: "Melee (STR)" },
  { id: "finesse", label: "Finesse (DEX)" },
  { id: "ranged", label: "Ranged (DEX)" },
  { id: "thrown", label: "Thrown (STR)" },
  { id: "spell", label: "Spell attack" },
];

interface RowIdentity {
  id: string;
  /** Position in the reviewed raw list. Used only when adopting a legacy row. */
  _fromIndex?: number;
}

interface ActionLinks {
  spellId?: string;
  itemId?: string;
}

export interface Resource extends RowIdentity, SlotRow {
  name: string;
  recovery: "manual" | "short" | "long";
}

export interface Proficiencies {
  armor: string[];
  weapons: string[];
  tools: string[];
}

export interface Action extends RowIdentity, ActionLinks {
  name: string;
  resolution: "save" | "direct" | "info";
  saveAbility: Ability | "";
  /** With no override, use the sheet's spell save DC. */
  dc: number | null;
  effect: "damage" | "healing" | "";
  formula: string;
  notes: string;
}

export interface Attack extends RowIdentity, ActionLinks {
  bonusMode?: "extra" | "total";
  name: string;
  bonus: string;
  damage: string;
  notes: string;
  kind: AttackKind;
}

export interface Feature extends RowIdentity {
  name: string;
  /** Where it comes from: "Fighter 1", "Elf", a feat. */
  source: string;
  notes: string;
}

export interface Spell extends RowIdentity {
  name: string;
  /** 0 for a cantrip. */
  level: number;
  prepared: boolean | null;
  notes: string;
}

export interface SlotRow {
  max: number;
  used: number;
}

/** Pact Magic slots: all of one level, back after a short rest. */
export interface PactSlots extends SlotRow {
  level: number;
}

export interface Spellcasting {
  ability: Ability | "";
  /** While true, slot maximums follow class and level. */
  slotsAuto: boolean;
  /** Spellcasting slots, keyed "1".."9"; shared across casting classes. */
  slots: Record<string, SlotRow>;
  /** Pact Magic slots, kept apart from the shared pool; `null` without them. */
  pact: PactSlots | null;
  spells: Spell[];
}

/** A suggestion only. The player reviews the original wording and every
 * field before moving a row. The attack's name is never a rules cue. */
export function previewAction(attack: Attack): Action {
  const text = [attack.bonus, attack.damage, attack.notes].join(" ");
  const dc = /\bDC\s*(\d{1,2})\b/i.exec(text);
  const save = !!dc || /\bsav(?:e|ing throw)\b/i.test(text);
  const ability =
    /\b(str(?:ength)?|dex(?:terity)?|con(?:stitution)?|int(?:elligence)?|wis(?:dom)?|cha(?:risma)?)\b/i.exec(
      text,
    );
  const healing = /\b(?:heal(?:s|ing)?|regains?\b.*\bhit points)\b/i.test(text);
  const damage = /\bdamage\b/i.test(text);
  return {
    id: newId(),
    name: attack.name,
    ...(attack.spellId && { spellId: attack.spellId }),
    ...(attack.itemId && { itemId: attack.itemId }),
    resolution: save ? "save" : healing || attack.damage ? "direct" : "info",
    saveAbility:
      save && ability ? (ability[1]!.slice(0, 3).toLowerCase() as Ability) : "",
    dc: dc ? Number(dc[1]) : null,
    effect: healing && !damage ? "healing" : damage && !healing ? "damage" : "",
    formula: attack.damage,
    notes: [attack.bonus, attack.notes].filter(Boolean).join(" · "),
  };
}

/** Add a spell-linked variant without touching the weapon or its attack.
 * The damage is a snapshot so later hand edits are never overwritten. */
export function shillelaghAttack(
  sheet: Sheet5e,
  spellId: string,
  itemId: string,
): Attack | null {
  const ability = sheet.spellcasting.ability;
  const spell = sheet.spellcasting.spells.find((s) => s.id === spellId);
  if (
    !ability ||
    !spell ||
    (itemId && !sheet.inventory.some((i) => i.id === itemId))
  )
    return null;
  return {
    id: newId(),
    name: spell.name,
    spellId,
    ...(itemId && { itemId }),
    kind: "spell",
    bonusMode: "extra",
    bonus: "",
    damage: "1d8" + signed(modifier(sheet.abilities[ability])),
    notes: "",
  };
}

export function inventoryWeight(items: InventoryItem[]): number {
  return items.reduce((total, item) => {
    const weight = parseFloat(item.weight);
    return Number.isFinite(weight) ? total + weight * item.qty : total;
  }, 0);
}

export interface InventoryItem extends RowIdentity {
  name: string;
  qty: number;
  /** Free text; summed when numeric. */
  weight: string;
  notes: string;
}

export interface Currency {
  cp: number;
  sp: number;
  ep: number;
  gp: number;
  pp: number;
}

export interface Personality {
  traits: string;
  ideals: string;
  bonds: string;
  flaws: string;
}

export interface Status {
  inspiration: boolean;
  deathSaves: { successes: number; failures: number };
  conditions: string[];
  exhaustion: number;
  hitDiceUsed: number;
}

export const CONDITIONS = [
  "Blinded",
  "Charmed",
  "Deafened",
  "Frightened",
  "Grappled",
  "Incapacitated",
  "Invisible",
  "Paralyzed",
  "Petrified",
  "Poisoned",
  "Prone",
  "Restrained",
  "Stunned",
  "Unconscious",
];

export function newId(): string {
  return rowId();
}

/** Levels taken in one class, and the subclass chosen for it (if any yet). */
export interface ClassLevel {
  name: string;
  subclass: string;
  level: number;
}

export interface Sheet5e {
  /** Table name of the player who may edit this sheet; empty for GM-only. */
  owner: string;
  /**
   * Every class the character has levels in, starting class first. This is
   * what the sheet edits; `class`, `subclass` and `level` below are kept in
   * step with it (the first class and the total) for whatever reads the
   * file without knowing about multiclassing: list summaries, the
   * assistant, older builds of the app.
   */
  classes: ClassLevel[];
  class: string;
  subclass: string;
  /** Character level: the sum of every class's levels. */
  level: number;
  species: string;
  background: string;
  alignment: string;
  abilities: Record<Ability, number>;
  /** Already includes species bonuses. Never infer their allocation. */
  abilitiesFinal: boolean;
  ac: number | null;
  hp: { max: number | null; current: number | null; temp: number | null };
  speed: string;
  /** Abilities with saving-throw proficiency. */
  saves: Ability[];
  /** Skill ids with proficiency. */
  skills: string[];
  /** Skill ids with expertise (double proficiency). */
  expertise: string[];
  /** Species whose fixed ability bonuses were added to the scores, if any. */
  asiFrom: string;
  /** Bonus points the player placed from the species' pool, by ability. */
  asiChosen: Partial<Record<Ability, number>>;
  senses: string;
  languages: string;
  actions: Action[];
  resources: Resource[];
  proficiencies: Proficiencies;
  attacks: Attack[];
  features: Feature[];
  spellcasting: Spellcasting;
  inventory: InventoryItem[];
  currency: Currency;
  personality: Personality;
  status: Status;
}

export const EMPTY_SHEET: Sheet5e = {
  owner: "",
  classes: [{ name: "", subclass: "", level: 1 }],
  class: "",
  subclass: "",
  level: 1,
  species: "",
  background: "",
  alignment: "",
  abilitiesFinal: false,
  abilities: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
  ac: null,
  hp: { max: null, current: null, temp: null },
  speed: "30 ft.",
  saves: [],
  skills: [],
  expertise: [],
  asiFrom: "",
  asiChosen: {},
  senses: "",
  languages: "",
  actions: [],
  resources: [],
  proficiencies: { armor: [], weapons: [], tools: [] },
  attacks: [],
  features: [],
  spellcasting: {
    ability: "",
    slotsAuto: true,
    slots: {},
    pact: null,
    spells: [],
  },
  inventory: [],
  currency: { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 },
  personality: { traits: "", ideals: "", bonds: "", flaws: "" },
  status: {
    inspiration: false,
    deathSaves: { successes: 0, failures: 0 },
    conditions: [],
    exhaustion: 0,
    hitDiceUsed: 0,
  },
};

function str(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

function int(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null;
}

function isAbility(v: unknown): v is Ability {
  return typeof v === "string" && (ABILITIES as readonly string[]).includes(v);
}

function isAttackKind(v: unknown): v is AttackKind {
  return typeof v === "string" && ATTACK_KINDS.some((k) => k.id === v);
}

function identity(row: Record<string, unknown>, index: number): RowIdentity {
  const id = str(row.id);
  return id.trim() ? { id } : { id: newId(), _fromIndex: index };
}

function links(row: Record<string, unknown>): ActionLinks {
  const spellId = str(row.spellId);
  const itemId = str(row.itemId);
  return { ...(spellId && { spellId }), ...(itemId && { itemId }) };
}

/** Reads a sheet defensively; `null` when the element has none. */
export function readSheet5e(v: unknown): Sheet5e | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const ab =
    o.abilities && typeof o.abilities === "object"
      ? (o.abilities as Record<string, unknown>)
      : {};
  const hp =
    o.hp && typeof o.hp === "object" ? (o.hp as Record<string, unknown>) : {};
  const abilities = { ...EMPTY_SHEET.abilities };
  for (const a of ABILITIES) {
    const n = int(ab[a]);
    if (n !== null) abilities[a] = Math.max(1, Math.min(30, n));
  }
  const skillIds = new Set(SKILLS.map((s) => s.id));
  const list = (x: unknown, keep: (s: unknown) => boolean) =>
    Array.isArray(x) ? (x.filter(keep) as string[]) : [];
  const prof = obj(o.proficiencies);
  const strings = (x: unknown) => list(x, (s) => typeof s === "string");
  const alignment = str(o.alignment);
  return withClasses({
    owner: str(o.owner),
    ...readClasses(o),
    species: str(o.species),
    background: str(o.background),
    alignment:
      ALIGNMENTS.find(
        (a) => a.toLowerCase() === alignment.trim().toLowerCase(),
      ) ?? alignment,
    abilitiesFinal: o.abilitiesFinal === true,
    abilities,
    ac: int(o.ac),
    hp: { max: int(hp.max), current: int(hp.current), temp: int(hp.temp) },
    speed: str(o.speed, EMPTY_SHEET.speed),
    saves: list(o.saves, isAbility) as Ability[],
    skills: list(o.skills, (s) => typeof s === "string" && skillIds.has(s)),
    expertise: list(
      o.expertise,
      (s) => typeof s === "string" && skillIds.has(s),
    ),
    asiFrom: str(o.asiFrom),
    asiChosen: readAsiChosen(o.asiChosen),
    senses: str(o.senses),
    languages: str(o.languages),
    proficiencies: {
      armor: strings(prof.armor),
      weapons: strings(prof.weapons),
      tools: strings(prof.tools),
    },
    resources: readList<Resource>(o.resources, (r, i) => {
      const max = Math.max(0, int(r.max) ?? 0);
      return {
        ...identity(r, i),
        name: str(r.name),
        max,
        used: Math.max(0, Math.min(max, int(r.used) ?? 0)),
        recovery:
          r.recovery === "short" || r.recovery === "long"
            ? r.recovery
            : "manual",
      };
    }),
    actions: readList<Action>(o.actions, (r, i) => ({
      ...identity(r, i),
      ...links(r),
      name: str(r.name),
      resolution:
        r.resolution === "save" || r.resolution === "direct"
          ? r.resolution
          : "info",
      saveAbility: isAbility(r.saveAbility) ? r.saveAbility : "",
      dc: int(r.dc),
      effect: r.effect === "damage" || r.effect === "healing" ? r.effect : "",
      formula: str(r.formula),
      notes: str(r.notes),
    })),
    attacks: readList<Attack>(o.attacks, (r, i) => ({
      ...links(r),
      ...(r.bonusMode === "total" || r.bonusMode === "extra"
        ? { bonusMode: r.bonusMode }
        : {}),
      ...identity(r, i),
      name: str(r.name),
      bonus: str(r.bonus),
      damage: str(r.damage),
      notes: str(r.notes),
      kind: isAttackKind(r.kind) ? r.kind : "",
    })),
    features: readList(o.features, (r, i) => ({
      ...identity(r, i),
      name: str(r.name),
      source: str(r.source),
      notes: str(r.notes),
    })),
    spellcasting: readSpellcasting(o.spellcasting),
    inventory: readList(o.inventory, (r, i) => ({
      ...identity(r, i),
      name: str(r.name),
      qty: Math.max(0, int(r.qty) ?? 1),
      weight: str(r.weight),
      notes: str(r.notes),
    })),
    currency: readCurrency(o.currency),
    personality: readPersonality(o.personality),
    status: readStatus(o.status),
  });
}

function clampLevel(v: unknown, fallback = 1): number {
  return Math.max(1, Math.min(20, int(v) ?? fallback));
}

/**
 * The class list, or the single class a sheet written before multiclassing
 * carries in `class`, `subclass` and `level`.
 */
function readClasses(
  o: Record<string, unknown>,
): Pick<Sheet5e, "classes" | "class" | "subclass" | "level"> {
  const classes = readList(o.classes, (r) => ({
    name: str(r.name),
    subclass: str(r.subclass),
    level: clampLevel(r.level),
  }));
  if (classes.length === 0) {
    classes.push({
      name: str(o.class),
      subclass: str(o.subclass),
      level: clampLevel(o.level),
    });
  }
  return { classes, class: "", subclass: "", level: 1 };
}

/** Character level: every class's levels added up. */
export function totalLevel(classes: ClassLevel[]): number {
  return characterLevel({ classes });
}

/**
 * Puts a class list on a sheet and brings `class`, `subclass` and `level`
 * back in step with it. Every change to the classes goes through here so
 * the mirrors never drift; an empty list becomes one blank class.
 */
export function withClasses(s: Sheet5e, classes = s.classes): Sheet5e {
  const list = classes.length > 0 ? classes : [...EMPTY_SHEET.classes];
  const first = list[0]!;
  return {
    ...s,
    classes: list,
    class: first.name,
    subclass: first.subclass,
    level: totalLevel(list),
  };
}

/** Levels held in a class, by name (case-insensitive); 0 without any. */
export function levelIn(sheet: Sheet5e, className: string): number {
  const n = className.trim().toLowerCase();
  return sheet.classes
    .filter((c) => c.name.trim().toLowerCase() === n)
    .reduce((sum, c) => sum + c.level, 0);
}

function readAsiChosen(v: unknown): Partial<Record<Ability, number>> {
  const out: Partial<Record<Ability, number>> = {};
  if (!v || typeof v !== "object") return out;
  for (const a of ABILITIES) {
    const n = int((v as Record<string, unknown>)[a]);
    if (n !== null && n > 0) out[a] = n;
  }
  return out;
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

function readList<T>(
  v: unknown,
  read: (row: Record<string, unknown>, index: number) => T,
): T[] {
  return Array.isArray(v)
    ? v.flatMap((r, i) =>
        r && typeof r === "object" && !Array.isArray(r)
          ? [read(obj(r), i)]
          : [],
      )
    : [];
}

function readSpellcasting(v: unknown): Spellcasting {
  const o = obj(v);
  const slots: Record<string, SlotRow> = {};
  const raw = obj(o.slots);
  for (let l = 1; l <= 9; l++) {
    const row = obj(raw[String(l)]);
    const max = Math.max(0, int(row.max) ?? 0);
    const used = Math.max(0, Math.min(max, int(row.used) ?? 0));
    if (int(row.max) !== null) slots[String(l)] = { max, used };
  }
  const pactRaw = obj(o.pact);
  const pactMax = Math.max(0, int(pactRaw.max) ?? 0);
  const pact: PactSlots | null =
    int(pactRaw.max) !== null
      ? {
          level: Math.max(1, Math.min(5, int(pactRaw.level) ?? 1)),
          max: pactMax,
          used: Math.max(0, Math.min(pactMax, int(pactRaw.used) ?? 0)),
        }
      : null;
  return {
    ability: isAbility(o.ability) ? o.ability : "",
    slotsAuto: o.slotsAuto !== false,
    slots,
    pact,
    spells: readList(o.spells, (r, i) => ({
      ...identity(r, i),
      name: str(r.name),
      level: Math.max(0, Math.min(9, int(r.level) ?? 0)),
      prepared: typeof r.prepared === "boolean" ? r.prepared : null,
      notes: str(r.notes),
    })),
  };
}

function readCurrency(v: unknown): Currency {
  const o = obj(v);
  const coin = (k: string) => Math.max(0, int(o[k]) ?? 0);
  return {
    cp: coin("cp"),
    sp: coin("sp"),
    ep: coin("ep"),
    gp: coin("gp"),
    pp: coin("pp"),
  };
}

function readPersonality(v: unknown): Personality {
  const o = obj(v);
  return {
    traits: str(o.traits),
    ideals: str(o.ideals),
    bonds: str(o.bonds),
    flaws: str(o.flaws),
  };
}

function readStatus(v: unknown): Status {
  const o = obj(v);
  const ds = obj(o.deathSaves);
  const clamp3 = (x: unknown) => Math.max(0, Math.min(3, int(x) ?? 0));
  return {
    inspiration: o.inspiration === true,
    deathSaves: {
      successes: clamp3(ds.successes),
      failures: clamp3(ds.failures),
    },
    conditions: Array.isArray(o.conditions)
      ? (o.conditions.filter((c) => typeof c === "string") as string[])
      : [],
    exhaustion: Math.max(0, Math.min(6, int(o.exhaustion) ?? 0)),
    hitDiceUsed: Math.max(0, int(o.hitDiceUsed) ?? 0),
  };
}

export function spellSaveDc(sheet: Sheet5e): number {
  const ability = sheet.spellcasting.ability;
  if (!ability) return 0;
  return 8 + proficiencyBonus(sheet.level) + modifier(sheet.abilities[ability]);
}

export function spellAttackBonus(sheet: Sheet5e): number {
  const ability = sheet.spellcasting.ability;
  if (!ability) return 0;
  return proficiencyBonus(sheet.level) + modifier(sheet.abilities[ability]);
}

export type SpellProgression = "full" | "half" | "artificer" | "third" | "pact";

/** Slots per spell level for a full caster, by class level 1..20. */
const FULL_CASTER_SLOTS: number[][] = [
  [2],
  [3],
  [4, 2],
  [4, 3],
  [4, 3, 2],
  [4, 3, 3],
  [4, 3, 3, 1],
  [4, 3, 3, 2],
  [4, 3, 3, 3, 1],
  [4, 3, 3, 3, 2],
  [4, 3, 3, 3, 2, 1],
  [4, 3, 3, 3, 2, 1],
  [4, 3, 3, 3, 2, 1, 1],
  [4, 3, 3, 3, 2, 1, 1],
  [4, 3, 3, 3, 2, 1, 1, 1],
  [4, 3, 3, 3, 2, 1, 1, 1],
  [4, 3, 3, 3, 2, 1, 1, 1, 1],
  [4, 3, 3, 3, 3, 1, 1, 1, 1],
  [4, 3, 3, 3, 3, 2, 1, 1, 1],
  [4, 3, 3, 3, 3, 2, 2, 1, 1],
];

/**
 * Half and third casters use their own progression when they are the only
 * source of Spellcasting. Once another class grants it, round down each
 * contribution. Artificers always round up. Pact Magic has its own pool.
 */
export function casterLevel(
  progression: SpellProgression,
  level: number,
  onlyCaster = false,
): number {
  const lv = Math.max(0, Math.min(20, level));
  switch (progression) {
    case "full":
      return lv;
    case "half":
      return lv < 2 ? 0 : onlyCaster ? Math.ceil(lv / 2) : Math.floor(lv / 2);
    case "artificer":
      return Math.ceil(lv / 2);
    case "third":
      return lv < 3 ? 0 : onlyCaster ? Math.ceil(lv / 3) : Math.floor(lv / 3);
    case "pact":
      return 0;
  }
}

/** Shared slot maximums ("1".."9") at a combined caster level. */
export function slotsAtCasterLevel(
  casterLevel: number,
): Record<string, number> {
  const out: Record<string, number> = {};
  const effective = Math.min(20, casterLevel);
  if (effective < 1) return out;
  const row = FULL_CASTER_SLOTS[effective - 1] ?? [];
  row.forEach((n, i) => {
    if (n > 0) out[String(i + 1)] = n;
  });
  return out;
}

/** Pact Magic slots at a warlock level: how many, and of what level. */
export function pactSlotsAt(level: number): { level: number; max: number } {
  const lv = Math.max(1, Math.min(20, level));
  return {
    max: lv === 1 ? 1 : lv <= 10 ? 2 : lv <= 16 ? 3 : 4,
    level: lv <= 2 ? 1 : lv <= 4 ? 2 : lv <= 6 ? 3 : lv <= 8 ? 4 : 5,
  };
}

/**
 * Slot maximums from a list of casting classes: every class but a warlock
 * pools into one combined caster level and shares its slots, while Pact
 * Magic keeps its own. A lone class comes out as its own table would say.
 */
export function slotsForClasses(
  casters: { progression: SpellProgression; level: number }[],
): {
  slots: Record<string, number>;
  pact: { level: number; max: number } | null;
} {
  // A warlock or a class below its first spellcasting level does not
  // trigger the multiclass table for the other class.
  const active = casters.filter((c) => casterLevel(c.progression, c.level) > 0);
  const combined = active.reduce(
    (n, c) => n + casterLevel(c.progression, c.level, active.length === 1),
    0,
  );
  const warlock = casters
    .filter((c) => c.progression === "pact")
    .reduce((n, c) => n + c.level, 0);
  return {
    slots: slotsAtCasterLevel(combined),
    pact: warlock > 0 ? pactSlotsAt(warlock) : null,
  };
}

export function signed(n: number): string {
  return n >= 0 ? `+${n}` : `${n}`;
}

export function saveBonus(sheet: Sheet5e, ability: Ability): number {
  const base = modifier(sheet.abilities[ability]);
  return sheet.saves.includes(ability)
    ? base + proficiencyBonus(sheet.level)
    : base;
}

export function skillBonus(sheet: Sheet5e, skill: Skill): number {
  const base = modifier(sheet.abilities[skill.ability]);
  const pb = proficiencyBonus(sheet.level);
  if (sheet.expertise.includes(skill.id)) return base + pb * 2;
  if (sheet.skills.includes(skill.id)) return base + pb;
  return base;
}

export interface RollPart {
  value: number;
  /** Where the number comes from: "prof", "dex", "expertise"; "" for none. */
  label: string;
}

export interface RollFormula {
  /** "1d20", or a flat base such as "8" for a save DC. */
  die: string;
  parts: RollPart[];
}

/** "1d20 + 2 (prof) + 2 (dex)", or "1d20 - 1 (str)". */
export function formatRoll(f: RollFormula): string {
  return f.parts.reduce(
    (out, p) =>
      `${out} ${p.value < 0 ? "-" : "+"} ${Math.abs(p.value)}${
        p.label ? ` (${p.label})` : ""
      }`,
    f.die,
  );
}

export function rollTotal(f: RollFormula): number {
  return f.parts.reduce((n, p) => n + p.value, 0);
}

function abilityPart(sheet: Sheet5e, ability: Ability): RollPart {
  return { value: modifier(sheet.abilities[ability]), label: ability };
}

function profPart(sheet: Sheet5e, times = 1): RollPart {
  return {
    value: proficiencyBonus(sheet.level) * times,
    label: times === 2 ? "expertise" : "prof",
  };
}

export function abilityCheckRoll(
  sheet: Sheet5e,
  ability: Ability,
): RollFormula {
  return { die: "1d20", parts: [abilityPart(sheet, ability)] };
}

export function saveRoll(sheet: Sheet5e, ability: Ability): RollFormula {
  const parts: RollPart[] = [];
  if (sheet.saves.includes(ability)) parts.push(profPart(sheet));
  parts.push(abilityPart(sheet, ability));
  return { die: "1d20", parts };
}

export function skillRoll(sheet: Sheet5e, skill: Skill): RollFormula {
  const parts: RollPart[] = [];
  if (sheet.expertise.includes(skill.id)) parts.push(profPart(sheet, 2));
  else if (sheet.skills.includes(skill.id)) parts.push(profPart(sheet));
  parts.push(abilityPart(sheet, skill.ability));
  return { die: "1d20", parts };
}

export function initiativeRoll(sheet: Sheet5e): RollFormula {
  return abilityCheckRoll(sheet, "dex");
}

/** `null` until a spellcasting ability is chosen. */
export function spellAttackRoll(sheet: Sheet5e): RollFormula | null {
  const ability = sheet.spellcasting.ability;
  if (!ability) return null;
  return { die: "1d20", parts: [profPart(sheet), abilityPart(sheet, ability)] };
}

/** The DC a target must beat: "8 + 2 (prof) + 3 (int)". */
export function spellSaveDcRoll(sheet: Sheet5e): RollFormula | null {
  const ability = sheet.spellcasting.ability;
  if (!ability) return null;
  return { die: "8", parts: [profPart(sheet), abilityPart(sheet, ability)] };
}
