import { useContext } from "react";
import { useStore } from "zustand";
import { SceneScreens } from "./screen-context";
import { screenAudience } from "@/features/table/screen-controller";
import { Button } from "@/components/Button";

export function EmergencyBlank() {
  const controller = useContext(SceneScreens)?.controller;
  return controller ? <BlankTargets controller={controller} /> : null;
}

function BlankTargets({
  controller,
}: Pick<NonNullable<React.ContextType<typeof SceneScreens>>, "controller">) {
  const status = useStore(controller.state, (s) => s.status);
  const { screens, targets } = screenAudience(status);
  if (!status || !screens.length) return null;
  const single = status.target && targets[0];
  return (
    <div className="flex flex-wrap gap-1">
      {screens.some(
        (s) =>
          s.playback ||
          s.pendingPlayback ||
          s.soundTest === "playing" ||
          s.soundTest === "buffering",
      ) && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => void controller.stopAudio(status)}
        >
          Stop all audio
        </Button>
      )}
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
