import { Files } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/Button";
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
      const mb = (n: number) => (n / 1_000_000).toFixed(1) + " MB";
      return {
        label: "Downloading…",
        compact: "Downloading",
        value: percent(bytes, total),
        detail:
          "Step 1 of 3 · " +
          mb(bytes) +
          (total ? " of " + mb(total) : " received"),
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
    <span aria-live="off" className="ml-auto shrink-0 tabular-nums">
      {time(Math.max(0, now - start))} elapsed
    </span>
  );
}

export function MediaJobProgress({ background }: { background: () => void }) {
  const work = useCurrentWork();
  const progress = work?.progress;
  if (!progress) return null;
  const { label, value, detail } = stage(progress);
  const task = progress.kind === "prepare" ? "preparation" : "import";
  return (
    <div role="status" className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate">
          {work?.cancelling ? "Cancelling " + task + "…" : label}
        </span>
        <Elapsed start={progress.startedAt} />
        {value !== undefined && <span className="tabular-nums">{value}%</span>}
      </div>
      <progress
        className="w-full accent-ember-400"
        aria-label="File progress"
        max={100}
        value={value}
      />
      {detail && (
        <p aria-live="off" className="text-xs tabular-nums text-ink-300">
          {detail}
        </p>
      )}
      <div className="flex flex-wrap justify-between gap-1">
        <Button
          size="sm"
          autoFocus={progress.kind === "prepare"}
          onClick={background}
        >
          Run in background
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={work?.cancelling}
          onClick={cancelMediaWork}
        >
          Cancel {task}
        </Button>
      </div>
    </div>
  );
}
