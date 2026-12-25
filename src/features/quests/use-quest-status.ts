import { useState } from "react";

import { errorMessage } from "@/lib/tauri";
import type { ElementSummary } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import { useTableStore } from "@/stores/table-store";

import { questStatusLabel, readQuest, type QuestStatus } from "./quest-model";
import { warnOfOldHosts } from "./status-warning";

export interface QuestNotice {
  failed: boolean;
  text: string;
}

/** Setting a quest's status, and how the last attempt went. */
export function useQuestStatus() {
  const setQuestStatus = useCampaignStore((s) => s.setQuestStatus);
  // An older host sends a quest's status to its players.
  const supported = useTableStore(
    (s) => !s.session || s.session.info?.questStatusV1 === true,
  );
  // Working on another computer's campaign, which is out of reach for now.
  const offline = useTableStore(
    (s) => s.session?.gm === true && s.connection === "reconnecting",
  );
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<QuestNotice | null>(null);

  async function choose(quest: ElementSummary, status: QuestStatus | null) {
    const { campaign } = useCampaignStore.getState();
    if (!campaign || !supported || offline || busy.has(quest.id)) return;
    setBusy((ids) => new Set(ids).add(quest.id));
    setNotice(null);
    // Said even if this fails: the answer may be lost, not the write.
    warnOfOldHosts(campaign.id);
    try {
      await setQuestStatus(quest, status);
      const now = { status };
      const gone = readQuest(now).open ? "" : ", so it is off this list";
      setNotice({
        failed: false,
        text: status
          ? `“${quest.name}” is now ${questStatusLabel(now).toLowerCase()}${gone}.`
          : `“${quest.name}” has no status now.`,
      });
    } catch (err) {
      setNotice({
        failed: true,
        text: `The status of “${quest.name}” was not saved. ${errorMessage(err)}`,
      });
    } finally {
      setBusy((ids) => {
        const left = new Set(ids);
        left.delete(quest.id);
        return left;
      });
    }
  }

  return { supported, offline, busy, notice, choose };
}
