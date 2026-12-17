import { Headphones, Square } from "lucide-react";
import { useImperativeHandle, useLayoutEffect, useRef, type Ref } from "react";
import { Button } from "@/components/Button";
import { canManageMedia, sceneCutUrl } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";

import { videoFraming } from "../../../src-tauri/web/video-layout.js";
import { frameSize } from "./editor-layers";
import { FrameBorder } from "./FrameAppearance";
import { backgroundFrame, trackCut } from "./media-model";
import {
  layout,
  visibleVideos,
  type Library,
  type Scene,
  type SceneTrack,
} from "./model";
import { usePrivatePlayer } from "./private-playback";
import { useAudition } from "./use-audition";

type Props = { scene: Scene; library: Library };

export function VideoPoster({
  track,
  library,
  playerRef,
}: {
  track: SceneTrack;
  library: Library;
  playerRef?: Ref<HTMLVideoElement | null>;
}) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const player = useRef<HTMLVideoElement | null>(null);
  const cut = trackCut(track, library);
  const video = track.video;
  const poster = video?.posterMs ?? 0;
  const local = canManageMedia();
  const src =
    campaignId && cut && local
      ? sceneCutUrl(campaignId, track.clipId, cut.id, cut.revision, "video")
      : undefined;
  usePrivatePlayer(player, src);
  useImperativeHandle<HTMLVideoElement | null, HTMLVideoElement | null>(
    playerRef,
    () => (src ? player.current : null),
    [src],
  );
  useLayoutEffect(() => {
    if (player.current) player.current.playbackRate = video?.rate ?? 1;
  }, [src, video?.rate]);
  useLayoutEffect(() => {
    const media = player.current;
    if (!media) return;
    const seek = () => {
      media.currentTime = poster / 1000;
    };
    if (media.readyState >= 1) seek();
    media.addEventListener("loadedmetadata", seek);
    return () => media.removeEventListener("loadedmetadata", seek);
  }, [poster, src]);
  if (!src)
    return (
      <span className="text-xs text-ink-300">
        {!local
          ? "Preview video on the campaign computer"
          : "Choose a video prepared for scenes"}
      </span>
    );
  return (
    <video
      key={src}
      ref={player}
      aria-label={"Poster for " + track.name}
      muted
      playsInline
      disableRemotePlayback
      disablePictureInPicture
      preload="metadata"
      className="pointer-events-none absolute inset-0 size-full"
      style={video ? videoFraming(video) : undefined}
      src={src}
    />
  );
}

// Match the receiver's back-to-front stacking inside the scene-sized wrapper.
export function MediaPreview({ scene, library }: Props) {
  return visibleVideos(scene).map((track) => (
    <div
      key={track.id}
      className="absolute overflow-hidden bg-[#101218]"
      style={layout(track.video.rect)}
    >
      <VideoPoster track={track} library={library} />
      <FrameBorder
        style={backgroundFrame(track, track.video).style}
        {...frameSize(scene.canvas, track.video.rect)}
      />
    </div>
  ));
}

export function AuditionButton({
  preview,
}: {
  preview: ReturnType<typeof useAudition>;
}) {
  const { playing, hasMix, missing, start, stop } = preview;
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-7 w-48 shrink-0 justify-center border border-ink-700 aria-pressed:border-ember-400/60 aria-pressed:text-ember-300 @max-[40rem]/mixer:w-8 @max-[40rem]/mixer:px-0"
      disabled={!playing && (!hasMix || missing)}
      aria-pressed={!!playing}
      title={
        !preview.available
          ? "Reconnect to audition on this device"
          : !hasMix
            ? "The mix needs a track that starts on Show"
            : missing
              ? "Check the missing playback copies in Media"
              : playing
                ? "Stop the private preview"
                : "Listen on this device to tracks set to start on Show"
      }
      onClick={() => (playing ? stop() : start())}
    >
      {playing ? <Square size={12} /> : <Headphones size={13} />}
      <span className="@max-[40rem]/mixer:sr-only">
        {playing ? "Stop audition" : "Audition mix"} · this device
      </span>
    </Button>
  );
}

export function Audition({ scene, library }: Props) {
  const preview = useAudition(scene, library);
  return (
    <>
      {preview.hasMix && <AuditionButton preview={preview} />}
      {preview.error && (
        <p role="alert" className="text-xs text-amber-200">
          {preview.error}
        </p>
      )}
    </>
  );
}
