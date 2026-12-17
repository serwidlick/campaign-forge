import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  BookmarkPlus,
  RotateCw,
  Star,
} from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/Button";
import { errorMessage, sceneCommand } from "@/lib/tauri";
import type { VisualCue } from "@/lib/types";
import { Seconds } from "../track-controls";
import { field, icon } from "../scene-style";
import { type Scene, type Sources } from "../model";
import { VisualCueFields } from "../VisualCueFields";
import { useVisualFeatures } from "../use-visual-features";
import { cueProblem, maxVisualCues, nextName } from "../visual-cues";
import {
  visualCueVersion,
  visualPreset,
  visualSettings,
} from "../visual-presets";
import {
  builtIns,
  instantiate,
  campaignTile,
  candidateScene,
  editedTags,
  lostBindings,
  recordFrom,
  type EffectTile,
  type SavedEffect,
} from "./catalogue";
import type { EffectLibrary } from "./use-effect-library";
import { EffectAppearance, Hue } from "./EffectAppearance";
import { EffectPreview } from "./EffectPreview";
import {
  drawingNames,
  editLayers,
  effectColour,
  hasArtwork,
  newLayer,
  recipeProblem,
  tintEffect,
} from "./recipes";

export type Selection = {
  tile: EffectTile;
  initial: VisualCue;
  saved?: SavedEffect;
  saveOpen?: boolean;
};
export type Destination = {
  scene: Scene;
  current?: VisualCue;
  sources: Sources;
  version: number;
  artVersion: number;
  conflict: boolean;
  apply: (next: VisualCue) => void;
};

