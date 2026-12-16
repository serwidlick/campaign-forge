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
import type { Sources } from "./model";
import { choice, icon } from "./scene-style";
import type { useScenes } from "./use-scenes";
import { copyVisualCue, cueProblem, maxVisualCues } from "./visual-cues";
import { VisualCueSettings } from "./VisualCueSettings";
import { PlaceFocus, VisualCueTrial } from "./VisualCueTrial";
import { useVisualTrial } from "./use-visual-trial";
import { useVisualFeatures } from "./use-visual-features";

type Selection = {
  id: string;
  placing?: boolean;
};

export function useVisualCues(
  editor: ReturnType<typeof useScenes>,
  broadcasting: boolean,
  sources: Sources,
) {
  const { scene, library, patch, endBurst } = editor;
  const cues = scene.visualCues ?? [];
  const [selection, select] = useState<Selection>();
  const enabled =
    !broadcasting && !!library.visualCuesV1 && (library.sceneVersion ?? 1) >= 5;
  const rich = !!library.visualCuesV2 && (library.sceneVersion ?? 1) >= 6;
  const weatherSettings =
    !!library.visualCuesV3 && (library.sceneVersion ?? 1) >= 7;
  const index = enabled ? cues.findIndex(({ id }) => id === selection?.id) : -1;
  const cue = cues[index];
  if (selection && !cue) select(undefined);
  const full = cues.length >= maxVisualCues;
  const placing = !!selection?.placing && cue?.kind === "focus";
  const details = useVisualFeatures(scene, sources, cue, editor.artVersion);
  const problem = details.problem ?? (cue && cueProblem(cue, scene, sources));
  const ready = !details.loading && !problem;
  const trial = useVisualTrial(scene, ready && cue ? cue : null);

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
        cue={trial.effect}
        strength={trial.strength}
        onFinish={trial.stop}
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
              disabled={!ready}
              onClick={() => {
                select({ id: cue.id });
                if (trial.active) trial.stop();
                else void trial.start(cue);
              }}
            >
              {trial.active ? <Square size={13} /> : <Play size={13} />}
              {trial.active ? "Stop trial" : "Try here"}
            </Button>
            <Button size="sm" variant="ghost" onClick={close}>
              Done
            </Button>
          </div>
          {trial.problem && (
            <p role="alert" className="text-amber-300">
              {trial.problem}
            </p>
          )}
          {details.loading && (
            <p role="status" className="text-ink-400">
              Finding shared details…
            </p>
          )}
          <VisualCueSettings
            scene={scene}
            rich={rich}
            weatherSettings={weatherSettings}
            features={details.features}
            problem={details.loading ? undefined : problem}
            sources={sources}
            cue={cue}
            change={change}
            finish={endBurst}
            placing={placing}
            place={() => {
              trial.stop();
              select({ id: cue.id, placing: !placing });
            }}
          />
        </div>
      ) : (
        <VisualCueList
          scene={scene}
          sources={sources}
          scenes={library.scenes}
          insert={insert}
          open={open}
        />
      )}
    </div>
  );
  return { canvas, inspector, editing: cue?.id, close };
}
