import { useRef, useState } from "react";

import { beatKey } from "@/features/sessions/carry-beat";
import { sessionTag } from "@/features/sessions/play-record";
import {
  newSession,
  readSession,
  type Beat,
} from "@/features/sessions/session-model";
import { errorMessage } from "@/lib/tauri";
import type { ElementSummary } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import { useTableStore } from "@/stores/table-store";

export interface CarryNotice {
  failed: boolean;
  text: string;
}

/** The two things the prep page can write, and how the last one went. */
export function useCarry() {
  const carryBeat = useCampaignStore((s) => s.carryBeat);
  const createElement = useCampaignStore((s) => s.createElement);
  const refreshElements = useCampaignStore((s) => s.refreshElements);
  // Working on another computer's campaign, which is out of reach for now.
  const offline = useTableStore(
    (s) => s.session?.gm === true && s.connection === "reconnecting",
  );
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<CarryNotice | null>(null);
  const creating = useRef(false);

  async function carry(from: ElementSummary, beat: Beat, to: ElementSummary) {
    const key = beatKey(from, beat);
    const name = beat.title.trim() ? `“${beat.title.trim()}”` : "The beat";
    if (busy.has(key)) return;
    setBusy((keys) => new Set(keys).add(key));
    setNotice(null);
    try {
      const result = await carryBeat(from, beat, to.id);
      setNotice({
        failed: false,
        text:
          result === "added"
            ? `${name} is now in ${sessionTag(to)} as well.`
            : `${name} was already in ${sessionTag(to)}. Nothing was added.`,
      });
    } catch (err) {
      setNotice({
        failed: true,
        text: `${name} was not carried over to ${sessionTag(to)}. ${errorMessage(err)} Trying again never adds it twice.`,
      });
    } finally {
      setBusy((keys) => {
        const left = new Set(keys);
        left.delete(key);
        return left;
      });
    }
  }

  /** Adds a session to the arc of `last` and opens it, as every other New
   *  button does. */
  async function addSession(last: ElementSummary | null) {
    if (creating.current) return;
    creating.current = true;
    try {
      const { elements } = useCampaignStore.getState();
      const arc = elements.find(
        (e) => e.type === "arc" && last && e.id === readSession(last).arc,
      );
      // It may exist although the answer was lost.
      if (
        !(await createElement(
          "session",
          ...newSession(elements, arc?.id ?? null),
        ))
      )
        await refreshElements();
    } finally {
      creating.current = false;
    }
  }

  return { offline, busy, notice, carry, addSession };
}
