import { Ellipsis, Play, Scissors, Trash2 } from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import { Button } from "@/components/Button";
import { formatBytes } from "@/features/documents/document-model";
import { approveSceneCut, removeSceneCut, sceneCutUrl } from "@/lib/tauri";

import type { Clip, Cut, Library, Scene } from "./model";
import { useMediaReferences, usedIn } from "./library/use-media-references";
import { copyState } from "./media-list";
import { StateMark } from "./MediaList";
import { canUseCut, clock, cutLabel, type TakeAction } from "./media-model";
import {
  confirmPreparation,
  measurePreview,
  preparePlayback,
  useMediaComplete,
  useMediaWork,
} from "./media-jobs";
import { usePrivatePlayer } from "./private-playback";
import { choice, field } from "./scene-style";

type Action = (job: () => Promise<void>) => void;

/** A bordered button of the copy cards and section header. */
const outline =
  "inline-flex h-7 shrink-0 items-center gap-[5px] whitespace-nowrap rounded-[7px] border border-ink-700 px-2.5 text-ink-100 hover:bg-ink-800 disabled:cursor-not-allowed disabled:opacity-50";

type Props = {
  campaignId: string;
  clip: Clip;
  library: Library;
  draft: Scene;
  original: RefObject<HTMLMediaElement | null>;
  run: Action;
  picker?: TakeAction;
};

