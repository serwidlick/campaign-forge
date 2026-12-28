import { FolderInput, X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { Button } from "@/components/Button";
import { canManageMedia, errorMessage, vaultImport } from "@/lib/tauri";
import {
  kindById,
  type ImportHistory,
  type ImportProgress,
  type ImportReport,
  type VaultAction,
  type VaultNote,
  type VaultPreview,
} from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import { isWorking, useVaultImportStore } from "@/stores/batch-import-store";

import {
  VAULT_KINDS,
  actionLabel,
  actionOf,
  actionsFor,
  alreadyHere,
  chooseKind,
  chooseLink,
  count,
  filterNotes,
  importLabel,
  kindOf,
  linkChoice,
  needsChoice,
  pagesByName,
  summarise,
  toChoices,
  type ReviewFilter,
} from "./import-review";

const FIELD =
  "rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-xs text-ink-100 outline-none focus:border-ember-500";
const PAGE_SIZE = 100;
const LISTED = 200;

/**
 * Import an Obsidian vault or a folder of Markdown: choose it, say whether
 * it was imported before, review every note, write the lot. The folder is
 * only read, and nothing is written to the campaign before the last button.
 */
export function VaultImportPanel({ onClose }: { onClose: () => void }) {
  const stage = useVaultImportStore((s) => s.stage);
  const error = useVaultImportStore((s) => s.error);
  const clearError = useVaultImportStore((s) => s.clearError);
  const reset = useVaultImportStore((s) => s.reset);
  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-2 border-b border-ink-800 px-4 py-2">
        <FolderInput size={15} className="text-ember-400" />
        <h2 className="text-sm font-semibold">
          Import a vault or Markdown folder
        </h2>
        <span className="flex-1" />
        {stage !== "idle" && !isWorking(stage) && (
          <Button size="sm" variant="ghost" onClick={reset}>
            {stage === "done" ? "Import another" : "Start over"}
          </Button>
        )}
        <button
          type="button"
          onClick={onClose}
          title="Close"
          aria-label="Close"
          className="rounded-md p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-200"
        >
          <X size={14} />
        </button>
      </header>
      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 border-b border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-200"
        >
          <span className="flex-1">{error}</span>
          <button type="button" onClick={clearError} aria-label="Dismiss">
            <X size={14} />
          </button>
        </div>
      )}
      <div className="flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-4xl">
          {!canManageMedia() ? (
            <p className="text-sm text-ink-400">
              Import a vault on the computer that holds the campaign.
            </p>
          ) : isWorking(stage) ? (
            <Working />
          ) : stage === "idle" ? (
            <Choose />
          ) : stage === "vault" ? (
            <SameVault />
          ) : stage === "review" ? (
            <Review />
          ) : (
            <Done />
          )}
        </div>
      </div>
    </div>
  );
}

