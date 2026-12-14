import { useEffectEvent, useLayoutEffect } from "react";
import { create } from "zustand";

import {
  errorMessage,
  importSceneMedia,
  pickSceneMedia,
  prepareSceneClip,
  type ClipPreparationRequest,
  type YouTubeImportRequest,
} from "@/lib/tauri";

export interface Progress {
  kind: "file" | "youtube" | "prepare";
  name: string;
  number: number;
  total: number;
  percent: number;
}

interface Result {
  message: string;
  errors: string[];
  selected?: string;
  cutId?: string;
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
    !window.confirm(
      "Cancel the current media task and close? Files already imported will be kept.",
    )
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

type StartItem = (item: Omit<Progress, "percent">) => (percent: number) => void;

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
    useMediaWork.setState({ progress: { ...item, percent: 0 } });
    return (percent) => {
      const { active, progress: current } = useMediaWork.getState();
      // Old IPC messages must never rewind the next file or a later job.
      if (
        !signal.aborted &&
        active?.controller === controller &&
        current?.number === item.number &&
        percent > current.percent
      )
        useMediaWork.setState({ progress: { ...item, percent } });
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
      const report = startItem({
        kind: local ? "file" : "youtube",
        name,
        number: index + 1,
        total: files.length,
      });
      try {
        const file = await importSceneMedia(
          campaignId,
          source,
          signal,
          report,
          relinkId,
        );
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
  request: ClipPreparationRequest,
) {
  return runMediaWork(
    campaignId,
    async (signal, startItem) => {
      const report = startItem({
        kind: "prepare",
        name: "Playback copy",
        number: 1,
        total: 1,
      });
      const cut = await prepareSceneClip(campaignId, request, signal, report);
      return {
        message: cut.approved ? "Ready for scenes" : "Playback copy saved",
        errors: [],
        selected: request.id,
        cutId: cut.id,
      };
    },
    request,
  );
}
