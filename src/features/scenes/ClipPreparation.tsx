import { CheckCircle2, Play, Scissors, Trash2 } from "lucide-react";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

import { Button } from "@/components/Button";
import { formatBytes } from "@/features/documents/document-model";
import { approveSceneCut, removeSceneCut, sceneCutUrl } from "@/lib/tauri";

import type { Clip, Cut, Scene } from "./model";
import { canUseCut, clock, cutLabel, type TakeAction } from "./media-model";
import {
  measurePreview,
  preparePlayback,
  useMediaComplete,
  useMediaWork,
} from "./media-jobs";
import { usePrivatePlayer } from "./private-playback";
import { choice, field } from "./scene-style";

type Action = (job: () => Promise<void>) => void;

function copyStatus(cut: Cut) {
  if (cut.status === "settingsChanged") return "Settings changed";
  if (cut.status !== "ready") return cut.status;
  return cut.approved ? "Ready" : "Private";
}

type Props = {
  campaignId: string;
  clip: Clip;
  scenes: Scene[];
  draft: Scene;
  original: RefObject<HTMLMediaElement | null>;
  run: Action;
  picker?: TakeAction;
};

export function ClipPreparation({
  campaignId,
  clip,
  scenes,
  draft,
  original,
  run,
  picker,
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
  const [fast, setFast] = useState(previous?.allowRemux ?? true);
  const fastHelp = useId();
  // Keep the disclosure independent of partial numeric input. Clearing an
  // end time and typing its first valid digit must not collapse the field.
  const [trimOpen, setTrimOpen] = useState(
    !!previous || clip.durationMs > 14_400_000,
  );
  const [selected, setSelected] = useState(() => {
    const { campaignId: owner, result } = useMediaWork.getState();
    return previous && owner === campaignId && result?.selected === clip.id
      ? result.cutId
      : undefined;
  });
  const [previewRevision, setPreviewRevision] = useState<string>();
  const copyPanel = useRef<HTMLDivElement>(null);
  useMediaComplete(campaignId, (result) => {
    if (
      result.selected === clip.id &&
      result.cutId &&
      useMediaWork.getState().preparation?.revision === clip.revision
    ) {
      setPreviewRevision(undefined);
      setSelected(result.cutId);
    }
  });
  const cuts = clip.cuts ?? [];
  const cut =
    cuts.find((c) => c.id === selected) ??
    (picker && cuts.find((c) => canUseCut(clip, c, picker.video))) ??
    cuts[0];
  const elapsedMs = useMediaWork((s) =>
    previous &&
    cut &&
    s.result?.cutId === cut.id &&
    s.result.cutRevision === cut.revision
      ? s.result.elapsedMs
      : undefined,
  );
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
  const trimmed = startMs !== 0 || endMs !== clip.durationMs;
  const wholeVideo = valid && video && !trimmed;
  // Rust verifies the source and settings. Prefer a usable match, but
  // allow private copies to be previewed without granting screen access.
  const matches = (c: Cut) =>
    c.status === "ready" &&
    (!c.previousApproval || c.approved) &&
    ((wholeVideo && fast) || (!c.remuxedVideo && !c.remuxedAudio)) &&
    c.video === video &&
    c.startMs === startMs &&
    c.endMs === endMs &&
    c.audioTrack === audioTrack;
  const existing =
    valid &&
    clip.status === "ready" &&
    (cuts.find((c) => c.approved && matches(c)) ?? cuts.find(matches));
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
      ...(wholeVideo && { allowRemux: fast }),
    });
  }

  const options = (
    <div className="space-y-2">
      <details
        open={trimOpen}
        onToggle={(event) => setTrimOpen(event.currentTarget.open)}
        className="space-y-2"
      >
        <summary className="cursor-pointer text-ink-200">
          {clip.extension === "mp4" ? "Trim & soundtrack" : "Trim audio"}
          <span className="ml-2 text-ink-400">
            {valid
              ? trimmed
                ? clock(startMs) + " – " + clock(endMs)
                : "Full clip"
              : "Up to 4 hours"}
            {clip.extension === "mp4" &&
              (stream < 0 ? " · Silent" : " · Audio " + (stream + 1))}
          </span>
        </summary>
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
        {clip.extension === "mp4" && (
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
      </details>
      {wholeVideo && (
        <div className="space-y-1">
          <label className="flex items-center gap-2 text-ink-100">
            <input
              type="checkbox"
              checked={fast}
              onChange={(e) => setFast(e.target.checked)}
              aria-describedby={fastHelp}
            />
            Use fast preparation
          </label>
          <p id={fastHelp} className="text-ink-300">
            Compatible full videos can reuse compressed picture and sound,
            including embedded information. Untick to convert for greater
            privacy or older screens.
          </p>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={valid ? "text-ink-300" : "text-amber-200"}>
          {valid
            ? "The original file stays private."
            : endMs - startMs > 14_400_000
              ? "Trim to four hours or less."
              : "Check the start and end times."}
        </span>
        {existing && (
          <Button
            size="sm"
            onClick={() => {
              original.current?.pause();
              setSelected(existing.id);
              setPreviewRevision(existing.revision);
              copyPanel.current?.focus();
            }}
          >
            <Play size={13} /> Preview existing copy
          </Button>
        )}
        <Button
          size="sm"
          variant={existing ? "ghost" : "primary"}
          disabled={!valid}
          onClick={prepare}
        >
          <Scissors size={13} />
          Prepare for scenes
        </Button>
      </div>
    </div>
  );

  return (
    <div className="space-y-3 border-t border-ink-700 pt-3 text-xs">
      {cut && (
        <div ref={copyPanel} tabIndex={-1} className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-ink-100">Playback copy</span>
            {elapsedMs !== undefined && (
              <span className="tabular-nums text-ink-300">
                Prepared in {clock(elapsedMs)}
              </span>
            )}
            {clip.status === "ready" &&
              (cut.status === "ready" || cut.status === "settingsChanged") &&
              (cut.approved ? (
                <span
                  role="status"
                  className="flex items-center gap-1 text-emerald-300"
                >
                  <CheckCircle2 size={13} />
                  Ready for scenes
                </span>
              ) : (
                <span className="text-ink-300">{copyStatus(cut)}</span>
              ))}
          </div>
          {cuts.length > 1 ? (
            <select
              aria-label="Playback copy"
              className={field}
              value={cut.id}
              onChange={(e) => {
                setPreviewRevision(undefined);
                setSelected(e.target.value);
              }}
            >
              {cuts.map((c) => (
                <option key={c.id} value={c.id}>
                  {cutLabel(c, clip.durationMs)} · {copyStatus(c)}
                </option>
              ))}
            </select>
          ) : (
            <p className="tabular-nums text-ink-300">
              {cutLabel(cut, clip.durationMs)} · {formatBytes(cut.size)}
            </p>
          )}
          <CutActions
            key={
              cut.id + cut.revision + clip.revision + cut.status + clip.status
            }
            campaignId={campaignId}
            clip={clip}
            cut={cut}
            original={original}
            preview={previewRevision === cut.revision}
            togglePreview={() =>
              setPreviewRevision((current) =>
                current === cut.revision ? undefined : cut.revision,
              )
            }
            run={(job) => {
              // Keep the current copy selected even if revoking access makes
              // a different copy the picker's preferred match.
              setSelected(cut.id);
              run(job);
            }}
            picker={picker}
            inUse={!!usedBy.length || !!staged}
          />
          {(usedBy.length > 0 || staged) && (
            <p className="wrap-anywhere text-ink-300">
              {usedBy.length > 0 &&
                "Used in " +
                  usedBy.map((s) => "“" + s.name + "”").join(", ") +
                  "."}
              {staged && " In the open draft."}
            </p>
          )}
        </div>
      )}
      {clip.status === "ready" &&
        (cut ? (
          <details
            key={cuts.length}
            className="space-y-2"
            open={!!previous && !selected}
          >
            <summary className="cursor-pointer text-ink-200">
              Prepare another copy
            </summary>
            {options}
          </details>
        ) : (
          options
        ))}
    </div>
  );
}

type CopyProps = Pick<Props, "campaignId" | "clip" | "original"> & { cut: Cut };

function CutActions({
  campaignId,
  clip,
  cut,
  original,
  run,
  inUse,
  picker,
  preview,
  togglePreview,
}: CopyProps &
  Pick<Props, "run" | "picker"> & {
    inUse: boolean;
    preview: boolean;
    togglePreview: () => void;
  }) {
  const [deleting, setDeleting] = useState(false);
  const ready = clip.status === "ready" && cut.status === "ready";
  const canRevoke = cut.approved || cut.previousApproval;
  return (
    <>
      {ready ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={preview}
            className="border border-ink-700"
            onClick={togglePreview}
          >
            <Play size={13} /> {preview ? "Hide preview" : "Preview copy"}
          </Button>
          {picker && canUseCut(clip, cut, picker.video) && (
            <Button
              size="sm"
              className="ml-auto"
              onClick={() => picker.choose({ clip, cut })}
            >
              {picker.label}
            </Button>
          )}
          {picker && cut.approved && !canUseCut(clip, cut, picker.video) && (
            <span className="text-amber-200">
              {picker.video
                ? "Choose a video for this layer."
                : "This copy has no sound."}
            </span>
          )}
          {!canRevoke && (
            <Button
              size="sm"
              className="ml-auto"
              onClick={() =>
                run(() =>
                  approveSceneCut(
                    campaignId,
                    clip.id,
                    cut.id,
                    cut.revision,
                    true,
                  ),
                )
              }
            >
              Enable for scenes
            </Button>
          )}
        </div>
      ) : cut.status === "settingsChanged" ? (
        <p className="text-amber-200">
          The saved settings no longer match this copy. Prepare another copy to
          use the new settings.
        </p>
      ) : (
        <p className="text-amber-200">
          The original or playback copy changed or is missing. Restore the files
          or prepare a new copy.
        </p>
      )}
      {ready && preview && (
        <CutPreview
          campaignId={campaignId}
          clip={clip}
          cut={cut}
          original={original}
        />
      )}
      <details
        className="space-y-2 text-ink-300"
        onToggle={(e) => {
          if (!e.currentTarget.open) setDeleting(false);
        }}
      >
        <summary className="cursor-pointer">Manage copy</summary>
        {clip.cuts && clip.cuts.length > 1 && <p>{formatBytes(cut.size)}</p>}
        {canRevoke && <p>Revoking access interrupts affected screens.</p>}
        {deleting ? (
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setDeleting(false)}
            >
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
          <div className="flex flex-wrap items-center justify-between gap-2">
            {canRevoke && (
              <Button
                size="sm"
                variant="danger"
                onClick={() =>
                  run(() =>
                    approveSceneCut(
                      campaignId,
                      clip.id,
                      cut.id,
                      cut.revision,
                      false,
                    ),
                  )
                }
              >
                Revoke screen access
              </Button>
            )}
            <Button
              size="sm"
              variant="danger"
              disabled={inUse}
              onClick={() => setDeleting(true)}
              title={
                inUse
                  ? "Remove this copy from scenes before deleting"
                  : undefined
              }
            >
              <Trash2 size={12} /> Delete copy
            </Button>
          </div>
        )}
        <p className="text-ink-400">
          Remove all playback copies before deleting the original.
        </p>
      </details>
    </>
  );
}

function CutPreview({ campaignId, clip, cut, original }: CopyProps) {
  const [failed, setFailed] = useState(false);
  const player = useRef<HTMLMediaElement | null>(null);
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
    "aria-label": "Preview prepared " + stream,
    src: sceneCutUrl(campaignId, clip.id, cut.id, cut.revision, stream),
    onPlay: () => original.current?.pause(),
    onError: () => setFailed(true),
    ref: (node: HTMLMediaElement | null) => {
      player.current = node;
    },
  };
  return (
    <div className="space-y-2">
      {cut.video && cut.audioTrack !== null && (
        <div className="flex items-center gap-1">
          {(["video", "audio"] as const).map((s) => (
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
            </button>
          ))}
        </div>
      )}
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
    </div>
  );
}
