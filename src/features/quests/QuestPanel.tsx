import type { Element } from "@/lib/types";

import { QuestStatusField } from "./QuestStatusField";
import { StatusWarning } from "./StatusWarning";
import { useQuestStatus } from "./use-quest-status";

/** Above a quest's body: how it stands, for the GM only. */
export function QuestPanel({ element }: { element: Element }) {
  const { supported, offline, busy, notice, choose } = useQuestStatus();
  if (!supported) return null;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <QuestStatusField
          quest={element}
          busy={busy.has(element.id)}
          disabled={offline}
          onChoose={(status) => void choose(element, status)}
        />
        <span className="text-xs text-ink-500">
          {offline
            ? "The computer that holds the campaign can’t be reached."
            : "Only GMs see the status, even when the quest is shared."}
        </span>
      </div>
      {notice?.failed && (
        <p role="alert" className="break-words text-sm text-red-300">
          {notice.text}
        </p>
      )}
      <StatusWarning />
    </div>
  );
}
