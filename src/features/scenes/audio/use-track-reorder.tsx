import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { GripVertical } from "lucide-react";
import { focusListRow, useListDrag } from "@/components/use-list-drag";
import type { TrackProps } from "../TrackInspector";
import type { Scene, SceneTrack } from "../model";
import { placeAudioTrack, stepAudioTrack } from "./track-order";

export function useTrackReorder(
  list: RefObject<HTMLElement | null>,
  editor: TrackProps["editor"],
  setGroup: (id: string) => void,
) {
  const { scene, patch, selectTrack } = editor;
  const disabled =
    editor.offline || editor.loading || editor.pending || editor.invalid;
  const [announcement, announce] = useState("");
  const focus = useRef<string | undefined>(undefined);
  const groups = scene.audioGroups ?? [];
  function apply(id: string, change: Partial<Scene>) {
    const moved = change.tracks?.find((t) => t.id === id);
    if (!change.tracks || !moved) return;
    patch(change);
    selectTrack(id);
    if (moved.groupId) setGroup(moved.groupId);
    const rows = change.tracks.filter(
      (t) => !t.video && t.groupId === moved.groupId,
    );
    const group = groups.find((g) => g.id === moved.groupId);
    announce(
      [moved.name, group?.name, rows.indexOf(moved) + 1 + " of " + rows.length]
        .filter(Boolean)
        .join(", "),
    );
    focus.current = id;
  }

  // Crossing groups remounts the handle. Restore focus without scrolling
  // the whole workspace or stealing focus after an unrelated edit.
  useLayoutEffect(() => {
    const id = focus.current;
    if (!id) return;
    focus.current = undefined;
    const row = list.current?.querySelector<HTMLElement>(
      `[data-sort-row="${CSS.escape(id)}"]`,
    );
    if (row) focusListRow(row);
  }, [scene, list]);

  const { drag, preview } = useListDrag(list, scene, disabled, (id, target) =>
    apply(id, placeAudioTrack(scene, id, target)),
  );
  function keyDown(e: KeyboardEvent, track: SceneTrack) {
    if (disabled || drag || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
      return;
    const { id, groupId } = track;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      apply(id, stepAudioTrack(scene, id, e.key === "ArrowUp" ? -1 : 1));
    } else if (groupId && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      const index = groups.findIndex((g) => g.id === groupId);
      const next = groups[index + (e.key === "ArrowLeft" ? -1 : 1)];
      if (next) apply(id, placeAudioTrack(scene, id, { groupId: next.id }));
    }
  }

  const moving = drag && scene.tracks?.find((t) => t.id === drag.id);
  const target = drag?.target;
  return {
    disabled,
    keyDown,
    moving: moving?.id,
    target:
      target?.anchorId && target.anchorId === moving?.id ? undefined : target,
    feedback: (
      <>
        <span role="status" className="sr-only">
          {announcement}
        </span>
        {createPortal(
          <div
            ref={preview}
            aria-hidden="true"
            hidden={!moving}
            className="pointer-events-none fixed left-0 top-0 z-[100] max-w-48 rounded-md border border-ember-400 bg-ink-900 px-2 py-1.5 text-xs text-ink-100 shadow-lg"
          >
            <div className="flex items-center gap-1">
              <GripVertical className="shrink-0 text-ember-300" size={14} />
              <span className="truncate">{moving?.name}</span>
            </div>
          </div>,
          document.body,
        )}
      </>
    ),
  };
}
