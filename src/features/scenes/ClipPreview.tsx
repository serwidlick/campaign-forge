import { AudioLines, Film, Link2, LockKeyhole } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/Button";
import { formatBytes } from "@/features/documents/document-model";
import { sceneClipUrl } from "@/lib/tauri";

import { ClipPreparation } from "./ClipPreparation";
import { copiesBytes, length } from "./media-list";
import type { TakeAction } from "./media-model";
import type { Clip, Library, Scene } from "./model";
import { usePrivatePlayer } from "./private-playback";

/** A label and its value in a detail pane's definition list. */
export function Detail({
  term,
  children,
}: {
  term: string;
  children: ReactNode;
}) {
  return (
    <>
      <dt className="text-ink-400">{term}</dt>
      <dd className="min-w-0 wrap-anywhere text-ink-200">{children}</dd>
    </>
  );
}

export const details =
  "grid min-w-0 grid-cols-[4rem_minmax(0,1fr)] content-start gap-x-2.5 gap-y-2.5 text-xs";

export function PrivateNote() {
  return (
    <span className="flex items-center gap-[5px] text-xs text-ink-300">
      <LockKeyhole size={12} aria-hidden /> Private preview · this device
    </span>
  );
}

/** An audio or video file: its private preview, details and copies. */
export function ClipPreview({
  campaignId,
  clip,
  usedIn,
  relink,
  run,
  draft,
  library,
  picker,
}: {
  picker?: TakeAction;
  campaignId: string;
  clip: Clip;
  usedIn: string;
  relink: () => void;
  run: (job: () => Promise<void>) => void;
  draft: Scene;
  library: Library;
}) {
  const player = useRef<HTMLMediaElement | null>(null);
  const [failed, setFailed] = useState(false);
  usePrivatePlayer(player);
  const video = clip.extension === "mp4";
  const copies = clip.cuts?.length ?? 0;
  const sound = clip.audioTracks;

  const controls = {
    "aria-label": "Preview " + clip.name,
    controls: true,
    controlsList: "nodownload noremoteplayback",
    disableRemotePlayback: true,
    preload: "metadata" as const,
    onError: () => setFailed(true),
    src: sceneClipUrl(campaignId, clip.id, clip.revision),
    ref: (node: HTMLMediaElement | null) => {
      player.current = node;
    },
  };

  return (
    <>
      <header className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        {video ? (
          <Film size={18} aria-hidden className="shrink-0 text-ink-300" />
        ) : (
          <AudioLines size={18} aria-hidden className="shrink-0 text-ink-300" />
        )}
        <h3
          className="min-w-0 truncate text-[15px] font-semibold text-ink-100"
          title={clip.name}
        >
          {clip.name}
        </h3>
        <span className="ml-auto text-xs tabular-nums text-ink-300">
          {clip.codec} · {length(clip.durationMs)} · {formatBytes(clip.size)}{" "}
          original
        </span>
      </header>
      <div className="grid gap-4 @min-[30rem]/detail:grid-cols-[15.5rem_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-1.5">
          {clip.status !== "ready" ? (
            <div className="space-y-2 rounded-lg bg-ink-950 p-3 text-xs">
              <p className="text-amber-300">
                {clip.status === "missing"
                  ? "The campaign copy is missing."
                  : "The campaign copy has changed. Move it aside before relinking."}{" "}
                Relink an exact copy of the original or import a new version
                separately.
              </p>
              <Button size="sm" onClick={relink}>
                <Link2 size={14} /> Relink file
              </Button>
            </div>
          ) : video ? (
            <video
              {...controls}
              disablePictureInPicture
              playsInline
              className="h-[8.75rem] w-full rounded-lg bg-ink-950 object-contain"
            />
          ) : (
            <div className="flex h-[8.75rem] flex-col justify-end gap-2 rounded-lg bg-ink-950 p-2">
              <AudioLines
                size={40}
                aria-hidden
                className="m-auto text-ink-600"
              />
              <audio {...controls} className="w-full" />
            </div>
          )}
          {clip.status === "ready" && <PrivateNote />}
          {failed && (
            <p role="alert" className="text-xs text-red-300">
              This device could not play the clip. Check the campaign copy and
              codec.
            </p>
          )}
        </div>
        <dl className={details}>
          <Detail term="Source">
            {clip.name}
            <code className="block select-text font-[inherit] text-ink-400">
              assets/screen/{clip.id}.{clip.standalone ? "mp4" : clip.extension}
            </code>
          </Detail>
          <Detail term="Used in">{usedIn}</Detail>
          <Detail term="Copies">
            <span className="tabular-nums">
              {copies
                ? copies + " · " + formatBytes(copiesBytes(clip))
                : "None yet"}
            </span>
          </Detail>
          {video && (
            <Detail term="Sound">
              {sound
                ? sound + (sound === 1 ? " audio track" : " audio tracks")
                : "No sound"}
            </Detail>
          )}
        </dl>
      </div>
      <ClipPreparation
        campaignId={campaignId}
        clip={clip}
        run={run}
        original={player}
        picker={picker}
        draft={draft}
        library={library}
      />
    </>
  );
}
