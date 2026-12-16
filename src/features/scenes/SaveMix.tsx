import {
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "@/components/Button";
import { sceneCommand, errorMessage } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";

import { groupedChannelLabel } from "./channel-label";
import { mixChannelLocked, mixDefaults, mixMatches } from "./media-model";
import type { Library, Scene } from "./model";
import { SceneScreens } from "./screen-context";
import type { useScenes } from "./use-scenes";

const disconnected = () => () => {};

export function SaveMix({
  editor,
  open,
}: {
  editor: ReturnType<typeof useScenes>;
  open: (s: Scene) => void;
}) {
  const controller = useContext(SceneScreens)?.controller;
  const screens = useSyncExternalStore(
    controller?.state.subscribe ?? disconnected,
    () => controller?.state.getState().status?.screens,
  );
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const [selection, setSelection] = useState<{
    id: string;
    channels: string[];
  }>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const { scene, current } = editor;
  const blocked =
    editor.offline ||
    editor.pending ||
    editor.loading ||
    !!editor.prompt ||
    editor.invalid;
  const active = useRef<Scene | null>(null);
  useLayoutEffect(() => {
    active.current = blocked ? null : scene;
    return () => {
      active.current = null;
    };
  }, [scene, blocked, campaignId]);
  const targets = screens?.filter(
    (s) => s.playback && s.playback.hasAudio !== false,
  );
  if (!targets?.length) return null;
  const matching = targets.filter(
    (s) => s.playback?.sceneId === scene.id && scene.id,
  );
  if (!matching.length) {
    const destinations = editor.library.scenes.filter((file) =>
      targets.some((s) => s.playback?.sceneId === file.id),
    );
    if (!destinations.length) return null;
    return (
      <div className="space-y-1">
        <p className="text-ink-300">
          To reuse a live mix, open its saved scene in the editor.
        </p>
        {destinations.map((file) => (
          <Button
            key={file.id}
            size="sm"
            variant="ghost"
            className="max-w-full"
            title={file.name}
            disabled={blocked}
            onClick={() => open(file)}
          >
            <span className="truncate">Open {file.name}</span>
          </Button>
        ))}
      </div>
    );
  }

  return (
    <>
      {matching.map(({ target, playback }) => {
        if (!playback) return null;
        const key = target + ":" + playback.id;
        const selectedMix = key + ":" + playback.seq;
        const channels =
          selection?.id === selectedMix
            ? selection.channels.filter((id) => !mixChannelLocked(scene, id))
            : [];
        const canApply = mixMatches(scene, current, playback);
        async function apply() {
          if (blocked || !playback || !controller || !campaignId) return;
          setBusy(true);
          setMessage("");
          try {
            // Re-read the file revision after the GM has chosen channels. A
            // changed document or replacement Show must cancel the whole edit.
            const files = await sceneCommand<Library>({
              action: "list",
              campaignId,
            });
            const state = controller.state.getState();
            const live = state.status?.screens?.find(
              (s) => s.target === target,
            )?.playback;
            const disk = files.scenes.find((s) => s.id === scene.id);
            if (
              active.current !== scene ||
              state.uncertain ||
              state.liveEdit ||
              !live ||
              live.id !== playback.id ||
              live.seq !== playback.seq
            )
              throw Error("The live mix or draft changed. Review it again.");
            const patch = mixDefaults(scene, disk, live, channels);
            if (!patch)
              throw Error(
                "The saved scene changed. Check the selected scene and its tracks.",
              );
            editor.patch(patch);
            setSelection(undefined);
            setMessage(
              "Applied to this draft. Save the scene to keep these defaults.",
            );
          } catch (error) {
            setMessage(errorMessage(error));
          } finally {
            setBusy(false);
          }
        }
        return (
          <details key={key} className="space-y-1">
            <summary className="cursor-pointer text-ember-300">
              Save mix as defaults · Screen {target}
            </summary>
            <p className="wrap-anywhere">
              {playback.name} ·{" "}
              {playback.audioGroups?.length
                ? "Group levels and track settings"
                : "Level, pan and mute"}
            </p>
            {canApply ? (
              <fieldset
                disabled={busy || blocked}
                className="min-w-0 space-y-1.5"
              >
                {[
                  {
                    id: "master",
                    kind: "master",
                    name: "Scene volume",
                    level: playback.master,
                    muted: false,
                  },
                  ...(playback.audioGroups ?? []).map((g) => ({
                    id: g.id,
                    kind: "group",
                    name: "Group · " + g.name,
                    level: g.level,
                    muted: false,
                  })),
                  ...playback.tracks.filter((t) => t.hasAudio !== false),
                ].map((t) => {
                  const locked = mixChannelLocked(scene, t.id);
                  return (
                    <label key={t.id} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        className="accent-ember-400"
                        disabled={locked}
                        checked={channels.includes(t.id)}
                        onChange={(e) => {
                          setSelection({
                            id: selectedMix,
                            channels: e.target.checked
                              ? [...channels, t.id]
                              : channels.filter((id) => id !== t.id),
                          });
                        }}
                      />
                      <span className="truncate">
                        {groupedChannelLabel(scene, t)}
                      </span>
                      <span className="ml-auto tabular-nums text-ink-300">
                        {locked
                          ? "Locked"
                          : t.muted
                            ? "Muted"
                            : Math.round(t.level * 100) + "%"}
                      </span>
                    </label>
                  );
                })}
                <Button
                  size="sm"
                  disabled={!channels.length}
                  onClick={() => void apply()}
                >
                  Apply to draft
                </Button>
              </fieldset>
            ) : (
              <p className="text-amber-200">
                The live copy needs to match the saved scene, groups and tracks.
              </p>
            )}
          </details>
        );
      })}
      {message && (
        <p role="status" className="text-ink-200">
          {message}
        </p>
      )}
    </>
  );
}
