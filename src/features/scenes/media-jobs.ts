import { useEffectEvent, useLayoutEffect } from "react";
import { create } from "zustand";

import { formatBytes } from "@/features/documents/document-model";
import { confirmAction } from "@/lib/confirm";
import {
  errorMessage,
  importSceneMedia,
  pickSceneMedia,
  prepareSceneClip,
  sceneImportSize,
  type ClipPreparationRequest,
  type YouTubeImportRequest,
  type YouTubeProgress,
} from "@/lib/tauri";

// Match WARN_BYTES in storage/scenes/clips/youtube.rs.
const largeMedia = 2 * 1024 ** 3;

export async function confirmPreparation(
  bytes: number,
  durationMs: number,
  video: boolean,
  audio: boolean,
) {
  // The encoder snapshots the full source even for trims. Its target
  // bitrates are in kbit/s (encode.rs). Remuxed tracks can differ greatly.
  const estimate = (durationMs * ((video ? 3000 : 0) + (audio ? 160 : 0))) / 8;
  if (bytes < largeMedia && estimate < largeMedia) return true;
  return confirmAction(
    "Prepare a playback copy?\n\n" +
      `The campaign drive needs space for a temporary copy of the entire original (${formatBytes(bytes)}) plus the playback copy. ` +
      (estimate >= largeMedia
        ? `If converted, the playback copy could be around ${formatBytes(estimate)}. `
        : "") +
      "Preparation may take a while. You can keep working and cancel it from Media.",
  );
}

function confirmDownload(bytes: number) {
  return confirmAction(
    (bytes
      ? `Download ${formatBytes(bytes)} from YouTube?`
      : "The YouTube download size is unknown. Continue?") +
      "\n\nThe download and conversion may take a while. Leave space for both the temporary download and the private campaign file. You can cancel from Media.",
  );
}

type Preparation = {
  kind: "prepare";
  number: 1;
  audio: boolean;
  video: boolean;
  allowRemux: boolean;
  startedAt: number;
};

export type Progress =
  | {
      kind: "file";
      number: number;
      total: number;
      name: string;
      percent: number;
      startedAt: number;
    }
  | { kind: "youtube"; number: 1; transfer: YouTubeProgress; startedAt: number }
  | (Preparation & { percent: number });

const stageOrder = { connecting: 0, downloading: 1, converting: 2, saving: 3 };

function advance(
  progress: Progress,
  update: number | YouTubeProgress,
): Progress | undefined {
  if (progress.kind !== "youtube") {
    if (typeof update === "number" && update > progress.percent)
      return { ...progress, percent: update };
    return;
  }
  if (typeof update === "number") return;
  const last = progress.transfer;
  if (stageOrder[update.stage] < stageOrder[last.stage]) return;
  if (
    last.stage === "downloading" &&
    update.stage === "downloading" &&
    update.bytes < last.bytes
  )
    return;
  if (
    last.stage === "converting" &&
    update.stage === "converting" &&
    update.processedMs < last.processedMs
  )
    return;
  if (
    last.stage === "saving" &&
    update.stage === "saving" &&
    update.percent < last.percent
  )
    return;
  return { ...progress, transfer: update };
}

// Keep these ranges in step with storage/scenes/clips/encode.rs. A silent
// video skips the audio pass and an audio-only copy needs no poster.
export function preparationStage(item: Preparation, percent: number) {
  if (percent < 10) return "Checking original";
  if (percent >= 99) return "Saving playback copy";
  if (percent >= 98) return "Verifying original";
  if (item.video && percent >= 97) return "Creating poster";
  // The host can convert either stream after inspecting the source.
  if (item.allowRemux)
    return item.audio ? "Preparing video and audio" : "Preparing video";
  if (item.audio && (!item.video || percent < 30))
    return percent < (item.video ? 26 : 95)
      ? "Encoding audio"
      : "Checking audio";
  return percent < 95 ? "Encoding video" : "Checking video";
}

// The local performance timeline holds one sample per operation, with no
// paths or IDs. An older WebView must still open the copy after saving it.
function measurePlayback(
  name:
    | "Playback preparation"
    | `Playback preview ${"metadata" | "start"} · ${"video" | "audio"}`,
  options: PerformanceMeasureOptions,
) {
  try {
    performance.clearMeasures(name);
    performance.measure(name, options);
  } catch {
    // Some WebViews only support named marks as a measure's start and end.
  }
}

