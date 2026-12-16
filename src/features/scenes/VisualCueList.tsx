import { Plus } from "lucide-react";
import { InspectorSection } from "./InspectorSection";
import type { Scene, Sources } from "./model";
import { choice } from "./scene-style";
import { VisualCueIcon } from "./VisualCueIcon";
import { cueProblem, maxVisualCues } from "./visual-cues";

export function VisualCueList({
  scene,
  sources,
  browse,
  open,
}: {
  scene: Scene;
  sources: Sources;
  browse: () => void;
  open: (id: string) => void;
}) {
  const cues = scene.visualCues ?? [];
  const problems = cues.map((cue) => cueProblem(cue, scene, sources));
  return (
    <InspectorSection
      label="Visual cues"
      value={String(cues.length)}
      initiallyOpen={!!cues.length}
      notice={problems.some(Boolean) ? "Check cues" : undefined}
    >
      <div className="max-h-40 overflow-auto">
        {cues.map((item, i) => {
          const problem = problems[i];
          return (
            <button
              key={item.id}
              onClick={() => open(item.id)}
              title={problem ?? item.name}
              className={choice + " w-full justify-start!"}
            >
              <VisualCueIcon cue={item} size={14} />
              <span className="truncate">{item.name || "Unnamed cue"}</span>
              <span className="ml-auto shrink-0 text-ink-400">
                {problem ? "Check" : item.durationMs / 1000 + " s"}
              </span>
            </button>
          );
        })}
      </div>
      <button
        className={choice + " min-h-9 w-full bg-ink-800"}
        onClick={browse}
      >
        <Plus size={14} />
        {cues.length >= maxVisualCues ? "Browse effects" : "Add cue"}
      </button>
      {cues.length >= maxVisualCues && (
        <p className="text-ink-400">
          12 cue limit reached. Open a cue to replace it.
        </p>
      )}
      <p className="text-ink-400">
        Show the scene to use these in Now playing.
      </p>
    </InspectorSection>
  );
}
