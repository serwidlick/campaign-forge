import {
  ABILITIES,
  ABILITY_NAMES,
  SKILLS,
  newId,
} from "@/features/templates/dnd5e-model";
import { matchWords } from "./match-key";

export const fields = {
  name: ["Character name"],
  classes: ["Class", "Level", "Subclass"],
  species: ["Species"],
  background: ["Background"],
  alignment: ["Alignment"],
  str: ["Strength"],
  dex: ["Dexterity"],
  con: ["Constitution"],
  int: ["Intelligence"],
  wis: ["Wisdom"],
  cha: ["Charisma"],
  ac: ["Armour class"],
  max: ["Maximum HP"],
  current: ["Current HP"],
  temp: ["Temporary HP"],
  speed: ["Speed"],
  passive: ["Passive Perception"],
  skills: ["Proficient skills"],
  expertise: ["Expertise"],
  saves: ["Saving throws"],
  senses: ["Senses"],
  languages: ["Languages"],
  armor: ["Armour proficiencies"],
  weapons: ["Weapon proficiencies"],
  tools: ["Tool proficiencies"],
  ability: ["Casting ability"],
  dc: ["Spell save DC"],
  slots: ["Spell level", "Maximum", "Used"],
  pact: ["Pact level", "Maximum", "Used"],
  spells: ["Spell", "Level", "Prepared", "Notes"],
  attacks: ["Attack", "To hit", "Damage", "Notes"],
  actions: [
    "Action",
    "Resolution",
    "Save ability",
    "DC",
    "Effect",
    "Formula",
    "Notes",
  ],
  resources: ["Resource", "Maximum", "Used", "Recovery"],
  features: ["Feature", "Source", "Notes"],
  inventory: ["Item", "Quantity", "Weight", "Notes"],
  cp: ["Copper"],
  sp: ["Silver"],
  ep: ["Electrum"],
  gp: ["Gold"],
  pp: ["Platinum"],
  traits: ["Personality traits"],
  ideals: ["Ideals"],
  bonds: ["Bonds"],
  flaws: ["Flaws"],
} as const;
export type Key = keyof typeof fields;
export interface Row {
  id: string;
  key: Key;
  values: string[];
  page: number;
  original: string;
  warning?: string;
  skip?: boolean;
  match?: string;
  assumedQuantity?: boolean;
}
export interface Evidence {
  page: number;
  name: string;
  value: string;
  origin?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}
export const isKey = (s: string): s is Key => Object.hasOwn(fields, s);
export function makeRow(
  key: Key,
  values: unknown[] = [],
  page = 0,
  original = "",
  warning?: string,
): Row {
  return {
    id: newId(),
    key,
    values: fields[key].map((_, i) =>
      String(values[i] ?? "")
        .trim()
        .slice(0, 4000),
    ),
    page,
    original,
    warning,
  };
}
export const single = (key: Key) => fields[key].length === 1 || key === "pact";
export const splitList = (text: string) =>
  text
    .split(/[,;\n•]+/)
    .map((x) => x.trim())
    .filter(Boolean);
export const norm = (text: string) => matchWords(text).join("") || text.trim();
export function abilityName(text: string) {
  const n = norm(text);
  return ABILITIES.find((a) => n === a || n === norm(ABILITY_NAMES[a])) ?? "";
}
export const skillId = (value: string) =>
  SKILLS.find((s) => norm(s.name) === norm(value))?.id;

