import { useEffect, useMemo, useState } from "react";

import { storage } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import { useTableStore } from "@/stores/table-store";

import { reviewWorld, type WorldReviewReport } from "./clock-model";

/**
 * Whether clocks and reviews can be used here: always on the computer with
 * the campaign, and for a joined GM once their host says it knows them. An
 * older host refuses the question, and they stay hidden.
 */
export function useClocksSupported(): boolean {
  const session = useTableStore((s) => (s.session?.gm ? s.session : null));
  const connected = useTableStore((s) => s.connection === "connected");
  const [answer, setAnswer] = useState<{ from: object; ok: boolean }>();
  const known = answer?.from === session;
  useEffect(() => {
    if (!session || !connected || known) return;
    let current = true;
    storage.worldReviewVersion().then(
      (version) => {
        if (current) setAnswer({ from: session, ok: version >= 1 });
      },
      () => undefined, // Asked again after the next reconnection.
    );
    return () => {
      current = false;
    };
  }, [session, connected, known]);
  return !session || (known && answer?.ok === true);
}

/** What is due now, or null where reviews cannot be used. */
export function useWorldReview(): WorldReviewReport | null {
  const supported = useClocksSupported();
  const campaign = useCampaignStore((s) => s.campaign);
  const elements = useCampaignStore((s) => s.elements);
  const trash = useCampaignStore((s) => s.trash);
  return useMemo(
    () =>
      supported && campaign ? reviewWorld(campaign, elements, trash) : null,
    [supported, campaign, elements, trash],
  );
}
