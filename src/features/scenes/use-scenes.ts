import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";

import {
  hasLiveCopy,
  type ScreenReceipt,
  type createScreenController,
} from "@/features/table/screen-controller";
import { errorMessage, sceneCommand, storage } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";

import type { SceneRecord } from "./records";
import { registerSceneGuard } from "./leave";
import { useMediaComplete } from "./media-jobs";
import {
  duplicate,
  edit,
  newScene,
  openDraft,
  playOrder,
  redo,
  sameLayout,
  undo,
  videoTracks,
  type Draft,
  type Library,
  type Scene,
} from "./model";

function initialLayer(scene: Scene) {
  if (scene.items[0]) return scene.items[0].id;
  const videos = videoTracks(scene).reverse();
  return (videos.find((t) => !t.video.hidden) ?? videos[0])?.id;
}

type Answer = "save" | "discard" | "stay";
interface Prompt {
  title: string;
  message: string;
  destructive?: string;
  copy?: boolean;
  save?: boolean;
  resolve: (answer: Answer) => void;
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

export function useScenes(
  initial?: Scene,
  modalOpen = false,
  controller?: ReturnType<typeof createScreenController>,
  offline = false,
) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const [{ library, thumbnailVersion }, dispatchLibrary] = useReducer(
    updateLibrary,
    {
      library: { scenes: [], media: [] },
      thumbnailVersion: 0,
    },
  );
  const [artVersion, setArtVersion] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [writing, setWriting] = useState<{ conflict: boolean } | null>(null);
  const pending = writing !== null;
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [live, setLive] = useState<Scene | null>(null);
  const receipt = useRef<ScreenReceipt | undefined>(undefined);
  const [lost, setLost] = useState<Scene | null>(null);
  const confirm = useCallback((next: Scene | null, proof?: ScreenReceipt) => {
    receipt.current = proof;
    setLive(next);
    if (next) setLost(null);
  }, []);
  // A link belongs to this opening of the editor. Reopening a library entry
  // (even one with the same id) must never resume publication.
  const [liveOrigin, setLiveOrigin] = useState<Scene | null>(null);
  const [draft, setDraft] = useState(() =>
    initial ? openDraft(initial, null) : openDraft(newScene()),
  );
  // Track selection must not disturb a canvas selection or its map history.
  const [selected, setSelected] = useState(initial && initialLayer(initial));
  const [trackId, setTrackId] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  const busy = useRef(false);
  const request = useRef(0);
  const staging = useRef(false);
  const pendingMediaRefresh = useRef(false);
  const [loading, setLoading] = useState(false);
  const { scene } = draft;
  const { scenes } = library;
  const index = useMemo(
    () => scenes.findIndex((s) => s.id === scene.id),
    [scenes, scene.id],
  );
  const current = scenes[index];
  // A save can return the new revision before the refreshed library does.
  // Keep the previous conflict state until both sides have settled.
  const conflict =
    writing?.conflict ??
    (loaded && !!scene.id && (!current || current.revision !== scene.revision));
  const saved = sameLayout(scene, current);
  const liveOnly = !saved && live === scene;
  const dirty =
    (draft.saved !== scene || lost === scene) && !saved && !liveOnly;
  const endOrder = (scenes.at(-1)?.order ?? 0) + 10;

  // A delayed live response belongs only to the draft that requested it.
  const origin = useMemo(
    () => ({ campaignId, draft, scenes, modalOpen, dirty, offline }),
    [campaignId, draft, scenes, modalOpen, dirty, offline],
  );
  const mounted = useRef<typeof origin | null>(null);
  useLayoutEffect(() => {
    mounted.current = origin;
    return () => {
      mounted.current = null;
    };
  }, [origin]);