const aliases: Record<string, Key> = {
  charactername: "name",
  character: "name",
  classnamelevel: "classes",
  classeslevels: "classes",
  movementspeed: "speed",
  move: "speed",
  charactername2: "name",
  classlevel: "classes",
  classandlevel: "classes",
  class: "classes",
  race: "species",
  racespecies: "species",
  armorclass: "ac",
  armourclass: "ac",
  hpmax: "max",
  hpcurrent: "current",
  hpnow: "current",
  hptemp: "temp",
  hitpointmaximum: "max",
  maxhp: "max",
  currenthp: "current",
  currenthitpoints: "current",
  temporaryhitpoints: "temp",
  temphp: "temp",
  passiveperception: "passive",
  passivewisdomperception: "passive",
  movement: "speed",
  savingthrows: "saves",
  skillproficiencies: "skills",
  armour: "armor",
  armorproficiencies: "armor",
  armourproficiencies: "armor",
  weaponproficiencies: "weapons",
  toolproficiencies: "tools",
  spellcastingability: "ability",
  spellcastingability2: "ability",
  spellsavedc: "dc",
  spellsavedc2: "dc",
  feature: "features",
  featuresandtraits: "features",
  featurestraits: "features",
  classfeatures: "features",
  feats: "features",
  racialtraits: "features",
  personalitytraits: "traits",
  personalitytraits1: "traits",
  ideals1: "ideals",
  bonds1: "bonds",
  flaws1: "flaws",
  equipment: "inventory",
  item: "inventory",
  spell: "spells",
  spelllist: "spells",
  spellslots: "slots",
  pactmagic: "pact",
  pactslots: "pact",
  resource: "resources",
  limiteduse: "resources",
  attack: "attacks",
  action: "actions",
  attacksandspellcasting: "attacks",
  attacksandactions: "attacks",
  limiteduses: "resources",
  counters: "resources",
  trackers: "resources",
  savingthrowproficiencies: "saves",
};
for (const [k, v] of Object.entries(fields))
  if (isKey(k) && single(k)) aliases[norm(v[0])] = k;
