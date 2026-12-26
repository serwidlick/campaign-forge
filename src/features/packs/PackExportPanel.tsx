import { BookUp } from "lucide-react";
import { useId, useMemo, useState, type ReactNode } from "react";

import { Button } from "@/components/Button";
import { canManageMedia } from "@/lib/tauri";
import type { PackExportReview, PackRow } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import { usePackStore, type ExportStep } from "@/stores/pack-store";

import { Notes, PackCover, PackFiles, PackFrame, PackText } from "./PackParts";
import {
  GROUP_TITLES,
  addRoot,
  describePages,
  groupRows,
  kindLabel,
  notesFromText,
  toggleRow,
} from "./pack-contents";

const FIELD =
  "w-full rounded-md border border-ink-700 bg-ink-900 px-3 py-2 text-sm text-ink-100 outline-none focus:border-ember-500";

const STEPS: [ExportStep, string][] = [
  ["contents", "Contents"],
  ["clean", "Clean up"],
  ["details", "Details"],
  ["review", "Review"],
];

/**
 * Make an adventure pack: tick its pages, clear play progress, describe it,
 * read what will be in the file, save it. The campaign is only read.
 */
export function PackExportPanel({ onClose }: { onClose: () => void }) {
  const step = usePackStore((s) => s.step);
  const begin = usePackStore((s) => s.begin);
  return (
    <PackFrame
      side="export"
      icon={<BookUp size={15} className="text-ember-400" />}
      title="Make an adventure pack"
      restart={
        step === "contents"
          ? undefined
          : { label: "Start over", onClick: () => begin([]) }
      }
      onClose={onClose}
    >
      {!canManageMedia() ? (
        <p className="text-sm text-ink-400">
          Make a pack on the computer that holds the campaign.
        </p>
      ) : (
        <div className="space-y-5">
          {step !== "saved" && <Steps />}
          {step === "contents" ? (
            <Contents />
          ) : step === "clean" ? (
            <Clean />
          ) : step === "details" ? (
            <Describe />
          ) : step === "review" ? (
            <Review />
          ) : (
            <Saved />
          )}
        </div>
      )}
    </PackFrame>
  );
}

function Steps() {
  const step = usePackStore((s) => s.step);
  const goTo = usePackStore((s) => s.goTo);
  const at = STEPS.findIndex(([id]) => id === step);
  return (
    <nav aria-label="Steps" className="flex flex-wrap gap-1.5">
      {STEPS.map(([id, label], n) => (
        <button
          key={id}
          type="button"
          aria-current={id === step ? "step" : undefined}
          disabled={n > at}
          onClick={() => goTo(id)}
          className={`rounded-full px-3 py-1 text-xs ${
            id === step
              ? "bg-ember-500/25 text-ember-200"
              : "bg-ink-850 text-ink-300 enabled:hover:bg-ink-800 disabled:text-ink-600"
          }`}
        >
          {n + 1}. {label}
        </button>
      ))}
    </nav>
  );
}

function Footer({ children }: { children: ReactNode }) {
  return (
    <footer className="sticky -bottom-5 flex flex-wrap items-center justify-end gap-3 border-t border-ink-800 bg-ink-950 py-3">
      {children}
    </footer>
  );
}

