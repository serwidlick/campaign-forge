import type { Element } from "@/lib/types";
import {
  rebaseDraft,
  sheetPatch,
  type SheetChange,
} from "@/lib/sheet-edits.js";
import { readSheet5e, type Sheet5e } from "./dnd5e-model";
import { TEXT_BUTTON } from "./SheetSection";

export interface SheetFailure {
  message: string;
  base: Sheet5e;
  version: string;
  host?: Element;
}

function display(change: SheetChange) {
  if ("remove" in change) return "removed";
  const v = change.value;
  if (v === null || v === "") return "blank";
  if (Array.isArray(v)) return `${v.length} rows`;
  return String(v);
}

// Report a list as a single field. A stale position in an id-less list
// cannot be matched safely to a row in another revision.
export function SheetDraftError({
  failure,
  draft,
  host,
  retry,
  yieldTo,
  discard,
}: {
  failure: SheetFailure;
  draft: Sheet5e;
  host: Element;
  retry: () => void;
  /** Takes the host's value where both changed one, and saves the rest. */
  yieldTo: (host: Element) => void;
  discard: () => void;
}) {
  const local = sheetPatch(failure.base, draft).changes;
  const stale = host.version && host.version !== failure.version;
  const latest = stale ? readSheet5e(host.sheet) : null;
  const incoming = latest ? sheetPatch(failure.base, latest).changes : [];
  const both = latest ? rebaseDraft(failure.base, draft, latest).conflicts : [];
  const conflicts = both.flatMap((path) => {
    const key = path.join(".");
    const at = (c: SheetChange) => c.path.join(".") === key;
    const mine = local.find(at);
    const theirs = incoming.find(at);
    const scalar =
      mine &&
      theirs &&
      [mine, theirs].every(
        (c) =>
          "value" in c && (c.value === null || typeof c.value !== "object"),
      );
    return [
      <li key={key}>
        <strong>{key}</strong>
        {scalar && ` · Your draft ${display(mine)} · Host ${display(theirs)}`}
      </li>,
    ];
  });
  return (
    <div
      className="space-y-2 rounded-md border border-ember-500/50 p-3 text-sm text-ember-200 [overflow-wrap:anywhere]"
      role="alert"
    >
      <p>Sheet not saved. {failure.message}</p>
      <p>
        Your draft is still open.{" "}
        {local.map((c) => c.path.join(".")).join(", ")}
      </p>
      {conflicts.length > 0 && (
        <>
          <p>Changed on both copies</p>
          <ul>{conflicts}</ul>
        </>
      )}
      {stale && (
        <p>
          The host has a newer copy. Keep a note of your edits before discarding
          the draft.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={TEXT_BUTTON} onClick={retry}>
          Retry
        </button>
        {conflicts.length > 0 && (
          <button
            type="button"
            className={TEXT_BUTTON}
            onClick={() => yieldTo(host)}
          >
            Use the host’s values there and keep my other edits
          </button>
        )}
        <button type="button" className={TEXT_BUTTON} onClick={discard}>
          Discard draft and use host copy
        </button>
      </div>
    </div>
  );
}
