import {
  ArrowLeftToLine,
  BookOpen,
  CalendarDays,
  ChevronLeft,
  Dices,
  Eye,
  FileArchive,
  Inbox,
  KeyRound,
  Lightbulb,
  Library,
  PanelsTopLeft,
  Puzzle,
  MonitorPlay,
  Map as MapIcon,
  Radio,
  Waypoints,
  Plus,
  Search,
  Sparkles,
  Swords,
  Trash2,
  UserPlus,
  X,
} from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { Group, Panel, Separator } from "react-resizable-panels";

import { Button } from "@/components/Button";
import { ErrorBanner } from "@/components/ErrorBanner";
import { Rail, RailButton, RailDivider, RailSpacer } from "@/components/Rail";
import { ThemePicker } from "@/components/ThemePicker";
import { deferredPanel } from "@/components/deferred-panel";
import { ImportMenu } from "@/features/import/ImportMenu";
import { ImproviseNpc } from "@/features/improvise/ImproviseNpc";
import { JournalList } from "@/features/journal/JournalList";
import { isShared, localPreviewSource } from "@/features/player/player-model";
import { PluginsScreen } from "@/features/plugins/PluginsScreen";
import { audienceIn, onForGm } from "@/features/plugins/plugin-model";
import { GmTheories } from "@/features/theories/GmTheories";
import { THEORIES, THEORY_KIND } from "@/features/theories/theory-model";
import { StashLinks } from "@/features/stash/stash-links";
import { useStashPreview } from "@/features/stash/use-stash-preview";
import { StashSync } from "@/features/stash/StashSync";
import { portraitOf } from "@/features/images/portrait-model";
import { OpenPrep } from "@/features/prep/open-prep";
import { AUTO_PREP, type PrepChoice } from "@/features/prep/prep-model";
import { SceneDialog } from "@/features/scenes/SceneDialog";
import { useSecretsSupported } from "@/features/secrets/use-secrets";
import { HostPanel, StartHosting } from "@/features/table/HostPanel";
import { ResumeTable } from "@/features/table/ResumeTable";
import { ScreenControls } from "@/features/table/ScreenControls";
import { newItem, newScene, type Scene } from "@/features/scenes/model";
import { leaveSceneEditor } from "@/features/scenes/leave";
import { MediaButton } from "@/features/scenes/MediaJobStatus";
import {
  resetMediaWork,
  stopMediaWorkForExit,
  mediaBusy,
} from "@/features/scenes/media-jobs";
import {
  makeScreenController,
  SceneScreens,
} from "@/features/scenes/screen-context";
import { useTableCharacterShortcuts } from "@/features/table/table-character-shortcuts";
import { Charactermancer5e } from "@/features/templates/Charactermancer5e";
import type { Sheet5e } from "@/features/templates/dnd5e-model";
import { rulesOf } from "@/features/templates/rulesets";
import { playersOf } from "@/features/table/players-model";
import { calendarOf } from "@/features/timeline/calendar-model";
import { CalendarSettings } from "@/features/timeline/CalendarSettings";
import { TimelineList } from "@/features/timeline/TimelineList";
import { WorldReview } from "@/features/timeline/WorldReview";
import { sortForList } from "@/features/sessions/session-model";
import { OraclePanel } from "@/features/solo/OraclePanel";
import { readSolo } from "@/features/solo/solo-setting";
import { useSoloStore } from "@/features/solo/solo-store";
import { inTauri, isMobile } from "@/lib/platform";
import { storage } from "@/lib/tauri";
import {
  DEFAULT_CHARACTER_ROLE,
  ELEMENT_FAMILIES,
  CREATABLE_KINDS,
  ELEMENT_KINDS,
  filterNames,
  filtersForKind,
  kindById,
  matchesFilter,
  type CharacterRole,
  type ElementSummary,
  type ListFilter,
  type SearchHit,
} from "@/lib/types";
import { flushCampaignSaves, useCampaignStore } from "@/stores/campaign-store";
import {
  leaveCaptures,
  useCaptureStore,
  useWaitingCaptures,
} from "@/stores/capture-store";
import { usePackStore } from "@/stores/pack-store";
import { useTableStore } from "@/stores/table-store";

import { ElementList, type NoteHit } from "./ElementList";
import { OverviewPanel } from "./OverviewPanel";
import { TrashList } from "./TrashList";

const AgentPane = deferredPanel(() =>
  import("@/features/agent/AgentPane").then((m) => m.AgentPane),
);
const GraphPanel = deferredPanel(() =>
  import("@/features/graph/GraphPanel").then((m) => m.GraphPanel),
);
const PlayerScreen = deferredPanel(
  () => import("@/features/player/PlayerScreen").then((m) => m.PlayerScreen),
  ({ onExit, exitLabel }) => (
    <Button size="sm" variant="ghost" onClick={onExit}>
      <ChevronLeft size={14} /> {exitLabel}
    </Button>
  ),
);
const ImportPdfPanel = deferredPanel(() =>
  import("@/features/import/ImportPdfPanel").then((m) => m.ImportPdfPanel),
);
const CapturesPanel = deferredPanel(() =>
  import("@/features/capture/CapturesPanel").then((m) => m.CapturesPanel),
);
const LooseEndsPanel = deferredPanel(() =>
  import("@/features/loose-ends/LooseEndsPanel").then((m) => m.LooseEndsPanel),
);
const VaultImportPanel = deferredPanel(() =>
  import("@/features/import/VaultImportPanel").then((m) => m.VaultImportPanel),
);
const PackImportPanel = deferredPanel(() =>
  import("@/features/packs/PackImportPanel").then((m) => m.PackImportPanel),
);
const PackExportPanel = deferredPanel(() =>
  import("@/features/packs/PackExportPanel").then((m) => m.PackExportPanel),
);
const PrepPanel = deferredPanel(() =>
  import("@/features/prep/PrepPanel").then((m) => m.PrepPanel),
);
const SecretsView = deferredPanel(() =>
  import("@/features/secrets/SecretsView").then((m) => m.SecretsView),
);
const ScenesPanel = deferredPanel(() =>
  import("@/features/scenes/ScenesPanel").then((m) => m.ScenesPanel),
);
const ElementEditorFor = deferredPanel(() =>
  import("./ElementEditorFor").then((m) => m.ElementEditorFor),
);

