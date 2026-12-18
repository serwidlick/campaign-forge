import type { Scene, SceneItem } from "@/features/scenes/model";

export type SceneChange =
  | { id: string; kind: "progress"; step: number | "reset" }
  | { id: string; kind: "dice"; dice?: SceneItem["dice"] }
  | { id: string; kind: "caption"; text: string }
  | { id: string; kind: "date"; sourceId: string | null }
  | { id: string; kind: "hide" | "reveal" }
  | { id: string; kind: "replace"; replacement: string };

// Resolve each intent against the last confirmed picture. A captured scene
// from the button's render would undo intervening pans and tracker steps.
export function applyChange(scene: Scene, action: SceneChange): Scene {
  const current = scene.items.find((item) => item.id === action.id);
  const invalid = new Error(
    "This layer changed or is locked. Check the picture again.",
  );
  if (
    !current ||
    current.locked ||
    !!current.hidden !== (action.kind === "reveal")
  )
    throw invalid;
  let next: SceneItem;
  let replacement: SceneItem | undefined;
  switch (action.kind) {
    case "progress": {
      if (current.kind !== "progress") throw invalid;
      const { value, total } = current.progress ?? { value: 0, total: 6 };
      const target =
        action.step === "reset"
          ? 0
          : Math.max(0, Math.min(total, value + action.step));
      if (target === value) return scene;
      next = { ...current, progress: { value: target, total } };
      break;
    }
    case "dice":
      if (current.kind !== "dice") throw invalid;
      next = { ...current, dice: action.dice };
      break;
    case "caption":
      if (current.kind !== "text") throw invalid;
      if (!action.text.trim())
        throw new Error("Enter a caption or hide the layer.");
      next = { ...current, text: action.text };
      break;
    case "date":
      if (current.kind !== "date") throw invalid;
      next = { ...current, sourceId: action.sourceId };
      break;
    case "replace":
      replacement = scene.items.find((item) => item.id === action.replacement);
      if (!replacement?.hidden || replacement.locked) throw invalid;
      next = { ...current, hidden: true };
      break;
    case "hide":
    case "reveal":
      next = { ...current, hidden: action.kind === "hide" };
      break;
  }
  return {
    ...scene,
    items: scene.items.map((item) =>
      item === current
        ? next
        : item === replacement
          ? { ...item, hidden: false }
          : item,
    ),
  };
}
