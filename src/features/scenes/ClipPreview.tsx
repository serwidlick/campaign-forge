import { Link2, LockKeyhole } from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "@/components/Button";
import { formatBytes } from "@/features/documents/document-model";
import { sceneClipUrl } from "@/lib/tauri";

import { ClipPreparation } from "./ClipPreparation";
import type { Clip, Library, Scene } from "./model";
import { clock, type TakeAction } from "./media-model";
import { usePrivatePlayer } from "./private-playback";

export function ClipPreview({
  campaignId,
  clip,
  relink,
  run,
  draft,
  library,
  picker,
}: {
  picker?: TakeAction;
  campaignId: string;
  clip: Clip;
  relink: () => void;
  run: (job: () => Promise<void>) => void;
  draft: Scene;
  library: Library;
}) {
  const player = useRef<HTMLMediaElement | null>(null);
  const [failed, setFailed] = useState(false);
  usePrivatePlayer(player);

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
    <div className="space-y-3 text-xs text-ink-300">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span className="flex items-center gap-1 text-ink-100">
          <LockKeyhole size={13} /> Private preview · this device
        </span>
        <span>
          {clip.codec} · {clock(clip.durationMs)} · {formatBytes(clip.size)}
        </span>
      </div>
      {clip.status !== "ready" ? (
        <div className="space-y-2 rounded-lg bg-ink-950 p-3">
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
      ) : clip.extension === "mp4" ? (
        <video
          {...controls}
          disablePictureInPicture
          playsInline
          className="h-[clamp(7rem,23dvh,13rem)] w-full rounded-lg bg-ink-950 object-contain"
        />
      ) : (
        <audio {...controls} className="w-full" />
      )}
      {failed && (
        <p role="alert" className="text-red-300">
          This device could not play the clip. Check the campaign copy and
          codec.
        </p>
      )}
      <details className="wrap-anywhere">
        <summary className="cursor-pointer">Source · {clip.name}</summary>
        <code className="mt-1 block select-text">
          assets/screen/{clip.id}.{clip.extension}
        </code>
      </details>
      <ClipPreparation
        campaignId={campaignId}
        clip={clip}
        run={run}
        original={player}
        picker={picker}
        draft={draft}
        library={library}
      />
    </div>
  );
}
