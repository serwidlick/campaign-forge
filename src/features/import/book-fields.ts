import { z } from "zod";
import { ABILITIES } from "@/features/templates/dnd5e-model";
import { makeRow, type Key, type Row } from "./character-draft";
import { obj, list } from "./character-review";

const text = z.string().max(4000);
const count = z.number().int().min(0).max(1_000_000);
const entries = z.array(z.object({ name: text, text })).max(100);
const ability = z.number().int().min(1).max(30);
const creature = z
  .object({
    size: text,
    type: text,
    alignment: text,
    ac: count.nullable(),
    acNote: text,
    hp: count.nullable(),
    hpFormula: text,
    speed: text,
    abilities: z
      .object({
        str: ability,
        dex: ability,
        con: ability,
        int: ability,
        wis: ability,
        cha: ability,
      })
      .partial(),
    saves: text,
    skills: text,
    vulnerabilities: text,
    resistances: text,
    immunities: text,
    conditionImmunities: text,
    senses: text,
    languages: text,
    cr: text,
    traits: entries,
    actions: entries,
    bonusActions: entries,
    reactions: entries,
    legendary: entries,
  })
  .partial();

// The only structured field a normal book import may write. Strip nested
// identifiers too. Character evidence goes solely to the review UI.
export function bookFields(kind: string, fields: unknown) {
  if (kind !== "creature") return;
  const result = creature.safeParse(obj(fields).statblock);
  if (!result.success || !Object.keys(result.data).length) return;
  return { statblock: result.data };
}
export function characterEvidence(sheet: unknown, page: number) {
  const rows: Row[] = [];
  const raw = obj(sheet),
    sc = obj(raw.spellcasting);
  function emit(key: Key, ...values: unknown[]) {
    const cells = values.map((v) =>
      Array.isArray(v) && v.every((x) => typeof x === "string")
        ? v.join(", ")
        : ["string", "number", "boolean"].includes(typeof v)
          ? String(v)
          : "",
    );
    if (!cells.some(Boolean)) return;
    if (rows.length >= 600 || cells.some((c) => c.length > 4000))
      throw new Error("Too much character data for a single review.");
    rows.push(
      makeRow(
        key,
        cells,
        page,
        cells.join(" · "),
        "Book suggestion. Check the source.",
      ),
    );
  }
  for (const k of [
    "species",
    "background",
    "alignment",
    "speed",
    "senses",
    "languages",
    "ac",
    "saves",
    "skills",
    "expertise",
  ] as const)
    emit(k, raw[k]);
  for (const k of ABILITIES) emit(k, obj(raw.abilities)[k]);
  for (const k of ["max", "current", "temp"] as const) emit(k, obj(raw.hp)[k]);
  for (const k of ["traits", "ideals", "bonds", "flaws"] as const)
    emit(k, obj(raw.personality)[k]);
  for (const k of ["cp", "sp", "ep", "gp", "pp"] as const)
    emit(k, obj(raw.currency)[k]);
  for (const k of ["armor", "weapons", "tools"] as const)
    emit(k, obj(raw.proficiencies)[k]);
  if (!list(raw.classes).length)
    emit("classes", raw.class, raw.level, raw.subclass);
  for (const c of list(raw.classes))
    emit("classes", c.name, c.level, c.subclass);
  for (const r of list(raw.features))
    emit("features", r.name, r.source, r.notes);
  for (const r of list(raw.inventory))
    emit("inventory", r.name, r.qty, r.weight, r.notes);
  for (const r of list(raw.resources))
    emit("resources", r.name, r.max, r.used, r.recovery);
  for (const r of list(raw.attacks))
    emit(
      "attacks",
      r.name,
      r.bonusMode === "extra" ? undefined : r.bonus,
      r.damage,
      r.notes,
    );
  for (const r of list(raw.actions))
    emit(
      "actions",
      r.name,
      r.resolution,
      r.saveAbility,
      r.dc,
      r.effect,
      r.formula,
      r.notes,
    );
  emit("ability", sc.ability);
  for (const r of list(sc.spells))
    emit("spells", r.name, r.level, r.prepared, r.notes);
  for (const [level, v] of Object.entries(obj(sc.slots)))
    if (/^[1-9]$/.test(level)) emit("slots", level, obj(v).max, obj(v).used);
  const pact = obj(sc.pact);
  emit("pact", pact.level, pact.max, pact.used);
  return rows;
}
