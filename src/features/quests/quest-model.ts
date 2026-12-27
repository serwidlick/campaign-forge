/**
 * A quest's `status`, the GM's own record of how it stands. Players never
 * receive it (`table/share.rs`). A page keeps its frontmatter when its kind
 * changes, so a quest can hold any value here: one this module does not know
 * counts as open, is shown as written, and stays until the GM picks another.
 */

export type QuestStatus = "active" | "complete" | "dropped";

export interface QuestData {
  /** Null when there is none, or none this app knows. */
  status: QuestStatus | null;
  /** An unknown value, as written in the file. */
  other: string | null;
  open: boolean;
}

/** What the GM can choose. Null removes the field. */
export const QUEST_CHOICES: readonly {
  value: QuestStatus | null;
  label: string;
}[] = [
  { value: null, label: "Not set" },
  { value: "active", label: "Active" },
  { value: "complete", label: "Complete" },
  { value: "dropped", label: "Dropped" },
];

export function readQuest(e: Record<string, unknown>): QuestData {
  const raw = e.status;
  const status =
    QUEST_CHOICES.find((c) => c.value !== null && c.value === raw)?.value ??
    null;
  const text = typeof raw === "string" ? raw.trim() : JSON.stringify(raw);
  const blank = raw === undefined || raw === null || !text;
  return {
    status,
    other: status || blank ? null : text!,
    open: status !== "complete" && status !== "dropped",
  };
}

/** The status in words, as the page shows it. */
export function questStatusLabel(e: Record<string, unknown>): string {
  const { status, other } = readQuest(e);
  return other === null
    ? QUEST_CHOICES.find((c) => c.value === status)!.label
    : `“${other}”`;
}

/** Whether two stored values say the same. A missing one equals null. */
export function sameStatus(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}
