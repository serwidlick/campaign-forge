import {
  ChevronDown,
  ChevronRight,
  Copy,
  GripVertical,
  Play,
  Plus,
  SlidersHorizontal,
  Square,
  Trash2,
  X,
} from "lucide-react";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/Button";
import {
  focusListRow,
  useListDrag,
  type ListDrop,
} from "@/components/use-list-drag";
import type { VisualCue, VisualCueGroup } from "@/lib/types";
import type { Scene, Sources } from "./model";
import { choice, field, icon } from "./scene-style";
import type { useScenes } from "./use-scenes";
import type { useVisualCues } from "./use-visual-cues";
import { cueProblem, maxVisualCues } from "./visual-cues";
import {
  addVisualGroup,
  copyVisualGroup,
  maxCueGroups,
  members,
  moveVisualGroup,
  placeVisualCue,
  stepVisualCue,
} from "./visual-groups";
import { defaultWeatherStrength, isWeather } from "./visual-presets";
import { category, swatchesFor } from "./effects/catalogue";
import { EffectStill } from "./effects/EffectStill";
import type { Selection } from "./effects/EffectDetails";
import { hasArtwork } from "./effects/recipes";
import { CuePreview } from "./CuePreview";
import { usePreviewTrials } from "./use-visual-trial";
import { CueShelf, type DropEffect } from "./CueShelf";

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