export function sourceKey(label: string): Key | undefined {
  const n = norm(label);
  return (
    (Object.hasOwn(aliases, n) ? aliases[n] : undefined) ??
    (isKey(n) ? n : undefined)
  );
}
function classes(text: string) {
  // A level can precede or follow a parenthesised subclass. Some form
  // exports put a space between two complete class names instead of "/".
  const parts = text
    .trim()
    .replace(/([\d)])\s*,\s*/g, "$1/")
    .replace(
      /([\d)])\s+(?:and\s+)?(?!(?:level|lv\.?|lvl\.?)\s*\d)(?=\p{L}[^(),;/+\d\n]*\d)/giu,
      "$1/",
    )
    .split(/\s*(?:\/|\+|;|\n)\s*/);
  return parts.map((s) => {
    const sub = s.match(/\(([^()]*)\)/)?.[1] ?? "";
    const rest = s.replace(/\([^()]*\)/, "").trim();
    // Leave clipped or ambiguous text for review. A trailing number must
    // never turn two unseparated levels into one malformed class name.
    const m = rest.match(
      /^([^\d()…]+?)(?:\b(?:level|lv\.?|lvl\.?)\s*)?(\d{1,2})$/i,
    );
    return [m?.[1] ?? rest, m?.[2] ?? "", sub];
  });
}
function spellAction(
  name: string,
  bonus: string,
  effect: string,
  notes: string,
  dc: string,
) {
  const text = [bonus, effect, notes].join(" ");
  const save = text.match(
    /\b(str|dex|con|int|wis|cha)(?:ength|terity|stitution|elligence|dom|risma)?\b/i,
  );
  const check =
    text.match(/\bDC\s*(\d{1,2})\b/i)?.[1] ??
    text.match(/\b(\d{1,2})\s*(?:con|dex|wis|cha|int|str)\b/i)?.[1] ??
    text.match(/\b(?:con|dex|wis|cha|int|str)\s*(\d{1,2})\b/i)?.[1];
  const heal = /\bheal(?:s|ing)?\b|restore.*hit points/i.test(text);
  const savingThrow = check || /\bsav(?:e|ing)\b/i.test(text);
  if (!savingThrow && !heal) return null;
  // Only extract a roll when the entire effect fits the supported syntax.
  // Preserve compound dice and qualifiers as text for the roll guide.
  const hasDice = (s: string) => /\b\d*d\d+\b/i.test(s);
  const extraTerm = hasDice(effect) && /^(?:[+−-]|plus\b|minus\b)/i.test(notes);
  const written = [bonus, effect].filter(hasDice);
  if (hasDice(notes) || extraTerm) written.push(notes);
  const formula = written.join(" ") || (heal ? effect : "");
  const simple = heal
    ? formula.match(
        /^(?:heal(?:s|ing)?\s+)?(\d*d\d+(?:\s*[+-]\s*\d+)?)(?:\s+(?:healing|hp|hit points?))?$/i,
      )
    : formula.match(
        /^(\d*d\d+(?:\s*[+-]\s*\d+)?)(?:\s+([a-z]+(?: damage)?))?$/i,
      );
  const details = [
    simple?.[2],
    !hasDice(effect) && formula !== effect && effect,
    !hasDice(notes) && !extraTerm && notes,
  ]
    .filter(Boolean)
    .join(" ");
  return [
    name,
    savingThrow ? "save" : "direct",
    savingThrow ? (save?.[1]?.toLowerCase() ?? "") : "",
    savingThrow ? (check ?? dc) : "",
    heal ? "healing" : formula ? "damage" : "",
    simple ? simple[1]!.replaceAll(" ", "") : formula,
    details,
  ];
}
export function extractRows(input: Evidence[]) {
  const rows: Row[] = [];
  const unmatched: Evidence[] = [];
  const dc = input.find((e) => sourceKey(e.name) === "dc")?.value ?? "";
  const weapons = new Map<string, { e: Evidence; parts: string[] }>();
  const slots = new Map<string, { e: Evidence; parts: string[] }>();
  const numbered = new Map<
    string,
    { key: Key; e: Evidence; parts: string[]; sources: string[] }
  >();
  const subclasses: Evidence[] = [];
  const headings = new Set<string>();
  function emit(e: Evidence, key: Key, values: string[], warning?: string) {
    const original =
      ((e.origin ?? e.name) ? (e.origin ?? e.name) + " · " : "") + e.value;
    if (rows.length >= 600)
      throw new Error("Too many entries. Select fewer pages.");
    if (
      values.length > fields[key].length ||
      values.some((v) => v != null && v.length > 4000)
    ) {
      unmatched.push(e);
      return;
    }
    const row = makeRow(key, values, e.page, original, warning);
    const prior = rows.find((r) => r.key === key && single(key));
    if (prior) {
      if (prior.values.join() === row.values.join()) return;
      if (
        [
          "armor",
          "weapons",
          "tools",
          "languages",
          "skills",
          "saves",
          "expertise",
        ].includes(key)
      ) {
        prior.values[0] = Array.from(
          new Set([
            ...splitList(prior.values[0]!),
            ...splitList(row.values[0]!),
          ]),
        ).join(", ");
        prior.original += "\n" + original;
        return;
      }
      prior.warning = row.warning = "Conflicting values. Choose one.";
    }
    rows.push(row);
    return row;
  }
  function attack(e: Evidence, parts: string[]) {
    const [name = "", bonus = "", damage = "", notes = ""] = parts;
    if (!name) {
      unmatched.push(e);
      return;
    }
    const act = spellAction(name, bonus, damage, notes, dc);
    if (act) emit(e, "actions", act, "Check the effect against the source.");
    else if (!/^[+-]?\d+$/.test(bonus)) {
      emit(
        e,
        "actions",
        [
          name,
          "info",
          "",
          "",
          "",
          "",
          parts.slice(1).filter(Boolean).join(" "),
        ],
        "Choose how this action resolves.",
      );
    } else emit(e, "attacks", parts);
  }
  function field(e: Evidence) {
    const { name, value } = e,
      n = norm(name);
    const key = sourceKey(name);
    if (!value.trim() && key !== "current") return;
    if (/^(?:subclass|druidcircle|archetype)$/.test(n)) {
      subclasses.push(e);
      return;
    }
    if (
      /^(?:proficiencieslang|otherproficiencieslanguages|otherproficienciesandlanguages|proficienciesandlanguages|proficiencieslanguages|proficiencies)$/.test(
        n,
      )
    ) {
      for (const line of value.split(
        /\n|(?=\b(?:languages|armou?r|weapons|tools)\s*:)/i,
      )) {
        const m = line.match(/^\s*([^:]+):\s*(.+)/);
        if (m && sourceKey(m[1]!)) field({ ...e, name: m[1]!, value: m[2]! });
        else if (line.trim()) unmatched.push({ ...e, value: line });
      }
      return;
    }
    const skillCheck = n.match(
      /^(?:prof(?:icient|iciency)?|checkbox)(.+)$|^(.+?)prof(?:icient|iciency)?$/,
    );
    if (
      skillCheck &&
      skillId((skillCheck[1] ?? skillCheck[2])!) &&
      /^(yes|on|true|x|checked)$/i.test(value)
    ) {
      emit(e, "skills", [skillId((skillCheck[1] ?? skillCheck[2])!)!]);
      return;
    }
    // Form producers split lists into numbered widgets. Match the full
    // inherited path before treating a leaf such as "name" as identity.
    const parts = norm(e.origin ?? name).match(
      /(spells?|items?|inventory|features?|resources?)(\d*)(name|level|prepared|notes|qty|quantity|weight|source|max|used|recovery)?(\d*)$/,
    );
    if (parts && (parts[2] || parts[4])) {
      const key = parts[1]!.startsWith("spell")
        ? "spells"
        : parts[1]!.startsWith("feature")
          ? "features"
          : parts[1]!.startsWith("resource")
            ? "resources"
            : "inventory";
      const column = parts[3] ?? "name";
      const columns = {
        spells: ["name", "level", "prepared", "notes"],
        inventory: ["name", "qty", "weight", "notes"],
        features: ["name", "source", "notes"],
        resources: ["name", "max", "used", "recovery"],
      };
      const position = columns[key].indexOf(
        column === "quantity" ? "qty" : column,
      );
      if (position >= 0) {
        const id = [e.page, key, parts[2] || parts[4]].join("-");
        const group = numbered.get(id) ?? {
          key,
          e,
          parts: columns[key].map(() => ""),
          sources: [] as string[],
        };
        if (group.parts[position] && group.parts[position] !== value) {
          unmatched.push(e);
          return;
        }
        group.parts[position] = value;
        group.sources.push((e.origin ?? name) + " · " + value);
        numbered.set(id, group);
        return;
      }
    }
    const w = n.match(
      /^(?:wpn|weapon)(\d*)(name|atkbonus|attackbonus|damage(?:type)?|notes)(\d*)$/,
    );
    if (w) {
      const id = e.page + "-" + (w[1] || w[3] || "1");
      const row = weapons.get(id) ?? { e, parts: ["", "", "", ""] };
      row.parts[
        w[2] === "name"
          ? 0
          : w[2]?.includes("bonus")
            ? 1
            : w[2] === "notes"
              ? 3
              : 2
      ] = value;
      weapons.set(id, row);
      return;
    }
    const sl = n.match(/^(?:spell)?slots?(total|expended|used|max)(\d+)$/);
    if (sl) {
      const i = Number(sl[2]);
      const l = i >= 19 && i <= 27 ? i - 18 : i;
      const id = e.page + "-" + l;
      const r = slots.get(id) ?? { e, parts: [String(l), "", ""] };
      r.parts[sl[1] === "total" || sl[1] === "max" ? 1 : 2] = value;
      slots.set(id, r);
      return;
    }
    if (!key) {
      const skill = skillId(name);
      const save = n.match(
        /^(?:savingthrow|st|save)(str|dex|con|int|wis|cha)$/,
      );
      if ((skill || save) && /^(?:yes|on|true|x|checked)$/i.test(value))
        emit(e, skill ? "skills" : "saves", [skill ?? save![1]!]);
      else unmatched.push(e);
      return;
    }
    if (key === "classes") {
      if (headings.has(value.trim())) return;
      headings.add(value.trim());
      for (const c of classes(value))
        emit(
          e,
          key,
          c,
          !c[1] || /[.…]$/.test(value) ? "Confirm class and level." : undefined,
        );
      return;
    }
    if (single(key) && key !== "pact") {
      const raw = value.trim();
      emit(e, key, [key === "ability" ? abilityName(raw) || raw : raw]);
      return;
    }
    for (const raw of value
      .split(/\n|•/)
      .map((s) => s.trim())
      .filter(Boolean)) {
      const parts = raw.split(/\s*\|\s*/);
      const line = { ...e, value: raw };
      if (key === "attacks" || (key === "actions" && parts.length === 1)) {
        const m = raw.match(
          /^(.+?)\s+([+-]\d+|DC\s*\d+\s*[a-z]*|[a-z]{3}\s*\d+)\s+(.*)$/i,
        );
        const cue = raw.match(
          /^(.+?)\s*[:–—]?\s+((?:\d*d\d+\b|heals?\b|healing\b|(?:con|dex|wis|int|cha|str)\s+save\b|DC\s*\d+).*)$/i,
        );
        attack(
          line,
          parts.length > 1
            ? parts
            : m
              ? m.slice(1)
              : cue
                ? [cue[1]!, "", cue[2]!]
                : [raw],
        );
        continue;
      }
      if (key === "slots" || key === "pact") {
        const m = raw.match(
          /^(?:level\s*)?(\d)(?:st|nd|rd|th)?(?:\s*level)?(?:\s*[:=-]\s*|\s+)(\d+)(?:\s+(?:used\s*)?(\d+))?$/i,
        );
        const vals =
          parts.length > 1 ? parts : m ? [m[1]!, m[2]!, m[3] ?? ""] : [raw];
        if (!vals[2] && vals[1] === "0") vals[2] = "0";
        emit(line, key, vals);
        continue;
      }
      if (key === "resources") {
        const ratio = raw.match(/^(.+?)\s*[:(]?\s*(\d+)\s*\/\s*(\d+)\)?$/);
        emit(
          line,
          key,
          ratio
            ? [ratio[1]!, ratio[3]!, String(+ratio[3]! - +ratio[2]!), ""]
            : parts,
          ratio ? "Check remaining / maximum." : undefined,
        );
        continue;
      }
      if (key === "inventory" && parts.length === 1) {
        // A comma can introduce a qualifier ("Rope, hempen (50 feet)").
        // A measurement at the start of a line is part of the item name.
        for (const item of raw.split(/,\s+(?![^()]*\))(?![a-z][^,()]*\()/)) {
          const prefix = item.match(
            /^(\d+)(?:\s*[x×]\s+|\s+(?!(?:ft|foot|feet|in|inch(?:es)?|yds?|yards?|lbs?|pounds?|oz|kg|m|met(?:res?|ers?))\b))(\S.*)$/i,
          );
          const suffix = item.match(/^(.+?)(?:\s+[x×]\s*(\d+)|\s*\((\d+)\))$/i);
          const count = prefix?.[1] ?? suffix?.[2] ?? suffix?.[3];
          const row = emit(
            { ...line, value: item },
            key,
            [prefix?.[2] ?? suffix?.[1] ?? item, count ?? "1"],
            count
              ? "Check the inferred quantity."
              : "Assumed one. Check quantity.",
          );
          if (row && !count) row.assumedQuantity = true;
        }
        continue;
      }
      if (key === "features" && parts.length === 1) {
        const m = raw.match(/^(.{1,90}?)\s*(?::|[–—])\s*(.+)$/);
        emit(line, key, m ? [m[1]!, "", m[2]!] : [raw]);
        continue;
      }
      if (key === "spells" && parts.length === 1) {
        const level = raw.match(
          /^(cantrips?|(?:level\s*)?[0-9](?:st|nd|rd|th)?(?:\s*level)?)\s*[:–-]\s*(.+)$/i,
        );
        const l = level?.[1]?.match(/\d/)?.[0] ?? (level ? "0" : "");
        for (const spell of (level?.[2] ?? raw).split(/,\s*/))
          emit(line, key, [spell, l, ""]);
        continue;
      }
      emit(line, key, parts);
    }
  }
  for (const e of input) field(e);
  if (input.some((e) => e.name === "Printed class heading differs from form"))
    for (const r of rows.filter((r) => r.key === "classes"))
      r.warning =
        "Printed heading differs. Check full form value against the page.";
  for (const { key, e, parts, sources } of numbered.values()) {
    if (
      !parts[0] &&
      key === "spells" &&
      parts[2] === "Off" &&
      !parts[1] &&
      !parts[3]
    )
      continue;
    const warning =
      key === "spells" && !parts[1]
        ? "Confirm the spell level and preparation."
        : undefined;
    emit(
      { ...e, name: "", origin: "", value: sources.join("\n") },
      key,
      parts,
      warning,
    );
  }
  for (const { e, parts } of weapons.values())
    attack({ ...e, value: parts.join(" | ") }, parts);
  for (const { e, parts } of slots.values()) {
    if (parts[1] === "0" && !parts[2]) parts[2] = "0";
    emit({ ...e, value: parts.join(" | ") }, "slots", parts);
  }
  for (const sub of subclasses) {
    const c = rows.filter((r) => r.key === "classes");
    if (c.length === 1 && !c[0]!.values[2]) {
      c[0]!.values[2] = sub.value;
      c[0]!.original += "\n" + sub.value;
    } else unmatched.push(sub);
  }
  return { rows, unmatched };
}

