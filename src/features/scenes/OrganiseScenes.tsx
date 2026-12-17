import { useState } from "react";
import { Button } from "@/components/Button";
import { SceneDialog } from "./SceneDialog";
import { videoTracks } from "./model";
import { record, recordsOf, templateFor, toggleMember } from "./records";
import type { useScenes } from "./use-scenes";
import { field, title } from "./scene-style";

export function OrganiseScenes({
  editor,
  close,
}: {
  editor: ReturnType<typeof useScenes>;
  close: () => void;
}) {
  const { scene, library, saveRecord, pending } = editor;
  const videos = videoTracks(scene).length;
  const [template, setTemplate] = useState(scene.name);
  const [group, setGroup] = useState("");
  const [status, setStatus] = useState("");
  const groups = recordsOf(library.records, "collection").filter(
    (c) => !c.data.favourites,
  );
  const templates = recordsOf(library.records, "template");
  return (
    <SceneDialog title="Organise scenes" close={close}>
      {editor.error && (
        <p role="alert" className="text-amber-300">
          {editor.error}
        </p>
      )}
      {status && (
        <p role="status" className="text-emerald-300">
          {status}
        </p>
      )}
      <fieldset disabled={pending} className="min-w-0 space-y-3">
        <h3 className={title}>Collections</h3>
        <p className="text-xs text-ink-300">
          {scene.id
            ? "Include “" + scene.name + "” in a collection."
            : "Save the scene to add it to collections."}
        </p>
        {groups.map((g) => (
          <label className="flex items-center gap-2" key={g.id}>
            <input
              type="checkbox"
              disabled={!scene.id}
              checked={g.data.scenes.includes(scene.id)}
              onChange={() => void saveRecord(toggleMember(g, scene.id))}
            />
            {g.name}
          </label>
        ))}
        <form
          className="flex gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (
              group.trim() &&
              (await saveRecord(
                record(group, {
                  kind: "collection",
                  favourites: false,
                  scenes: scene.id ? [scene.id] : [],
                }),
              ))
            ) {
              setGroup("");
              setStatus("Collection created.");
            }
          }}
        >
          <input
            data-scene-focus
            className={field}
            maxLength={160}
            value={group}
            aria-label="Collection name"
            placeholder="Collection name"
            onChange={(e) => setGroup(e.target.value)}
          />
          <Button size="sm" type="submit" disabled={!group.trim()}>
            Create
          </Button>
        </form>
        <h3 className={title + " border-t border-ink-700 pt-3"}>
          Reusable templates
        </h3>
        <p className="text-xs text-ink-300">
          Keep {scene.items.length} foreground and {videos} video slots with
          their positions, frame styles and canvas size. Choose new clips when
          using the template. Sources, captions, links, crops, sound, private
          notes, locks, screen choices and approvals are omitted. Countdown
          timers reset to 60 seconds and progress trackers to 0 of 6. Templates
          leave out public labels, event links and dice results.
        </p>
        <form
          className="flex gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (
              template.trim() &&
              (await saveRecord(templateFor(scene, template)))
            )
              setStatus("Template saved. Choose it under New scene.");
          }}
        >
          <input
            aria-label="Template name"
            maxLength={160}
            placeholder="Template name"
            className={field}
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
          />
          <Button
            size="sm"
            type="submit"
            disabled={!template.trim() || (!scene.items.length && !videos)}
          >
            Save template
          </Button>
        </form>
        {templates.map((t) => (
          <div key={t.id} className="flex items-center justify-between gap-2">
            <span className="truncate">
              {t.name} · {t.data.slots.length} slots
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void saveRecord({ ...t, archived: true })}
            >
              Archive
            </Button>
          </div>
        ))}
        <h3 className={title + " border-t border-ink-700 pt-3"}>
          Recently deleted
        </h3>
        <p className="text-xs text-ink-300">
          Restore the saved layout privately. Missing sources can be relinked in
          the inspector.
        </p>
        {!library.trash?.length && (
          <p className="text-ink-400">No deleted scenes.</p>
        )}
        {library.trash?.map((s) => (
          <div key={s.id} className="flex items-center justify-between gap-2">
            <span className="truncate">{s.name}</span>
            <Button
              size="sm"
              variant="ghost"
              onClick={async () => {
                if (await editor.restore(s))
                  setStatus("Restored “" + s.name + "” to the library.");
              }}
            >
              Restore
            </Button>
          </div>
        ))}
        {library.records?.some((r) => r.archived) && (
          <details>
            <summary className="cursor-pointer">Archived</summary>
            {library.records
              .filter((r) => r.archived)
              .map((r) => (
                <div
                  key={r.id}
                  className="flex items-center justify-between gap-2"
                >
                  <span className="truncate">{r.name}</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void saveRecord({ ...r, archived: false })}
                  >
                    Restore
                  </Button>
                </div>
              ))}
          </details>
        )}
      </fieldset>
    </SceneDialog>
  );
}