function Choose() {
  const choose = useVaultImportStore((s) => s.choose);
  const [history, setHistory] = useState<ImportHistory | null>(null);
  useEffect(() => {
    let current = true;
    vaultImport
      .history()
      .then((found) => current && setHistory(found))
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, []);
  return (
    <div className="space-y-4">
      {history?.interrupted.map((stopped) => (
        <div
          key={stopped.folder}
          role="alert"
          className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-100"
        >
          <p>
            An earlier import stopped partway, and files it was writing have
            changed since. Nothing was altered. Check these files, then delete
            the folder {stopped.folder} from the campaign folder.
          </p>
          <ul className="mt-2 max-h-40 overflow-auto font-mono">
            {stopped.files.map((file) => (
              <li key={file}>{file}</li>
            ))}
          </ul>
        </div>
      ))}
      <section className="flex flex-col items-center gap-4 rounded-lg border border-dashed border-ink-700 bg-ink-900/60 px-8 py-12 text-center">
        <FolderInput size={32} className="text-ink-600" />
        <div className="max-w-md space-y-2 text-sm text-ink-400">
          <p>
            Turn an Obsidian vault, or any folder of Markdown files, into linked
            campaign pages. You review every note first, and every new page
            starts private.
          </p>
          <p className="text-xs text-ink-500">
            Your vault is only read, never changed, and nothing leaves this
            computer. If the folder is kept in a cloud service, reading it may
            download files that are not on this computer yet.
          </p>
        </div>
        <Button onClick={() => void choose()}>
          <FolderInput size={16} /> Choose a folder
        </Button>
      </section>
    </div>
  );
}

const PHASES: Record<ImportProgress["phase"], string> = {
  scanning: "Reading notes",
  comparing: "Comparing with the campaign",
  copying: "Copying pictures and PDFs",
  writing: "Preparing pages",
  saving: "Saving to the campaign",
};

function Working() {
  const stage = useVaultImportStore((s) => s.stage);
  const progress = useVaultImportStore((s) => s.progress);
  const cancel = useVaultImportStore((s) => s.cancel);
  const saving = progress?.phase === "saving";
  return (
    <section className="flex flex-col items-center gap-4 py-12 text-sm text-ink-300">
      <p role="status">
        {progress
          ? PHASES[progress.phase]
          : stage === "scanning"
            ? "Choose a folder"
            : "Starting"}
        …
      </p>
      {progress && progress.total > 0 && (
        <>
          <progress
            max={progress.total}
            value={progress.done}
            aria-label={PHASES[progress.phase]}
            className="w-64 accent-ember-500"
          />
          <span className="text-xs text-ink-500">
            {progress.done.toLocaleString("en")} of{" "}
            {progress.total.toLocaleString("en")}
          </span>
        </>
      )}
      <Button variant="ghost" onClick={cancel} disabled={saving}>
        Cancel
      </Button>
      {stage === "importing" && (
        <p className="text-xs text-ink-500">
          {saving
            ? "This last step cannot be cancelled."
            : "Nothing has been written to the campaign yet."}
        </p>
      )}
    </section>
  );
}

function SameVault() {
  const scan = useVaultImportStore((s) => s.scan);
  const compare = useVaultImportStore((s) => s.compare);
  if (!scan) return null;
  return (
    <section className="space-y-4">
      <div className="space-y-1">
        <h3 className="text-base font-semibold">
          Is this a vault you imported before?
        </h3>
        <p className="text-sm text-ink-400">
          A folder called {scan.name} was imported into this campaign. If this
          is the same vault, its notes are matched to the pages they made.
        </p>
      </div>
      <div className="grid gap-3">
        {scan.earlier.map((past) => (
          <Choice
            key={past.id}
            onClick={() => void compare(past.id)}
            title="Yes, the same vault"
            detail={`Last imported ${new Date(past.importedAt).toLocaleString()} · ${count(past.pages, "page")}`}
          />
        ))}
        <Choice
          onClick={() => void compare(null)}
          title="No, a different vault"
          detail="Every note is treated as new."
        />
      </div>
    </section>
  );
}

function Choice({
  title,
  detail,
  onClick,
}: {
  title: string;
  detail: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-lg border border-ink-700 bg-ink-900/60 px-5 py-4 text-left hover:border-ember-500 hover:bg-ink-800"
    >
      <span className="block font-medium text-ink-100">{title}</span>
      <span className="mt-1 block text-sm text-ink-400">{detail}</span>
    </button>
  );
}

function KindSelect({
  value,
  label,
  onChange,
}: {
  value: string;
  label: string;
  onChange: (kind: string) => void;
}) {
  return (
    <select
      value={value}
      aria-label={label}
      onChange={(e) => onChange(e.target.value)}
      className={FIELD}
    >
      {value === "" && <option value="">Set all to…</option>}
      {VAULT_KINDS.map((kind) => (
        <option key={kind} value={kind}>
          {kindById(kind).label}
        </option>
      ))}
    </select>
  );
}

const FILTERS: [ReviewFilter, string][] = [
  ["all", "All"],
  ["choice", "Needs a choice"],
  ["warnings", "Warnings"],
  ["present", "Already in campaign"],
];

function Review() {
  const review = useVaultImportStore((s) => s.review);
  const decisions = useVaultImportStore((s) => s.decisions);
  const decide = useVaultImportStore((s) => s.decide);
  const earlier = useVaultImportStore((s) => s.earlier);
  const compare = useVaultImportStore((s) => s.compare);
  const run = useVaultImportStore((s) => s.run);
  const error = useVaultImportStore((s) => s.error);
  const elements = useCampaignStore((s) => s.elements);
  const pages = useMemo(() => pagesByName(elements), [elements]);
  const [filter, setFilter] = useState<ReviewFilter>("all");
  // Which notes the filter found when it was pressed. A choice must not
  // remove its own row while the GM is still stepping through the options.
  const [found, setFound] = useState<Set<string> | null>(null);
  const [at, setAt] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  if (!review) return null;

  const summary = summarise(review, decisions, pages);
  const shown = found
    ? review.notes.filter((n) => found.has(n.key))
    : review.notes;
  const last = Math.max(0, Math.ceil(shown.length / PAGE_SIZE) - 1);
  const page = Math.min(at, last);
  const rows = shown.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const unsorted = review.notes.filter(
    (n) => n.reason === null && !n.pageId,
  ).length;

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h3 className="text-base font-semibold">Review {review.name}</h3>
        <p className="text-sm text-ink-400">
          {count(review.notes.length, "note")} found. New pages start private.
          Nothing is written until you import.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border border-ink-800 bg-ink-900 px-4 py-3 text-xs text-ink-300">
        {unsorted > 0 && (
          <span className="flex items-center gap-2">
            {count(unsorted, "note")} without a suggested kind become
            <KindSelect
              value={decisions.fallback}
              label="Kind for notes without a suggestion"
              onChange={(fallback) => decide((d) => ({ ...d, fallback }))}
            />
          </span>
        )}
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={decisions.portrait}
            onChange={(e) =>
              decide((d) => ({ ...d, portrait: e.target.checked }))
            }
          />
          Use the first picture as the portrait
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {FILTERS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={filter === id}
            onClick={() => {
              setFilter(id);
              setFound(
                id === "all"
                  ? null
                  : new Set(
                      filterNotes(review.notes, id, decisions, pages).map(
                        (n) => n.key,
                      ),
                    ),
              );
              setAt(0);
            }}
            className={`rounded-full px-3 py-1 text-xs ${
              filter === id
                ? "bg-ember-500/25 text-ember-200"
                : "bg-ink-850 text-ink-300 hover:bg-ink-800"
            }`}
          >
            {label}{" "}
            {filterNotes(
              review.notes,
              id,
              decisions,
              pages,
            ).length.toLocaleString("en")}
          </button>
        ))}
      </div>

      {rows.length === 0 && (
        <p className="py-6 text-center text-sm text-ink-500">
          No notes to show here.
        </p>
      )}
      <ul className="space-y-1">
        {rows.map((note, n) => (
          <li key={note.key}>
            {(n === 0 || rows[n - 1]!.folder !== note.folder) && (
              <div className="flex items-center gap-2 px-1 pt-3 pb-1 text-xs text-ink-400">
                <span className="min-w-0 flex-1 truncate">
                  {note.folder || review.name}
                </span>
                <KindSelect
                  value=""
                  label={`Kind for every note in ${note.folder || review.name}`}
                  onChange={(kind) =>
                    decide((d) =>
                      chooseKind(
                        d,
                        review.notes.filter((o) => o.folder === note.folder),
                        kind,
                      ),
                    )
                  }
                />
              </div>
            )}
            <Row
              note={note}
              pages={pages}
              open={open === note.key}
              onToggle={() => setOpen(open === note.key ? null : note.key)}
            />
          </li>
        ))}
      </ul>
      {last > 0 && (
        <nav
          aria-label="Notes"
          className="flex items-center justify-center gap-3 text-xs text-ink-400"
        >
          <Button
            size="sm"
            variant="ghost"
            disabled={page === 0}
            onClick={() => setAt(page - 1)}
          >
            Previous
          </Button>
          Page {page + 1} of {last + 1}
          <Button
            size="sm"
            variant="ghost"
            disabled={page === last}
            onClick={() => setAt(page + 1)}
          >
            Next
          </Button>
        </nav>
      )}

      <Listing title="No longer in the vault" total={review.missing.length}>
        <p className="mb-2">Their campaign pages are kept.</p>
        <ul>
          {review.missing.slice(0, LISTED).map((key) => (
            <li key={key}>{key}</li>
          ))}
        </ul>
      </Listing>
      <Listing title="Files left out" total={review.skipped.length}>
        <Reasons items={review.skipped} />
      </Listing>

      <footer className="sticky bottom-0 flex flex-wrap items-center justify-end gap-3 border-t border-ink-800 bg-ink-950 py-3">
        {summary.waiting > 0 && (
          <span className="text-xs text-amber-200">
            {count(summary.waiting, "note needs", "notes need")} a choice
          </span>
        )}
        {error && (
          <Button variant="ghost" onClick={() => void compare(earlier)}>
            Check again
          </Button>
        )}
        <Button
          variant="primary"
          disabled={
            summary.waiting > 0 || summary.created + summary.updated === 0
          }
          onClick={() => void run()}
        >
          {importLabel(summary)}
        </Button>
      </footer>
    </div>
  );
}

