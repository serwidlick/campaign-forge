import { FileImage, Trash2, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/Button";
import { errorMessage, sceneCommand } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";

import { references, type Library, type Media, type Scene } from "./model";
import { field } from "./scene-style";
import { SceneDialog } from "./SceneDialog";

interface Inspection {
  data: string;
  mime: string;
  revision: string;
}

function readPicture(file: File) {
  if (file.size > 16 * 1024 * 1024)
    throw new Error("Choose a PNG or JPEG up to 16 MB.");
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function PictureLibrary({
  library,
  scene,
  refresh,
  close,
  choose,
}: {
  library: Library;
  scene: Scene;
  refresh: () => Promise<void>;
  close: () => void;
  choose?: (id: string) => void;
}) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const file = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState(library.media[0]?.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [inspection, setInspection] = useState<Inspection>();
  const [decoded, setDecoded] = useState<string>();
  const [deleting, setDeleting] = useState("");
  const picture = library.media.find((m) => m.id === selected);
  const id = picture?.id;
  const revision = picture?.revision;
  const matching =
    inspection && inspection.revision === revision ? inspection : null;
  const usedBy = id ? library.scenes.filter((s) => references(s, id)) : [];
  const savedReferences = usedBy.map((s) => [s.id, s.revision]);
  const deletionKey = JSON.stringify([id, revision, savedReferences]);

  useEffect(() => {
    if (!id || !revision) return;
    let active = true;
    void sceneCommand<Inspection>({ action: "inspect", campaignId, id })
      .then((result) => {
        if (!active) return;
        if (result.revision !== revision) {
          void refresh();
          return;
        }
        setInspection(result);
      })
      .catch((err) => {
        if (active) setError(errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, [campaignId, id, revision, refresh]);

  async function run(job: () => Promise<string | undefined>) {
    setBusy(true);
    setError("");
    try {
      const next = await job();
      await refresh();
      setSelected(next);
      setDeleting("");
    } catch (err) {
      setDeleting("");
      setError(errorMessage(err));
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  function upload(input: File) {
    return run(async () => {
      const data = await readPicture(input);
      const imported = await sceneCommand<Media>({
        action: "import",
        campaignId,
        name: input.name,
        data,
      });
      return imported.id;
    });
  }

  return (
    <SceneDialog
      title="Screen pictures"
      close={() => {
        if (!busy) close();
      }}
    >
      <p className="text-xs text-ink-300">
        Imported pictures start private. Review each file before making it
        available for screens.
      </p>
      <fieldset disabled={busy} className="min-w-0 space-y-3">
        <div className="flex items-center gap-2">
          <input
            className="hidden"
            type="file"
            ref={file}
            accept="image/png,image/jpeg"
            onChange={(event) => {
              const input = event.target.files?.[0];
              if (input) void upload(input);
              event.target.value = "";
            }}
          />
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0 border border-ink-700"
            onClick={() => file.current?.click()}
          >
            <Upload size={14} />
            Import picture
          </Button>
          <span className="text-xs text-ink-400">
            PNG or JPEG · up to 16 MB
          </span>
        </div>
        {!!library.media.length && (
          <select
            aria-label="Picture"
            value={selected ?? ""}
            className={field}
            onChange={(event) => {
              setSelected(event.target.value);
              setError("");
              setDeleting("");
              setDecoded(undefined);
            }}
          >
            {!picture && <option value="">Choose a picture</option>}
            {library.media.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} · {m.approved ? "Available" : "Private"}
              </option>
            ))}
          </select>
        )}
        {picture && (
          <>
            {matching ? (
              <img
                key={revision}
                className="h-52 w-full rounded-lg bg-ink-950 object-contain"
                alt={picture.name}
                onLoad={() => setDecoded(matching.revision)}
                onError={() => {
                  setDecoded(undefined);
                  setError("Could not decode this picture.");
                }}
                src={"data:" + matching.mime + ";base64," + matching.data}
              />
            ) : (
              <div className="flex h-36 items-center justify-center rounded-md bg-ink-950 text-ink-400">
                <FileImage size={36} />
              </div>
            )}
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                className="accent-ember-400"
                checked={picture.approved}
                disabled={
                  !picture.approved &&
                  (!matching || decoded !== matching.revision)
                }
                onChange={() =>
                  void run(async () => {
                    const media = await sceneCommand<Media>({
                      action: "approve",
                      campaignId,
                      id,
                      revision: picture.approved
                        ? revision
                        : matching?.revision,
                      approved: !picture.approved,
                    });
                    return media.id;
                  })
                }
              />
              Available for screens
            </label>
            <div className="text-xs text-ink-300">
              {usedBy.length ? (
                <p>
                  Used in {usedBy.map((s) => "“" + s.name + "”").join(", ")}.
                </p>
              ) : (
                <p>No saved scenes use this picture.</p>
              )}
              {references(scene, picture.id) && (
                <p>This picture also appears in Prepare.</p>
              )}
              <p>
                Removing access or deleting the picture clears screens using it.
              </p>
            </div>
            {deleting === deletionKey ? (
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setDeleting("")}
                >
                  Cancel
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() =>
                    void run(async () => {
                      await sceneCommand({
                        action: "remove",
                        campaignId,
                        id,
                        revision,
                        references: savedReferences,
                      });
                      return library.media.find((m) => m.id !== id)?.id;
                    })
                  }
                >
                  Delete picture permanently
                </Button>
              </div>
            ) : (
              <div className="flex justify-between gap-2">
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => setDeleting(deletionKey)}
                >
                  <Trash2 size={14} />
                  Delete
                </Button>
                {choose && (
                  <Button size="sm" onClick={() => choose(picture.id)}>
                    Use in scene
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </fieldset>
      {busy && (
        <p role="status" className="text-xs text-ink-300">
          Updating pictures…
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-red-300">
          {error}
        </p>
      )}
    </SceneDialog>
  );
}
