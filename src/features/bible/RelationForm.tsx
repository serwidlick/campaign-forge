import { useEffect, useId, useMemo, useRef, useState } from "react";

import { Button } from "@/components/Button";
import { kindById, type Element, type ElementSummary } from "@/lib/types";

import { filterMentionItems } from "./element-mention";
import {
  alreadyRelated,
  draftProblem,
  heldBack,
  inverseSentence,
  sentence,
  suggestedPairs,
  type Relation,
  type RelationDraft,
} from "./relation-model";

const FIELD =
  "w-full rounded border border-ink-700 bg-ink-900 px-2 py-1.5 text-sm text-ink-100 outline-none focus:border-ember-500";

interface Props {
  element: Element;
  elements: ElementSummary[];
  /** The row being changed, or null for a new one. */
  editing: Relation | null;
  /** The name to show for a target that is deleted or missing. */
  targetName: string;
  /** Shown before the first relation of a campaign is written. */
  warnHosts: boolean;
  /** Returns what went wrong, or null once the row is handed over. */
  onSave: (draft: RelationDraft) => string | null;
  onCancel: () => void;
}

/**
 * Adds or changes one relation. Nothing is saved while typing, so players
 * never receive half a sentence, and changed words are private again until
 * the GM ticks the box for them.
 */
