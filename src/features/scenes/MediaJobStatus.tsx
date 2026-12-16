import { Files, Link2, Scissors, Upload } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/Button";
import { formatBytes } from "@/features/documents/document-model";
import { useCampaignStore } from "@/stores/campaign-store";
import {
  cancelMediaWork,
  preparationStage,
  useMediaWork,
  type Progress,
} from "./media-jobs";
import { clock } from "./media-model";

interface Stage {
  label: string;
  value?: number;
  detail?: string;
  compact: string;
}

function percent(done: number, total: number | null) {
  if (!total) return;
  return Math.min(100, Math.floor((done / total) * 1000) / 10);
}

function time(ms: number) {
  return clock(Math.floor(ms / 1000) * 1000);
}

function stage(progress: Progress): Stage {
  if (progress.kind === "file") {
    const { number, total, name } = progress;
    return {
      label: number + " of " + total + " · " + name,
      compact: "Importing",
      value: progress.percent,
    };
  }
  if (progress.kind === "prepare")
    return {
      label: preparationStage(progress, progress.percent) + "…",
      compact: "Preparing",
      value: progress.percent,
    };
  const transfer = progress.transfer;
  switch (transfer.stage) {
    case "connecting":
      return { label: "Connecting to YouTube…", compact: "Connecting" };
    case "downloading": {
      const { bytes, total } = transfer;
      const size = (n: number) =>
        n >= 1024 ** 3 ? formatBytes(n) : (n / 1_000_000).toFixed(1) + " MB";
      return {
        label: "Downloading…",
        compact: "Downloading",
        value: percent(bytes, total),
        detail:
          "Step 1 of 3 · " +
          size(bytes) +
          (total ? " of " + size(total) : " received"),
      };
    }
    case "converting": {
      const { processedMs, durationMs } = transfer;
      return {
        label: "Converting…",
        compact: "Converting",
        value: percent(processedMs, durationMs),
        detail:
          "Step 2 of 3 · " +
          time(processedMs) +
          (durationMs ? " of " + time(durationMs) : "") +
          " processed",
      };
    }
    case "saving":
      return {
        label: "Saving to Media…",
        compact: "Saving",
        detail: "Step 3 of 3",
        value: transfer.percent,
      };
  }
}

function useCurrentWork() {
  const id = useCampaignStore((s) => s.campaign?.id);
  return useMediaWork((s) => (s.campaignId === id ? s : undefined));
}

// Keep updates local to the two readouts, away from the canvas and players.
export function MediaButton({
  count,
  open,
}: {
  count?: number;
  open: () => void;
}) {
  const work = useCurrentWork();
  const progress = work?.progress;
  const result = work?.result;
  if (count === undefined && !progress && !result) return null;
  let label = "Media · " + count;
  if (progress) {
    const { value, compact: action } = stage(progress);
    label = work?.cancelling
      ? "Cancelling…"
      : value === undefined
        ? action + "…"
        : action + " · " + value + "%";
  } else if (result) {
    label = result.errors.length
      ? "Media · Check errors"
      : "Media · " + (result.cutId ? "Copy ready" : result.message);
  }
  return (
    <Button
      size="sm"
      variant="ghost"
      className={
        "w-full justify-center border border-ink-700 " +
        (count === undefined ? "mt-2" : "")
      }
      onClick={open}
      title={progress ? "Open Media to check progress or cancel" : label}
    >
      <Files size={14} className="shrink-0" />
      <span className="truncate tabular-nums">{label}</span>
    </Button>
  );
}

function Elapsed({ start }: { start: number }) {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(performance.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <span aria-live="off" className="tabular-nums">
      {time(Math.max(0, now - start))} elapsed
    </span>
  );
}

const headings = {
  file: "Importing files",
  youtube: "Importing from YouTube",
  prepare: "Preparing playback copy",
};
const icons = { file: Upload, youtube: Link2, prepare: Scissors };

/** One line under Media's header while the campaign's one job runs. */
export function MediaJobProgress({ background }: { background: () => void }) {
  const work = useCurrentWork();
  const progress = work?.progress;
  if (!progress) return null;
  const { label, value, detail } = stage(progress);
  const task = progress.kind === "prepare" ? "preparation" : "import";
  const Icon = icons[progress.kind];
  return (
    <div
      role="status"
      className="flex min-h-[42px] flex-none flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-ink-800 bg-ink-950/60 py-[7px] pr-3 pl-[18px]"
    >
      <Icon size={15} aria-hidden className="shrink-0 text-ember-300" />
      <span className="min-w-0 truncate">
        <span className="font-semibold text-ink-100">
          {headings[progress.kind]}
        </span>
        <span aria-hidden className="text-ink-300">
          {" · "}
        </span>
        <span className="text-ink-300">
          {work?.cancelling ? "Cancelling " + task + "…" : label}
        </span>
      </span>
      {detail && (
        <span
          aria-live="off"
          className="whitespace-nowrap text-xs tabular-nums text-ink-300"
        >
          {detail}
        </span>
      )}
      <progress
        className="h-1.5 min-w-16 flex-1 basis-16 appearance-none overflow-hidden rounded-full bg-ink-700 indeterminate:animate-pulse [&::-webkit-progress-bar]:bg-ink-700 [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-ember-400 [&::-moz-progress-bar]:bg-ember-400"
        aria-label="File progress"
        max={100}
        value={value}
      />
      <span className="whitespace-nowrap text-xs text-ink-200">
        {value !== undefined && (
          <span className="tabular-nums">{value}% · </span>
        )}
        <Elapsed start={progress.startedAt} />
      </span>
      <span className="ml-auto flex shrink-0 items-center gap-1">
        <button
          type="button"
          autoFocus={progress.kind === "prepare"}
          className="h-7 whitespace-nowrap rounded-[7px] border border-ink-700 px-[11px] text-ink-100 hover:bg-ink-800"
          onClick={background}
        >
          Run in background
        </button>
        <button
          type="button"
          disabled={work?.cancelling}
          className="h-7 whitespace-nowrap rounded-[7px] px-2 text-ink-300 hover:bg-ink-800 hover:text-ink-100 disabled:cursor-not-allowed disabled:opacity-50"
          onClick={cancelMediaWork}
        >
          Cancel {task}
        </button>
      </span>
    </div>
  );
}
