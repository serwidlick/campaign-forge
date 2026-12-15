import { ChevronRight, Copy, Layers, Plus, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/Button";
import {
  copyAudioGroup,
  enableAudioGroups,
  newAudioGroup,
} from "./audio/groups";
import { maxTracks, type AudioGroup } from "./model";
import { choice, field, icon } from "./scene-style";
import type { TrackProps } from "./TrackInspector";
import { MixerRange } from "./track-controls";

type Editor = TrackProps["editor"];

export function AudioGroupTools({
  editor: { scene, library, patch },
  activate,
}: {
  editor: Editor;
  activate: (id: string) => void;
}) {
  const groups = scene.audioGroups ?? [];
  if (!groups.length) {
    const manualLoops = scene.tracks?.some(
      (t) => !t.video && t.manual && t.loop,
    );
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button
          size="sm"
          variant="ghost"
          className="border border-ink-700"
          onClick={() => patch(enableAudioGroups(scene))}
        >
          <Layers size={14} className="text-ember-300" /> Use audio groups
        </Button>
        <span className="min-w-0 flex-[1_1_12rem] text-ink-300">
          {manualLoops
            ? "Manual loops become one-shot cues. Move them to Together to loop on Show."
            : "Run playlists, loops and one-shot cues together."}
        </span>
      </div>
    );
  }
  const sources = library.scenes.filter(
    (s) => s.id !== scene.id && s.audioGroups?.length,
  );
  const full = groups.length >= maxTracks;
  const remaining = maxTracks - (scene.tracks?.length ?? 0);
  function create() {
    let n = groups.length + 1;
    while (groups.some((g) => g.name === "Group " + n)) n++;
    const group = newAudioGroup("together", "Group " + n);
    patch({ audioGroups: [...groups, group] });
    activate(group.id);
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="mr-auto font-semibold">Audio groups · {groups.length}</h3>
      {sources.length > 0 && (
        <label className="relative flex min-w-0 max-w-40 items-center">
          <Copy
            size={13}
            className="pointer-events-none absolute left-2 text-ink-300"
          />
          <select
            className={field + " py-1! pl-7! text-xs!"}
            aria-label="Copy group from another scene"
            disabled={full}
            value=""
            onChange={(e) => {
              const [sourceId, groupId] = e.target.value.split("/");
              const source = sources.find((s) => s.id === sourceId);
              if (!source || !groupId) return;
              const copied = copyAudioGroup(scene, source, groupId);
              const group = copied.audioGroups?.at(-1);
              if (!group) return;
              patch(copied);
              activate(group.id);
            }}
          >
            <option value="" disabled>
              Copy group
            </option>
            {sources.map((source) => (
              <optgroup key={source.id} label={source.name}>
                {source.audioGroups?.map((g) => {
                  const size =
                    source.tracks?.filter((t) => t.groupId === g.id).length ??
                    0;
                  return (
                    <option
                      key={g.id}
                      value={source.id + "/" + g.id}
                      disabled={size > remaining}
                    >
                      {g.name} · {size} {size === 1 ? "track" : "tracks"}
                      {size > remaining ? " · over limit" : ""}
                    </option>
                  );
                })}
              </optgroup>
            ))}
          </select>
        </label>
      )}
      <Button
        size="sm"
        variant="ghost"
        className="border border-ink-700"
        disabled={full}
        onClick={create}
      >
        <Plus size={14} /> New group
      </Button>
    </div>
  );
}

const modes = { playlist: "Playlist", together: "Together", cues: "Cues" };

