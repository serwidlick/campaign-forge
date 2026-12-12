import { useState } from "react";

import type { CampaignMeta } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";

/** A long-lived draft belongs to the setting it opened, even if another
 * GM's edit reaches the store during the debounce. Only advance that base
 * after our own save succeeds. */
export function useSettingWriter(key: string, campaign: CampaignMeta | null) {
  const [write] = useState(() => {
    let base = campaign;
    let pending = Promise.resolve();
    return (value: unknown) => {
      pending = pending.then(async () => {
        const patch = { [key]: value };
        const saved = await useCampaignStore
          .getState()
          .updateCampaignSettings(patch, base);
        if (saved && base) base = { ...base, ...patch };
      });
    };
  });
  return write;
}
