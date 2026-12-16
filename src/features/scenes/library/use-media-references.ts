import { useMemo } from "react";
import { references, type Library, type Scene } from "../model";

type Scenes = Pick<Library, "scenes" | "trash">;

function describe(scenes: Scene[]) {
  return scenes.map((scene) => "“" + scene.name + "”").join(", ");
}

function revisions(scenes: Scene[]) {
  return scenes.map((scene) => [scene.id, scene.revision]);
}

// The draft can block a clip deletion, but only on-disk references belong
// in the picture confirmation. Keep both lists separate across restore.
export function useMediaReferences(
  { scenes, trash }: Scenes,
  draft: Scene,
  id?: string,
  cutId?: string,
) {
  return useMemo(() => {
    function uses(scene: Scene) {
      if (!id) return false;
      if (!cutId) return references(scene, id);
      return !!scene.tracks?.some(
        (track) => track.clipId === id && track.cutId === cutId,
      );
    }
    const saved = id ? scenes.filter(uses) : [];
    const deleted = id ? (trash?.filter(uses) ?? []) : [];
    const staged = uses(draft);
    return {
      saved: saved.map((scene) => scene.name),
      deleted: deleted.map((scene) => scene.name),
      staged,
      references: revisions(saved),
      trashReferences: revisions(deleted),
      inUse: !!(saved.length || deleted.length || staged),
      description: [
        saved.length && "Used in " + describe(saved) + ".",
        deleted.length && "Recently deleted · " + describe(deleted) + ".",
        staged && "In the open draft.",
      ]
        .filter(Boolean)
        .join(" "),
    };
  }, [scenes, trash, draft, id, cutId]);
}

/** Scene names for a details row: "Inn, Ferry · Recently deleted · Harbour". */
export function usedIn({
  saved,
  deleted,
  staged,
}: Pick<
  ReturnType<typeof useMediaReferences>,
  "saved" | "deleted" | "staged"
>) {
  return (
    [
      saved.join(", "),
      deleted.length && "Recently deleted · " + deleted.join(", "),
      staged && "In the open draft",
    ]
      .filter(Boolean)
      .join(" · ") || "Not used in any scene"
  );
}
