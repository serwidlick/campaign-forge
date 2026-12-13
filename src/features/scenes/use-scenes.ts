import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { errorMessage, sceneCommand, storage } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";

import { registerSceneGuard } from "./leave";
import {
  duplicate,
  edit,
  newScene,
  openDraft,
  playOrder,
  redo,
  sameLayout,
  undo,
  type Draft,
  type Library,
  type Scene,
} from "./model";

type Answer = "save" | "discard" | "stay";
interface Prompt {
  title: string;
  message: string;
  destructive: string;
  save?: boolean;
  resolve: (answer: Answer) => void;
}

export function useScenes(initial?: Scene, modalOpen = false) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const [library, setLibrary] = useState<Library>({ scenes: [], media: [] });
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [writing, setWriting] = useState<{ conflict: boolean } | null>(null);
  const pending = writing !== null;
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [live, setLive] = useState<Scene | null>(null);
  // A link belongs to this opening of the editor. Reopening a library entry
  // (even one with the same id) must never resume publication.
  const [liveOrigin, setLiveOrigin] = useState<Scene | null>(null);
  const [draft, setDraft] = useState(() =>
    initial ? openDraft(initial, null) : openDraft(newScene()),
  );
  const [selected, setSelected] = useState(initial?.items[0]?.id);
  const busy = useRef(false);
  const request = useRef(0);
  const { scene } = draft;
  const { scenes } = library;
  const index = scenes.findIndex((s) => s.id === scene.id);
  const current = scenes[index];
  // A save can return the new revision before the refreshed library does.
  // Keep the previous conflict state until both sides have settled.
  const conflict =
    writing?.conflict ??
    (loaded && !!scene.id && (!current || current.revision !== scene.revision));
  const saved = sameLayout(scene, current);
  const liveOnly = !saved && live === scene;
  const dirty = draft.saved !== scene && !saved && !liveOnly;
  const endOrder = (scenes.at(-1)?.order ?? 0) + 10;

  // A delayed live response belongs only to the draft that requested it.
  const origin = useMemo(
    () => ({ campaignId, draft, scenes, modalOpen, dirty }),
    [campaignId, draft, scenes, modalOpen, dirty],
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
    try {
      const next = await sceneCommand<Library>({ action: "list", campaignId });
      if (request.current !== ticket) return;
      setLibrary(next);
      setLoaded(true);
    } catch (err) {
      if (request.current === ticket) setError(errorMessage(err));
    }
  }, [campaignId]);

  useEffect(() => {
    const reload = () => void refresh();
    reload();
    window.addEventListener("focus", reload);
    const unlisten = storage.onFilesChanged((changes) => {
      if (changes.scenesChanged) reload();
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

  function open(next: Scene, mode: "saved" | "new" | "live", source = next) {
    setDraft(openDraft(next, mode === "saved" ? next : null));
    setSelected(next.items[0]?.id);
    // The screen receipt and controller identify the exact host response,
    // even when the editor can use a newer, otherwise identical disk copy.
    setLive(mode === "live" ? source : null);
    setLiveOrigin(mode === "live" ? source : null);
    setError("");
  }

  function save(next = scene, background = false) {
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
          updated.items[scene.items.findIndex((item) => item.id === selected)]
            ?.id ?? updated.items[0]?.id,
        );
        if (updated.id !== scene.id) {
          setLive(null);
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

  async function leave(): Promise<boolean | Draft> {
    if (busy.current || asking.current) return false;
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

  useLayoutEffect(() => registerSceneGuard(async () => !!(await leave())));
  useEffect(() => {
    if (!dirty && !pending) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, pending]);

  async function prepareLive(resetView: () => void) {
    if (mounted.current !== origin || modalOpen) return;
    const decision = await leave();
    if (!decision) return;
    const expected = decision === true ? draft : decision;
    return (incoming: Scene) => {
      const active = mounted.current;
      if (!active || active.campaignId !== campaignId) return false;
      if (
        active.modalOpen ||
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
      open(matches ? file : incoming, "live", incoming);
      resetView();
      return true;
    };
  }

  async function navigate(next: Scene, mode: "saved" | "new" = "saved") {
    const decision = await leave();
    if (!decision) return false;
    // Selecting the current file and choosing Save just replaced its revision.
    // Its pre-prompt library entry would immediately create a false conflict.
    if (
      decision !== true &&
      mode === "saved" &&
      scene.id === next.id &&
      !conflict
    )
      return true;
    open(next, mode);
    return true;
  }

  async function remove() {
    if (!scene.id || conflict) return;
    const answer = await ask({
      title: "Delete scene?",
      message:
        "Remove “" +
        scene.name +
        "” and discard its draft? Any screens using it will go blank.",
      destructive: "Delete scene",
    });
    if (answer !== "discard") return;
    return write(async () => {
      await sceneCommand({
        action: "delete",
        campaignId,
        id: scene.id,
        revision: scene.revision,
      });
      open(newScene(), "saved");
      return true;
    });
  }

  function reorder(step: 1 | -1) {
    const order = playOrder(scenes, index, step);
    if (order !== undefined && saved) void save({ ...scene, order });
  }

  function patch(change: Partial<Scene>, coalesce = false) {
    if (!busy.current) setDraft((prev) => edit(prev, change, coalesce));
  }

  return {
    ...draft,
    saved,
    scene,
    selected,
    setSelected,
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
    navigate,
    prepareLive,
    remove,
    reorder,
    patch,
    save: async () => !!(await save()),
    copy: async () => !!(await save(duplicate(scene, endOrder))),
    saveCopy: async (variant: Scene) =>
      !!(await save(duplicate(variant, endOrder), true)),
    confirm: setLive,
    undo: () => setDraft(undo),
    redo: () => setDraft(redo),
  };
}
