import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { inTauri } from "@/lib/platform";
import {
  errorMessage,
  importSceneMedia,
  pickSceneMedia,
  type YouTubeImportRequest,
} from "@/lib/tauri";

interface Progress {
  name: string;
  number: number;
  total: number;
  percent: number;
}

export function useMediaImport(
  campaignId: string,
  enabled: boolean,
  complete: (selected?: string) => Promise<void>,
) {
  const dropZone = useRef<HTMLDivElement>(null);
  const active = useRef<AbortController | null>(null);
  const [hover, setHover] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<Progress>();
  const [result, setResult] = useState<{ message: string; errors: string[] }>();

  useLayoutEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [campaignId],
  );

  // Keep only one copy in flight. Cancellation preserves finished imports and
  // stops both the current copy and the rest of the queue.
  async function start(
    selection?: string[] | YouTubeImportRequest,
    relinkId?: string,
  ) {
    if (!enabled || active.current) return;
    const job = new AbortController();
    active.current = job;
    setBusy(true);
    setResult(undefined);
    const errors: string[] = [];
    let selected: string | undefined;
    let reused = 0;
    let added = 0;
    try {
      const input = selection ?? (await pickSceneMedia());
      const files = Array.isArray(input) ? input : [input];
      if (!files.length || job.signal.aborted) return;
      if (relinkId && files.length !== 1)
        throw new Error("Choose one file to relink.");
      for (const [index, source] of files.entries()) {
        if (job.signal.aborted) break;
        const name =
          typeof source === "string"
            ? source.split(/[\\/]/).pop() || "File"
            : "YouTube import";
        const item = { name, number: index + 1, total: files.length };
        setProgress({ ...item, percent: 0 });
        try {
          const file = await importSceneMedia(
            campaignId,
            source,
            job.signal,
            (percent) => {
              // A late channel event must never rewind the next file.
              if (active.current !== job || job.signal.aborted) return;
              setProgress((current) =>
                current?.number === item.number && percent > current.percent
                  ? { ...item, percent }
                  : current,
              );
            },
            relinkId,
          );
          selected = file.id;
          if (file.duplicate) reused++;
          else added++;
        } catch (err) {
          if (!job.signal.aborted)
            errors.push(name + " — " + errorMessage(err));
        }
      }
      if (active.current !== job) return;
      // A late cancel cannot undo a file the host already committed.
      const cancelled =
        job.signal.aborted && added + reused + errors.length < files.length;
      const message = [
        cancelled && "Import cancelled",
        added && (relinkId ? "File relinked" : added + " imported"),
        reused &&
          (reused === 1 ? "1 duplicate reused" : reused + " duplicates reused"),
      ]
        .filter(Boolean)
        .join(" · ");
      setProgress(undefined);
      setResult({ message, errors });
      await complete(selected);
      return selected;
    } catch (err) {
      if (active.current === job)
        setResult({ message: "", errors: [errorMessage(err)] });
    } finally {
      if (active.current === job) {
        active.current = null;
        setBusy(false);
        setProgress(undefined);
      }
    }
  }

  const drop = useEffectEvent((paths: string[]) => void start(paths));
  useLayoutEffect(() => {
    if (!enabled || !inTauri) return;
    let disposed = false;
    const unlisten = getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        if (disposed) return;
        if (payload.type === "leave" || active.current) {
          setHover(false);
          return;
        }
        // Native drops are window-wide and use physical pixels. Ignore
        // adjacent scene panels and anything covering the drop target.
        const { x, y } = payload.position;
        const target = document.elementFromPoint(
          x / window.devicePixelRatio,
          y / window.devicePixelRatio,
        );
        const inside = !!dropZone.current?.contains(target);
        setHover(inside && payload.type !== "drop");
        if (inside && payload.type === "drop") drop(payload.paths);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      void unlisten.then((stop) => stop?.());
    };
  }, [enabled]);

  return {
    dropZone,
    hover,
    busy,
    progress,
    result,
    start,
    clear: () => setResult(undefined),
    cancel: () => {
      active.current?.abort();
      setProgress(undefined);
      setResult({ message: "Cancelling import…", errors: [] });
    },
  };
}