// Numbers in react-resizable-panels v4 are pixels; strings without units are
// percentages. Pixels suit sidebars, which should not scale with the window.
const SEPARATOR_CLASS =
  "w-1 shrink-0 bg-ink-800 transition-colors hover:bg-ember-500/70 focus-visible:bg-ember-500 data-[separator=active]:bg-ember-500";

export function BibleScreen() {
  const campaign = useCampaignStore((s) => s.campaign);
  useEffect(() => resetMediaWork, [campaign?.id]);
  const elements = useCampaignStore((s) => s.elements);
  const trash = useCampaignStore((s) => s.trash);
  const selectedId = useCampaignStore((s) => s.selectedId);
  const selected = useCampaignStore((s) => s.selected);
  const revisions = useCampaignStore((s) => s.revisions);
  const paneIds = useCampaignStore((s) => s.paneIds);
  const loaded = useCampaignStore((s) => s.loaded);
  const closePane = useCampaignStore((s) => s.closePane);
  const promotePane = useCampaignStore((s) => s.promotePane);
  const navigate = useCampaignStore((s) => s.navigate);
  const select = useCampaignStore((s) => s.select);
  const createElement = useCampaignStore((s) => s.createElement);
  const closeCampaign = useCampaignStore((s) => s.closeCampaign);
  const backingUp = useCampaignStore((s) => s.backingUp);
  const backUp = useCampaignStore((s) => s.backUp);
  const backupNotice = useCampaignStore((s) => s.backupNotice);

  const [filter, setFilter] = useState<ListFilter | null>(null);
  const [query, setQuery] = useState("");
  const [newName, setNewName] = useState<string | null>(null);
  const [newKind, setNewKind] = useState<string>("character");
  /** The name the charactermancer opened with; null while it is closed. */
  const [mancerName, setMancerName] = useState<string | null>(null);
  const rules = rulesOf(campaign);
  // Opens on the table panel when the welcome screen asked for it
  // ("Continue and host"); the request is consumed here so a later campaign
  // opens on its elements as usual, or on its journal for solo play.
  const [view, updateView] = useState<
    | "elements"
    | "timeline"
    | "graph"
    | "journal"
    | "table"
    | "plugins"
    | "theories"
    | "import"
    | "vault"
    | "pack"
    | "export"
    | "prep"
    | "secrets"
    | "captures"
    | "loose-ends"
    | "trash"
  >(
    () =>
      useCampaignStore.getState().landing ??
      (readSolo(campaign).enabled ? "journal" : "elements"),
  );
  const setLanding = useCampaignStore((s) => s.setLanding);
  useEffect(() => setLanding(null), [setLanding]);
  const hosting = useTableStore((s) => s.hosting);
  const secretsSupported = useSecretsSupported();
  const [connecting, setConnecting] = useState(false);
  const [screenOpen, setScreenOpen] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState<{
    initial?: Scene;
    openMedia?: boolean;
  } | null>(null);
  const screenSession = hosting?.code;
  const session = useMemo(
    () => ({ code: screenSession, controller: makeScreenController() }),
    [screenSession],
  );
  // Scene and campaign views share this session. Retire pending requests
  // only when the session itself ends, not when its controls move.
  useEffect(() => () => session.controller.invalidate(), [session]);
  const [qrChoice, setQrChoice] = useState<string | null>(null);
  const hostBusy = useTableStore((s) => s.hostBusy);
  const stopHosting = useTableStore((s) => s.stopHosting);
  // A GM working from a second machine: the table is hosted elsewhere.
  const remoteGm = useTableStore((s) => s.session?.gm === true);
  const offline = useTableStore(
    (s) => s.session?.gm === true && s.connection === "reconnecting",
  );
  const leaveTable = useTableStore((s) => s.leave);
  const [calendarOpen, updateCalendarOpen] = useState(false);
  const [reviewOpen, updateReviewOpen] = useState(false);
  const cancelNavigation = useCampaignStore((s) => s.cancelNavigation);
  // Entering a panel is itself a navigation choice. A delayed page read
  // must not dismiss the panel and discard its local work.
  function setView(next: Parameters<typeof updateView>[0]) {
    cancelNavigation();
    updateView(next);
  }
  function setCalendarOpen(next: Parameters<typeof updateCalendarOpen>[0]) {
    cancelNavigation();
    updateReviewOpen(false);
    updateCalendarOpen(next);
  }
  function setReviewOpen(next: boolean) {
    cancelNavigation();
    updateCalendarOpen(false);
    updateReviewOpen(next);
  }

  // An arc's Export button opens the panel from inside the page.
  useEffect(
    () =>
      usePackStore.subscribe((next, previous) => {
        if (next.begun === previous.begun) return;
        cancelNavigation();
        updateView("export");
        updateCalendarOpen(false);
        updateReviewOpen(false);
      }),
    [cancelNavigation],
  );
  // A retry from the error banner has the same destination as the original
  // click. Keep the current panel in place until the page is actually open.
  useEffect(
    () =>
      useCampaignStore.subscribe((next, previous) => {
        if (next.mainVisit === previous.mainVisit) return;
        updateView((v) =>
          v === "graph" ||
          v === "table" ||
          v === "plugins" ||
          v === "theories" ||
          v === "import" ||
          v === "vault" ||
          v === "pack" ||
          v === "export" ||
          v === "prep" ||
          v === "loose-ends" ||
          v === "captures" ||
          v === "secrets"
            ? "elements"
            : v,
        );
        updateCalendarOpen(false);
        updateReviewOpen(false);
      }),
    [],
  );
  const [improvising, setImprovising] = useState(false);
  const improviseButton = useRef<HTMLButtonElement>(null);
  /** Where the keyboard returns to when the NPC panel closes. */
  const improviseOpener = useRef<HTMLElement | null>(null);
  const oracleButton = useRef<HTMLButtonElement>(null);
  const oracleOpen = useSoloStore((s) => s.open);
  const setOracleOpen = useSoloStore((s) => s.setOpen);
  const withOracle = view === "journal" && readSolo(campaign).enabled;
  const oracleShown = withOracle && oracleOpen;
  const improvisePanel = improvising && (
    <ImproviseNpc
      docked={oracleShown}
      onClose={() => {
        setImprovising(false);
        const opener = improviseOpener.current;
        (opener?.isConnected ? opener : improviseButton.current)?.focus();
      }}
    />
  );
  /** Prep's sessions, kept here so a look at the player preview does not
   *  forget them. Each opening is a fresh page. */
  const [prepChoice, setPrepChoice] = useState<PrepChoice>(AUTO_PREP);
  const [prepVisit, setPrepVisit] = useState(0);
  const openPrep = useCallback(
    (next?: string) => {
      cancelNavigation();
      setPrepChoice({ ...AUTO_PREP, next: next ?? null });
      setPrepVisit((n) => n + 1);
      updateView("prep");
    },
    [cancelNavigation],
  );
  const [playerPreview, setPlayerPreview] = useState(false);
  const capturesWaiting = useWaitingCaptures().length;
  // The preview may be facing the players.
  useLayoutEffect(() => {
    useCaptureStore.getState().setHidden(playerPreview);
    return () => useCaptureStore.getState().setHidden(false);
  }, [playerPreview]);
  const [previewAs, setPreviewAs] = useState<string | null>(null);
  const openCharacter = useCallback(
    (id: string) => {
      void select(id).then((result) => {
        if (result === "main") updateView("elements");
      });
    },
    [select],
  );
  const readerRef = useTableCharacterShortcuts<HTMLDivElement>(
    campaign && !playerPreview ? "gm" : null,
    openCharacter,
  );
  const registry = useMemo(() => playersOf(campaign), [campaign]);
  const previewPlayer = registry.find((p) => p.id === previewAs);
  // The preview reads through the same Rust sanitiser as the table server.
  const [publicPages, setPublicPages] = useState<{
    source: ElementSummary[];
    viewer?: string;
    pages: ElementSummary[];
  }>();
  useEffect(() => {
    if (!playerPreview || offline) return;
    let cancelled = false;
    const viewer = previewPlayer?.id;
    let last = 0;
    async function refresh() {
      const request = ++last;
      try {
        const pages = await storage.listSharedElements(viewer);
        if (!cancelled && request === last)
          setPublicPages((current) =>
            current?.source === elements &&
            current.viewer === viewer &&
            JSON.stringify(current.pages) === JSON.stringify(pages)
              ? current
              : { source: elements, viewer, pages },
          );
      } catch {
        if (!cancelled && request === last) setPublicPages(undefined);
      }
    }
    void refresh();
    const interval = setInterval(() => void refresh(), 30000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [playerPreview, elements, previewPlayer?.id, offline]);
  // At another machine's table, its app answers the preview's searches.
  const canSearch = useTableStore(
    (s) => !s.session || s.session.info.searchV1 === true,
  );
  // Never hold the previous audience's image while its replacement loads.
  const previewSource = useMemo(
    () =>
      localPreviewSource(
        !offline &&
          publicPages?.source === elements &&
          publicPages.viewer === previewPlayer?.id
          ? publicPages.pages
          : [],
        previewPlayer,
        registry,
        canSearch,
      ),
    [publicPages, offline, elements, previewPlayer, registry, canSearch],
  );
  const stashPreview = useStashPreview(
    playerPreview,
    previewPlayer,
    previewSource.elements,
  );
  // While hosting, the preview follows Show to players as a seated player
  // would: the spotlight meant for everyone, or for the player previewed
  // as. The host status carries no sequence, so count changes here.
  const spotlightFor = hosting?.spotlightTo ?? null;
  const spotlightId =
    hosting?.spotlight &&
    (!spotlightFor || (previewAs && spotlightFor === `player:${previewAs}`))
      ? hosting.spotlight
      : null;
  const [spotlightSeen, setSpotlightSeen] = useState<{
    id: string | null;
    nonce: number;
  }>({ id: null, nonce: 0 });
  if (spotlightSeen.id !== spotlightId) {
    setSpotlightSeen({ id: spotlightId, nonce: spotlightSeen.nonce + 1 });
  }
  const previewFocus = spotlightId
    ? { id: spotlightId, nonce: spotlightSeen.nonce }
    : undefined;
  const calendar = useMemo(() => calendarOf(campaign), [campaign]);
  const sharedCount = useMemo(
    () => elements.filter(isShared).length,
    [elements],
  );
  const datedCount = useMemo(
    () =>
      elements.filter(
        (e) =>
          (e.type === "event" && e.when !== undefined && e.when !== null) ||
          (e.type === "session" &&
            e.worldDate !== undefined &&
            e.worldDate !== null),
      ).length,
    [elements],
  );

  function showList(next: ListFilter | null) {
    setView("elements");
    setFilter(next);
    // "Everything" is the overview page; clear the selection so it shows.
    if (next === null) void select(null);
  }

  function startNew(next: ListFilter) {
    setView("elements");
    setFilter(next);
    setNewKind(next.kind);
    setNewName("");
  }

  const [agentOpen, setAgentOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem("cf.agentOpen") === "1";
    } catch {
      return false;
    }
  });

  function toggleAgent() {
    setAgentOpen((open) => {
      try {
        localStorage.setItem("cf.agentOpen", open ? "0" : "1");
      } catch {
        /* per-viewer convenience only */
      }
      return !open;
    });
  }

  function openNewForm() {
    // Inside a kind, the kind is implied. On "Everything" the user picks one.
    setNewKind(filter?.kind ?? "character");
    setNewName("");
  }

  // One count per sidebar row: a kind, or a character role.
  const counts = useMemo(() => {
    const map = new Map<string, number>();
    const bump = (key: string) => map.set(key, (map.get(key) ?? 0) + 1);
    for (const e of elements) {
      bump(e.type);
      for (const f of filtersForKind(e.type)) {
        if (f.role !== undefined && matchesFilter(e, f)) bump(filterKey(f));
      }
    }
    return map;
  }, [elements]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = elements.filter(
      (e) =>
        matchesFilter(e, filter) &&
        (!q ||
          e.name.toLowerCase().includes(q) ||
          e.tags.some((t) => t.toLowerCase().includes(q))),
    );
    return sortForList(filtered, filter?.kind ?? null);
  }, [elements, filter, query]);

  // Words in the notes themselves: the storage layer reads every body, so
  // this is asked once the GM pauses typing rather than on every keystroke.
  // It works offline and without the assistant.
  const [bodyHits, setBodyHits] = useState<SearchHit[]>([]);
  useEffect(() => {
    const q = query.trim();
    if (!q) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      storage
        .searchElements(q, 100)
        .then((hits) => {
          if (!cancelled) setBodyHits(hits);
        })
        .catch(() => {
          /* the error banner already reports storage failures */
        });
    }, BODY_SEARCH_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, elements]);

  // Entries the list above missed: the phrase is only in their notes. The
  // kind filter still applies, and anything already listed by name or tag
  // is not repeated. Hits answer the query as it was when they were asked
  // for, so while a newer search is in flight only the excerpts that still
  // contain the phrase are shown.
  const noteHits = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const listed = new Set(visible.map((e) => e.id));
    const byId = new Map(elements.map((e) => [e.id, e]));
    const out: NoteHit[] = [];
    for (const hit of bodyHits) {
      if (listed.has(hit.id)) continue;
      if (!hit.snippet.toLowerCase().includes(needle)) continue;
      const element = byId.get(hit.id);
      if (!element || !matchesFilter(element, filter)) continue;
      out.push({ element, snippet: hit.snippet });
    }
    return out;
  }, [bodyHits, visible, elements, filter, query]);

  // Players make the theory board, at the table.
  const noNew = filter?.kind === THEORY_KIND;
  const theoriesForGm = onForGm(audienceIn(campaign, THEORIES));
  const creatingKind = filter?.kind ?? newKind;
  // Inside the player characters or NPCs list the role is implied; on
  // "Everything" or "Characters" a new character is an NPC unless chosen.
  const creatingRole: CharacterRole = filter?.role ?? DEFAULT_CHARACTER_ROLE;
  // A 5e character can start three ways: as an NPC, as a blank player
  // sheet, or through the guided builder. Inside the NPC list, and for
  // other kinds, a name is all it takes.
  const characterChoice =
    creatingKind === "character" && rules === "dnd5e" && filter?.role !== "npc";

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (!newName?.trim()) return;
    if (creatingKind === "character") {
      await createCharacter(creatingRole);
      return;
    }
    if (creatingKind === "secret" && !secretsSupported) {
      useCampaignStore
        .getState()
        .setError(
          "The computer hosting this campaign runs an older version. Update it before you add secrets.",
        );
      return;
    }
    await createElement(creatingKind, newName.trim());
    setNewName(null);
  }

  /** The ruleset's template supplies the rest (a 5e sheet, the headings). */
  async function createCharacter(role: CharacterRole) {
    if (!newName?.trim()) return;
    await createElement("character", newName.trim(), { role });
    setNewName(null);
  }

  function openCharactermancer() {
    setMancerName(newName ?? "");
    setNewName(null);
  }

  async function finishCharactermancer(name: string, sheet: Sheet5e) {
    await createElement("character", name, { role: "pc", sheet });
    setMancerName(null);
  }

  async function openScenes(kind?: "map" | "portrait" | "media") {
    if (workspace) return true;
    if (!(await leaveSceneEditor()) || !(await flushCampaignSaves()))
      return false;
    const initial =
      kind && kind !== "media" && selected
        ? {
            ...newScene("blank", selected.name || "New scene"),
            items: [newItem(kind, selected.id)],
          }
        : undefined;
    setWorkspace({ initial, openMedia: kind === "media" });
    return true;
  }

  async function leaveWorkspace(sourceId?: string) {
    if (!(await leaveSceneEditor())) return;
    session.controller.closePanel();
    setWorkspace(null);
    setConnecting(false);
    if (sourceId) await navigate(sourceId);
  }

  if (!campaign) return null;

  const screens = {
    controller: session.controller,
    hosting: !!hosting,
    offline,
    connect: () => setConnecting(true),
    openSource: (id: string) => void leaveWorkspace(id),
  };
  const screenControls = hosting && (
    <ScreenControls
      key={hosting.code}
      controller={session.controller}
      embedded={!!workspace}
      pairOnOpen={connecting}
      open={connecting || screenOpen === hosting.code}
      onOpenScenes={() => openScenes()}
      setOpen={(open) => {
        if (!open) setConnecting(false);
        setScreenOpen(open ? hosting.code : null);
      }}
      host={hosting}
      qrChoice={qrChoice}
      setQrChoice={setQrChoice}
    />
  );

  if (workspace) {
    return (
      <div className="flex h-full flex-col">
        <ErrorBanner />
        {screenControls}
        <div className="flex items-center gap-3 border-b border-ink-800 bg-ink-900 px-3 py-1 text-xs text-ink-300">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void leaveWorkspace()}
          >
            <ChevronLeft size={14} /> Back
          </Button>
          <span className="truncate">{campaign.name} / Scenes</span>
          <span className="flex-1" />
          {hosting && (
            <Button
              size="sm"
              variant="ghost"
              className="shrink-0 whitespace-nowrap"
              onClick={() => {
                session.controller.stopLive();
                setScreenOpen(hosting.code);
              }}
            >
              <MonitorPlay size={14} /> Manage screens
            </Button>
          )}
        </div>
        <SceneScreens.Provider value={screens}>
          <ScenesPanel
            initial={workspace.initial}
            openMedia={workspace.openMedia}
          />
        </SceneScreens.Provider>
        {connecting && !hosting && (
          <SceneDialog
            title="Connect a screen"
            close={() => setConnecting(false)}
          >
            <p>
              Host a table on this network to pair a TV or projector. Your scene
              stays private until you choose Show.
            </p>
            <StartHosting />
          </SceneDialog>
        )}
      </div>
    );
  }

  if (playerPreview) {
    return (
      <div className="flex h-full flex-col">
        <ErrorBanner />
        {screenControls}
        <StashSync />
        <StashLinks.Provider value={stashPreview.links}>
          <div className="relative min-h-0 flex-1">
            <PlayerScreen
              page={stashPreview.page}
              source={previewSource}
              calendar={calendar}
              title={campaign.name}
              subtitle={campaign.system ?? undefined}
              banner="Previewing as a player: only shared elements, and only what is shared on them."
              exitLabel="Back to GM view"
              onExit={() => {
                setPlayerPreview(false);
                setPublicPages(undefined);
              }}
              focus={previewFocus}
              bannerExtra={
                <>
                  {stashPreview.button}
                  <label className="flex items-center gap-1.5 text-xs">
                    Previewing as
                    <select
                      value={previewAs ?? ""}
                      onChange={(e) => setPreviewAs(e.target.value || null)}
                      className="rounded-md border border-ink-700 bg-ink-900 px-1.5 py-0.5 text-xs text-ink-100 outline-none"
                    >
                      <option value="">anyone</option>
                      {registry.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              }
            />
            {stashPreview.panel}
          </div>
        </StashLinks.Provider>
      </div>
    );
  }

  // The rail's Bible button covers the element list, except the two kinds
  // that have rail buttons of their own.
  const listKind = view === "elements" ? filter?.kind : undefined;
  const bibleActive =
    view === "import" ||
    view === "vault" ||
    view === "pack" ||
    view === "export" ||
    view === "prep" ||
    view === "loose-ends" ||
    (view === "elements" && listKind !== "map" && listKind !== "encounter");
  const seated = hosting?.players.length ?? 0;

  const workspaceView = (
    <div className="flex h-full flex-col">
      <StashSync />
      <ErrorBanner />
      <ResumeTable onResumed={() => setView("table")} />
      {screenControls}
      <div className="flex min-h-0 flex-1">
        {/* ---- Rail ---------------------------------------------------- */}
        <Rail label="Workspace">
          <RailButton
            label="World bible"
            icon={<Library size={18} />}
            active={bibleActive}
            onClick={() => setView("elements")}
          />
          <RailButton
            label="Maps"
            icon={<MapIcon size={18} />}
            active={listKind === "map"}
            onClick={() => showList({ kind: "map" })}
          />
          <RailButton
            label="Timeline"
            icon={<CalendarDays size={18} />}
            title={`Timeline · ${datedCount} dated`}
            active={view === "timeline"}
            onClick={() => setView("timeline")}
          />
          <RailButton
            label="Graph"
            icon={<Waypoints size={18} />}
            active={view === "graph"}
            onClick={() => setView("graph")}
          />
          <RailButton
            label="Secrets"
            icon={<KeyRound size={18} />}
            title="What the players do not know yet"
            active={view === "secrets"}
            onClick={() => setView("secrets")}
          />
          <RailButton
            label="Journal"
            icon={<BookOpen size={18} />}
            active={view === "journal"}
            onClick={() => setView("journal")}
          />
          <RailButton
            label="Encounters"
            icon={<Swords size={18} />}
            active={listKind === "encounter"}
            onClick={() => showList({ kind: "encounter" })}
          />
          <RailButton
            label="Captures"
            icon={<Inbox size={18} />}
            title={`Captures · ${capturesWaiting} waiting to be sorted`}
            active={view === "captures"}
            badge={capturesWaiting || undefined}
            onClick={() => setView("captures")}
          />
          <RailDivider />
          <RailButton
            label="Scenes"
            icon={<PanelsTopLeft size={18} />}
            active={false}
            onClick={() => void openScenes()}
          />
          <RailButton
            label="Table"
            icon={<Radio size={18} />}
            title={
              remoteGm
                ? "The table, hosted by the other machine"
                : hosting
                  ? `Hosting a table · code ${hosting.code} · ${seated} seated`
                  : "Host a table"
            }
            active={view === "table"}
            tone={hosting ? "live" : "default"}
            badge={hosting ? seated : undefined}
            onClick={() =>
              setView((v) => (v === "table" ? "elements" : "table"))
            }
          />
          <RailButton
            label="Assistant"
            icon={<Sparkles size={18} />}
            title={agentOpen ? "Hide assistant" : "Show assistant"}
            active={agentOpen}
            tone={agentOpen ? "accent" : "default"}
            onClick={toggleAgent}
          />
          {theoriesForGm && (
            <RailButton
              label="Theories"
              icon={<Lightbulb size={18} />}
              title="The players’ theory board"
              active={view === "theories"}
              onClick={() =>
                setView((v) => (v === "theories" ? "elements" : "theories"))
              }
            />
          )}
          <RailButton
            label="Plugins"
            icon={<Puzzle size={18} />}
            active={view === "plugins"}
            onClick={() =>
              setView((v) => (v === "plugins" ? "elements" : "plugins"))
            }
          />
          <RailSpacer />
          <RailButton
            label="Preview"
            icon={<Eye size={18} />}
            title={`Preview as a player (${sharedCount} shared)`}
            onClick={() => setPlayerPreview(true)}
          />
          <ThemePicker variant="rail" placement="right-end" />
        </Rail>

        <Group orientation="horizontal" className="min-w-0 flex-1">
          {/* ---- Kinds sidebar ---------------------------------------- */}
          <Panel
            defaultSize={230}
            minSize={190}
            maxSize={380}
            className="flex flex-col bg-ink-900"
          >
            <header className="border-b border-ink-800 px-3 py-3">
              <button
                type="button"
                disabled={backingUp || hostBusy}
                onClick={async () => {
                  if (remoteGm) {
                    void leaveTable();
                    return;
                  }
                  if (!(await stopMediaWorkForExit())) return;
                  if (
                    !(await leaveSceneEditor()) ||
                    !(await flushCampaignSaves()) ||
                    !(await leaveCaptures())
                  )
                    return;
                  if (
                    useCampaignStore.getState().campaign?.id !== campaign.id ||
                    mediaBusy() ||
                    useTableStore.getState().hostBusy ||
                    useCampaignStore.getState().backingUp
                  )
                    return;
                  void stopHosting();
                  closeCampaign();
                }}
                className="flex items-center gap-1 text-xs text-ink-400 hover:text-ink-200"
              >
                <ChevronLeft size={14} />{" "}
                {remoteGm ? "Leave table" : "Campaigns"}
              </button>
              <h1 className="mt-1 truncate font-serif text-lg font-semibold">
                {campaign.name}
              </h1>
              {campaign.system && (
                <p className="text-xs text-ink-400">{campaign.system}</p>
              )}
              {!remoteGm && (
                <MediaButton open={() => void openScenes("media")} />
              )}
            </header>
            <nav className="flex-1 overflow-y-auto px-2 py-2">
              <KindRow
                label="Everything"
                count={elements.length}
                active={view === "elements" && filter === null}
                onClick={() => showList(null)}
              />
              {ELEMENT_FAMILIES.map((family) => (
                <div key={family.id} className="mt-3">
                  <div className="px-2 text-[10px] font-semibold uppercase tracking-wider text-ink-600">
                    {family.label}
                  </div>
                  {ELEMENT_KINDS.filter(
                    (k) =>
                      k.family === family.id &&
                      (!k.builtIn || (counts.get(k.id) ?? 0) > 0),
                  )
                    .flatMap((k) => filtersForKind(k.id))
                    .map((f) => (
                      <KindRow
                        key={filterKey(f)}
                        label={filterNames(f).plural}
                        count={counts.get(filterKey(f)) ?? 0}
                        active={
                          view === "elements" &&
                          filter !== null &&
                          filterKey(filter) === filterKey(f)
                        }
                        onClick={() => showList(f)}
                      />
                    ))}
                </div>
              ))}
              <div className="mt-3 border-t border-ink-800 pt-3">
                <KindRow
                  label={
                    <span className="flex items-center gap-1.5">
                      <Trash2 size={13} /> Recently deleted
                    </span>
                  }
                  count={trash.length}
                  active={view === "trash"}
                  onClick={() => setView("trash")}
                />
              </div>
            </nav>
            {inTauri && !isMobile && !remoteGm && (
              <div className="border-t border-ink-800 px-2 py-2">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={backingUp || hostBusy}
                  onClick={() => void backUp()}
                  title="Save a private ZIP of this campaign, including GM notes and deleted entries"
                >
                  <FileArchive size={14} />
                  {backingUp ? "Backing up…" : "Back up now"}
                </Button>
                <div
                  role="status"
                  className="break-words px-2 text-xs text-ink-400"
                >
                  {backupNotice}
                </div>
              </div>
            )}
          </Panel>

          <Separator className={SEPARATOR_CLASS} />

          {/* ---- Element list ----------------------------------------- */}
          <Panel
            defaultSize={300}
            minSize={210}
            maxSize={520}
            className="flex flex-col bg-ink-850"
          >
            {view === "trash" ? (
              <TrashList />
            ) : view === "journal" ? (
              <JournalList selectedId={selectedId} />
            ) : view === "timeline" ? (
              <TimelineList
                selectedId={selectedId}
                calendarOpen={calendarOpen}
                onOpenCalendar={() => setCalendarOpen((v) => !v)}
                reviewing={reviewOpen}
                onReview={setReviewOpen}
              />
            ) : (
              <>
                <div className="flex items-center gap-2 border-b border-ink-800 px-3 py-2">
                  <div className="flex flex-1 items-center gap-2 rounded-md bg-ink-900 px-2 py-1.5">
                    <Search size={14} className="text-ink-500" />
                    <input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder={
                        filter
                          ? `Search ${lower(filterNames(filter).plural)}…`
                          : "Search…"
                      }
                      className="w-full bg-transparent text-sm text-ink-100 outline-none placeholder:text-ink-600"
                    />
                  </div>
                  <Button
                    size="sm"
                    disabled={noNew}
                    onClick={openNewForm}
                    aria-label="New element"
                  >
                    <Plus size={14} /> New
                  </Button>
                  <ImportMenu
                    active={
                      view === "import" ||
                      view === "vault" ||
                      view === "pack" ||
                      view === "export"
                        ? view
                        : null
                    }
                    onOpen={(next) => setView(next)}
                    onClose={() => setView("elements")}
                  />
                </div>

                {newName !== null && !noNew && (
                  <form
                    onSubmit={handleCreate}
                    className="border-b border-ink-800 px-3 py-2"
                  >
                    {filter ? (
                      <p className="mb-1 text-[11px] text-ink-400">
                        New {lower(filterNames(filter).label)}
                      </p>
                    ) : (
                      <label className="mb-2 block text-[11px] text-ink-400">
                        What are you creating?
                        <select
                          autoFocus
                          value={newKind}
                          onChange={(e) => setNewKind(e.target.value)}
                          onKeyDown={(e) =>
                            e.key === "Escape" && setNewName(null)
                          }
                          className="mt-1 w-full rounded-md border border-ink-700 bg-ink-900 px-2 py-1.5 text-sm text-ink-100 outline-none focus:border-ember-500"
                        >
                          {ELEMENT_FAMILIES.map((family) => (
                            <optgroup key={family.id} label={family.label}>
                              {CREATABLE_KINDS.filter(
                                (k) =>
                                  k.family === family.id &&
                                  (k.id !== "secret" || secretsSupported),
                              ).map((k) => (
                                <option key={k.id} value={k.id}>
                                  {k.label}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                        </select>
                      </label>
                    )}
                    <input
                      autoFocus={filter !== null}
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      onKeyDown={(e) => e.key === "Escape" && setNewName(null)}
                      placeholder="Name"
                      className="w-full rounded-md border border-ink-700 bg-ink-900 px-2 py-1.5 text-sm outline-none focus:border-ember-500"
                    />
                    {characterChoice ? (
                      <div className="mt-2 space-y-1.5">
                        {filter?.role !== "pc" && (
                          <CreateChoice
                            label="NPC"
                            blurb="A person in the world, with a light sheet."
                            disabled={!newName.trim()}
                            onClick={() => void createCharacter("npc")}
                          />
                        )}
                        <CreateChoice
                          label="Character sheet"
                          blurb="A blank player sheet to fill in by hand."
                          disabled={!newName.trim()}
                          onClick={() => void createCharacter("pc")}
                        />
                        <CreateChoice
                          label="Charactermancer"
                          blurb="Build a player character step by step."
                          onClick={openCharactermancer}
                        />
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setNewName(null)}
                        >
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      <div className="mt-2 flex gap-2">
                        <Button
                          size="sm"
                          type="submit"
                          disabled={!newName.trim()}
                        >
                          Create
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setNewName(null)}
                        >
                          Cancel
                        </Button>
                      </div>
                    )}
                  </form>
                )}

                <ElementList
                  rows={visible}
                  noteHits={noteHits}
                  selectedId={selectedId}
                  query={query}
                  campaignEmpty={elements.length === 0}
                  onOpen={navigate}
                />
              </>
            )}
          </Panel>

          <Separator className={SEPARATOR_CLASS} />

          {/* ---- Editor and side columns -------------------------------- */}
          <Panel minSize={420} className="flex flex-col bg-ink-950">
            {/* The table bar: where the table stands, and the player preview,
              always in reach while running a session. */}
            <div className="flex flex-wrap items-center gap-2 border-b border-ink-800 bg-ink-900/60 px-3 py-1 text-xs">
              <span className="truncate text-ink-400">
                {view === "table"
                  ? "Table"
                  : view === "plugins"
                    ? "Plugins"
                    : view === "theories"
                      ? "Theories"
                      : view === "graph"
                        ? "Graph"
                        : view === "timeline"
                          ? "Timeline"
                          : view === "journal"
                            ? "Journal"
                            : view === "import"
                              ? "Import a PDF"
                              : view === "vault"
                                ? "Import a vault"
                                : view === "pack"
                                  ? "Import an adventure pack"
                                  : view === "export"
                                    ? "Make an adventure pack"
                                    : view === "prep"
                                      ? "Prep next session"
                                      : view === "loose-ends"
                                        ? "Loose ends"
                                        : view === "captures"
                                          ? "Captures"
                                          : view === "secrets"
                                            ? "Secrets"
                                            : view === "trash"
                                              ? "Recently deleted"
                                              : filter
                                                ? filterNames(filter).plural
                                                : "Everything"}
              </span>
              <span className="flex-1" />
              {view === "elements" &&
                selected &&
                (selected.type === "map" || portraitOf(selected)) && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      void openScenes(
                        selected.type === "map" ? "map" : "portrait",
                      )
                    }
                  >
                    <MonitorPlay size={14} /> Show on screen…
                  </Button>
                )}
              {hosting ? (
                <button
                  type="button"
                  onClick={() => setView("table")}
                  title="Open the table"
                  className="flex items-center gap-1.5 rounded-full bg-green-500/15 px-2.5 py-0.5 text-[11px] font-medium text-green-300 transition-colors hover:bg-green-500/25"
                >
                  <span
                    aria-hidden
                    className="h-1.5 w-1.5 rounded-full bg-green-400"
                  />
                  Hosting · <span className="font-mono">{hosting.code}</span> ·{" "}
                  {seated} {seated === 1 ? "player" : "players"}
                </button>
              ) : remoteGm ? (
                <button
                  type="button"
                  onClick={() => setView("table")}
                  className="rounded-full bg-ink-800 px-2.5 py-0.5 text-[11px] text-ink-300 transition-colors hover:bg-ink-700"
                >
                  At a table hosted elsewhere
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setView("table")}
                  className="rounded-md px-2 py-0.5 text-[11px] text-ink-400 transition-colors hover:bg-ink-800 hover:text-ink-200"
                >
                  Host a table
                </button>
              )}
              {withOracle && (
                <button
                  ref={oracleButton}
                  type="button"
                  aria-expanded={oracleOpen}
                  onClick={() => setOracleOpen(!oracleOpen)}
                  title="Ask a question, take a prompt or roll a table"
                  className="flex items-center gap-1 whitespace-nowrap rounded-md border border-ink-700 px-2 py-0.5 text-[11px] text-ink-200 transition-colors hover:bg-ink-800"
                >
                  <Dices size={12} /> Oracle
                </button>
              )}
              <button
                ref={improviseButton}
                type="button"
                aria-expanded={improvising}
                onClick={(e) => {
                  improviseOpener.current = e.currentTarget;
                  setImprovising((open) => !open);
                }}
                title="Roll a name, a want and a quirk"
                className="flex items-center gap-1 whitespace-nowrap rounded-md border border-ink-700 px-2 py-0.5 text-[11px] text-ink-200 transition-colors hover:bg-ink-800"
              >
                <UserPlus size={12} /> Improvise NPC
              </button>
              <button
                type="button"
                onClick={() => setPlayerPreview(true)}
                title={`Preview as a player (${sharedCount} shared)`}
                className="flex items-center gap-1 rounded-md border border-ink-700 px-2 py-0.5 text-[11px] text-ink-200 transition-colors hover:bg-ink-800"
              >
                <Eye size={12} /> Preview
              </button>
            </div>
            <Group orientation="horizontal" className="min-h-0 flex-1">
              <Panel
                elementRef={readerRef}
                role="region"
                aria-label="Element reader"
                tabIndex={-1}
                minSize={360}
                className="flex flex-col"
              >
                {view === "table" ? (
                  <HostPanel
                    onClose={() => setView("elements")}
                    onPreview={() => setPlayerPreview(true)}
                    onScreen={() => setScreenOpen(hosting?.code ?? null)}
                    qrChoice={qrChoice}
                    setQrChoice={setQrChoice}
                  />
                ) : view === "plugins" ? (
                  <PluginsScreen onClose={() => setView("elements")} />
                ) : view === "theories" && theoriesForGm ? (
                  <GmTheories onOpen={(id) => void navigate(id)} />
                ) : view === "graph" ? (
                  <GraphPanel />
                ) : view === "import" ? (
                  <ImportPdfPanel onClose={() => setView("elements")} />
                ) : view === "vault" ? (
                  <VaultImportPanel onClose={() => setView("elements")} />
                ) : view === "pack" ? (
                  <PackImportPanel onClose={() => setView("elements")} />
                ) : view === "export" ? (
                  <PackExportPanel onClose={() => setView("elements")} />
                ) : view === "prep" ? (
                  <PrepPanel
                    key={`${campaign.id}:${campaign.path}:${prepVisit}`}
                    choice={prepChoice}
                    onChoose={setPrepChoice}
                    onClose={() => setView("elements")}
                    onCaptures={() => setView("captures")}
                  />
                ) : view === "captures" ? (
                  <CapturesPanel onClose={() => setView("elements")} />
                ) : view === "loose-ends" ? (
                  <LooseEndsPanel
                    key={`${campaign.id}:${campaign.path}`}
                    onClose={() => setView("elements")}
                  />
                ) : view === "secrets" ? (
                  <SecretsView onClose={() => setView("elements")} />
                ) : calendarOpen && view === "timeline" ? (
                  <CalendarSettings onClose={() => setCalendarOpen(false)} />
                ) : reviewOpen && view === "timeline" ? (
                  <WorldReview onClose={() => setReviewOpen(false)} />
                ) : view === "elements" && filter === null && !selected ? (
                  <OverviewPanel
                    onNew={startNew}
                    onLooseEnds={() => setView("loose-ends")}
                  />
                ) : selected ? (
                  <ElementEditorFor
                    key={`${selected.id}:${revisions[selected.id] ?? 0}`}
                    element={selected}
                  />
                ) : view === "trash" ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-1 text-sm text-ink-600">
                    <span>Restore an element and it opens here.</span>
                    <span className="text-xs text-ink-700">
                      Deleted elements keep their id, so links to them work
                      again once restored.
                    </span>
                  </div>
                ) : (
                  <div className="flex flex-1 flex-col items-center justify-center gap-1 text-sm text-ink-600">
                    <span>Select an element, or create one.</span>
                    <span className="text-xs text-ink-700">
                      Ctrl+click opens an element beside the current one.
                    </span>
                  </div>
                )}
              </Panel>
              {paneIds.map((id) => {
                const el = loaded[id];
                const summary = elements.find((e) => e.id === id);
                return (
                  <Fragment key={id}>
                    <Separator className={SEPARATOR_CLASS} />
                    <Panel minSize={320} className="flex flex-col">
                      <div className="flex items-center gap-2 border-b border-ink-800 bg-ink-900/60 px-3 py-1 text-xs">
                        <span className="text-ink-500">
                          {kindById((summary ?? el)?.type ?? "").label}
                        </span>
                        <span className="truncate text-ink-200">
                          {(summary ?? el)?.name ?? "…"}
                        </span>
                        <span className="flex-1" />
                        <button
                          type="button"
                          onClick={() => void promotePane(id)}
                          title="Swap into the main column"
                          aria-label="Swap into the main column"
                          className="rounded p-1 text-ink-500 hover:bg-ink-800 hover:text-ink-200"
                        >
                          <ArrowLeftToLine size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => closePane(id)}
                          title="Close column"
                          aria-label="Close column"
                          className="rounded p-1 text-ink-500 hover:bg-ink-800 hover:text-ink-200"
                        >
                          <X size={13} />
                        </button>
                      </div>
                      {el ? (
                        <ElementEditorFor
                          key={`${id}:${revisions[id] ?? 0}`}
                          element={el}
                        />
                      ) : (
                        <div className="flex flex-1 items-center justify-center text-xs text-ink-600">
                          Loading…
                        </div>
                      )}
                    </Panel>
                  </Fragment>
                );
              })}
            </Group>
          </Panel>

          {/* ---- Oracle, for solo play --------------------------------- */}
          {oracleShown && (
            <>
              <Separator className={SEPARATOR_CLASS} />
              <Panel defaultSize={300} minSize={250} maxSize={480}>
                {/* An improvised NPC shares this column, so it covers
                    neither the Oracle nor the entry. */}
                <div className="flex h-full flex-col">
                  <div className="min-h-0 flex-1">
                    <OraclePanel
                      onClose={() => {
                        setOracleOpen(false);
                        oracleButton.current?.focus();
                      }}
                      onImprovise={(opener) => {
                        improviseOpener.current = opener;
                        setImprovising(true);
                      }}
                    />
                  </div>
                  {improvisePanel && (
                    <div className="h-1/2 border-t border-ink-700">
                      {improvisePanel}
                    </div>
                  )}
                </div>
              </Panel>
            </>
          )}

          {/* ---- Assistant --------------------------------------------- */}
          {agentOpen && (
            <>
              <Separator className={SEPARATOR_CLASS} />
              <Panel defaultSize={380} minSize={300} maxSize={640}>
                <AgentPane onClose={toggleAgent} />
              </Panel>
            </>
          )}
        </Group>
      </div>
      {!oracleShown && improvisePanel}
      {mancerName !== null && (
        <Charactermancer5e
          initialName={mancerName}
          onCancel={() => setMancerName(null)}
          onCreate={finishCharactermancer}
        />
      )}
    </div>
  );
  return (
    <SceneScreens.Provider value={screens}>
      <OpenPrep.Provider value={openPrep}>{workspaceView}</OpenPrep.Provider>
    </SceneScreens.Provider>
  );
}

