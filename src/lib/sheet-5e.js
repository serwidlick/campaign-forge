// Pure helpers shared by the React editor and the phone page. The latter
// receives this module directly from the Rust host, without a bundler.
export const ABILITY_NAMES = {
  str: "Strength",
  dex: "Dexterity",
  con: "Constitution",
  int: "Intelligence",
  wis: "Wisdom",
  cha: "Charisma",
};

const text = (value) => (typeof value === "string" ? value.trim() : "");
const level = (n) =>
  Number.isFinite(n) ? Math.max(1, Math.min(20, Math.round(n))) : 1;
const isRow = (row) => !!row && typeof row === "object" && !Array.isArray(row);

function classRows(sheet) {
  const rows = Array.isArray(sheet?.classes) ? sheet.classes.filter(isRow) : [];
  if (rows.length) return rows;
  return [
    { name: sheet?.class, subclass: sheet?.subclass, level: sheet?.level },
  ];
}

export function characterLevel(sheet) {
  return level(classRows(sheet).reduce((sum, c) => sum + level(c.level), 0));
}

export function classSummary(classes) {
  const rows = classes.filter((c) => text(c.name));
  return rows
    .map((c) =>
      [
        text(c.name),
        rows.length > 1 ? level(c.level) : "",
        text(c.subclass) ? "(" + text(c.subclass) + ")" : "",
      ]
        .filter(Boolean)
        .join(" "),
    )
    .join(" / ");
}

export function sheetSummary(sheet) {
  return [
    "Level " + characterLevel(sheet),
    text(sheet?.species),
    classSummary(classRows(sheet)),
  ]
    .filter(Boolean)
    .join(" ");
}

export function modifier(score) {
  return Number.isFinite(score) ? Math.floor((score - 10) / 2) : 0;
}

export function proficiencyBonus(level) {
  return 2 + Math.floor((Math.max(1, level) - 1) / 4);
}

export function passivePerception(sheet) {
  const proficient = (list) =>
    Array.isArray(list) && list.includes("perception");
  const times = proficient(sheet.expertise)
    ? 2
    : proficient(sheet.skills)
      ? 1
      : 0;
  return (
    10 +
    modifier(sheet.abilities?.wis) +
    times * proficiencyBonus(characterLevel(sheet))
  );
}

function castingAbility(sheet) {
  const ab = sheet.spellcasting?.ability;
  return Object.hasOwn(ABILITY_NAMES, ab) ? ab : null;
}

export function attackAbility(sheet, kind) {
  switch (kind) {
    case "melee":
    case "thrown":
      return "str";
    case "finesse":
    case "ranged":
      return "dex";
    case "spell":
      return castingAbility(sheet);
    default:
      return null;
  }
}

export function parseBonus(s) {
  const match = /^\s*([+-]?)\s*(\d+)/.exec(text(s));
  if (!match) return null;
  const n = Number(match[2]);
  return Number.isSafeInteger(n) ? (match[1] === "-" ? -n : n) : null;
}

// A total is already inclusive of proficiency, ability and equipment.
// Absent bonusMode keeps the legacy meaning of both typed and named kinds.
export function attackRoll(sheet, attack) {
  const bonus = parseBonus(attack.bonus);
  if (!attack.kind || attack.bonusMode === "total") {
    return {
      die: "1d20",
      parts: bonus === null ? [] : [{ value: bonus, label: "" }],
    };
  }
  const parts = [
    { value: proficiencyBonus(characterLevel(sheet)), label: "prof" },
  ];
  const ability = attackAbility(sheet, attack.kind);
  if (ability)
    parts.push({ value: modifier(sheet.abilities?.[ability]), label: ability });
  if (bonus !== null && bonus !== 0)
    parts.push({ value: bonus, label: "extra" });
  return { die: "1d20", parts };
}

function healingDice(action) {
  if (action.resolution !== "direct" || action.effect !== "healing")
    return null;
  const match =
    /^(10|[1-9])d(4|6|8|10|12|20|100)(?:\s*([+-])\s*(\d{1,3}))?$/i.exec(
      text(action.formula),
    );
  if (!match) return null;
  return {
    count: Number(match[1]),
    sides: Number(match[2]),
    bonus: (match[3] === "-" ? -1 : 1) * Number(match[4] ?? 0),
  };
}

export function actionGuide(sheet, action) {
  let instruction = "";
  if (action.resolution === "save") {
    const cast = castingAbility(sheet);
    const dc =
      Number.isInteger(action.dc) && action.dc > 0
        ? action.dc
        : cast && Number.isFinite(sheet.abilities?.[cast])
          ? 8 +
            proficiencyBonus(characterLevel(sheet)) +
            modifier(sheet.abilities[cast])
          : null;
    const ability = Object.hasOwn(ABILITY_NAMES, action.saveAbility)
      ? ABILITY_NAMES[action.saveAbility]
      : "";
    instruction =
      dc && ability
        ? "Target makes a DC " + dc + " " + ability + " save"
        : [
            "Target makes a",
            ability,
            "saving throw",
            dc ? "(DC " + dc + ")" : "(DC unknown)",
          ]
            .filter(Boolean)
            .join(" ");
  }
  const label =
    action.effect === "healing"
      ? "Healing"
      : action.effect === "damage"
        ? "Damage"
        : "";
  const effect =
    action.resolution === "info"
      ? ""
      : [label, text(action.formula)].filter(Boolean).join(" ");
  return { instruction, effect, canRoll: !!healingDice(action) };
}

export function rollHealing(action) {
  const dice = healingDice(action);
  if (!dice) return null;
  return rollDice(dice.count, dice.sides).reduce(
    (sum, n) => sum + n,
    dice.bonus,
  );
}

export function restResources(resources, rest) {
  return resources.map((row) =>
    isRow(row) &&
    (row.recovery === "short" || (row.recovery === "long" && rest === "long"))
      ? { ...row, used: 0 }
      : row,
  );
}

// Reject the short final bucket to give every face the same probability.
export function rollDice(count, sides) {
  if (
    !Number.isInteger(count) ||
    count < 1 ||
    count > 10 ||
    ![4, 6, 8, 10, 12, 20, 100].includes(sides)
  )
    throw new RangeError("Choose 1–10 standard dice.");
  const limit = 256 - (256 % sides);
  const rolls = [];
  const samples = new Uint8Array(count);
  while (rolls.length < count) {
    globalThis.crypto.getRandomValues(samples);
    for (const n of samples) {
      if (n < limit) rolls.push(1 + (n % sides));
      if (rolls.length === count) break;
    }
  }
  return rolls;
}