export function AudioGroupSection({
  editor: { scene, patch, endBurst, track },
  group,
  count,
  active,
  receiving,
  choose,
  children,
}: {
  editor: Editor;
  group: AudioGroup;
  count: number;
  active: boolean;
  receiving: boolean;
  choose: () => void;
  children: ReactNode;
}) {
  const [name, setName] = useState<string>();
  const selected = track?.groupId === group.id ? track.id : undefined;
  const [folded, setFolded] = useState<{ selected?: string }>();
  // A newly selected track (including one moved from the inspector) must be visible.
  if (folded && selected && folded.selected !== selected) setFolded(undefined);
  if (folded?.selected && !selected) setFolded({});
  const collapsed = !!folded;
  const groups = scene.audioGroups ?? [];
  function update(change: Partial<AudioGroup>, key?: string) {
    patch(
      {
        audioGroups: groups.map((g) =>
          g.id === group.id ? { ...g, ...change } : g,
        ),
      },
      key && group.id + key,
    );
  }
  function toggle(
    key: "repeat" | "shuffle" | "duckMusic" | "continueOnShow",
    label: string,
    title?: string,
  ) {
    return (
      <label className="flex items-center gap-1.5" title={title}>
        <input
          type="checkbox"
          checked={!!group[key]}
          className="accent-ember-400"
          onChange={(e) => {
            const checked = e.target.checked;
            update(
              key === "shuffle" && checked
                ? { shuffle: true, continueOnShow: false }
                : { [key]: checked },
            );
          }}
        />
        {label}
      </label>
    );
  }
  return (
    <section
      aria-label={group.name + " group"}
      data-sort-group={group.id}
      data-receiving={receiving || undefined}
      data-group-target={active || undefined}
      className="min-w-0 space-y-2 border-t border-ink-800 pt-2 data-receiving:rounded-md data-receiving:bg-ember-500/10 data-receiving:outline data-receiving:outline-ember-400"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <button
          type="button"
          className={icon}
          aria-expanded={!collapsed}
          aria-label={(collapsed ? "Expand " : "Collapse ") + group.name}
          onClick={() => setFolded(collapsed ? undefined : { selected })}
        >
          <ChevronRight size={15} className={collapsed ? "" : "rotate-90"} />
        </button>
        <input
          type="text"
          maxLength={160}
          className="min-w-0 flex-[1_1_6rem] truncate rounded border border-transparent px-1 py-1 text-sm font-semibold hover:border-ink-700 focus:border-ember-400"
          aria-label="Group name"
          title={group.name}
          value={name ?? group.name}
          onFocus={(e) => e.target.select()}
          onChange={(e) => {
            const value = e.target.value;
            setName(value);
            if (value.trim()) update({ name: value }, "name");
          }}
          onBlur={() => {
            setName(undefined);
            endBurst();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
        />
        <span className="mr-1 text-ink-300 tabular-nums">
          {count} {count === 1 ? "track" : "tracks"}
        </span>
        <select
          aria-label="Group playback"
          className={field + " w-auto! py-1! text-xs!"}
          value={group.mode}
          onChange={(e) => {
            setFolded(undefined);
            update({ mode: e.target.value as AudioGroup["mode"] });
          }}
        >
          {Object.entries(modes).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={choice}
          aria-pressed={active}
          aria-label={"Add tracks to " + group.name}
          onClick={() => {
            setFolded(undefined);
            choose();
          }}
        >
          <Plus size={13} />
          {active ? "Adding here" : "Add here"}
        </button>
      </div>
      {!collapsed && (
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <div className="mr-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-ink-300">
              {group.mode === "playlist" ? (
                <>
                  {toggle("repeat", "Repeat playlist")}
                  {toggle("shuffle", "Shuffle")}
                  {!group.shuffle &&
                    toggle(
                      "continueOnShow",
                      "Continue on Show",
                      "Keep the position when the next scene uses the same recordings, order, delays and repeat setting.",
                    )}
                </>
              ) : group.mode === "cues" ? (
                <>
                  <span>Play once on trigger</span>
                  {toggle("duckMusic", "Lower music during cues")}
                </>
              ) : (
                <span>Start on Show · Loop per track</span>
              )}
            </div>
            <div className="min-w-0 max-w-56 flex-[1_1_9rem]">
              <MixerRange
                label={"Group level · " + group.name}
                hideLabel
                value={group.level ?? 1}
                change={(level) => update({ level }, "level")}
                finish={endBurst}
              />
            </div>
            <button
              type="button"
              className={icon + " text-red-300"}
              disabled={count > 0}
              title={
                count
                  ? "Move or remove all tracks before deleting this group"
                  : "Delete empty group"
              }
              aria-label={"Delete group " + group.name}
              onClick={() =>
                patch({ audioGroups: groups.filter((g) => g.id !== group.id) })
              }
            >
              <Trash2 size={14} />
            </button>
          </div>
          {children}
        </>
      )}
    </section>
  );
}
