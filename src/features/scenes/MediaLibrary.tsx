import { FileImage, Link2, Trash2, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/Button";
import { formatBytes } from "@/features/documents/document-model";
import {
  canManageMedia,
  errorMessage,
  removeSceneClip,
  sceneCommand,
} from "@/lib/tauri";

import { ClipPreview } from "./ClipPreview";
import { references, type Library, type Media, type Scene } from "./model";
import { field } from "./scene-style";
import { SceneDialog } from "./SceneDialog";
import { useMediaImport } from "./use-media-import";
import { YouTubeImport } from "./YouTubeImport";

interface Inspection {
  data: string;
  mime: string;
  revision: string;
}

// The host reserves different parts of the progress range for each stage.
// Leave <progress> indeterminate when no size or duration estimate is known.
function youtubeStage(percent: number) {
  if (percent < 3) return { label: "Connecting to YouTube…" };
  if (percent < 80)
    return {
      label: "Downloading…",
      value: percent === 3 ? undefined : percent,
    };
  if (percent < 90) return { label: "Converting…" };
  return { label: "Saving to Media…", value: percent };
}

function MediaImport({
  imports,
  disabled,
}: {
  imports: ReturnType<typeof useMediaImport>;
  disabled: boolean;
}) {
  const { dropZone, hover, progress, result } = imports;
  const [youtube, setYoutube] = useState(false);
  const blocked = disabled || imports.busy;
  const stage =
    youtube && progress ? youtubeStage(progress.percent) : undefined;
  return (
    <div className="space-y-2 text-xs text-ink-300">
      {progress && (
        <div role="status" className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate">
              {stage?.label ??
                `${progress.number} of ${progress.total} · ${progress.name}`}
            </span>
            <Button
              size="sm"
              variant="ghost"
              className="shrink-0"
              onClick={imports.cancel}
            >
              Cancel import
            </Button>
          </div>
          <progress
            className="w-full accent-ember-400"
            aria-label="File progress"
            max={100}
            value={stage ? stage.value : progress.percent}
          />
        </div>
      )}
      {youtube ? (
        <YouTubeImport
          disabled={blocked}
          submit={async (request) => {
            if (await imports.start(request)) setYoutube(false);
          }}
          back={() => {
            imports.clear();
            setYoutube(false);
          }}
        />
      ) : (
        !progress && (
          <div
            ref={dropZone}
            className={
              "space-y-2 rounded-lg border border-dashed p-3 " +
              (hover
                ? "border-ember-400 bg-ember-500/10"
                : "border-ink-700 bg-ink-950")
            }
          >
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                disabled={blocked}
                onClick={() => void imports.start()}
              >
                <Upload size={14} /> Import files
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="border border-ink-700"
                disabled={blocked}
                onClick={() => {
                  imports.clear();
                  setYoutube(true);
                }}
              >
                <Link2 size={14} /> Import from YouTube
              </Button>
            </div>
            <p>Or drop files here · PNG, JPEG (up to 16 MB) · MP3, WAV, MP4</p>
          </div>
        )
      )}
      {result?.message && <p role="status">{result.message}</p>}
      {!!result?.errors.length && (
        <ul
          role="alert"
          className="max-h-24 space-y-1 overflow-y-auto text-red-300"
        >
          {result.errors.map((error, index) => (
            <li className="wrap-anywhere" key={index}>
              {error}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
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

export function MediaLibrary({
  campaignId,
  library,
  scene,
  refresh,
  close,
  choose,
}: {
  campaignId: string;
  library: Library;
  scene: Scene;
  refresh: () => Promise<void>;
  close: () => void;
  choose?: (id: string) => void;
}) {
  // The scene item picker only accepts pictures. Clips are kept on the host.
  const manage = !choose && canManageMedia();
  const clips = manage ? (library.clips ?? []) : [];
  const file = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState(
    library.media[0]?.id ?? clips[0]?.id,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [inspection, setInspection] = useState<{
    revision: string;
    src: string;
  }>();
  const [decoded, setDecoded] = useState<string>();
  const [deleting, setDeleting] = useState("");
  const picture = library.media.find((m) => m.id === selected);
  const clip = clips.find((m) => m.id === selected);
  const id = picture?.id;
  const revision = picture?.revision;
  const matching =
    inspection && inspection.revision === revision ? inspection : null;
  const usedBy = selected
    ? library.scenes.filter((s) => references(s, selected))
    : [];
  const clipDeleteDisabled =
    clip &&
    (clip.status === "changed" ||
      !!clip.cuts?.length ||
      !!usedBy.length ||
      references(scene, clip.id));
  const savedReferences = usedBy.map((s) => [s.id, s.revision]);
  const deletionKey = JSON.stringify([
    selected,
    revision ?? clip?.revision,
    clip?.status,
    clip?.cuts?.map((c) => [c.id, c.revision]),
    savedReferences,
  ]);
  const imports = useMediaImport(campaignId, manage && !busy, async (next) => {
    setError("");
    setDeleting("");
    await refresh();
    if (next) setSelected(next);
  });

  async function remove() {
    if (clip) {
      await removeSceneClip(campaignId, clip.id, clip.revision);
    } else if (picture) {
      await sceneCommand({
        action: "remove",
        campaignId,
        id,
        revision,
        references: savedReferences,
      });
    }
    return (
      library.media.find((m) => m.id !== selected)?.id ??
      clips.find((m) => m.id !== selected)?.id
    );
  }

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
        // A progress update shouldn't recreate a multi-megabyte data URL.
        setInspection({
          revision,
          src: "data:" + result.mime + ";base64," + result.data,
        });
      })
      .catch((err) => {
        if (active) setError(errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, [campaignId, id, revision, refresh]);

  async function run(job: () => Promise<string | undefined>) {
    imports.clear();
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
      title={manage ? "Media" : "Screen pictures"}
      close={() => {
        if (!busy && !imports.busy) close();
      }}
    >
      {manage ? (
        <MediaImport imports={imports} disabled={busy} />
      ) : (
        <p className="text-xs text-ink-300">
          Imported pictures start private. Review each file before making it
          available for screens.
        </p>
      )}
      <fieldset disabled={busy || imports.busy} className="min-w-0 space-y-3">
        {!manage && (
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
        )}
        {!!(library.media.length + clips.length) && (
          <>
            {manage && (
              <div className="flex flex-wrap justify-between gap-1 text-xs text-ink-300">
                <span>
                  {library.media.length}{" "}
                  {library.media.length === 1 ? "picture" : "pictures"} ·{" "}
                  {clips.length} {clips.length === 1 ? "clip" : "clips"}
                </span>
                <span>
                  {formatBytes(
                    library.media.reduce((n, m) => n + (m.size ?? 0), 0) +
                      clips.reduce(
                        (n, c) =>
                          n +
                          (c.status === "missing" ? 0 : c.size) +
                          (c.cuts?.reduce(
                            (sum, cut) =>
                              sum + (cut.status === "missing" ? 0 : cut.size),
                            0,
                          ) ?? 0),
                        0,
                      ),
                  )}{" "}
                  in campaign
                </span>
              </div>
            )}
            <select
              aria-label={manage ? "Media file" : "Picture"}
              value={selected ?? ""}
              className={field}
              onChange={(event) => {
                imports.clear();
                setSelected(event.target.value);
                setError("");
                setDeleting("");
                setDecoded(undefined);
              }}
            >
              {!picture && !clip && (
                <option value="">
                  {manage ? "Choose a file" : "Choose a picture"}
                </option>
              )}
              {library.media.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} · {m.approved ? "Available" : "Private"}
                </option>
              ))}
              {clips.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ·{" "}
                  {c.status === "ready"
                    ? c.cuts?.some((t) => t.approved && t.status === "ready")
                      ? "Approved copy"
                      : "Private"
                    : c.status === "missing"
                      ? "Missing"
                      : "Changed"}
                </option>
              ))}
            </select>
          </>
        )}
        {clip && (
          <ClipPreview
            key={JSON.stringify([
              campaignId,
              clip.id,
              clip.revision,
              clip.status,
            ])}
            campaignId={campaignId}
            clip={clip}
            draft={scene}
            scenes={library.scenes}
            run={(job) =>
              void run(async () => {
                await job();
                return clip.id;
              })
            }
            relink={() => void imports.start(undefined, clip.id)}
          />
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
                src={matching.src}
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
              {manage && picture.size !== undefined && (
                <p className="wrap-anywhere">
                  Source · {picture.name} · {formatBytes(picture.size)}
                </p>
              )}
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
          </>
        )}
        {clip && !!clip.cuts?.length && (
          <p className="text-xs text-ink-400">
            Remove all playback copies before deleting the original.
          </p>
        )}
        {(picture || clip) &&
          (deleting === deletionKey ? (
            <div className="flex flex-wrap justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setDeleting("")}>
                Cancel
              </Button>
              <Button
                size="sm"
                variant="danger"
                disabled={clipDeleteDisabled}
                onClick={() => void run(remove)}
              >
                {picture
                  ? "Delete picture permanently"
                  : clip?.status === "missing"
                    ? "Remove missing clip"
                    : "Delete clip permanently"}
              </Button>
            </div>
          ) : (
            <div className="flex justify-between gap-2">
              <Button
                size="sm"
                variant="danger"
                disabled={clipDeleteDisabled}
                title={
                  clip?.status === "changed"
                    ? "Move the changed file aside first"
                    : undefined
                }
                onClick={() => setDeleting(deletionKey)}
              >
                <Trash2 size={14} />
                Delete
              </Button>
              {choose && picture && (
                <Button size="sm" onClick={() => choose(picture.id)}>
                  Use in scene
                </Button>
              )}
            </div>
          ))}
      </fieldset>
      {busy && (
        <p role="status" className="text-xs text-ink-300">
          {manage ? "Updating media…" : "Updating pictures…"}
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
