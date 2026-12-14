import { Check, Scissors, Trash2 } from "lucide-react";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";

import { Button } from "@/components/Button";
import { formatBytes } from "@/features/documents/document-model";
import { approveSceneCut, removeSceneCut, sceneCutUrl } from "@/lib/tauri";

import type { Clip, Cut, Scene } from "./model";
import { clock, cutLabel } from "./media-model";
import {
  measurePreview,
  preparePlayback,
  useMediaComplete,
  useMediaWork,
} from "./media-jobs";
import { usePrivatePlayer } from "./private-playback";
import { choice, field } from "./scene-style";

type Action = (job: () => Promise<void>) => void;
type Props = {
  campaignId: string;
  clip: Clip;
  scenes: Scene[];
  draft: Scene;
  original: RefObject<HTMLMediaElement | null>;
  run: Action;
};

export function ClipPreparation({
  campaignId,
  clip,
  scenes,
  draft,
  original,
  run,
}: Props) {
  const audio =
    clip.audioTracks ??
    Number(clip.extension !== "mp4" || clip.codec.includes("AAC"));
  const previous = useMediaWork((s) =>
    s.campaignId === campaignId &&
    s.preparation?.id === clip.id &&
    s.preparation.revision === clip.revision
      ? s.preparation
      : undefined,
  );
  const [stream, setStream] = useState(
    previous ? (previous.audioTrack ?? -1) : audio ? 0 : -1,
  );
  const [start, setStart] = useState(String((previous?.startMs ?? 0) / 1000));
  const [end, setEnd] = useState(
    String((previous?.endMs ?? clip.durationMs) / 1000),
  );
  const [selected, setSelected] = useState(() => {
    const { campaignId: owner, result } = useMediaWork.getState();
    return previous && owner === campaignId && result?.selected === clip.id
      ? result.cutId
      : undefined;
  });
  useMediaComplete(campaignId, (result) => {
    if (
      result.selected === clip.id &&
      result.cutId &&
      useMediaWork.getState().preparation?.revision === clip.revision
    )
      setSelected(result.cutId);
  });
  const cuts = clip.cuts ?? [];
  const cut = cuts.find((c) => c.id === selected) ?? cuts[0];
  const startMs = Math.round(Number(start) * 1000);
  const endMs = Math.round(Number(end) * 1000);
  const audioTrack = stream < 0 ? null : stream;
  const video = clip.extension === "mp4";
  const valid =
    !!start &&
    !!end &&
    startMs >= 0 &&
    endMs > startMs &&
    endMs <= clip.durationMs &&
    endMs - startMs <= 14_400_000;
  // Rust checks each ready cut against this clip's source digest. Selecting
  // it still opens the revision-bound player and never changes approval.
  const existing =
    valid &&
    clip.status === "ready" &&
    cuts.find(
      (c) =>
        c.status === "ready" &&
        // An edited record can still reference intact media from a different cut.
        (!c.previousApproval || c.approved) &&
        c.video === video &&
        c.startMs === startMs &&
        c.endMs === endMs &&
        c.audioTrack === audioTrack,
    );
  const copyPicker = useRef<HTMLSelectElement>(null);
  const inUse = (scene: Scene) =>
    scene.tracks?.some((t) => t.clipId === clip.id && t.cutId === cut?.id);
  const usedBy = scenes.filter(inUse);
  const staged = inUse(draft);

  function prepare() {
    original.current?.pause();
    void preparePlayback(campaignId, video, {
      id: clip.id,
      revision: clip.revision,
      startMs,
      endMs,
      audioTrack,
    });
  }

  return (
    <div className="space-y-3 border-t border-ink-700 pt-3 text-xs">
      {clip.status === "ready" && (
        <details open={!cuts.length} className="space-y-2">
          <summary className="cursor-pointer font-semibold text-ink-100">
            Prepare a playback copy
          </summary>
          <p>
            Choose up to four hours to share. The original stays private.
            Screens can play the picture and sound separately. You can reuse one
            copy across scenes.
          </p>
          <div className="grid grid-cols-2 gap-2">
            {["Start", "End"].map((name, i) => {
              const set = i ? setEnd : setStart;
              return (
                <div key={name}>
                  <label className="space-y-1">
                    <span>{name} in seconds</span>
                    <input
                      type="number"
                      min="0"
                      max={clip.durationMs / 1000}
                      step="0.001"
                      className={field}
                      value={i ? end : start}
                      onChange={(e) => set(e.target.value)}
                    />
                  </label>
                  <button
                    className="mt-1 text-ember-300"
                    aria-label={"Set " + name.toLowerCase() + " from playhead"}
                    onClick={() =>
                      set(
                        String(
                          Math.min(
                            Math.round(
                              (original.current?.currentTime ?? 0) * 1000,
                            ),
                            clip.durationMs,
                          ) / 1000,
                        ),
                      )
                    }
                  >
                    Use playhead
                  </button>
                </div>
              );
            })}
          </div>
          {video && (
            <label className="block space-y-1">
              <span>Soundtrack</span>
              <select
                value={stream}
                className={field}
                onChange={(e) => setStream(Number(e.target.value))}
              >
                <option value={-1}>Silent video</option>
                {Array.from({ length: audio }, (_, index) => (
                  <option key={index} value={index}>
                    Audio track {index + 1}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className={valid ? "text-ink-300" : "text-amber-200"}>
              {valid
                ? clock(endMs - startMs) + " selected"
                : "Check the start and end times."}
            </span>
            {existing && (
              <Button
                size="sm"
                onClick={() => {
                  original.current?.pause();
                  setSelected(existing.id);
                  copyPicker.current?.focus();
                }}
              >
                Review existing copy
              </Button>
            )}
            <Button
              size="sm"
              variant={existing ? "ghost" : "primary"}
              disabled={!valid}
              onClick={prepare}
            >
              <Scissors size={13} />
              {existing ? "Prepare another copy" : "Prepare copy"}
            </Button>
          </div>
        </details>
      )}
      {cut && (
        <>
          <label className="block space-y-1">
            <span>Playback copies · {cuts.length}</span>
            <select
              ref={copyPicker}
              aria-label="Playback copy"
              className={field}
              value={cut.id}
              onChange={(e) => setSelected(e.target.value)}
            >
              {cuts.map((c) => (
                <option key={c.id} value={c.id}>
                  {cutLabel(c)} ·{" "}
                  {c.status !== "ready"
                    ? c.status
                    : c.approved
                      ? "Approved"
                      : "Private"}
                </option>
              ))}
            </select>
          </label>
          <CutReview
            key={
              cut.id + cut.revision + clip.revision + cut.status + clip.status
            }
            campaignId={campaignId}
            clip={clip}
            cut={cut}
            original={original}
            run={run}
            inUse={!!usedBy.length || !!staged}
          />
          <p className="text-ink-300">
            {usedBy.length
              ? "Used in " +
                usedBy.map((s) => "“" + s.name + "”").join(", ") +
                "."
              : "No saved scenes use this copy."}
            {staged && " This copy is in Prepare."}
          </p>
        </>
      )}
    </div>
  );
}

function CutReview({
  campaignId,
  clip,
  cut,
  run,
  original,
  inUse,
}: Pick<Props, "campaignId" | "clip" | "run" | "original"> & {
  cut: Cut;
  inUse: boolean;
}) {
  const [deleting, setDeleting] = useState(false);
  const [heard, setHeard] = useState(false);
  const [seen, setSeen] = useState(false);
  const [failed, setFailed] = useState(false);
  const player = useRef<HTMLMediaElement | null>(null);
  const ready = clip.status === "ready" && cut.status === "ready";
  const canRevoke = cut.approved || cut.previousApproval;
  const reviewed = (!cut.video || seen) && (cut.audioTrack === null || heard);
  const [stream, setStream] = useState<"video" | "audio">(
    cut.video ? "video" : "audio",
  );
  usePrivatePlayer(player, stream);
  useLayoutEffect(() => {
    const node = player.current;
    if (!node) return;
    const stopMeasuring = measurePreview(node, stream);
    const source = original.current;
    const stop = () => node.pause();
    source?.addEventListener("play", stop);
    return () => {
      stopMeasuring();
      source?.removeEventListener("play", stop);
    };
  }, [original, stream]);
  const controls = {
    controls: true,
    controlsList: "nodownload noremoteplayback",
    disableRemotePlayback: true,
    preload: "metadata" as const,
    "aria-label": "Review prepared " + stream,
    src: ready
      ? sceneCutUrl(campaignId, clip.id, cut.id, cut.revision, stream)
      : undefined,
    onPlay: () => original.current?.pause(),
    onPlaying: () => (stream === "audio" ? setHeard(true) : setSeen(true)),
    onError: () => setFailed(true),
    ref: (node: HTMLMediaElement | null) => {
      player.current = node;
    },
  };
  return (
    <>
      {ready && (
        <>
          <div className="flex items-center gap-1">
            {cut.video &&
              cut.audioTrack !== null &&
              (["video", "audio"] as const).map((s) => (
                <button
                  key={s}
                  className={choice}
                  aria-pressed={stream === s}
                  onClick={() => {
                    player.current?.pause();
                    setStream(s);
                    setFailed(false);
                  }}
                >
                  {s === "video" ? "Picture" : "Sound"}
                  {(s === "video" ? seen : heard) && <Check size={12} />}
                </button>
              ))}
            <span className="ml-auto text-ink-300">
              {formatBytes(cut.size)}
            </span>
          </div>
          {stream === "video" ? (
            <video
              {...controls}
              className="h-44 w-full rounded-lg bg-ink-950"
              playsInline
              disablePictureInPicture
            />
          ) : (
            <audio {...controls} className="w-full" />
          )}
          {failed && (
            <p role="alert" className="text-red-300">
              This device could not play the prepared copy.
            </p>
          )}
          {!canRevoke && (
            <p>
              {cut.video && cut.audioTrack !== null
                ? "Play both Picture and Sound. "
                : "Play the prepared copy. "}
              Check everything in the cut before approving it for screens.
            </p>
          )}
        </>
      )}
      {!ready && (
        <p className="text-amber-200">
          The original or prepared copy changed or is missing. Check the files
          before sharing again.
        </p>
      )}
      {deleting ? (
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={() => setDeleting(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="danger"
            disabled={inUse}
            onClick={() =>
              run(() =>
                removeSceneCut(campaignId, clip.id, cut.id, cut.revision),
              )
            }
          >
            Delete playback copy permanently
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap justify-between gap-2">
          <Button
            size="sm"
            variant="danger"
            disabled={inUse}
            onClick={() => setDeleting(true)}
            title={
              inUse ? "Remove this copy from scenes before deleting" : undefined
            }
          >
            <Trash2 size={12} />
            Delete copy
          </Button>
          <Button
            size="sm"
            variant={canRevoke ? "danger" : "primary"}
            disabled={!canRevoke && (!ready || !reviewed || failed)}
            onClick={() =>
              run(() =>
                approveSceneCut(
                  campaignId,
                  clip.id,
                  cut.id,
                  cut.revision,
                  !canRevoke,
                ),
              )
            }
          >
            {canRevoke ? "Revoke screen access" : "Approve for screens"}
          </Button>
        </div>
      )}
      {canRevoke && <p>Revoking access interrupts affected screens.</p>}
    </>
  );
}