function Contents() {
  const rows = usePackStore((s) => s.rows);
  const past = usePackStore((s) => s.past);
  const packId = usePackStore((s) => s.packId);
  const continuePack = usePackStore((s) => s.continuePack);
  const goTo = usePackStore((s) => s.goTo);
  const picked = rows?.filter((row) => row.included).length ?? 0;
  return (
    <div className="space-y-5">
      <p className="text-sm text-ink-400">
        Choose what another GM will get. Notes, journal entries, conversations,
        play records and everything about your players stay here.
      </p>
      {past.length > 0 && (
        <label className="flex flex-wrap items-center gap-2 text-sm text-ink-300">
          This is
          <select
            value={packId ?? ""}
            onChange={(e) =>
              void continuePack(
                past.find((p) => p.packId === e.target.value) ?? null,
              )
            }
            className="rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-xs text-ink-100 outline-none focus:border-ember-500"
          >
            <option value="">a new pack</option>
            {past.map((p) => (
              <option key={p.packId} value={p.packId}>
                release {p.release + 1} of {p.details.title}
              </option>
            ))}
          </select>
        </label>
      )}
      <AddPage />
      {rows &&
        groupRows(rows).map(({ group, rows }) => (
          <section key={group} className="space-y-1">
            <h3 className="text-sm font-semibold">{GROUP_TITLES[group][0]}</h3>
            <p className="text-xs text-ink-500">{GROUP_TITLES[group][1]}</p>
            <ul className="divide-y divide-ink-800 rounded-lg border border-ink-800 bg-ink-900/60">
              {rows.map((row) => (
                <Row key={row.id} row={row} />
              ))}
            </ul>
          </section>
        ))}
      <Footer>
        <span role="status" className="text-xs text-ink-400">
          {picked === 1 ? "1 item" : `${picked.toLocaleString("en")} items`}{" "}
          ticked
        </span>
        <Button disabled={picked === 0} onClick={() => goTo("clean")}>
          Next: clean up
        </Button>
      </Footer>
    </div>
  );
}

function Row({ row }: { row: PackRow }) {
  const selection = usePackStore((s) => s.selection);
  const select = usePackStore((s) => s.select);
  return (
    <li>
      <label className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
        <input
          type="checkbox"
          checked={row.included}
          disabled={row.group === "left"}
          onChange={() => void select(toggleRow(selection, row))}
        />
        <span
          className={`min-w-0 flex-1 truncate ${row.included ? "text-ink-100" : "text-ink-400"}`}
        >
          {row.name}
        </span>
        <span className="text-xs text-ink-500">{row.why}</span>
        <span className="rounded-full bg-ink-800 px-2 py-0.5 text-[11px] text-ink-300">
          {kindLabel(row.kind, row.playerCharacter)}
        </span>
      </label>
      {row.kind === "recording" && row.included && (
        <p className="px-3 pb-2 text-xs text-amber-200">
          Only share music and films you made or may pass on.
        </p>
      )}
      {row.playerCharacter && row.included && (
        <p className="px-3 pb-2 text-xs text-amber-200">
          Only share a character you wrote, or one its player agreed to share.
          The player&rsquo;s name is removed.
        </p>
      )}
    </li>
  );
}

