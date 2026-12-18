import { useCampaignStore } from "@/stores/campaign-store";
import { useContext } from "react";
import { SceneChecks } from "./scene-checks";
import { SceneScreens } from "./screen-context";
import { useLayer, type createLayerReader } from "./editor-layers";
import { describe, hasSource, type SceneItem, type Sources } from "./model";
import { choice } from "./scene-style";
import type { layerNames } from "./layer-names";

type Props = {
  identities: ReturnType<typeof layerNames>;
  sources: Sources;
  reader: ReturnType<typeof createLayerReader>;
  replace: (item: SceneItem) => void;
  update: (item: SceneItem) => void;
  remove: (item: SceneItem) => void;
};

function LayerIssue({
  identities,
  item,
  sources,
  reader,
  replace,
  update,
  remove,
}: Props & { item: SceneItem }) {
  const campaign = useCampaignStore((s) => s.campaign?.id);
  const checks = useContext(SceneChecks);
  const open = useContext(SceneScreens)?.openSource;
  const hostIssue = checks.issues.find((i) => i.itemId === item.id);
  const { label, warning, source } = describe(item, sources);
  // Visible frames already subscribe to the same reader. Avoid fetching
  // hidden media just to build the reminders in the inspector.
  const readLayer =
    !item.hidden || item.kind === "handout" || item.kind === "initiative";
  const { layer: page } = useLayer(
    reader,
    campaign,
    hasSource(item.kind) ? item.kind : "handout",
    readLayer ? source : undefined,
    item.annotations,
  );
  const problem =
    warning ||
    hostIssue?.message ||
    (page && "error" in page && page.error) ||
    (page && "annotationError" in page && page.annotationError);
  const battleMap = useCampaignStore(({ elements }) => {
    if (!open || !problem || item.kind !== "battle" || !source) return;
    const encounter = elements.find(
      (element) => element.id === source.id && element.type === "encounter",
    );
    // A map with missing artwork still needs a way to open it for repair.
    // Resolve its real ID from the GM's campaign, never from a token link.
    const battle = encounter?.battle as { map?: unknown } | undefined;
    const id = battle?.map;
    if (typeof id !== "string" || !id.trim()) return;
    return elements.find(
      (element) => element.id === id && element.type === "map",
    )?.id;
  });
  const review = page && "wholeBody" in page && page.wholeBody;
  if (!problem && !review) return null;
  return (
    <li
      className={
        "space-y-1 rounded-md border border-ink-700 p-2 " +
        (item.hidden ? "text-ink-300" : "text-amber-200")
      }
    >
      <strong>
        {item.hidden
          ? "Hidden reminder"
          : problem
            ? "Blocks preview"
            : "Review whole handout"}
      </strong>
      <p className="break-words">
        {identities.get(item.id)?.title ?? label} ·{" "}
        {problem ||
          "Preview then Show. Add a Players know section for Now playing controls."}
      </p>
      {open &&
        item.sourceId &&
        source &&
        (item.kind === "battle" ||
          item.kind === "initiative" ||
          item.kind === "map") && (
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              className={choice}
              onClick={() => open(source.id)}
            >
              {item.kind === "map" ? "Open map" : "Open encounter"}
            </button>
            {battleMap && (
              <button
                type="button"
                className={choice}
                onClick={() => open(battleMap)}
              >
                Open map
              </button>
            )}
          </div>
        )}
      {!item.locked ? (
        <div className="flex flex-wrap">
          {hasSource(item.kind) && (
            <button
              type="button"
              className={choice}
              onClick={() => replace(item)}
            >
              Relink
            </button>
          )}
          {!item.hidden && (
            <button
              type="button"
              className={choice}
              onClick={() => update({ ...item, hidden: true })}
            >
              Hide
            </button>
          )}
          <button type="button" className={choice} onClick={() => remove(item)}>
            Remove
          </button>
        </div>
      ) : (
        <span>Unlock the layer to repair it.</span>
      )}
    </li>
  );
}

export function SceneIssues({
  items,
  ...props
}: Props & { items: SceneItem[] }) {
  const { problem, retry } = useContext(SceneChecks);
  return (
    <ul aria-label="Readiness" className="space-y-1 empty:hidden">
      {problem && (
        <li className="text-amber-200">
          {problem}{" "}
          {retry && (
            <button type="button" className={choice} onClick={retry}>
              Check again
            </button>
          )}
        </li>
      )}
      {items.map((item) => (
        <LayerIssue key={item.id} item={item} {...props} />
      ))}
    </ul>
  );
}
