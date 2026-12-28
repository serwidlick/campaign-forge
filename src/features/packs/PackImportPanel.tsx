import { PackageOpen } from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "@/components/Button";
import { Report } from "@/features/import/VaultImportPanel";
import { rulesOf, rulesetById } from "@/features/templates/rulesets";
import { adventurePack, canManageMedia } from "@/lib/tauri";
import type { PackImportReview, PackPage } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import { usePackStore } from "@/stores/pack-store";

import { FileText, Notes, PackCover, PackFiles, PackFrame } from "./PackParts";
import {
  ACTION_LABELS,
  describePages,
  importSummary,
  kindLabel,
  mustCopy,
  pageAction,
  stateNote,
  togglePage,
} from "./pack-contents";

/**
 * Import an adventure pack: choose the file, see who made it and what it
 * warns about, then read and tick its pages. Nothing is written to the
 * campaign before the last button, and every new page starts private.
 */
export function PackImportPanel({ onClose }: { onClose: () => void }) {
  const pack = usePackStore((s) => s.imported);
  const report = usePackStore((s) => s.report);
  const startOver = usePackStore((s) => s.startOver);
  return (
    <PackFrame
      side="import"
      icon={<PackageOpen size={15} className="text-ember-400" />}
      title="Import an adventure pack"
      restart={
        pack || report
          ? {
              label: report ? "Import another" : "Start over",
              onClick: startOver,
            }
          : undefined
      }
      onClose={onClose}
    >
      {!canManageMedia() ? (
        <p className="text-sm text-ink-400">
          Import a pack on the computer that holds the campaign.
        </p>
      ) : report ? (
        <Done />
      ) : pack ? (
        <Opened key={pack.token} pack={pack} />
      ) : (
        <Choose />
      )}
    </PackFrame>
  );
}

function Choose() {
  const pick = usePackStore((s) => s.pick);
  return (
    <section className="flex flex-col items-center gap-4 rounded-lg border border-dashed border-ink-700 bg-ink-900/60 px-8 py-12 text-center">
      <PackageOpen size={32} className="text-ink-600" />
      <div className="max-w-md space-y-2 text-sm text-ink-400">
        <p>
          Add an adventure another GM made. You see what is in it first, and
          every page starts private.
        </p>
        <p className="text-xs text-ink-500">
          The whole file is checked before anything is shown. Nothing in it can
          run, and nothing is fetched from the internet.
        </p>
      </div>
      <Button onClick={() => void pick()}>
        <PackageOpen size={16} /> Choose a pack
      </Button>
    </section>
  );
}

function Opened({ pack }: { pack: PackImportReview }) {
  const [reading, setReading] = useState(false);
  return reading ? (
    <Pages pack={pack} onBack={() => setReading(false)} />
  ) : (
    <Cover pack={pack} onNext={() => setReading(true)} />
  );
}

