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

// The host reserves ranges for each stage. Don't claim a measured percentage
// while the downloader or encoder is still estimating the total.
function stage(progress: Progress) {
  const { kind, percent } = progress;
  if (kind === "file") {
    const { number, total, name } = progress;
    return { label: number + " of " + total + " · " + name, value: percent };
  }
  if (kind === "prepare")
    return { label: preparationStage(progress, percent) + "…", value: percent };
  if (percent < 3) return { label: "Connecting to YouTube…" };
  if (percent < 80)
    return {
      label: "Downloading…",
      value: percent === 3 ? undefined : percent,
    };
  if (percent < 90)
    return {
      label: "Converting…",
      value: percent === 80 ? undefined : percent,
    };
  return { label: "Saving to Media…", value: percent };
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
    const { value } = stage(progress);
    const action = progress.kind === "prepare" ? "Preparing" : "Importing";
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
      {clock(Math.floor((now - start) / 1000) * 1000)} elapsed
    </span>
  );
}

export function MediaJobProgress({ background }: { background: () => void }) {
  const work = useCurrentWork();
  const progress = work?.progress;
  if (!progress) return null;
  const { label, value } = stage(progress);
  const task = progress.kind === "prepare" ? "preparation" : "import";
  return (
    <div role="status" className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate">
          {work?.cancelling ? "Cancelling " + task + "…" : label}
        </span>
        {progress.kind === "prepare" && <Elapsed start={progress.startedAt} />}
        {value !== undefined && <span className="tabular-nums">{value}%</span>}
      </div>
      <progress
        className="w-full accent-ember-400"
        aria-label="File progress"
        max={100}
        value={value}
      />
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
