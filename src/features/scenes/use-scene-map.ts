import { useEffect, useMemo, useState } from "react";

import { storage } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";

import { createLayerReader, useLayer } from "./editor-layers";
import { useGmMapView } from "./use-gm-map-view";
import {
  focusMark,
  mapMarks,
  parentView,
  visitMap,
  type MapMark,
} from "./map-navigation";
import { sourceById, type Scene, type SceneItem, type Sources } from "./model";

type Trails = Record<string, ReturnType<typeof visitMap>["trail"]>;

export function useSceneMap(
  scene: Scene,
  selectedId: string | undefined,
  interacting: boolean,
  sources: Sources,
  update: (item: SceneItem) => void,
  openPage: (id: string) => void,
  offline: boolean,
) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const [reader] = useState(() => createLayerReader());
  useEffect(() => {
    const unlisten = storage.onFilesChanged(reader.invalidate);
    return () => void unlisten.then((stop) => stop());
  }, [reader]);

  // The Inspector also needs the host’s exclusion counts in Arrange.
  const item = scene.items.find(
    (i) => i.id === selectedId && i.kind === "map" && !i.hidden,
  );
  const source = sourceById(sources.map, item?.sourceId);
  const { key, layer, raw } = useLayer(
    reader,
    campaignId,
    "map",
    source,
    item?.annotations,
  );
  const picture = layer && "src" in layer ? layer : undefined;
  const gmView = useGmMapView(
    campaignId,
    scene.id,
    item?.id,
    !offline && source?.available ? source.id : undefined,
    picture,
  );
  const marks = useMemo(
    () =>
      interacting && !item?.locked && picture && source
        ? mapMarks(picture, sources, source.id)
        : [],
    [interacting, item?.locked, picture, source, sources],
  );
  const [picked, setPicked] = useState<{ frame: string; mark: MapMark }>();
  const selected =
    picked && picked.frame === item?.id && marks.includes(picked.mark)
      ? picked.mark
      : undefined;
  const [trails, setTrails] = useState<Trails>({});
  const trail = item ? (trails[item.id] ?? []) : [];
  const previous = item && parentView(item, trail);
  const parent = sourceById(sources.map, previous?.sourceId);

  function open(mark: MapMark) {
    if (
      !item ||
      !picture ||
      !marks.includes(mark) ||
      !key ||
      reader.peek(key) !== raw
    )
      return;
    if (!mark.target)
      return update(focusMark(item, scene.canvas, picture, mark));
    if (mark.action === "Open page") return openPage(mark.target);
    const next = visitMap(item, trail, mark.target);
    setTrails((prev) => ({ ...prev, [item.id]: next.trail }));
    setPicked(undefined);
    update(next.item);
  }

  function back() {
    if (!item || item.locked || !previous || !parent?.available) return;
    setPicked(undefined);
    update({ ...item, ...previous });
  }

  return {
    reader,
    gmView,
    annotations: raw && "src" in raw ? raw.annotations : undefined,
    hiddenMarks: picture?.hiddenMarks,
    marks,
    selected,
    parent: parent?.available ? parent.name : undefined,
    back,
    open,
    select: (key?: string) => {
      const mark = marks.find((m) => m.key === key);
      setPicked(item && mark ? { frame: item.id, mark } : undefined);
    },
  };
}

export type MapNavigation = ReturnType<typeof useSceneMap>;
