import { useState, type RefObject } from "react";
import {
  edit,
  newScene,
  openDraft,
  redo,
  undo,
  type Draft,
  type Scene,
} from "../model";
import {
  historySelection,
  initialSelection,
  layerGroup,
  savedSelection,
  selectLayer,
} from "./selection";

function initialState(draft: Draft) {
  return { draft, selection: initialSelection(draft.scene) };
}

function finishEdit(draft: Draft): Draft {
  return draft.burst ? { ...draft, burst: undefined } : draft;
}

/** Keep history and selection together so a batched edit and undo always
 * operate on the same draft. Navigation uses the draft's identity as proof
 * that a delayed reply still belongs to this opening of the scene. */
export function useSceneDraft(
  initial: Scene | undefined,
  busy: RefObject<boolean>,
) {
  const [{ draft, selection }, set] = useState(() =>
    initialState(initial ? openDraft(initial, null) : openDraft(newScene())),
  );
  const [invalid, setInvalid] = useState(false);
  const { scene, past, future } = draft;
  const { layer: selected, trackId } = selection;

  function patch(change: Partial<Scene>, coalesce: boolean | string = false) {
    if (busy.current) return;
    const time = performance.now();
    set((prev) => ({
      ...prev,
      draft: edit(prev.draft, change, coalesce, time),
    }));
  }

  function endBurst() {
    set((prev) =>
      prev.draft.burst ? { ...prev, draft: finishEdit(prev.draft) } : prev,
    );
  }

  function history(move: (draft: Draft) => Draft) {
    if (busy.current) return;
    set((prev) => {
      const next = move(prev.draft);
      if (next === prev.draft) return prev;
      return {
        draft: next,
        selection: historySelection(
          prev.draft.scene,
          next.scene,
          prev.selection,
        ),
      };
    });
  }

  function select(id?: string, toggle = false) {
    // Position clears validation when its field unmounts. Toggling a
    // different group member can leave that same invalid field in place.
    set((prev) => {
      const next = selectLayer(prev.draft.scene, prev.selection, id, toggle);
      if (next === prev.selection) return prev;
      return { draft: finishEdit(prev.draft), selection: next };
    });
  }

  return {
    draft,
    open(next: Draft) {
      setInvalid(false);
      set(initialState(next));
    },
    saved(next: Draft) {
      set((prev) => ({
        draft: next,
        selection: savedSelection(prev.draft.scene, next.scene, prev.selection),
      }));
    },
    controls: {
      scene,
      past,
      future,
      selected,
      setSelected: (id?: string) => select(id),
      layers: {
        group: layerGroup(scene, selection),
        toggle: (id: string) => select(id, true),
        clearGroup() {
          set((prev) =>
            prev.selection.grouped.length
              ? { ...prev, selection: { ...prev.selection, grouped: [] } }
              : prev,
          );
        },
      },
      track:
        scene.tracks?.find((t) => t.id === trackId) ??
        scene.tracks?.find((t) => !t.video) ??
        scene.tracks?.[0],
      selectTrack(id: string) {
        set((prev) => ({
          draft: finishEdit(prev.draft),
          selection: { ...prev.selection, trackId: id },
        }));
      },
      invalid,
      setInvalid,
      endBurst,
      patch,
      undo: () => history(undo),
      redo: () => history(redo),
    },
  };
}
