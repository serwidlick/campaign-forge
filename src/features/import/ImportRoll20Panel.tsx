import { open } from "@tauri-apps/plugin-dialog";
import { FileArchive, PackageOpen, X } from "lucide-react";

import { Button } from "@/components/Button";
import { inTauri, isMobile } from "@/lib/platform";
import type { Roll20Options, Roll20Preview } from "@/lib/types";
import { useRoll20ImportStore } from "@/stores/roll20-import-store";

/** The parts of an export, in the order they are written. */
const PARTS: {
  key: keyof Roll20Options;
  count: (p: Roll20Preview) => number;
  label: string;
  detail: string;
}[] = [
  {
    key: "handouts",
    count: (p) => p.handouts,
    label: "Handouts",
    detail:
      "Each becomes a Lore page, or an Item when it is filed under treasure. GM notes are the body; what players could read in Roll20 goes under Players know.",
  },
  {
    key: "characters",
    count: (p) => p.characters,
    label: "Characters",
    detail:
      "NPC sheets become Creatures with a 5e stat block and their picture. Player characters become Characters.",
  },
  {
    key: "maps",
    count: (p) => p.maps,
    label: "Pages",
    detail:
      "Each becomes a Map with its picture, grid and scale. Tokens and text labels become private pins, linked to the creature they stand for.",
  },
  {
    key: "cards",
    count: (p) => p.cards,
    label: "Cards",
    detail:
      "Every card face becomes an Item with its picture, tagged with its deck. This includes ordinary playing cards.",
  },
];

/**
 * Import a Roll20 game export: choose the ZIP, see what it holds, pick the
 * parts to bring in, write them. Nothing is sent anywhere; the archive is
 * read on this computer and copied into the campaign folder.
 */
