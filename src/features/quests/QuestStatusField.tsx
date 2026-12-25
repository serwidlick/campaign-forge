import type { ElementSummary } from "@/lib/types";

import { QUEST_CHOICES, readQuest, type QuestStatus } from "./quest-model";

/**
 * The status of one quest. Buttons rather than a menu: arrowing through a
 * closed menu would save every status on the way.
 */
export function QuestStatusField({
  quest,
  busy,
  disabled,
  onChoose,
}: {
  quest: ElementSummary;
  busy: boolean;
  disabled: boolean;
  onChoose: (status: QuestStatus | null) => void;
}) {
  const { status, other } = readQuest(quest);
  return (
    <div
      role="group"
      aria-label={`Status of ${quest.name}`}
      aria-busy={busy}
      className="inline-flex max-w-full flex-wrap items-center rounded-md border border-ink-700 bg-ink-900 p-0.5 text-xs"
    >
      {other !== null && (
        <span
          title="This status is not one the app knows, so the quest counts as open. It stays until you choose another."
          className="max-w-40 truncate rounded bg-ink-700/70 px-2 py-0.5 text-ink-100"
        >
          {other}
        </span>
      )}
      {QUEST_CHOICES.map(({ value, label }) => {
        const active = other === null && value === status;
        return (
          <button
            key={label}
            type="button"
            aria-pressed={active}
            disabled={disabled}
            // Not `disabled` while saving: that would drop the keyboard's place.
            aria-disabled={busy || undefined}
            onClick={() => {
              if (!active && !busy) onChoose(value);
            }}
            className={`rounded px-2 py-0.5 transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
              active
                ? "bg-ink-700/70 text-ink-100"
                : "text-ink-400 hover:bg-ink-800 hover:text-ink-200"
            }`}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}