// A metadata-only preload can wait for Play before fetching the first sample.
// Keep the two intervals independent and discard both with this player.
export function measurePreview(
  player: HTMLMediaElement,
  stream: "video" | "audio",
) {
  const lifetime = new AbortController();
  const options = { signal: lifetime.signal };
  let loading: number | undefined;
  let starting: number | undefined;
  const load = () => {
    loading = performance.now();
  };
  const metadata = () => {
    if (loading === undefined) return;
    measurePlayback(`Playback preview metadata · ${stream}`, {
      start: loading,
    });
    loading = undefined;
  };
  const play = () => {
    starting = performance.now();
  };
  const playing = () => {
    // A seek or rebuffer can emit playing without a new play request.
    if (starting === undefined || player.paused) return;
    measurePlayback(`Playback preview start · ${stream}`, { start: starting });
    starting = undefined;
  };
  const cancel = () => {
    starting = undefined;
  };
  player.addEventListener("loadstart", load, options);
  player.addEventListener("loadedmetadata", metadata, options);
  player.addEventListener("play", play, options);
  player.addEventListener("playing", playing, options);
  player.addEventListener("pause", cancel, options);
  player.addEventListener("error", cancel, options);
  return () => lifetime.abort();
}

interface Result {
  message: string;
  errors: string[];
  selected?: string;
  cutId?: string;
  cutRevision?: string;
  elapsedMs?: number;
}

interface MediaWork {
  campaignId?: string;
  active?: { controller: AbortController; done: Promise<Result | undefined> };
  cancelling?: boolean;
  preparation?: ClipPreparationRequest;
  progress?: Progress;
  result?: Result;
}

// The queue belongs to the open campaign, not a particular Media dialog.
// Paths and URLs stay in the running task. Keep the trim for retries.
export const useMediaWork = create<MediaWork>(() => ({}));

export function mediaBusy(work = useMediaWork.getState()) {
  return !!work.active;
}

// The editor and any open preview react once to completion, never to each
// progress tick. A newly opened dialog reads the same result on mount.
export function useMediaComplete(
  campaignId: string | undefined,
  complete: (result: Result) => void,
) {
  const notify = useEffectEvent(complete);
  useLayoutEffect(() => {
    if (!campaignId) return;
    return useMediaWork.subscribe((work, previous) => {
      if (
        work.campaignId === campaignId &&
        work.result &&
        work.result !== previous.result
      )
        notify(work.result);
    });
  }, [campaignId]);
}

export function clearMediaResult() {
  if (!mediaBusy()) useMediaWork.setState({}, true);
}

export function cancelMediaWork() {
  const { active } = useMediaWork.getState();
  if (!active || active.controller.signal.aborted) return;
  useMediaWork.setState({ cancelling: true });
  active.controller.abort();
}

export async function stopMediaWorkForExit() {
  const { active } = useMediaWork.getState();
  if (!active) return true;
  if (
    !active.controller.signal.aborted &&
    !(await confirmAction(
      "Cancel the current media task and close? Files already imported will be kept.",
    ))
  )
    return false;
  cancelMediaWork();
  await active.done;
  return !mediaBusy();
}

export function resetMediaWork() {
  cancelMediaWork();
  // Discard the previous campaign's status, but keep the job slot until the
  // native worker actually finishes cancelling and removes its temporary files.
  useMediaWork.setState(({ active }) => ({ active }), true);
}

type StartItem = (
  item: Progress,
) => (update: number | YouTubeProgress) => boolean;

function runMediaWork(
  campaignId: string,
  run: (
    signal: AbortSignal,
    startItem: StartItem,
  ) => Promise<Result | undefined>,
  preparation?: ClipPreparationRequest,
) {
  if (mediaBusy()) return;
  const controller = new AbortController();
  const { signal } = controller;
  const startItem: StartItem = (item) => {
    useMediaWork.setState({ progress: item });
    return (update) => {
      const { active, progress: current } = useMediaWork.getState();
      // Old IPC messages must never rewind the next file or a later job.
      if (
        signal.aborted ||
        active?.controller !== controller ||
        current?.number !== item.number
      )
        return false;
      const next = advance(current, update);
      if (!next) return false;
      useMediaWork.setState({ progress: next });
      return true;
    };
  };
  const done = Promise.resolve().then(async () => {
    let result: Result | undefined;
    try {
      signal.throwIfAborted();
      result = await run(signal, startItem);
    } catch (err) {
      result = signal.aborted
        ? {
            message: preparation ? "Preparation cancelled" : "Import cancelled",
            errors: [],
          }
        : { message: "", errors: [errorMessage(err)] };
    } finally {
      const current = useMediaWork.getState();
      if (current.active?.controller === controller)
        useMediaWork.setState(
          current.campaignId === campaignId
            ? { campaignId, result, preparation }
            : {},
          true,
        );
    }
    return result;
  });
  useMediaWork.setState(
    { campaignId, active: { controller, done }, preparation },
    true,
  );
  return done;
}

