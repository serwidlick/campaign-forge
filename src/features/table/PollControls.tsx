import { ChartBarBig, Plus, X } from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/Button";
import { letterOf, tally, turnout } from "@/lib/table-poll.js";
import { errorMessage, table } from "@/lib/tauri";
import type { HostPoll, PollCommand } from "@/lib/types";
import { useTableStore } from "@/stores/table-store";

// The limits the host enforces (src-tauri/src/table/server/polls.rs).
const MAX_QUESTION = 160;
const MAX_OPTION = 80;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 6;
const REFRESH_MS = 1500;

const field =
  "w-full rounded-md border border-ink-700 bg-ink-950 px-3 py-2 text-sm text-ink-100 focus:border-ember-400";

interface Draft {
  question: string;
  options: string[];
  onScreen: boolean;
}

const EMPTY: Draft = { question: "", options: ["", ""], onScreen: true };

/** Whether the TVs really have the poll, not just whether they should. */
function screenNote({ onScreen, screensConnected, screensShowing }: HostPoll) {
  if (!screensConnected) return "No TV is connected.";
  if (!onScreen) return "Not on the TVs.";
  const all = screensConnected === 1 ? "the TV" : "all TVs";
  if (screensShowing === screensConnected) return `Showing on ${all}.`;
  return `Showing on ${screensShowing} of ${screensConnected} TVs. A blanked TV stays blank until you show the poll again.`;
}