export function CueWorkspace({ editor, visual, sources }: Props) {
  const { scene, patch, library, artVersion } = editor;
  const groups = scene.visualCueGroups ?? [];
  const cues = scene.visualCues ?? [];
  const [targetId, target] = useState<string>();
  const destination = groups.find((g) => g.id === targetId) ?? groups.at(-1);
  const [folded, fold] = useState<string[]>([]);
  const [message, announce] = useState("");
  const [links, warn] = useState<{ groupId: string; names: string[] }>();
  const remaining = maxVisualCues - cues.length;
  const reusable = useMemo(
    () =>
      library.scenes.flatMap((source) => {
        const options = (source.visualCueGroups ?? []).flatMap((group) => {
          const size = members(source, group.id).length;
          return size > 0 && size <= remaining ? [{ group, size }] : [];
        });
        return options.length ? [{ source, options }] : [];
      }),
    [library.scenes, remaining],
  );
  const trial = usePreviewTrials(
    scene,
    !!visual.editing || !!visual.gallery,
    artVersion,
  );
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
  // The library and Duplicate can open the inspector without
  // a row click. Keep that cue available after Done and reveal group moves.
  if (
    visual.editing &&
    selected &&
    (recent?.id !== selected.id || recent.groupId !== selected.groupId)
  ) {
    pick(selected);
    reveal(selected.groupId);
  }
  function newGroup(source?: Scene, id?: string) {
    const copy = source && id ? copyVisualGroup(scene, source, id) : undefined;
    const update = source ? copy?.update : addVisualGroup(scene);
    if (!update) return;
    const next = update.visualCueGroups.at(-1)!;
    patch(update);
    visual.close();
    reveal(next.id);
    focus.current = { key: groupKey(next.id), rename: !copy };
    if (copy) {
      announce("Copied " + next.name);
      if (copy.reassign.length)
        warn({ groupId: next.id, names: copy.reassign });
    }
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
  function toggle(item: VisualCue | VisualCueGroup) {
    const stopping =
      "mode" in item ? trial.playingGroup(item) : trial.playing(item);
    visual.close();
    if ("mode" in item) trial.toggleGroup(item);
    else trial.toggle(item);
    if (!stopping) showTools();
  }
  function cueRow(c: VisualCue, group?: VisualCueGroup) {
    const active = trial.playing(c);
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
          "relative flex min-w-0 flex-wrap items-center gap-1 rounded-lg border bg-ink-900 p-1 pr-2 @[28rem]/cuelist:flex-nowrap " +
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
              {problem ? "Check settings" : category(c.kind)}
            </span>
          </span>
        </button>
        {isWeather(c.kind) && (
          <label className="order-last flex w-full items-center gap-3 pl-2 text-ink-300 @[28rem]/cuelist:order-none @[28rem]/cuelist:w-30 @[28rem]/cuelist:shrink-0 @[28rem]/cuelist:flex-col @[28rem]/cuelist:gap-1 @[28rem]/cuelist:pl-0">
            <span className="flex w-24 shrink-0 justify-between tabular-nums @[28rem]/cuelist:w-full">
              <span>Strength</span>
              <span>{strength}%</span>
            </span>
            <input
              className="h-8 min-w-0 flex-1 accent-ember-400 @[28rem]/cuelist:h-auto @[28rem]/cuelist:w-full @[28rem]/cuelist:flex-none"
              type="range"
              min={1}
              max={100}
              value={strength}
              aria-label={c.name + " strength"}
              aria-valuetext={strength + "%"}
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
          disabled={!active && !!problem}
          aria-pressed={active}
          aria-label={(active ? "Stop " : "Try ") + c.name}
          title={problem ?? "Try privately without sound"}
          onClick={() => {
            pick(c);
            toggle(c);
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
    const active = !!group && trial.playingGroup(group);
    const playing =
      collapsed && group
        ? trial.active.filter((entry) => entry.cue.groupId === group.id)
        : [];
    const togetherCount = playing.filter(
      (entry) => entry.groupId === id,
    ).length;
    const together = group?.mode === "together";
    const problem =
      together && rows.map((c) => cueProblem(c, scene, sources)).find(Boolean);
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
                  disabled={!active && !!problem}
                  aria-label={(active ? "Stop " : "Try all in ") + group.name}
                  onClick={() => toggle(group)}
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
        {playing.length > 0 && (
          <p className="px-1 text-ember-300">
            {[
              togetherCount ? togetherCount + " together" : "",
              playing.length > togetherCount
                ? playing.length - togetherCount + " solo"
                : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        )}
        {group && invalid && (
          <p role="alert" className="text-amber-300">
            Enter a unique group name or leave the field to keep the last valid
            name.
          </p>
        )}
        {group && links?.groupId === group.id && (
          <div
            role="status"
            className="flex items-center gap-2 px-1 text-amber-300"
          >
            <span>
              Copied without {links.names.join(", ")}. Reassign in Cue settings.
            </span>
            <button
              className={icon}
              aria-label="Dismiss reminder"
              onClick={() => warn(undefined)}
            >
              <X size={14} />
            </button>
          </div>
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
        {problem && <p className="px-1 text-amber-300">{problem}</p>}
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
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
            {groups.length < maxCueGroups && reusable.length > 0 && (
              <label className="relative flex w-32 items-center">
                <Copy
                  size={13}
                  className="pointer-events-none absolute left-2 text-ink-300"
                />
                <select
                  className={field + " py-1! pl-7! text-xs!"}
                  aria-label="Reuse group"
                  title="Copy a group from a saved scene"
                  disabled={blocked}
                  value=""
                  onChange={(e) => {
                    const [sourceId, id] = e.target.value.split("/");
                    const source = library.scenes.find(
                      (entry) => entry.id === sourceId,
                    );
                    if (source && id) newGroup(source, id);
                  }}
                >
                  <option value="" disabled>
                    Reuse group
                  </option>
                  {reusable.map(({ source, options }) => (
                    <optgroup key={source.id} label={source.name}>
                      {options.map(({ group, size }) => (
                        <option
                          key={group.id}
                          value={source.id + "/" + group.id}
                        >
                          {group.name} · {size} {size === 1 ? "cue" : "cues"}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
            )}
            <Button
              size="sm"
              disabled={blocked || groups.length >= maxCueGroups}
              onClick={() => newGroup()}
            >
              <Plus size={15} /> New group
            </Button>
          </div>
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
        <CuePreview artVersion={artVersion} trial={trial}>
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
                !visual.gallery &&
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
