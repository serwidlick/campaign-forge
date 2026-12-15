import {
  ArrowRight,
  ChevronRight,
  Copy,
  Hand,
  LayoutTemplate,
  MousePointer2,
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
  maxItems,
  maxTracks,
  videoTracks,
  type SceneTrack,
  pagedSource,
  type Kind,
  type Scene,
  type SceneItem,
  type Sources,
} from "./model";
import { addsDetails } from "./map-details";
import { emptySlot, placeLayer } from "./placement";
import { PlaylistEditor } from "./PlaylistEditor";
import { RunBar, RunQueue } from "./RunSession";
import { useRunSession } from "./use-run-session";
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
import { useAudioEditor } from "./audio/use-audio-editor";
import { TrackInspector } from "./TrackInspector";
import { SceneHeader, WorkspaceTabs } from "./SceneHeader";
import { SaveMix } from "./SaveMix";
import { appendTrack, withTrack } from "./media-model";
import type { DisplayRow } from "./display-status";
import { useLiveSources } from "./use-live-sources";
import { SceneAlert } from "./SceneAlert";
import { SceneCanvas } from "./SceneCanvas";
import { SceneDialog } from "./SceneDialog";
import { SceneMapPage } from "./SceneMapPage";
import { InspectorSection } from "./InspectorSection";
import { Inspector, ItemPicker } from "./SceneItems";
import { SceneLayers } from "./SceneLayers";
import { NewScene, SceneLibrary } from "./SceneLibrary";
import { SceneOutput } from "./SceneOutput";
import { choice, field } from "./scene-style";
import { SceneScreens } from "./screen-context";
import { useScenes } from "./use-scenes";
import { useSceneMap } from "./use-scene-map";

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
  const audioEditor = useAudioEditor(editor);
  const screenMode = useSyncExternalStore(
    controller?.state.subscribe ?? noScreen,
    () => {
      const state = controller?.state.getState();
      return state?.busy === "select"
        ? "switching"
        : state?.liveEdit
          ? "live"
          : "idle";
    },
  );
  const broadcasting = screenMode === "live";
  useLayoutEffect(() => {
    if ((modal || editor.prompt) && controller?.state.getState().liveEdit?.tool)
      controller.setTool();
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
  const [liveRows, setLiveRows] = useState<DisplayRow[]>([]);
  const reportLive = useCallback((rows: DisplayRow[]) => {
    setLiveRows((prev) =>
      JSON.stringify(prev) === JSON.stringify(rows) ? prev : rows,
    );
  }, []);
  const [replacement, setReplacement] = useState<SceneItem>();
  const [dragging, setDragging] = useState<[keyof Sources, string]>();
  const textInput = useRef<HTMLTextAreaElement>(null);
  const player = useRef<HTMLVideoElement>(null);
  const trackInspector = useRef<HTMLElement>(null);
  const properties = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (properties.current) properties.current.scrollTop = 0;
  }, [selected]);
  const mediaEnabled = canManageMedia() && (library.sceneVersion ?? 1) >= 3;
  const trackEditing = mediaEnabled && !broadcasting && !offline;
  const videos = videoTracks(scene);
  const selectedVideo = videos.find((t) => t.id === selected);
  const canAddTrack = trackEditing && (scene.tracks?.length ?? 0) < maxTracks;
  const canAddVideo = canAddTrack && (!videos.length || library.multiVideo);
  const [tab, setTab] = useState<(typeof tabs)[number]>("Prepare");
  const [interacting, setInteracting] = useState(false);
  const [moving, setMoving] = useState(false);
  const [snap, setSnap] = useState(true);
  const [zoom, setZoom] = useState(1);
  const panelId = useId();
  const [mixing, setMixing] = useState(false);
  const [trackSettings, setTrackSettings] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const audio = mediaEnabled && mixing && !broadcasting;
  const compact = !audio && tab === "Inspector";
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
  const full = scene.items.length >= maxItems && !scene.items.some(emptySlot);
  const canSave =
    !offline &&
    !editor.invalid &&
    !!scene.name.trim() &&
    !editor.conflict &&
    !editor.saved;

  function changeWorkspace(sound: boolean) {
    editor.endBurst();
    setMixing(sound);
    setTab("Prepare");
  }

  function resetView() {
    setZoom(1);
    clearGroup();
    setInteracting(false);
    setTab("Prepare");
  }

  const run = useRunSession(editor, screenMode === "switching", () => {
    setMixing(false);
    resetView();
  });
  function editPlaylist(fresh: boolean) {
    run.stop();
    editor.setError("");
    setModal(fresh ? "newPlaylist" : "playlist");
  }

  async function open(nextScene: Scene, mode: "saved" | "new" = "saved") {
    setModal(undefined);
    if (await editor.navigate(nextScene, mode)) {
      if (mode === "new") setMixing(false);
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
    setModal("add");
  }

  function update(item: SceneItem, merge: boolean | string = false) {
    const video = videos.find((t) => t.id === item.id);
    if (video) {
      if (trackEditing && !video.video.locked)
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
      setTab("Prepare");
    },
    (pageId) => setModal({ pageId }),
    offline,
  );

  function changeMode(next: boolean) {
    clearGroup();
    navigation.select();
    if (next && !maps.some((item) => item.id === selected))
      setSelected(maps.at(-1)?.id);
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
      at,
      text,
    });
    if (!("items" in result)) {
      editor.setError(result.error);
      return;
    }
    void checkSource(result.item, () => {
      patch({ items: result.items });
      setInteracting(false);
      setSelected(result.item.id);
      setModal(undefined);
      editor.setError("");
      setMixing(false);
      setTab(kind === "text" ? "Inspector" : "Prepare");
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

  const workspace = mediaEnabled
    ? {
        audio,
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
  const header = (
    <SceneHeader
      editor={editor}
      live={broadcasting}
      running={run.running}
      compact={compact}
      workspace={workspace}
      canSave={canSave}
    />
  );
  const replaceTrack = (replace: SceneTrack) => setModal({ replace });
  function chooseTrack(
    track: SceneTrack,
    groupId?: string,
    place?: AudioTrackTarget,
  ) {
    if (!trackEditing || pending || editor.loading) return;
    // Audio goes into the groups the Audio tab shows. Videos are layers.
    const target = track.video ? editor : audioEditor;
    const mix = target.scene;
    if (typeof modal === "object" && "replace" in modal) {
      if (!mix.tracks?.includes(modal.replace)) return;
      target.patch(withTrack(mix, track));
    } else {
      if (!canAddTrack || (track.video && !canAddVideo)) return;
      let change: Partial<Scene>;
      if (!track.video && mix.audioGroups?.length) {
        if (!groupId || !mix.audioGroups.some((group) => group.id === groupId))
          return;
        change = addToGroup(mix, track, groupId);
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
      setSelected(track.id);
      setInteracting(false);
      setMixing(false);
      setTab("Inspector");
    } else {
      editor.selectTrack(track.id);
      changeWorkspace(true);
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

  return (
    <section
      aria-label="Scenes"
      className="@container/scenes relative flex h-full min-h-0 min-w-0 flex-1 flex-col bg-ink-950 text-ink-100"
      onKeyDown={shortcut}
    >
      {run.running && <RunBar run={run} edit={editPlaylist} rows={liveRows} />}
      <div className="flex flex-wrap justify-center gap-1 border-b border-ink-800 py-1 @max-[23rem]:gap-0 @max-[23rem]:[&_button]:px-1 @min-[56rem]:hidden">
        {tabs.map((name) =>
          workspace && name === "Prepare" ? (
            <WorkspaceTabs key={name} workspace={workspace} mobile />
          ) : audio && name === "Inspector" ? (
            <button
              key={name}
              type="button"
              className={choice}
              disabled={!editor.track || tab === "Library"}
              onClick={() => {
                flushSync(() => setTrackSettings(true));
                trackInspector.current?.scrollIntoView({ block: "start" });
              }}
            >
              Inspector
            </button>
          ) : (
            <button
              type="button"
              key={name}
              aria-pressed={tab === name}
              className={choice}
              onClick={() => {
                if (name === "Library")
                  window.dispatchEvent(new Event("scene-audition"));
                setTab(tab === name && name === "Inspector" ? "Prepare" : name);
              }}
            >
              {run.running && name === "Library"
                ? "Queue"
                : run.running && name === "Prepare"
                  ? "Stage"
                  : name}
            </button>
          ),
        )}
        {!run.running && (
          <button
            type="button"
            className={choice}
            disabled={editor.loading}
            onClick={() => run.mode(true)}
          >
            Run session
          </button>
        )}
      </div>
      {offline && (
        <div
          role="status"
          className="bg-amber-500/10 px-3 py-1 text-xs text-amber-200"
        >
          Host offline · Keep this draft open. Saving and preview will return
          after reconnection.
        </div>
      )}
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
          <Button
            size="sm"
            disabled={offline || editor.invalid}
            onClick={() => void editor.copy()}
          >
            Save as new scene
          </Button>
        </div>
      )}
      <div
        inert={pending || editor.loading}
        aria-busy={pending || editor.loading}
        className="flex min-h-0 min-w-0 flex-1 flex-col aria-busy:opacity-70 @min-[56rem]:flex-row"
      >
        <aside
          className={
            (tab === "Library" ? "block" : "hidden") +
            " w-full min-w-0 shrink-0 border-r border-ink-800 bg-ink-900 @min-[56rem]:block @min-[56rem]:w-52 @min-[70rem]:w-60"
          }
        >
          {run.running ? (
            <RunQueue
              run={run}
              live={broadcasting}
              edit={editPlaylist}
              media={mediaEnabled ? () => setModal("pictures") : undefined}
              rows={liveRows}
              revision={editor.thumbnailVersion}
              modern={(library.sceneVersion ?? 1) >= 2}
            />
          ) : (
            <SceneLibrary
              run={() => run.mode(true)}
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
          className={
            workspace
              ? (tab === "Library" ? "hidden" : "flex") +
                " min-h-0 min-w-0 flex-1 flex-col @min-[56rem]:flex"
              : "contents"
          }
        >
          {workspace && header}
          <div
            id={panelId}
            role={workspace ? "tabpanel" : undefined}
            aria-label={workspace ? (audio ? "Audio" : "Scene") : undefined}
            className={
              workspace
                ? "flex min-h-0 min-w-0 flex-1 flex-col @min-[56rem]:flex-row"
                : "contents"
            }
          >
            {audio ? (
              <AudioWorkspace
                editor={audioEditor}
                draft={editor}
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
                  setMixing(false);
                  setTab("Inspector");
                }}
              />
            ) : (
              <>
                <div
                  className={
                    (tab === "Library" ? "hidden" : "flex") +
                    (compact
                      ? " @max-[56rem]:h-[clamp(4rem,25%,14rem)] @max-[56rem]:flex-none"
                      : "") +
                    " min-h-0 min-w-0 flex-1 flex-col overflow-auto @min-[56rem]:flex"
                  }
                >
                  {!workspace && header}
                  <div
                    className={
                      (compact ? "@max-[56rem]:hidden " : "") +
                      "flex flex-wrap items-center gap-1.5 px-3 py-2"
                    }
                  >
                    <Button
                      size="sm"
                      variant="ghost"
                      className="border border-ember-400/40 bg-ember-500/10 text-ember-300"
                      disabled={full && !canAddVideo}
                      onClick={() => pick()}
                    >
                      <Plus size={14} />
                      Add item
                    </Button>
                    {scene.items.some((item) => item.kind === "map") && (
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
                          <MousePointer2
                            size={13}
                            className="@max-[28rem]:hidden"
                          />{" "}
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
                          <Hand size={13} className="@max-[28rem]:hidden" />{" "}
                          Interact
                        </button>
                      </div>
                    )}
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
                    <WorkspaceTools
                      zoom={zoom}
                      setZoom={setZoom}
                      snap={snap}
                      setSnap={setSnap}
                    />
                    <select
                      className="ml-auto min-w-0 rounded bg-ink-900 px-1.5 py-1 text-xs text-ink-200"
                      aria-label="Canvas orientation"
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
                      <option value="landscape">Landscape</option>
                      <option value="portrait">Portrait</option>
                    </select>
                  </div>
                  <div
                    className={
                      (compact ? "@max-[56rem]:min-h-0 " : "") +
                      "flex min-h-52 flex-1 flex-col px-3"
                    }
                  >
                    <SceneCanvas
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
                        ) : null
                      }
                      group={group}
                      toggle={toggle}
                      moveFrames={(items, merge) => patch({ items }, merge)}
                      snap={snap}
                      zoom={zoom}
                      compact={compact}
                      selected={selected}
                      select={setSelected}
                      update={update}
                      add={() => pick()}
                      swap={pick}
                      editingText={(item) => {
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
                  <div
                    className={
                      (compact ? "@max-[56rem]:hidden " : "") +
                      "@container/footer shrink-0 border-t border-ink-800 px-3 py-1 text-xs text-ink-300"
                    }
                  >
                    <div className="flex min-h-7 items-center gap-1">
                      <button
                        type="button"
                        className="mr-auto flex min-w-0 items-center gap-1 rounded py-1 hover:text-ink-100"
                        aria-label="GM notes · private"
                        aria-expanded={notesOpen}
                        onClick={() => setNotesOpen(!notesOpen)}
                      >
                        <ChevronRight
                          size={13}
                          className={notesOpen ? "rotate-90" : ""}
                        />
                        <span className="truncate">
                          GM notes
                          <span className="@max-[24rem]/footer:hidden">
                            {" "}
                            · private
                          </span>
                        </span>
                        {scene.notes.trim() && !notesOpen && (
                          <span
                            className="size-1.5 shrink-0 rounded-full bg-ember-400"
                            title="Notes added"
                          />
                        )}
                      </button>
                      {(scene.items.length > 0 || !!scene.tracks?.length) && (
                        <Button
                          className="shrink-0"
                          size="sm"
                          disabled={offline || editor.invalid}
                          variant="ghost"
                          onClick={() => {
                            editor.setError("");
                            setModal("variant");
                          }}
                        >
                          Save variant
                        </Button>
                      )}
                      {!run.running && next && (
                        <Button
                          size="sm"
                          className="shrink-0"
                          variant="ghost"
                          onClick={() => void open(next)}
                        >
                          Next scene
                          <ArrowRight size={14} />
                        </Button>
                      )}
                    </div>
                    {notesOpen && (
                      <textarea
                        aria-label="Private GM notes"
                        rows={4}
                        className={field + " mt-2"}
                        value={scene.notes}
                        onBlur={editor.endBurst}
                        onChange={(event) =>
                          patch({ notes: event.target.value }, "notes")
                        }
                      />
                    )}
                  </div>
                </div>
                <aside
                  aria-label="Scene inspector"
                  className={
                    (tab === "Inspector" ? "flex" : "hidden") +
                    " w-full min-h-0 min-w-0 flex-1 flex-col overflow-auto [container-type:size] border-l border-ink-800 bg-ink-900 @min-[56rem]:flex-none @min-[56rem]:flex @min-[56rem]:w-56 @min-[70rem]:w-64"
                  }
                >
                  <SceneLayers
                    items={scene.items}
                    videos={mediaEnabled ? videos : []}
                    sources={sources}
                    selected={selected}
                    select={(id) => {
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
                    {!mediaEnabled &&
                      !broadcasting &&
                      (library.sceneVersion ?? 1) >= 3 && (
                        <div className="mx-3 space-y-1 text-xs">
                          {!!scene.tracks?.length && (
                            <p className="py-2 text-ink-300">
                              Audio & video · {scene.tracks.length}. Edit
                              playback copies on the campaign computer.
                            </p>
                          )}
                          <SaveMix editor={editor} open={(s) => void open(s)} />
                        </div>
                      )}
                    <Inspector
                      canvas={scene.canvas}
                      offline={offline || pending || editor.loading}
                      live={broadcasting}
                      separateDetails={library.mapAnnotationsV1 === true}
                      checkingMap={checkingMap}
                      cancelCheck={cancelCheck}
                      camera={(item) =>
                        (library.sceneVersion ?? 1) >= 2 && !offline ? (
                          <CameraBookmarks
                            key={item.id + item.sourceId}
                            editor={editor}
                            item={item}
                            live={broadcasting}
                            update={update}
                          />
                        ) : null
                      }
                      modern={(library.sceneVersion ?? 1) >= 2}
                      items={scene.items}
                      navigation={navigation}
                      interacting={explore}
                      selected={selected}
                      select={setSelected}
                      sources={sources}
                      update={update}
                      replace={pick}
                      invalid={editor.setInvalid}
                      inputRef={textInput}
                      endBurst={editor.endBurst}
                      arrange={(items) => patch({ items })}
                    />
                    {mediaEnabled && selectedVideo && (
                      <TrackInspector
                        key={selectedVideo.id}
                        editor={editor}
                        track={selectedVideo}
                        replace={replaceTrack}
                        visual={{
                          live: broadcasting,
                          player,
                          editSoundtrack: () => {
                            editor.selectTrack(selectedVideo.id);
                            setTrackSettings(true);
                            changeWorkspace(true);
                          },
                        }}
                      />
                    )}
                    {!run.running && scene.id && !editor.conflict && (
                      <div className="mx-3 border-t border-ink-800 py-1 text-xs">
                        <InspectorSection
                          label="Scene actions"
                          value={scene.name}
                        >
                          <p
                            className="truncate text-ink-300"
                            title={scene.name}
                          >
                            {scene.name}
                          </p>
                          <div className="flex flex-wrap items-center gap-1">
                            <Button
                              size="sm"
                              disabled={offline || editor.invalid}
                              variant="ghost"
                              onClick={() => void editor.copy()}
                            >
                              <Copy size={14} />
                              Duplicate scene
                            </Button>
                            <Button
                              size="sm"
                              disabled={offline || editor.invalid}
                              variant="danger"
                              onClick={() => void editor.remove()}
                            >
                              <Trash2 size={14} />
                              Delete scene
                            </Button>
                          </div>
                        </InspectorSection>
                      </div>
                    )}
                  </div>
                </aside>
              </>
            )}
          </div>
        </div>
      </div>
      <SceneOutput
        cuePreview={run.preview}
        clearCuePreview={run.clearPreview}
        moving={moving}
        scene={scene}
        compact={compact}
        blocked={run.blocked || run.loading || pending || editor.invalid}
        pageSource={pagedSource(scene, sources)}
        library={library}
        liveBase={editor.live}
        liveOrigin={editor.liveOrigin}
        saved={editor.saved}
        liveOnly={editor.liveOnly}
        onEditLive={() =>
          editor.prepareLive((incoming) => {
            run.openLive(incoming);
            setMixing(false);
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
          playlist={modal === "playlist" ? run.playlist : undefined}
          close={() => setModal(undefined)}
          done={(id) => {
            run.select(id);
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
      {modal === "create" && (
        <NewScene
          library={library}
          media={renderMedia}
          modern={(library.sceneVersion ?? 1) >= 2}
          templates={recordsOf(library.records, "template")}
          order={editor.endOrder}
          close={() => setModal(undefined)}
          create={(s) => void open(s, "new")}
        />
      )}
      {modal === "add" && (
        <ItemPicker
          video={canAddVideo ? () => setModal("video") : undefined}
          full={full}
          modern={(library.sceneVersion ?? 1) >= 2}
          item={replacement}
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
                  const group = lastAudioGroup(audioEditor.scene);
                  chooseTrack(newAudioTrack(take, group), group?.id);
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
    </section>
  );
}
