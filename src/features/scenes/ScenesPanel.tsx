import {
  ArrowRight,
  Copy,
  Hand,
  LayoutTemplate,
  MousePointer2,
  Plus,
  Redo2,
  Save,
  Trash2,
  Undo2,
} from "lucide-react";
import {
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";

import { Button } from "@/components/Button";
import { useCampaignStore } from "@/stores/campaign-store";

import {
  catalog,
  describe,
  maxItems,
  newItem,
  pagedHandout,
  swap,
  transform,
  type Kind,
  type Scene,
  type SceneItem,
  type Sources,
} from "./model";
import { PictureLibrary } from "./PictureLibrary";
import { SceneAlert } from "./SceneAlert";
import { SceneCanvas } from "./SceneCanvas";
import { SceneDialog } from "./SceneDialog";
import { SceneMapPage } from "./SceneMapPage";
import { Inspector, ItemPicker } from "./SceneItems";
import { NewScene, SceneLibrary } from "./SceneLibrary";
import { SceneMode, SceneOutput } from "./SceneOutput";
import { choice, field, icon } from "./scene-style";
import { SceneScreens } from "./screen-context";
import { useScenes } from "./use-scenes";
import { useSceneMap } from "./use-scene-map";

type Modal = "create" | "add" | "pictures" | "import" | { pageId: string };
const tabs = ["Library", "Prepare", "Inspector"] as const;
const noScreen = () => () => {};

function useScenePointer(origin: Scene | null) {
  const controller = useContext(SceneScreens)?.controller;
  const point = useSyncExternalStore(
    controller?.state.subscribe ?? noScreen,
    () => {
      const live = controller?.state.getState().liveEdit;
      return live?.pointer && live.origin === origin
        ? controller?.point
        : undefined;
    },
  );
  useLayoutEffect(() => {
    if (!point) return;
    const hide = () => point(null);
    window.addEventListener("blur", hide);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("blur", hide);
      document.removeEventListener("visibilitychange", hide);
      hide();
    };
  }, [point]);
  return point;
}

