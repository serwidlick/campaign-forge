import { VolumeX } from "lucide-react";
import { useContext } from "react";
import { useStore } from "zustand";
import { SceneScreens } from "./screen-context";
import {
  screenAudience,
  soundTestRunning,
} from "@/features/table/screen-status";
import { Button } from "@/components/Button";

export function EmergencyBlank() {
  const controller = useContext(SceneScreens)?.controller;
  return controller ? <BlankTargets controller={controller} /> : null;
}

type Props = Pick<
  NonNullable<React.ContextType<typeof SceneScreens>>,
  "controller"
>;

/** `compact` is the filled "Stop all" of Now playing, with the same name. */
export function EmergencyStop({
  controller,
  compact = false,
}: Props & { compact?: boolean }) {
  const status = useStore(controller.state, (s) => s.status);
  const { screens } = screenAudience(status);
  if (
    !status ||
    !screens.some((s) => s.playback || s.pendingPlayback || soundTestRunning(s))
  )
    return null;
  if (compact)
    return (
      <button
        type="button"
        className="shrink-0 rounded-[7px] bg-red-700 px-3 py-[5px] font-semibold text-white hover:bg-red-600"
        title="Stop all audio · Ctrl+Shift+M"
        aria-label="Stop all audio"
        onClick={() => void controller.stopAudio(status)}
      >
        Stop all
      </button>
    );
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="shrink-0 text-red-200"
      title="Stop all audio · Ctrl+Shift+M"
      aria-label="Stop all audio"
      onClick={() => void controller.stopAudio(status)}
    >
      <VolumeX size={14} className="hidden sm:block" />
      <span>Stop all audio</span>
    </Button>
  );
}

function BlankTargets({ controller }: Props) {
  const status = useStore(controller.state, (s) => s.status);
  const { screens, targets } = screenAudience(status);
  if (!status || !screens.length) return null;
  const single = status.target && targets[0];
  return (
    <div className="flex flex-wrap gap-1">
      <EmergencyStop controller={controller} />
      {single ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => void controller.blank(status, single.target)}
        >
          Blank {single.target}
        </Button>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => void controller.blank(status, 0)}
      >
        Blank all
      </Button>
    </div>
  );
}
