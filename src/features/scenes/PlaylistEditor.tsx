import { useRef, useState } from "react";
import { ArrowUp, ArrowDown, GripVertical, Plus, Trash2 } from "lucide-react";
import { errorMessage } from "@/lib/tauri";
import { Button } from "@/components/Button";
import { DragPreview, DropLine } from "@/components/DragPreview";
import { dropIndex, useListDrag } from "@/components/use-list-drag";
import { useCampaignStore } from "@/stores/campaign-store";
import { SceneDialog } from "./SceneDialog";
import { field, icon, title } from "./scene-style";
import type { useScenes } from "./use-scenes";
import { cue, record, type Cue, type RecordOf } from "./records";
import { hasMissingBeatIds, moveCue, stableBeats } from "./cue-list";

export function PlaylistEditor({
  editor,
  playlist: latest,
  close,
  done,
}: {
  editor: ReturnType<typeof useScenes>;
  playlist?: RecordOf<"playlist">;
  close: () => void;
  done: (id: string) => void;
}) {
  const elements = useCampaignStore((s) => s.elements);
  const sessions = elements.filter((e) => e.type === "session");
  const {
    library: { scenes },
    error,
    pending,
  } = editor;
  // Never substitute a concurrent save's revision into an older form.
  const [playlist] = useState(latest);
  const [original] = useState(
    () => playlist?.data.cues ?? scenes.map((s) => cue(s.id)),
  );
  const [name, setName] = useState(playlist?.name ?? "");
  const [cues, setCues] = useState<Cue[]>(original);
  const conflict =
    !!playlist &&
    (playlist.id !== latest?.id || playlist.revision !== latest.revision);
  const saveBeatIds = useCampaignStore((s) => s.saveBeatIds);
  const [source, setSource] = useState(scenes[0]?.id ?? "");
  const [editing, setEditing] = useState(cues[0]?.id);
  const [confirm, setConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const rows = useRef<HTMLOListElement>(null);
  const { drag, preview } = useListDrag(
    rows,
    cues,
    pending || saving || cues.length < 2,
    (id, target) =>
      setCues(
        moveCue(
          cues,
          id,
          dropIndex(
            cues.map((c) => c.id),
            id,
            target,
          ),
        ),
      ),
  );
  const selected = cues.find((c) => c.id === editing);
  const session = sessions.find((e) => e.id === selected?.sessionId);
  const beats = stableBeats(session);
  const dirty = name !== (playlist?.name ?? "") || cues !== original;
  async function assignBeatIds() {
    if (!session || saving || editor.offline) return;
    setSaving(true);
    editor.setError("");
    try {
      await saveBeatIds(session);
    } catch (err) {
      editor.setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }
  function change(patch: Partial<Cue>) {
    setCues(cues.map((c) => (c === selected ? { ...c, ...patch } : c)));
  }
  async function save(archive = false) {
    if (saving || !name.trim() || (archive && conflict)) return;
    setSaving(true);
    const next =
      playlist && !conflict
        ? {
            ...playlist,
            name: name.trim(),
            data: { ...playlist.data, cues },
            archived: archive,
          }
        : record(name, { kind: "playlist", cues });
    const saved = await editor.saveRecord(next);
    setSaving(false);
    if (saved) done(archive ? "" : saved.id);
  }
  const exit = () => {
    if (saving) return;
    if (dirty) setConfirm(true);
    else close();
  };
  return (
    <SceneDialog
      title={playlist ? "Edit playlist" : "New playlist"}
      close={exit}
      wide
    >
      <DragPreview box={preview} inline />
      <p className="text-xs text-ink-300">
        Private play order · Repeat a scene as needed. Each appearance keeps its
        own note and session link.
      </p>
      {conflict && (
        <p role="alert" className="text-amber-300">
          This playlist changed elsewhere. Save a new playlist to keep both
          versions.
        </p>
      )}
      {error && (
        <p role="alert" className="text-amber-300">
          {error}
        </p>
      )}
      <fieldset className="min-w-0 space-y-3" disabled={pending || saving}>
        <input
          data-scene-focus
          className={field}
          maxLength={160}
          aria-label="Playlist name"
          placeholder="Playlist name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <div className="grid min-w-0 gap-4 md:grid-cols-2">
          <div className="min-w-0 space-y-2">
            <div className="flex gap-1">
              <select
                className={field}
                aria-label="Scene to add"
                value={source}
                onChange={(e) => setSource(e.target.value)}
              >
                {scenes.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <Button
                size="sm"
                disabled={!source || cues.length >= 500}
                onClick={() => {
                  const next = cue(source);
                  setCues([...cues, next]);
                  setEditing(next.id);
                }}
              >
                <Plus size={14} />
                Add cue
              </Button>
            </div>
            <ol
              ref={rows}
              data-sort-rows
              className="max-h-[40dvh] space-y-1 overflow-y-auto"
            >
              {cues.map((c, index) => {
                const scene = scenes.find((s) => s.id === c.sceneId);
                return (
                  <li
                    key={c.id}
                    data-sort-row={c.id}
                    className={
                      "relative flex items-center gap-1 rounded-md bg-ink-950 p-1 text-xs" +
                      (drag?.id === c.id ? " opacity-40" : "")
                    }
                  >
                    <DropLine
                      edge={
                        drag?.id !== c.id && drag?.target?.anchorId === c.id
                          ? drag.target.edge
                          : undefined
                      }
                    />
                    <button
                      data-sort-mouse
                      className={
                        icon + " min-w-0 flex-1 justify-start gap-2 text-left"
                      }
                      aria-pressed={c === selected}
                      onClick={() => setEditing(c.id)}
                    >
                      <GripVertical
                        data-sort-handle
                        className="shrink-0 cursor-grab touch-none"
                        size={14}
                      />
                      {index + 1}
                      <span className="truncate">
                        {scene?.name ?? "Missing scene · Repair"}
                      </span>
                    </button>
                    <button
                      aria-label={"Move cue " + (index + 1) + " up"}
                      className={icon}
                      disabled={!index}
                      onClick={() => setCues(moveCue(cues, c.id, index - 1))}
                    >
                      <ArrowUp size={14} />
                    </button>
                    <button
                      aria-label={"Move cue " + (index + 1) + " down"}
                      className={icon}
                      disabled={index === cues.length - 1}
                      onClick={() => setCues(moveCue(cues, c.id, index + 1))}
                    >
                      <ArrowDown size={14} />
                    </button>
                    <button
                      aria-label={"Remove cue " + (index + 1)}
                      className={icon}
                      onClick={() => {
                        setCues(cues.filter((i) => i !== c));
                        if (selected === c)
                          setEditing((cues[index + 1] ?? cues[index - 1])?.id);
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </li>
                );
              })}
            </ol>
          </div>
          {selected && (
            <div className="min-w-0 space-y-3 text-xs">
              <h3 className={title}>
                Cue {cues.indexOf(selected) + 1} · GM only
              </h3>
              <label className="block">
                Scene
                <select
                  aria-label="Scene"
                  className={field}
                  value={selected.sceneId}
                  onChange={(e) => change({ sceneId: e.target.value })}
                >
                  {!scenes.some((s) => s.id === selected.sceneId) && (
                    <option disabled value={selected.sceneId}>
                      Missing scene
                    </option>
                  )}
                  {scenes.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                GM cue note
                <textarea
                  rows={3}
                  className={field}
                  maxLength={2048}
                  value={selected.note}
                  onChange={(e) => change({ note: e.target.value })}
                />
              </label>
              <label className="block">
                Session
                <select
                  aria-label="Session"
                  className={field}
                  value={selected.sessionId ?? ""}
                  onChange={(e) =>
                    change({ sessionId: e.target.value || null, beatId: null })
                  }
                >
                  <option value="">No session</option>
                  {selected.sessionId && !session && (
                    <option disabled value={selected.sessionId}>
                      Missing session
                    </option>
                  )}
                  {sessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
              {session && (
                <label className="block">
                  Session beat
                  <select
                    aria-label="Session beat"
                    className={field}
                    value={selected.beatId ?? ""}
                    onChange={(e) => change({ beatId: e.target.value || null })}
                  >
                    <option value="">No beat</option>
                    {selected.beatId &&
                      !beats.some((b) => b.id === selected.beatId) && (
                        <option disabled value={selected.beatId}>
                          Missing beat
                        </option>
                      )}
                    {beats.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {session && hasMissingBeatIds(session) ? (
                <div className="space-y-1 text-amber-200">
                  <p>
                    Some beats have no ID. Save the missing IDs in the session
                    before linking them here.
                  </p>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={editor.offline}
                    onClick={() => void assignBeatIds()}
                  >
                    Save missing beat IDs
                  </Button>
                </div>
              ) : (
                session &&
                Array.isArray(session.beats) &&
                session.beats.length > beats.length && (
                  <p className="text-amber-300">
                    Check the session for duplicate or invalid beat IDs before
                    linking the remaining beats.
                  </p>
                )
              )}
            </div>
          )}
        </div>
        {confirm ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-end gap-2"
          >
            <span className="mr-auto text-amber-300">
              Discard playlist changes?
            </span>
            <Button variant="ghost" onClick={() => setConfirm(false)}>
              Stay
            </Button>
            <Button variant="danger" onClick={close}>
              Discard
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-end gap-2">
            {playlist && !conflict && (
              <Button
                variant="ghost"
                disabled={editor.offline}
                className="mr-auto"
                onClick={() => void save(true)}
              >
                Archive playlist
              </Button>
            )}
            <Button variant="ghost" onClick={exit}>
              Cancel
            </Button>
            <Button
              disabled={!name.trim() || editor.offline}
              onClick={() => void save()}
            >
              {conflict ? "Save as new playlist" : "Save playlist"}
            </Button>
          </div>
        )}
      </fieldset>
    </SceneDialog>
  );
}
