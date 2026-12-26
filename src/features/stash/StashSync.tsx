import { useEffect } from "react";

import { audienceIn } from "@/features/plugins/plugin-model";
import { storage } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import { useStashStore } from "@/stores/stash-store";

import { useStashHost } from "./stash-host";

/** Keeps the GM's copy of the stash in step with the file. Draws nothing. */
export function StashSync() {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const on = useCampaignStore(
    (s) => audienceIn(s.campaign, "party-stash") !== "off",
  );
  const supported = useStashHost();
  const reading = !!campaignId && on && supported;
  useEffect(() => {
    if (!reading) return;
    const { load, clear } = useStashStore.getState();
    void load();
    const unlisten = storage.onFilesChanged((changes) => {
      if (
        changes.stashChanged ||
        changes.campaignChanged ||
        changes.listChanged ||
        // A page's title, kind or audience decides what an entry is called.
        changes.elementIds.length
      )
        void load();
    });
    return () => {
      clear();
      void unlisten.then((stop) => stop());
    };
  }, [reading, campaignId]);
  return null;
}