  const refresh = useCallback(async () => {
    const ticket = ++request.current;
    if (offline) return;
    try {
      const next = await sceneCommand<Library>({ action: "list", campaignId });
      if (request.current !== ticket) return;
      dispatchLibrary(next);
      setLoaded(true);
    } catch (err) {
      if (request.current === ticket) setError(errorMessage(err));
    }
  }, [campaignId, offline]);

  useEffect(() => {
    if (offline) controller?.disconnected();
  }, [offline, controller]);

  useMediaComplete(campaignId, (result) => {
    if (!result.selected) return;
    // An unrelated import must not supersede an in-flight scene read.
    // Actual folder changes still invalidate its ticket through the watcher.
    if (staging.current) pendingMediaRefresh.current = true;
    else void refresh();
  });

  useEffect(() => {
    const reload = () => {
      setArtVersion((prev) => prev + 1);
      void refresh();
    };
    reload();
    window.addEventListener("focus", reload);
    const unlisten = storage.onFilesChanged((changes) => {
      const sourcesChanged =
        changes.campaignChanged ||
        changes.listChanged ||
        changes.elementIds.length > 0 ||
        (changes.scenesChanged && !changes.sceneFilesOnly);
      // A layout save already changes that scene's own thumbnail key. Assets
      // and permissions can affect multiple scenes, including linked maps.
      if (sourcesChanged) dispatchLibrary("invalidateThumbnails");
      if (changes.scenesChanged) reload();
      else if (sourcesChanged) setArtVersion((prev) => prev + 1);
    });
    return () => {
      window.removeEventListener("focus", reload);
      void unlisten.then((stop) => stop());
    };
  }, [refresh]);

  // A failed write never substitutes the new disk revision into the draft.
  // In particular a GM may still save the rejected change as a separate scene.
  async function write<T>(job: () => Promise<T>): Promise<T | false> {
    if (busy.current) return false;
    if (offline) {
      setError(
        "Reconnect to the host before saving. Your draft is still here.",
      );
      return false;
    }
    busy.current = true;
    setWriting({ conflict });
    setError("");
    try {
      const result = await job();
      await refresh();
      return result;
    } catch (err) {
      setError(errorMessage(err));
      await refresh();
      return false;
    } finally {
      setWriting(null);
      busy.current = false;
    }
  }

  function open(
    next: Scene,
    mode: "saved" | "new" | "live",
    source = next,
    proof?: ScreenReceipt,
  ) {
    setInvalid(false);
    setDraft(openDraft(next, mode === "saved" ? next : null));
    setSelected(initialLayer(next));
    setTrackId(undefined);
    // The screen receipt and controller identify the exact host response,
    // even when the editor can use a newer, otherwise identical disk copy.
    confirm(mode === "live" ? source : null, proof);
    setLost(null);
    setLiveOrigin(mode === "live" ? source : null);
    setError("");
  }

  function save(next = scene, background = false) {
    if (invalid && !background) {
      setError("Correct the layer dimensions before saving.");
      return Promise.resolve(false as const);
    }
    return write(async () => {
      const updated = await sceneCommand<Scene>({
        action: "save",
        campaignId,
        scene: next.id ? next : { ...next, order: endOrder },
      });
      const saved = openDraft(updated);
      if (!background) {
        setDraft(saved);
        setSelected(
          updated.tracks?.[
            scene.tracks?.findIndex((t) => t.id === selected) ?? -1
          ]?.id ??
            updated.items[scene.items.findIndex((item) => item.id === selected)]
              ?.id ??
            initialLayer(updated),
        );
        const trackIndex = scene.tracks?.findIndex((t) => t.id === trackId);
        setTrackId(updated.tracks?.[trackIndex ?? -1]?.id);
        if (updated.id !== scene.id) {
          confirm(null);
          setLiveOrigin(null);
        }
      }
      return saved;
    });
  }

  const asking = useRef(false);
  function ask(question: Omit<Prompt, "resolve">) {
    if (asking.current) return Promise.resolve<Answer>("stay");
    asking.current = true;
    return new Promise<Answer>((resolve) =>
      setPrompt({
        ...question,
        resolve: (answer) => {
          setPrompt(null);
          asking.current = false;
          resolve(answer);
        },
      }),
    );
  }

