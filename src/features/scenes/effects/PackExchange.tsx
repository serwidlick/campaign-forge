import { ArrowLeft, Download, Upload } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/Button";
import { errorMessage, sceneCommand } from "@/lib/tauri";
import { VisualCueIcon } from "../VisualCueIcon";
import { visualPreset } from "../visual-presets";
import type { EffectPack, Summary } from "./catalogue";
import type { EffectLibrary } from "./use-effect-library";

export function PackExchange({
  library,
  close,
  mode,
}: {
  library: EffectLibrary;
  close: (result?: number) => void;
  mode: "import" | "export";
}) {
  const [pack, setPack] = useState<EffectPack>();
  const [checked, select] = useState<number[]>([]);
  const [records, choose] = useState<Summary[]>([]);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const importing = mode === "import";
  const { index, campaignId } = library;
  const options = index?.effects.filter((s) => !s.archived) ?? [];
  const names = new Set(index?.effects.map((s) => s.name.toLowerCase()));
  const selection = records.map(({ id, revision }) => ({ id, revision }));

  async function run(job: () => Promise<void>) {
    if (!library.enabled) {
      setProblem("Reconnect to the campaign host and reopen Packs.");
      return;
    }
    setBusy(true);
    setProblem("");
    try {
      await job();
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  async function preview() {
    const result = importing
      ? await sceneCommand<EffectPack | null>({
          action: "openEffectPack",
          campaignId,
        })
      : await library.command<EffectPack>({
          action: "previewExport",
          selection,
        });
    if (result) {
      setPack(result);
      select(result.effects.map((_, i) => i));
    }
  }
  async function confirm() {
    if (!pack) return;
    if (importing) {
      const result = await library.command<{ ids: string[] }>({
        action: "importPack",
        pack: {
          version: pack.version,
          effects: pack.effects.filter((_, i) => checked.includes(i)),
        },
      });
      await library.reload();
      close(result.ids.length);
    } else {
      const result = await sceneCommand<{ exported: boolean } | null>({
        action: "exportEffectPack",
        selection,
        campaignId,
        pack,
      });
      if (result?.exported) close(0);
    }
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col text-ink-200">
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-5">
        <Button
          size="sm"
          variant="ghost"
          className="self-start"
          disabled={busy}
          onClick={() => (pack ? setPack(undefined) : close())}
        >
          <ArrowLeft size={14} /> Back
        </Button>
        <h3 className="text-lg font-semibold">
          {importing
            ? "Import an effect pack"
            : pack
              ? "Review export"
              : "Export effects"}
        </h3>
        <p className="max-w-prose leading-relaxed text-ink-300">
          {importing
            ? "Each effect gets a new ID, even when the name already exists. Import up to 64 effects from a JSON file up to 256 KiB."
            : "Share only the names, tags and appearance settings shown here. Private notes, player text, source links and sound stay in this campaign."}
        </p>
        {pack ? (
          <ul className="divide-y divide-ink-800 rounded-lg border border-ink-700 bg-ink-900">
            {pack.effects.map(({ name, tags, data }, i) => {
              const duplicate =
                names.has(name.toLowerCase()) ||
                pack.effects.some(
                  (other, j) =>
                    i !== j && other.name.toLowerCase() === name.toLowerCase(),
                );
              return (
                <li key={i} className="space-y-2 p-3">
                  <label className="flex flex-wrap items-center gap-2 break-words">
                    {importing && (
                      <input
                        type="checkbox"
                        checked={checked.includes(i)}
                        onChange={(e) =>
                          select(
                            e.target.checked
                              ? [...checked, i]
                              : checked.filter((n) => n !== i),
                          )
                        }
                      />
                    )}
                    <VisualCueIcon cue={data} />{" "}
                    <strong className="min-w-0 break-all">{name}</strong>
                    <span className="text-ink-300">
                      {visualPreset(data.kind)?.label}
                      {data.recipe && " · Recipe v" + data.recipe.version}
                      {tags.length ? " · " + tags.join(", ") : ""}
                    </span>
                    {importing && duplicate && (
                      <span className="text-amber-200">
                        Matching name · adds a separate copy
                      </span>
                    )}
                  </label>
                  <details className="text-xs text-ink-300">
                    <summary className="cursor-pointer">
                      Appearance settings
                    </summary>
                    <pre className="mt-2 rounded bg-ink-950 p-2 whitespace-pre-wrap">
                      {JSON.stringify(data, null, 2)}
                    </pre>
                  </details>
                </li>
              );
            })}
          </ul>
        ) : (
          !importing && (
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {options.map((s) => {
                const selected = records.some((r) => r.id === s.id);
                return (
                  <label
                    key={s.id}
                    className="flex min-h-12 items-center gap-2 rounded-lg border border-ink-700 p-3 has-checked:border-ember-400 has-disabled:opacity-60"
                  >
                    <input
                      type="checkbox"
                      checked={selected}
                      disabled={
                        s.artwork || (!selected && records.length >= 64)
                      }
                      onChange={(event) =>
                        choose(
                          event.target.checked
                            ? [...records, s]
                            : records.filter((r) => r.id !== s.id),
                        )
                      }
                    />
                    <VisualCueIcon cue={s} />
                    <span className="min-w-0 break-words">
                      {s.name} {s.artwork && " · Contains local artwork"}
                    </span>
                  </label>
                );
              })}
              {!options.length && <p>Save a variation to My effects first.</p>}
            </div>
          )
        )}
        {problem && (
          <p role="alert" className="text-amber-200">
            {problem}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-ink-800 p-3">
        <Button variant="ghost" disabled={busy} onClick={() => close()}>
          Cancel
        </Button>
        <Button
          onClick={() => void run(pack ? confirm : preview)}
          disabled={
            busy || (pack ? !checked.length : !importing && !records.length)
          }
        >
          {importing ? <Download size={15} /> : <Upload size={15} />}
          {busy
            ? "Working…"
            : pack
              ? importing
                ? "Import " + checked.length
                : "Save pack…"
              : importing
                ? "Choose file…"
                : "Review " +
                  records.length +
                  (records.length === 1 ? " effect" : " effects")}
        </Button>
      </div>
    </div>
  );
}
