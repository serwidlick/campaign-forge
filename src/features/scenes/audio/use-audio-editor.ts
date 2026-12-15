import { useMemo, useState } from "react";
import type { Scene } from "../model";
import type { TrackProps } from "../TrackInspector";
import { pendingAudioGroups, withPendingGroups } from "./groups";

type Editor = TrackProps["editor"];

/** The draft as the Audio tab edits it. A scene saved without groups is shown
 * grouped, and the grouping is saved with the first audio edit, as one undo
 * step. Until then the draft, Now playing and screens keep the saved mix. */
export function useAudioEditor(editor: Editor): Editor {
  const [pending] = useState(pendingAudioGroups);
  const grouping = editor.library.audioGroups
    ? pending(editor.scene)
    : undefined;
  const scene = useMemo(
    () => (grouping ? { ...editor.scene, ...grouping } : editor.scene),
    [editor.scene, grouping],
  );
  if (!grouping) return editor;
  const { track, patch } = editor;
  return {
    ...editor,
    scene,
    track: track && scene.tracks?.find((t) => t.id === track.id),
    patch: (change: Partial<Scene>, coalesce?: boolean | string) =>
      patch(withPendingGroups(grouping, change), coalesce),
  };
}