  async function protect() {
    if (
      !mounted.current ||
      mounted.current.draft !== draft ||
      (mounted.current.modalOpen && !modalOpen) ||
      asking.current ||
      busy.current
    )
      return false;
    setLost(scene);
    confirm(null);
    const answer = await ask({
      title: "Keep this live copy?",
      message:
        "No screen can confirm this draft is recoverable. Save a separate scene before leaving, or stay and keep editing.",
      save: true,
      copy: true,
    });
    if (answer !== "save") return false;
    return save(duplicate(scene, endOrder));
  }

  async function leave(entering = false): Promise<boolean | Draft> {
    if (busy.current || asking.current || !mounted.current) return false;
    if (!entering) controller?.stopLive();
    if (invalid) {
      setError(
        "Correct the layer dimensions or press Escape in the field before leaving.",
      );
      return false;
    }
    if (!saved && lost === scene) return protect();
    if (liveOnly && controller) {
      const proof = receipt.current;
      const held = proof && (await controller.recoverable(proof));
      if (mounted.current?.draft !== draft || busy.current || asking.current)
        return false;
      if (!held || receipt.current !== proof || mounted.current.dirty)
        return protect();
    }
    if (!dirty) return true;
    const answer = await ask({
      title: "Unsaved scene",
      message:
        "Save changes to “" +
        (scene.name || "New scene") +
        "” before leaving Prepare?",
      destructive: "Discard",
      save: true,
    });
    if (answer === "save")
      return save(conflict ? duplicate(scene, endOrder) : scene);
    return answer === "discard";
  }

  useLayoutEffect(() =>
    registerSceneGuard(
      async () => !modalOpen && !staging.current && !!(await leave()),
    ),
  );
  useEffect(() => {
    if (!dirty && !pending && !liveOnly && !modalOpen) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, pending, liveOnly, modalOpen]);

  async function prepareLive(resetView: (incoming: Scene) => void) {
    if (mounted.current !== origin || modalOpen || offline) return;
    const decision = await leave(true);
    if (!decision) return;
    const expected = decision === true ? draft : decision;
    return (incoming: Scene, proof?: ScreenReceipt) => {
      const active = mounted.current;
      if (!active || active.campaignId !== campaignId) return false;
      if (
        active.modalOpen ||
        active.offline ||
        staging.current ||
        asking.current ||
        busy.current ||
        // Losing the last live copy makes this same draft unsaved. The
        // original leave check didn't ask for permission to discard it.
        (!dirty && active.dirty) ||
        (active.draft !== expected && active.draft !== draft)
      ) {
        setError("Prepare changed while loading. Choose Edit live again.");
        return false;
      }

      // A save alone does not repaint the TV. Reuse a newer file revision
      // only if everything, including private notes and hidden layers, matches.
      const file =
        decision !== true && decision.scene.id === incoming.id
          ? decision.scene
          : active.scenes.find((s) => s.id === incoming.id);
      const matches =
        file &&
        file.revision !== incoming.revision &&
        sameLayout({ ...incoming, revision: file.revision }, file);
      open(matches ? file : incoming, "live", incoming, proof);
      resetView(incoming);
      return true;
    };
  }

  async function navigate(next: Scene, mode: "saved" | "new" = "saved") {
    if (staging.current) return false;
    // When leaving can lose a copy, the library row from before the prompt
    // is not proof that its destination still exists.
    if (mode === "saved" && next.id && (dirty || liveOnly || lost === scene))
      return !!(await stage(next.id));
    const decision = await leave();
    if (!decision) return false;
    const active = mounted.current;
    if (
      !active ||
      active.campaignId !== campaignId ||
      (active.modalOpen && !modalOpen) ||
      busy.current ||
      asking.current ||
      (active.draft !== draft &&
        (decision === true || active.draft !== decision))
    )
      return false;
    open(next, mode);
    return true;
  }

