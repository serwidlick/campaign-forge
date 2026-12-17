import { ChevronRight, Copy, Ellipsis, Plus, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/Button";
import { copyAudioGroup, newAudioGroup } from "./audio/groups";
import { maxTracks, type AudioGroup } from "./model";
import { choice, field, icon } from "./scene-style";
import type { TrackProps } from "./TrackInspector";
import { LevelPercent, MixerRange } from "./track-controls";

type Editor = TrackProps["editor"];

export function AudioGroupTools({
  editor: { scene, library, patch },
  activate,
}: {
  editor: Editor;
  activate: (id: string, fresh?: boolean) => void;
}) {
  const groups = scene.audioGroups ?? [];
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
    activate(group.id, true);
  }
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-ink-800 pt-2">
      <Button
        size="sm"
        variant="ghost"
        className="border border-ink-700"
        disabled={full}
        onClick={create}
      >
        <Plus size={14} /> New group
      </Button>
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
    </div>
  );
}

const modes = { playlist: "Playlist", together: "Together", cues: "Cues" };

export function AudioGroupSection({
  editor: { scene, patch, endBurst, track },
  group,
  count,
  receiving,
  fresh,
  children,
}: {
  editor: Editor;
  group: AudioGroup;
  count: number;
  receiving: boolean;
  fresh: boolean;
  children: ReactNode;
}) {
  const [name, setName] = useState<string>();
  // Settings stay out of the way. A group made a moment ago is still being
  // set up, so its settings start open.
  const [configuring, setOptions] = useState(fresh);
  const selected = track?.groupId === group.id ? track.id : undefined;
  const [folded, setFolded] = useState<{ selected?: string }>();
  // A newly selected track (including one moved from the inspector) must be visible.
  if (folded && selected && folded.selected !== selected) setFolded(undefined);
  if (folded?.selected && !selected) setFolded({});
  const collapsed = !!folded;
  const groups = scene.audioGroups ?? [];
  const summary =
    group.mode === "playlist"
      ? ["Playlist", group.repeat && "repeats", group.shuffle && "shuffled"]
          .filter(Boolean)
          .join(" · ")
      : group.mode === "cues"
        ? "Cues · play on trigger" + (group.duckMusic ? " · lower tracks" : "")
        : "Together · loop on show";
  function update(change: Partial<AudioGroup>, key?: string) {
    patch(
      {
        ...(change.mode &&
          change.mode !== "cues" && {
            tracks: scene.tracks?.map((t) =>
              t.groupId === group.id && t.repeatUntilStopped
                ? { ...t, repeatUntilStopped: undefined }
                : t,
            ),
          }),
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
      className="min-w-0 space-y-1 border-t border-ink-800 pt-1.5 data-receiving:rounded-md data-receiving:bg-ember-500/10 data-receiving:outline data-receiving:outline-ember-400"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5">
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
          className="field-sizing-content max-w-[45%] min-w-12 truncate rounded border border-transparent px-1 py-0.5 text-sm font-semibold hover:border-ink-700 focus:border-ember-400"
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
        <span className="mr-auto min-w-0 truncate pl-1 text-ink-300">
          <span className="@max-[34rem]/mixer:hidden">{summary}</span>
        </span>
        <div className="order-last w-full min-w-0 @min-[24rem]/mixer:order-none @min-[24rem]/mixer:w-32">
          <MixerRange
            label={"Group level · " + group.name}
            hideLabel
            compact
            value={group.level ?? 1}
            change={(level) => update({ level }, "level")}
            finish={endBurst}
          />
        </div>
        <button
          type="button"
          className={icon + " size-7"}
          aria-expanded={configuring}
          aria-label={"Group settings · " + group.name}
          title="Group settings"
          onClick={() => setOptions(!configuring)}
        >
          <Ellipsis size={15} />
        </button>
      </div>
      {configuring && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-ink-900 px-2 py-1.5 text-ink-300">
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
              <span>Manual cues can repeat</span>
              {toggle(
                "duckMusic",
                "Lower tracks during cues",
                "Turns down every track with Lower during cues on in Track settings.",
              )}
            </>
          ) : (
            <span>Start on Show · Loop per track</span>
          )}
          <span className="ml-auto flex items-center gap-2">
            Level
            <LevelPercent
              label={"Group level · " + group.name}
              value={group.level ?? 1}
              change={(level) => update({ level }, "level")}
              finish={endBurst}
            />
            <button
              type="button"
              className={choice + " text-red-300"}
              disabled={count > 0 || groups.length < 2}
              title={
                count
                  ? "Move or remove all tracks before deleting this group"
                  : groups.length < 2
                    ? "A mix keeps at least one group"
                    : "Delete empty group"
              }
              aria-label={"Delete group " + group.name}
              onClick={() =>
                patch({ audioGroups: groups.filter((g) => g.id !== group.id) })
              }
            >
              <Trash2 size={14} /> Delete
            </button>
          </span>
        </div>
      )}
      {!collapsed && children}
    </section>
  );
}