const STATES: Record<VaultNote["state"], string> = {
  new: "",
  renamed: "Renamed",
  unchanged: "No change",
  changed: "Changed in the vault",
  edited: "Changed in both places",
  deleted: "Deleted here",
};

function Row({
  note,
  pages,
  open,
  onToggle,
}: {
  note: VaultNote;
  pages: Set<string>;
  open: boolean;
  onToggle: () => void;
}) {
  const decisions = useVaultImportStore((s) => s.decisions);
  const decide = useVaultImportStore((s) => s.decide);
  const action = actionOf(note, decisions, pages);
  const clash = alreadyHere(note, decisions, pages);
  const makesPage = action === "import" || action === "separate" || clash;
  const badge = clash ? "Already in campaign" : STATES[note.state];
  const problems = note.warnings.length + note.missing.length;
  return (
    <div className="rounded-lg border border-ink-800 bg-ink-900/60">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className={`min-w-32 flex-1 truncate text-left hover:underline ${action === "skip" ? "text-ink-400" : "text-ink-100"}`}
        >
          {note.name}
        </button>
        {needsChoice(note, decisions, pages) && (
          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-200">
            Needs a choice
          </span>
        )}
        {problems > 0 && (
          <span className="rounded-full bg-ink-800 px-2 py-0.5 text-[11px] text-ink-300">
            {count(problems, "warning")}
          </span>
        )}
        {badge && (
          <span className="rounded-full bg-ink-800 px-2 py-0.5 text-[11px] text-ink-300">
            {badge}
          </span>
        )}
        {makesPage && (
          <KindSelect
            value={kindOf(note, decisions)}
            label={`Kind for ${note.name}`}
            onChange={(kind) => decide((d) => chooseKind(d, [note], kind))}
          />
        )}
        <select
          value={action ?? ""}
          aria-label={`What to do with ${note.name}`}
          onChange={(e) =>
            decide((d) => ({
              ...d,
              actions: {
                ...d.actions,
                [note.key]: e.target.value as VaultAction,
              },
            }))
          }
          className={FIELD}
        >
          {action === null && <option value="">Choose…</option>}
          {actionsFor(note, decisions, pages).map((id) => (
            <option key={id} value={id}>
              {actionLabel(id, note)}
            </option>
          ))}
        </select>
      </div>
      {note.shared && note.pageChanges && (
        <p className="border-t border-ink-800 px-3 py-2 text-xs text-amber-200">
          This page is shared. Updating it can send the new text or tags to
          players.
        </p>
      )}
      {open && <Details note={note} pages={pages} />}
    </div>
  );
}