export function ClipPreparation({
  campaignId,
  clip,
  library,
  draft,
  original,
  run,
  picker,
}: Props) {
  const audio = clip.audioTracks;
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
  const heading = useId();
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
  const cards = useRef<HTMLUListElement>(null);
  const reveal = useRef<"scroll" | "focus">(undefined);
  const cuts = clip.cuts ?? [];
  // The form for another copy closes once a new copy arrives. A failed or
  // cancelled preparation reopens it with the same settings.
  const [formFor, setFormFor] = useState<number | null>(() =>
    previous && !selected ? cuts.length : null,
  );
  const formOpen = formFor === cuts.length;
  useMediaComplete(campaignId, (result) => {
    if (
      result.selected === clip.id &&
      result.cutId &&
      useMediaWork.getState().preparation?.revision === clip.revision
    ) {
      setPreviewRevision(undefined);
      setSelected(result.cutId);
      reveal.current = "scroll";
    }
  });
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
  // Bring the current copy into view after preparing it, and move focus to
  // it after finding an existing one.
  useEffect(() => {
    const action = reveal.current;
    const card = cards.current?.querySelector<HTMLElement>("[aria-current]");
    if (!action || !card) return;
    reveal.current = undefined;
    card.scrollIntoView({ block: "nearest" });
    if (action === "focus") card.focus({ preventScroll: true });
  });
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

  async function prepare() {
    if (
      !(await confirmPreparation(
        clip.size,
        endMs - startMs,
        video,
        audioTrack !== null,
      ))
    )
      return;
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
          <span className="ml-2 tabular-nums text-ink-400">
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
                    className={field + " tabular-nums"}
                    value={i ? end : start}
                    onChange={(e) => set(e.target.value)}
                  />
                </label>
                <button
                  type="button"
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
        <span className="flex flex-wrap gap-2">
          {existing && (
            <Button
              size="sm"
              onClick={() => {
                original.current?.pause();
                reveal.current = "focus";
                setSelected(existing.id);
                setPreviewRevision(existing.revision);
              }}
            >
              <Play size={13} /> Preview existing copy
            </Button>
          )}
          <Button
            size="sm"
            variant={existing ? "ghost" : "primary"}
            className={existing ? "border border-ink-700" : ""}
            disabled={!valid}
            onClick={prepare}
          >
            <Scissors size={13} />
            Prepare for scenes
          </Button>
        </span>
      </div>
    </div>
  );

  return (
    <section
      aria-labelledby={heading}
      className="space-y-2.5 border-t border-ink-800 pt-3 text-xs"
    >
      <div className="flex min-h-7 flex-wrap items-center gap-2">
        <h4 id={heading} className="text-[13px] font-semibold text-ink-100">
          Playback copies
        </h4>
        {clip.status === "ready" && !!cuts.length && !clip.standalone && (
          <button
            type="button"
            aria-expanded={formOpen}
            className={outline + " ml-auto aria-expanded:border-ember-400"}
            onClick={() => setFormFor(formOpen ? null : cuts.length)}
          >
            <Scissors size={13} aria-hidden />
            Prepare another copy
          </button>
        )}
      </div>
      {clip.standalone && (
        <p className="text-ink-300">
          This came from an adventure pack as a finished copy. To trim it
          differently, import the original recording.
        </p>
      )}
      {clip.status === "ready" &&
        !clip.standalone &&
        (formOpen || !cuts.length) && (
          <div className="space-y-2 rounded-[9px] border border-ink-700 bg-ink-900 p-3">
            {!cuts.length && (
              <p className="text-ink-200">
                No playback copies yet. Prepare one to use this file in scenes.
              </p>
            )}
            {options}
          </div>
        )}
      {!cuts.length && clip.status !== "ready" && (
        <p className="text-ink-300">
          No playback copies. Relink the original to prepare one.
        </p>
      )}
      {!!cuts.length && (
        <ul ref={cards} aria-label="Playback copies" className="space-y-2">
          {cuts.map((c) => (
            <CopyCard
              key={c.id}
              campaignId={campaignId}
              clip={clip}
              cut={c}
              library={library}
              draft={draft}
              original={original}
              current={c === cut}
              elapsedMs={c === cut ? elapsedMs : undefined}
              preview={c === cut && previewRevision === c.revision}
              togglePreview={() => {
                setSelected(c.id);
                setPreviewRevision((current) =>
                  c === cut && current === c.revision ? undefined : c.revision,
                );
              }}
              run={(job) => {
                // Keep this copy current even if revoking access makes a
                // different copy the picker's preferred match.
                setSelected(c.id);
                run(job);
              }}
              picker={picker}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

type CopyProps = Pick<Props, "campaignId" | "clip" | "original"> & { cut: Cut };

/** One playback copy: what it is, its state, its main action and the rest. */
function CopyCard({
  campaignId,
  clip,
  cut,
  library,
  draft,
  original,
  current,
  elapsedMs,
  preview,
  togglePreview,
  run,
  picker,
}: CopyProps &
  Pick<Props, "run" | "picker" | "library" | "draft"> & {
    current: boolean;
    elapsedMs?: number;
    preview: boolean;
    togglePreview: () => void;
  }) {
  const title = useId();
  const usage = useMediaReferences(library, draft, clip.id, cut.id);
  const ready = clip.status === "ready" && cut.status === "ready";
  const canRevoke = cut.approved || cut.previousApproval;
  const usable = !!picker && canUseCut(clip, cut, picker.video);
  const previewing = ready && (canRevoke || usable);
  const previewButton = (
    <button
      type="button"
      className={outline}
      aria-expanded={preview}
      aria-describedby={title}
      {...(!preview && { "aria-label": "Preview copy" })}
      onClick={togglePreview}
    >
      <Play size={12} aria-hidden />
      {preview ? "Hide preview" : "Preview"}
    </button>
  );
  return (
    <li
      data-copy={cut.id}
      aria-current={current || undefined}
      tabIndex={-1}
      className="rounded-[9px] border border-ink-700 bg-ink-850 outline-none focus-visible:ring-2 focus-visible:ring-ember-400 aria-[current]:border-ink-600"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 py-[9px] pr-2.5 pl-3.5">
        <span className="flex min-w-0 flex-1 basis-52 flex-col gap-0.5">
          <span id={title} className="tabular-nums text-[13px] text-ink-100">
            {cutLabel(cut, clip.durationMs)}
          </span>
          <span className="text-[11px] tabular-nums text-ink-400">
            {formatBytes(cut.size)} ·{" "}
            {usage.inUse ? "Used in " + usedIn(usage) : "Not used in any scene"}
            {elapsedMs !== undefined && " · Prepared in " + clock(elapsedMs)}
          </span>
        </span>
        <StateMark state={copyState(clip, cut)} strong className="mr-1.5" />
        {usable && (
          <Button
            size="sm"
            className="h-7"
            aria-describedby={title}
            onClick={() => picker.choose({ clip, cut })}
          >
            {picker.label}
          </Button>
        )}
        {ready && !canRevoke && (
          <button
            type="button"
            aria-describedby={title}
            className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-[7px] border border-ember-400 px-2.5 text-ember-300 hover:bg-ember-500/10 disabled:cursor-not-allowed disabled:opacity-50"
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
          </button>
        )}
        {previewing && previewButton}
        <CopyMenu title={title}>
          {(close) => (
            <ManageCopy
              campaignId={campaignId}
              clip={clip}
              cut={cut}
              canRevoke={!!canRevoke}
              preview={
                ready && !previewing && !preview
                  ? () => {
                      close();
                      togglePreview();
                    }
                  : undefined
              }
              usage={usage}
              run={(job) => {
                close();
                run(job);
              }}
            />
          )}
        </CopyMenu>
      </div>
      {!ready && (
        <p className="border-t border-ink-700 px-3.5 py-2 text-amber-200">
          {cut.status === "settingsChanged" && clip.status === "ready"
            ? "The saved settings no longer match this copy. Prepare another copy to use the new settings."
            : "The original or playback copy changed or is missing. Restore the files or prepare a new copy."}
        </p>
      )}
      {current && picker && cut.approved && ready && !usable && (
        <p className="border-t border-ink-700 px-3.5 py-2 text-amber-200">
          {picker.video
            ? "Choose a video for this layer."
            : "This copy has no sound."}
        </p>
      )}
      {ready && preview && (
        <div className="space-y-2 border-t border-ink-700 p-2.5">
          {!previewing && (
            <button type="button" className={outline} onClick={togglePreview}>
              Hide preview
            </button>
          )}
          <CutPreview
            campaignId={campaignId}
            clip={clip}
            cut={cut}
            original={original}
          />
        </div>
      )}
    </li>
  );
}

/** The card's "more" button and the panel it opens. */
function CopyMenu({
  title,
  children,
}: {
  title: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useId();
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  return (
    <div
      ref={root}
      className="relative"
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          // Close the panel, not Media.
          event.preventDefault();
          setOpen(false);
          button.current?.focus();
        }
      }}
    >
      <button
        ref={button}
        type="button"
        aria-label="Manage copy"
        aria-describedby={title}
        aria-expanded={open}
        aria-controls={open ? panel : undefined}
        className="inline-flex size-7 items-center justify-center rounded-[7px] text-ink-300 hover:bg-ink-800 hover:text-ink-100 aria-expanded:bg-ink-800"
        onClick={() => setOpen(!open)}
      >
        <Ellipsis size={16} aria-hidden />
      </button>
      {open && (
        <div
          id={panel}
          role="group"
          aria-label="Manage copy"
          className="absolute top-full right-0 z-20 mt-1 flex w-[min(17rem,80vw)] flex-col items-stretch gap-2 rounded-lg border border-ink-700 bg-ink-900 p-2.5 text-xs text-ink-300 shadow-xl [&>button]:justify-start"
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

function ManageCopy({
  campaignId,
  clip,
  cut,
  canRevoke,
  preview,
  usage,
  run,
}: Omit<CopyProps, "original"> & {
  canRevoke: boolean;
  preview?: () => void;
  usage: ReturnType<typeof useMediaReferences>;
  run: Action;
}) {
  const [deleting, setDeleting] = useState(false);
  return (
    <>
      {preview && (
        <button type="button" className={outline} onClick={preview}>
          <Play size={12} aria-hidden /> Preview copy
        </button>
      )}
      {canRevoke && (
        <>
          <p>Revoking access interrupts affected screens.</p>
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
        </>
      )}
      {usage.inUse && (
        <p className="wrap-anywhere">
          {usage.description}
          {usage.trashReferences.length > 0 &&
            " Restore the deleted scene to remove its track."}
        </p>
      )}
      {deleting ? (
        <div className="flex flex-wrap justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={() => setDeleting(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="danger"
            disabled={usage.inUse}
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
        <Button
          size="sm"
          variant="danger"
          disabled={usage.inUse}
          onClick={() => setDeleting(true)}
          title={
            usage.inUse
              ? "Remove this copy from scenes before deleting"
              : undefined
          }
        >
          <Trash2 size={12} /> Delete copy
        </Button>
      )}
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
              type="button"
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
