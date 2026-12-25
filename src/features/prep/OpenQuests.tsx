import { useEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/Button";
import { QuestStatusField } from "@/features/quests/QuestStatusField";
import { StatusWarning } from "@/features/quests/StatusWarning";
import { useQuestStatus } from "@/features/quests/use-quest-status";
import type { ElementSummary } from "@/lib/types";

import type { OpenQuest } from "./prep-model";

/** Quests without a link to either session shown before "Show all". */
const FIRST_OTHERS = 12;

/** The open quests, those linked from recent play first, each with its
 *  status. An older host gets the list without the control. */
export function OpenQuests({
  quests,
  link,
}: {
  quests: OpenQuest[];
  link: (quest: ElementSummary) => ReactNode;
}) {
  const { supported, offline, busy, notice, choose } = useQuestStatus();
  const [showAll, setShowAll] = useState(false);
  const said = useRef<HTMLParagraphElement>(null);
  // A finished quest leaves the list, and takes the button that had the
  // keyboard's place with it.
  useEffect(() => {
    if (notice && document.activeElement === document.body)
      said.current?.focus();
  }, [notice]);

  const linked = quests.filter((q) => q.reason !== null);
  const others = quests.filter((q) => q.reason === null);
  const list = (items: OpenQuest[]) => (
    <ul className="space-y-2">
      {items.map(({ quest, reason }) => (
        <li key={quest.id}>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            {link(quest)}
            {supported && (
              <QuestStatusField
                quest={quest}
                busy={busy.has(quest.id)}
                disabled={offline}
                onChoose={(status) => void choose(quest, status)}
              />
            )}
          </div>
          {reason && <p className="text-xs text-ink-500">{reason}</p>}
        </li>
      ))}
    </ul>
  );

  return (
    <>
      {linked.length > 0 && list(linked)}
      {others.length > 0 && (
        <>
          {linked.length > 0 && (
            <h3 className="text-xs text-ink-400">
              Not linked from recent play
            </h3>
          )}
          {list(showAll ? others : others.slice(0, FIRST_OTHERS))}
        </>
      )}
      {others.length > FIRST_OTHERS && (
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={showAll}
          onClick={() => setShowAll((v) => !v)}
        >
          {showAll ? "Show fewer quests" : `Show all ${quests.length} quests`}
        </Button>
      )}
      {supported && offline && quests.length > 0 && (
        <p className="text-sm text-ink-500">
          You can set a status once the computer that holds the campaign is
          back.
        </p>
      )}
      <p
        ref={said}
        tabIndex={-1}
        role="status"
        className="break-words text-sm text-ink-300 outline-none"
      >
        {notice && !notice.failed && notice.text}
      </p>
      {notice?.failed && (
        <p role="alert" className="break-words text-sm text-red-300">
          {notice.text}
        </p>
      )}
      <StatusWarning />
    </>
  );
}