function Details({ note, pages }: { note: VaultNote; pages: Set<string> }) {
  const scan = useVaultImportStore((s) => s.scan);
  const review = useVaultImportStore((s) => s.review);
  const decisions = useVaultImportStore((s) => s.decisions);
  const decide = useVaultImportStore((s) => s.decide);
  const [preview, setPreview] = useState<VaultPreview | string | null>(null);
  const [everywhere, setEverywhere] = useState(true);
  const token = scan?.token;
  useEffect(() => {
    if (!token || !review) return;
    let current = true;
    vaultImport
      .preview(token, note.key, toChoices(review, decisions, pages))
      .then((next) => current && setPreview(next))
      .catch((e: unknown) => current && setPreview(errorMessage(e)));
    return () => {
      current = false;
    };
  }, [token, review, decisions, pages, note.key]);
  if (!review) return null;
  return (
    <div className="space-y-3 border-t border-ink-800 px-3 py-3 text-xs text-ink-300">
      <p className="text-ink-400">
        {note.key}
        {note.reason && ` · Kind suggested by ${note.reason}`}
        {note.tags.length > 0 && ` · Tags: ${note.tags.join(", ")}`}
      </p>
      {note.renamedFrom && (
        <p>
          The same text was imported as {note.renamedFrom}. Is this that note
          under a new name?
        </p>
      )}
      {note.warnings.map((warning) => (
        <p key={warning} className="text-amber-200">
          {warning}
        </p>
      ))}
      {note.missing.length > 0 && (
        <p className="break-words text-amber-200">
          Nothing in the folder matches: {note.missing.join(" ")}. These stay as
          written.
        </p>
      )}
      {note.ambiguous.length > 0 && (
        <div className="space-y-2">
          {note.ambiguous.map((link) => {
            const choice = linkChoice(note, link, decisions);
            return (
              <label
                key={link.target}
                className="flex flex-wrap items-center gap-2"
              >
                <span>“{link.target}” opens</span>
                <select
                  value={
                    choice === undefined ? "" : choice === null ? "-" : choice
                  }
                  onChange={(e) =>
                    decide((d) =>
                      chooseLink(
                        review.notes,
                        d,
                        note.key,
                        link.target,
                        e.target.value === "-" ? null : e.target.value,
                        everywhere,
                      ),
                    )
                  }
                  className={FIELD}
                >
                  {choice === undefined && <option value="">Choose…</option>}
                  {link.matches.map((key) => (
                    <option key={key} value={key}>
                      {key}
                      {key === link.nearest ? " (nearest)" : ""}
                    </option>
                  ))}
                  <option value="-">Leave as written</option>
                </select>
              </label>
            );
          })}
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={everywhere}
              onChange={(e) => setEverywhere(e.target.checked)}
            />
            Use for every link with this name
          </label>
        </div>
      )}
      {typeof preview === "string" ? (
        <p role="alert" className="text-red-200">
          {preview}
        </p>
      ) : preview ? (
        <div className="grid gap-3 md:grid-cols-2">
          <Side title="In the vault" text={preview.original} />
          <Side title="In Campaign Forge" text={preview.converted} />
          {preview.cut && <p>Only the start of this long note is shown.</p>}
        </div>
      ) : (
        <p role="status">Loading…</p>
      )}
    </div>
  );
}

