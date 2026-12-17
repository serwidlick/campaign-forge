import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Bookmark,
  ChevronDown,
  ChevronRight,
  Copy,
  LayoutTemplate,
  Plus,
  Trash2,
} from "lucide-react";
import {
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import { flushSync } from "react-dom";

import { Button } from "@/components/Button";
import { canManageMedia } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";

import {
  catalog,
  describe,
  hasCamera,
  isWidget,
  maxItems,
  maxTracks,
  videoTracks,
  type SceneTrack,
  pageEligibility,
  type Kind,
  type Scene,
  type SceneItem,
  type Sources,
} from "./model";
import { addsDetails } from "./map-details";
import { emptySlot, placeLayer } from "./placement";
import { PlaylistEditor } from "./PlaylistEditor";
import { SceneQueue, BrowserSwitch } from "./SceneQueue";
import { useSceneQueue } from "./use-scene-queue";
import { WorkspaceTools } from "./WorkspaceTools";
import { OrganiseScenes } from "./OrganiseScenes";
import { recordsOf } from "./records";
import { MarkSurface } from "./MarkSurface";
import { CameraBookmarks, SaveVariant } from "./SceneTakes";
import { MediaLibrary, type RenderMedia } from "./MediaLibrary";
import { TrackPicker } from "./TrackPicker";
import { AudioWorkspace } from "./AudioWorkspace";
import { addToGroup, lastAudioGroup, newAudioTrack } from "./audio/groups";
import { placeAudioTrack, type AudioTrackTarget } from "./audio/track-order";
import { TrackInspector } from "./TrackInspector";
import { CueWorkspace } from "./CueWorkspace";
import { SceneHeader, WorkspaceTabs, type WorkspaceName } from "./SceneHeader";
import { SaveMix } from "./SaveMix";
import { appendTrack, withTrack } from "./media-model";
import type { DisplayRow } from "./display-status";
import { screenAudience } from "@/features/table/screen-status";
import { useLiveSources } from "./use-live-sources";
import { SceneAlert } from "./SceneAlert";
import { SceneChecks } from "./scene-checks";
import { SceneCanvas } from "./SceneCanvas";
import { SceneDialog } from "./SceneDialog";
import { SceneMapPage } from "./SceneMapPage";
import { Inspector, ItemPicker } from "./SceneItems";
import { MenuItem, MenuNote } from "./SceneMenu";
import { SceneLayers } from "./SceneLayers";
import { useLayerNames } from "./layer-names";
import { NewScene, SceneLibrary } from "./SceneLibrary";
import { SceneOutput } from "./SceneOutput";
import { choice, field } from "./scene-style";
import { SceneScreens } from "./screen-context";
import { useScenes } from "./use-scenes";
import { useSceneMap } from "./use-scene-map";
import { useVisualCues } from "./use-visual-cues";

type Modal =
  | "variant"
  | "create"
  | "organise"
  | "playlist"
  | "newPlaylist"
  | "add"
  | "pictures"
  | "import"
  | "video"
  | { replace: SceneTrack }
  | { audio: true; initialClip?: string }
  | { pageId: string };
type CompactPanel = "Browse" | "Scene" | "Inspector";
const mode =
  "rounded-[5px] px-2.5 py-[3px] text-ink-300 hover:text-ink-100 disabled:cursor-not-allowed disabled:opacity-40 aria-pressed:bg-ink-800 aria-pressed:text-ink-100";
const noScreen = () => () => {};

function useScenePointer(origin: Scene | null) {
  const controller = useContext(SceneScreens)?.controller;
  return useSyncExternalStore(controller?.state.subscribe ?? noScreen, () => {
    const state = controller?.state.getState();
    const active = state?.activeTool;
    return active?.source === "edit" &&
      active.tool.kind === "pointer" &&
      state?.liveEdit?.origin === origin
      ? controller?.point
      : undefined;
  });
}

export function ScenesPanel({
  initial,
  openMedia,
}: {
  initial?: Scene;
  openMedia?: boolean;
}) {
  const [modal, setModal] = useState<Modal | undefined>(
    openMedia ? "pictures" : undefined,
  );
  const connection = useContext(SceneScreens);
  const controller = connection?.controller;
  const offline = !!connection?.offline;
  const editor = useScenes(initial, !!modal, controller, offline);
  const screenMode = useSyncExternalStore(
    controller?.state.subscribe ?? noScreen,
    () => {
      const state = controller?.state.getState();
      return state?.busy === "select"
        ? "switching"
        : state?.liveEdit && state.liveEdit.destination === undefined
          ? "live"
          : "idle";
    },
  );
  const broadcasting = screenMode === "live";
  useLayoutEffect(() => {
    if (modal || editor.prompt) controller?.stopTool("edit");
  }, [controller, modal, editor.prompt]);
  const point = useScenePointer(
    modal || editor.prompt ? null : editor.liveOrigin,
  );
  const { scene, selected, setSelected, patch, prompt, pending, library } =
    editor;
  const { group, toggle, clearGroup } = editor.layers;
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const elements = useCampaignStore((s) => s.elements);
  const sources = useMemo(
    () => catalog(elements, library.media),
    [elements, library.media],
  );
  const { checkSource, checkingMap, cancelCheck } = useLiveSources(
    controller,
    scene,
    sources,
    editor.setError,
    modal,
  );
  const pages = pageEligibility(scene, sources);
  const hasPageTarget = useSyncExternalStore(
    controller?.state.subscribe ?? noScreen,
    () =>
      screenAudience(controller?.state.getState().status ?? null).targets
        .length > 0,
  );
  const pageReason =
    pages.reason ??
    (offline || !connection?.hosting || !hasPageTarget
      ? "Connect a screen to preview pages."
      : undefined);
  const [liveRows, setLiveRows] = useState<DisplayRow[]>([]);
  const reportLive = useCallback((rows: DisplayRow[]) => {
    setLiveRows((prev) =>
      JSON.stringify(prev) === JSON.stringify(rows) ? prev : rows,
    );
  }, []);
  const [replacement, setReplacement] = useState<SceneItem>();
  // Importing a picture temporarily replaces the picker with the library.
  const [keepFraming, setKeepFraming] = useState(false);
  const [dragging, setDragging] = useState<[keyof Sources, string]>();
  const textInput = useRef<HTMLTextAreaElement>(null);
  const player = useRef<HTMLVideoElement>(null);
  const trackInspector = useRef<HTMLElement>(null);
  const mediaEnabled = canManageMedia();
  const trackEditing = mediaEnabled && !broadcasting && !offline;
  const visual = useVisualCues(editor, broadcasting, sources, trackEditing);
  const properties = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (properties.current) properties.current.scrollTop = 0;
  }, [selected, visual.editing]);
  const videos = useMemo(() => videoTracks(scene), [scene]);
  // Include hidden and read-only videos in collision detection on every GM.
  const identities = useLayerNames(campaignId, scene, videos, sources);
  const selectedVideo = videos.find((t) => t.id === selected);
  const canAddTrack = trackEditing && (scene.tracks?.length ?? 0) < maxTracks;
  const canAddVideo = canAddTrack;
  const [tab, setTab] = useState<CompactPanel>("Scene");
  const [interacting, setInteracting] = useState(false);
  const [moving, setMoving] = useState(false);
  const [snap, setSnap] = useState(true);
  const [zoom, setZoom] = useState(1);
  const panelId = useId();
  const [view, setView] = useState<WorkspaceName>("Scene");
  const [trackSettings, setTrackSettings] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [dismissedConflict, setDismissedConflict] = useState<string>();
  const conflict = editor.conflict
    ? JSON.stringify([scene.id, scene.revision, editor.current?.revision])
    : undefined;
  const showConflict = conflict && dismissedConflict !== conflict;
  const audio = mediaEnabled && view === "Audio" && !broadcasting;
  const hasCues = visual.available;
  const cueTab = hasCues && view === "Cues" && !broadcasting;
  const active: WorkspaceName = audio ? "Audio" : cueTab ? "Cues" : "Scene";
  const compact = !audio && tab === "Inspector";
  const cameras = scene.items.filter(
    (item) =>
      hasCamera(item) &&
      !item.locked &&
      !item.hidden &&
      !describe(item, sources).warning,
  );
  const explore = interacting && cameras.length > 0;
  const next = library.scenes[editor.index + 1];
  const portrait = scene.canvas[1] > scene.canvas[0];
  const full = scene.items.length >= maxItems && !scene.items.some(emptySlot);
  const canSave =
    !offline &&
    !editor.invalid &&
    !!scene.name.trim() &&
    !editor.conflict &&
    !editor.saved;

  function changeWorkspace(name: WorkspaceName) {
    if (active !== name) visual.close();
    editor.endBurst();
    setView(name);
    setTab("Scene");
  }

  function resetView() {
    visual.close();
    setZoom(1);
    clearGroup();
    setInteracting(false);
    setTab("Scene");
  }

  const browser = useSceneQueue(editor, screenMode === "switching", () => {
    setView("Scene");
    resetView();
  });
  function editPlaylist(fresh: boolean) {
    browser.stop();
    editor.setError("");
    setModal(fresh ? "newPlaylist" : "playlist");
  }

  async function open(
    nextScene: Scene,
    mode: "saved" | "new" | "encounter" = "saved",
  ) {
    setModal(undefined);
    if (await editor.navigate(nextScene, mode)) {
      browser.openLibrary();
      if (mode !== "saved") setView("Scene");
      resetView();
    }
  }

  function pick(item?: SceneItem) {
    if (!item && full && !canAddVideo) {
      editor.setError(
        "Remove a layer before adding another. Scenes can hold 16 items.",
      );
      return;
    }
    editor.setError("");
    setReplacement(item);
    setKeepFraming(false);
    setModal("add");
  }

  function update(item: SceneItem, merge: boolean | string = false) {
    const video = videos.find((t) => t.id === item.id);
    if (video) {
      if (trackEditing && !video.video.locked && !video.video.frameLocked)
        patch(
          withTrack(scene, {
            ...video,
            video: { ...video.video, rect: item.rect },
          }),
          merge,
        );
      return;
    }
    const original = scene.items.find((i) => i.id === item.id);
    const apply = () =>
      patch(
        { items: scene.items.map((i) => (i.id === item.id ? item : i)) },
        merge,
      );
    if (
      original &&
      (original.sourceId !== item.sourceId ||
        (original.hidden && !item.hidden) ||
        addsDetails(original.annotations, item.annotations))
    )
      void checkSource(item, apply);
    else apply();
  }

  const navigation = useSceneMap(
    scene,
    selected,
    explore,
    sources,
    (item) => {
      update(item);
      setTab("Scene");
    },
    (pageId) => setModal({ pageId }),
    offline,
  );

  function changeMode(next: boolean) {
    visual.close();
    clearGroup();
    navigation.select();
    if (next && !cameras.some((item) => item.id === selected))
      setSelected(cameras.at(-1)?.id);
    setInteracting(next);
  }

  function place(
    kind: Kind,
    id?: string,
    replace?: SceneItem,
    at?: [number, number],
    text?: string,
  ) {
    const result = placeLayer(scene.items, {
      kind,
      portrait,
      overVideo: videos.some((track) => !track.video.hidden),
      sourceId: id,
      replace,
      keepFraming: !!replace && keepFraming,
      at,
      text,
    });
    if (!("items" in result)) {
      editor.setError(result.error);
      return;
    }
    void checkSource(result.item, () => {
      visual.close();
      patch({ items: result.items });
      setInteracting(false);
      setSelected(result.item.id);
      setModal(undefined);
      editor.setError("");
      setView("Scene");
      setTab(kind === "text" || isWidget(kind) ? "Inspector" : "Scene");
    });
  }

  function choose(kind: Kind, id?: string, text?: string) {
    place(kind, id, replacement, undefined, text);
  }

  function shortcut(event: KeyboardEvent) {
    if (pending || editor.loading || (!event.ctrlKey && !event.metaKey)) return;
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

  // Keep the host's workspace tabs in place during the first library read.
  const showCues = hasCues || (!editor.loaded && !editor.libraryUnavailable);
  const workspace =
    showCues || mediaEnabled
      ? {
          active,
          showAudio: mediaEnabled,
          showCues,
          cuesUnavailable: broadcasting
            ? "Use Now playing to trigger live cues."
            : editor.invalid
              ? "Correct the layer dimensions before switching to Cues."
              : undefined,
          panelId,
          change: changeWorkspace,
          disabled: pending || editor.loading || moving,
          audioUnavailable: broadcasting
            ? "Use Now playing for live sound. Stop live editing to change the saved mix."
            : editor.invalid
              ? "Correct the layer dimensions before switching to Audio."
              : undefined,
        }
      : undefined;
  const replaceTrack = (replace: SceneTrack) => setModal({ replace });
  function chooseTrack(track: SceneTrack, place?: AudioTrackTarget) {
    if (!trackEditing || pending || editor.loading) return;
    // Audio goes into the groups the Audio tab shows. Videos are layers.
    const target = editor;
    const mix = target.scene;
    if (typeof modal === "object" && "replace" in modal) {
      if (!mix.tracks?.includes(modal.replace)) return;
      target.patch(withTrack(mix, track));
    } else {
      if (!canAddTrack || (track.video && !canAddVideo)) return;
      let change: Partial<Scene>;
      if (!track.video) {
        change = addToGroup(mix, track, place?.groupId);
        if (!change.tracks) return;
      } else change = appendTrack(mix, track);
      // A dragged recording lands where it was dropped, in one undo step.
      if (place?.anchorId)
        change = {
          ...change,
          ...placeAudioTrack({ ...mix, ...change }, track.id, place),
        };
      target.patch(change);
    }
    setModal(undefined);
    if (track.video) {
      visual.close();
      setSelected(track.id);
      setInteracting(false);
      setView("Scene");
      setTab("Inspector");
    } else {
      editor.selectTrack(track.id);
      changeWorkspace("Audio");
    }
  }
  // The picker owns the return path, so opening Media preserves the form.
  const renderMedia: RenderMedia = (actions) =>
    campaignId && (
      <MediaLibrary
        key={campaignId}
        campaignId={campaignId}
        scene={scene}
        library={library}
        refresh={editor.refresh}
        {...actions}
      />
    );

  const notesToggle = (
    <button
      type="button"
      className="flex min-w-0 shrink-0 items-center gap-1 rounded py-1 text-xs text-ink-300 hover:text-ink-100"
      aria-label="GM notes · private"
      aria-expanded={notesOpen}
      title="Private GM notes · never shown to players"
      onClick={() => setNotesOpen(!notesOpen)}
    >
      <ChevronRight
        size={13}
        aria-hidden
        className={"shrink-0 " + (notesOpen ? "rotate-90" : "")}
      />
      GM notes
      {scene.notes.trim() && !notesOpen && (
        <span
          className="size-1.5 shrink-0 rounded-full bg-ember-400"
          title="Notes added"
        />
      )}
    </button>
  );
  const canArrange = scene.items.length > 0 || !!scene.tracks?.length;
  const sceneActions = !!scene.id && !editor.conflict;
  const playOrder = editor.index >= 0 && !(browser.inQueue && browser.active);
  const options = (
    <>
      {canArrange && (
        <MenuItem
          disabled={offline || editor.invalid}
          onClick={() => {
            editor.setError("");
            setModal("variant");
          }}
        >
          <Bookmark size={14} aria-hidden /> Save variant
        </MenuItem>
      )}
      {sceneActions && (
        <MenuItem
          disabled={offline || editor.invalid}
          onClick={() => void editor.copy()}
        >
          <Copy size={14} aria-hidden /> Duplicate scene
        </MenuItem>
      )}
      {playOrder && (
        <>
          <MenuItem
            disabled={!editor.saved || editor.index === 0}
            title={editor.saved ? undefined : "Save first to change play order"}
            onClick={() => editor.reorder(-1)}
          >
            <ArrowUp size={14} aria-hidden /> Move scene earlier
          </MenuItem>
          <MenuItem
            disabled={
              !editor.saved || editor.index === library.scenes.length - 1
            }
            title={editor.saved ? undefined : "Save first to change play order"}
            onClick={() => editor.reorder(1)}
          >
            <ArrowDown size={14} aria-hidden /> Move scene later
          </MenuItem>
        </>
      )}
      {!browser.inQueue && next && (
        <MenuItem onClick={() => void open(next)}>
          <ArrowRight size={14} aria-hidden />
          <span className="min-w-0 truncate">Open next · {next.name}</span>
        </MenuItem>
      )}
      {sceneActions && (
        <MenuItem
          className="text-red-300"
          disabled={offline || editor.invalid}
          onClick={() => void editor.remove()}
        >
          <Trash2 size={14} aria-hidden /> Delete scene
        </MenuItem>
      )}
      {!canArrange && !sceneActions && !playOrder && (
        <MenuNote>Add an item or save the scene to see more options.</MenuNote>
      )}
    </>
  );

  const content = (
    <SceneChecks.Provider value={editor.checks}>
      <SceneHeader
        editor={editor}
        live={broadcasting}
        workspace={workspace}
        canSave={canSave}
        resolveConflict={() => setDismissedConflict(undefined)}
        options={options}
      />
      <div className="flex flex-wrap items-center justify-center gap-1 border-b border-ink-800 py-1 @max-[23rem]:gap-0 @max-[23rem]:[&_button]:px-1 @min-[56rem]:hidden">
        <BrowserSwitch
          active={tab === "Browse" ? browser.inQueue : undefined}
          disabled={browser.loading}
          choose={(queue) => {
            window.dispatchEvent(new Event("scene-audition"));
            browser.setInQueue(queue);
            setTab("Browse");
          }}
        />
        {workspace ? (
          <WorkspaceTabs
            workspace={workspace}
            mobile
            obscured={tab !== "Scene"}
          />
        ) : (
          <button
            type="button"
            className={choice}
            aria-pressed={tab === "Scene"}
            onClick={() => setTab("Scene")}
          >
            Scene
          </button>
        )}
        {!cueTab && (
          <button
            type="button"
            className={choice}
            aria-pressed={audio ? undefined : tab === "Inspector"}
            disabled={audio && (!editor.track || tab === "Browse")}
            onClick={() => {
              if (audio) {
                flushSync(() => setTrackSettings(true));
                trackInspector.current?.scrollIntoView({ block: "start" });
              } else setTab(tab === "Inspector" ? "Scene" : "Inspector");
            }}
          >
            Inspector
          </button>
        )}
      </div>
      {(editor.error || showConflict) && (
        <div className="relative z-20 h-0 shrink-0">
          <div className="absolute inset-x-2 top-2 mx-auto flex max-h-[35dvh] w-fit max-w-[min(28rem,calc(100%-1rem))] flex-col items-center gap-2 overflow-y-auto overscroll-contain">
            {editor.error && (
              <SceneAlert
                inline
                message={editor.error}
                dismiss={() => editor.setError("")}
              />
            )}
            {showConflict && (
              <SceneAlert
                inline
                tone="warning"
                dismissLabel="Dismiss conflict notice"
                dismiss={() => setDismissedConflict(conflict)}
                message={
                  <>
                    {!editor.current
                      ? "This scene is missing. Your draft is still here."
                      : editor.liveOrigin
                        ? "The screen copy differs from the saved scene. Save as a new scene to keep both."
                        : "The saved scene has changed. Your draft is still here."}
                    <span className="mt-2 flex flex-wrap items-center gap-2">
                      {editor.current && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void open(editor.current!)}
                        >
                          Reload
                        </Button>
                      )}
                      <Button
                        size="sm"
                        disabled={offline || editor.invalid}
                        onClick={() => void editor.copy()}
                      >
                        Save as new scene
                      </Button>
                    </span>
                  </>
                }
              />
            )}
          </div>
        </div>
      )}
      <div
        inert={pending || editor.loading}
        aria-busy={pending || editor.loading}
        className="flex min-h-0 min-w-0 flex-1 flex-col aria-busy:opacity-70 @min-[56rem]:flex-row"
      >
        <aside
          className={
            (tab === "Browse" ? "flex" : "hidden") +
            " min-h-0 w-full min-w-0 flex-col border-r border-ink-800 @max-[56rem]:flex-1 @min-[56rem]:flex @min-[56rem]:w-[168px] @min-[56rem]:shrink-0 @min-[70rem]:w-52"
          }
        >
          <div className="hidden shrink-0 px-2 pt-2 @min-[56rem]:block">
            <BrowserSwitch
              active={browser.inQueue}
              disabled={browser.loading}
              choose={browser.setInQueue}
            />
          </div>
          {browser.inQueue ? (
            <SceneQueue
              browser={browser}
              live={broadcasting}
              edit={editPlaylist}
              media={mediaEnabled ? () => setModal("pictures") : undefined}
              rows={liveRows}
              revision={editor.thumbnailVersion}
            />
          ) : (
            <SceneLibrary
              editor={editor}
              sources={sources}
              live={liveRows}
              create={() => setModal("create")}
              open={(s) => void open(s)}
              organise={() => setModal("organise")}
              pictures={() => setModal("pictures")}
              insert={(kind, id) => place(kind, id)}
              drag={setDragging}
            />
          )}
        </aside>
        <div
          id={panelId}
          role={workspace ? "tabpanel" : undefined}
          aria-label={workspace ? active : undefined}
          className={
            (tab === "Browse" ? "hidden" : "flex") +
            " min-h-0 min-w-0 flex-1 flex-col @min-[56rem]:flex @min-[56rem]:flex-row"
          }
        >
          {cueTab ? (
            <CueWorkspace
              key={JSON.stringify([campaignId, scene.id])}
              editor={editor}
              sources={sources}
              visual={visual}
            />
          ) : audio ? (
            <AudioWorkspace
              editor={editor}
              inspector={trackInspector}
              settings={trackSettings}
              showSettings={setTrackSettings}
              replace={replaceTrack}
              add={chooseTrack}
              open={(s) => void open(s)}
              media={(initialClip) => setModal({ audio: true, initialClip })}
              editVideo={(id) => {
                setSelected(id);
                setInteracting(false);
                setView("Scene");
                setTab("Inspector");
              }}
            />
          ) : (
            <>
              <div
                className={
                  (compact
                    ? "@max-[56rem]:h-[clamp(4rem,25%,14rem)] @max-[56rem]:flex-none "
                    : "") +
                  "flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-auto px-[18px] pt-3 pb-1 @max-[28rem]:px-2"
                }
              >
                <div
                  className={
                    (compact ? "@max-[56rem]:hidden " : "") +
                    "flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1.5"
                  }
                >
                  <div className="flex min-h-[34px] items-center gap-2.5 @max-[32rem]:w-full">
                    <button
                      type="button"
                      aria-label="Add item"
                      title="Add an item to the scene"
                      className="inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-[7px] border border-ink-700 px-[11px] text-[13px] text-ink-100 hover:bg-ink-800 disabled:cursor-not-allowed disabled:text-ink-500"
                      disabled={full && !canAddVideo}
                      onClick={() => pick()}
                    >
                      <Plus size={13} aria-hidden />
                      Add
                    </button>
                    <button
                      className={choice + " @min-[56rem]:hidden"}
                      aria-label="New from template"
                      title="Start with a template"
                      onClick={() => setModal("create")}
                    >
                      <LayoutTemplate size={14} />
                      <span className="hidden @min-[40rem]:inline">
                        New from template
                      </span>
                    </button>
                    {scene.items.some(hasCamera) && (
                      <div
                        role="group"
                        aria-label="Canvas mode"
                        className="flex shrink-0 items-center rounded-lg border border-ink-700 p-[3px] text-[13px] @max-[32rem]:ml-auto"
                      >
                        <button
                          type="button"
                          className={mode}
                          aria-pressed={!explore}
                          title="Move and resize scene layers"
                          onClick={() => changeMode(false)}
                        >
                          Arrange
                        </button>
                        <button
                          type="button"
                          className={mode}
                          aria-pressed={explore}
                          title={
                            cameras.length
                              ? "Pan and zoom maps and pictures, or follow map links"
                              : "Add or unlock a visible map or picture to interact"
                          }
                          disabled={!cameras.length}
                          onClick={() => changeMode(true)}
                        >
                          Interact
                        </button>
                      </div>
                    )}
                  </div>
                  <WorkspaceTools
                    zoom={zoom}
                    setZoom={setZoom}
                    snap={snap}
                    setSnap={setSnap}
                  />
                  <label className="relative flex shrink-0 items-center text-[13px] text-ink-300 hover:text-ink-100">
                    <select
                      className="appearance-none rounded bg-transparent py-1 pr-4 pl-1 focus-visible:outline-2 focus-visible:outline-ember-400"
                      aria-label="Canvas orientation"
                      title="Canvas orientation"
                      value={portrait ? "portrait" : "landscape"}
                      onChange={(event) =>
                        patch({
                          canvas:
                            event.target.value === "portrait"
                              ? [9, 16]
                              : [16, 9],
                        })
                      }
                    >
                      <option value="landscape">16:9</option>
                      <option value="portrait">9:16</option>
                    </select>
                    <ChevronDown
                      size={12}
                      aria-hidden
                      className="pointer-events-none absolute right-0"
                    />
                  </label>
                </div>
                <div
                  className={
                    (compact ? "@max-[56rem]:min-h-0 " : "") +
                    "flex min-h-52 flex-1 flex-col"
                  }
                >
                  <SceneCanvas
                    identities={identities}
                    scene={scene}
                    library={library}
                    player={player}
                    videoEditing={trackEditing}
                    navigation={navigation}
                    interacting={explore}
                    onPoint={point}
                    onMoving={setMoving}
                    marks={
                      controller && broadcasting ? (
                        <MarkSurface controller={controller} />
                      ) : undefined
                    }
                    notes={notesToggle}
                    group={group}
                    toggle={toggle}
                    moveFrames={(items, merge) => patch({ items }, merge)}
                    snap={snap}
                    zoom={zoom}
                    compact={compact}
                    selected={selected}
                    select={(id) => {
                      visual.close();
                      setSelected(id);
                    }}
                    update={update}
                    add={() => pick()}
                    swap={pick}
                    editingText={(item) => {
                      visual.close();
                      setSelected(item.id);
                      setTab("Inspector");
                      requestAnimationFrame(() => {
                        const input = textInput.current;
                        const section = input?.closest("details");
                        if (section) section.open = true;
                        input?.focus();
                      });
                    }}
                    dragging={dragging?.[0]}
                    drop={(x, y) => {
                      if (dragging)
                        place(dragging[0], dragging[1], undefined, [x, y]);
                      setDragging(undefined);
                    }}
                    sources={sources}
                  />
                </div>
                {notesOpen && (
                  <textarea
                    aria-label="Private GM notes"
                    rows={4}
                    className={
                      (compact ? "@max-[56rem]:hidden " : "") +
                      field +
                      " shrink-0"
                    }
                    value={scene.notes}
                    onBlur={editor.endBurst}
                    onChange={(event) =>
                      patch({ notes: event.target.value }, "notes")
                    }
                  />
                )}
              </div>
              <aside
                aria-label="Scene inspector"
                className={
                  (tab === "Inspector" ? "flex" : "hidden") +
                  " w-full min-h-0 min-w-0 flex-1 flex-col overflow-auto [container-type:size] border-l border-ink-800 bg-ink-900 @min-[56rem]:flex-none @min-[56rem]:flex @min-[56rem]:w-[232px] @min-[70rem]:w-64"
                }
              >
                <SceneLayers
                  identities={identities}
                  library={library}
                  items={scene.items}
                  videos={mediaEnabled ? videos : []}
                  sources={sources}
                  selected={selected}
                  select={(id) => {
                    visual.close();
                    if (videos.some((track) => track.id === id))
                      setInteracting(false);
                    setSelected(id);
                  }}
                  group={group}
                  toggle={toggle}
                  interacting={explore}
                  live={broadcasting}
                  update={update}
                  updateVideo={
                    trackEditing
                      ? (track, key) => {
                          const video = track.video;
                          if (track === selectedVideo && !video[key])
                            player.current?.pause();
                          patch(
                            withTrack(scene, {
                              ...track,
                              video: { ...video, [key]: !video[key] },
                            }),
                          );
                        }
                      : undefined
                  }
                />
                <div
                  ref={properties}
                  className="min-h-0 flex-1 overflow-auto [scrollbar-gutter:stable]"
                >
                  {!visual.editing && !mediaEnabled && !broadcasting && (
                    <div className="mx-3.5 space-y-1 text-xs">
                      {!!scene.tracks?.length && (
                        <p className="py-2 text-ink-300">
                          Audio & video · {scene.tracks.length}. Edit playback
                          copies on the campaign computer.
                        </p>
                      )}
                      <SaveMix editor={editor} open={(s) => void open(s)} />
                    </div>
                  )}
                  {!visual.editing && (
                    <Inspector
                      identities={identities}
                      canvas={scene.canvas}
                      offline={offline || pending || editor.loading}
                      live={broadcasting}
                      checkingMap={checkingMap}
                      cancelCheck={cancelCheck}
                      camera={(item) =>
                        !offline ? (
                          <CameraBookmarks
                            key={item.id + item.sourceId}
                            editor={editor}
                            item={item}
                            live={broadcasting}
                            update={update}
                          />
                        ) : null
                      }
                      items={scene.items}
                      navigation={navigation}
                      interacting={explore}
                      selected={selected}
                      hasVideo={!!selectedVideo}
                      select={setSelected}
                      sources={sources}
                      update={update}
                      replace={pick}
                      invalid={editor.setInvalid}
                      pageReason={pageReason}
                      restoreText={(id) => {
                        const confirmed =
                          controller?.state.getState().liveEdit?.confirmed;
                        return (
                          [
                            confirmed,
                            editor.live,
                            editor.current,
                            editor.liveOrigin,
                            ...editor.past.slice().reverse(),
                          ]
                            .find((s) =>
                              s?.items.some(
                                (i) =>
                                  i.id === id &&
                                  i.kind === "text" &&
                                  i.text?.trim(),
                              ),
                            )
                            ?.items.find((i) => i.id === id)?.text ?? undefined
                        );
                      }}
                      inputRef={textInput}
                      endBurst={editor.endBurst}
                      arrange={(items) => patch({ items })}
                    />
                  )}
                  {!visual.editing && mediaEnabled && selectedVideo && (
                    <TrackInspector
                      key={selectedVideo.id}
                      editor={editor}
                      track={selectedVideo}
                      replace={replaceTrack}
                      visual={{
                        identity: identities.get(selectedVideo.id)!,
                        live: broadcasting,
                        player,
                        editSoundtrack: () => {
                          editor.selectTrack(selectedVideo.id);
                          setTrackSettings(true);
                          changeWorkspace("Audio");
                        },
                      }}
                    />
                  )}
                </div>
              </aside>
            </>
          )}
        </div>
      </div>
      <SceneOutput
        cue={browser.current}
        cuePreview={browser.preview}
        clearCuePreview={browser.clearPreview}
        moving={moving}
        scene={scene}
        compact={compact}
        blocked={
          browser.blocked || browser.loading || pending || editor.invalid
        }
        pageSource={pages.source}
        pageReason={pageReason}
        checks={editor.checks}
        library={library}
        liveBase={editor.live}
        liveOrigin={editor.liveOrigin}
        saved={editor.saved}
        liveOnly={editor.liveOnly}
        onEditLive={() =>
          editor.prepareLive((incoming) => {
            browser.openLive(incoming);
            setView("Scene");
            resetView();
          })
        }
        onConfirmed={editor.confirm}
        onLost={editor.loseCopy}
        onMissingCopy={editor.protect}
        onStatus={reportLive}
        onSaveCopy={editor.saveCopy}
      />
      {typeof modal === "object" && "pageId" in modal && (
        <SceneMapPage
          key={modal.pageId}
          id={modal.pageId}
          close={() => setModal(undefined)}
        />
      )}
      {(modal === "playlist" || modal === "newPlaylist") && (
        <PlaylistEditor
          editor={editor}
          playlist={modal === "playlist" ? browser.playlist : undefined}
          close={() => setModal(undefined)}
          done={(id) => {
            browser.select(id);
            setModal(undefined);
          }}
        />
      )}
      {modal === "organise" && (
        <OrganiseScenes editor={editor} close={() => setModal(undefined)} />
      )}
      {modal === "variant" && (
        <SaveVariant editor={editor} close={() => setModal(undefined)} />
      )}
      {visual.gallery}
      {modal === "create" && (
        <NewScene
          sources={sources}
          library={library}
          media={renderMedia}
          templates={recordsOf(library.records, "template")}
          order={editor.endOrder}
          close={() => setModal(undefined)}
          create={(s, encounter) =>
            void open(s, encounter ? "encounter" : "new")
          }
        />
      )}
      {modal === "add" && (
        <ItemPicker
          pdf={
            mediaEnabled && campaignId && !offline
              ? { campaignId, refresh: editor.refresh }
              : undefined
          }
          sceneChecks={library.sceneChecks}
          reader={navigation.reader}
          video={canAddVideo ? () => setModal("video") : undefined}
          videoReason={
            !mediaEnabled
              ? "Add video on the desktop holding the campaign."
              : broadcasting
                ? "Stop live editing to add video."
                : offline
                  ? "Reconnect to add video."
                  : "Free an audio or video track to add video."
          }
          full={full}
          item={replacement}
          keepFraming={keepFraming}
          setKeepFraming={setKeepFraming}
          live={broadcasting}
          problem={editor.error}
          choose={choose}
          sources={sources}
          close={() => setModal(undefined)}
          pictures={() => setModal("import")}
        />
      )}
      {typeof modal === "object" &&
        "audio" in modal &&
        renderMedia({
          initialClip: modal.initialClip,
          close: () => setModal(undefined),
          picker: canAddTrack
            ? {
                video: false,
                label: "Add track",
                // The same rule as clicking a recording in Add tracks.
                choose: (take) => {
                  const group = lastAudioGroup(editor.scene);
                  chooseTrack(newAudioTrack(take, group), {
                    groupId: group?.id,
                  });
                },
              }
            : undefined,
        })}
      {(modal === "video" ||
        (typeof modal === "object" && "replace" in modal)) && (
        <TrackPicker
          library={library}
          replace={modal === "video" ? undefined : modal.replace}
          choose={chooseTrack}
          media={renderMedia}
          close={() => setModal(undefined)}
        />
      )}
      {(modal === "pictures" || modal === "import") &&
        renderMedia({
          close: () => setModal(modal === "import" ? "add" : undefined),
          choose: modal === "import" ? (id) => choose("image", id) : undefined,
        })}
      {prompt && (
        <SceneDialog title={prompt.title} close={() => prompt.resolve("stay")}>
          <p>{prompt.message}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={() => prompt.resolve("stay")}>
              Stay
            </Button>
            {prompt.destructive && (
              <Button
                variant="danger"
                onClick={() => prompt.resolve("discard")}
              >
                {prompt.destructive}
              </Button>
            )}
            {prompt.save && (
              <Button onClick={() => prompt.resolve("save")}>
                {prompt.copy || editor.conflict ? "Save as new scene" : "Save"}
              </Button>
            )}
          </div>
        </SceneDialog>
      )}
    </SceneChecks.Provider>
  );
  return (
    <section
      aria-label="Scenes"
      className="@container/scenes relative flex h-full min-h-0 min-w-0 flex-1 flex-col bg-ink-950 text-ink-100"
      onKeyDown={shortcut}
    >
      {content}
    </section>
  );
}
