import { Lexer } from "marked";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Dices,
  Pencil,
  UserPlus,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/Button";
import {
  bySessionNumber,
  displayName,
} from "@/features/sessions/session-model";
import { plainText } from "@/features/tables/table-model";
import { RANDOM_TABLE_KIND, elementIdFromHref, kindById } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";

import { textOf, useImproviseStore, type Npc } from "./improvise-store";
import {
  LINE_LABELS,
  NPC_LINES,
  npcCopy,
  npcName,
  readNpcTables,
  sessionInPlay,
  type NpcLine,
} from "./npc-model";
import { tidyLine } from "./table-choice";

const FIELD =
  "rounded-md border border-ink-700 bg-ink-950 px-2 py-1 text-sm text-ink-100 outline-none focus:border-ember-500";

/**
 * A stranger the players just met, over whatever page is open. Nothing is
 * written until Keep, and keeping leaves the workspace as it is. Docked, it
 * fills the space it is given instead of floating.
 */
export function ImproviseNpc({
  docked = false,
  onClose,
}: {
  docked?: boolean;
  onClose: () => void;
}) {
  const { npcs, at, rolling, roll, step } = useImproviseStore();
  const npc = npcs[at];
  const [choosing, setChoosing] = useState(false);
  const newButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    newButton.current?.focus();
    // Reopening shows the NPC that was here before.
    if (!useImproviseStore.getState().npcs.length) void roll();
  }, [roll]);

  return (
    <section
      role="dialog"
      aria-label="Improvise an NPC"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onClose();
      }}
      className={`flex flex-col gap-3 overflow-y-auto bg-ink-900 p-4 text-sm text-ink-200 ${
        docked
          ? "h-full"
          : "fixed right-[calc(1rem+var(--table-presence-right,0px))] top-[calc(3rem+var(--table-presence-top,0px))] z-30 max-h-[calc(100dvh-4rem-var(--table-presence-top,0px)-var(--table-presence-bottom,0px))] w-[min(26rem,calc(100vw-2rem))] rounded-xl border border-ink-700 shadow-xl"
      }`}
    >
      <header className="flex items-center gap-2">
        <h2 className="font-semibold text-ink-100">Improvise an NPC</h2>
        <span role="status" className="text-xs text-ink-400">
          {npc &&
            (npc.kept ? "Kept" : npc.attempt ? "Not finished" : "Not saved")}
        </span>
        <span className="flex-1" />
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="rounded p-1 text-ink-400 hover:bg-ink-800 hover:text-ink-200"
        >
          <X size={15} />
        </button>
      </header>

      {npc &&
        NPC_LINES.map((line) => (
          <Line key={`${npc.key} ${line}`} npc={npc} line={line} />
        ))}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          ref={newButton}
          size="sm"
          variant="ghost"
          aria-busy={rolling}
          onClick={() => void roll()}
        >
          <Dices size={14} /> New NPC
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={at === 0}
          onClick={() => step(-1)}
        >
          <ChevronLeft size={14} /> Previous
        </Button>
        {at < npcs.length - 1 && (
          <Button size="sm" variant="ghost" onClick={() => step(1)}>
            Next <ChevronRight size={14} />
          </Button>
        )}
        <span className="flex-1" />
        {npc && <KeepButton npc={npc} />}
      </div>

      {npc && <Outcome key={npc.key} npc={npc} />}

      <div className="border-t border-ink-800 pt-2">
        <button
          type="button"
          aria-expanded={choosing}
          onClick={() => setChoosing((v) => !v)}
          className="text-xs text-ink-400 hover:text-ink-200"
        >
          Choose tables…
        </button>
        {choosing && <TableChoices />}
      </div>
    </section>
  );
}

