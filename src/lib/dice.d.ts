/** Returns a whole number from 0 to 2^32 - 1. */
export type RandomSource = () => number;

export interface Dice {
  count: number;
  sides: number;
  modifier: number;
  /** Lowest and highest total. */
  min: number;
  max: number;
  /** The formula in its shortest form, such as `2d6+1`. */
  text: string;
}

export function randomInt(max: number, source?: RandomSource): number;
export function parseDice(text: string): Dice | null;
export function diceProblem(text: string): string | null;
export function rollFormula(
  dice: Dice,
  source?: RandomSource,
): { rolls: number[]; total: number };