export function EffectDetails({
  selection,
  library,
  destination,
  backdrop,
  cancel,
  back,
  star,
  refresh,
  saved,
  active,
  lock,
  busy,
}: {
  selection: Selection;
  library: EffectLibrary;
  destination: Destination;
  backdrop?: string;
  cancel: () => void;
  back: () => void;
  star: (id: string) => void;
  refresh: (tile: EffectTile) => void;
  saved: (record: SavedEffect, cue: VisualCue) => void;
  active: boolean;
  lock: (locked: boolean) => void;
  busy: boolean;
}) {
  const { tile, initial, saved: file } = selection;
  const { scene, current, sources, version, artVersion, conflict } =
    destination;
  const [draft, edit] = useState(initial);
  const [name, setName] = useState(file?.effect.name ?? tile.name);
  const [tags, setTags] = useState(tile.tags.join(", "));
  const [placing, setPlacing] = useState(false);
  const [problem, setProblem] = useState("");
  const saveName = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(!!(selection.saveOpen || file));
  // A save from the inspector should open at the name and tags, even
  // when appearance controls are taller than the phone's viewport.
  useLayoutEffect(() => {
    const input = saveName.current;
    if (!saving || file || !active || !input) return;
    const focus = () => {
      if (saveName.current !== input) return;
      input.focus({ preventScroll: true });
      input.select();
      input.scrollIntoView({ block: "center" });
    };
    // On first mount the parent still needs to call showModal(). Finish
    // before the next user input so a move to Tags isn't overridden.
    if (input.closest("dialog[open]")) focus();
    else queueMicrotask(focus);
  }, [saving, file, active]);
  const create = tile.origin === "create";
  const templates = builtIns.filter(
    (t) => t.kind === "atmosphere" && t.minimum <= version,
  );
  const [template, setTemplate] = useState("");
  function startWith(key: string) {
    const from = templates.find((t) => t.key === key) ?? tile;
    let next = instantiate(from, scene, current);
    if (key === "mist" || key === "vignette" || key === "artwork")
      next = editLayers(next, [newLayer(key)]);
    setTemplate(key);
    change({ ...next, id: initial.id, durationMs: draft.durationMs });
  }
  const cue = useMemo(
    () =>
      create && !current
        ? {
            ...draft,
            name: name.trim()
              ? nextName(scene.visualCues ?? [], name.trim(), true)
              : "",
          }
        : draft,
    [create, draft, current, name, scene.visualCues],
  );
  const colour = effectColour(cue);
  const preview = useMemo(
    () => candidateScene(scene, cue, current),
    [scene, current, cue],
  );
  const features = useVisualFeatures(preview, sources, cue, artVersion);
  const summary =
    file && library.index?.effects.find((e) => e.id === file.effect.id);
  const stale =
    !!file && !!library.index && file.revision !== summary?.revision;
  const archived = !!file?.effect.archived;
  const newer = visualCueVersion(cue) > version;
  const full = !current && (scene.visualCues?.length ?? 0) >= maxVisualCues;
  const unavailable = conflict
    ? "The scene changed. Close this window and review the current draft."
    : newer
      ? "Update the campaign host and GM app for this effect."
      : stale
        ? "This effect changed elsewhere. Reload it or save your changes as a new copy."
        : archived
          ? "Restore this effect to use it in a scene."
          : undefined;
  const requirement =
    unavailable ?? features.problem ?? cueProblem(cue, preview, sources);
  const ready = !requirement && !features.loading;
  const removed = lostBindings(current, cue);
  const starId = "id" in tile ? tile.id : undefined;
  const favourite = starId && library.index?.favourites?.includes(starId);
  const { campaignId } = library;
  const context = useRef<{
    cue: VisualCue;
    destination: Destination;
    selection: Selection;
    active: boolean;
  } | null>(null);
  useLayoutEffect(() => {
    context.current = { cue, destination, selection, active };
    return () => {
      context.current = null;
    };
  });
  function change(next: VisualCue) {
    edit(next);
    setProblem("");
  }
  function valid() {
    const latest = context.current;
    if (
      !latest?.active ||
      latest.selection !== selection ||
      latest.cue !== cue ||
      latest.destination.scene !== scene ||
      latest.destination.current !== current ||
      latest.destination.artVersion !== artVersion ||
      latest.destination.conflict ||
      latest.destination.version < visualCueVersion(cue)
    )
      throw Error(
        "The destination or its sources changed. Check the effect and try again.",
      );
  }
  async function checkBinding() {
    if (visualPreset(cue.kind)?.usesSource || hasArtwork(cue)) {
      await sceneCommand({
        action: "visualPreview",
        campaignId,
        scene: preview,
        cueId: cue.id,
      });
    }
  }
  async function commit() {
    if (!ready || full || busy) return;
    lock(true);
    setProblem("");
    try {
      await checkBinding();
      valid();
      await library.verify(scene, tile);
      valid();
      destination.apply(cue);
    } catch (error) {
      setProblem(errorMessage(error));
      if (file) void library.reload();
    } finally {
      lock(false);
    }
  }
  async function write(mode: "new" | "update" | "archive") {
    if (busy || conflict || !library.enabled) return;
    lock(true);
    setProblem("");
    try {
      if (mode !== "archive" && hasArtwork(cue)) {
        await checkBinding();
        valid();
      }
      const previous = mode !== "new" ? file : undefined;
      const record =
        mode === "archive" && file
          ? { ...file.effect, archived: !archived }
          : recordFrom(cue, name, editedTags(tags), previous?.effect);
      const result = await library.save(record, previous?.revision);
      if (context.current?.selection === selection)
        saved(result, mode === "archive" ? initial : cue);
    } catch (error) {
      setProblem(errorMessage(error));
      void library.reload();
    } finally {
      lock(false);
    }
  }
  const canSave =
    library.enabled &&
    !conflict &&
    !newer &&
    !busy &&
    !!name.trim() &&
    !recipeProblem(cue);
  return (
    <>
      <div className="flex min-h-[61px] shrink-0 items-center gap-2 border-b border-ink-800 px-4 py-3">
        <button
          type="button"
          className={icon + " min-[820px]:hidden"}
          data-effect-back
          aria-label="Back to results"
          onClick={back}
        >
          <ArrowLeft size={18} />
        </button>
        <div className="min-w-0 flex-1">
          <h3
            title={tile.name}
            className="truncate text-[15px] font-semibold text-ink-100"
          >
            {create ? "Create effect" : tile.name}
          </h3>
          <div className="truncate text-[11px] text-ink-400">
            {create ? "Custom effect" : tile.subtitle} ·{" "}
            {visualPreset(cue.kind)?.label}
          </div>
        </div>
        {starId && !archived && library.index?.favourites && (
          <button
            disabled={busy}
            className={icon + " size-9"}
            aria-label={favourite ? "Remove favourite" : "Add favourite"}
            aria-pressed={!!favourite}
            onClick={() => star(starId)}
          >
            <Star size={17} fill={favourite ? "currentColor" : "none"} />
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-auto overscroll-contain p-4 text-xs leading-normal text-ink-300 [scrollbar-gutter:stable]">
        {active && (
          <EffectPreview
            key={artVersion}
            cue={cue}
            scene={preview}
            artVersion={artVersion}
            backdrop={backdrop}
            ready={ready}
            placing={placing}
            place={(center) => {
              change({ ...cue, center });
              setPlacing(false);
            }}
          />
        )}
        {tile.origin === "scene" && (
          <p className="text-ink-400">
            Copies the appearance and player content. Sound and triggers stay in
            the source scene.
          </p>
        )}
        {removed.length > 0 && (
          <p className="text-amber-200">
            Applying removes the current {removed.join(" and ")}.
          </p>
        )}
        {stale && (
          <div className="space-y-2 text-amber-200">
            <p>{unavailable}</p>
            {summary && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => refresh(campaignTile(summary))}
              >
                <RotateCw size={14} />
                Reload effect
              </Button>
            )}
          </div>
        )}
        {create && (
          <div className="grid gap-2 sm:grid-cols-2">
            <label>
              Effect name
              <input
                aria-label="Effect name"
                className={field + " mt-1"}
                value={name}
                disabled={busy}
                maxLength={160}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              Start with
              <select
                aria-label="Effect template"
                className={field + " mt-1"}
                disabled={busy}
                value={template}
                onChange={(e) => startWith(e.target.value)}
              >
                <option value="">Blank particles</option>
                <option value="mist">{drawingNames.mist}</option>
                <option value="vignette">{drawingNames.vignette}</option>
                <option value="artwork">{drawingNames.artwork}</option>
                {templates.map((t) => (
                  <option key={t.key} value={t.key}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        <fieldset
          disabled={busy || newer || archived}
          className="min-w-0 space-y-3 [&_input]:accent-ember-400"
        >
          {cue.recipe && (
            <EffectAppearance
              cue={cue}
              sources={sources}
              change={change}
              creating={create}
            />
          )}
          <VisualCueFields
            scene={preview}
            sources={sources}
            version={version}
            features={features.features}
            cue={cue}
            change={change}
            finish={() => {}}
            placing={placing}
            place={() => setPlacing(!placing)}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            {colour && (
              <Hue
                color={colour}
                label={
                  (cue.recipe?.layers.length ?? 0) > 1
                    ? "Main colour"
                    : "Colour"
                }
                change={(color) => change(tintEffect(cue, color))}
              />
            )}
            {!current && (
              <Seconds
                inline
                label="Cue duration"
                ms={cue.durationMs}
                min={visualSettings.durationMs.min}
                max={visualSettings.durationMs.max}
                change={(durationMs) => change({ ...cue, durationMs })}
                finish={() => {}}
              />
            )}
          </div>
        </fieldset>
        {library.enabled && !newer && (
          <section className="space-y-2 border-t border-ink-700 pt-3">
            {!archived && (
              <>
                {!file && !create && (
                  <button
                    type="button"
                    aria-expanded={saving}
                    className="flex min-h-8 items-center gap-2 font-medium text-ember-300 hover:underline"
                    onClick={() => setSaving(!saving)}
                  >
                    <BookmarkPlus size={15} /> Save to My effects
                  </button>
                )}
                {(saving || create) && (
                  <>
                    {!create && (
                      <label className="block">
                        Effect name
                        <input
                          ref={saveName}
                          className={field + " mt-1"}
                          disabled={busy}
                          maxLength={160}
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                        />
                      </label>
                    )}
                    <label className="block">
                      Tags
                      <input
                        className={field + " mt-1"}
                        disabled={busy}
                        placeholder="night, forest, fire"
                        value={tags}
                        onChange={(e) => setTags(e.target.value)}
                      />
                    </label>
                    <p className="text-ink-400">
                      Saves appearance and suggested duration
                      {hasArtwork(cue) ? " with this artwork link" : ""}. Scene
                      cues stay independent.
                    </p>
                    <div className="flex flex-wrap items-center gap-1">
                      <Button
                        size="sm"
                        className="min-h-8"
                        disabled={!canSave}
                        onClick={() => void write("new")}
                      >
                        Save as new
                      </Button>
                      {file && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="min-h-8 border border-ink-700"
                          disabled={!canSave || stale}
                          onClick={() => void write("update")}
                        >
                          Update effect
                        </Button>
                      )}
                    </div>
                  </>
                )}
              </>
            )}
            {file && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy || stale || conflict}
                onClick={() => void write("archive")}
              >
                {archived ? (
                  <ArchiveRestore size={14} />
                ) : (
                  <Archive size={14} />
                )}
                {archived ? "Restore effect" : "Archive effect"}
              </Button>
            )}
          </section>
        )}
      </div>
      <footer className="space-y-2 border-t border-ink-800 px-4 py-3">
        <div
          role="status"
          className="max-h-20 min-h-4 overflow-auto text-xs text-amber-200"
        >
          {problem ||
            (features.loading ? "Finding shared details…" : requirement) ||
            (full
              ? "12 cue limit reached. Replace a cue or save this effect."
              : "")}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button variant="ghost" onClick={cancel}>
            Cancel
          </Button>
          <Button
            onClick={() => void commit()}
            disabled={!ready || full || busy}
          >
            {current ? "Apply" : "Add to scene"}
          </Button>
        </div>
      </footer>
    </>
  );
}