export function ImportRoll20Panel({ onClose }: { onClose: () => void }) {
  const stage = useRoll20ImportStore((s) => s.stage);
  const error = useRoll20ImportStore((s) => s.error);
  const clearError = useRoll20ImportStore((s) => s.clearError);
  const reset = useRoll20ImportStore((s) => s.reset);

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-2 border-b border-ink-800 px-4 py-2">
        <PackageOpen size={15} className="text-ember-400" />
        <h2 className="text-sm font-semibold">Import a Roll20 game</h2>
        <span className="flex-1" />
        {(stage === "ready" || stage === "done") && (
          <Button size="sm" variant="ghost" onClick={reset}>
            Start over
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
        <div className="mx-auto max-w-3xl">
          {stage === "idle" || stage === "reading" ? (
            <ChooseStep />
          ) : stage === "ready" ? (
            <OptionsStep />
          ) : stage === "importing" ? (
            <ImportingStep />
          ) : (
            <DoneStep onClose={onClose} />
          )}
        </div>
      </div>
    </div>
  );
}

function ChooseStep() {
  const stage = useRoll20ImportStore((s) => s.stage);
  const load = useRoll20ImportStore((s) => s.load);

  async function choose() {
    const picked = await open({
      multiple: false,
      directory: false,
      title: "Choose a Roll20 game export",
      filters: [{ name: "ZIP archive", extensions: ["zip"] }],
    });
    if (typeof picked === "string") await load(picked);
  }

  const busy = stage === "reading";
  if (!inTauri || isMobile) {
    return (
      <section className="flex flex-col items-center gap-4 rounded-lg border border-dashed border-ink-700 bg-ink-900/60 px-8 py-12 text-center">
        <FileArchive size={32} className="text-ink-600" />
        <p className="max-w-md text-sm text-ink-400">
          A Roll20 export is read on the machine that holds the campaign. Run
          this import in the Campaign Forge app there; everything it makes shows
          up here as it lands.
        </p>
      </section>
    );
  }
  return (
    <section className="flex flex-col items-center gap-4 rounded-lg border border-dashed border-ink-700 bg-ink-900/60 px-8 py-12 text-center">
      <FileArchive size={32} className="text-ink-600" />
      <div className="max-w-md space-y-2 text-sm text-ink-400">
        <p>
          Pick the ZIP that the R20Exporter browser extension saved from one of
          your Roll20 games. Its handouts, characters and pages become elements
          in this campaign, with their pictures and the links between them.
        </p>
        <p className="text-xs text-ink-500">
          The archive is read on this computer and nothing is sent anywhere.
          Nothing is written to the campaign until you press Import.
        </p>
      </div>
      <Button onClick={() => void choose()} disabled={busy}>
        <FileArchive size={16} /> {busy ? "Reading…" : "Choose a ZIP"}
      </Button>
    </section>
  );
}

function OptionsStep() {
  const preview = useRoll20ImportStore((s) => s.preview);
  const options = useRoll20ImportStore((s) => s.options);
  const setOptions = useRoll20ImportStore((s) => s.setOptions);
  const run = useRoll20ImportStore((s) => s.run);
  if (!preview) return null;

  const chosen = PARTS.filter(
    (part) => options[part.key] && part.count(preview) > 0,
  );

  return (
    <div className="space-y-6">
      <section className="flex items-start gap-3 rounded-lg border border-ink-800 bg-ink-900 px-4 py-3">
        <FileArchive size={18} className="mt-0.5 shrink-0 text-ember-400" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium text-ink-100">
            {preview.title}
          </div>
          <div className="text-xs text-ink-400">
            {PARTS.map(
              (part) => `${part.count(preview)} ${lower(part.label)}`,
            ).join(" · ")}
          </div>
        </div>
      </section>

      <section>
        <Label>What to bring in</Label>
        <div className="mt-2 space-y-3">
          {PARTS.map((part) => {
            const count = part.count(preview);
            return (
              <label
                key={part.key}
                className={`flex items-start gap-2 text-sm ${
                  count ? "text-ink-300" : "text-ink-600"
                }`}
              >
                <input
                  type="checkbox"
                  checked={options[part.key] && count > 0}
                  disabled={count === 0}
                  onChange={(e) => setOptions({ [part.key]: e.target.checked })}
                  className="mt-0.5 accent-ember-500"
                />
                <span>
                  {part.label} ({count}).{" "}
                  <span className="text-ink-500">{part.detail}</span>
                </span>
              </label>
            );
          })}
        </div>
      </section>

      <section className="space-y-1 text-xs text-ink-500">
        <p>
          Everything arrives private and tagged{" "}
          <code className="text-ink-300">roll20</code>, with the journal folders
          it was filed under as further tags. Importing the same export again
          adds only what is missing.
        </p>
        <p>
          Walls, doors, lighting, rollable tables, audio and the chat log are
          not brought in.
        </p>
      </section>

      <Button onClick={() => void run()} disabled={chosen.length === 0}>
        <PackageOpen size={16} /> Import
      </Button>
    </div>
  );
}

function ImportingStep() {
  const progress = useRoll20ImportStore((s) => s.progress);
  const percent = progress?.total
    ? Math.round((progress.done / progress.total) * 100)
    : 0;
  return (
    <section className="space-y-3">
      <h3 className="text-base font-semibold text-ink-100">
        Copying into the campaign…
      </h3>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-2 overflow-hidden rounded-full bg-ink-800"
      >
        <div
          className="h-full bg-ember-500 transition-[width]"
          style={{ width: `${percent}%` }}
        />
      </div>
      <p className="truncate text-xs text-ink-400">
        {progress
          ? `${progress.done} of ${progress.total} · ${progress.label}`
          : "Reading the export…"}
      </p>
      <p className="text-xs text-ink-500">
        You can keep working; the import carries on if you leave this panel.
      </p>
    </section>
  );
}

function DoneStep({ onClose }: { onClose: () => void }) {
  const report = useRoll20ImportStore((s) => s.report);
  if (!report) return null;
  const made = report.handouts + report.characters + report.maps + report.cards;
  const counts: [number, string][] = [
    [report.handouts, "from handouts"],
    [report.characters, "from characters"],
    [report.maps, "maps"],
    [report.cards, "cards"],
  ];
  return (
    <div className="space-y-5">
      <section>
        <h3 className="text-base font-semibold text-ink-100">
          {made} element{made === 1 ? "" : "s"} created
        </h3>
        <p className="mt-1 text-sm text-ink-400">
          {counts
            .filter(([n]) => n > 0)
            .map(([n, what]) => `${n} ${what}`)
            .join(" · ") || "Nothing new was found."}
          {report.images > 0 && <> · {report.images} pictures copied</>}
          {report.existing > 0 && (
            <> · {report.existing} already in the campaign</>
          )}
        </p>
        <p className="mt-2 text-sm text-ink-400">
          Filter the list by the <code className="text-ink-300">roll20</code>{" "}
          tag to find them. All of it is private until you share it.
        </p>
      </section>
      {report.notes.length > 0 && (
        <section>
          <Label>Notes</Label>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink-400">
            {report.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </section>
      )}
      <Button onClick={onClose}>Done</Button>
    </div>
  );
}

function lower(label: string): string {
  return label.toLowerCase();
}

function Label({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">
      {children}
    </h3>
  );
}
