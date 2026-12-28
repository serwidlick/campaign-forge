// Dice shared by any screen that rolls. Plain JavaScript without imports, so
// the host can serve it to the phone page unbundled, as it does sheet-5e.js.

const RANGE = 2 ** 32;
const FORMULA = /^(\d{0,2})d(\d{1,4})(?:\s*([+\-−])\s*(\d{1,4}))?$/i;
// "d" and a number or percent sign, where a GM clearly meant dice.
const DICE_LIKE = /^\d*\s*d\s*(?:\d+|%)(?:\s*[+\-−×x*]\s*\d*)?$/i;

/** @returns {number} An unbiased whole number from 0 to 2^32 - 1. */
function cryptoUint32() {
  return globalThis.crypto.getRandomValues(new Uint32Array(1))[0];
}

/**
 * An unbiased whole number from 0 to max - 1. 2^32 is rarely a multiple of
 * max, so draws from the short final bucket are thrown away.
 */
export function randomInt(max, source = cryptoUint32) {
  if (!Number.isInteger(max) || max < 1 || max > RANGE)
    throw new RangeError("Choose a whole number from 1 to 2^32.");
  const limit = RANGE - (RANGE % max);
  let draw;
  do draw = source();
  while (draw >= limit);
  return draw % max;
}

/** Reads `d6` or `2d6+1`. Null when it is not a formula this app can roll. */
export function parseDice(text) {
  const match = FORMULA.exec(text.trim());
  if (!match) return null;
  const count = match[1] === "" ? 1 : Number(match[1]);
  const sides = Number(match[2]);
  if (count < 1 || count > 20 || sides < 2 || sides > 1000) return null;
  // A d66 is two d6 read as tens and ones, never a 66-sided die.
  if (sides === 66) return null;
  const amount = Number(match[4] ?? 0);
  const modifier = amount === 0 ? 0 : match[3] === "+" ? amount : -amount;
  const sign = modifier < 0 ? "-" : "+";
  return {
    count,
    sides,
    modifier,
    min: count + modifier,
    max: count * sides + modifier,
    text: `${count === 1 ? "" : count}d${sides}${modifier ? sign + Math.abs(modifier) : ""}`,
  };
}

/** Why something that looks like dice cannot be rolled, or null. */
export function diceProblem(text) {
  const formula = text.trim();
  if (!DICE_LIKE.test(formula) || parseDice(formula)) return null;
  if (/^\d*\s*d\s*66(?!\d)/i.test(formula)) return "d66 is not supported yet.";
  return `${formula} cannot be rolled. Use 1 to 20 dice with 2 to 1,000 sides, such as 2d6+1.`;
}

/** Rolls a parsed formula. */
export function rollFormula(dice, source = cryptoUint32) {
  const rolls = Array.from(
    { length: dice.count },
    () => 1 + randomInt(dice.sides, source),
  );
  return { rolls, total: rolls.reduce((sum, n) => sum + n, dice.modifier) };
}