export function ScenesPanel({ initial }: { initial?: Scene }) {
  const [modal, setModal] = useState<Modal>();
  const editor = useScenes(initial, !!modal);
  const point = useScenePointer(
    modal || editor.prompt ? null : editor.liveOrigin,
  );
  const { scene, selected, setSelected, patch, prompt, pending, library } =
    editor;
  const elements = useCampaignStore((s) => s.elements);
  const sources = useMemo(
    () => catalog(elements, library.media),
    [elements, library.media],
  );
  const [liveIds, setLiveIds] = useState<string[]>([]);
  // A new paint receipt rarely changes which saved scenes are on screen.
  const reportLive = useCallback((ids: string[]) => {
    setLiveIds((last) =>
      last.length === ids.length && last.every((id, i) => id === ids[i])
        ? last
        : ids,
    );
  }, []);
  const [replacement, setReplacement] = useState<SceneItem>();
  const dragging = useRef<[keyof Sources, string] | undefined>(undefined);
  const [tab, setTab] = useState<(typeof tabs)[number]>("Prepare");
  const [interacting, setInteracting] = useState(false);
  const maps = scene.items.filter(
    (item) =>
      item.kind === "map" &&
      !item.locked &&
      !item.hidden &&
      !describe(item, sources).warning,
  );
  const explore = interacting && maps.length > 0;
  const next = library.scenes[editor.index + 1];
  const portrait = scene.canvas[1] > scene.canvas[0];
  const canSave = !!scene.name.trim() && !editor.conflict && !editor.saved;

  function resetView() {
    setInteracting(false);
    setTab("Prepare");
  }

  async function open(nextScene: Scene, mode: "saved" | "new" = "saved") {
    setModal(undefined);
    if (await editor.navigate(nextScene, mode)) resetView();
  }

  function pick(item?: SceneItem) {
    if (!item && scene.items.length >= maxItems) {
      editor.setError(
        "Remove a layer before adding another. Scenes can hold 16 items.",
      );
      return;
    }
    setReplacement(item);
    setModal("add");
  }

  function update(item: SceneItem, merge = false) {
    patch(
      { items: scene.items.map((i) => (i.id === item.id ? item : i)) },
      merge,
    );
  }

  const navigation = useSceneMap(
    scene,
    explore ? selected : undefined,
    sources,
    (item) => {
      update(item);
      setTab("Prepare");
    },
    (pageId) => setModal({ pageId }),
  );

  function changeMode(next: boolean) {
    navigation.select();
    if (next && !maps.some((item) => item.id === selected))
      setSelected(maps.at(-1)?.id);
    setInteracting(next);
  }

  function place(
    kind: Kind,
    id?: string,
    replace?: SceneItem,
    x = 0.5,
    y = 0.5,
  ) {
    if (!replace && scene.items.length >= maxItems) return;
    const item = replace
      ? swap(replace, kind, id)
      : newItem(
          kind,
          id,
          scene.items.length
            ? transform([0.2, 0.2, 0.6, 0.6], "move", x - 0.5, y - 0.5)
            : [0, 0, 1, 1],
        );
    if (replace) update(item);
    else patch({ items: [...scene.items, item] });
    setInteracting(false);
    setSelected(item.id);
    setModal(undefined);
    setTab(kind === "text" ? "Inspector" : "Prepare");
  }

  function choose(kind: Kind, id?: string) {
    place(kind, id, replacement);
  }

  function shortcut(event: KeyboardEvent) {
    if (pending || (!event.ctrlKey && !event.metaKey)) return;
    const key = event.key.toLowerCase();
    if (key === "s") {
      event.preventDefault();
      if (canSave) void editor.save();
      return;
    }
    if (
      event.target instanceof HTMLInputElement ||
      event.target instanceof HTMLTextAreaElement
    )
      return;
    if (key === "z" || key === "y") {
      event.preventDefault();
      if (key === "y" || event.shiftKey) editor.redo();
      else editor.undo();
    }
  }

  return (
    <section
      aria-label="Scenes"
      className="@container relative flex h-full min-h-0 min-w-0 flex-1 flex-col bg-ink-950 text-ink-100"
      onKeyDown={shortcut}
    >
      <div className="flex justify-center gap-2 border-b border-ink-800 py-1 @min-[56rem]:hidden">
        {tabs.map((name) => (
          <button
            type="button"
            key={name}
            aria-pressed={tab === name}
            className={choice}
            onClick={() => setTab(name)}
          >
            {name}
          </button>
        ))}
      </div>
      {editor.error && (
        <SceneAlert
          message={editor.error}
          dismiss={() => editor.setError("")}
        />
      )}
      {editor.conflict && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 border-b border-ink-800 bg-amber-500/10 px-3 py-2 text-xs text-amber-300"
        >
          <span className="flex-1">
            {!editor.current
              ? "This scene is missing. Your draft is still here."
              : editor.liveOrigin
                ? "The screen copy differs from the saved scene. Save as a new scene to keep both."
                : "The saved scene has changed. Your draft is still here."}
          </span>
          {editor.current && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void open(editor.current!)}
            >
              Reload
            </Button>
          )}
          <Button size="sm" onClick={() => void editor.copy()}>
            Save as new scene
          </Button>
        </div>
      )}
      <fieldset
        disabled={pending}
        className="flex min-h-0 min-w-0 flex-1 disabled:opacity-70"
      >
        <aside
          className={
            (tab === "Library" ? "block" : "hidden") +
            " w-full min-w-0 shrink-0 border-r border-ink-800 bg-ink-900 @min-[56rem]:block @min-[56rem]:w-52 @min-[70rem]:w-60"
          }
        >
          <SceneLibrary
            editor={editor}
            sources={sources}
            live={liveIds}
            create={() => setModal("create")}
            open={(s) => void open(s)}
            pictures={() => setModal("pictures")}
            insert={(kind, id) => place(kind, id)}
            drag={(source) => {
              dragging.current = source;
            }}
          />
        </aside>
        <div
          className={
            (tab === "Prepare" ? "flex" : "hidden") +
            " min-h-0 min-w-0 flex-1 flex-col overflow-auto @min-[56rem]:flex"
          }
        >
          <div className="flex flex-wrap items-center gap-2 border-b border-ink-800 bg-ink-900 px-3 py-2">
            <div className="flex w-16 shrink-0 items-center">
              <SceneMode />
            </div>
            <input
              aria-label="Scene name · GM only"
              value={scene.name}
              placeholder="Scene name"
              maxLength={160}
              className="min-w-16 flex-1 rounded-md border border-transparent px-2 py-1 font-serif font-semibold hover:border-ink-700 focus:border-ember-400 focus:outline-none"
              onChange={(event) => patch({ name: event.target.value })}
            />
            <span
              role="status"
              className="w-17 shrink-0 text-right text-[11px] whitespace-nowrap text-ink-300"
            >
              {pending
                ? "Saving…"
                : editor.liveOnly
                  ? "Live only"
                  : editor.conflict
                    ? "Conflict"
                    : editor.saved
                      ? "Saved"
                      : editor.dirty
                        ? "Unsaved"
                        : "Private draft"}
            </span>
            <button
              className={icon}
              disabled={!editor.past.length}
              aria-label="Undo"
              title="Undo"
              onClick={editor.undo}
            >
              <Undo2 size={15} />
            </button>
            <button
              className={icon}
              disabled={!editor.future.length}
              aria-label="Redo"
              title="Redo"
              onClick={editor.redo}
            >
              <Redo2 size={15} />
            </button>
            {!editor.conflict && (
              <Button
                size="sm"
                title="Save scene (Ctrl/Cmd+S)"
                disabled={!canSave}
                onClick={() => void editor.save()}
              >
                <Save size={14} />
                Save scene
              </Button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 px-3 py-2">
            <div
              role="group"
              aria-label="Canvas mode"
              className="flex shrink-0 items-center rounded-lg border border-ink-700 bg-ink-900 p-0.5"
            >
              <button
                type="button"
                className={choice}
                aria-pressed={!explore}
                title="Move and resize scene layers"
                onClick={() => changeMode(false)}
              >
                <MousePointer2 size={13} className="@max-[28rem]:hidden" />{" "}
                Arrange
              </button>
              <button
                type="button"
                className={choice}
                aria-pressed={explore}
                title={
                  maps.length
                    ? "Pan, zoom and follow map links"
                    : "Add or unlock a visible map to interact"
                }
                disabled={!maps.length}
                onClick={() => changeMode(true)}
              >
                <Hand size={13} className="@max-[28rem]:hidden" /> Interact
              </button>
            </div>
            <Button
              size="sm"
              variant="ghost"
              className="border border-ink-700"
              disabled={scene.items.length >= maxItems}
              onClick={() => pick()}
            >
              <Plus size={14} />
              Add item
            </Button>
            <button
              className={choice + " @min-[56rem]:hidden"}
              aria-label="New from template"
              title="Start with a template"
              onClick={() => setModal("create")}
            >
              <LayoutTemplate size={14} />
              <span className="hidden @min-[36rem]:inline">
                New from template
              </span>
            </button>
            <select
              className="ml-auto min-w-0 rounded bg-ink-900 px-1.5 py-1 text-xs text-ink-200"
              aria-label="Canvas orientation"
              value={portrait ? "portrait" : "landscape"}
              onChange={(event) =>
                patch({
                  canvas: event.target.value === "portrait" ? [9, 16] : [16, 9],
                })
              }
            >
              <option value="landscape">Landscape</option>
              <option value="portrait">Portrait</option>
            </select>
          </div>
          <div className="flex min-h-52 flex-1 flex-col px-3">
            <SceneCanvas
              scene={scene}
              navigation={navigation}
              interacting={explore}
              onPoint={point}
              selected={selected}
              select={setSelected}
              update={update}
              add={() => pick()}
              swap={pick}
              drop={(x, y) => {
                const source = dragging.current;
                if (source) place(source[0], source[1], undefined, x, y);
                dragging.current = undefined;
              }}
              sources={sources}
            />
          </div>
          <div className="flex min-h-8 shrink-0 flex-wrap content-center items-center gap-1 px-3 pb-2 @max-[25rem]:min-h-15">
            {scene.id && !editor.conflict && (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void editor.copy()}
                >
                  <Copy size={14} />
                  Duplicate scene
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => void editor.remove()}
                >
                  <Trash2 size={14} />
                  Delete scene
                </Button>
              </>
            )}
            {next && (
              <Button
                size="sm"
                className="ml-auto"
                variant="ghost"
                onClick={() => void open(next)}
              >
                Next scene
                <ArrowRight size={14} />
              </Button>
            )}
          </div>
          <details className="border-t border-ink-800 px-3 py-2 text-xs text-ink-300">
            <summary className="cursor-pointer">GM notes · private</summary>
            <textarea
              aria-label="Private GM notes"
              rows={4}
              className={field + " mt-2"}
              value={scene.notes}
              onChange={(event) => patch({ notes: event.target.value })}
            />
          </details>
        </div>
        <aside
          className={
            (tab === "Inspector" ? "block" : "hidden") +
            " w-full min-w-0 shrink-0 overflow-auto border-l border-ink-800 bg-ink-900 @min-[56rem]:block @min-[56rem]:w-56 @min-[70rem]:w-64"
          }
        >
          <Inspector
            items={scene.items}
            navigation={navigation}
            interacting={explore}
            selected={selected}
            select={setSelected}
            sources={sources}
            update={update}
            replace={pick}
            arrange={(items) => patch({ items })}
          />
        </aside>
      </fieldset>
      <SceneOutput
        scene={scene}
        handoutId={pagedHandout(scene, sources)}
        library={library}
        liveBase={editor.live}
        liveOrigin={editor.liveOrigin}
        saved={editor.saved}
        liveOnly={editor.liveOnly}
        onEditLive={() => editor.prepareLive(resetView)}
        onConfirmed={editor.confirm}
        onStatus={reportLive}
        onSaveCopy={editor.saveCopy}
      />
      {typeof modal === "object" && (
        <SceneMapPage
          key={modal.pageId}
          id={modal.pageId}
          close={() => setModal(undefined)}
        />
      )}
      {modal === "create" && (
        <NewScene
          order={editor.endOrder}
          close={() => setModal(undefined)}
          create={(s) => void open(s, "new")}
        />
      )}
      {modal === "add" && (
        <ItemPicker
          item={replacement}
          choose={choose}
          sources={sources}
          close={() => setModal(undefined)}
          pictures={() => setModal("import")}
        />
      )}
      {(modal === "pictures" || modal === "import") && (
        <PictureLibrary
          scene={scene}
          library={library}
          refresh={editor.refresh}
          close={() => setModal(modal === "import" ? "add" : undefined)}
          choose={modal === "import" ? (id) => choose("image", id) : undefined}
        />
      )}
      {prompt && (
        <SceneDialog title={prompt.title} close={() => prompt.resolve("stay")}>
          <p>{prompt.message}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={() => prompt.resolve("stay")}>
              Stay
            </Button>
            <Button variant="danger" onClick={() => prompt.resolve("discard")}>
              {prompt.destructive}
            </Button>
            {prompt.save && (
              <Button onClick={() => prompt.resolve("save")}>
                {editor.conflict ? "Save as new scene" : "Save"}
              </Button>
            )}
          </div>
        </SceneDialog>
      )}
    </section>
  );
}
