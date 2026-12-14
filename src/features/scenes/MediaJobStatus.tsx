import { Files } from "lucide-react";

import { Button } from "@/components/Button";
import { useCampaignStore } from "@/stores/campaign-store";
import { cancelMediaWork, useMediaWork, type Progress } from "./media-jobs";

// The host reserves ranges for each stage. Don't claim a measured percentage
// while the downloader or encoder is still estimating the total.
function stage({ kind, percent, number, total, name }: Progress) {
  if (kind === "file")
    return { label: number + " of " + total + " · " + name, value: percent };
  if (kind === "prepare") {
    if (percent < 10) return { label: "Checking original…", value: percent };
    if (percent < 95)
      return { label: "Preparing playback copy…", value: percent };
    if (percent < 99)
      return { label: "Checking playback copy…", value: percent };
    return { label: "Saving playback copy…", value: percent };
  }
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
