import { ChevronRight, Copy, Dices, UserPlus, X } from "lucide-react";
import { useState, type FormEvent } from "react";

import { Button } from "@/components/Button";
import { LineText } from "@/features/improvise/ImproviseNpc";
import { plainLine } from "@/features/improvise/table-choice";
import { entryOn, isJournal, todayIso } from "@/features/journal/journal-model";
import { isShared } from "@/features/player/player-model";
import { RANDOM_TABLE_KIND } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";

import { ORACLE_LABELS } from "./solo-model";
import { LIKELIHOODS, ORACLES, readSolo } from "./solo-setting";
import { blockFor, useSoloStore, type SoloResult } from "./solo-store";

const FIELD =
  "rounded-md border border-ink-700 bg-ink-950 px-2 py-1 text-sm text-ink-100 outline-none focus:border-ember-500";
const HEADING =
  "text-[11px] font-semibold uppercase tracking-wider text-ink-500";

/**
 * Answers questions for someone playing without a group. Rolling writes
 * nothing: a result reaches the journal only through Add to entry.
 */
export function OraclePanel({
  onClose,
  onImprovise,
}: {
  onClose: () => void;
  onImprovise: (opener: HTMLElement) => void;
}) {
  const { results, shown, problem, rolling, roll, show } = useSoloStore();
  const [choosing, setChoosing] = useState(false);
  const result = results.find((r) => r.key === shown);
  const earlier = results.filter((r) => r !== result).reverse();

  return (
    <section
      aria-label="Oracle"
      className="flex h-full flex-col overflow-y-auto bg-ink-900 text-sm text-ink-200"
    >
      <header className="flex items-center border-b border-ink-800 px-4 py-2">
        <h2 className="flex-1 font-semibold text-ink-100">Oracle</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Hide the Oracle"
          title="Hide the Oracle"
          className="rounded p-1 text-ink-400 hover:bg-ink-800 hover:text-ink-200"
        >
          <X size={15} />
        </button>
      </header>

      <div className="space-y-4 p-4">
        <Ask />
        <div className="space-y-1.5">
          <h3 className={HEADING}>Prompt</h3>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void roll({ kind: "prompt" })}
            title="Roll two words to think from"
          >
            <Dices size={14} /> Prompt me
          </Button>
        </div>
        <RollTable />
        <Button
          size="sm"
          variant="ghost"
          onClick={(e) => onImprovise(e.currentTarget)}
        >
          <UserPlus size={14} /> Improvise NPC
        </Button>

        {problem && (
          <p role="alert" className="text-xs text-amber-100">
            {problem}
          </p>
        )}
        <div aria-live="polite" aria-busy={rolling}>
          {result && <Result key={result.key} result={result} />}
        </div>
        {result && <Actions result={result} />}

        {earlier.length > 0 && (
          <div>
            <h3 className={HEADING}>Earlier</h3>
            <ul className="mt-1">
              {earlier.map((r) => (
                <li key={r.key}>
                  <button
                    type="button"
                    onClick={() => show(r.key)}
                    title="Show this result again"
                    className="w-full rounded px-1 py-0.5 text-left text-xs text-ink-300 hover:bg-ink-800"
                  >
                    <span className="text-ink-500">{r.title}: </span>
                    {plainLine(r.text)}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="border-t border-ink-800 pt-2">
          <button
            type="button"
            aria-expanded={choosing}
            onClick={() => setChoosing((v) => !v)}
            className="text-xs text-ink-400 hover:text-ink-200"
          >
            Choose oracle tables…
          </button>
          {choosing && <TableChoices />}
        </div>
      </div>
    </section>
  );
}

function Ask() {
  const { question, likelihood, setQuestion, setLikelihood, roll } =
    useSoloStore();

  function submit(e: FormEvent) {
    e.preventDefault();
    void roll({ kind: "ask", question, likelihood });
  }

  return (
    <form onSubmit={submit} className="space-y-2">
      <label className="block">
        <span className={HEADING}>Ask</span>
        <input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="A yes or no question (optional)"
          className={`mt-1 w-full ${FIELD}`}
        />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <fieldset className="flex flex-1 overflow-hidden rounded-md border border-ink-700 text-xs">
          <legend className="sr-only">How likely is a yes?</legend>
          {LIKELIHOODS.map((option) => (
            <label
              key={option}
              className={`flex-1 cursor-pointer px-2 py-1 text-center has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-ember-500 ${
                option === likelihood
                  ? "bg-ember-500/25 text-ember-200"
                  : "text-ink-300 hover:bg-ink-800"
              }`}
            >
              <input
                type="radio"
                name="oracle-likelihood"
                className="sr-only"
                checked={option === likelihood}
                onChange={() => setLikelihood(option)}
              />
              {ORACLE_LABELS[option]}
            </label>
          ))}
        </fieldset>
        <Button size="sm" type="submit">
          Ask
        </Button>
      </div>
    </form>
  );
}

function RollTable() {
  const elements = useCampaignStore((s) => s.elements);
  const recent = useSoloStore((s) => s.recent);
  const roll = useSoloStore((s) => s.roll);
  const [picked, setPicked] = useState("");
  const tables = elements
    .filter((e) => e.type === RANDOM_TABLE_KIND)
    .sort((a, b) => a.name.localeCompare(b.name));
  const used = recent.flatMap((id) => tables.find((e) => e.id === id) ?? []);
  const others = tables.filter((e) => !used.includes(e));
  const id = (tables.find((e) => e.id === picked) ?? used[0] ?? others[0])?.id;
  const options = (list: typeof tables) =>
    list.map((e) => (
      <option key={e.id} value={e.id}>
        {e.name}
      </option>
    ));

  return (
    <div className="space-y-1.5">
      <h3 className={HEADING}>Roll a table</h3>
      {id ? (
        <div className="flex items-center gap-2">
          <select
            aria-label="Table to roll"
            value={id}
            onChange={(e) => setPicked(e.target.value)}
            className={`min-w-0 flex-1 ${FIELD}`}
          >
            {used.length > 0 && (
              <optgroup label="Last used">{options(used)}</optgroup>
            )}
            {others.length > 0 && (
              <optgroup label={used.length ? "Other tables" : "Tables"}>
                {options(others)}
              </optgroup>
            )}
          </select>
          <Button size="sm" onClick={() => void roll({ kind: "table", id })}>
            Roll
          </Button>
        </div>
      ) : (
        <p className="text-xs text-ink-500">
          This campaign has no random tables yet.
        </p>
      )}
    </div>
  );
}

function Result({ result }: { result: SoloResult }) {
  return (
    <div className="rounded-lg border border-ink-700 bg-ink-950 p-3">
      <p className="break-words text-xs text-ink-400">{result.title}</p>
      <p className="mt-1 break-words font-serif text-xl font-semibold text-ink-100">
        <LineText text={result.text} />
      </p>
      {result.came && (
        <p className="mt-1 text-xs text-ink-500">{result.came}</p>
      )}
      {result.note && (
        <p className="mt-1 text-xs text-amber-100">{result.note}</p>
      )}
    </div>
  );
}

function Actions({ result }: { result: SoloResult }) {
  const { adding, starting, notice, add, roll } = useSoloStore();
  const selected = useCampaignStore((s) => s.selected);
  const elements = useCampaignStore((s) => s.elements);
  const entry = selected && isJournal(selected) ? selected : null;
  const conflict = useCampaignStore((s) => !!entry && !!s.conflicts[entry.id]);
  const [copied, setCopied] = useState("");
  const { source } = result;

  async function copy() {
    try {
      await navigator.clipboard.writeText(blockFor(result));
      setCopied("Copied.");
    } catch {
      setCopied("Could not copy.");
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={conflict}
          // Still focusable, so the keyboard keeps its place while it works.
          aria-disabled={adding || starting}
          onClick={() => {
            setCopied("");
            void add(entry?.id ?? null);
          }}
        >
          {entry
            ? "Add to entry"
            : entryOn(elements, todayIso())
              ? "Open today’s entry and add"
              : "Start today’s entry and add"}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void copy()}>
          <Copy size={13} /> Copy
        </Button>
        {source && (
          <Button size="sm" variant="ghost" onClick={() => void roll(source)}>
            <Dices size={13} /> Roll again
          </Button>
        )}
      </div>
      {entry && (
        <p className="flex items-center gap-1 text-xs text-ink-500">
          <ChevronRight size={12} className="shrink-0" />
          <span className="truncate">{entry.name}</span>
        </p>
      )}
      {entry && isShared(entry) && (
        <p className="text-xs text-ember-200">This entry is shared.</p>
      )}
      {conflict && (
        <p className="text-xs text-amber-100">
          This entry was changed somewhere else. Choose a version above it
          first.
        </p>
      )}
      <p role="status" className="text-xs text-ink-400">
        {adding ? "Adding…" : copied || notice}
      </p>
    </div>
  );
}

function TableChoices() {
  const campaign = useCampaignStore((s) => s.campaign);
  const elements = useCampaignStore((s) => s.elements);
  const { chooseTable, copyStarters, copying } = useSoloStore();
  const { tables: chosen } = readSolo(campaign);
  const tables = elements
    .filter((e) => e.type === RANDOM_TABLE_KIND)
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div className="mt-2 space-y-2">
      {ORACLES.map((oracle) => {
        const id = chosen[oracle];
        return (
          <label
            key={oracle}
            className="flex items-center gap-2 text-xs text-ink-400"
          >
            <span className="w-14">{ORACLE_LABELS[oracle]}</span>
            <select
              aria-label={`Table for ${ORACLE_LABELS[oracle]}`}
              value={id ?? ""}
              disabled={copying.busy}
              onChange={(e) => void chooseTable(oracle, e.target.value || null)}
              className={`min-w-0 flex-1 ${FIELD}`}
            >
              <option value="">Starter table</option>
              {id && !tables.some((e) => e.id === id) && (
                <option value={id}>Missing table</option>
              )}
              {tables.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </select>
          </label>
        );
      })}
      <Button
        size="sm"
        variant="ghost"
        disabled={copying.busy}
        onClick={() => void copyStarters()}
      >
        Copy the starter oracles into this campaign
      </Button>
      <p role="status" className="text-xs text-ink-400">
        {copying.busy ? "Copying…" : copying.message}
      </p>
    </div>
  );
}
