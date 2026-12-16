import { frameSize, useLayer, viewport } from "@/features/scenes/editor-layers";
import {
  describe,
  layout,
  type SceneItem,
  type Source,
} from "@/features/scenes/model";
import { SceneMapOverlay } from "@/features/scenes/SceneMapOverlay";
import {
  useSceneGestures,
  type CanvasProps,
} from "@/features/scenes/use-scene-gestures";
import { useCampaignStore } from "@/stores/campaign-store";

/** SVG hit shapes use only the GM's public annotation projection. No source
 * image, unmasked artwork, text or board is painted over the player frame. */
function HitAreas({
  scene,
  navigation,
  item,
  source,
}: Pick<CanvasProps, "scene" | "navigation"> & {
  item: SceneItem;
  source: Source;
}) {
  const campaign = useCampaignStore((s) => s.campaign?.id);
  const { layer } = useLayer(
    navigation.reader,
    campaign,
    "map",
    source,
    item.annotations,
  );
  if (!layer || !("src" in layer) || !layer.annotations) return null;
  const size = frameSize(scene.canvas, item.rect);
  return (
    <span aria-hidden className="absolute inset-0 opacity-0">
      <SceneMapOverlay
        annotations={layer.annotations}
        navigation={layer.navigation}
        view={viewport(item, size.width, size.height, layer)}
        {...size}
        font="sans-serif"
        interactive
      />
    </span>
  );
}

export function MapSurface(props: CanvasProps & { disabled: boolean }) {
  const { scene, selected, sources, navigation, disabled } = props;
  const { canvas, button, activeMap, wheelTarget } = useSceneGestures(
    props,
    !disabled,
  );
  return (
    <div ref={canvas} className="absolute inset-0 overflow-hidden">
      {scene.items.map((item) => {
        if (item.kind !== "map" || item.hidden) return null;
        const { source, label, warning } = describe(item, sources);
        const allowed = !disabled && !warning && !item.locked;
        return (
          <button
            key={item.id}
            type="button"
            aria-label={"Map · " + label}
            aria-pressed={item.id === selected}
            ref={item === activeMap ? wheelTarget : undefined}
            title={allowed ? label + " · Drag to pan, scroll to zoom" : label}
            style={layout(item.rect)}
            className="absolute touch-none overflow-hidden bg-transparent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ember-400 enabled:cursor-grab enabled:active:cursor-grabbing"
            disabled={!allowed}
            {...(allowed
              ? button(item, source, true, item.id === selected)
              : {})}
          >
            {allowed && source && (
              <HitAreas
                scene={scene}
                navigation={navigation}
                item={item}
                source={source}
              />
            )}
          </button>
        );
      })}
    </div>
  );
}