/** How long the GM pauses typing before the notes are searched. */
const BODY_SEARCH_DELAY_MS = 180;

/** A stable key for a sidebar row: the kind, plus the role for characters. */
function filterKey(f: ListFilter): string {
  return f.role === undefined ? f.kind : `${f.kind}:${f.role}`;
}

/** Lower-cases a label for mid-sentence use, keeping acronyms like NPC. */
function lower(label: string): string {
  return label === label.toUpperCase() ? label : label.toLowerCase();
}

/** One of the ways a new character can start. */
function CreateChoice({
  label,
  blurb,
  disabled,
  onClick,
}: {
  label: string;
  blurb: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="block w-full rounded-md border border-ink-700 px-2.5 py-1.5 text-left transition-colors hover:border-ember-500/60 hover:bg-ember-500/10 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-ink-700 disabled:hover:bg-transparent"
    >
      <span className="block text-sm text-ink-100">{label}</span>
      <span className="block text-[11px] text-ink-400">{blurb}</span>
    </button>
  );
}

function KindRow({
  label,
  count,
  active,
  onClick,
}: {
  label: ReactNode;
  count: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-sm transition-colors ${
        active ? "bg-ink-700/60 text-ink-100" : "text-ink-300 hover:bg-ink-800"
      }`}
    >
      <span>{label}</span>
      <span className="text-xs text-ink-500">{count}</span>
    </button>
  );
}