export interface Glyph {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}
// Coordinates are page-space pixels from the top left. Split at gutters
// before following section headings, otherwise columns bleed into one another.
export function pageEvidence(
  page: number,
  glyphs: Glyph[],
  widgets: Evidence[],
) {
  const out: Evidence[] = [];
  const seen = new Set<string>();
  const appearances = new Map<string, Evidence[]>();
  const literal = (s: string) => s.trim().replace(/\s+/g, " ");
  for (const w of widgets) {
    const id = [w.origin ?? w.name, w.x, w.y, w.width, w.height, w.value].join(
      "\0",
    );
    const located = w.x !== undefined && w.y !== undefined;
    if (located && seen.has(id)) continue;
    out.push(w);
    if (!located) continue;
    seen.add(id);
    for (const line of w.value.split(/\r?\n/)) {
      const key = literal(line);
      if (!key) continue;
      const matches = appearances.get(key) ?? [];
      matches.push(w);
      appearances.set(key, matches);
    }
  }
  // PDF text positions are baselines. A widget and a piece of printed
  // text can describe the same occurrence only where their boxes overlap.
  function overlaps(g: Glyph, w: Evidence) {
    if (w.x === undefined || w.y === undefined) return false;
    return (
      g.x <= w.x + (w.width ?? 0) &&
      g.x + g.width >= w.x &&
      (w.height
        ? g.y - g.height / 2 >= w.y && g.y - g.height / 2 <= w.y + w.height
        : g.y >= w.y && g.y - g.height <= w.y)
    );
  }
  function appearance(g: Glyph, value = g.text, key?: Key) {
    const matches = appearances.get(literal(value));
    if (!matches) return false;
    const i = matches.findIndex(
      (w) =>
        overlaps(g, w) &&
        (!key || !sourceKey(w.name) || sourceKey(w.name) === key),
    );
    if (i < 0) return false;
    // Consume only one occurrence. A second Mess Kit in the same section
    // is a separate item, even inside a large multiline form rectangle.
    matches.splice(i, 1);
    return true;
  }
  const lines: Glyph[] = [];
  for (const g of glyphs.slice().sort((a, b) => a.y - b.y || a.x - b.x)) {
    if (appearance(g)) continue;
    const prev = lines.at(-1);
    if (
      prev &&
      Math.abs(g.y - prev.y) < Math.max(2, g.height * 0.3) &&
      g.x >= prev.x &&
      g.x - prev.x - prev.width < Math.max(20, g.height * 2)
    ) {
      prev.text += " " + g.text;
      prev.width = g.x + g.width - prev.x;
    } else lines.push({ ...g });
  }
  const heads: { x: number; width: number; name: string; level?: string }[] =
    [];
  const used = new Set<Glyph>();
  const lastByColumn = new Map<number, Evidence>();
  const sections = new Set([
    "features",
    "inventory",
    "spells",
    "attacks",
    "actions",
    "resources",
    "slots",
    "pact",
    "traits",
    "ideals",
    "bonds",
    "flaws",
    "armor",
    "tools",
    "weapons",
    "languages",
  ]);
  // PDF.js may split one field into multiple text runs.
  const printed = lines.filter((line) => !appearance(line));
  for (const g of printed) {
    if (used.has(g)) continue;
    const text = g.text.trim(),
      label = text.replace(/:$/, "");
    const m = text.match(/^([^:]{1,48}):\s*(.+)$/);
    const stem = m?.[1] ?? label;
    const spellLevel = stem.match(
      /^(?:cantrips?|(?:level\s*)?([1-9])(?:st|nd|rd|th)?(?:\s*level)?(?:\s+spells)?)$/i,
    );
    const key = sourceKey(stem);
    const section = [...heads]
      .reverse()
      .find((h) => g.x >= h.x - 20 && g.x - h.x < Math.max(95, h.width));
    if (
      m &&
      spellLevel &&
      /^\d/.test(m[2]!) &&
      (section?.name === "slots" || section?.name === "pact")
    ) {
      out.push({ page, name: section.name, value: text });
      continue;
    }
    if (m && key && appearance(g, m[2]!, key)) continue;
    if (m && key === "classes") {
      const full = widgets.find(
        (w) =>
          sourceKey(w.name) === "classes" && w.value.trim() && overlaps(g, w),
      );
      if (full) {
        if (norm(full.value) !== norm(m[2]!))
          out.push({
            page,
            name: "Printed class heading differs from form",
            value: m[2]!,
          });
        continue;
      }
    }
    const inline = text.match(/^(.{2,29}?)\s+([+-]?\d{1,3}(?:\s*ft\.?)?)$/i);
    const descriptor = norm(stem);
    if (spellLevel || (key && sections.has(key) && !m)) {
      const head = {
        x: g.x,
        width: g.width,
        name: spellLevel ? "spells" : key!,
        level: spellLevel ? (spellLevel[1] ?? "0") : undefined,
      };
      heads.push(head);
      if (m && spellLevel)
        out.push({ page, name: "spells", value: head.level + ": " + m[2] });
    } else if (
      m &&
      (key || /^(?:proficiencies|subclass|druidcircle)/.test(descriptor))
    ) {
      out.push({ page, name: stem, value: m[2]! });
    } else if (inline && sourceKey(inline[1]!)) {
      if (appearance(g, inline[2]!, sourceKey(inline[1]!))) continue;
      out.push({ page, name: inline[1]!, value: inline[2]! });
    } else if (key) {
      const near = printed
        .filter(
          (other) =>
            other !== g &&
            !used.has(other) &&
            Math.abs(other.y - g.y) < Math.max(24, g.height * 2.5) &&
            Math.abs(other.x - g.x) < Math.max(24, g.width * 0.8) &&
            !sourceKey(other.text) &&
            !other.text.includes(":"),
        )
        .sort((a, b) => Math.abs(a.y - g.y) - Math.abs(b.y - g.y));
      if (near[0]) {
        used.add(near[0]);
        out.push({ page, name: stem, value: near[0].text });
      } else if (key === "current") out.push({ page, name: stem, value: "" });
    } else {
      const head = section;
      const previous = head && lastByColumn.get(head.x);
      if (
        head &&
        previous?.name === head.name &&
        ["traits", "ideals", "bonds", "flaws"].includes(head.name)
      )
        previous.value += "\n" + text;
      else if (
        head?.name === "features" &&
        previous?.name === "features" &&
        previous.value.includes(":") &&
        !text.includes(":") &&
        g.x > head.x + 3
      )
        previous.value += " " + text;
      else {
        const entry = {
          page,
          name: head?.name ?? "",
          value: head?.level ? head.level + ": " + text : text,
        };
        if (head) lastByColumn.set(head.x, entry);
        out.push(entry);
      }
    }
  }
  return out;
}

export function completeRows(rows: Row[]) {
  const out = [...rows];
  for (const k of ["name", "classes", ...ABILITIES] as const)
    if (!out.some((r) => r.key === k)) out.push(makeRow(k));
  return out;
}
