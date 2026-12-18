import { withAutoSlots } from "@/features/templates/dnd5e-build";
import {
  ABILITIES,
  ALIGNMENTS,
  modifier,
  passivePerception,
  proficiencyBonus,
  readSheet5e,
  shillelaghAttack,
  signed,
  spellSaveDc,
  withClasses,
  type Ability,
  type ClassLevel,
  type Sheet5e,
  type SlotRow,
} from "@/features/templates/dnd5e-model";
import { editorPatch } from "@/features/templates/sheet-save";
import { sheetPatch } from "@/lib/sheet-edits.js";
import type { Element } from "@/lib/types";
import {
  abilityName,
  fields,
  skillId,
  norm,
  single,
  splitList,
  type Row,
  type Key,
} from "./character-draft";

export function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}
export function list(v: unknown) {
  return Array.isArray(v) ? v.map(obj) : [];
}
export function describe(v: unknown): string {
  if (v == null) return "unknown";
  if (Array.isArray(v)) return v.map(describe).join(", ");
  if (typeof v === "object")
    return Object.entries(v)
      .filter(
        ([k, val]) =>
          !["id", "_fromIndex", "spellId", "itemId"].includes(k) && val !== "",
      )
      .map(([k, v]) => k + " " + describe(v))
      .join(" · ");
  return String(v);
}
function priorValue(raw: Record<string, unknown>, key: Key, level: string) {
  const casting = obj(raw.spellcasting);
  switch (key) {
    case "slots":
      return obj(casting.slots)[String(Number(level))];
    case "ability":
    case "pact":
      return casting[key];
    case "str":
    case "dex":
    case "con":
    case "int":
    case "wis":
    case "cha":
      return obj(raw.abilities)[key];
    case "max":
    case "current":
    case "temp":
      return obj(raw.hp)[key];
    case "traits":
    case "ideals":
    case "bonds":
    case "flaws":
      return obj(raw.personality)[key];
    case "cp":
    case "sp":
    case "ep":
    case "gp":
    case "pp":
      return obj(raw.currency)[key];
    case "armor":
    case "weapons":
    case "tools":
      return obj(raw.proficiencies)[key];
    case "classes":
      return raw.classes ?? [raw.class, raw.level, raw.subclass];
    default:
      return raw[key];
  }
}
const isList = (key: Key) =>
  key === "spells" ||
  key === "resources" ||
  key === "features" ||
  key === "actions" ||
  key === "attacks" ||
  key === "inventory";