function Line({ npc, line }: { npc: Npc; line: NpcLine }) {
  const { edit, reroll } = useImproviseStore();
  const [editing, setEditing] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const { text, note } = npc.lines[line];
  const label = LINE_LABELS[line];
  const what = label.toLowerCase();

  function finish() {
    setEditing(false);
    editButton.current?.focus();
  }

  return (
    <div>
      <div className="flex items-start gap-1">
        <div className="min-w-0 flex-1">
          <div className="text-[11px] text-ink-500">{label}</div>
          {editing ? (
            <input
              autoFocus
              value={text}
              disabled={npc.saving}
              aria-label={label}
              onChange={(e) => edit(line, e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" && e.key !== "Escape") return;
                e.preventDefault();
                e.stopPropagation();
                finish();
              }}
              className={`w-full ${FIELD}`}
            />
          ) : (
            <p
              aria-live="polite"
              className={`break-words ${
                line === "name"
                  ? "font-serif text-xl font-semibold text-ink-100"
                  : "text-[15px] text-ink-100"
              }`}
            >
              {line === "name" ? text : <LineText text={text} />}
              {!text.trim() && <span className="text-ink-600">Empty</span>}
            </p>
          )}
        </div>
        <button
          ref={editButton}
          type="button"
          disabled={npc.saving}
          onClick={() => (editing ? finish() : setEditing(true))}
          aria-label={
            editing ? `Finish editing the ${what}` : `Edit the ${what}`
          }
          title={editing ? "Done" : "Edit"}
          className="mt-3 rounded p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-200 disabled:opacity-40"
        >
          {editing ? <Check size={14} /> : <Pencil size={14} />}
        </button>
        <button
          type="button"
          disabled={npc.saving}
          onClick={() => void reroll(line)}
          aria-label={`Reroll the ${what}`}
          title="Reroll this line"
          className="mt-3 rounded p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-200 disabled:opacity-40"
        >
          <Dices size={14} />
        </button>
      </div>
      {note && <p className="mt-0.5 text-xs text-amber-100">{note}</p>}
    </div>
  );
}

/** One line as it reads aloud, with links to pages that open them. */
export function LineText({ text }: { text: string }) {
  const navigate = useCampaignStore((s) => s.navigate);
  return Lexer.lexInline(tidyLine(text)).map((token, i) => {
    const id = token.type === "link" ? elementIdFromHref(token.href) : null;
    if (!id) return <span key={i}>{plainText([token])}</span>;
    return (
      <button
        key={i}
        type="button"
        onClick={(e) => void navigate(id, { pane: e.ctrlKey || e.metaKey })}
        title="Click to open here · Ctrl+click to open beside"
        className="element-chip"
      >
        {plainText([token])}
      </button>
    );
  });
}

function KeepButton({ npc }: { npc: Npc }) {
  const keep = useImproviseStore((s) => s.keep);
  return (
    <Button
      size="sm"
      disabled={npc.attempt?.changed || !npcName(textOf(npc))}
      // Still focusable, so the keyboard stays in the panel after a press.
      aria-disabled={npc.saving || !!npc.kept}
      className="aria-disabled:cursor-default aria-disabled:opacity-60"
      onClick={() => void keep()}
    >
      {npc.kept ? <Check size={14} /> : <UserPlus size={14} />}
      {npc.kept
        ? "Kept"
        : npc.saving
          ? "Saving…"
          : npc.attempt
            ? "Retry saving"
            : "Keep"}
    </Button>
  );
}

