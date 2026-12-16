import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage, sceneCommand, storage } from "@/lib/tauri";
import type {
  EffectIndex,
  EffectRecord,
  EffectTile,
  SavedEffect,
  Summary,
} from "./catalogue";
import { hasSceneOutput, type Scene } from "../model";

const proof = ({ id, revision }: Pick<Scene, "id" | "revision">) => ({
  id,
  revision,
});

// Scoped to one open gallery. No persistent copy of the campaign library.
export function useEffectLibrary(
  campaignId: string | undefined,
  enabled: boolean,
) {
  const [index, setIndex] = useState<EffectIndex>();
  const [warning, setWarning] = useState("");
  const serial = useRef<symbol | undefined>(undefined);
  const command = useCallback(
    <T>(request: Record<string, unknown>) => {
      if (!campaignId || !enabled)
        return Promise.reject<T>(
          new Error("Reconnect to an updated campaign host to use My effects."),
        );
      return sceneCommand<T>({ action: "effects", campaignId, request });
    },
    [campaignId, enabled],
  );
  const reload = useCallback(async () => {
    const request = Symbol();
    serial.current = request;
    try {
      const result = await command<EffectIndex>({ action: "list" });
      if (serial.current === request) {
        setIndex(result);
        setWarning("");
      }
      return result;
    } catch (error) {
      if (serial.current === request) setWarning(errorMessage(error));
    } finally {
      if (serial.current === request) serial.current = undefined;
    }
  }, [command]);
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void reload(), 80);
    };
    refresh();
    window.addEventListener("focus", refresh);
    const stop = storage.onFilesChanged((changes) => {
      if (changes.effectsChanged || changes.campaignChanged) refresh();
    });
    return () => {
      serial.current = undefined;
      clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      void stop.then((unlisten) => unlisten());
    };
  }, [enabled, reload]);

  async function favourite(id: string, selected: boolean) {
    let source = index;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!source?.favourites)
        throw Error("Repair favourites.md before changing favourites.");
      if (source.favourites.includes(id) === selected) return;
      try {
        const changes = await command<
          Pick<EffectIndex, "favourites" | "revision">
        >({
          action: "favourite",
          id,
          enabled: selected,
          revision: source.revision,
        });
        // A pending disk scan may have read the previous favourites just
        // before this write. Keep other updates by restarting that scan.
        if (serial.current) void reload();
        setIndex((prev) => prev && { ...prev, ...changes });
        return;
      } catch (error) {
        if (attempt || !errorMessage(error).includes("conflict:")) throw error;
        source = await reload();
      }
    }
  }
  async function save(effect: EffectRecord, revision?: string) {
    const result = await command<SavedEffect>({
      action: "save",
      effect,
      revision,
    });
    await reload();
    return result;
  }
  async function verify(scene: Scene, tile: EffectTile) {
    if (!enabled) return;
    const scenes = [scene, ...(tile.origin === "scene" ? [tile.scene] : [])]
      .filter((s) => s.id && s.revision)
      .map(proof);
    const effect = tile.origin === "campaign" ? proof(tile.summary) : undefined;
    if (scenes.length || effect)
      await command({ action: "check", scenes, effect });
  }
  return {
    command,
    index: enabled ? index : undefined,
    warning,
    reload,
    save,
    favourite,
    verify,
    enabled,
    campaignId,
    read: (summary: Summary) =>
      command<SavedEffect>({ action: "read", ...proof(summary) }),
  };
}
export type EffectLibrary = ReturnType<typeof useEffectLibrary>;

// This private still is shared by selections for this opening of the
// dialog. It never creates a live presentation or starts scene media.
export function useEffectBackdrop(
  scene: Scene,
  campaignId: string | undefined,
  artVersion: number,
) {
  const [frame, setFrame] = useState<{
    scene: Scene;
    campaignId?: string;
    artVersion: number;
    data?: string;
  }>();
  useEffect(() => {
    if (!hasSceneOutput(scene)) return;
    let current = true;
    const timer = setTimeout(() => {
      void sceneCommand<{ data: string }>({
        action: "render",
        campaignId,
        scene: { ...scene, visualCues: [] },
      }).then(
        ({ data }) => {
          if (current) setFrame({ scene, campaignId, artVersion, data });
        },
        () => {
          if (current) setFrame({ scene, campaignId, artVersion });
        },
      );
    }, 120);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [scene, campaignId, artVersion]);
  return frame?.scene === scene &&
    frame.campaignId === campaignId &&
    frame.artVersion === artVersion
    ? frame.data
    : undefined;
}
