import type catalogue from "../visual-presets.json";

export function validRecipe(
  recipe: unknown,
  settings: typeof catalogue.settings,
  editing?: boolean,
): boolean;
