import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";

import { storage } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";

import { createLayerReader, layerKey } from "./editor-layers";
import {
  focusMark,
  mapMarks,
  parentView,
  visitMap,
  type MapMark,
} from "./map-navigation";
import type { Scene, SceneItem, Sources } from "./model";

type Trails = Record<string, ReturnType<typeof visitMap>["trail"]>;

export function useSceneMap(
  scene: Scene,
  selectedId: string | undefined,
  sources: Sources,
  update: (item: SceneItem) => void,
  openPage: (id: string) => void,
) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const [reader] = useState(() => createLayerReader());
  useEffect(() => {
    const unlisten = storage.onFilesChanged(reader.invalidate);
    return () => void unlisten.then((stop) => stop());
  }, [reader]);

  const item = scene.items.find(
    (i) => i.id === selectedId && i.kind === "map" && !i.locked && !i.hidden,
  );
  const source = item && sources.map.find((s) => s.id === item.sourceId);
  const key =
    source?.available && item?.annotations && campaignId
      ? layerKey(campaignId, "map", source)
      : undefined;
  const subscribe = useCallback(
    (notify: () => void) => (key ? reader.subscribe(key, notify) : () => {}),
    [key, reader],
  );
  const layer = useSyncExternalStore(subscribe, () =>
    key ? reader.peek(key) : undefined,
  );
  const picture = layer && "src" in layer ? layer : undefined;
  const marks = useMemo(
    () => (picture && source ? mapMarks(picture, sources, source.id) : []),
    [picture, source, sources],
  );
  const [picked, setPicked] = useState<{ frame: string; mark: MapMark }>();
  const selected =
    picked && picked.frame === item?.id && marks.includes(picked.mark)
      ? picked.mark
      : undefined;
  const [trails, setTrails] = useState<Trails>({});
  const trail = item ? (trails[item.id] ?? []) : [];
  const previous = item && parentView(item, trail);
  const parent =
    previous &&
    sources.map.find((s) => s.id === previous.sourceId && s.available);

  function open(mark: MapMark) {
    if (
      !item ||
      !picture ||
      !marks.includes(mark) ||
      !key ||
      reader.peek(key) !== picture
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
    if (!item || !previous || !parent) return;
    setPicked(undefined);
    update({ ...item, ...previous });
  }

  return {
    reader,
    annotations: picture?.annotations,
    marks,
    selected,
    parent: parent?.name,
    back,
    open,
    select: (key?: string) => {
      const mark = marks.find((m) => m.key === key);
      setPicked(item && mark ? { frame: item.id, mark } : undefined);
    },
  };
}

export type MapNavigation = ReturnType<typeof useSceneMap>;
