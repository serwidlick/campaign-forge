import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { readSceneLibrary } from "@/features/scenes/library/read-library";
import { storage } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import type { Controller } from "./use-playback";

// A historical save is not evidence that the file is still available. Check
// its exact revision on opening, after a save and after any library change.
export function useVerifiedCopies(controller: Controller, enabled = true) {
  const campaign = useCampaignStore((s) => s.campaign?.id);
  const candidates = useStore(controller.state, (s) => s.preserved);
  const [verified, setVerified] = useState<{
    campaign: string;
    candidates: string[];
    variants: string[];
  }>();
  useEffect(() => {
    if (!enabled || !campaign || !candidates.length) return;
    let current = 0;
    let active = true;
    const check = () => {
      if (!active) return;
      const ticket = ++current;
      setVerified(undefined);
      void readSceneLibrary(campaign, true).then(
        ({ scenes }) => {
          if (ticket !== current) return;
          setVerified({
            campaign,
            candidates,
            variants: candidates.filter((v) => controller.isSaved(v, scenes)),
          });
        },
        () => {
          // Keep the last-copy warning if the library could not be checked.
        },
      );
    };
    const stop = storage.onFilesChanged((changes) => {
      if (changes.scenesChanged || changes.listChanged) check();
    });
    check();
    return () => {
      active = false;
      ++current;
      void stop.then((unsubscribe) => unsubscribe());
    };
  }, [campaign, candidates, controller, enabled]);
  return enabled &&
    verified &&
    verified.campaign === campaign &&
    verified.candidates === candidates
    ? verified.variants
    : [];
}
