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

  // Edit live reads from the host before calling navigate. A response
  // belongs to the draft and leave decision that were current at request time.
  const origin = useMemo(
    () => ({ campaignId, draft, dirty, conflict, modalOpen, prompt, pending }),
    [campaignId, draft, dirty, conflict, modalOpen, prompt, pending],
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
  async function write(job: () => Promise<void>) {
    if (busy.current) return false;
    busy.current = true;
    setWriting({ conflict });
    setError("");
    try {
      await job();
      await refresh();
      return true;
    } catch (err) {
      setError(errorMessage(err));
      await refresh();
      return false;
    } finally {
      setWriting(null);
      busy.current = false;
    }
  }

  function open(next: Scene, mode: "saved" | "new" | "live") {
    setDraft(openDraft(next, mode === "saved" ? next : null));
    setSelected(next.items[0]?.id);
    setLive(mode === "live" ? next : null);
    setLiveOrigin(mode === "live" ? next : null);
    setError("");
  }

  function save(next = scene, background = false) {
    return write(async () => {
      const updated = await sceneCommand<Scene>({
        action: "save",
        campaignId,
        scene: next.id ? next : { ...next, order: endOrder },
      });
      if (!background) {
        setDraft(openDraft(updated));
        setSelected(
          updated.items[scene.items.findIndex((item) => item.id === selected)]
            ?.id ?? updated.items[0]?.id,
        );
        if (updated.id !== scene.id) {
          setLive(null);
          setLiveOrigin(null);
        }
      }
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

  async function leave(): Promise<boolean | "saved"> {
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
    if (answer === "save") {
      const ok = await save(conflict ? duplicate(scene, endOrder) : scene);
      return ok ? "saved" : false;
    }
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

  async function navigate(
    next: Scene,
    mode: "saved" | "new" | "live" = "saved",
  ) {
    if (mode === "live" && mounted.current !== origin) {
      if (mounted.current)
        setError("Prepare changed while loading. Choose Edit live again.");
      return false;
    }
    const decision = await leave();
    if (!decision) return false;
    // Selecting the current file and choosing Save just replaced its revision.
    // Its pre-prompt library entry would immediately create a false conflict.
    if (
      decision === "saved" &&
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
    remove,
    reorder,
    patch,
    save: () => save(),
    copy: () => save(duplicate(scene, endOrder)),
    saveCopy: (variant: Scene) => save(duplicate(variant, endOrder), true),
    confirm: setLive,
    undo: () => setDraft(undo),
    redo: () => setDraft(redo),
  };
}
