import { ClipboardPlus, Copy, Dices, X } from "lucide-react";
import { useId, useMemo, useState } from "react";

import { Button } from "@/components/Button";
import {
  insertNotice,
  type InsertOutcome,
} from "@/features/bible/insert-result";
import { storage } from "@/lib/tauri";
import { RANDOM_TABLE_KIND, type ElementSummary } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";

import { RollResult } from "./RollResult";
import { copyText } from "./roll-table";
import { useTableRoll } from "./use-table-roll";

/** The campaign's random tables by name. */
function tablesIn(elements: ElementSummary[]): ElementSummary[] {
  return elements
    .filter((e) => e.type === RANDOM_TABLE_KIND)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/**
 * Rolls any random table without leaving the open page, and offers to put
 * the result on it. Rolling alone changes nothing: only **Insert** edits the
 * page, through the editor's own typing and autosave.
 */
export function RollOnTable({
  insert,
  close,
}: {
  insert: (markdown: string) => InsertOutcome;
  close: () => void;
}) {
  const elements = useCampaignStore((s) => s.elements);
  const tables = useMemo(() => tablesIn(elements), [elements]);
  const [chosen, setChosen] = useState("");
  const { history, rolling, notice, setNotice, roll, copy } = useTableRoll();
  const selectId = useId();
  const latest = history[0];
  // A table deleted meanwhile leaves the choice open again.
  const id = tables.some((t) => t.id === chosen) ? chosen : "";

  async function load() {
    try {
      return await storage.readElement(id);
    } catch {
      throw new Error("This table is missing or could not be read.");
    }
  }

  return (
    <section
      aria-label="Roll on a table"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
        e.stopPropagation();
        close();
      }}
      className="max-h-[50%] shrink-0 space-y-3 overflow-y-auto border-t border-ink-800 bg-ink-900/60 px-6 py-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={selectId} className="text-xs text-ink-400">
          Roll on
        </label>
        <select
          id={selectId}
          autoFocus
          value={id}
          onChange={(e) => setChosen(e.target.value)}
          className="min-w-0 max-w-64 rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-xs text-ink-100 outline-none focus:border-ember-500"
        >
          <option value="">Choose a table</option>
          {tables.map((table) => (
            <option key={table.id} value={table.id}>
              {tables.some((t) => t !== table && t.name === table.name)
                ? `${table.name} (${table.path})`
                : table.name}
            </option>
          ))}
        </select>
        <Button
          size="sm"
          disabled={!id}
          aria-busy={rolling}
          onClick={() => void roll(load)}
        >
          <Dices size={13} /> Roll
        </Button>
        {latest && (
          <>
            <Button
              size="sm"
              variant="ghost"
              disabled={rolling}
              // Keep the caret, which says where the result goes.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() =>
                setNotice(insertNotice(insert(copyText(latest.roll))))
              }
            >
              <ClipboardPlus size={13} /> Insert into page
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={rolling}
              onClick={() => void copy(latest.roll)}
            >
              <Copy size={13} /> Copy
            </Button>
          </>
        )}
        <span className="flex-1" />
        <button
          type="button"
          onClick={close}
          aria-label="Close roll on a table"
          className="rounded p-1 text-ink-500 hover:bg-ink-800 hover:text-ink-200"
        >
          <X size={13} />
        </button>
      </div>
      <p role="status" className="text-xs text-ink-400 empty:hidden">
        {notice}
      </p>
      <div aria-live="polite" aria-atomic="true">
        {latest && <RollResult key={latest.key} roll={latest.roll} chain />}
      </div>
    </section>
  );
}