function AddPage() {
  const elements = useCampaignStore((s) => s.elements);
  const scenes = usePackStore((s) => s.scenes);
  const selection = usePackStore((s) => s.selection);
  const rows = usePackStore((s) => s.rows);
  const select = usePackStore((s) => s.select);
  const [query, setQuery] = useState("");
  const id = useId();
  const found = useMemo(() => {
    const words = query.trim().toLowerCase();
    if (!words) return [];
    const here = new Set(
      (rows ?? []).filter((r) => r.included).map((r) => r.id),
    );
    return [
      ...elements,
      ...scenes.map(({ id, name }) => ({ id, name, type: "scene" })),
    ]
      .filter((e) => e.name.toLowerCase().includes(words) && !here.has(e.id))
      .slice(0, 8);
  }, [elements, scenes, query, rows]);
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="text-sm text-ink-300">
        Add a page or scene
      </label>
      <input
        id={id}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Type its name"
        className={FIELD}
      />
      {found.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {found.map((page) => (
            <li key={page.id}>
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  void select(addRoot(selection, page.id));
                }}
                className="rounded-md bg-ink-850 px-2 py-1 text-xs text-ink-200 hover:bg-ink-800"
              >
                {page.name}{" "}
                <span className="text-ink-500">{kindLabel(page.type)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Clean() {
  const selection = usePackStore((s) => s.selection);
  const select = usePackStore((s) => s.select);
  const goTo = usePackStore((s) => s.goTo);
  return (
    <div className="space-y-5 text-sm text-ink-300">
      <label className="flex items-start gap-3">
        <input
          type="checkbox"
          className="mt-1"
          checked={!selection.keepProgress}
          onChange={(e) =>
            void select({ ...selection, keepProgress: !e.target.checked })
          }
        />
        <span>
          <span className="block text-ink-100">Reset play progress</span>
          Sessions become planned, beats undone and fights unstarted. Play
          dates, initiative, conditions and token positions are cleared, and hit
          points go back to full.
        </span>
      </label>
      <div className="space-y-2">
        <h3 className="font-semibold text-ink-100">Always removed</h3>
        <ul className="list-disc space-y-1 pl-5 text-ink-400">
          <li>
            Who a page is shared with, who wrote it, and what fog of war has
            revealed
          </li>
          <li>Drawings hidden from players, and characters you did not tick</li>
          <li>
            Links to pages that stay behind. Their words stay, so check that the
            words give nothing away
          </li>
          <li>
            File names, paths on this computer and hidden data in pictures and
            PDFs, such as where a photo was taken
          </li>
          <li>
            The originals of films and sounds. Only the converted part a scene
            plays goes in
          </li>
          <li>Any setting this app does not recognise</li>
        </ul>
      </div>
      <Footer>
        <Button variant="ghost" onClick={() => goTo("contents")}>
          Back
        </Button>
        <Button onClick={() => goTo("details")}>Next: details</Button>
      </Footer>
    </div>
  );
}

function Describe() {
  const details = usePackStore((s) => s.details);
  const describe = usePackStore((s) => s.describe);
  const goTo = usePackStore((s) => s.goTo);
  const review = usePackStore((s) => s.review);
  // Kept as typed: turning it into a list would eat a new empty line.
  const [notes, setNotes] = useState(details.contentNotes.join("\n"));
  const id = useId();
  const field = (
    key: "title" | "author" | "description" | "terms",
    label: string,
    hint: string,
    rows = 0,
  ) => {
    const shared = {
      id: id + key,
      value: details[key],
      "aria-describedby": id + key + "hint",
      className: FIELD,
    };
    return (
      <div className="space-y-1">
        <label htmlFor={id + key} className="text-sm text-ink-200">
          {label}
        </label>
        {rows ? (
          <textarea
            {...shared}
            rows={rows}
            onChange={(e) => describe({ ...details, [key]: e.target.value })}
          />
        ) : (
          <input
            {...shared}
            maxLength={200}
            onChange={(e) => describe({ ...details, [key]: e.target.value })}
          />
        )}
        <p id={id + key + "hint"} className="text-xs text-ink-500">
          {hint}
        </p>
      </div>
    );
  };
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void review();
      }}
    >
      {field("title", "Title", "Also used for the file's name.")}
      {field(
        "author",
        "Author",
        "Optional. Left empty unless you fill it in: everyone who gets the pack can read it.",
      )}
      {field("description", "Description", "What a GM should know first.", 4)}
      <div className="space-y-1">
        <label htmlFor={id + "notes"} className="text-sm text-ink-200">
          Content notes
        </label>
        <textarea
          id={id + "notes"}
          rows={3}
          value={notes}
          onChange={(e) => {
            setNotes(e.target.value);
            describe({
              ...details,
              contentNotes: notesFromText(e.target.value),
            });
          }}
          className={FIELD}
          aria-describedby={id + "noteshint"}
        />
        <p id={id + "noteshint"} className="text-xs text-ink-500">
          One per line, for example spiders. Shown before anything else.
        </p>
      </div>
      {field(
        "terms",
        "Licence or terms",
        "What others may do with it, for example CC BY 4.0 or for your own table only.",
        2,
      )}
      <Footer>
        <Button variant="ghost" onClick={() => goTo("clean")}>
          Back
        </Button>
        <Button type="submit" disabled={!details.title.trim()}>
          Build and review
        </Button>
      </Footer>
    </form>
  );
}

function Review() {
  const pack = usePackStore((s) => s.exported);
  const review = usePackStore((s) => s.review);
  const goTo = usePackStore((s) => s.goTo);
  const save = usePackStore((s) => s.save);
  const error = usePackStore((s) => s.error);
  // Ticked for one pack only: every other pack needs the statement again.
  const [cleared, setCleared] = useState<string | null>(null);
  if (!pack)
    return (
      <Footer>
        <Button onClick={() => void review()}>Build and review</Button>
      </Footer>
    );
  const rights = cleared === pack.token;
  const pdfs = pack.files.filter((file) => file.path.endsWith(".pdf")).length;
  return (
    <div className="space-y-5">
      <p className="text-sm text-ink-400">
        This is the finished pack. Read it: once shared, it can&rsquo;t be taken
        back.
      </p>
      <PackCover pack={pack} />
      {pack.names.length > 0 && (
        <div
          role="alert"
          className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-100"
        >
          <p>
            These mention the name of somebody who plays in this campaign. Check
            them before you share the pack.
          </p>
          <ul className="mt-2 font-mono">
            {pack.names.map((path) => (
              <li key={path}>{path}</li>
            ))}
          </ul>
        </div>
      )}
      {pdfs > 0 && (
        <p className="text-xs text-amber-200">
          Holds {pdfs === 1 ? "a whole PDF" : `${pdfs} whole PDFs`}. Only share
          books you have the right to pass on.
        </p>
      )}
      <Pages pack={pack} />
      <PackFiles pack={pack} />
      <details className="rounded-lg border border-ink-800 px-4 py-2 text-xs text-ink-400">
        <summary className="cursor-pointer text-sm text-ink-200">
          The pack&rsquo;s own list (adventure.json)
        </summary>
        <PackText key={pack.token} token={pack.token} path="adventure.json" />
      </details>
      <Footer>
        <label className="flex flex-1 items-start gap-2 text-xs text-ink-200">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={rights}
            onChange={(e) => setCleared(e.target.checked ? pack.token : null)}
          />
          I have the right to share the text, pictures, maps, audio and PDFs in
          this pack
        </label>
        {error && (
          <Button variant="ghost" onClick={() => void review()}>
            Review again
          </Button>
        )}
        <Button variant="ghost" onClick={() => goTo("contents")}>
          Change
        </Button>
        <Button disabled={!rights} onClick={() => void save(rights)}>
          Save pack
        </Button>
      </Footer>
    </div>
  );
}

function Pages({ pack }: { pack: PackExportReview }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section className="space-y-2">
      <h4 className="text-sm font-semibold">Pages</h4>
      <p className="text-xs text-ink-500">{describePages(pack.pages)}</p>
      <ul className="space-y-1">
        {pack.pages.map((page) => (
          <li
            key={page.id}
            className="space-y-2 rounded-lg border border-ink-800 bg-ink-900/60 px-3 py-2"
          >
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <button
                type="button"
                aria-expanded={open === page.id}
                onClick={() => setOpen(open === page.id ? null : page.id)}
                className="min-w-32 flex-1 truncate text-left text-ink-100 hover:underline"
              >
                {page.name}
              </button>
              <span className="rounded-full bg-ink-800 px-2 py-0.5 text-[11px] text-ink-300">
                {kindLabel(page.kind, page.playerCharacter)}
              </span>
            </div>
            <Notes
              items={[...(pack.changes[page.path] ?? []), ...page.notes]}
            />
            {open === page.id && (
              <PackText token={pack.token} path={page.path} />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Saved() {
  const savedAs = usePackStore((s) => s.savedAs);
  const begin = usePackStore((s) => s.begin);
  return (
    <section className="space-y-3 text-sm text-ink-300">
      <h3 className="text-base font-semibold text-ink-100">Pack saved</h3>
      <p className="break-words">
        {savedAs} is ready to share. Nothing was uploaded: send the file however
        you like. To publish changes later, choose this pack again under
        Contents, and GMs who imported it can update.
      </p>
      <Button variant="ghost" onClick={() => begin([])}>
        Make another
      </Button>
    </section>
  );
}
