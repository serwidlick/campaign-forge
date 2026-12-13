import { useEffect, useState } from "react";

import type { CampaignMeta } from "@/lib/types";
import { createSettingSave, useCampaignStore } from "@/stores/campaign-store";

/** A long-lived draft belongs to the setting it opened, even if another
 * GM's edit reaches the store during the debounce. Only advance that base
 * after our own save succeeds. */
export function createSettingWriter<T>(
  key: string,
  campaign: CampaignMeta | null,
  isValid?: (value: T) => boolean,
  onFailure?: (failed: boolean) => void,
) {
  let base = campaign;
  let lastError: string | null = null;
  const save = createSettingSave();
  return {
    register() {
      return save.register(() => {
        // A view switch can unmount this panel before a slow host rejects
        // the save. Keep the newest edit available in the campaign banner.
        if (base)
          useCampaignStore
            .getState()
            .retainSetting(base.id, { key, retry: save.retry });
      });
    },
    flush: save.flush,
    cancel: save.discard,
    retry: save.retry,
    queue(value: T) {
      onFailure?.(false);
      save.queue(
        async () => {
          const patch = { [key]: value };
          const saved = await useCampaignStore
            .getState()
            .updateCampaignSettings(patch, base);
          const state = useCampaignStore.getState();
          if (saved && base) {
            base = { ...base, ...patch };
            if (
              lastError &&
              state.error === lastError &&
              state.campaign?.id === base.id
            )
              state.clearError();
            lastError = null;
          } else {
            lastError = state.error;
          }
          onFailure?.(!saved);
          return saved;
        },
        isValid && (() => isValid(value)),
      );
    },
  };
}

export function useSettingWriter<T>(
  key: string,
  campaign: CampaignMeta | null,
  isValid?: (value: T) => boolean,
) {
  const [failed, setFailed] = useState(false);
  const [writer] = useState(() =>
    createSettingWriter(key, campaign, isValid, setFailed),
  );
  useEffect(() => writer.register(), [writer]);
  return { ...writer, failed };
}
