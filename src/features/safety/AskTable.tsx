import { useState } from "react";

import { Button } from "@/components/Button";
import { errorMessage, safety as safetyApi } from "@/lib/tauri";
import type { SafetyEntry, SafetyList, SafetyRoundAction } from "@/lib/types";
import { useTableStore } from "@/stores/table-store";

import { LIST_NAMES, MAX_TEXT } from "./safety-model";

/**
 * **Ask the table**, for the GM: opens a round, closes it, and goes through
 * what came in. While a round is open this knows only that it is open.
 * Separate from the pause and the list, which work without it.
 */
export function AskTable({
  campaignId,
  onSaved,
}: {
  campaignId: string | undefined;
  onSaved: () => Promise<unknown>;
}) {
  const state = useTableStore((s) => s.hostSafety);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function act(action: SafetyRoundAction) {
    setBusy(true);
    setError(null);
    try {
      await safetyApi.round(action);
      if (action.do === "accept") await onSaved();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const round = state?.round ?? null;
  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-ink-100">Ask the table</h3>
        <p className="mt-0.5 max-w-prose text-xs text-ink-400">
          Every player gets the same form and can suggest up to five things. You
          see nothing until you close the round, not even how many have
          answered. Then the entries come in random order, without names. Leave
          time for everyone to answer.
        </p>
      </div>
      {!state ? (
        <p className="text-sm text-ink-500">Host a table to ask.</p>
      ) : round ? (
        <div className="flex flex-wrap items-center gap-3 text-sm text-ink-200">
          <span role="status">A round is open.</span>
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void act({ do: "close", id: round })}
          >
            Close round
          </Button>
        </div>
      ) : (
        <Button
          size="sm"
          disabled={busy}
          onClick={() => void act({ do: "open" })}
        >
          Ask the table
        </Button>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-300">
          {error}
        </p>
      )}
      {!!state?.review.length && (
        <>
          <p className="text-xs text-ink-400">
            Add, reword or discard each entry. Discarded entries, and any left
            here when you stop hosting, are gone.
          </p>
          <ul className="space-y-2">
            {state.review.map((entry) => (
              <ReviewRow
                key={entry.id}
                entry={entry}
                busy={busy || !campaignId}
                onAccept={(list, text) => {
                  if (campaignId)
                    void act({
                      do: "accept",
                      campaignId,
                      id: entry.id,
                      list,
                      text,
                    });
                }}
                onDiscard={() => void act({ do: "discard", id: entry.id })}
              />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function ReviewRow({
  entry,
  busy,
  onAccept,
  onDiscard,
}: {
  entry: SafetyEntry;
  busy: boolean;
  onAccept: (list: SafetyList, text: string) => void;
  onDiscard: () => void;
}) {
  const [text, setText] = useState(entry.text);
  return (
    <li className="flex flex-wrap items-center gap-2">
      <input
        dir="auto"
        value={text}
        maxLength={MAX_TEXT}
        aria-label="Suggested entry"
        onChange={(e) => setText(e.target.value)}
        className="min-w-48 flex-1 rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm text-ink-100 outline-none focus:border-ember-500"
      />
      {(["lines", "veils"] as const).map((list) => (
        <Button
          key={list}
          size="sm"
          disabled={busy || !text.trim()}
          onClick={() => onAccept(list, text)}
        >
          Add to {LIST_NAMES[list]}
        </Button>
      ))}
      <Button size="sm" variant="danger" disabled={busy} onClick={onDiscard}>
        Discard
      </Button>
    </li>
  );
}