/** What Keep did, what stands in its way and where to go next. */
function Outcome({ npc }: { npc: Npc }) {
  const elements = useCampaignStore((s) => s.elements);
  const navigate = useCampaignStore((s) => s.navigate);
  const [copied, setCopied] = useState("");
  const { kept, attempt, error, linked } = npc;
  const name = npcName(textOf(npc));
  const own = kept?.id ?? attempt?.created?.id;
  const same = name
    ? elements.filter(
        (e) =>
          e.id !== own && e.name.trim().toLowerCase() === name.toLowerCase(),
      )
    : [];

  async function copy() {
    try {
      await navigator.clipboard.writeText(npcCopy(textOf(npc)));
      setCopied("Copied");
    } catch {
      setCopied("Could not copy. Select the lines and copy them by hand.");
    }
  }

  return (
    <>
      {!name && (
        <p className="text-xs text-ink-400">Give them a name to keep them.</p>
      )}
      {!kept && same[0] && (
        <p className="text-xs text-ink-400">
          {same.length > 1
            ? `${same.length} pages already have`
            : "A page already has"}{" "}
          this name:{" "}
          <button
            type="button"
            onClick={(e) =>
              void navigate(same[0]!.id, { pane: e.ctrlKey || e.metaKey })
            }
            className="element-chip"
          >
            {same[0].name}
          </button>{" "}
          ({kindById(same[0].type).label})
        </p>
      )}
      {error && (
        <div
          role="alert"
          className="space-y-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-100"
        >
          <p>
            {error}{" "}
            {attempt?.changed
              ? "Open it and paste the text there."
              : attempt?.created
                ? "The page exists, but its text is not saved yet."
                : ""}
          </p>
          {attempt?.changed && attempt.created && (
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void navigate(attempt.created!.id)}
              >
                Open
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void copy()}>
                <Copy size={13} /> Copy text
              </Button>
              <span role="status">{copied}</span>
            </div>
          )}
        </div>
      )}
      {kept && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void navigate(kept.id)}
          >
            Open
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void navigate(kept.id, { pane: true })}
          >
            Open beside
          </Button>
          <AddToSession disabled={!!npc.saving} />
          <span role="status" className="text-xs text-ink-400">
            {linked}
          </span>
        </div>
      )}
    </>
  );
}

function AddToSession({ disabled }: { disabled: boolean }) {
  const elements = useCampaignStore((s) => s.elements);
  const selectedId = useCampaignStore((s) => s.selectedId);
  const paneIds = useCampaignStore((s) => s.paneIds);
  const addToSession = useImproviseStore((s) => s.addToSession);
  const [picked, setPicked] = useState<string | null>(null);
  const sessions = elements
    .filter((e) => e.type === "session")
    .sort(bySessionNumber)
    .reverse();
  const session =
    sessions.find((e) => e.id === picked) ??
    sessionInPlay(elements, [selectedId, ...paneIds]);
  if (!session) return null;
  return (
    <span className="flex min-w-0 max-w-full items-center gap-1">
      <Button
        size="sm"
        variant="ghost"
        className="shrink-0"
        aria-disabled={disabled}
        onClick={() => void addToSession(session.id)}
      >
        Add to session
      </Button>
      <select
        value={session.id}
        onChange={(e) => setPicked(e.target.value)}
        aria-label="Session"
        className={`min-w-0 ${FIELD} text-xs`}
      >
        {sessions.map((e) => (
          <option key={e.id} value={e.id}>
            {displayName(e)}
          </option>
        ))}
      </select>
    </span>
  );
}

function TableChoices() {
  const campaign = useCampaignStore((s) => s.campaign);
  const elements = useCampaignStore((s) => s.elements);
  const { chooseTable, copyStarters, copying } = useImproviseStore();
  const chosen = readNpcTables(campaign);
  const tables = elements
    .filter((e) => e.type === RANDOM_TABLE_KIND)
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div className="mt-2 space-y-2">
      {NPC_LINES.map((line) => {
        const id = chosen[line];
        return (
          <label
            key={line}
            className="flex items-center gap-2 text-xs text-ink-400"
          >
            <span className="w-12">{LINE_LABELS[line]}</span>
            <select
              aria-label={`Table for the ${LINE_LABELS[line].toLowerCase()}`}
              value={id ?? ""}
              disabled={copying.busy}
              onChange={(e) => void chooseTable(line, e.target.value || null)}
              className={`min-w-0 flex-1 ${FIELD}`}
            >
              <option value="">Starter list</option>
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
        Copy the starter lists into this campaign
      </Button>
      <p role="status" className="text-xs text-ink-400">
        {copying.busy ? "Copying…" : copying.message}
      </p>
    </div>
  );
}
