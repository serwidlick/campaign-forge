import { Copy, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import type { VisualCue } from "@/lib/types";
import { InspectorSection } from "./InspectorSection";
import type { Scene, Sources } from "./model";
import { choice, field } from "./scene-style";
import { visualCueIcons } from "./visual-cue-icons";
import {
  copyVisualCue,
  cueProblem,
  maxVisualCues,
  newVisualCue,
} from "./visual-cues";

function NewCue({
  scene,
  scenes,
  insert,
}: {
  scene: Scene;
  scenes: Scene[];
  insert: (cue: VisualCue) => void;
}) {
  const [copying, setCopying] = useState(false);
  const sources = useMemo(
    () =>
      scenes.filter(
        (other) => other.id !== scene.id && other.visualCues?.length,
      ),
    [scenes, scene.id],
  );
  const count = scene.visualCues?.length ?? 0;
  if (count >= maxVisualCues)
    return <p className="text-ink-400">12 cue limit reached.</p>;
  return (
    <>
      <div className="flex gap-1">
        <button
          className={choice + " flex-1 bg-ink-800"}
          onClick={() => insert(newVisualCue(scene.visualCues))}
        >
          <Plus size={14} /> Add cue
        </button>
        {sources.length > 0 && (
          <button
            className={choice}
            aria-label="Copy from scene"
            title="Copy from scene"
            aria-expanded={copying}
            onClick={() => setCopying(!copying)}
          >
            <Copy size={14} /> Copy from…
          </button>
        )}
      </div>
      {copying && sources.length > 0 && (
        <>
          <p className="text-ink-300">
            Copies the GM name, visual and player text. Sound and automatic
            triggers stay in the source scene.
          </p>
          <select
            aria-label="Copy visual from saved scene"
            className={field}
            value=""
            onChange={(e) => {
              const [sceneId, cueId] = e.target.value.split("/");
              const source = sources
                .find((s) => s.id === sceneId)
                ?.visualCues?.find((item) => item.id === cueId);
              if (source)
                insert(
                  copyVisualCue(source, "import", scene.visualCues, scene),
                );
            }}
          >
            <option value="" disabled>
              Choose a saved cue…
            </option>
            {sources.map((source) => (
              <optgroup key={source.id} label={source.name}>
                {source.visualCues?.map((item) => (
                  <option key={item.id} value={source.id + "/" + item.id}>
                    {item.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </>
      )}
    </>
  );
}

export function VisualCueList({
  scene,
  sources,
  scenes,
  insert,
  open,
}: {
  scene: Scene;
  sources: Sources;
  scenes: Scene[];
  insert: (cue: VisualCue) => void;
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
          const Icon = visualCueIcons[item.kind];
          const problem = problems[i];
          return (
            <button
              key={item.id}
              onClick={() => open(item.id)}
              title={problem ?? item.name}
              className={choice + " w-full justify-start!"}
            >
              <Icon size={14} color={item.color} className="shrink-0" />
              <span className="truncate">{item.name || "Unnamed cue"}</span>
              <span className="ml-auto shrink-0 text-ink-400">
                {problem ? "Check" : item.durationMs / 1000 + " s"}
              </span>
            </button>
          );
        })}
      </div>
      <NewCue scene={scene} scenes={scenes} insert={insert} />
      <p className="text-ink-400">
        Show the scene to use these in Now playing.
      </p>
    </InspectorSection>
  );
}