const label = (key: Key) => fields[key][0];
interface Match {
  index: number;
  text: string;
  suggested?: boolean;
}
// Only the review UI can choose a saved d20 row to replace. The PDF or
// scan contributes the proposed action, never a deletion instruction.
export interface ReviewRow extends Row {
  attack?: string;
}
export interface Comparison {
  attacks?: Match[];
  savedQuantity?: number;
  current?: string;
  matches?: Match[];
  hint?: string;
  error?: string;
}
export interface Choices {
  automatic?: boolean;
  approvedPools?: string[];
  base?: Sheet5e;
  variant?: { spellId: string; itemId: string; id: string };
}
export function reviewCharacter(
  rows: ReviewRow[],
  target: Element | null,
  options: Choices = {},
) {
  const raw = obj(target?.sheet);
  const saved = options.base
    ? structuredClone(options.base)
    : readSheet5e(raw)!;
  const creatingSheet = !target || !target.sheet;
  const sheet = structuredClone(saved);
  if (creatingSheet) {
    sheet.speed = "";
    sheet.spellcasting.slotsAuto = false;
  }
  const comparisons = new Map<string, Comparison>();
  const errors: string[] = [],
    warnings: string[] = [];
  const seen = new Set<string>(),
    claimed = new Set<string>();
  const classes: ClassLevel[] = [];
  const replacedAttacks = new Set<number>();
  const poolChanges: string[] = [];
  function confirmPool(message: string) {
    warnings.push(message);
    poolChanges.push(message);
    if (!options.approvedPools?.includes(message))
      errors.push("Confirm each pool change or keep the saved counts.");
  }
  const classRows = rows.filter((r) => r.key === "classes" && !r.skip);
  let name = target?.name ?? "",
    passive: number | undefined,
    dc: number | undefined;
  const occurrences = new Map<string, number>();
  const pending: { spellId?: string; name: string }[] = [];
  // Pick from the original list only. A newly appended duplicate is a
  // separate physical entry, even when all its printed values are identical.
  for (const row of rows) {
    const { key, id } = row;
    const [a = "", b = "", c = "", d = "", e = "", f = "", g = ""] =
      row.values.map((x) => x.trim());
    const info: Comparison = {};
    comparisons.set(id, info);
    const before = key === "name" ? target?.name : priorValue(raw, key, a);
    function matchesByName(items: Record<string, unknown>[]): Match[] {
      return items.flatMap((v, i) =>
        typeof v.name === "string" && norm(v.name) === norm(a)
          ? [{ index: i, text: describe(v) }]
          : [],
      );
    }
    let index = -1;
    if (target && isList(key)) {
      const source = key === "spells" ? obj(raw.spellcasting).spells : raw[key];
      const rawRows = list(source);
      const occurrenceKey = key + "-" + norm(a);
      const occurrence = occurrences.get(occurrenceKey) ?? 0;
      occurrences.set(occurrenceKey, occurrence + 1);
      const matches = matchesByName(rawRows);
      if (matches.length > 1) {
        const similar = matches.filter(({ index }) => {
          const item = rawRows[index]!;
          return (
            key === "inventory" &&
            (!b || row.assumedQuantity || String(item.qty) === b) &&
            (!d || item.notes === d) &&
            (!c || item.weight === c)
          );
        });
        const hint = similar.length === 1 ? similar[0] : matches[occurrence];
        if (hint) hint.suggested = true;
      }
      info.matches = matches;
      const selected =
        matches.find((m) => String(m.index) === row.match) ??
        (row.match !== "new" && matches.length === 1 ? matches[0] : undefined);
      index = selected?.index ?? -1;
      if (key === "inventory" && row.assumedQuantity && b === "1")
        info.savedQuantity = saved.inventory[index]?.qty;
      info.current = selected?.text;
      if (matches.length > 1 && row.match !== "new" && !selected)
        info.hint = "Choose a saved row or add a separate entry.";
    } else if (target && before !== undefined) info.current = describe(before);
    if (row.skip) continue;
    const fail = (message: string) => {
      info.error ??= message;
    };
    function number(value: string, min = 0, max = 1_000_000) {
      if (!/^\d+$/.test(value) || +value < min || +value > max) {
        fail("Enter a whole number from " + min + " to " + max + ".");
        return min;
      }
      return +value;
    }
    function pool(
      max: string,
      used: string,
      prior: unknown,
      baseline: SlotRow | null | undefined,
    ): SlotRow {
      const previous = obj(prior);
      // The display reader clamps malformed counts. Diff reviewed cells against
      // their written counts so a correction to the displayed limit still saves.
      if (baseline) {
        if (typeof previous.max === "number") baseline.max = previous.max;
        if (typeof previous.used === "number") baseline.used = previous.used;
      }
      const capacity = number(max || String(previous.max ?? ""), 0, 999);
      const spent = number(used || String(previous.used ?? ""), 0, capacity);
      if (!info.error)
        info.hint = capacity - spent + " remaining of " + capacity;
      return { max: capacity, used: spent };
    }
    function upsert<T extends { id: string; name: string }>(
      items: T[],
      fields: Partial<T> & { name: string },
    ) {
      const old = items[index];
      const next = { ...old, id: old?.id ?? id, ...fields } as T;
      if (old) items[index] = next;
      else items.push(next);
      return next;
    }
    if (info.hint) fail(info.hint);
    function claim(group: Key, at: number) {
      const match = group + "-" + at;
      if (claimed.has(match))
        fail(
          "Already matched. Choose a different row or add a separate entry.",
        );
      claimed.add(match);
    }
    if (index >= 0) claim(key, index);
    if (single(key) || key === "slots") {
      const unique = key === "slots" ? key + Number(a) : key;
      if (seen.has(unique)) fail("Choose only one value.");
      seen.add(unique);
    }
    if (!a && key !== "current") fail("Fill in the value or omit this row.");
    switch (key) {
      case "name":
        if (!target) {
          name = a;
          if (/[\r\n]/.test(a)) fail("Use a single line for the name.");
        }
        break;
      case "classes": {
        if (/[…/+,;\d()]|\.$/.test(a))
          fail("Complete the class name. Use one row per class.");
        if (/…|\.\.\./.test(c)) fail("Complete the subclass name.");
        const existing = saved.classes.find(
          (row) => norm(row.name) === norm(a),
        );
        classes.push({
          name: a,
          level: number(b, 1, 20),
          subclass: c || existing?.subclass || "",
        });
        break;
      }
      case "str":
      case "dex":
      case "con":
      case "int":
      case "wis":
      case "cha":
        sheet.abilities[key] = number(a, 1, 30);
        if (creatingSheet || sheet.abilities[key] !== saved.abilities[key])
          sheet.abilitiesFinal = true;
        break;
      case "alignment":
        sheet.alignment = ALIGNMENTS.find((v) => norm(v) === norm(a)) ?? a;
        break;
      case "species":
      case "background":
      case "senses":
      case "languages":
      case "speed":
        sheet[key] = a;
        break;
      case "ac":
        sheet.ac = number(a);
        break;
      case "current":
      case "temp":
      case "max":
        if (a) sheet.hp[key] = number(a);
        else if (sheet.hp[key] !== null) info.hint = "Blank keeps saved HP.";
        break;
      case "traits":
      case "ideals":
      case "bonds":
      case "flaws":
        sheet.personality[key] = a;
        break;
      case "cp":
      case "sp":
      case "ep":
      case "gp":
      case "pp":
        sheet.currency[key] = number(a, 0, 1_000_000_000);
        break;
      case "saves": {
        const abilities = splitList(a).map(abilityName);
        if (abilities.includes("")) fail("Use ability names or abbreviations.");
        sheet.saves = abilities.filter((x): x is Ability => !!x);
        break;
      }
      case "skills":
      case "expertise": {
        const skills = splitList(a).map(skillId);
        if (skills.includes(undefined)) fail("Check the skill names.");
        sheet[key] = skills.filter((x): x is string => !!x);
        break;
      }
      case "tools":
      case "weapons":
      case "armor":
        sheet.proficiencies[key] = splitList(a);
        break;
      case "passive":
        passive = number(a);
        break;
      case "dc":
        dc = number(a, 1, 999);
        break;
      case "ability":
        sheet.spellcasting.ability = abilityName(a);
        if (!sheet.spellcasting.ability)
          fail("Use an ability name or abbreviation.");
        break;
      case "slots": {
        sheet.spellcasting.slotsAuto = false;
        const level = number(a, 1, 9);
        sheet.spellcasting.slots[level] = pool(
          b,
          c,
          before,
          saved.spellcasting.slots[level],
        );
        break;
      }
      case "pact":
        sheet.spellcasting.slotsAuto = false;
        sheet.spellcasting.pact = {
          level: number(a, 1, 5),
          ...pool(b, c, before, saved.spellcasting.pact),
        };
        break;
      case "resources": {
        const recovery =
          d.toLowerCase() || sheet.resources[index]?.recovery || "manual";
        if (
          recovery !== "manual" &&
          recovery !== "short" &&
          recovery !== "long"
        )
          fail("Choose how to restore uses.");
        else {
          const poolBefore = list(raw.resources)[index];
          const next = pool(b, c, poolBefore, saved.resources[index]);
          if (
            poolBefore &&
            (Number(poolBefore.max) > next.max ||
              Number(poolBefore.used) !== next.used ||
              sheet.resources[index]?.recovery !== recovery)
          )
            confirmPool(
              "Tracker #" +
                (index + 1) +
                " · saved " +
                describe(poolBefore) +
                " · proposed " +
                describe({ ...next, recovery }),
            );
          upsert(sheet.resources, { name: a, ...next, recovery });
        }
        break;
      }
      case "spells": {
        const known = c.toLowerCase();
        const prepared = /^(yes|true|x|on|prepared)$/.test(known)
          ? true
          : /^(no|false|off|unprepared)$/.test(known)
            ? false
            : null;
        if (prepared === null && known && known !== "unknown")
          fail("Choose prepared, unprepared or unknown.");
        const existing = sheet.spellcasting.spells[index];
        upsert(sheet.spellcasting.spells, {
          name: a,
          level: number(b || String(existing?.level ?? ""), 0, 9),
          prepared: prepared ?? existing?.prepared ?? null,
          notes: d || existing?.notes || "",
        });
        break;
      }
      case "features":
        upsert(sheet.features, {
          name: a,
          source: b || sheet.features[index]?.source || "",
          notes: c || sheet.features[index]?.notes || "",
        });
        break;
      case "inventory":
        upsert(sheet.inventory, {
          name: a,
          qty:
            info.savedQuantity ??
            number(b || String(sheet.inventory[index]?.qty ?? "")),
          weight: c || sheet.inventory[index]?.weight || "",
          notes: d || sheet.inventory[index]?.notes || "",
        });
        break;
      case "attacks": {
        if (!/^[+-]?\d+$/.test(b))
          fail("Use the written total, or change this to an action.");
        pending.push(
          upsert(sheet.attacks, {
            name: a,
            bonus: b,
            bonusMode: "total",
            kind: sheet.attacks[index]?.kind ?? "",
            damage: c || sheet.attacks[index]?.damage || "",
            notes: d || sheet.attacks[index]?.notes || "",
          }),
        );
        break;
      }
      case "actions": {
        const existing = saved.actions[index];
        info.attacks = matchesByName(list(raw.attacks));
        const replace = info.attacks.find(
          (m) => String(m.index) === row.attack,
        );
        if (info.attacks.length && !replace && row.attack !== "keep")
          fail("Choose whether to replace the saved d20 attack.");
        if (replace) {
          claim("attacks", replace.index);
          replacedAttacks.add(replace.index);
        }
        const attack = replace && saved.attacks[replace.index];
        const resolution = b || existing?.resolution;
        const save = abilityName(c || existing?.saveAbility || "");
        const effect = e || existing?.effect || "";
        const formula = f || existing?.formula || attack?.damage || "";
        if (
          resolution !== "save" &&
          resolution !== "direct" &&
          resolution !== "info"
        )
          fail("Choose a resolution.");
        else if (effect !== "" && effect !== "damage" && effect !== "healing")
          fail("Choose the effect.");
        else if (resolution === "save" && !save)
          fail("Choose the target save ability.");
        else if (resolution === "direct" && (!effect || !formula))
          fail("Choose damage or healing and enter the formula.");
        else {
          const action = upsert(sheet.actions, {
            name: a,
            resolution,
            saveAbility: resolution === "save" ? save : "",
            dc:
              resolution === "save"
                ? d
                  ? number(d, 1, 999)
                  : (existing?.dc ?? null)
                : null,
            effect,
            formula,
            notes: g || existing?.notes || attack?.notes || "",
          });
          if (attack) {
            // The host binds legacy indexes within their original list only.
            // Reuse a stable ID when possible, never an attack's _fromIndex.
            if (
              !existing &&
              /^[a-f0-9]{8}$/i.test(attack.id) &&
              !sheet.actions.some((other) => other.id === attack.id)
            )
              action.id = attack.id;
            if (attack.itemId) action.itemId ??= attack.itemId;
            if (attack.spellId) action.spellId ??= attack.spellId;
          }
          pending.push(action);
        }
        break;
      }
    }
    if (info.error) errors.push(label(key) + " · " + info.error);
  }
  // Keep saved indexes stable while matching the other rows.
  if (replacedAttacks.size)
    sheet.attacks = sheet.attacks.filter((_, i) => !replacedAttacks.has(i));
  if (creatingSheet) {
    if (!classes.length || !name || !ABILITIES.every((a) => seen.has(a)))
      errors.push(
        "Enter a name, ordered classes and all six final ability scores.",
      );
  }
  if (classRows.length) {
    if (classes.reduce((sum, c) => sum + c.level, 0) > 20)
      errors.push("The total level cannot exceed 20.");
    if (new Set(classes.map((c) => norm(c.name))).size !== classes.length)
      errors.push("Combine repeated class rows and confirm their level.");
    const changed = JSON.stringify(sheet.classes) !== JSON.stringify(classes);
    Object.assign(sheet, withClasses(sheet, classes));
    if (changed) sheet.spellcasting.slotsAuto = false;
  }
  for (const row of pending) {
    const spells = sheet.spellcasting.spells.filter(
      (s) => norm(s.name) === norm(row.name),
    );
    if (spells.length === 1 && !row.spellId) row.spellId = spells[0]!.id;
    if (spells.length > 1)
      warnings.push(
        row.name + " has more than one spell match. Check links in the sheet.",
      );
  }
  for (const action of sheet.actions) {
    if (
      action.resolution === "save" &&
      !action.dc &&
      !sheet.spellcasting.ability &&
      pending.includes(action)
    )
      errors.push(action.name + " needs a fixed DC or a casting ability.");
  }
  const calc = withAutoSlots({
    ...sheet,
    spellcasting: { ...sheet.spellcasting, slotsAuto: true },
  });
  const auto = calc.spellcasting;
  const savedCasting = obj(raw.spellcasting);
  const pools: string[] = [];
  function compare(
    title: string,
    prior: unknown,
    pool: SlotRow | undefined | null,
    calculated: SlotRow | undefined | null,
    selected: boolean,
  ) {
    if (prior === undefined && !pool && !calculated) return;
    const before = obj(prior);
    const remaining = pool ? pool.max - pool.used : null;
    const reduced =
      Number(before.max) > Number(pool?.max ?? 0) ||
      Number(before.max) > Number(calculated?.max ?? 0);
    const line =
      title +
      " · " +
      (prior != null ? "saved " + describe(prior) + " · " : "") +
      "manual " +
      describe(pool ?? "absent") +
      (remaining === null ? "" : " · " + remaining + " remaining") +
      " · class maximum " +
      (calculated?.max ?? 0);
    pools.push(line);
    const next = options.automatic ? calculated : pool;
    if (
      (selected || options.automatic) &&
      prior != null &&
      (!next ||
        Number(before.max) > next.max ||
        Number(before.used ?? 0) !== next.used ||
        ("level" in next && Number(before.level) !== next.level))
    ) {
      confirmPool(
        title +
          " · saved " +
          describe(prior) +
          " · proposed " +
          describe(next ?? "absent"),
      );
    } else if (reduced) warnings.push("Check reduced capacity. " + line);
  }
  for (let l = 1; l <= 9; l++)
    compare(
      "Level " + l,
      obj(savedCasting.slots)[l],
      sheet.spellcasting.slots[l],
      auto.slots[l],
      seen.has("slots" + l),
    );
  compare(
    "Pact Magic",
    savedCasting.pact,
    sheet.spellcasting.pact,
    auto.pact,
    seen.has("pact"),
  );
  if (options.automatic) {
    if (rows.some((r) => !r.skip && (r.key === "slots" || r.key === "pact")))
      errors.push(
        "Omit written slot rows before switching to automatic slots.",
      );
    if (
      Object.entries(obj(savedCasting.slots)).some(
        ([l, s]) => Number(obj(s).used ?? 0) !== (auto.slots[l]?.used ?? 0),
      ) ||
      Number(obj(savedCasting.pact).used ?? 0) !== (auto.pact?.used ?? 0)
    )
      errors.push(
        "Reconcile spent slots in manual mode before switching to automatic slots.",
      );
    sheet.spellcasting = auto;
  }
  // Derived values are comparisons only.
  const pp = passivePerception(sheet),
    save = sheet.spellcasting.ability ? spellSaveDc(sheet) : null;
  if (passive != null && passive !== pp)
    warnings.push(
      "Written passive Perception " +
        passive +
        " differs from calculated " +
        pp +
        ". Check Wisdom and skills.",
    );
  if (dc != null && dc !== save)
    warnings.push(
      "Written spell save DC " +
        dc +
        " differs from calculated " +
        (save ?? "unknown") +
        ". Check the casting ability.",
    );
  for (const attack of sheet.attacks) {
    if (!pending.includes(attack)) continue;
    const ranged =
      proficiencyBonus(sheet.level) + modifier(sheet.abilities.dex);
    if (
      /crossbow|shortbow|longbow|ranged/i.test(
        attack.name + " " + attack.notes,
      ) &&
      Number(attack.bonus) !== ranged
    )
      warnings.push(
        attack.name +
          " keeps " +
          attack.bonus +
          ". Generic ranged is " +
          signed(ranged) +
          ".",
      );
    const dice = attack.damage.match(/^(\d+d\d+)\s*([+-]\s*\d+)/i);
    if (
      dice &&
      Number(dice[2]!.replaceAll(" ", "")) !== modifier(sheet.abilities.str) &&
      /quarterstaff|melee/i.test(attack.name + " " + attack.notes)
    )
      warnings.push(
        attack.name +
          " keeps " +
          attack.damage +
          ". Strength suggests " +
          dice[1] +
          signed(modifier(sheet.abilities.str)) +
          ".",
      );
  }
  if (options.variant) {
    const { spellId, itemId, id } = options.variant;
    const variant = sheet.spellcasting.spells.some(
      (s) => s.id === spellId && norm(s.name) === "shillelagh",
    )
      ? shillelaghAttack(sheet, spellId, itemId)
      : null;
    if (!variant)
      errors.push("Select a weapon, Shillelagh and a casting ability.");
    else if (
      !sheet.attacks.some((a) => a.spellId === spellId && a.itemId === itemId)
    )
      sheet.attacks.push({ ...variant, id });
  }
  const patch = creatingSheet
    ? sheetPatch({}, sheet)
    : editorPatch(saved, sheet);
  // Typed readers may project a default value equal to the approved
  // correction. Ensure explicitly confirmed scores and class mirrors are
  // recorded even when the corresponding raw field was missing or stale.
  if (!creatingSheet) {
    const ensure = (path: string[], value: unknown) => {
      if (!patch.changes.some((c) => c.path.join(".") === path.join(".")))
        patch.changes.push({ path, value });
    };
    for (const a of ABILITIES)
      if (seen.has(a) && obj(raw.abilities)[a] !== sheet.abilities[a])
        ensure(["abilities", a], sheet.abilities[a]);
    if (classes.length) {
      if (!Array.isArray(raw.classes) || !raw.classes.length)
        ensure(["classes"], classes);
      for (const k of ["class", "subclass", "level"] as const)
        if (raw[k] !== sheet[k]) ensure([k], sheet[k]);
    }
  }
  return {
    sheet,
    name,
    patch,
    comparisons,
    errors,
    warnings,
    pools,
    poolChanges,
    passive: pp,
    dc: save,
    auto,
  };
}
