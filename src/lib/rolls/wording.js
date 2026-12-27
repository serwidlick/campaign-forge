/** The words of the roll card, and of results wherever they are shown. */

/** `+ 3`, `− 1` or nothing for 0. */
export function signedPart(modifier) {
  if (!modifier) return "";
  return (modifier < 0 ? " − " : " + ") + Math.abs(modifier);
}

/** "Roll initiative for Ayla", or "Perception for Ayla". */
export function askedFor(roll) {
  const what = roll.initiative ? "Roll initiative" : roll.label;
  return roll.name ? `${what} for ${roll.name}` : what;
}

export function whoSees(sees) {
  switch (sees) {
    case "everyone":
      return "Everyone at the table sees the result.";
    case "hidden":
      return "Only the GM sees the result.";
    default:
      return "You and the GM see the result.";
  }
}

/** How a total came about: "14 + 3", "14 and 8, keeping 14, + 3", or "" when
 *  there is nothing to add to the total itself. */
export function workings(result) {
  const { rolls = [], kept, modifier = 0 } = result;
  if (result.typed || !rolls.length) return "";
  if (kept !== undefined && kept !== null) {
    const mode = result.mode === "disadvantage" ? "disadvantage" : "advantage";
    const tail = modifier ? `, then${signedPart(modifier)}` : "";
    return `${rolls.join(" and ")} with ${mode}, keeping ${kept}${tail}`;
  }
  if (rolls.length === 1 && !modifier) return "";
  return rolls.join(" + ") + signedPart(modifier);
}

export const SENT_TO_GM = "Sent to the GM.";
export const BAD_TOTAL =
  "Type the whole number you rolled, with your modifier.";
export const BAD_MODIFIER = "Use a whole number from -999 to 999.";