export function RelationForm({
  element,
  elements,
  editing,
  targetName,
  warnHosts,
  onSave,
  onCancel,
}: Props) {
  const id = useId();
  const [draft, setDraft] = useState<RelationDraft>({
    element: editing?.element ?? "",
    label: editing?.label ?? "",
    inverse: editing?.inverse ?? "",
    shared: editing?.shared ?? false,
  });
  // The other wording was filled in from a pair, not typed.
  const [filled, setFilled] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);

  const pairs = useMemo(() => suggestedPairs(elements), [elements]);
  const target = elements.find((page) => page.id === draft.element);
  const name = target?.name ?? targetName;

  /** Other words or another page: what was shared before is not this. */
  function change(patch: Partial<RelationDraft>) {
    setDraft((now) => ({ ...now, ...patch, shared: false }));
    setProblem(null);
  }

  function changeLabel(label: string) {
    const pair = pairs.find(
      (p) => p.label.toLowerCase() === label.trim().toLowerCase(),
    );
    if (filled || !draft.inverse.trim()) {
      change({ label, inverse: pair?.inverse ?? "" });
      setFilled(!!pair);
    } else change({ label });
  }

  const incomplete = draftProblem(draft, element.id);
  const duplicate =
    !incomplete && alreadyRelated(draft, element, target, editing);
  const held =
    draft.shared && target
      ? heldBack(
          {
            index: -1,
            raw: editing?.raw ?? {},
            element: draft.element,
            label: draft.label,
            inverse: draft.inverse || null,
            shared: true,
          },
          element,
          { state: "open", page: target },
        )
      : null;

  return (
    <form
      aria-label={editing ? "Edit relation" : "Add relation"}
      className="my-2 space-y-3 rounded-md border border-ink-700 bg-ink-850/60 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        setProblem(incomplete ?? onSave(draft));
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        onCancel();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs text-ink-400">
          How {element.name} relates to the page
          <input
            ref={first}
            value={draft.label}
            list={`${id}-pairs`}
            autoComplete="off"
            placeholder="sister of, serves, owns"
            onChange={(event) => changeLabel(event.target.value)}
            className={`mt-1 ${FIELD}`}
            aria-label="Relation"
          />
        </label>
        <PagePicker
          elements={elements}
          exclude={element.id}
          value={draft.element}
          name={draft.element ? name : ""}
          onChange={(page) => change({ element: page })}
        />
        <label className="block text-xs text-ink-400 sm:col-span-2">
          How the page relates to {element.name} (optional)
          <input
            value={draft.inverse}
            list={`${id}-pairs`}
            autoComplete="off"
            placeholder="brother of, served by, owned by"
            onChange={(event) => {
              change({ inverse: event.target.value });
              setFilled(false);
            }}
            className={`mt-1 ${FIELD}`}
            aria-label="Relation read from the other page"
          />
        </label>
      </div>
      <datalist id={`${id}-pairs`}>
        {pairs.map((pair) => (
          <option key={pair.label} value={pair.label} />
        ))}
      </datalist>

      {!incomplete && (
        <div className="text-xs text-ink-400">
          <p>Both pages show this relation. They read:</p>
          <ul className="mt-1 space-y-0.5 text-ink-200">
            <li>{sentence(element.name, draft.label.trim(), name)}</li>
            <li>
              {inverseSentence(
                {
                  label: draft.label.trim(),
                  inverse: draft.inverse.trim() || null,
                },
                element.name,
                name,
              )}
            </li>
          </ul>
        </div>
      )}
      {duplicate && (
        <p className="text-xs text-amber-200">
          These pages already have this relation. You can still save another.
        </p>
      )}
      <label
        className={`flex items-start gap-2 text-xs ${incomplete ? "text-ink-600" : "text-ink-300"}`}
      >
        <input
          type="checkbox"
          checked={draft.shared}
          disabled={!!incomplete}
          onChange={(event) =>
            setDraft((now) => ({ ...now, shared: event.target.checked }))
          }
          className="mt-0.5 accent-ember-500"
        />
        <span>
          Players can see this
          <span className="block text-ink-500">
            Both wordings, for players who can open both pages. This shares
            neither page.
          </span>
        </span>
      </label>
      {held && <p className="text-xs text-amber-200">{held}</p>}
      {warnHosts && (
        <p className="rounded border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-100">
          Update every computer that hosts this campaign before you host again.
          Older versions can send private relations to players.
        </p>
      )}
      {problem && (
        <p role="alert" className="text-xs text-red-300">
          {problem}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm">
          Save
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** A page by name, with the same matching as the @ list in the text. */
function PagePicker({
  elements,
  exclude,
  value,
  name,
  onChange,
}: {
  elements: ElementSummary[];
  exclude: string;
  value: string;
  name: string;
  onChange: (id: string) => void;
}) {
  const id = useId();
  const [query, setQuery] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const items = useMemo(
    () =>
      query === null
        ? []
        : filterMentionItems(
            elements.filter((page) => page.id !== exclude),
            query,
          ),
    [elements, exclude, query],
  );
  const open = query !== null;
  const active = Math.min(index, items.length - 1);

  function pick(page: ElementSummary | undefined) {
    if (page) onChange(page.id);
    setQuery(null);
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        setQuery("");
        setIndex(0);
      } else if (items.length) {
        const step = event.key === "ArrowDown" ? 1 : -1;
        setIndex((active + step + items.length) % items.length);
      }
    } else if (event.key === "Enter" && open) {
      event.preventDefault();
      pick(items[active]);
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      setQuery(null);
    }
  }

  return (
    <div className="relative text-xs text-ink-400">
      <label htmlFor={id}>Page</label>
      <input
        id={id}
        role="combobox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={
          open && items[active] ? `${id}-${active}` : undefined
        }
        autoComplete="off"
        placeholder="Type a name"
        value={query ?? name}
        onChange={(event) => {
          setQuery(event.target.value);
          setIndex(0);
          // Never save the page chosen before under a newly typed name.
          if (value) onChange("");
        }}
        onKeyDown={onKeyDown}
        onBlur={() => setQuery(null)}
        className={`mt-1 ${FIELD}`}
      />
      {open && (
        <ul
          id={`${id}-list`}
          role="listbox"
          aria-label="Pages"
          className="absolute inset-x-0 z-20 mt-1 max-h-60 overflow-y-auto rounded-md border border-ink-700 bg-ink-900 py-1 shadow-xl shadow-black/40"
        >
          {items.length === 0 && (
            <li className="px-3 py-2 text-ink-500">No matching pages</li>
          )}
          {items.map((page, i) => (
            <li
              key={page.id}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              // Before the input's blur closes the list.
              onMouseDown={(event) => {
                event.preventDefault();
                pick(page);
              }}
              onMouseEnter={() => setIndex(i)}
              className={`flex cursor-pointer items-baseline justify-between gap-3 px-3 py-1.5 text-sm ${
                i === active ? "bg-ink-700/70 text-ink-100" : "text-ink-200"
              }`}
            >
              <span className="truncate">{page.name}</span>
              <span className="shrink-0 text-[11px] text-ink-500">
                {kindById(page.type).label}
              </span>
            </li>
          ))}
        </ul>
      )}
      <span className="sr-only" aria-live="polite">
        {open ? `${items.length} pages match` : ""}
      </span>
    </div>
  );
}
