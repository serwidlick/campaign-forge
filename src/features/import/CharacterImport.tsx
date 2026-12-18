import { open } from "@tauri-apps/plugin-dialog";
import { FileUp, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/Button";
import { createClient } from "@/features/agent/agent";
import { loadAgentSettings, formatUsd } from "@/features/agent/agent-settings";
import { audienceOf } from "@/features/table/players-model";
import {
  newId,
  readSheet5e,
  sheetSummary,
  spellAttackBonus,
  signed,
  modifier,
} from "@/features/templates/dnd5e-model";
import { templateFor } from "@/features/templates/templates";
import { secrets, storage, errorMessage } from "@/lib/tauri";
import { characterRoleOf, type CampaignMeta, type Element } from "@/lib/types";
import { useCampaignStore, flushCampaignSaves } from "@/stores/campaign-store";

import {
  completeRows,
  fields,
  extractRows,
  makeRow,
  norm,
  type Key,
  type Row,
  type Evidence,
} from "./character-draft";
import {
  reviewCharacter,
  type Comparison,
  type ReviewRow,
} from "./character-review";
import { scanEstimate, scanPages } from "./character-scan";
import type { CharacterPage } from "./character-pdf";

const input =
  "min-w-0 rounded-md border border-ink-700 bg-ink-950 px-2 py-1.5 text-sm text-ink-100 focus:border-ember-500";
const card = "rounded-lg border border-ink-800 bg-ink-900/60 p-4";
interface Source {
  path: string;
  hash: string;
  pages: CharacterPage[];
}
interface Draft {
  rows: Row[];
  unmatched: Evidence[];
  pages: CharacterPage[];
}
function failure(err: unknown) {
  return (
    errorMessage(err) ||
    "The character could not be read. You can enter the details by hand."
  );
}
function checkCampaign(campaign: CampaignMeta) {
  const current = useCampaignStore.getState().campaign;
  if (current?.id !== campaign.id || current.path !== campaign.path)
    throw new Error("The campaign changed. Reopen character import.");
}

function sharingLabel(target: Element) {
  if (target.shared !== true) return "Private";
  const audience = audienceOf(target);
  if (audience === null) return "Invalid audience · Private until repaired";
  return audience.length
    ? "Shared with " + audience.join(", ")
    : "Shared with all players";
}

export function CharacterImport({
  campaign,
  seed,
  onBack,
  onClose,
}: {
  campaign: CampaignMeta;
  seed?: Row[];
  onBack: () => void;
  onClose: () => void;
}) {
  const [source, setSource] = useState<Source>();
  const [selected, setSelected] = useState<number[]>([]);
  const [scan, setScan] = useState<number[]>([]);
  const [draft, setDraft] = useState<Draft | undefined>(() =>
    seed ? { rows: seed, unmatched: [], pages: [] } : undefined,
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [model, setModel] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  function cancel() {
    controller.current?.abort();
    controller.current = null;
    setBusy("");
  }
  async function run(
    status: string,
    work: (signal: AbortSignal) => Promise<void>,
  ) {
    cancel();
    const task = new AbortController();
    controller.current = task;
    setError("");
    setBusy(status);
    try {
      await work(task.signal);
    } catch (e) {
      if (!task.signal.aborted) setError(failure(e));
    } finally {
      if (controller.current === task) cancel();
    }
  }
  function choose() {
    void run("Reading the sheet locally…", async (signal) => {
      const path = await open({
        multiple: false,
        directory: false,
        title: "Choose a 5e character sheet",
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (typeof path !== "string") return;
      signal.throwIfAborted();
      const { inspectCharacter } = await import("./character-pdf");
      const result = await inspectCharacter(
        await storage.characterPdfBytes(path),
        signal,
      );
      signal.throwIfAborted();
      checkCampaign(campaign);
      setSource({ path, ...result });
      setScan([]);
      setSelected(result.pages.map((p) => p.page));
      const settings = await loadAgentSettings().catch(() => null);
      if (!signal.aborted) setModel(settings?.model ?? "");
    });
  }
  const pages = source?.pages.filter((p) => selected.includes(p.page)) ?? [];
  const images = pages.filter((p) => scan.includes(p.page));
  const estimate = scanEstimate(model, images.length);
  function start(ai: boolean) {
    void run(
      ai ? "Reading selected images…" : "Preparing review…",
      async (signal) => {
        const local = extractRows(
          pages
            .filter((p) => !ai || !scan.includes(p.page))
            .flatMap((p) => p.evidence),
        );
        if (ai) {
          const apiKey = await secrets.getApiKey();
          signal.throwIfAborted();
          checkCampaign(campaign);
          if (!apiKey)
            throw new Error(
              "Set your Anthropic API key in assistant settings or review locally.",
            );
          const result = await scanPages(
            images,
            model,
            createClient(apiKey),
            signal,
          );
          local.rows.push(...result.rows);
          local.unmatched.push(...result.unmatched);
        }
        signal.throwIfAborted();
        checkCampaign(campaign);
        if (local.rows.length > 600)
          throw new Error("Choose fewer pages for this review.");
        setDraft({ ...local, pages });
      },
    );
  }
  if (draft)
    return (
      <Review
        campaign={campaign}
        draft={draft}
        source={source}
        onClose={onClose}
        onBack={seed ? onBack : () => setDraft(undefined)}
      />
    );
  return (
    <div className="space-y-4 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-base font-semibold">5e character sheet</h3>
        <Button variant="ghost" onClick={onBack}>
          Back
        </Button>
      </div>
      <section className={card + " space-y-3"}>
        <p>
          Read a filled form or printed text on this computer. Check the source,
          then create a private PC or repair a character. Your campaign stays
          unchanged until you save.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button disabled={!!busy} onClick={choose}>
            <FileUp size={16} />
            {source ? "Change PDF" : "Choose character PDF"}
          </Button>
          <Button
            variant="ghost"
            disabled={!!busy}
            onClick={() => {
              setSource(undefined);
              setDraft({ rows: [], unmatched: [], pages: [] });
            }}
          >
            Enter by hand
          </Button>
        </div>
      </section>
      {source && (
        <>
          <p className="break-all font-medium">
            {source.path.split(/[\\/]/).pop()} · {selected.length} of{" "}
            {source.pages.length} pages
          </p>
          <p className="text-xs text-ink-400">
            Select the pages to read. Open each preview to check cropped text.
            For an image-only page, optional scan help replaces that page’s
            local reading.
          </p>
          <fieldset disabled={!!busy} className="grid gap-3 sm:grid-cols-2">
            {source.pages.map((p) => (
              <div key={p.page} className={card + " space-y-2"}>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={selected.includes(p.page)}
                    onChange={(ev) => {
                      if (!ev.target.checked)
                        setScan(scan.filter((n) => n !== p.page));
                      setSelected(
                        ev.target.checked
                          ? [...selected, p.page]
                          : selected.filter((n) => n !== p.page),
                      );
                    }}
                  />
                  Page {p.page} · {p.evidence.length} entries
                </label>
                {p.warning && (
                  <p className="text-xs text-amber-200">{p.warning}</p>
                )}
                {p.image && (
                  <>
                    <PageDialog page={p} thumbnail />
                    <label className="flex items-center gap-2 text-xs text-ink-300">
                      <input
                        type="checkbox"
                        checked={scan.includes(p.page)}
                        disabled={!selected.includes(p.page)}
                        onChange={(ev) =>
                          setScan(
                            ev.target.checked
                              ? [...scan, p.page]
                              : scan.filter((n) => n !== p.page),
                          )
                        }
                      />
                      Include image in optional scan help
                    </label>
                  </>
                )}
              </div>
            ))}
          </fieldset>
          {images.length > 0 && (
            <section className={card + " space-y-2"}>
              <h4 className="font-medium">Send images to Anthropic</h4>
              <p className="text-xs">
                Only the previews for pages{" "}
                {images.map((i) => i.page).join(", ")} will be sent, including
                any personal information visible in them. Uses your key and{" "}
                {model || "assistant settings"}.{" "}
                {estimate === null
                  ? "No price available."
                  : "Estimated cost " +
                    formatUsd(estimate) +
                    ". Actual cost depends on the response."}
              </p>
              <Button
                disabled={!!busy || estimate === null}
                onClick={() => start(true)}
              >
                Send {images.length} selected image
                {images.length === 1 ? "" : "s"} and review
              </Button>
            </section>
          )}
          <Button
            onClick={() => start(false)}
            disabled={!!busy || !pages.length}
          >
            Review locally
          </Button>
        </>
      )}
      {busy && (
        <p role="status">
          {busy}{" "}
          <Button variant="ghost" onClick={cancel}>
            Cancel
          </Button>
        </p>
      )}
      {error && (
        <p role="alert" className="text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}
function PageDialog({
  page,
  thumbnail,
}: {
  page: CharacterPage;
  thumbnail?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button
        type="button"
        className="text-xs text-ember-300"
        onClick={() => ref.current?.showModal()}
      >
        {thumbnail && (
          <img
            alt={"Preview page " + page.page}
            src={page.image}
            className="mx-auto max-h-52 cursor-zoom-in"
          />
        )}
        View page {page.page}
      </button>
      <dialog
        ref={ref}
        className="m-auto max-h-[90vh] max-w-[90vw] overflow-auto rounded-lg bg-ink-900 text-ink-100 backdrop:bg-black/70"
      >
        <form
          method="dialog"
          className="sticky top-0 bg-ink-900 px-4 py-2 text-right"
        >
          <button>Close preview</button>
        </form>
        <img
          alt={"Page " + page.page}
          src={page.image}
          className="max-w-none"
        />
      </dialog>
    </>
  );
}
const labels = (Object.keys(fields) as Key[]).map((k) => (
  <option key={k} value={k}>
    {fields[k][0]}
  </option>
));
const selects: Record<string, string[]> = {
  Prepared: ["", "true", "false"],
  Resolution: ["info", "save", "direct"],
  Effect: ["", "healing", "damage"],
  Recovery: ["", "manual", "short", "long"],
};
function Entry({
  row,
  info,
  update,
  existing,
}: {
  row: ReviewRow;
  info: Comparison;
  update: (r: ReviewRow) => void;
  existing: boolean;
}) {
  const { key, skip } = row;
  const values = [...row.values];
  if (info.savedQuantity !== undefined) values[1] = String(info.savedQuantity);
  const warning =
    info.savedQuantity !== undefined
      ? "No printed quantity. Keeping the saved count."
      : row.warning;
  function edit(index: number, value: string) {
    update({
      ...row,
      values: row.values.map((v, i) => (i === index ? value : v)),
      ...(row.assumedQuantity &&
        index === 1 && { assumedQuantity: false, warning: undefined }),
      match: index === 0 ? undefined : row.match,
      attack: index === 0 ? undefined : row.attack,
    });
  }
  return (
    <section className="space-y-2 border-b border-ink-800 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={!skip}
            disabled={existing && key === "name"}
            aria-label={"Use " + fields[key][0] + " " + values[0]}
            onChange={() => update({ ...row, skip: !skip, attack: undefined })}
          />
          <select
            className={input}
            aria-label="Field type"
            disabled={existing && key === "name"}
            value={key}
            onChange={(e) => {
              const k = e.target.value as Key;
              update({
                ...row,
                key: k,
                assumedQuantity: false,
                match: undefined,
                attack: undefined,
                values: fields[k].map((_, i) =>
                  i === 0 ? (values[0] ?? "") : "",
                ),
              });
            }}
          >
            {labels}
          </select>
        </div>
        {skip && (
          <span className="text-xs text-ink-400 break-words">
            {values.filter(Boolean).join(" · ") || "Blank"}
          </span>
        )}
        {row.page > 0 && (
          <span className="text-xs text-ink-500">p. {row.page}</span>
        )}
        {warning && <span className="text-xs text-amber-200">{warning}</span>}
      </div>
      {row.original && (
        <details className="text-xs text-ink-400">
          <summary className="cursor-pointer truncate">{row.original}</summary>
          <p className="mt-1 whitespace-pre-wrap break-words">{row.original}</p>
        </details>
      )}
      {info.current !== undefined && (
        <p className="text-xs break-words text-ink-400">
          Saved · {info.current || "blank"}
        </p>
      )}
      {!skip && (
        <>
          {info.matches && info.matches.length > 0 && (
            <select
              aria-label="Match saved row"
              className={input + " max-w-full"}
              value={
                row.match ??
                (info.matches.length === 1
                  ? String(info.matches[0]!.index)
                  : "")
              }
              onChange={(e) =>
                update({ ...row, match: e.target.value, attack: undefined })
              }
            >
              <option value="">Choose a saved row</option>
              {info.matches.map((m) => (
                <option key={m.index} value={m.index}>
                  #{m.index + 1} · {m.suggested ? "Suggested · " : ""}
                  {m.text}
                </option>
              ))}
              <option value="new">Add a separate entry</option>
            </select>
          )}
          {!!info.attacks?.length && (
            <label className="flex min-w-0 flex-col gap-1 text-xs text-amber-200">
              A saved d20 attack has this name. Replacing it removes its attack
              roll and keeps this action.
              <select
                className={input + " max-w-full"}
                aria-label={"Saved attack for " + values[0]}
                value={row.attack ?? ""}
                onChange={(e) => update({ ...row, attack: e.target.value })}
              >
                <option value="">Choose how to handle the attack</option>
                {info.attacks.map((m) => (
                  <option key={m.index} value={m.index}>
                    Replace attack #{m.index + 1} · {m.text}
                  </option>
                ))}
                <option value="keep">
                  Keep the attack and action separately
                </option>
              </select>
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            {fields[key].map((label, i) => {
              const value = values[i] ?? "",
                options = selects[label];
              return (
                <label
                  key={label}
                  className="flex min-w-24 flex-1 flex-col gap-1 text-xs text-ink-400"
                >
                  {label}
                  {options ? (
                    <select
                      className={input}
                      value={value}
                      onChange={(e) => edit(i, e.target.value)}
                    >
                      {!options.includes(value) && <option>{value}</option>}
                      {options.map((v) => (
                        <option key={v} value={v}>
                          {v || (label === "Prepared" ? "Unknown" : "—")}
                        </option>
                      ))}
                    </select>
                  ) : ["traits", "ideals", "bonds", "flaws"].includes(key) ||
                    label === "Notes" ||
                    value.includes("\n") ? (
                    <textarea
                      rows={2}
                      className={input}
                      maxLength={4000}
                      value={value}
                      onChange={(e) => edit(i, e.target.value)}
                    />
                  ) : (
                    <input
                      className={input}
                      maxLength={4000}
                      value={value}
                      onChange={(e) => edit(i, e.target.value)}
                    />
                  )}
                </label>
              );
            })}
          </div>
          {(info.error || info.hint) && (
            <p
              className={
                info.error ? "text-xs text-red-300" : "text-xs text-ink-300"
              }
            >
              {info.error || info.hint}
            </p>
          )}
        </>
      )}
    </section>
  );
}

function Review({
  campaign,
  draft,
  source,
  onClose,
  onBack,
}: {
  campaign: CampaignMeta;
  draft: Draft;
  source?: Source;
  onClose: () => void;
  onBack: () => void;
}) {
  const elements = useCampaignStore((s) => s.elements);
  const [target, setTarget] = useState<Element | null>(null);
  const [rows, setRows] = useState<ReviewRow[]>(() => completeRows(draft.rows));
  const [approvedPools, setApprovedPools] = useState<string[]>([]);
  const [key, setKey] = useState<Key>("classes");
  const [filter, setFilter] = useState("");
  const [confirmed, confirm] = useState(false);
  const [promote, setPromote] = useState(false);
  const [automatic, setAutomatic] = useState(false);
  const [variant, setVariant] = useState<{
    id: string;
    spellId: string;
    itemId: string;
  }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [attach, setAttach] = useState(false),
    [keep, setKeep] = useState(false);
  const [saved, setSaved] = useState<Element>();
  const [done, setDone] = useState(false);
  const [creationId] = useState(() => crypto.randomUUID());
  const attachment = useRef<{
    file?: Awaited<ReturnType<typeof storage.importDocument>>;
    text?: boolean;
    document?: boolean;
  }>({});
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const base = useMemo(() => readSheet5e(target?.sheet) ?? undefined, [target]);
  const review = useMemo(
    () =>
      reviewCharacter(rows, target, {
        variant,
        automatic,
        base,
        approvedPools,
      }),
    [rows, target, variant, automatic, base, approvedPools],
  );
  const { sheet, errors, comparisons, patch, pools, warnings } = review;
  const spell = sheet.spellcasting.spells.find(
    (s) => norm(s.name) === "shillelagh",
  );
  const ability = sheet.spellcasting.ability;
  const changed = !target || promote || !!patch.changes.length;
  function replace(next: ReviewRow[]) {
    if (
      variant &&
      !next.some(
        (r) =>
          !r.skip &&
          r.key === "spells" &&
          norm(r.values[0] ?? "") === "shillelagh",
      ) &&
      !target
    )
      setVariant(undefined);
    confirm(false);
    setApprovedPools([]);
    setRows(next);
  }
  async function load(id: string) {
    setBusy(true);
    setError("");
    confirm(false);
    try {
      if (!(await flushCampaignSaves()))
        throw new Error("Resolve unsaved campaign edits first.");
      checkCampaign(campaign);
      const next = id ? await storage.readElement(id) : null;
      checkCampaign(campaign);
      if (
        next &&
        (next.id !== id || next.type !== "character" || !next.version)
      )
        throw new Error("Choose a versioned character.");
      setTarget(next);
      setPromote(false);
      setVariant(undefined);
      setAutomatic(false);
      replace(
        rows.map((r) => ({
          ...r,
          skip: !!next,
          match: undefined,
          attack: undefined,
        })),
      );
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy(false);
    }
  }
  async function apply() {
    if (busy || !confirmed || errors.length) return;
    setBusy(true);
    setError("");
    const check = () => {
      if (!live.current) throw new Error("Review closed.");
      checkCampaign(campaign);
    };
    try {
      check();
      if (source) {
        const { digest } = await import("./character-pdf");
        if (
          (await digest(await storage.characterPdfBytes(source.path))) !==
          source.hash
        )
          throw new Error(
            "The source PDF changed. Reopen the file for review.",
          );
      }
      if (!(await flushCampaignSaves()))
        throw new Error("Resolve unsaved campaign edits first.");
      check();
      if (!saved) {
        const common = {
          campaignId: campaign.id,
          campaignPath: campaign.path,
          patch,
        };
        const result = target
          ? await storage.commitCharacter({
              ...common,
              id: target.id,
              baseVersion: target.version,
              ...(promote ? { role: "pc" } : {}),
            })
          : await storage.commitCharacter({
              ...common,
              id: creationId,
              name: review.name,
              body: templateFor("dnd5e", "character").body,
              role: "pc",
            });
        setSaved(result);
        check();
        await useCampaignStore.getState().refreshElements();
        await useCampaignStore.getState().reloadElement(result.id, true);
      }
      if (attach && source) {
        check();
        const state = attachment.current;
        const file = (state.file ??= await storage.importDocument(source.path));
        check();
        if (keep && !state.text) {
          const pages = source.pages.map((p) =>
            draft.pages.includes(p)
              ? p.evidence
                  .map((e) => [e.name, e.value].filter(Boolean).join(" · "))
                  .join("\n")
              : "",
          );
          await storage.saveDocumentText(file.path, 1, pages, pages.length);
          state.text = true;
        }
        check();
        if (!state.document) {
          await storage.createElement("document", file.name, {
            shared: false,
            file: file.path,
            fileName: file.name,
            fileBytes: file.bytes,
          });
          state.document = true;
        }
        check();
        await useCampaignStore.getState().refreshElements();
      }
      setDone(true);
    } catch (err) {
      setError(failure(err));
    } finally {
      setBusy(false);
    }
  }
  const openSaved = async () => {
    if (saved) {
      if ((await useCampaignStore.getState().navigate(saved.id)) === "main")
        onClose();
    }
  };
  if (saved)
    return (
      <div className={card + " space-y-3 text-sm"}>
        <h3 className="font-semibold">{saved.name} saved</h3>
        {error && (
          <p role="alert" className="text-amber-200">
            Document could not be saved. {error}
          </p>
        )}
        {busy && <p>Finishing…</p>}
        {!done && !busy && (
          <Button onClick={() => void apply()}>Retry document only</Button>
        )}
        <Button disabled={busy} onClick={() => void openSaved()}>
          Open character
        </Button>
      </div>
    );
  return (
    <div className="space-y-4 text-sm">
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Review 5e character</h3>
          <Button variant="ghost" onClick={onBack}>
            Discard draft
          </Button>
        </div>
        <div className={card + " space-y-2"}>
          <label className="flex flex-col gap-1">
            Destination
            <select
              className={input}
              value={target?.id ?? ""}
              onChange={(e) => void load(e.target.value)}
            >
              <option value="">Create a private, unassigned PC</option>
              {elements
                .filter((e) => e.type === "character")
                .map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name} · {e.path} · {e.id}
                  </option>
                ))}
            </select>
          </label>
          {target && (
            <>
              <p className="break-words">
                Owner · {sheet.owner || "GM only"} · {sharingLabel(target)}
              </p>
              <p className="text-amber-200">
                Eligible viewers may receive sheet fields. Only tick changes to
                apply. Blank cells keep saved values on matched rows. The saved
                name, owner and audience stay as shown. Ticking any class
                replaces the entire class list.
              </p>
              {characterRoleOf(target) === "npc" && (
                <label className="block">
                  <input
                    type="checkbox"
                    checked={promote}
                    onChange={(e) => {
                      setPromote(e.target.checked);
                      confirm(false);
                    }}
                  />{" "}
                  Change NPC to PC
                </label>
              )}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void load(target.id)}
              >
                Refresh comparison and clear selections
              </Button>
            </>
          )}
        </div>
        {!!draft.pages.length && (
          <div className="flex flex-wrap gap-3">
            {draft.pages.map((p) => (
              <div key={p.page}>
                {p.image && <PageDialog page={p} />}
                {p.warning && <p className="text-amber-200">{p.warning}</p>}
              </div>
            ))}
          </div>
        )}
        {!!draft.unmatched.length && (
          <details className={card}>
            <summary className="cursor-pointer">
              {draft.unmatched.length} unclassified entries · kept out of the
              sheet
            </summary>
            <ul className="mt-2 max-h-64 space-y-2 overflow-auto text-xs">
              {draft.unmatched.map((e, i) => (
                <li key={i} className="break-words whitespace-pre-wrap">
                  p. {e.page} · {e.name} {e.value}
                </li>
              ))}
            </ul>
          </details>
        )}
        <p className="text-ink-400">
          Check each row against the original. Enter the starting class first.
          Use final scores, including species bonuses. Leave blank current HP
          unknown. Omit uncertain rows by unticking them. Passive Perception and
          spell DC are comparisons only.
        </p>
        <div className={card}>
          <div className="flex flex-wrap items-center gap-2 border-b border-ink-700 pb-3">
            <input
              type="search"
              aria-label="Filter review rows"
              className={input + " flex-1"}
              placeholder="Find a field or value"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <span className="text-xs text-ink-400">
              {rows.filter((r) => !r.skip).length} of {rows.length} selected
            </span>
          </div>
          {rows.map((row, i) =>
            ![...fields[row.key], ...row.values, row.key]
              .join(" ")
              .toLowerCase()
              .includes(filter.trim().toLowerCase()) ? null : (
              <Entry
                key={row.id}
                row={row}
                existing={!!target}
                info={comparisons.get(row.id)!}
                update={(next) =>
                  replace(rows.map((r, j) => (i === j ? next : r)))
                }
              />
            ),
          )}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <select
              className={input}
              aria-label="New field"
              value={key}
              onChange={(e) => setKey(e.target.value as Key)}
            >
              {labels}
            </select>
            <Button
              disabled={rows.length >= 600}
              onClick={() => replace([...rows, makeRow(key)])}
            >
              <Plus size={14} />
              Add row
            </Button>
          </div>
        </div>
        <section className={card + " space-y-2"}>
          <h4 className="text-base font-medium">
            {review.name || "Character"} · {sheetSummary(sheet)}
          </h4>
          <p>
            Passive Perception {review.passive} · Spell save DC{" "}
            {review.dc ?? "unknown"}
          </p>
          <p>
            Spell slots ·{" "}
            {sheet.spellcasting.slotsAuto ? "automatic" : "manual"} · compare
            class maximums after checking class levels
          </p>
          {pools.map((p) => (
            <p className="text-xs text-ink-300" key={p}>
              {p}
            </p>
          ))}
          <label className="block">
            <input
              type="checkbox"
              checked={automatic}
              onChange={(e) => {
                setAutomatic(e.target.checked);
                setApprovedPools([]);
                confirm(false);
              }}
            />{" "}
            Replace manual pools with automatic class slots
          </label>
          {variant && (!spell || !ability) && (
            <Button
              variant="ghost"
              onClick={() => {
                setVariant(undefined);
                confirm(false);
              }}
            >
              Clear Shillelagh selection
            </Button>
          )}
          {spell && ability && (
            <label className="flex flex-col gap-1">
              Separate Shillelagh attack · {signed(spellAttackBonus(sheet))} ·
              1d8{signed(modifier(sheet.abilities[ability]))}
              <select
                className={input}
                value={variant?.itemId ?? ""}
                onChange={(e) => {
                  setVariant(
                    e.target.value
                      ? {
                          id: newId(),
                          spellId: spell.id,
                          itemId: e.target.value,
                        }
                      : undefined,
                  );
                  confirm(false);
                }}
              >
                <option value="">Do not add an attack</option>
                {sheet.inventory
                  .filter((i) =>
                    /\b(?:quarterstaff|staff|club)\b/i.test(i.name),
                  )
                  .map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {spell && !ability && (
            <p>Add a casting ability to offer the Shillelagh attack.</p>
          )}
          {review.poolChanges.length > 0 && (
            <p>
              To keep saved counts, omit the corresponding row or turn off
              automatic slots. Confirm each change you want to apply.
            </p>
          )}
          {warnings.map((w, i) =>
            review.poolChanges.includes(w) ? (
              <label key={i} className="flex items-start gap-2 text-amber-200">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={approvedPools.includes(w)}
                  onChange={(e) => {
                    setApprovedPools(
                      e.target.checked
                        ? [...approvedPools, w]
                        : approvedPools.filter((p) => p !== w),
                    );
                    confirm(false);
                  }}
                />
                Apply change · {w}
              </label>
            ) : (
              <p className="text-amber-200" key={i}>
                {w}
              </p>
            ),
          )}
          {target && !changed && <p>No character changes selected.</p>}
        </section>
        {source && (
          <section className={card + " space-y-2"}>
            <label className="block">
              <input
                type="checkbox"
                checked={attach}
                onChange={(e) => {
                  setAttach(e.target.checked);
                  confirm(false);
                }}
              />{" "}
              Keep the complete original PDF, including unselected pages, as a
              separate private document
            </label>
            {attach && (
              <label className="block">
                <input
                  type="checkbox"
                  checked={keep}
                  onChange={(e) => {
                    setKeep(e.target.checked);
                    confirm(false);
                  }}
                />{" "}
                Keep the selected pages’ local text beside it, including form
                values
              </label>
            )}
          </section>
        )}
        {errors.length > 0 && (
          <p role="alert" className="text-red-300">
            {errors.length} to resolve · {errors[0]}{" "}
            {filter && (
              <button
                type="button"
                className="underline"
                onClick={() => setFilter("")}
              >
                Show all rows
              </button>
            )}
          </p>
        )}
        <label className="flex items-start gap-2">
          <input
            className="mt-1"
            type="checkbox"
            checked={confirmed}
            onChange={(e) => confirm(e.target.checked)}
          />
          I checked the selected values, class order, slot and tracker counts,
          differences and omissions against the source.
        </label>
        <Button
          onClick={() => void apply()}
          disabled={
            busy || !confirmed || !!errors.length || (!changed && !attach)
          }
        >
          {busy
            ? "Saving…"
            : target
              ? "Apply selected changes"
              : "Create private PC"}
        </Button>
        {error && (
          <p className="text-red-300" role="alert">
            {error}{" "}
            {target && "Refresh the comparison before retrying a stale edit."}
          </p>
        )}
      </fieldset>
    </div>
  );
}
