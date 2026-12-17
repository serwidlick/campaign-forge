import type {
  Ability,
  Action,
  Attack,
  AttackKind,
  ClassLevel,
  Resource,
  RollFormula,
  Sheet5e,
} from "@/features/templates/dnd5e-model";

export const ABILITY_NAMES: Record<Ability, string>;
export function characterLevel(sheet: Pick<Sheet5e, "classes">): number;
export function classSummary(classes: ClassLevel[]): string;
export function sheetSummary(sheet: Sheet5e): string;
export function modifier(score: number): number;
export function proficiencyBonus(level: number): number;
export function passivePerception(sheet: Sheet5e): number;
export function attackAbility(sheet: Sheet5e, kind: AttackKind): Ability | null;
export function parseBonus(s: string): number | null;
export function attackRoll(sheet: Sheet5e, attack: Attack): RollFormula;
export function actionGuide(
  sheet: Sheet5e,
  action: Action,
): { instruction: string; effect: string; canRoll: boolean };
export function rollHealing(action: Action): number | null;
export function restResources(
  resources: Resource[],
  rest: "short" | "long",
): Resource[];
export function rollDice(count: number, sides: number): number[];
