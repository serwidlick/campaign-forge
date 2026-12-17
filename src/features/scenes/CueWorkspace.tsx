import {
  ChevronDown,
  ChevronRight,
  GripVertical,
  Layers,
  Play,
  Plus,
  SlidersHorizontal,
  Square,
  Trash2,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/Button";
import {
  focusListRow,
  useListDrag,
  type ListDrop,
} from "@/components/use-list-drag";
import type { VisualCue, VisualCueGroup } from "@/lib/types";
import type { Scene, Sources } from "./model";
import { choice, icon } from "./scene-style";
import type { useScenes } from "./use-scenes";
import type { useVisualCues } from "./use-visual-cues";
import { cueProblem, maxVisualCues } from "./visual-cues";
import {
  addVisualGroup,
  combineAtmospheres,
  maxCueGroups,
  members,
  moveVisualGroup,
  placeVisualCue,
  stepVisualCue,
  visualGroupProblem,
} from "./visual-groups";
import {
  defaultWeatherStrength,
  isWeather,
  sameVisualCue,
} from "./visual-presets";
import { category, swatchesFor } from "./effects/catalogue";
import { EffectStill } from "./effects/EffectStill";
import type { Selection } from "./effects/EffectDetails";
import { hasArtwork } from "./effects/recipes";
import { CuePreview, type CueTrial } from "./CuePreview";
import { CueShelf, type DropEffect } from "./CueShelf";
import { SceneDialog } from "./SceneDialog";

type Props = {
  editor: ReturnType<typeof useScenes>;
  visual: ReturnType<typeof useVisualCues>;
  sources: Sources;
};
const groupKey = (id: string) => "group/" + id;
const lineBefore =
  " before:absolute before:inset-x-0 before:-top-1 before:h-0.5 before:bg-ember-400";
const lineAfter =
  " after:absolute after:inset-x-0 after:-bottom-1 after:h-0.5 after:bg-ember-400";

// Adjust the current weather in place. Replaying a trial would also restart
// any lightning flashes and reset the other members' independent timers.
function matchesTrial({ scene: start }: CueTrial, scene: Scene) {
  return (
    start === scene ||
    (start.id === scene.id &&
      start.items === scene.items &&
      start.canvas === scene.canvas &&
      start.tracks === scene.tracks &&
      start.visualCueGroups === scene.visualCueGroups &&
      start.visualCues?.length === scene.visualCues?.length &&
      start.visualCues?.every((cue, i) => {
        const current = scene.visualCues?.[i];
        return (
          cue === current ||
          (!!current &&
            isWeather(cue.kind) &&
            sameVisualCue({ ...cue, strength: current.strength }, current))
        );
      }))
  );
}

export function CueWorkspace({ editor, visual, sources }: Props) {
  const { scene, patch, library, artVersion } = editor;
  const groups = scene.visualCueGroups ?? [];
  const cues = scene.visualCues ?? [];
  const [targetId, target] = useState<string>();
  const destination = groups.find((g) => g.id === targetId) ?? groups.at(-1);
  const [folded, fold] = useState<string[]>([]);
  const [message, announce] = useState("");
  const [trial, play] = useState<CueTrial>();
  const [merging, merge] = useState<string>();
  const combine = merging ? combineAtmospheres(scene, merging) : undefined;
  const [recent, pick] = useState<Pick<VisualCue, "id" | "groupId">>();
  const selected = cues.find((c) => c.id === (visual.editing ?? recent?.id));
  const [invalidName, setInvalidName] = useState<{
    id: string;
    name: string;
  }>();
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const source = useRef<HTMLDivElement>(null);
  const drop = useRef<DropEffect | undefined>(undefined);
  const focus = useRef<{ key: string; rename?: boolean } | undefined>(
    undefined,
  );
  const blocked = editor.pending || editor.loading || editor.invalid;
  if (
    trial &&
    (!matchesTrial(trial, scene) ||
      trial.artVersion !== artVersion ||
      visual.editing ||
      visual.gallery)
  )
    play(undefined);
  useLayoutEffect(() => {
    if (!focus.current) return;
    const { key, rename } = focus.current;
    focus.current = undefined;
    const row = list.current?.querySelector<HTMLElement>(
      '[data-sort-row="' + CSS.escape(key) + '"]',
    );
    if (!row) return;
    focusListRow(row);
    if (rename) row.querySelector("input")?.select();
  }, [scene]);
  useLayoutEffect(() => {
    if (!panel.current) return;
    panel.current.scrollTop = 0;
    if (visual.editing) panel.current.scrollIntoView({ block: "nearest" });
  }, [visual.editing]);
  function showTools() {
    requestAnimationFrame(() => {
      panel.current?.scrollTo({ top: 0 });
      panel.current?.scrollIntoView({ block: "nearest" });
    });
  }
  function reveal(id?: string) {
    if (id) {
      target(id);
      fold((ids) => ids.filter((g) => g !== id));
    }
  }
  // The library, Duplicate and Combine can all open the inspector without
  // a row click. Keep that cue available after Done and reveal group moves.
  if (
    visual.editing &&
    selected &&
    (recent?.id !== selected.id || recent.groupId !== selected.groupId)
  ) {
    pick(selected);
    reveal(selected.groupId);
  }
  function newGroup() {
    const update = addVisualGroup(scene);
    if (!update) return;
    const next = update.visualCueGroups.at(-1)!;
    patch(update);
    visual.close();
    reveal(next.id);
    focus.current = { key: groupKey(next.id), rename: true };
  }
  function moveGroup(id: string, to: number) {
    const update = moveVisualGroup(scene, id, to);
    if (!update) return;
    patch(update);
    focus.current = { key: groupKey(id) };
    announce(
      update.visualCueGroups[to]!.name + " moved to position " + (to + 1),
    );
  }
  function commit(id: string, update: ReturnType<typeof placeVisualCue>) {
    const moved = update?.visualCues.find((c) => c.id === id);
    if (!update || !moved) return;
    patch(update);
    reveal(moved.groupId);
    pick(moved);
    const rows = update.visualCues.filter((c) => c.groupId === moved.groupId);
    const group = groups.find((g) => g.id === moved.groupId);
    announce(
      [moved.name, group?.name, rows.indexOf(moved) + 1 + " of " + rows.length]
        .filter(Boolean)
        .join(", "),
    );
    focus.current = { key: id };
  }
  function insert(selection: Selection, to: ListDrop) {
    const cue = selection.initial;
    // Collect required player text, artwork approvals and map links before
    // a drop changes the draft. Cancelling leaves the original rows intact.
    if (cueProblem(cue, scene, sources) || hasArtwork(cue)) {
      reveal(to.groupId);
      visual.add(to, false, selection);
      return;
    }
    commit(cue.id, placeVisualCue(scene, cue, to));
  }
  const { drag, preview } = useListDrag(
    list,
    scene,
    blocked,
    (id, to, external) => {
      if (!external && id.startsWith("group/")) {
        moveGroup(
          id.slice(6),
          groups.findIndex((g) => g.id === to.groupId),
        );
        return;
      }
      // Dropping on a group header appends even when the group is folded.
      const slot = to.anchorId?.startsWith("group/")
        ? { groupId: to.groupId }
        : to;
      if (external) drop.current?.(id, slot);
      else commit(id, placeVisualCue(scene, id, slot));
    },
    source,
  );
  const movingGroup = !!drag?.id.startsWith("group/");
  function keyDown(e: KeyboardEvent, cue?: VisualCue, group?: VisualCueGroup) {
    if (blocked || drag || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
      return;
    const index = groups.findIndex((g) => g.id === group?.id);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      if (cue) commit(cue.id, stepVisualCue(scene, cue, step));
      else if (group) moveGroup(group.id, index + step);
    } else if (cue && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
      e.preventDefault();
      const other = groups[index + (e.key === "ArrowRight" ? 1 : -1)];
      if (other)
        commit(cue.id, placeVisualCue(scene, cue.id, { groupId: other.id }));
    }
  }
  function grip(entry: VisualCue | VisualCueGroup, group?: VisualCueGroup) {
    const cue = "kind" in entry ? entry : undefined;
    return (
      <button
        data-sort-handle
        className={
          icon +
          " !px-1 touch-none cursor-grab active:cursor-grabbing pointer-coarse:min-h-11 pointer-coarse:min-w-9"
        }
        aria-label={"Move " + (cue ? "cue " : "group ") + entry.name}
        aria-keyshortcuts={
          cue ? "ArrowUp ArrowDown ArrowLeft ArrowRight" : "ArrowUp ArrowDown"
        }
        title={
          cue
            ? "Drag to move · ↑ ↓ reorder · ← → change group"
            : "Drag to move group · ↑ ↓ reorder"
        }
        onKeyDown={(e) => keyDown(e, cue, group)}
        disabled={blocked}
      >
        <GripVertical size={16} />
      </button>
    );
  }
  function toggle(id: string, name: string, items: VisualCue[]) {
    if (trial?.id === id) {
      play(undefined);
      return;
    }
    visual.close();
    play({ scene, artVersion, id, name, cues: items });
    showTools();
  }
  function cueRow(c: VisualCue, group?: VisualCueGroup) {
    const active = trial?.id === c.id;
    const problem = cueProblem(c, scene, sources);
    const edge =
      !movingGroup && drag?.target?.anchorId === c.id && drag.id !== c.id
        ? drag.target.edge
        : undefined;
    const strength = c.strength ?? defaultWeatherStrength;
    return (
      <div
        key={c.id}
        data-sort-row={c.id}
        className={
          "relative flex min-w-0 items-center gap-1 rounded-lg border bg-ink-900 p-1 pr-2 " +
          (visual.editing === c.id ? "border-ember-400" : "border-ink-700") +
          (drag?.id === c.id ? " opacity-30" : "") +
          (edge === "before" ? lineBefore : edge === "after" ? lineAfter : "")
        }
      >
        {grip(c, group)}
        <button
          data-sort-mouse
          className="flex min-w-0 flex-1 cursor-grab select-none items-center gap-2 rounded-md py-1 text-left hover:bg-ink-800"
          title={problem ?? c.name}
          onClick={() => {
            visual.open(c.id);
            showTools();
          }}
        >
          <span className="relative hidden h-9 w-14 shrink-0 overflow-hidden rounded @[20rem]/cuelist:block">
            <EffectStill
              kind={c.kind}
              color={c.color}
              swatches={swatchesFor(c)}
            />
          </span>
          <span className="min-w-0">
            <strong className="block truncate text-[13px] font-semibold">
              {c.name || "Unnamed cue"}
            </strong>
            <span
              className={
                "block truncate text-[11px] " +
                (problem ? "text-amber-300" : "text-ink-300")
              }
            >
              {problem
                ? "Check settings"
                : c.recipe
                  ? c.recipe.layers.length +
                    " layer" +
                    (c.recipe.layers.length === 1 ? "" : "s")
                  : category(c.kind)}
            </span>
          </span>
        </button>
        {isWeather(c.kind) && (
          <label className="hidden items-center gap-1 tabular-nums text-ink-300 @[28rem]/cuelist:flex">
            <input
              className="w-20 accent-ember-400"
              type="range"
              min={1}
              max={100}
              value={strength}
              aria-label={c.name + " strength"}
              onBlur={editor.endBurst}
              onPointerUp={editor.endBurst}
              onChange={(e) =>
                patch(
                  {
                    visualCues: cues.map((x) =>
                      x === c ? { ...c, strength: e.target.valueAsNumber } : x,
                    ),
                  },
                  "visual-" + c.id + "-strength",
                )
              }
            />
            <span className="w-9 text-right">{strength}%</span>
          </label>
        )}
        <span className="min-w-10 text-right tabular-nums text-ink-300">
          {c.durationMs / 1000} s
        </span>
        <button
          className={
            icon +
            " ml-1 size-8 rounded-full border border-ink-700 pointer-coarse:size-10"
          }
          disabled={!!problem}
          aria-pressed={active}
          aria-label={(active ? "Stop " : "Try ") + c.name}
          title={problem ?? "Try privately without sound"}
          onClick={() => {
            pick(c);
            toggle(c.id, c.name, [c]);
          }}
        >
          {active ? <Square size={13} /> : <Play size={13} />}
        </button>
        <button
          className={icon + " hover:text-red-300 pointer-coarse:min-h-10"}
          aria-label={"Remove " + c.name}
          title="Remove cue"
          onClick={() => patch({ visualCues: cues.filter((x) => x !== c) })}
        >
          <Trash2 size={14} />
        </button>
      </div>
    );
  }
  function section(group?: VisualCueGroup) {
    const id = group?.id;
    const rows = members(scene, id);
    const collapsed = !!id && folded.includes(id);
    const active = !!id && trial?.id === id;
    const together = group?.mode === "together";
    const conflict = together ? visualGroupProblem(rows) : undefined;
    const problem =
      conflict ||
      (together &&
        rows.map((c) => cueProblem(c, scene, sources)).find(Boolean));
    const atmospheres =
      conflict && rows.filter((c) => c.kind === "atmosphere").length > 1;
    const over = drag?.target && drag.target.groupId === id;
    const from = groups.findIndex((g) => groupKey(g.id) === drag?.id);
    const to = group ? groups.indexOf(group) : -1;
    const groupLine =
      movingGroup && over && to !== from
        ? from < to
          ? lineAfter
          : lineBefore
        : "";
    const invalid = invalidName && invalidName.id === id;
    function update(change: Partial<VisualCueGroup>, burst?: string) {
      patch(
        {
          visualCueGroups: groups.map((g) =>
            g === group ? { ...g, ...change } : g,
          ),
        },
        burst,
      );
    }
    return (
      <section
        key={id ?? "single"}
        aria-label={group?.name ?? "Single cues"}
        data-sort-group={id}
        className={
          "relative space-y-1.5 border-t border-ink-800 py-2" +
          groupLine +
          (movingGroup && from === to ? " opacity-40" : "") +
          (over && !movingGroup
            ? " rounded-md bg-ember-500/10 ring-1 ring-ember-400"
            : "")
        }
      >
        {group && (
          <div
            data-sort-row={groupKey(group.id)}
            className="flex flex-wrap items-center gap-1"
          >
            <div className="flex min-w-32 flex-1 items-center">
              {grip(group, group)}
              <button
                className={icon}
                aria-label={(collapsed ? "Expand " : "Collapse ") + group.name}
                aria-expanded={!collapsed}
                onClick={() =>
                  fold(
                    collapsed
                      ? folded.filter((x) => x !== id)
                      : [...folded, group.id],
                  )
                }
              >
                {collapsed ? (
                  <ChevronRight size={15} />
                ) : (
                  <ChevronDown size={15} />
                )}
              </button>
              <input
                value={invalid ? invalidName.name : group.name}
                maxLength={160}
                aria-label="Cue group name"
                aria-invalid={!!invalid}
                className="min-w-0 flex-1 rounded border border-transparent px-1 py-1.5 text-sm font-semibold hover:border-ink-700 focus:border-ember-400 aria-invalid:border-amber-300"
                placeholder="Group name"
                onChange={(e) => {
                  const name = e.target.value;
                  const key = name.trim().toLowerCase();
                  // Keep invalid input out of the draft and its undo history.
                  if (
                    !key ||
                    /\p{Cc}/u.test(name) ||
                    groups.some(
                      (g) => g !== group && g.name.trim().toLowerCase() === key,
                    )
                  ) {
                    setInvalidName({ id: group.id, name });
                  } else {
                    setInvalidName(undefined);
                    update({ name }, "cue-group-" + id);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || (invalid && e.key === "Escape"))
                    e.currentTarget.blur();
                }}
                onBlur={() => {
                  setInvalidName(undefined);
                  editor.endBurst();
                }}
              />
              <span className="text-ink-400">{rows.length}</span>
            </div>
            <div className="ml-auto flex items-center gap-1.5">
              <select
                className={
                  "min-h-8 rounded-md border bg-ink-950 px-1.5 " +
                  (together
                    ? "border-ember-500/60 text-ember-300"
                    : "border-ink-700")
                }
                aria-label={group.name + " playback"}
                value={group.mode}
                onChange={(e) =>
                  update({
                    mode:
                      e.target.value === "together" ? "together" : "individual",
                  })
                }
              >
                <option value="individual">Individual</option>
                <option value="together">Together</option>
              </select>
              {together && rows.length > 0 && (
                <button
                  className={choice + " min-h-8 w-20 border border-ink-700"}
                  disabled={!!problem}
                  aria-label={(active ? "Stop " : "Try all in ") + group.name}
                  onClick={() => toggle(group.id, group.name, rows)}
                >
                  {active ? (
                    <>
                      <Square size={13} /> Stop
                    </>
                  ) : (
                    <>
                      <Play size={13} /> Try all
                    </>
                  )}
                </button>
              )}
              {!rows.length && (
                <button
                  className={icon}
                  aria-label={"Delete empty group " + group.name}
                  onClick={() =>
                    patch({
                      visualCueGroups: groups.filter((x) => x !== group),
                    })
                  }
                >
                  <Trash2 size={15} />
                </button>
              )}
            </div>
          </div>
        )}
        {group && invalid && (
          <p role="alert" className="text-amber-300">
            Enter a unique group name or leave the field to keep the last valid
            name.
          </p>
        )}
        {!collapsed && (
          <div data-sort-rows className="space-y-1.5">
            {rows.map((c) => cueRow(c, group))}
            {!rows.length && (
              <button
                className="w-full rounded-lg border border-dashed border-ink-600 px-3 py-5 text-ink-300 hover:bg-ink-800"
                onClick={() => {
                  visual.close();
                  reveal(id);
                  showTools();
                }}
              >
                Drop cues here or add effects
              </button>
            )}
          </div>
        )}
        {problem && (
          <div className="space-y-1 px-1 text-amber-300">
            <p>{problem}</p>
            {atmospheres && (
              <button
                className={choice + " border border-ink-700"}
                onClick={() => merge(id)}
              >
                <Layers size={14} />
                Combine as layers
              </button>
            )}
          </div>
        )}
      </section>
    );
  }
  return (
    <div className="@container/mixer flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto text-xs @min-[56rem]/scenes:flex-row @min-[56rem]/scenes:overflow-hidden">
      <div className="@container/cuelist min-w-0 shrink-0 px-3 pb-2 @min-[56rem]/scenes:min-h-0 @min-[56rem]/scenes:flex-1 @min-[56rem]/scenes:overflow-y-auto @min-[70rem]/scenes:px-5">
        <div
          data-sort-sticky
          className="sticky top-0 z-10 flex flex-wrap items-center gap-2 bg-ink-950 py-3"
        >
          <h2 className="text-sm font-semibold">Visual cues</h2>
          <span className="tabular-nums text-ink-300">
            {cues.length} / {maxVisualCues}
          </span>
          <button
            className={choice + " ml-auto @min-[56rem]/scenes:hidden"}
            onClick={() => {
              visual.close();
              showTools();
            }}
          >
            <Plus size={14} />
            Add effects
          </button>
          <Button
            className="@min-[56rem]/scenes:ml-auto"
            size="sm"
            disabled={groups.length >= maxCueGroups}
            onClick={newGroup}
          >
            <Plus size={15} /> New group
          </Button>
        </div>
        <div ref={list}>{groups.length ? groups.map(section) : section()}</div>
        <div role="status" className="sr-only">
          {message}
        </div>
      </div>
      <aside
        ref={panel}
        aria-label="Cue tools"
        className="min-w-0 shrink-0 space-y-3 border-ink-800 bg-ink-900 @min-[56rem]/scenes:min-h-0 @min-[56rem]/scenes:w-[40%] @min-[56rem]/scenes:max-w-[27rem] @min-[56rem]/scenes:overflow-y-auto @min-[56rem]/scenes:border-l"
      >
        <CuePreview
          scene={scene}
          artVersion={artVersion}
          trial={trial}
          stop={() => play(undefined)}
        >
          {visual.canvas}
        </CuePreview>
        <div className="mx-3 flex items-center rounded-lg border border-ink-700 bg-ink-950 p-1">
          <button
            className={choice + " min-h-8 flex-1"}
            aria-pressed={!visual.editing}
            onClick={visual.close}
          >
            <Plus size={14} />
            Add effects
          </button>
          <button
            className={choice + " min-h-8 flex-1"}
            aria-pressed={!!visual.editing}
            disabled={!selected}
            onClick={() => {
              if (selected) visual.open(selected.id);
            }}
          >
            <SlidersHorizontal size={14} /> Cue settings
          </button>
        </div>
        <div ref={source}>
          {visual.editing ? (
            visual.inspector
          ) : (
            <CueShelf
              enabled={
                !!library.effectLibrary &&
                !editor.conflict &&
                !editor.offline &&
                !blocked
              }
              scene={scene}
              version={visual.version}
              groupId={destination?.id}
              target={target}
              browse={(groupId, create) => {
                reveal(groupId);
                visual.add({ groupId }, create);
              }}
              insert={insert}
              drop={drop}
            />
          )}
        </div>
      </aside>
      {combine && (
        <SceneDialog title="Combine as layers" close={() => merge(undefined)}>
          {combine.patch ? (
            <>
              <p>
                Make one atmosphere with{" "}
                {combine.combined.recipe?.layers.length} layers, a shared{" "}
                {combine.combined.durationMs / 1000} s timer and the first cue’s
                strength. The originals and their sound links move to{" "}
                {combine.destination.name}.
              </p>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => merge(undefined)}>
                  Cancel
                </Button>
                <Button
                  onClick={() => {
                    patch(combine.patch);
                    visual.open(combine.combined.id);
                    merge(undefined);
                  }}
                >
                  Combine
                </Button>
              </div>
            </>
          ) : (
            <p>{combine.problem}</p>
          )}
        </SceneDialog>
      )}
      {createPortal(
        <div
          ref={preview}
          aria-hidden
          hidden
          data-drag-preview
          className="pointer-events-none fixed left-0 top-0 z-[100] text-xs text-ink-100"
        >
          <div className="rounded-md bg-ink-950 shadow-xl ring-1 ring-ember-400" />
        </div>,
        document.body,
      )}
    </div>
  );
}