function Cover({
  pack,
  onNext,
}: {
  pack: PackImportReview;
  onNext: () => void;
}) {
  const campaign = useCampaignStore((s) => s.campaign);
  const reset = usePackStore((s) => s.reset);
  const choices = usePackStore((s) => s.choices);
  const choose = usePackStore((s) => s.choose);
  const { earlier } = pack;
  const warnings = [];
  if (pack.rules && pack.rules !== rulesOf(campaign))
    warnings.push(
      `Written for ${rulesetById(pack.rules).label}. This campaign uses ${rulesetById(rulesOf(campaign)).label}, so sheets and stat blocks may not fit.`,
    );
  if (pack.files.some((file) => file.path.endsWith(".pdf")))
    warnings.push("Holds PDFs. Only open PDFs from somebody you trust.");
  return (
    <div className="space-y-5">
      <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm font-medium text-amber-100">
        This pack contains spoilers for players.
      </p>
      <PackCover pack={pack} />
      <p className="text-xs text-ink-400">
        {describePages(pack.pages)}
        {pack.files.length > 0 &&
          ` · ${pack.files.length} ${pack.files.length === 1 ? "file" : "files"}`}
      </p>
      <Notes items={warnings} />
      {earlier && (
        <div className="space-y-3 rounded-lg border border-ink-700 bg-ink-900/60 px-4 py-3 text-sm text-ink-300">
          <p>
            {earlier.state === "same"
              ? "You already imported this release"
              : `You already imported release ${earlier.release}`}{" "}
            on {new Date(earlier.importedAt).toLocaleDateString()}.
            {earlier.state === "older" && " That one is newer than this file."}
          </p>
          {earlier.state === "update" && (
            <fieldset className="space-y-2">
              <legend className="sr-only">How to import it</legend>
              {[
                {
                  copy: false,
                  label: "Update the pages you imported",
                  hint: "Pages you changed or shared are kept unless you say otherwise.",
                },
                {
                  copy: true,
                  label: "Import another copy",
                  hint: "Adds new pages beside the ones you have.",
                },
              ].map((option) => (
                <label key={option.label} className="flex items-start gap-2">
                  <input
                    type="radio"
                    name="pack-copy"
                    className="mt-1"
                    checked={choices.copy === option.copy}
                    onChange={() =>
                      choose({ skip: [], replace: [], copy: option.copy })
                    }
                  />
                  <span>
                    <span className="block text-ink-100">{option.label}</span>
                    <span className="text-xs text-ink-400">{option.hint}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
        </div>
      )}
      <footer className="flex justify-end gap-3">
        <Button variant="ghost" onClick={reset}>
          Cancel
        </Button>
        <Button onClick={onNext}>
          {mustCopy(pack) ? "Import another copy" : "Review its pages"}
        </Button>
      </footer>
    </div>
  );
}

function Pages({
  pack,
  onBack,
}: {
  pack: PackImportReview;
  onBack: () => void;
}) {
  const choices = usePackStore((s) => s.choices);
  const run = usePackStore((s) => s.run);
  const [open, setOpen] = useState<string | null>(null);
  const summary = importSummary(pack, choices);
  return (
    <div className="space-y-4">
      <p className="text-sm text-ink-400">
        Untick a page to leave it out: links to it become plain words. Nothing
        is written until you import.
      </p>
      <ul className="space-y-1">
        {pack.pages.map((page) => (
          <Page
            key={page.id}
            pack={pack}
            page={page}
            open={open === page.id}
            onToggle={() => setOpen(open === page.id ? null : page.id)}
          />
        ))}
      </ul>
      {pack.gone.length > 0 && !choices.copy && (
        <p className="text-xs text-ink-400">
          No longer in the pack: {pack.gone.join(", ")}. Your pages are kept.
        </p>
      )}
      <PackFiles pack={pack} />
      <footer className="sticky -bottom-5 flex flex-wrap items-center justify-end gap-3 border-t border-ink-800 bg-ink-950 py-3">
        <Button variant="ghost" onClick={onBack}>
          Back
        </Button>
        <Button disabled={!summary.ready} onClick={() => void run()}>
          {summary.label}
        </Button>
      </footer>
    </div>
  );
}

function Page({
  pack,
  page,
  open,
  onToggle,
}: {
  pack: PackImportReview;
  page: PackPage;
  open: boolean;
  onToggle: () => void;
}) {
  const choices = usePackStore((s) => s.choices);
  const choose = usePackStore((s) => s.choose);
  const action = pageAction(pack, choices, page.id);
  const next = togglePage(pack, choices, page.id);
  const note = stateNote(pack, choices, page.id);
  const taken = action === "add" || action === "update" || action === "replace";
  return (
    <li className="space-y-2 rounded-lg border border-ink-800 bg-ink-900/60 px-3 py-2">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <input
          type="checkbox"
          aria-label={`Import ${page.name}`}
          checked={taken}
          disabled={!next}
          onChange={() => next && choose(next)}
        />
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className={`min-w-32 flex-1 truncate text-left hover:underline ${taken ? "text-ink-100" : "text-ink-400"}`}
        >
          {page.name}
        </button>
        <span className="text-xs text-ink-500">{ACTION_LABELS[action]}</span>
        <span className="rounded-full bg-ink-800 px-2 py-0.5 text-[11px] text-ink-300">
          {kindLabel(page.kind, page.playerCharacter)}
        </span>
      </div>
      {note && <p className="text-xs text-ink-400">{note}</p>}
      <Notes items={page.notes} />
      {open && <Preview pack={pack} page={page} />}
    </li>
  );
}

function Preview({ pack, page }: { pack: PackImportReview; page: PackPage }) {
  const choices = usePackStore((s) => s.choices);
  const load = useMemo(
    () => () => adventurePack.preview(pack.token, page.id, choices),
    [pack.token, page.id, choices],
  );
  return <FileText label={`${page.name} as it will be here`} load={load} />;
}

function Done() {
  const report = usePackStore((s) => s.report);
  const navigate = useCampaignStore((s) => s.navigate);
  const first = useCampaignStore((s) =>
    s.elements.find((e) => e.id === report?.root),
  );
  if (!report) return null;
  return (
    <div className="space-y-4">
      {first && (
        <Button onClick={() => void navigate(first.id)}>
          Open {first.name}
        </Button>
      )}
      {report.scenes > 0 && (
        <p className="text-sm text-ink-300">
          {report.scenes === 1 ? "1 scene" : `${report.scenes} scenes`} added or
          updated. Nothing in them can appear on a screen until you allow it.
        </p>
      )}
      <Report report={report} />
    </div>
  );
}
