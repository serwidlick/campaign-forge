import { FileImage, Link2, Trash2, Upload } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/Button";
import { formatBytes } from "@/features/documents/document-model";
import { useUpdateStore } from "@/features/updates/updater";
import {
  canManageMedia,
  errorMessage,
  removeSceneClip,
  sceneCommand,
} from "@/lib/tauri";

import { MediaJobProgress } from "./MediaJobStatus";
import { MediaFilePicker } from "./MediaFilePicker";
import { useMediaReferences } from "./library/use-media-references";
import { useMediaComplete, useMediaWork } from "./media-jobs";
import { ClipPreview } from "./ClipPreview";
import { canPrepareClip, hasUsableCut, type TakeAction } from "./media-model";
import { clipById, type Library, type Media, type Scene } from "./model";
import { SceneDialog } from "./SceneDialog";
import { useMediaImport } from "./use-media-import";
import { YouTubeImport } from "./YouTubeImport";

interface Inspection {
  data: string;
  mime: string;
  revision: string;
}

function MediaImport({
  imports,
  disabled,
  background,
  installing,
  retry,
}: {
  imports: ReturnType<typeof useMediaImport>;
  disabled: boolean;
  background: () => void;
  installing: boolean;
  retry?: () => Promise<void>;
}) {
  const { dropZone, hover, result } = imports;
  const [youtube, setYoutube] = useState(false);
  const blocked = disabled || imports.busy;
  if (installing)
    return (
      <p role="status">
        Import and preparation will be available after the update restarts the
        app.
      </p>
    );
  if (retry)
    return (
      <div className="flex items-center justify-between gap-2 text-xs">
        <p role="status">
          Waiting for the saved {result?.cutId ? "playback copy" : "file"} to
          appear in Media…
        </p>
        <Button
          size="sm"
          variant="ghost"
          className="shrink-0"
          onClick={() => void retry()}
        >
          Refresh media
        </Button>
      </div>
    );
  return (
    <div className="space-y-2 text-xs text-ink-300">
      <MediaJobProgress background={background} />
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
        !imports.busy && (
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
      {result?.message && !result.cutId && (
        <p role="status">{result.message}</p>
      )}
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

interface MediaActions {
  close: () => void;
  choose?: (id: string) => void;
  initialClip?: string;
  picker?: TakeAction;
}

export type RenderMedia = (actions: MediaActions) => ReactNode;

export function MediaLibrary({
  campaignId,
  library,
  scene,
  refresh,
  close,
  choose,
  picker,
  initialClip,
}: MediaActions & {
  campaignId: string;
  library: Library;
  scene: Scene;
  refresh: () => Promise<void>;
}) {
  // The scene item picker only accepts pictures. Clips are kept on the host.
  const manage = !choose && canManageMedia();
  const installing = useUpdateStore(
    (s) => s.phase === "downloading" || s.phase === "ready",
  );
  const clips = manage ? (library.clips ?? []) : [];
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const imports = useMediaImport(campaignId, manage && !busy && !installing);
  const result = manage ? imports.result : undefined;
  const [selected, setSelected] = useState(() => {
    const work = useMediaWork.getState();
    if (!work.active && clipById(clips, initialClip)) return initialClip;
    if (manage && work.campaignId === campaignId && work.preparation)
      return work.preparation.id;
    if (result?.selected) return result.selected;
    if (picker) {
      const ready = clips.find((clip) => hasUsableCut(clip, picker.video));
      const source =
        ready ?? clips.find((c) => canPrepareClip(c, picker.video));
      return source?.id;
    }
    return library.media[0]?.id ?? clips[0]?.id;
  });
  const [error, setError] = useState("");
  const [inspection, setInspection] = useState<{
    revision: string;
    src: string;
  }>();
  const [decoded, setDecoded] = useState<string>();
  const [deleting, setDeleting] = useState("");
  const picture = library.media.find((m) => m.id === selected);
  const clip = clipById(clips, selected);
  // The host can finish before the new library arrives. Don't offer the
  // previous copy's player or actions while waiting for the requested ID.
  const waiting =
    result?.selected &&
    result.selected === selected &&
    (result.cutId
      ? !clip?.cuts?.some((cut) => cut.id === result.cutId)
      : !clip && !picture);
  const id = picture?.id;
  const revision = picture?.revision;
  const matching =
    inspection && inspection.revision === revision ? inspection : null;
  const hasCopies = !!(clip?.cuts?.length || clip?.unreadableCuts?.length);
  // Playback copies have their own reference checks in ClipPreparation.
  const usage = useMediaReferences(
    library,
    scene,
    clip?.cuts?.length ? undefined : selected,
  );
  const clipDeleteDisabled = clip && (clip.status === "changed" || usage.inUse);
  const deletionKey = JSON.stringify([
    selected,
    revision ?? clip?.revision,
    clip?.status,
    usage.references,
    usage.trashReferences,
  ]);
  useMediaComplete(manage ? campaignId : undefined, (result) => {
    setError("");
    setDeleting("");
    if (result.selected) setSelected(result.selected);
  });

  function dismiss() {
    if (busy) return;
    if (manage && !imports.busy) imports.clear();
    close();
  }

  async function remove() {
    if (clip) {
      await removeSceneClip(campaignId, clip.id, clip.revision);
    } else if (picture) {
      await sceneCommand({
        action: "remove",
        campaignId,
        id,
        revision,
        references: usage.references,
        trashReferences: usage.trashReferences,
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
    if (manage) imports.clear();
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
    <SceneDialog title={manage ? "Media" : "Screen pictures"} close={dismiss}>
      {manage ? (
        <MediaImport
          imports={imports}
          disabled={busy}
          background={dismiss}
          installing={installing}
          retry={waiting ? refresh : undefined}
        />
      ) : (
        <p className="text-xs text-ink-300">
          Imported pictures start private. Review each file before making it
          available for screens.
        </p>
      )}
      <fieldset
        disabled={busy || (manage && (imports.busy || installing))}
        className="min-w-0 space-y-3"
      >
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
            <MediaFilePicker
              files={[...library.media, ...clips]}
              manage={manage}
              video={picker?.video}
              selected={picture?.id ?? clip?.id}
              select={(id) => {
                if (manage) imports.clear();
                setSelected(id);
                setError("");
                setDeleting("");
                setDecoded(undefined);
              }}
            />
          </>
        )}
        {clip && !waiting && (
          <ClipPreview
            key={JSON.stringify([
              campaignId,
              clip.id,
              clip.revision,
              clip.status,
            ])}
            campaignId={campaignId}
            clip={clip}
            picker={
              picker && {
                ...picker,
                choose: (take) => {
                  imports.clear();
                  picker.choose(take);
                },
              }
            }
            draft={scene}
            library={library}
            run={(job) =>
              void run(async () => {
                await job();
                return clip.id;
              })
            }
            relink={() => void imports.start(undefined, clip.id)}
          />
        )}
        {!!clip?.unreadableCuts?.length && (
          <div
            role="alert"
            className="space-y-1 wrap-anywhere text-xs text-amber-200"
          >
            <p>
              Unreadable playback records prevent deletion. Restore these files
              from a backup, then refresh Media.
            </p>
            <code className="block select-text">
              screen-media/cuts/{clip.id}/
            </code>
            <ul className="max-h-24 select-text overflow-y-auto">
              {clip.unreadableCuts.map((file, index) => (
                <li key={index}>{file}</li>
              ))}
            </ul>
          </div>
        )}
        {clip && usage.inUse && (
          <p className="wrap-anywhere text-xs text-ink-300">
            {usage.description} Remove the track before deleting this clip.
          </p>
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
              <p className="wrap-anywhere">
                {usage.description || "No saved scenes use this picture."}
              </p>
              {usage.trashReferences.length > 0 && (
                <p className="text-amber-200">
                  If you delete this picture, it will be missing from restored
                  scenes.
                </p>
              )}
              <p>
                Removing access or deleting the picture clears screens using it.
              </p>
            </div>
          </>
        )}
        {!waiting &&
          (picture || (clip && !hasCopies)) &&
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
