import type { Element } from "@/lib/types";
import { sheetPatch, type SheetChange } from "@/lib/sheet-edits.js";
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

function overlaps(left: string[], right: string[]) {
  return (
    left.every((part, i) => part === right[i]) ||
    right.every((part, i) => part === left[i])
  );
}

// Report a list as a single field. A stale position in an id-less list
// cannot be matched safely to a row in another revision.
export function SheetDraftError({
  failure,
  draft,
  host,
  retry,
  discard,
}: {
  failure: SheetFailure;
  draft: Sheet5e;
  host: Element;
  retry: () => void;
  discard: () => void;
}) {
  const local = sheetPatch(failure.base, draft).changes;
  const stale = host.version && host.version !== failure.version;
  const latest = stale ? readSheet5e(host.sheet) : null;
  const incoming = latest ? sheetPatch(failure.base, latest).changes : [];
  const conflicts = local.flatMap((mine) => {
    const theirs = incoming.find((c) => overlaps(mine.path, c.path));
    if (!theirs) return [];
    const key = mine.path.join(".");
    const sameField = key === theirs.path.join(".");
    if (sameField && JSON.stringify(mine) === JSON.stringify(theirs)) return [];
    const scalar =
      sameField &&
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
        <button type="button" className={TEXT_BUTTON} onClick={discard}>
          Discard draft and use host copy
        </button>
      </div>
    </div>
  );
}
