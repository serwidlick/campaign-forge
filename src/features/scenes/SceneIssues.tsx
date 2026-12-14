import { useCampaignStore } from "@/stores/campaign-store";
import { useLayer, type createLayerReader } from "./editor-layers";
import { describe, type SceneItem, type Sources } from "./model";
import { choice } from "./scene-style";

type Props = {
  sources: Sources;
  reader: ReturnType<typeof createLayerReader>;
  replace: (item: SceneItem) => void;
  update: (item: SceneItem) => void;
  remove: (item: SceneItem) => void;
};

function LayerIssue({
  item,
  sources,
  reader,
  replace,
  update,
  remove,
}: Props & { item: SceneItem }) {
  const campaign = useCampaignStore((s) => s.campaign?.id);
  const { label, warning } = describe(item, sources);
  // Visible frames already subscribe to the same reader. Avoid fetching
  // hidden media just to build the reminders in the inspector.
  const source =
    item.kind !== "text" &&
    (!item.hidden || item.kind === "handout" || item.kind === "initiative")
      ? sources[item.kind].find((s) => s.id === item.sourceId)
      : undefined;
  const { layer: page } = useLayer(
    reader,
    campaign,
    item.kind === "text" ? "handout" : item.kind,
    source,
  );
  const problem =
    warning ||
    (page && "error" in page && page.error) ||
    (item.annotations &&
      page &&
      "annotationError" in page &&
      page.annotationError);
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
        {label} ·{" "}
        {problem ||
          "Preview then Show. Add a Players know section for live editing."}
      </p>
      {!item.locked ? (
        <div className="flex flex-wrap">
          <button
            type="button"
            className={choice}
            onClick={() => replace(item)}
          >
            Relink
          </button>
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
  return (
    <ul aria-label="Readiness" className="space-y-1 empty:hidden">
      {items.map((item) => (
        <LayerIssue key={item.id} item={item} {...props} />
      ))}
    </ul>
  );
}
