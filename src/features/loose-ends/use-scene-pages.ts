import { useEffect, useState } from "react";

import { storage, type ScenePages } from "@/lib/tauri";

/** `failed` includes a host too old to answer. */
export type SceneCheck =
  { state: "checking" | "failed" } | ({ state: "checked" } & ScenePages);

/** The pages saved scenes use, read again when a scene changes. */
export function useScenePages(campaignId: string | undefined): SceneCheck {
  const [read, setRead] = useState<{ id: string; check: SceneCheck }>();
  useEffect(() => {
    if (!campaignId) return;
    let active = true;
    let latest = 0;
    function refresh() {
      const request = ++latest;
      const finish = (check: SceneCheck) => {
        if (active && request === latest) setRead({ id: campaignId!, check });
      };
      storage.listScenePages(campaignId!).then(
        (pages) => finish({ state: "checked", ...pages }),
        () => finish({ state: "failed" }),
      );
    }
    refresh();
    const listening = storage.onFilesChanged((changes) => {
      if (changes.scenesChanged) refresh();
    });
    return () => {
      active = false;
      void listening.then((stop) => stop());
    };
  }, [campaignId]);
  return read && read.id === campaignId ? read.check : { state: "checking" };
}