function Side({ title, text }: { title: string; text: string }) {
  return (
    <figure className="min-w-0">
      <figcaption className="mb-1 text-ink-400">{title}</figcaption>
      <pre
        tabIndex={0}
        className="max-h-80 overflow-auto rounded bg-ink-950 p-3 font-mono break-words whitespace-pre-wrap text-ink-200"
      >
        {text}
      </pre>
    </figure>
  );
}

function Listing({
  title,
  total,
  children,
}: {
  title: string;
  total: number;
  children: ReactNode;
}) {
  if (total === 0) return null;
  return (
    <details className="rounded-lg border border-ink-800 px-4 py-2 text-xs text-ink-400">
      <summary className="cursor-pointer text-sm text-ink-200">
        {title} ({total.toLocaleString("en")})
      </summary>
      <div className="mt-2 max-h-80 overflow-auto">{children}</div>
      {total > LISTED && <p className="mt-2">Only the first are listed.</p>}
    </details>
  );
}

function Reasons({ items }: { items: { key: string; reason: string }[] }) {
  return (
    <ul className="space-y-1">
      {items.slice(0, LISTED).map((item, n) => (
        <li key={n}>
          <span className="text-ink-200">{item.key}</span> {item.reason}
        </li>
      ))}
    </ul>
  );
}

