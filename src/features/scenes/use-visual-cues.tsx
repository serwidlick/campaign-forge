import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Copy,
  Play,
  Square,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/Button";
import type { VisualCue } from "@/lib/types";
import { VisualCueList } from "./VisualCueList";
import type { Scene } from "./model";
import { choice, icon } from "./scene-style";
import type { useScenes } from "./use-scenes";
import { copyVisualCue, cueProblem, maxVisualCues } from "./visual-cues";
import { VisualCueSettings } from "./VisualCueSettings";
import { PlaceFocus, VisualCueTrial } from "./VisualCueTrial";

type Selection = {
  id: string;
  placing?: boolean;
  trial?: Scene;
};

export function useVisualCues(
  editor: ReturnType<typeof useScenes>,
  broadcasting: boolean,
) {
  const { scene, library, patch, endBurst } = editor;
  const cues = scene.visualCues ?? [];
  const [selection, select] = useState<Selection>();
  const enabled =
    !broadcasting && !!library.visualCuesV1 && (library.sceneVersion ?? 1) >= 5;
  const index = enabled ? cues.findIndex(({ id }) => id === selection?.id) : -1;
  const cue = cues[index];
  // Wheel zoom and undo can move the picture without replacing the cue.
  // A private trial only belongs to the draft on which it was started.
  if (selection && !cue) select(undefined);
  else if (selection?.trial && selection.trial !== scene)
    select({ id: selection.id });
  const full = cues.length >= maxVisualCues;
  const placing = !!selection?.placing && cue?.kind === "focus";
  const trial = selection?.trial === scene;

  function open(id: string) {
    endBurst();
    select({ id });
  }
  function close() {
    if (selection) select(undefined);
  }
  function change(next: VisualCue, merge?: string) {
    if (!cue || cue.id !== next.id) return;
    select({ id: cue.id, placing: placing && next.kind === "focus" });
    const visualCues = [...cues];
    visualCues[index] = next;
    patch({ visualCues }, merge && "visual-" + cue.id + "-" + merge);
  }
  function insert(next: VisualCue) {
    if (full) return;
    const visualCues = [...cues];
    visualCues.splice(cue ? index + 1 : cues.length, 0, next);
    patch({ visualCues });
    open(next.id);
  }
  function move(delta: 1 | -1) {
    if (!cue || !cues[index + delta]) return;
    const visualCues = [...cues];
    visualCues.splice(index, 1);
    visualCues.splice(index + delta, 0, cue);
    patch({ visualCues });
  }
  const canvas =
    cue &&
    (placing ? (
      <PlaceFocus cue={cue} onPlace={(center) => change({ ...cue, center })} />
    ) : (
      <VisualCueTrial
        cue={trial ? cue : null}
        onFinish={() => select({ id: cue.id })}
      />
    ));
  const inspector = enabled && (
    <div className="mx-3.5 min-w-0 border-t border-ink-800 py-1.5 text-xs">
      {cue ? (
        <div key={cue.id} className="space-y-2 pb-2">
          <button className={choice} onClick={close}>
            <ArrowLeft size={14} /> Back to layers
          </button>
          <div className="flex items-center gap-1">
            <span className="mr-auto text-xs text-ink-300 tabular-nums">
              Cue {index + 1}/{cues.length}
            </span>
            <button
              className={icon}
              aria-label="Move cue up"
              title="Move cue up"
              disabled={!index}
              onClick={() => move(-1)}
            >
              <ArrowUp size={14} />
            </button>
            <button
              className={icon}
              aria-label="Move cue down"
              title="Move cue down"
              disabled={index === cues.length - 1}
              onClick={() => move(1)}
            >
              <ArrowDown size={14} />
            </button>
            <button
              className={icon}
              aria-label="Duplicate cue"
              title="Duplicate cue"
              disabled={full}
              onClick={() => insert(copyVisualCue(cue, "duplicate", cues))}
            >
              <Copy size={14} />
            </button>
            <button
              className={icon + " text-red-300"}
              aria-label="Remove cue"
              title="Remove cue"
              onClick={() => {
                patch({ visualCues: cues.filter((other) => other !== cue) });
                close();
              }}
            >
              <Trash2 size={14} />
            </button>
          </div>
          <div className="sticky top-0 z-10 flex items-center gap-1 bg-ink-900 py-1">
            <Button
              size="sm"
              className="flex-1 justify-center"
              disabled={!!cueProblem(cue)}
              onClick={() =>
                select(trial ? { id: cue.id } : { id: cue.id, trial: scene })
              }
            >
              {trial ? <Square size={13} /> : <Play size={13} />}
              {trial ? "Stop trial" : "Try here"}
            </Button>
            <Button size="sm" variant="ghost" onClick={close}>
              Done
            </Button>
          </div>
          <VisualCueSettings
            scene={scene}
            cue={cue}
            change={change}
            finish={endBurst}
            placing={placing}
            place={() => select({ id: cue.id, placing: !placing })}
          />
        </div>
      ) : (
        <VisualCueList
          scene={scene}
          scenes={library.scenes}
          insert={insert}
          open={open}
        />
      )}
    </div>
  );
  return { canvas, inspector, editing: cue?.id, close };
}