  // Each cue is a new staging action, even if it references the same file.
  // A missing destination must never consume a discard decision.
  async function stage(id: string, valid?: (library: Library) => boolean) {
    if (busy.current || asking.current || staging.current) return false;
    if (offline) {
      setError("Reconnect to the host before loading another scene.");
      return false;
    }
    controller?.stopLive();
    controller?.closePanel();
    staging.current = true;
    setLoading(true);
    try {
      const decision = await leave();
      if (!decision || !mounted.current) return false;
      const ticket = ++request.current;
      const next = await sceneCommand<Library>({ action: "list", campaignId });
      if (liveOnly && decision === true && controller) {
        if (
          !receipt.current ||
          !(await controller.recoverable(receipt.current))
        ) {
          await protect();
          return false;
        }
      }
      const active = mounted.current;
      if (!active || active.campaignId !== campaignId) return false;
      if (
        active.offline ||
        active.modalOpen ||
        ticket !== request.current ||
        (active.draft !== draft &&
          (decision === true || active.draft !== decision)) ||
        (!dirty && active.dirty) ||
        busy.current ||
        asking.current
      ) {
        setError(
          "The draft or connection changed. Your draft stays here. Select the scene again.",
        );
        return false;
      }
      dispatchLibrary(next);
      const target = next.scenes.find((s) => s.id === id);
      if (!target) throw Error("This scene is missing. Your draft stays here.");
      if (valid && !valid(next))
        throw Error(
          "The playlist or beat changed. Check the cue and select it again.",
        );
      open(target, "saved");
      return target;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      staging.current = false;
      setLoading(false);
      if (pendingMediaRefresh.current) {
        pendingMediaRefresh.current = false;
        if (
          mounted.current?.campaignId === campaignId &&
          !mounted.current?.offline
        )
          void refresh();
      }
    }
  }

  async function remove() {
    if (!scene.id || conflict || invalid) return;
    controller?.stopLive();
    const answer = await ask({
      title: "Delete scene?",
      message:
        "Move “" +
        scene.name +
        "” to Recently deleted? Screens showing this scene will clear only after the move succeeds.",
      destructive: "Delete scene",
    });
    if (answer !== "discard") return;
    if ((library.sceneVersion ?? 1) < 2) {
      setError("Update the host to use recoverable scene deletion.");
      return;
    }
    const currentDraft = () =>
      mounted.current?.draft === draft && !busy.current;
    async function keep(title: string, read: () => Promise<Scene>) {
      const choice = await ask({
        title,
        message:
          "Recently deleted preserves only the saved file. Keep this version as a separate scene?",
        save: true,
        copy: true,
        destructive: "Discard",
      });
      if (choice === "stay" || !currentDraft()) return false;
      if (choice === "discard") return true;
      const copy = await read();
      return currentDraft() && !!(await save(duplicate(copy, endOrder), true));
    }
    try {
      if (dirty && !(await keep("Unsaved private edits", async () => scene)))
        return;
      await controller?.poll();
      const state = controller?.state.getState();
      if (state?.status && (state.busy || state.uncertain))
        throw Error("Check the screens before deleting.");
      const { status } = state ?? {};
      const targets =
        status?.screens?.filter((s) => s.sceneId === scene.id) ?? [];
      const copies = targets.map(({ target, revision, variant }) => ({
        target,
        revision,
        variant: variant ?? null,
      }));
      // An emergency Blank may already have removed the variant between
      // opening the question and polling. The local draft can be its last copy.
      if (liveOnly) {
        const proof = receipt.current;
        const held =
          proof &&
          status &&
          hasLiveCopy({ ...status, screens: targets }, proof);
        if (!held && !(await keep("Keep this live copy?", async () => scene)))
          return;
      }
      const reviewed = new Set<string>();
      for (const display of targets) {
        if (display.display !== "showing" || display.phase !== "connected")
          throw Error("Wait for screen confirmation before deleting.");
        if (!display.variant || reviewed.has(display.variant)) continue;
        if (
          !controller ||
          !status ||
          !(await keep("Live copy on Screen " + display.target, () =>
            controller.live(status, display),
          ))
        )
          return;
        reviewed.add(display.variant);
      }
      if (!currentDraft()) return;
      const moved = await write(async () => {
        await sceneCommand({
          action: "delete",
          campaignId,
          id: scene.id,
          revision: scene.revision,
          epoch: status?.epoch,
          copies,
        });
        open(newScene(), "saved");
        return true;
      });
      if (moved) void controller?.poll();
      return moved;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    }
  }