/** Ask the table a question: the GM's button, and the dialog behind it. */
export function PollButton() {
  const hosting = useTableStore((s) => s.hosting);
  const refreshHost = useTableStore((s) => s.refreshHost);
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  // Kept here, so closing the dialog does not lose a half-written poll.
  const [draft, setDraft] = useState(EMPTY);
  const [writing, setWriting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const heading = useId();
  const poll = hosting?.poll ?? null;
  const watching = !!hosting && (open || !!poll);

  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);
  useEffect(() => {
    if (!watching) return;
    const id = setInterval(() => void refreshHost(), REFRESH_MS);
    return () => clearInterval(id);
  }, [watching, refreshHost]);

  if (!hosting) return null;

  async function run(command: PollCommand) {
    setBusy(true);
    setError(null);
    try {
      useTableStore.setState({ hosting: await table.poll(command) });
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function start() {
    if (!(await run({ action: "start", ...draft }))) return;
    setDraft({ ...EMPTY, onScreen: draft.onScreen });
    setWriting(false);
  }

  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        className="shrink-0 border border-ink-700"
        aria-haspopup="dialog"
        title={poll?.question ?? "Ask the players a question"}
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        <ChartBarBig
          size={14}
          aria-hidden
          className={poll ? "text-ember-400" : ""}
        />
        Poll
        {poll && (
          <span className="tabular-nums text-ink-400">
            {poll.open ? `${poll.voted}/${poll.voters}` : "closed"}
          </span>
        )}
      </Button>
      {open && (
        <dialog
          ref={dialog}
          onKeyDown={(event) => event.stopPropagation()}
          onClose={() => setOpen(false)}
          aria-labelledby={heading}
          className="m-auto max-h-[90vh] w-[min(32rem,94vw)] rounded-xl border border-ink-700 bg-ink-900 text-sm text-ink-200 shadow-2xl backdrop:bg-black/60"
        >
          <header className="flex items-center gap-3 border-b border-ink-800 px-5 py-4">
            <h2
              id={heading}
              className="flex-1 font-serif text-xl font-semibold text-ink-100"
            >
              {poll && !writing ? "Live poll" : "New poll"}
            </h2>
            <Button
              size="sm"
              variant="ghost"
              aria-label="Close poll"
              onClick={() => dialog.current?.close()}
            >
              <X size={16} />
            </Button>
          </header>
          <div className="space-y-4 p-5">
            {error && (
              <p role="alert" className="text-red-300">
                {error}
              </p>
            )}
            {poll && !writing ? (
              <RunningPoll
                poll={poll}
                busy={busy}
                run={run}
                onNew={() => setWriting(true)}
              />
            ) : (
              <PollForm
                draft={draft}
                setDraft={setDraft}
                busy={busy}
                replacing={!!poll}
                onStart={() => void start()}
                onBack={() => setWriting(false)}
              />
            )}
          </div>
        </dialog>
      )}
    </>
  );
}

function PollForm({
  draft,
  setDraft,
  busy,
  replacing,
  onStart,
  onBack,
}: {
  draft: Draft;
  setDraft: (draft: Draft) => void;
  busy: boolean;
  /** A poll is running, and starting this one ends it. */
  replacing: boolean;
  onStart: () => void;
  onBack: () => void;
}) {
  const { question, options, onScreen } = draft;
  const ready =
    question.trim() &&
    options.filter((option) => option.trim()).length >= MIN_OPTIONS;
  const setOptions = (next: string[]) => setDraft({ ...draft, options: next });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (ready && !busy) onStart();
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <label className="block space-y-1.5">
        <span className="text-xs text-ink-400">Question</span>
        <input
          autoFocus
          className={field}
          maxLength={MAX_QUESTION}
          placeholder="What should the party do?"
          value={question}
          onChange={(e) => setDraft({ ...draft, question: e.target.value })}
        />
      </label>
      <fieldset className="space-y-2">
        <legend className="mb-1.5 text-xs text-ink-400">Answers</legend>
        {options.map((option, index) => (
          <div key={index} className="flex items-center gap-2">
            <span
              aria-hidden
              className="w-4 shrink-0 font-semibold text-ember-400"
            >
              {letterOf(index)}
            </span>
            <input
              className={field}
              aria-label={`Answer ${letterOf(index)}`}
              maxLength={MAX_OPTION}
              value={option}
              onChange={(e) =>
                setOptions(
                  options.map((o, i) => (i === index ? e.target.value : o)),
                )
              }
            />
            {options.length > MIN_OPTIONS && (
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Remove answer ${letterOf(index)}`}
                onClick={() =>
                  setOptions(options.filter((_, i) => i !== index))
                }
              >
                <X size={14} />
              </Button>
            )}
          </div>
        ))}
        {options.length < MAX_OPTIONS && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setOptions([...options, ""])}
          >
            <Plus size={14} aria-hidden /> Add answer
          </Button>
        )}
      </fieldset>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={onScreen}
          onChange={(e) => setDraft({ ...draft, onScreen: e.target.checked })}
        />
        Show on TVs
      </label>
      <p className="text-xs text-ink-500">
        Players vote on their own devices. Everyone sees the count, but not who
        chose what.
        {replacing && " Starting this poll ends the one that is running."}
      </p>
      <div className="flex justify-end gap-2">
        {replacing && (
          <Button variant="ghost" onClick={onBack}>
            Back
          </Button>
        )}
        <Button type="submit" disabled={!ready || busy}>
          Start poll
        </Button>
      </div>
    </form>
  );
}

function RunningPoll({
  poll,
  busy,
  run,
  onNew,
}: {
  poll: HostPoll;
  busy: boolean;
  run: (command: PollCommand) => Promise<boolean>;
  onNew: () => void;
}) {
  const { id, open, onScreen, screensConnected, screensShowing } = poll;
  // A TV blanked since needs the poll shown again, not hidden.
  const showing = onScreen && (!screensConnected || screensShowing > 0);
  return (
    <>
      <p dir="auto" className="text-base font-medium break-words text-ink-100">
        {poll.question}
      </p>
      <ol className="space-y-2">
        {tally(poll).map(({ text, votes, percent, won }, index) => (
          <li
            key={index}
            className={`relative flex gap-3 overflow-hidden rounded-md border bg-ink-950 px-3 py-2 ${
              won ? "border-ember-400" : "border-ink-700"
            }`}
          >
            <span
              aria-hidden
              className="absolute inset-y-0 left-0 bg-ember-500/25 transition-[width] motion-reduce:transition-none"
              style={{ width: `${percent}%` }}
            />
            <span className="relative font-semibold text-ember-400">
              {letterOf(index)}
            </span>
            <span dir="auto" className="relative min-w-0 flex-1 break-words">
              {text}
            </span>
            <span className="relative tabular-nums">{votes}</span>
          </li>
        ))}
      </ol>
      <p role="status" className="text-xs text-ink-400">
        {turnout(poll)}. {screenNote(poll)}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={busy}
          onClick={() => void run({ action: "voting", id, open: !open })}
        >
          {open ? "Close voting" : "Reopen voting"}
        </Button>
        <Button
          variant="ghost"
          className="border border-ink-700"
          disabled={busy}
          onClick={() => void run({ action: "screen", id, on: !showing })}
        >
          {showing ? "Hide from TVs" : "Show on TVs"}
        </Button>
        <span className="flex-1" />
        <Button variant="ghost" disabled={busy} onClick={onNew}>
          New poll
        </Button>
        <Button
          variant="danger"
          disabled={busy}
          onClick={() => void run({ action: "end", id })}
        >
          End poll
        </Button>
      </div>
    </>
  );
}
