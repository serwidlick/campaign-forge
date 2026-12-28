import { Inbox, X } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";

import { Button } from "@/components/Button";
import { formatIsoDate } from "@/features/journal/journal-model";
import { displayName } from "@/features/sessions/session-model";
import { errorMessage } from "@/lib/tauri";
import {
  ELEMENT_FAMILIES,
  ELEMENT_KINDS,
  kindById,
  type Capture,
  type CaptureReaders,
} from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import { useCaptureStore, waitingLines } from "@/stores/capture-store";

import {
  byDate,
  CAPTURE_LIMIT,
  lengthOf,
  lineKey,
  oneLine,
  pageChoices,
  plural,
  readersText,
  refOf,
  sessionChoices,
  sessionOn,
} from "./capture-model";
import { copyText } from "./copy-text";
import { newEntry, newPage, sortLines } from "./sort-lines";

type Task = "page" | "new" | "journal" | "edit";

const FIELD =
  "rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm text-ink-100 outline-none focus:border-ember-500";

/** "Captures": the lines written down during play, and where they go. */
export function CapturesPanel({ onClose }: { onClose: () => void }) {
  const list = useCaptureStore((s) => s.list);
  const listError = useCaptureStore((s) => s.listError);
  const online = useCaptureStore((s) => s.online);
  const refresh = useCaptureStore((s) => s.refresh);
  const settle = useCaptureStore((s) => s.settle);
  const navigate = useCampaignStore((s) => s.navigate);
  const holdMain = useCampaignStore((s) => s.holdMain);
  const elements = useCampaignStore((s) => s.elements);

  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  /** The one form open at a time: on a line, or on the selection. */
  const [form, setForm] = useState<{ on: string; task: Task } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ text: string; page?: string } | null>(
    null,
  );

  // A page opened beside must not take this column.
  useEffect(() => holdMain(), [holdMain]);

  const waiting = useMemo(() => waitingLines(list), [list]);
  const settled = useMemo(
    () => list?.lines.filter((l) => l.settled).reverse() ?? [],
    [list],
  );
  const selected = waiting.filter((l) => chosen.has(lineKey(l)));
  const off = busy || !online;

  async function run(work: () => Promise<{ text: string; page?: string }>) {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      setDone(await work());
      setForm(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const discard = (line: Capture) =>
    run(async () => {
      await settle([refOf(line)], { type: "discarded" });
      return { text: "Discarded. It is under Sorted if you want it back." };
    });

  const sorted = (lines: Capture[], page: string, name: string) => {
    setChosen(new Set());
    setForm(null);
    setError(null);
    setDone({
      text: `Added ${plural(lines.length, "line")} to ${name}.`,
      page,
    });
  };

  const toggle = (key: string) =>
    setChosen((old) => {
      const next = new Set(old);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const open = (id: string) => void navigate(id, { pane: true });

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-start gap-3 border-b border-ink-800 px-6 py-4">
        <div className="flex-1">
          <h1 className="flex items-center gap-2 font-serif text-2xl font-semibold text-ink-100">
            <Inbox size={20} className="text-ember-400" /> Captures
          </h1>
          <p className="mt-1 text-xs text-ink-400">
            Lines written down with Ctrl+J. Only GMs see them. They stay in the
            campaign’s captures folder after you sort them.
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close">
          <X size={14} />
        </Button>
      </header>
      <div className="flex-1 overflow-y-auto px-8 py-6">
        <div className="mx-auto max-w-3xl space-y-6 text-sm">
          {!online && (
            <p role="status" className="text-amber-200">
              The hosting computer can’t be reached. You can sort lines when it
              is back.
            </p>
          )}
          {listError && (
            <div role="alert" className="flex flex-wrap gap-2 text-red-300">
              <span className="min-w-0 break-words">
                Couldn’t read the captured lines. {listError}
              </span>
              <Button size="sm" variant="ghost" onClick={() => void refresh()}>
                Try again
              </Button>
            </div>
          )}
          {error && (
            <p role="alert" className="break-words text-red-300">
              {error}
            </p>
          )}
          {done && (
            <p role="status" className="text-emerald-300">
              {done.text}{" "}
              {done.page && (
                <button
                  type="button"
                  className="underline"
                  onClick={() => open(done.page!)}
                >
                  Open
                </button>
              )}
            </p>
          )}
          <FileNotes />

          {selected.length > 0 && (
            <div className="sticky top-0 z-10 space-y-2 rounded-md border border-ink-700 bg-ink-900 px-3 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="flex-1 text-ink-200">
                  {plural(selected.length, "line")} selected
                </span>
                <Button
                  size="sm"
                  disabled={off}
                  onClick={() => setForm({ on: "", task: "journal" })}
                >
                  Add to journal
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setChosen(new Set())}
                >
                  Clear
                </Button>
              </div>
              {form?.on === "" && (
                <SortForm
                  task="journal"
                  lines={selected}
                  disabled={off}
                  onDone={sorted}
                  onCancel={() => setForm(null)}
                />
              )}
            </div>
          )}

          {list && waiting.length === 0 && (
            <p className="text-ink-500">
              Nothing is waiting. Press Ctrl+J, or the Capture button at the
              bottom of the window, to write down a line without leaving the
              page you are on.
            </p>
          )}
          {!list && !listError && <p className="text-ink-500">Loading…</p>}

          {byDate(waiting).map((day) => (
            <section key={day.date} className="space-y-2">
              <DayHeading date={day.date} />
              <ul className="space-y-2">
                {day.lines.map((line) => {
                  const key = lineKey(line);
                  const task = form?.on === key ? form.task : null;
                  const start = (next: Task) => {
                    setError(null);
                    setForm(task === next ? null : { on: key, task: next });
                  };
                  return (
                    <li
                      key={key}
                      className="space-y-2 rounded-md border border-ink-800 bg-ink-900 px-3 py-2"
                    >
                      <label className="flex items-baseline gap-3">
                        <input
                          type="checkbox"
                          checked={chosen.has(key)}
                          onChange={() => toggle(key)}
                          aria-label={`Select ${line.text}`}
                        />
                        <span className="font-mono text-xs text-ink-500">
                          {line.time.slice(0, 5)}
                        </span>
                        <span className="min-w-0 flex-1 break-words text-ink-100">
                          {line.text}
                        </span>
                      </label>
                      <CopyWarning line={line} />
                      <div className="flex flex-wrap gap-1">
                        {(
                          [
                            ["page", "Add to page"],
                            ["new", "New page"],
                            ["journal", "Add to journal"],
                            ["edit", "Edit"],
                          ] as [Task, string][]
                        ).map(([id, label]) => (
                          <Button
                            key={id}
                            size="sm"
                            variant="ghost"
                            disabled={off}
                            aria-expanded={task === id}
                            onClick={() => start(id)}
                          >
                            {label}
                          </Button>
                        ))}
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={off}
                          onClick={() => void discard(line)}
                        >
                          Discard
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            void copyText(line.text).then((ok) =>
                              setDone({
                                text: ok ? "Copied." : "Couldn’t copy.",
                              }),
                            )
                          }
                        >
                          Copy
                        </Button>
                      </div>
                      {task === "edit" && (
                        <EditForm
                          line={line}
                          disabled={off}
                          onCancel={() => setForm(null)}
                          onSave={(text) =>
                            void run(async () => {
                              await useCaptureStore
                                .getState()
                                .edit(refOf(line), text);
                              return { text: "Changed." };
                            })
                          }
                        />
                      )}
                      {task && task !== "edit" && (
                        <SortForm
                          key={task}
                          task={task}
                          lines={[line]}
                          disabled={off}
                          onDone={sorted}
                          onCancel={() => setForm(null)}
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}

          {settled.length > 0 && (
            <details>
              <summary className="cursor-pointer text-ink-300">
                Sorted ({settled.length})
              </summary>
              <ul className="mt-3 space-y-2">
                {settled.map((line) => {
                  const { outcome } = line;
                  const page =
                    outcome?.type === "sorted" &&
                    elements.find((e) => e.id === outcome.id);
                  return (
                    <li
                      key={lineKey(line)}
                      className="flex flex-wrap items-baseline gap-x-3 gap-y-1"
                    >
                      <span className="text-xs text-ink-500">
                        {dayName(line.date)} {line.time.slice(0, 5)}
                      </span>
                      <span className="min-w-0 flex-1 break-words text-ink-300">
                        {line.text}
                      </span>
                      {page ? (
                        <button
                          type="button"
                          className="text-xs text-ember-300 hover:underline"
                          onClick={() => open(page.id)}
                        >
                          {displayName(page)}
                        </button>
                      ) : (
                        <span className="text-xs text-ink-500">
                          {outcome?.type === "sorted"
                            ? `${outcome.name} (deleted)`
                            : outcome
                              ? "Discarded"
                              : "Ticked in the file"}
                        </span>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={off}
                        title="Make it wait again. A page it was added to keeps it."
                        onClick={() =>
                          void run(async () => {
                            await settle([refOf(line)], { type: "waiting" });
                            return {
                              text:
                                outcome?.type === "sorted"
                                  ? "Waiting again. The page it was added to still has it."
                                  : "Waiting again.",
                            };
                          })
                        }
                      >
                        Put back
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </details>
          )}
        </div>
      </div>
    </div>
  );
}

function dayName(date: string): string {
  return /^\d{4}-\d\d-\d\d$/.test(date) ? formatIsoDate(date) : date;
}

function DayHeading({ date }: { date: string }) {
  return (
    <h2 className="border-b border-ink-800 pb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-300">
      {dayName(date)}
    </h2>
  );
}

/** What the files hold besides captures. None of it is changed. */
function FileNotes() {
  const list = useCaptureStore((s) => s.list);
  if (!list) return null;
  return (
    <>
      {list.unreadable.length > 0 && (
        <p role="alert" className="break-words text-amber-200">
          These files in the captures folder could not be read as text, so their
          lines are missing here: {list.unreadable.join(", ")}
        </p>
      )}
      {list.unrecognised > 0 && (
        <p className="text-xs text-ink-500">
          {plural(list.unrecognised, "other line is", "other lines are")} in
          these files too. Campaign Forge doesn’t read them as captures and
          leaves them as they are.
        </p>
      )}
    </>
  );
}

function CopyWarning({ line }: { line: Capture }) {
  if (line.copies < 2) return null;
  return (
    <div className="text-xs text-amber-200">
      This line is in the captures folder {line.copies} times, probably from a
      sync conflict. It is shown once, and sorting it marks every copy.
      {line.otherTexts.map((text) => (
        <p key={text} className="break-words">
          Another copy says: {text}
        </p>
      ))}
      {line.outcome && <p>Another copy is already sorted or discarded.</p>}
    </div>
  );
}

function EditForm({
  line,
  disabled,
  onSave,
  onCancel,
}: {
  line: Capture;
  disabled: boolean;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(line.text);
  const valid = !!text.trim() && lengthOf(text.trim()) <= CAPTURE_LIMIT;
  return (
    <form
      className="flex flex-wrap gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onSave(oneLine(text).trim());
      }}
    >
      <input
        autoFocus
        aria-label="Text of the line"
        value={text}
        onChange={(e) => setText(e.target.value)}
        className={`${FIELD} min-w-0 flex-1`}
      />
      <Button size="sm" type="submit" disabled={disabled || !valid}>
        Save
      </Button>
      <Button size="sm" variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
    </form>
  );
}

/** Chooses or makes a page for some lines, and asks first if players read it. */
function SortForm({
  task,
  lines,
  disabled,
  onDone,
  onCancel,
}: {
  task: Exclude<Task, "edit">;
  lines: Capture[];
  disabled: boolean;
  onDone: (lines: Capture[], page: string, name: string) => void;
  onCancel: () => void;
}) {
  const elements = useCampaignStore((s) => s.elements);
  const date = lines[0]?.date;
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("character");
  const [name, setName] = useState("");
  const today = sessionOn(elements, date);
  /** Null follows the day of the first line, which can still change. */
  const [picked, setPicked] = useState<string | null>(null);
  const session = picked ?? today?.id ?? "";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Chosen, or already made: a retry must not make a second page. */
  const [target, setTarget] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [readers, setReaders] = useState<CaptureReaders | null>(null);
  const off = disabled || busy;

  async function sort(
    find: () => Promise<{ id: string; name: string }>,
    confirmed?: CaptureReaders,
  ) {
    setBusy(true);
    setError(null);
    try {
      const page = await find();
      setTarget(page);
      const ask = await sortLines(lines, page.id, confirmed);
      setReaders(ask);
      if (!ask) onDone(lines, page.id, page.name);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (off) return;
    if (task === "new" && name.trim())
      void sort(() => newPage(kind, name.trim()));
    if (task === "journal")
      void sort(() => newEntry(date ?? "", session || null));
  }

  return (
    <form
      onSubmit={submit}
      className="space-y-2 rounded-md border border-ink-700 bg-ink-950 p-3"
    >
      {error && (
        <p role="alert" className="break-words text-red-300">
          {error}
        </p>
      )}
      {target ? (
        <>
          {readers && (
            <p role="alert" className="text-amber-200">
              {readersText(readers)} To keep it private, cancel and add a
              “Players know” heading to {target.name}, or choose another page.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={off}
              onClick={() =>
                void sort(() => Promise.resolve(target), readers ?? undefined)
              }
            >
              {busy
                ? "Adding…"
                : readers
                  ? "Add it where they can read it"
                  : `Try adding to ${target.name} again`}
            </Button>
            {task === "page" && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setTarget(null);
                  setReaders(null);
                  setError(null);
                }}
              >
                Another page
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={onCancel}
            >
              Cancel
            </Button>
          </div>
        </>
      ) : task === "page" ? (
        <>
          <input
            autoFocus
            aria-label="Find a page"
            placeholder="Find a page…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className={`${FIELD} w-full`}
          />
          <ul>
            {pageChoices(elements, query, date).map((page) => (
              <li key={page.id}>
                <button
                  type="button"
                  disabled={off}
                  onClick={() => void sort(() => Promise.resolve(page))}
                  className="flex w-full items-baseline gap-2 rounded px-2 py-1 text-left hover:bg-ink-800 disabled:opacity-50"
                >
                  <span className="min-w-0 truncate text-ink-100">
                    {displayName(page)}
                  </span>
                  <span className="shrink-0 text-xs text-ink-500">
                    {kindById(page.type).label}
                    {page === today && " · played that day"}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {task === "new" ? (
            <>
              <select
                aria-label="Kind of page"
                value={kind}
                onChange={(e) => setKind(e.target.value)}
                className={FIELD}
              >
                {ELEMENT_FAMILIES.map((family) => (
                  <optgroup key={family.id} label={family.label}>
                    {/* A secret starts on its own page, not from a line. */}
                    {ELEMENT_KINDS.filter(
                      (k) => k.family === family.id && k.id !== "secret",
                    ).map((k) => (
                      <option key={k.id} value={k.id}>
                        {k.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <input
                autoFocus
                aria-label="Name of the page"
                placeholder="Name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={`${FIELD} min-w-0 flex-1`}
              />
            </>
          ) : (
            <label className="flex min-w-0 flex-1 items-center gap-2 text-xs text-ink-400">
              A new entry for
              <select
                value={session}
                onChange={(e) => setPicked(e.target.value)}
                className={`${FIELD} min-w-0 flex-1`}
              >
                <option value="">the campaign</option>
                {sessionChoices(elements).map((s) => (
                  <option key={s.id} value={s.id}>
                    {displayName(s)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <Button
            size="sm"
            type="submit"
            disabled={off || (task === "new" && !name.trim())}
          >
            {busy ? "Adding…" : "Create and add"}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      )}
    </form>
  );
}
