import { useCallback, useEffect, useMemo, useState } from "react";

import { playersOf } from "@/features/table/players-model";
import { errorMessage, storage } from "@/lib/tauri";
import type { Learners, SecretPreview } from "@/lib/types";
import { flushCampaignSaves, useCampaignStore } from "@/stores/campaign-store";
import { useTableStore } from "@/stores/table-store";

/** False at a table whose host is too old to keep secrets. */
export function useSecretsSupported(): boolean {
  return useTableStore((s) => !s.session || s.session.info.secretsV1 === true);
}

export function usePlayers() {
  const campaign = useCampaignStore((s) => s.campaign);
  return useMemo(() => playersOf(campaign), [campaign]);
}

export interface PreviewRequest {
  id: string;
  by: Learners;
  /** When the secret was last saved: a later save asks again. */
  stamp?: string;
}

export interface PreviewState {
  /** One per request, in order; null until all of them are here. */
  previews: SecretPreview[] | null;
  error: string | null;
  /** Ask the host again, after a refused send. */
  reload: () => void;
}

/**
 * What the host would send, made by the code that sends it. An answer for
 * other people or an earlier text is never shown for the current ones.
 */
export function usePreviews(requests: PreviewRequest[]): PreviewState {
  const [round, setRound] = useState(0);
  const key = JSON.stringify([requests, round]);
  const [answer, setAnswer] = useState<{
    key: string;
    previews: SecretPreview[] | null;
    error: string | null;
  } | null>(null);
  useEffect(() => {
    let cancelled = false;
    async function load() {
      const [wanted] = JSON.parse(key) as [PreviewRequest[], number];
      try {
        // The host reads the file, so what was just typed has to be in it.
        if (!(await flushCampaignSaves()))
          throw new Error("Resolve unsaved changes first.");
        const previews = await Promise.all(
          wanted.map(({ id, by }) => storage.previewSecret(id, by)),
        );
        if (!cancelled) setAnswer({ key, previews, error: null });
      } catch (err) {
        if (!cancelled)
          setAnswer({ key, previews: null, error: errorMessage(err) });
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [key]);
  const reload = useCallback(() => setRound((n) => n + 1), []);
  const current = answer?.key === key ? answer : null;
  return {
    previews: current?.previews ?? null,
    error: current?.error ?? null,
    reload,
  };
}
