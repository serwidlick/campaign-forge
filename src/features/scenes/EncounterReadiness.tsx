import { useMemo } from "react";
import {
  labels,
  newItem,
  newScene,
  type SceneItem,
  type Source,
} from "./model";
import { useSceneChecks } from "./scene-checks";

export function EncounterReadiness({
  items,
  portrait,
  supported,
  offline = false,
}: {
  items: SceneItem[];
  portrait: boolean;
  supported?: boolean;
  offline?: boolean;
}) {
  const scene = useMemo(
    () => ({ ...newScene("blank", "Encounter", 10, portrait), items }),
    [items, portrait],
  );
  const checks = useSceneChecks(scene, supported, offline, null, "draft", 0);
  return (
    <div className="space-y-1 text-xs" role="status">
      {items.map((item) => {
        const issue = checks.issues.find((i) => i.itemId === item.id);
        const layout = checks.layouts.find((l) => l.itemId === item.id);
        return (
          <p
            key={item.id}
            className={
              issue || checks.problem ? "text-amber-200" : "text-ink-300"
            }
          >
            {labels[item.kind]} ·{" "}
            {issue?.message ||
              checks.problem ||
              (layout ? "Ready for preview" : "Checking…")}
          </p>
        );
      })}
    </div>
  );
}

// Inspect just the encounter that has keyboard or pointer focus. A picker
// cannot know the final tile bounds, so check the actual layout on placement.
export function SourceReadiness({
  kind,
  source,
  supported,
}: {
  kind: "battle" | "initiative";
  source?: Source;
  supported?: boolean;
}) {
  const items = useMemo(
    () => (source ? [newItem(kind, source.id)] : []),
    [source, kind],
  );
  if (!source)
    return (
      <p className="text-xs text-ink-400">Focus an encounter to check it.</p>
    );
  if (!source.available)
    return (
      <p className="text-xs text-amber-200">
        This encounter is protected. Choose another encounter.
      </p>
    );
  return (
    <EncounterReadiness
      items={items}
      portrait={false}
      supported={!!supported}
    />
  );
}
