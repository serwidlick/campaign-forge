import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/Button";
import { sceneCommand, errorMessage } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import type { SceneItem } from "./model";
import { record, recordsOf, type RecordOf } from "./records";
import { SceneDialog } from "./SceneDialog";
import { field } from "./scene-style";
import type { useScenes } from "./use-scenes";

type Editor = ReturnType<typeof useScenes>;

export function SaveVariant({
  editor,
  close,
}: {
  editor: Editor;
  close: () => void;
}) {
  const [name, setName] = useState("");
  return (
    <SceneDialog title="Save a scene variant" close={close}>
      <p className="text-sm text-ink-300">
        Keep these layers, framing and GM notes as a separate scene. The
        original file, current draft and displays stay as they are.
      </p>
      <label className="block text-sm">
        Variant name
        <input
          data-scene-focus
          value={name}
          maxLength={160}
          placeholder="Hill road at dusk"
          className={field}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      {editor.error && (
        <p role="alert" className="text-amber-300">
          {editor.error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button
          size="sm"
          disabled={editor.pending || !name.trim()}
          onClick={async () => {
            if (await editor.variant(name.trim())) close();
          }}
        >
          Save variant
        </Button>
      </div>
    </SceneDialog>
  );
}

export function CameraBookmarks({
  editor,
  item,
  update,
  live,
}: {
  editor: Editor;
  item: SceneItem;
  update: (i: SceneItem) => void;
  live: boolean;
}) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const [name, setName] = useState("");
  const scope = useMemo(
    () => ({
      campaignId,
      scene: editor.scene,
      item,
      live,
      version: editor.artVersion,
    }),
    [campaignId, editor.scene, item, live, editor.artVersion],
  );
  const [status, setStatus] = useState<{
    scope: typeof scope;
    busy: boolean;
    message?: string;
  }>();
  const request = useRef<AbortController | null>(null);
  const busy = status?.scope === scope && status.busy;
  const message = status?.scope === scope && status.message;
  const mapId = item.sourceId;
  const bookmarks = recordsOf(editor.library.records, "bookmark").filter(
    (r) => r.data.mapId === mapId,
  );
  // The source may change between selecting this layer and pressing Recall.
  // Check the current bytes on the host and abandon late results on navigation.
  useLayoutEffect(() => {
    const token = new AbortController();
    request.current = token;
    return () => token.abort();
  }, [scope]);
  async function check(bookmark?: RecordOf<"bookmark">) {
    if (!mapId || busy || live) return;
    const ticket = request.current;
    if (!ticket) return;
    setStatus({ scope, busy: true });
    let errorText;
    try {
      const { imageDigest } = await sceneCommand<{ imageDigest: string }>({
        action: "cameraRevision",
        item,
        campaignId,
      });
      if (ticket.signal.aborted) return;
      if (!/^[0-9a-f]{64}$/.test(imageDigest))
        throw Error(
          "Update the table host to save and recall camera positions.",
        );
      if (bookmark) {
        if (imageDigest !== bookmark.data.imageDigest)
          throw Error(
            "The map image has changed. Frame it again and save a new bookmark.",
          );
        update({ ...item, view: bookmark.data.view });
      } else {
        const view = item.view ?? {
          center: [0.5, 0.5] as [number, number],
          zoom: 1,
        };
        const saved = await editor.saveRecord(
          record(name, { kind: "bookmark", mapId, imageDigest, view }),
        );
        if (saved) setName("");
      }
    } catch (error) {
      errorText = errorMessage(error);
    } finally {
      if (!ticket.signal.aborted)
        setStatus({ scope, busy: false, message: errorText });
    }
  }
  if (!mapId || item.hidden || item.locked) return null;
  return (
    <details className="space-y-2 rounded-md border border-ink-700 p-2">
      <summary className="cursor-pointer">
        Camera bookmarks · {bookmarks.length}
      </summary>
      {live && <p>Stop live to prepare a bookmarked view privately.</p>}
      <fieldset
        disabled={live || busy || editor.pending}
        className="min-w-0 space-y-2 disabled:opacity-60"
      >
        {bookmarks.map((r) => (
          <div className="flex items-center gap-1" key={r.id}>
            <button
              type="button"
              className="min-w-0 flex-1 truncate text-left text-ember-300"
              title={"Recall " + r.name}
              onClick={() => void check(r)}
            >
              Recall {r.name}
            </button>
            <button
              type="button"
              className="text-ink-300"
              aria-label={"Archive bookmark " + r.name}
              onClick={() => void editor.saveRecord({ ...r, archived: true })}
            >
              Archive
            </button>
          </div>
        ))}
        <input
          className={field}
          aria-label="Bookmark name"
          placeholder="The ferry landing"
          value={name}
          maxLength={120}
          onChange={(e) => setName(e.target.value)}
        />
        <Button
          size="sm"
          variant="ghost"
          disabled={!name.trim()}
          onClick={() => void check()}
        >
          Save camera position
        </Button>
      </fieldset>
      {message && (
        <p role="alert" className="text-amber-300">
          {message}
        </p>
      )}
    </details>
  );
}
