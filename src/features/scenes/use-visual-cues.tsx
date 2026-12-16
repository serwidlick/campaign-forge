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
import { useCampaignStore } from "@/stores/campaign-store";
import { EffectBrowser } from "./effects/EffectBrowser";
import { VisualCueList } from "./VisualCueList";
import { addCueTrack } from "./audio/groups";
import type { Take } from "./media-model";
import type { Scene, Sources } from "./model";
import { icon } from "./scene-style";
import type { useScenes } from "./use-scenes";
import { copyVisualCue, cueProblem, maxVisualCues } from "./visual-cues";
import { VisualCueSettings } from "./VisualCueSettings";
import { PlaceFocus, TrialSound, VisualCueTrial } from "./VisualCueTrial";
import { useVisualTrial } from "./use-visual-trial";
import { useVisualFeatures } from "./use-visual-features";
import { editorVisualVersion, visualPreset } from "./visual-presets";

type Selection = {
  id: string;
  placing?: boolean;
};

export function useVisualCues(
  editor: ReturnType<typeof useScenes>,
  broadcasting: boolean,
  sources: Sources,
  trackEditing: boolean,
) {
  const { scene, library, patch, endBurst } = editor;
  const cues = scene.visualCues ?? [];
  const [selection, select] = useState<Selection>();
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const [browser, setBrowser] = useState<{
    scene: Scene;
    current?: VisualCue;
    campaignId?: string;
    intent?: "layers" | "save";
  }>();
  const version = editorVisualVersion(library);
  const enabled = !broadcasting && version > 0;
  const index = enabled ? cues.findIndex(({ id }) => id === selection?.id) : -1;
  const cue = cues[index];
  if (selection && !cue) select(undefined);
  const full = cues.length >= maxVisualCues;
  const placing =
    !!selection?.placing && !!cue && visualPreset(cue.kind)?.family === "focus";
  const details = useVisualFeatures(scene, sources, cue, editor.artVersion);
  const problem = details.problem ?? (cue && cueProblem(cue, scene, sources));
  const ready = !details.loading && !problem;
  const trial = useVisualTrial(
    scene,
    ready && cue ? cue : null,
    editor.artVersion,
  );
  if (
    browser &&
    (!enabled ||
      browser.campaignId !== campaignId ||
      browser.scene !== scene ||
      browser.current !== cue)
  )
    setBrowser(undefined);
  function browse(intent?: "layers" | "save") {
    endBurst();
    trial.stop();
    if (placing && cue) select({ id: cue.id });
    setBrowser({ scene, campaignId, current: cue, intent });
  }

  function open(id: string) {
    endBurst();
    select({ id });
  }
  function close() {
    setBrowser(undefined);
    if (selection) select(undefined);
  }
  function change(
    next: VisualCue,
    merge?: string,
    audio?: Pick<Scene, "tracks" | "audioGroups" | "audioMode">,
  ) {
    if (!cue || cue.id !== next.id) return;
    select({
      id: cue.id,
      placing: placing && visualPreset(next.kind)?.family === "focus",
    });
    const visualCues = [...cues];
    visualCues[index] = next;
    patch({ ...audio, visualCues }, merge && "visual-" + cue.id + "-" + merge);
  }
  function addSound(take: Take) {
    if (
      !cue ||
      cue.cueEvent ||
      !trackEditing ||
      editor.pending ||
      editor.loading
    )
      return;
    const added = addCueTrack(scene, take);
    if (added) change({ ...cue, trackId: added.id }, undefined, added.patch);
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
          <div className="flex items-center gap-1">
            <button
              className={icon + " mr-auto"}
              onClick={close}
              title="Back to layers"
              aria-label="Back to layers"
            >
              <ArrowLeft size={15} />
            </button>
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
          <div className="sticky top-0 z-10 bg-ink-900 pb-1">
            {/* Trial and validation messages replace the cue name in place. */}
            <div className="flex h-8 items-center">
              <div className="min-w-0 max-h-full overflow-auto break-words">
                {trackEditing && trial.playingCue?.trackId && (
                  <TrialSound
                    cue={trial.playingCue}
                    scene={scene}
                    library={library}
                  />
                )}
                {trial.problem ? (
                  <p role="alert" className="text-amber-300">
                    {trial.problem}
                  </p>
                ) : details.loading ? (
                  <p role="status" className="text-ink-400">
                    Finding shared details…
                  </p>
                ) : problem ? (
                  <p role="status" className="text-amber-300">
                    {problem}
                  </p>
                ) : (
                  <p
                    className="hidden truncate text-ink-300 tabular-nums only:block"
                    title={cue.name}
                  >
                    {index + 1}/{cues.length} · {cue.name}
                  </p>
                )}
              </div>
            </div>
            <div className="flex items-center gap-1">
              <Button
                size="sm"
                className="flex-1 justify-center"
                title={
                  cue.trackId && trackEditing
                    ? "Try the effect and linked sound on this device"
                    : undefined
                }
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
          </div>
          <VisualCueSettings
            browse={browse}
            canSave={!!library.effectLibrary}
            scene={scene}
            builtInSounds={trackEditing ? library.builtInSounds : undefined}
            addSound={addSound}
            version={version}
            features={details.features}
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
          browse={() => browse()}
          open={open}
        />
      )}
    </div>
  );
  const gallery = browser && enabled && (
    <EffectBrowser
      destination={{
        scene,
        sources,
        version,
        current: cue,
        artVersion: editor.artVersion,
        conflict:
          editor.pending || editor.loading || editor.conflict || editor.offline,
        apply(next) {
          if (
            !browser ||
            browser.scene !== scene ||
            browser.current !== cue ||
            editor.pending ||
            editor.loading ||
            editor.conflict ||
            editor.offline ||
            broadcasting
          )
            return;
          if (cue) change(next);
          else insert(next);
          setBrowser(undefined);
        },
      }}
      library={library}
      intent={browser.intent}
      close={() => setBrowser(undefined)}
    />
  );
  return { canvas, inspector, gallery, editing: cue?.id, close };
}
