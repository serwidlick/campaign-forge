import { useState } from "react";
import type { PlaybackControl } from "@/lib/types";
import { cueShortcut, mixState } from "./playback-mix";
import type { PlaybackSession } from "./use-playback";

/**
 * The scene the main Now playing controls change: every screen playing it.
 * Chosen once. When screens play different scenes, or another GM splits or
 * replaces the group, the GM chooses again; the controls never guess.
 */
export function useSceneTarget(playback: PlaybackSession) {
  const { scenes, blocked } = playback;
  const only = !blocked && scenes.length === 1 ? scenes[0]!.key : "";
  const [chosen, choose] = useState(only);
  // Adopt the only scene once, never a later replacement of a choice.
  if (!chosen && only) choose(only);
  const target = scenes.find((o) => o.key === (chosen || only));
  const mixes = target?.group.map((s) => s.playback!) ?? [];
  const state = mixes.length ? mixState(mixes) : undefined;
  const send = (control: PlaybackControl) => {
    return target
      ? playback.send(control, target.group)
      : Promise.resolve(false);
  };
  return {
    playback,
    chosen,
    choose: (key: string) => {
      playback.setError("");
      choose(key);
    },
    /** After a show from this dialog: the scene the GM just put on screen. */
    follow: choose,
    target,
    mixes,
    state,
    send,
    /** Alt+1 to 9, the same cues and rules as the per-screen mixer. */
    shortcut(event: Parameters<typeof cueShortcut>[0]) {
      if (!state || blocked || playback.sending) return false;
      return cueShortcut(event, state.cues, state.cueDisabled, send);
    },
  };
}

export type SceneTarget = ReturnType<typeof useSceneTarget>;
