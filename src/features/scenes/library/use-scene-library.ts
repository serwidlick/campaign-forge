import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";

import { errorMessage, sceneCommand, storage } from "@/lib/tauri";
import { sameLayout, type Library } from "../model";

type Catalog = Pick<Library, "media" | "clips" | "builtInSounds"> & {
  mediaWarnings?: string[];
};
type LibraryResult = Omit<Library, "media"> & Partial<Catalog>;

// Older hosts ignore layoutsOnly and return the entire library. An empty
// media array is authoritative, whereas an omitted array reuses the catalog.
async function listLibrary(
  campaignId: string | undefined,
  catalog: Catalog | null,
) {
  const result = await sceneCommand<LibraryResult>({
    action: "list",
    campaignId,
    ...(catalog && { layoutsOnly: true }),
  });
  if (result.media) return { ...result, media: result.media };
  if (!catalog)
    throw Error("The media library is missing. Refresh the scene list.");
  return {
    ...result,
    ...catalog,
    warnings: [...(result.warnings ?? []), ...(catalog.mediaWarnings ?? [])],
  };
}

function updateLibrary(
  state: { library: Library; thumbnailVersion: number },
  next: Library | "invalidateThumbnails",
) {
  const { library, thumbnailVersion } = state;
  if (next === "invalidateThumbnails")
    return { library, thumbnailVersion: thumbnailVersion + 1 };

  // A manual or focus refresh can discover a changed picture even if the
  // folder watcher missed it. The host returns a consistently sorted list.
  const samePictures =
    next.media.length === library.media.length &&
    next.media.every(({ id, revision, approved }, i) => {
      const previous = library.media[i]!;
      return (
        id === previous.id &&
        revision === previous.revision &&
        approved === previous.approved
      );
    });
  // Keep the memoized source catalog and unchanged library rows intact on
  // a scene-only save. A media rename changes picker labels but not pixels.
  const sameMedia =
    samePictures &&
    next.media.every((m, i) => m.name === library.media[i]!.name);
  const scenes = next.scenes.map((scene, i) => {
    const previous = library.scenes[i];
    return previous && sameLayout(scene, previous) ? previous : scene;
  });
  return {
    library: { ...next, scenes, media: sameMedia ? library.media : next.media },
    thumbnailVersion: samePictures ? thumbnailVersion : thumbnailVersion + 1,
  };
}

export function useSceneLibrary(
  campaignId: string | undefined,
  offline: boolean,
  setError: (message: string) => void,
) {
  const [{ library, thumbnailVersion }, dispatchLibrary] = useReducer(
    updateLibrary,
    {
      library: { scenes: [], media: [] },
      thumbnailVersion: 0,
    },
  );
  const [artVersion, setArtVersion] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const request = useRef<ReturnType<typeof listLibrary> | null>(null);
  const catalog = useRef<Catalog | null>(null);

  // A staged cue must still be current after checking its live-copy receipt.
  // Only publish a snapshot once the caller's own guards have passed.
  const readLibrary = useCallback(
    (mode: "full" | "layouts" | "afterSave" = "full") => {
      const existing = mode === "afterSave" ? request.current : null;
      // A layout event racing a full read must carry its asset check forward.
      if (!existing && mode !== "layouts") catalog.current = null;
      const result = existing ?? listLibrary(campaignId, catalog.current);
      request.current = result;
      const current = () => request.current === result;
      return {
        result,
        current,
        commit(next: Library & Catalog) {
          if (existing || !current()) return;
          const { media, clips, builtInSounds, mediaWarnings } = next;
          catalog.current = { media, clips, builtInSounds, mediaWarnings };
          dispatchLibrary(next);
          setLoaded(true);
        },
      };
    },
    [campaignId],
  );

  const latest = useRef<Promise<void> | null>(null);
  const reload = useCallback(
    (mode: "full" | "layouts") => {
      if (offline) return Promise.resolve();
      const pending = readLibrary(mode);
      latest.current = pending.result.then(pending.commit, (err) => {
        if (!pending.current()) return;
        request.current = null;
        setError(errorMessage(err));
      });
      return latest.current;
    },
    [offline, readLibrary, setError],
  );
  const refresh = useCallback(() => reload("full"), [reload]);

  // A write can outlive a disconnect. Refresh the current connection only
  // when it still belongs to the campaign that started the write.
  const active = useRef<typeof readLibrary | null>(null);
  const writing = useRef<typeof readLibrary | null>(null);
  useLayoutEffect(() => {
    active.current = offline ? null : readLibrary;
    return () => {
      active.current = null;
      catalog.current = null;
      request.current = null;
      latest.current = null;
    };
  }, [offline, readLibrary]);

  // The host emits its change event before resolving a write. Fold all
  // notifications up to that point into the mandatory post-write read.
  // An edit arriving during that read must still supersede its result.
  async function writeAndRefresh<T>(job: () => Promise<T>): Promise<T> {
    writing.current = readLibrary;
    try {
      return await job();
    } finally {
      writing.current = null;
      if (active.current === readLibrary) {
        // A newer read can supersede this one. Keep the conflict guard
        // until the newest result has actually reached the reducer.
        let pending = reload("layouts");
        await pending;
        while (latest.current && latest.current !== pending) {
          pending = latest.current;
          await pending;
        }
      }
    }
  }

  useEffect(() => {
    const changed = (layoutsOnly = false) => {
      setArtVersion((prev) => prev + 1);
      if (writing.current !== readLibrary) {
        void reload(layoutsOnly ? "layouts" : "full");
      } else if (!layoutsOnly) {
        // The write's final read must also pick up a concurrent media edit.
        request.current = null;
        catalog.current = null;
      }
    };
    const focused = () => changed();
    focused();
    window.addEventListener("focus", focused);
    const unlisten = storage.onFilesChanged((changes) => {
      const sourcesChanged =
        changes.campaignChanged ||
        changes.listChanged ||
        changes.elementIds.length > 0 ||
        (changes.scenesChanged && !changes.sceneFilesOnly);
      // A layout save already changes that scene's own thumbnail key. Assets
      // and permissions can affect multiple scenes, including linked maps.
      if (sourcesChanged) dispatchLibrary("invalidateThumbnails");
      if (changes.scenesChanged)
        changed(!sourcesChanged && changes.sceneLayoutsOnly === true);
      else if (sourcesChanged) setArtVersion((prev) => prev + 1);
    });
    return () => {
      window.removeEventListener("focus", focused);
      void unlisten.then((stop) => stop());
    };
  }, [readLibrary, reload]);

  return {
    library,
    thumbnailVersion,
    artVersion,
    loaded,
    refresh,
    readLibrary,
    writeAndRefresh,
  };
}
