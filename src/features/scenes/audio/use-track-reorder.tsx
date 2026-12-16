import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  focusListRow,
  useListDrag,
  type ListDrop,
} from "@/components/use-list-drag";
import type { TrackProps } from "../TrackInspector";
import type { Scene, SceneTrack } from "../model";
import { placeAudioTrack, stepAudioTrack } from "./track-order";

export function useTrackReorder(
  list: RefObject<HTMLElement | null>,
  editor: TrackProps["editor"],
  // Recordings can be dragged in from this list. The key names the recording.
  source: RefObject<HTMLElement | null>,
  addRecording: (key: string, target: ListDrop) => void,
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

  const { drag, preview } = useListDrag(
    list,
    scene,
    disabled,
    (id, target, external) =>
      external
        ? addRecording(id, target)
        : apply(id, placeAudioTrack(scene, id, target)),
    source,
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

  const moving =
    drag && !drag.external
      ? scene.tracks?.find((t) => t.id === drag.id)
      : undefined;
  const target = drag?.target;
  return {
    disabled,
    keyDown,
    moving: moving?.id,
    adding: !!drag?.external,
    target:
      target?.anchorId && target.anchorId === moving?.id ? undefined : target,
    feedback: (
      <>
        <span role="status" className="sr-only">
          {announcement}
        </span>
        {createPortal(
          // The drag fills and shows this box: a full-size copy of the row.
          <div
            ref={preview}
            aria-hidden="true"
            hidden
            data-drag-preview
            className="pointer-events-none fixed left-0 top-0 z-[100] text-xs text-ink-100"
          >
            <div className="rounded-md bg-ink-950 transition-[scale,box-shadow] duration-150 data-lifted:scale-[1.02] data-lifted:shadow-[0_14px_36px_rgb(0_0_0/0.65)] data-lifted:ring-1 data-lifted:ring-ember-400 motion-reduce:transition-none" />
          </div>,
          document.body,
        )}
      </>
    ),
  };
}