  function saveRecord(record: SceneRecord) {
    return write(() =>
      sceneCommand<SceneRecord>({ action: "saveRecord", campaignId, record }),
    );
  }

  function restore(entry: Scene) {
    return write(() =>
      sceneCommand<Scene>({
        action: "restore",
        campaignId,
        id: entry.id,
        revision: entry.revision,
      }),
    );
  }

  function reorder(step: 1 | -1) {
    const order = playOrder(scenes, index, step);
    if (order !== undefined && saved) void save({ ...scene, order });
  }

  function patch(change: Partial<Scene>, coalesce: boolean | string = false) {
    const time = performance.now();
    if (!busy.current) setDraft((prev) => edit(prev, change, coalesce, time));
  }
  function endBurst() {
    setDraft((prev) => (prev.burst ? { ...prev, burst: undefined } : prev));
  }
  function history(next: Draft) {
    if (busy.current || draft === next) return;
    const restored = next.scene.items.find(
      (i) => !scene.items.some((s) => s.id === i.id),
    );
    const restoredTrack = next.scene.tracks?.find(
      (t) => !scene.tracks?.some((s) => s.id === t.id),
    );
    if (
      restored ||
      restoredTrack?.video ||
      (!next.scene.items.some((i) => i.id === selected) &&
        !next.scene.tracks?.some((t) => t.id === selected))
    )
      setSelected(
        restored?.id ?? (restoredTrack?.video ? restoredTrack.id : undefined),
      );
    if (restoredTrack && !restoredTrack.video) setTrackId(restoredTrack.id);
    setDraft(next);
  }

  return {
    ...draft,
    saved,
    scene,
    selected,
    track:
      scene.tracks?.find((t) => t.id === trackId) ??
      scene.tracks?.find((t) => !t.video) ??
      scene.tracks?.[0],
    selectTrack: (id: string) => {
      endBurst();
      setTrackId(id);
    },
    setSelected: (id?: string) => {
      if (selected !== id) {
        endBurst();
        setSelected(id);
        setInvalid(false);
      }
    },
    invalid,
    setInvalid,
    endBurst,
    live,
    liveOrigin,
    liveOnly,
    dirty,
    conflict,
    pending,
    prompt,
    error,
    setError,
    library,
    loaded,
    current,
    index,
    endOrder,
    refresh,
    artVersion,
    thumbnailVersion,
    saveRecord,
    restore,
    navigate,
    stage,
    loading,
    offline,
    prepareLive,
    protect,
    remove,
    reorder,
    patch,
    save: async () => !!(await save()),
    copy: async () => !!(await save(duplicate(scene, endOrder))),
    variant: async (name: string) =>
      !invalid && !!(await save({ ...duplicate(scene, endOrder), name }, true)),
    saveCopy: async (variant: Scene) =>
      !!(await save(duplicate(variant, endOrder), true)),
    confirm,
    loseCopy: useCallback(
      (previous: Scene) => {
        setLost(previous);
        confirm(null);
      },
      [confirm],
    ),
    undo: () => history(undo(draft)),
    redo: () => history(redo(draft)),
  };
}