function Pages({ ids }: { ids: string[] }) {
  const elements = useCampaignStore((s) => s.elements);
  const navigate = useCampaignStore((s) => s.navigate);
  const names = useMemo(
    () => new Map(elements.map((e) => [e.id, e])),
    [elements],
  );
  return (
    <ul className="flex flex-wrap gap-1.5">
      {ids.slice(0, LISTED).map((id) => {
        const page = names.get(id);
        return (
          <li key={id}>
            {page ? (
              <button
                type="button"
                onClick={() => void navigate(id)}
                className="rounded-md bg-ink-850 px-2 py-1 text-ink-200 hover:bg-ink-800"
              >
                {page.name}{" "}
                <span className="text-ink-500">
                  {kindById(page.type).label}
                </span>
              </button>
            ) : (
              <span className="px-2 py-1 text-ink-500">A deleted page</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Done() {
  const report = useVaultImportStore((s) => s.report);
  return report && <Report report={report} />;
}

export function Report({ report }: { report: ImportReport }) {
  const links = report.unconverted.filter((item) => item.text);
  // Adventure packs leave remarks about whole pages.
  const remarks = report.unconverted.filter((item) => !item.text);
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h3 className="text-base font-semibold">
          {count(report.created.length, "page")} created
          {report.updated.length > 0 &&
            `, ${count(report.updated.length, "page")} updated`}
        </h3>
        <p className="text-sm text-ink-400">
          From {report.name}, {new Date(report.importedAt).toLocaleString()}.
          New pages are private until you share them.
        </p>
      </div>
      <Listing title="Created" total={report.created.length}>
        <Pages ids={report.created} />
      </Listing>
      <Listing title="Updated" total={report.updated.length}>
        <Pages ids={report.updated} />
      </Listing>
      <Listing title="Links left as written" total={links.length}>
        <ul className="space-y-1">
          {links.slice(0, LISTED).map((item, n) => (
            <li key={n}>
              <span className="text-ink-200">{item.key}</span>{" "}
              <code className="break-all">{item.text}</code> {item.reason}
            </li>
          ))}
        </ul>
      </Listing>
      <Listing title="Worth knowing" total={remarks.length}>
        <Reasons items={remarks} />
      </Listing>
      <Listing title="Left out" total={report.skipped.length}>
        <Reasons items={report.skipped} />
      </Listing>
      <Listing
        title="No longer in what was imported"
        total={report.missing.length}
      >
        <p className="mb-2">Their campaign pages were kept.</p>
        <ul>
          {report.missing.slice(0, LISTED).map((key) => (
            <li key={key}>{key}</li>
          ))}
        </ul>
      </Listing>
      {report.unlisted > 0 && (
        <p className="text-xs text-ink-500">
          {count(report.unlisted, "more entry", "more entries")} not listed.
        </p>
      )}
    </div>
  );
}
