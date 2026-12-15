import {
  CheckCircle2,
  ChevronLeft,
  Files,
  Link2,
  Trash2,
  Upload,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/Button";
import { formatBytes } from "@/features/documents/document-model";
import { useUpdateStore } from "@/features/updates/updater";
import {
  canManageMedia,
  errorMessage,
  removeSceneClip,
  sceneCommand,
} from "@/lib/tauri";

import { ClipPreview } from "./ClipPreview";
import { EmergencyBlank } from "./EmergencyBlank";
import { usedIn, useMediaReferences } from "./library/use-media-references";
import { MediaJobProgress } from "./MediaJobStatus";
import { MediaList } from "./MediaList";
import { useMediaComplete, useMediaWork } from "./media-jobs";
import { campaignBytes } from "./media-list";
import { canPrepareClip, hasUsableCut, type TakeAction } from "./media-model";
import { clipById, type Library, type Media, type Scene } from "./model";
import { PictureDetail } from "./PictureDetail";
import { SceneDialog } from "./SceneDialog";
import { useMediaImport } from "./use-media-import";
import { YouTubeImport } from "./YouTubeImport";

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

const primary =
  "inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[7px] bg-ember-500 px-3 font-semibold text-ink-900 hover:bg-ember-400 disabled:cursor-not-allowed disabled:bg-ink-700 disabled:text-ink-400";
const secondary =
  "inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[7px] border border-ink-700 px-3 text-ink-100 hover:bg-ink-800 disabled:cursor-not-allowed disabled:text-ink-500 aria-pressed:border-ember-400 aria-pressed:text-ember-300";
const deleteButton =
  "inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[7px] border border-red-800/80 px-[11px] text-red-300 hover:bg-red-500/10 disabled:cursor-not-allowed disabled:border-red-900/40 disabled:text-red-300/45 disabled:hover:bg-transparent";

/** One line under the header: a job's outcome, a wait or an error. */
function Notice({
  children,
  alert = false,
}: {
  children: ReactNode;
  alert?: boolean;
}) {
  return (
    <div
      role={alert ? "alert" : "status"}
      className={
        "flex min-h-[38px] flex-none flex-wrap items-center gap-x-3 gap-y-1 border-b border-ink-800 bg-ink-950/60 py-1.5 pr-3 pl-[18px] text-xs " +
        (alert ? "text-red-300" : "text-ink-200")
      }
    >
      {children}
    </div>
  );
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
  const clips = useMemo(
    () => (manage ? (library.clips ?? []) : []),
    [manage, library.clips],
  );
  // One alphabetical list, whatever the kind, as a file browser shows it.
  const files = useMemo(
    () =>
      [...library.media, ...clips].sort((a, b) =>
        a.name.localeCompare(b.name, undefined, {
          numeric: true,
          sensitivity: "base",
        }),
      ),
    [library.media, clips],
  );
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
    return files[0]?.id;
  });
  // A narrow window shows the list or the selected file. Opening Media for a
  // particular file, or to follow a job, starts on that file.
  const [view, setView] = useState<"list" | "detail">(() =>
    initialClip ||
    picker ||
    result?.selected ||
    useMediaWork.getState().preparation
      ? "detail"
      : "list",
  );
  const [youtube, setYoutube] = useState(false);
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
  const copies =
    (clip?.cuts?.length ?? 0) + (clip?.unreadableCuts?.length ?? 0);
  // Playback copies have their own reference checks on each copy.
  const usage = useMediaReferences(library, scene, selected);
  const clipDeleteDisabled =
    clip && (clip.status === "changed" || (!copies && usage.inUse));
  const deletionKey = JSON.stringify([
    selected,
    revision ?? clip?.revision,
    clip?.status,
    usage.references,
    usage.trashReferences,
  ]);
  const locked = busy || (manage && (imports.busy || installing));
  useMediaComplete(manage ? campaignId : undefined, (result) => {
    setError("");
    setDeleting("");
    if (result.selected) {
      setSelected(result.selected);
      setYoutube(false);
      setView("detail");
    }
  });

  function dismiss() {
    if (busy) return;
    if (manage && !imports.busy) imports.clear();
    close();
  }

  function select(next: string) {
    if (manage) imports.clear();
    if (next !== selected) {
      setSelected(next);
      setError("");
      setDeleting("");
      setDecoded(undefined);
    }
    setYoutube(false);
    setView("detail");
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
    // Stay in place: the next file down, or the one above at the end.
    const index = files.findIndex((f) => f.id === selected);
    return (files[index + 1] ?? files[index - 1])?.id;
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

  function openYouTube() {
    imports.clear();
    setYoutube(true);
    setView("detail");
  }

  const blocked = busy || imports.busy || installing;
  const importActions = manage ? (
    <>
      <button
        type="button"
        className={primary}
        disabled={blocked}
        onClick={() => void imports.start()}
      >
        <Upload size={14} aria-hidden /> Import files
      </button>
      <button
        type="button"
        className={secondary}
        disabled={blocked}
        aria-pressed={youtube}
        onClick={() => (youtube ? setYoutube(false) : openYouTube())}
      >
        <Link2 size={14} aria-hidden /> Import from YouTube
      </button>
    </>
  ) : (
    <button
      type="button"
      className={primary}
      disabled={busy}
      onClick={() => file.current?.click()}
    >
      <Upload size={14} aria-hidden /> Import picture
    </button>
  );

  const youtubeForm = (
    <div className="space-y-3">
      <h3 className="text-[15px] font-semibold text-ink-100">
        Import from YouTube
      </h3>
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
    </div>
  );

  const reason = clip?.unreadableCuts?.length
    ? "Unreadable playback records prevent deletion."
    : copies
      ? copies === 1
        ? "Remove the playback copy before deleting the original."
        : copies === 2
          ? "Remove both playback copies before deleting the original."
          : "Remove all " +
            copies +
            " playback copies before deleting the original."
      : clip?.status === "changed"
        ? "Move the changed file aside first."
        : clip && usage.inUse
          ? usage.description + " Remove the track before deleting this clip."
          : "";

  const footer = (picture || clip) && !waiting && (
    <footer className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-ink-800 pt-3">
      {deleting === deletionKey ? (
        <>
          <span className="min-w-0 flex-1 text-xs text-ink-200">
            {clip?.status === "missing"
              ? "Remove this missing clip from Media?"
              : "This permanently deletes the " +
                (picture ? "picture." : "original file.")}
          </span>
          <span className="flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" onClick={() => setDeleting("")}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="danger"
              className="border border-red-800/80"
              disabled={!!clipDeleteDisabled || !!copies}
              onClick={() => void run(remove)}
            >
              {picture
                ? "Delete picture permanently"
                : clip?.status === "missing"
                  ? "Remove missing clip"
                  : "Delete clip permanently"}
            </Button>
          </span>
        </>
      ) : (
        <>
          <button
            type="button"
            className={deleteButton}
            disabled={!!clipDeleteDisabled || !!copies}
            onClick={() => setDeleting(deletionKey)}
          >
            <Trash2 size={13} aria-hidden />
            {picture ? "Delete picture" : "Delete original"}
          </button>
          {reason && (
            <span className="min-w-0 flex-1 basis-48 wrap-anywhere text-xs text-ink-400">
              {reason}
            </span>
          )}
          {choose && picture && (
            <Button
              size="sm"
              className="ml-auto"
              onClick={() => choose(picture.id)}
            >
              Use in scene
            </Button>
          )}
        </>
      )}
    </footer>
  );

  const detail = youtube ? (
    youtubeForm
  ) : waiting ? null : clip ? (
    <>
      <ClipPreview
        key={JSON.stringify([campaignId, clip.id, clip.revision, clip.status])}
        campaignId={campaignId}
        clip={clip}
        usedIn={usedIn(usage)}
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
      {!!clip.unreadableCuts?.length && (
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
    </>
  ) : picture ? (
    <PictureDetail
      picture={picture}
      src={matching?.src}
      manage={manage}
      usedIn={usedIn(usage)}
      restoredMissing={usage.trashReferences.length > 0}
      canApprove={!!matching && decoded === matching.revision}
      decoded={() => setDecoded(matching?.revision)}
      failed={() => {
        setDecoded(undefined);
        setError("Could not decode this picture.");
      }}
      approve={() =>
        void run(async () => {
          const media = await sceneCommand<Media>({
            action: "approve",
            campaignId,
            id,
            revision: picture.approved ? revision : matching?.revision,
            approved: !picture.approved,
          });
          return media.id;
        })
      }
    />
  ) : (
    <div className="m-auto max-w-xs space-y-1 py-10 text-center text-ink-300">
      <p className="font-medium text-ink-200">No file selected</p>
      <p className="text-xs">
        {manage
          ? "Choose a file to preview it privately, see where it is used and prepare copies for scenes."
          : "Choose a picture to review it before making it available for screens."}
      </p>
    </div>
  );

  const total = campaignBytes(library.media, clips);
  return (
    <SceneDialog
      title={manage ? "Media" : "Screen pictures"}
      close={dismiss}
      flush
      tall
      surface="bg-ink-900"
      width="w-[min(calc(100vw-3rem),76rem)] h-[min(calc(100dvh-2.25rem),52rem)]"
      headerClassName="min-h-[52px] gap-x-2.5 gap-y-2 py-2.5 pr-3 pl-[18px]"
      titleClassName="font-serif text-[17px] font-bold text-ink-100"
      lead={
        <>
          <span className="mr-auto ml-1 text-xs tabular-nums text-ink-300">
            {files.length}{" "}
            {manage
              ? files.length === 1
                ? "item"
                : "items"
              : files.length === 1
                ? "picture"
                : "pictures"}
            {manage && " · " + formatBytes(total) + " in campaign"}
          </span>
          <span className="flex flex-wrap items-center gap-2.5 max-sm:order-3">
            {importActions}
          </span>
        </>
      }
      emergency={<EmergencyBlank outline />}
    >
      {!manage && (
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
      )}
      <div
        // Dropping files anywhere on Media imports them.
        ref={(node) => {
          imports.setDropZone(node?.closest("dialog") ?? null);
        }}
        className="@container/media flex min-h-0 flex-1 flex-col"
      >
        {manage && <MediaJobProgress background={dismiss} />}
        {manage && installing ? (
          <Notice>
            Import and preparation will be available after the update restarts
            the app.
          </Notice>
        ) : manage && waiting ? (
          <Notice>
            <span>
              Waiting for the saved {result?.cutId ? "playback copy" : "file"}{" "}
              to appear in Media…
            </span>
            <button
              type="button"
              className="ml-auto h-7 rounded-[7px] border border-ink-700 px-2.5 hover:bg-ink-800"
              onClick={() => void refresh()}
            >
              Refresh media
            </button>
          </Notice>
        ) : (
          result?.message &&
          !result.cutId && (
            <Notice>
              <CheckCircle2
                size={14}
                aria-hidden
                className="shrink-0 text-emerald-300"
              />
              <span>{result.message}</span>
            </Notice>
          )
        )}
        {!!result?.errors.length && (
          <ul
            role="alert"
            className="max-h-24 flex-none space-y-1 overflow-y-auto border-b border-ink-800 bg-ink-950/60 py-2 pr-3 pl-[18px] text-xs text-red-300"
          >
            {result.errors.map((error, index) => (
              <li className="wrap-anywhere" key={index}>
                {error}
              </li>
            ))}
          </ul>
        )}
        {busy && (
          <Notice>{manage ? "Updating media…" : "Updating pictures…"}</Notice>
        )}
        {error && <Notice alert>{error}</Notice>}
        {!files.length ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-y-auto p-8 text-center">
            {youtube ? (
              <div className="w-full max-w-md text-left">{youtubeForm}</div>
            ) : (
              <>
                <Files size={32} aria-hidden className="text-ink-500" />
                <h3 className="font-serif text-[17px] font-semibold text-ink-100">
                  {manage ? "Nothing in Media yet" : "No screen pictures yet"}
                </h3>
                <p className="max-w-md text-ink-300">
                  {manage
                    ? "Import pictures for screens, and audio and video to prepare for scenes. Everything stays private on this device until you make it available."
                    : "Imported pictures start private. Review each file before making it available for screens."}
                </p>
                <div className="flex flex-wrap justify-center gap-2.5">
                  {importActions}
                </div>
                <p
                  className={
                    "text-xs " +
                    (imports.hover ? "text-ember-200" : "text-ink-400")
                  }
                >
                  {manage
                    ? "Or drop files anywhere · PNG and JPEG up to 16 MB · MP3, WAV, MP4"
                    : "PNG or JPEG · up to 16 MB"}
                </p>
              </>
            )}
          </div>
        ) : (
          <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] @min-[48rem]/media:grid-cols-[18rem_minmax(0,1fr)] @min-[56rem]/media:grid-cols-[23.25rem_minmax(0,1fr)]">
            <div
              className={
                "flex min-h-0 min-w-0 flex-col gap-2.5 bg-ink-950/50 px-3.5 pt-3.5 pb-3 @min-[48rem]/media:border-r @min-[48rem]/media:border-ink-800 " +
                (view === "detail" ? "@max-[48rem]/media:hidden" : "")
              }
            >
              <MediaList
                campaignId={campaignId}
                files={files}
                selected={picture?.id ?? clip?.id}
                video={picker?.video}
                manage={manage}
                hover={imports.hover}
                select={select}
              />
            </div>
            <section
              aria-label={youtube ? "Import from YouTube" : "Selected file"}
              className={
                "@container/detail flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto px-5 pt-4 pb-3.5 " +
                (view === "list" ? "@max-[48rem]/media:hidden" : "")
              }
            >
              <button
                type="button"
                className="-ml-1.5 inline-flex h-7 items-center gap-1 self-start rounded-md px-1.5 text-ink-300 hover:bg-ink-800 hover:text-ink-100 @min-[48rem]/media:hidden"
                onClick={() => {
                  setYoutube(false);
                  setView("list");
                }}
              >
                <ChevronLeft size={14} aria-hidden /> All files
              </button>
              <fieldset
                disabled={locked}
                className="flex min-w-0 flex-1 flex-col gap-3"
              >
                {detail}
                {!youtube && footer}
              </fieldset>
            </section>
          </div>
        )}
      </div>
    </SceneDialog>
  );
}