export function importMedia(
  campaignId: string,
  selection?: string[] | YouTubeImportRequest,
  relinkId?: string,
) {
  return runMediaWork(campaignId, async (signal, startItem) => {
    const input = selection ?? (await pickSceneMedia());
    const files = Array.isArray(input) ? input : [input];
    if (!files.length || signal.aborted) return;
    if (relinkId && files.length !== 1)
      throw new Error("Choose one file to relink.");
    if (Array.isArray(input)) {
      const bytes = await sceneImportSize(campaignId, input);
      if (signal.aborted) return;
      if (
        bytes >= largeMedia &&
        !(await confirmAction(
          `${relinkId ? "Relink" : "Import"} ${files.length === 1 ? "this file" : files.length + " files"} (${formatBytes(bytes)})?\n\n` +
            "Copying these files into the campaign can take a while. Check the free space on the campaign drive. Preparing playback copies later needs additional space.",
        ))
      )
        return;
    }
    const errors: string[] = [];
    let selected: string | undefined;
    let reused = 0;
    let added = 0;
    for (const [index, source] of files.entries()) {
      if (signal.aborted) break;
      const local = typeof source === "string";
      const name = local
        ? source.split(/[\\/]/).pop() || "File"
        : "YouTube import";
      const startedAt = performance.now();
      const report = startItem(
        local
          ? {
              kind: "file",
              name,
              number: index + 1,
              total: files.length,
              percent: 0,
              startedAt,
            }
          : {
              kind: "youtube",
              number: 1,
              transfer: { stage: "connecting" },
              startedAt,
            },
      );
      try {
        let file = await importSceneMedia(
          campaignId,
          source,
          signal,
          report,
          relinkId,
        );
        if ("confirmDownload" in file) {
          if (
            local ||
            signal.aborted ||
            !(await confirmDownload(file.confirmDownload)) ||
            signal.aborted
          )
            return;
          file = await importSceneMedia(
            campaignId,
            { ...source, confirmedDownloadBytes: file.confirmDownload },
            signal,
            report,
          );
          if ("confirmDownload" in file)
            throw new Error(
              "The download size changed. Try importing again to review the new size.",
            );
        }
        selected = file.id;
        if (file.duplicate) reused++;
        else added++;
      } catch (err) {
        if (!signal.aborted) errors.push(name + " — " + errorMessage(err));
      }
    }
    // A late cancel cannot undo a file the host already committed.
    const cancelled =
      signal.aborted && added + reused + errors.length < files.length;
    const message = [
      cancelled && "Import cancelled",
      added && (relinkId ? "File relinked" : added + " imported"),
      reused &&
        (reused === 1 ? "1 duplicate reused" : reused + " duplicates reused"),
    ]
      .filter(Boolean)
      .join(" · ");
    return { message, errors, selected };
  });
}

export function preparePlayback(
  campaignId: string,
  video: boolean,
  request: ClipPreparationRequest,
) {
  const startedAt = performance.now();
  return runMediaWork(
    campaignId,
    async (signal, startItem) => {
      const item: Preparation = {
        kind: "prepare",
        number: 1,
        audio: request.audioTrack !== null,
        video,
        allowRemux: request.allowRemux === true,
        startedAt,
      };
      const report = startItem({ ...item, percent: 0 });
      // Measure the stages as observed by the UI, including IPC.
      const durations: Record<string, number> = {};
      let stage = preparationStage(item, 0);
      let since = startedAt;
      const cut = await prepareSceneClip(campaignId, request, signal, (p) => {
        if (!report(p)) return;
        const next = preparationStage(item, p);
        if (next === stage) return;
        const now = performance.now();
        durations[stage] = Math.round(now - since);
        since = now;
        stage = next;
      });
      const end = performance.now();
      durations[stage] = Math.round(end - since);
      measurePlayback("Playback preparation", {
        start: startedAt,
        end,
        detail: durations,
      });
      return {
        message: cut.approved ? "Ready for scenes" : "Playback copy saved",
        errors: [],
        selected: request.id,
        cutId: cut.id,
        cutRevision: cut.revision,
        elapsedMs: Math.round(end - startedAt),
      };
    },
    request,
  );
}
