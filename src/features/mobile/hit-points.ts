import type { Sheet5e } from "@/features/templates/dnd5e-model";
import { restResources } from "@/lib/sheet-5e.js";

type HitPoints = Sheet5e["hp"];

/** Hit points now; a sheet that never said is taken to be unhurt. */
export function hpNow(hp: HitPoints): number {
  return hp.current ?? hp.max ?? 0;
}

/** Temporary hit points go first. */
export function damaged(hp: HitPoints, amount: number): HitPoints {
  const temp = hp.temp ?? 0;
  const soaked = Math.min(Math.max(0, temp), amount);
  return {
    ...hp,
    temp: temp > 0 ? temp - soaked || null : hp.temp,
    current: Math.max(0, hpNow(hp) - (amount - soaked)),
  };
}

export function healed(hp: HitPoints, amount: number): HitPoints {
  return {
    ...hp,
    // Someone the GM put above their maximum stays there.
    current: Math.max(
      hpNow(hp),
      Math.min(hp.max ?? Infinity, hpNow(hp) + amount),
    ),
  };
}

/** A quarter or less left. */
export function isLow(current: number | null, max: number | null): boolean {
  return current !== null && max !== null && max > 0 && current <= max / 4;
}

/**
 * What a rest gives back. Short: whatever recovers on a short rest, and pact
 * slots. Long: that and what recovers on a long one, every spell slot and all
 * hit points. Hit dice, exhaustion and conditions are left to the player.
 */
export function rested(sheet: Sheet5e, rest: "short" | "long"): Sheet5e {
  const { hp, spellcasting: magic } = sheet;
  const long = rest === "long";
  return {
    ...sheet,
    resources: restResources(sheet.resources, rest),
    spellcasting: {
      ...magic,
      slots: long
        ? Object.fromEntries(
            Object.entries(magic.slots).map(([level, row]) => [
              level,
              { ...row, used: 0 },
            ]),
          )
        : magic.slots,
      pact: magic.pact && { ...magic.pact, used: 0 },
    },
    hp: long && hp.max !== null ? { ...hp, current: hp.max, temp: null } : hp,
  };
}

/** What a bar or ring of hit points is drawn in. */
export function hpColour(current: number | null, max: number | null): string {
  return isLow(current, max) ? "var(--phone-low)" : "var(--color-ember-500)";
}
