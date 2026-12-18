import { create } from "zustand";
import { editSheet, previewSheetPatch } from "@/features/templates/sheet-save";
import { readSheet5e, type Sheet5e } from "@/features/templates/dnd5e-model";
import {
  sameTurn,
  sceneTurn,
  type TurnAction,
} from "@/features/encounters/scene-turn";
import type { FogWrite } from "@/features/map/fog-model";

import { rulesOf, type RulesId } from "@/features/templates/rulesets";
import { templateFor } from "@/features/templates/templates";
import { createDraftSave, type DraftFlush } from "@/lib/draft-save";
import { forgetCampaign, rememberCampaign } from "@/lib/recent";
import { errorMessage, storage, sceneCommand } from "@/lib/tauri";
import {
  RESERVED_CAMPAIGN_KEYS,
  RESERVED_ELEMENT_KEYS,
  characterRoleOf,
  isCharacterRole,
  extraOf,
  isConflictError,
  type CampaignMeta,
  type DiskChanges,
  type Element,
  type ElementSummary,
  type TrashedElement,
} from "@/lib/types";

/** Any subset of an element's fields, including kind-specific ones. */
export type ElementPatch = Partial<Element>;

/** Side columns beyond the main editor. */
const MAX_PANES = 3;

interface Layout {
  selectedId: string | null;
  paneIds: string[];
}

interface UnsavedSetting {
  key: string;
  retry: DraftFlush;
}

interface CampaignState {
  campaign: CampaignMeta | null;
  elements: ElementSummary[];
  /** Deleted elements that can still be restored, most recent first. */
  trash: TrashedElement[];
  /** The element in the main column. */
  selectedId: string | null;
  selected: Element | null;
  /** Elements open in side columns, left to right. */
  paneIds: string[];
  /** Full elements loaded for side columns, by id. */
  loaded: Record<string, Element>;
  /** Per-element reload counters. Editors are keyed on these so an external
   *  rewrite (the assistant) remounts them with the new content. */
  revisions: Record<string, number>;
  /** Elements whose file changed elsewhere while the GM was editing them.
   *  Saves to them pause until `resolveConflict` picks a side. */
  conflicts: Record<string, true>;
  saveStates: Record<string, "saving" | "failed" | undefined>;
  /** Settings still owned by this campaign after their panels unmounted. */
  unsavedSettings: UnsavedSetting[];
  retainSetting: (campaignId: string, draft: UnsavedSetting) => void;
  resolveSetting: (
    draft: UnsavedSetting,
    action: "retry" | "discard",
  ) => Promise<void>;
  busy: boolean;
  backingUp: boolean;
  backupNotice: string | null;
  /** True only after the ZIP has been saved for the current campaign. */
  backUp: () => Promise<boolean>;
  error: string | null;
  /** Which view the bible screen opens on next time it mounts. The welcome
   *  screen's "Continue and host" sets it to "table" so the GM lands on the
   *  join code; the bible screen reads it once and clears it. */
  landing: "table" | null;

  /** Re-attach to a campaign the Rust side already has open (dev reloads). */
  restore: () => Promise<void>;
  /** Re-read campaign.json after Rust changed it (pairing a device). */
  reloadCampaignMeta: () => Promise<void>;
  /**
   * Open the campaign at `path`. `replacing` is the stale path of a recent
   * entry whose folder was moved: it is dropped from the recent list once the
   * new folder opens, so the campaign keeps a single row there. Resolves
   * true once the campaign is open; false when it could not be (the error
   * banner says why).
   */
  openCampaign: (path: string, replacing?: string) => Promise<boolean>;
  /** Choose the view the bible screen opens on when it next mounts. */
  setLanding: (landing: "table" | null) => void;
  createCampaign: (
    path: string,
    name: string,
    system?: string,
    rules?: RulesId,
  ) => Promise<void>;
  closeCampaign: () => void;

  refreshElements: () => Promise<void>;
  /** Show an element in the main column. */
  select: (id: string | null) => Promise<void>;
  /** Open in a side column (`pane: true`) or the main column. */
  navigate: (id: string, opts?: { pane?: boolean }) => Promise<void>;
  openInPane: (id: string) => Promise<void>;
  closePane: (id: string) => Promise<void>;
  /** Swap a side column with the main column. */
  promotePane: (id: string) => Promise<void>;

  createElement: (
    kind: string,
    name: string,
    extra?: Record<string, unknown>,
  ) => Promise<Element | null>;
  /** Save a patch to any open element (main or side column). */
  saveElement: (id: string, patch: ElementPatch) => Promise<void>;
  /** Protected-map writes share the exact autosave queue, without an optimistic publication. */
  saveFog: (
    id: string,
    request: FogWrite,
  ) => Promise<{ element: Element; updated: number }>;
  /** Assign absent IDs only after an explicit request in the playlist editor. */
  saveBeatIds: (session: ElementSummary) => Promise<void>;
  /** Change the source encounter even when it is not open in a pane. */
  advanceEncounter: (
    encounter: ElementSummary,
    action: TurnAction,
  ) => Promise<void>;
  /** Shorthand for saving the main column's element. */
  saveSelected: (patch: ElementPatch) => Promise<void>;
  /** Move an element to Recently deleted, where it can be restored. */
  deleteElement: (id: string) => Promise<boolean>;
  /** Re-read the Recently deleted list from disk. */
  refreshTrash: () => Promise<void>;
  /** Bring a deleted element back, with its id, and open it. */
  restoreElement: (id: string) => Promise<void>;
  /** Remove a deleted element for good. */
  purgeElement: (id: string) => Promise<void>;
  /** Make an open element another kind; its id, body and fields stay. */
  changeElementKind: (id: string, kind: string) => Promise<void>;
  /** Re-read an element from disk after an external change. */
  reloadElement: (id: string, background?: boolean) => Promise<void>;
  /** An editor has typed changes it has not handed to `saveElement` yet. */
  setEditing: (id: string, editing: boolean) => void;
  /** React to files changed outside this window (the folder watcher). */
  applyDiskChanges: (changes: DiskChanges) => Promise<void>;
  /** After a conflict: load the other version, or overwrite it with ours. */
  resolveConflict: (id: string, keep: "theirs" | "mine") => Promise<void>;

  /** Merge a patch into the campaign's settings (e.g. `{ calendar }`).
   *  Resolves true once saved; a failure lands in `error` and gives false. */
  updateCampaignSettings: (
    patch: Record<string, unknown>,
    base?: CampaignMeta | null,
  ) => Promise<boolean>;

  clearError: () => void;
  setError: (message: string) => void;
}

function layoutKey(campaign: CampaignMeta): string {
  return `cf.layout.${campaign.id}`;
}

function readLayout(campaign: CampaignMeta): Layout {
  try {
    const raw = localStorage.getItem(layoutKey(campaign));
    if (!raw) return { selectedId: null, paneIds: [] };
    const parsed = JSON.parse(raw) as Partial<Layout>;
    return {
      selectedId:
        typeof parsed.selectedId === "string" ? parsed.selectedId : null,
      paneIds: Array.isArray(parsed.paneIds)
        ? parsed.paneIds.filter((p): p is string => typeof p === "string")
        : [],
    };
  } catch {
    return { selectedId: null, paneIds: [] };
  }
}

function writeLayout(campaign: CampaignMeta | null, layout: Layout): void {
  if (!campaign) return;
  try {
    localStorage.setItem(layoutKey(campaign), JSON.stringify(layout));
  } catch {
    /* per-viewer convenience only */
  }
}

/**
 * Saves run one at a time per element, each starting from the version the
 * previous one wrote, so back-to-back autosaves never trip the conflict
 * check against each other.
 */
const saveChains = new Map<string, Promise<void>>();
/** Editors holding typed changes not yet handed to `saveElement`. */
const editing = new Set<string>();
// A background refresh must not remount an editor holding a private mask.
const fogDrafts = new Set<string>();
export function holdMapDraft(id: string) {
  fogDrafts.add(id);
  return () => {
    fogDrafts.delete(id);
  };
}

const editorFlushes = new Set<() => void>();
const failedWrites = new Set<string>();
const settingEditors = new Set<DraftFlush>();
const pendingSettings = new Set<Promise<boolean>>();

export function createSettingSave() {
  return createDraftSave(500, settingEditors);
}

export function registerEditorFlush(flush: () => void) {
  editorFlushes.add(flush);
  return () => {
    editorFlushes.delete(flush);
  };
}

export function flushOpenEditors() {
  return drainSaves(false);
}

/** Campaign exit must also finish debounced settings and direct updates
 * such as player registry changes. Ordinary page navigation can leave those
 * running because the campaign stays open. */
export function flushCampaignSaves() {
  return drainSaves(true);
}

async function drainSaves(includeSettings: boolean): Promise<boolean> {
  // Flush again after waiting. The GM can edit either a setting or an
  // element while the other is still saving.
  let saved = true;
  for (;;) {
    for (const flush of editorFlushes) flush();
    const writes: Promise<void | boolean>[] = Array.from(saveChains.values());
    if (includeSettings) {
      for (const flush of settingEditors) {
        const result = flush();
        if (typeof result === "boolean") saved &&= result;
        else writes.push(result);
      }
      writes.push(...pendingSettings);
    }
    if (!writes.length) break;
    if ((await Promise.all(writes)).includes(false)) saved = false;
  }
  const state = useCampaignStore.getState();
  return (
    saved &&
    (!includeSettings || !state.unsavedSettings.length) &&
    [state.selected?.id, ...state.paneIds].every(
      (id) => !id || (!failedWrites.has(id) && !state.conflicts[id]),
    )
  );
}

function busyWith(id: string): boolean {
  return editing.has(id) || saveChains.has(id) || fogDrafts.has(id);
}

/** Resolve the latest optimistic copy, including a previous edit in this event. */
export function shownElement(
  state: Pick<CampaignState, "selected" | "loaded">,
  id: string,
): Element | undefined {
  return state.selected?.id === id ? state.selected : state.loaded[id];
}

// Saving replaces all frontmatter. Preserve untouched nulls from disk so
// changing player access alone cannot invalidate a displayed scene.
function editorFields(page: Element) {
  return Object.fromEntries(
    Object.entries(page).filter(
      ([key, value]) => !RESERVED_ELEMENT_KEYS.has(key) && value !== undefined,
    ),
  );
}

// A sheet list patch replaces membership but includes only the changed cells
// of each existing row. Replay cell edits on the host's latest order by ID.
// Never interpret an absent row as an insertion, or replay stale indexes.
function rebaseSheet(base: unknown, next: Sheet5e, latest: unknown) {
  const patch = editSheet(base, next);
  for (const change of patch.changes) {
    if (!("value" in change) || !Array.isArray(change.value)) continue;
    const rows = change.value;
    if (rows.some((row) => row?._fromIndex !== undefined))
      throw new Error(
        "The legacy rows changed. Reload the saved sheet before editing them.",
      );
    const at = (sheet: unknown) =>
      change.path.reduce<unknown>(
        (v, key) => (v as Record<string, unknown> | undefined)?.[key],
        sheet,
      );
    const before = at(base);
    const after = at(latest);
    if (JSON.stringify(before) === JSON.stringify(after)) continue;

    const identified = (value: unknown): value is { id: string }[] =>
      Array.isArray(value) &&
      value.every((r) => typeof r?.id === "string" && r.id.trim()) &&
      new Set(value.map((r) => r.id)).size === value.length;
    const conflict = new Error(
      "Both copies changed " +
        change.path.join(".") +
        ". Check your draft and reload the saved sheet before editing these rows.",
    );
    if (
      !identified(before) ||
      !identified(after) ||
      before.length !== rows.length ||
      before.some((r, i) => r.id !== rows[i]?.id)
    )
      throw conflict;
    const edits = new Map(
      rows.filter((r) => Object.keys(r).length > 1).map((r) => [r.id, r]),
    );
    change.value = after.map(({ id }) => {
      const row = edits.get(id);
      edits.delete(id);
      return row ?? { id };
    });
    if (edits.size) throw conflict; // The host removed a locally edited row.
  }
  return previewSheetPatch(latest, patch);
}

export const useCampaignStore = create<CampaignState>((set, get) => {
  let settingsWrites = Promise.resolve(true);
  const settingsBatches = new WeakMap<CampaignMeta, { saved: CampaignMeta }>();
  const backgroundReads = new Map<string, symbol>();
  let metadataRead = 0;
  const persistLayout = () => {
    const { campaign, selectedId, paneIds } = get();
    writeLayout(campaign, { selectedId, paneIds });
  };

  const shown = (id: string) => shownElement(get(), id);

  // A move and an autosave both change the version. Keep the tail of each
  // queue available to navigation until every operation has completed.
  const queueWrite = (id: string, run: () => Promise<void>) => {
    const next = (saveChains.get(id) ?? Promise.resolve())
      .then(run)
      .finally(() => {
        if (saveChains.get(id) !== next) return;
        saveChains.delete(id);
        if (get().saveStates[id] === "saving") {
          set((s) => {
            const saveStates = { ...s.saveStates };
            delete saveStates[id];
            return { saveStates };
          });
        }
      });
    saveChains.set(id, next);
    return next;
  };

  // Each encounter save may redraw a live screen. An unstarted autosave
  // reads the latest optimistic copy, so every turn in a burst can share
  // that write until it starts. A move or forced save changes the tail.
  const queuedEncounterSaves = new WeakSet<Promise<void>>();

  // A failed patch stays a patch. Keep its original raw base so a retry
  // includes intervening keystrokes and cannot silently replace the file.
  const pendingSheets = new Map<
    string,
    { base: unknown; next: Sheet5e; role?: "pc" | "npc" }
  >();
  // Only fields actually edited here may override a refreshed character.
  const pendingPages = new Map<string, ElementPatch>();
  /** Only "keep mine" may skip the version check for page edits. */
  const writeShown = (
    id: string,
    force = false,
    sheetOnly = false,
  ): Promise<void> => {
    const campaign = get().campaign;
    const encounter = !force && shown(id)?.type === "encounter";
    const tail = saveChains.get(id);
    if (encounter && tail && queuedEncounterSaves.has(tail)) return tail;
    const write = queueWrite(id, async () => {
      queuedEncounterSaves.delete(write);
      set((s) => ({ saveStates: { ...s.saveStates, [id]: "saving" } }));
      try {
        const current = shown(id);
        if (!current) return;
        if (!force && get().conflicts[id]) return;
        let acknowledged: Element | undefined;
        const pending = pendingSheets.get(id);
        if (pending) {
          if (!campaign || !current.version)
            throw new Error(
              "Refresh the character before saving a sheet edit.",
            );
          const patch = editSheet(pending.base, pending.next);
          const baseVersion = current.version;
          const saved = await storage.commitCharacter({
            campaignId: campaign.id,
            campaignPath: campaign.path,
            id,
            baseVersion,
            patch,
            role: pending.role,
          });
          acknowledged = saved;
          const newest = pendingSheets.get(id);
          if (newest === pending) pendingSheets.delete(id);
          else if (newest) newest.base = saved.sheet;
          // A role change can be queued independently while this request
          // is in flight. Only acknowledge the sheet we sent.
          applySaved(saved, newest === pending ? ["sheet"] : []);
          if (!pendingPages.has(id)) failedWrites.delete(id);
        }
        if (sheetOnly) return;
        const page = shown(id);
        if (!page) return;
        // Never let a newer, unvalidated sheet hitch a ride with a notes save.
        const sent = pendingPages.get(id);
        const extra = editorFields(page);
        if (acknowledged && pendingSheets.has(id)) {
          extra.sheet = acknowledged.sheet;
          if (!sent || !("role" in sent)) {
            if (acknowledged.role === undefined) delete extra.role;
            else extra.role = acknowledged.role;
          }
        }
        const saved = await storage.saveElement({
          id: page.id,
          name: page.name,
          tags: page.tags,
          body: page.body,
          extra,
          baseVersion: force ? undefined : page.version,
        });
        const queued = pendingPages.get(id);
        if (queued && sent) {
          for (const key of Object.keys(sent))
            if (queued[key] === sent[key]) delete queued[key];
          if (!Object.keys(queued).length) pendingPages.delete(id);
        }
        // Only the metadata can differ (updatedAt, links, version); keep the
        // body the user is typing.
        failedWrites.delete(id);
        applySaved(saved);
      } catch (err) {
        failedWrites.add(id);
        const message = errorMessage(err);
        if (isConflictError(message)) {
          set((s) => ({ conflicts: { ...s.conflicts, [id]: true } }));
        } else {
          set((s) => ({
            error: message,
            saveStates: { ...s.saveStates, [id]: "failed" },
          }));
        }
      }
    });
    if (encounter) queuedEncounterSaves.add(write);
    return write;
  };

  /** Apply a saved element's metadata to every place it is shown. */
  const applySaved = (saved: Element, fields: readonly string[] = []) => {
    // A cleared date is absent from the saved frontmatter. Reusing the old
    // summary would bring that date back into validation and the timeline.
    const summary: ElementSummary = { ...saved };
    delete summary.body;
    delete summary.version;
    const meta = {
      updatedAt: saved.updatedAt,
      links: saved.links,
      version: saved.version,
    };
    const merge = (page: Element) => {
      const next: Element = { ...page, ...meta };
      for (const key of fields) {
        if (key in saved) next[key] = saved[key];
        else delete next[key];
      }
      return next;
    };
    set((s) => ({
      selected:
        s.selected && s.selected.id === saved.id
          ? merge(s.selected)
          : s.selected,
      loaded: s.loaded[saved.id]
        ? {
            ...s.loaded,
            [saved.id]: merge(s.loaded[saved.id]!),
          }
        : s.loaded,
      elements: s.elements.map((e) => (e.id === saved.id ? summary : e)),
    }));
  };

  /** Restore the remembered main selection and side columns for a campaign. */
  const restoreLayout = async (campaign: CampaignMeta) => {
    const ids = new Set(get().elements.map((e) => e.id));
    const layout = readLayout(campaign);
    const paneIds = layout.paneIds
      .filter((id) => ids.has(id))
      .slice(0, MAX_PANES);
    set({ paneIds });
    await Promise.all(paneIds.map((id) => loadPane(id)));
    if (layout.selectedId && ids.has(layout.selectedId)) {
      await get().select(layout.selectedId);
    }
  };

  const loadPane = async (id: string) => {
    try {
      const element = await storage.readElement(id);
      if (get().paneIds.includes(id)) {
        set((s) => ({ loaded: { ...s.loaded, [id]: element } }));
      }
    } catch (err) {
      set({ error: errorMessage(err) });
    }
  };

  return {
    campaign: null,
    elements: [],
    trash: [],
    selectedId: null,
    selected: null,
    paneIds: [],
    loaded: {},
    revisions: {},
    conflicts: {},
    saveStates: {},
    unsavedSettings: [],
    busy: false,
    backingUp: false,
    backupNotice: null,
    error: null,
    landing: null,

    async restore() {
      try {
        const campaign = await storage.getCampaign();
        if (!campaign) return;
        set({ campaign });
        await get().refreshElements();
        await get().refreshTrash();
        await restoreLayout(campaign);
      } catch (err) {
        set({ error: errorMessage(err) });
      }
    },

    async reloadCampaignMeta() {
      const current = get().campaign;
      const revision = ++metadataRead;
      try {
        const campaign = await storage.getCampaign();
        if (
          campaign &&
          current?.id === campaign.id &&
          current === get().campaign &&
          revision === metadataRead
        )
          set({ campaign });
      } catch {
        /* keep what we have */
      }
    },

    async openCampaign(path, replacing) {
      set({ busy: true, error: null });
      try {
        const campaign = await storage.openCampaign(path);
        if (replacing && replacing !== campaign.path) {
          await forgetCampaign(replacing);
        }
        await rememberCampaign({ path: campaign.path, name: campaign.name });
        set({
          campaign,
          selectedId: null,
          selected: null,
          paneIds: [],
          loaded: {},
          conflicts: {},
        });
        await get().refreshElements();
        await get().refreshTrash();
        await restoreLayout(campaign);
        return true;
      } catch (err) {
        set({ error: errorMessage(err) });
        return false;
      } finally {
        set({ busy: false });
      }
    },

    setLanding(landing) {
      set({ landing });
    },

    async createCampaign(path, name, system, rules) {
      set({ busy: true, error: null });
      try {
        const campaign = await storage.createCampaign(path, name, system);
        await rememberCampaign({ path: campaign.path, name: campaign.name });
        set({
          campaign,
          elements: [],
          trash: [],
          selectedId: null,
          selected: null,
          paneIds: [],
          loaded: {},
          conflicts: {},
        });
        if (rules) await get().updateCampaignSettings({ rules });
      } catch (err) {
        set({ error: errorMessage(err) });
      } finally {
        set({ busy: false });
      }
    },

    async backUp() {
      const { campaign, busy, backingUp } = get();
      if (!campaign || busy || backingUp) return false;
      const stillOpen = () => {
        const current = get().campaign;
        return current?.id === campaign.id && current.path === campaign.path;
      };
      set({ backingUp: true, backupNotice: null });
      try {
        // Some platforms don't move focus when a button is clicked. Commit
        // blur-only fields before draining the editor and settings queues.
        const focused = document.activeElement;
        if (focused instanceof HTMLElement) focused.blur();
        if (!(await flushCampaignSaves())) {
          set({ backupNotice: "Backup stopped. Resolve unsaved edits first." });
          return false;
        }
        if (!stillOpen()) return false;
        const path = await storage.backupCampaign();
        if (!stillOpen()) return false;
        set({
          backupNotice: path ? `Backup saved to ${path}` : "Backup cancelled.",
        });
        return path !== null;
      } catch (err) {
        set({ backupNotice: `Backup failed. ${errorMessage(err)}` });
        return false;
      } finally {
        set({ backingUp: false });
      }
    },

    closeCampaign() {
      // The Rust side keeps its state until another campaign is opened; that
      // is fine because every command checks the open campaign explicitly.
      failedWrites.clear();
      pendingSheets.clear();
      pendingPages.clear();
      set({
        campaign: null,
        backupNotice: null,
        elements: [],
        trash: [],
        selectedId: null,
        selected: null,
        paneIds: [],
        loaded: {},
        conflicts: {},
        saveStates: {},
        unsavedSettings: [],
      });
    },

    async refreshElements() {
      try {
        const elements = await storage.listElements();
        set({ elements });
      } catch (err) {
        set({ error: errorMessage(err) });
      }
    },

    async select(id) {
      if (!(await flushOpenEditors())) return;
      if (!id) {
        set({ selectedId: null, selected: null });
        persistLayout();
        return;
      }
      // An element promoted from a side column leaves that column.
      set((s) => ({
        selectedId: id,
        paneIds: s.paneIds.filter((p) => p !== id),
      }));
      persistLayout();
      try {
        const selected = await storage.readElement(id);
        // Ignore a stale response if the user has already moved on.
        if (get().selectedId !== id) return;
        if (!(await flushOpenEditors())) {
          if (get().selectedId === id)
            set({ selectedId: get().selected?.id ?? null });
          return;
        }
        if (get().selectedId === id) set({ selected });
      } catch (err) {
        set({ error: errorMessage(err) });
      }
    },

    async navigate(id, opts) {
      if (opts?.pane) await get().openInPane(id);
      else await get().select(id);
    },

    async openInPane(id) {
      if (!(await flushOpenEditors())) return;
      const { selectedId, paneIds } = get();
      // Already the main column, or already open beside: nothing to do.
      if (selectedId === id || paneIds.includes(id)) return;
      if (!selectedId) {
        await get().select(id);
        return;
      }
      const next = [...paneIds, id].slice(-MAX_PANES);
      set({ paneIds: next });
      persistLayout();
      await loadPane(id);
    },

    async closePane(id) {
      if (!(await flushOpenEditors())) return;
      set((s) => {
        const loaded = { ...s.loaded };
        delete loaded[id];
        return { paneIds: s.paneIds.filter((p) => p !== id), loaded };
      });
      persistLayout();
    },

    async promotePane(id) {
      if (!(await flushOpenEditors())) return;
      const { selectedId, paneIds, loaded, selected } = get();
      if (!paneIds.includes(id)) return;
      const promoted = loaded[id];
      // Swap: the old main element takes the column the promoted one had.
      const nextPanes = paneIds
        .map((p) => (p === id ? selectedId : p))
        .filter((p): p is string => Boolean(p));
      const nextLoaded = { ...loaded };
      delete nextLoaded[id];
      if (selectedId && selected) nextLoaded[selectedId] = selected;
      set({
        selectedId: id,
        selected: promoted ?? null,
        paneIds: nextPanes,
        loaded: nextLoaded,
      });
      persistLayout();
      if (!promoted) {
        try {
          const element = await storage.readElement(id);
          if (get().selectedId === id) set({ selected: element });
        } catch (err) {
          set({ error: errorMessage(err) });
        }
      }
    },

    async createElement(kind, name, extra) {
      if (!(await flushOpenEditors())) return null;
      set({ error: null });
      try {
        // New elements start from the ruleset's template for their kind:
        // a body skeleton and, for a 5e character, an empty sheet.
        const template = templateFor(rulesOf(get().campaign), kind);
        let element = await storage.createElement(kind, name, {
          ...template.extra,
          ...(extra ?? {}),
        });
        if (template.body) {
          element = await storage.saveElement({
            id: element.id,
            name: element.name,
            tags: element.tags,
            body: template.body,
            extra: extraOf(element),
            baseVersion: element.version,
          });
        }
        await get().refreshElements();
        if (await flushOpenEditors()) {
          set({ selectedId: element.id, selected: element });
          persistLayout();
        }
        return element;
      } catch (err) {
        set({ error: errorMessage(err) });
        return null;
      }
    },

    async saveElement(id, edits) {
      const current = shown(id);
      if (!current) return;
      // An explicit null edit clears a field. Record it as undefined in
      // both the draft and pending patch so retries keep the removal.
      // A malformed null audience must never turn into public access.
      const patch = { ...edits };
      for (const key of Object.keys(patch)) {
        if (patch[key] === null && key !== "audience") patch[key] = undefined;
      }
      const retrySheet =
        Object.keys(patch).length === 0 &&
        pendingSheets.has(id) &&
        !pendingPages.has(id);
      const sheetEdit =
        current.type === "character" &&
        patch.sheet &&
        Object.keys(patch).every((k) => k === "sheet" || k === "role")
          ? editSheet(current.sheet, patch.sheet as Sheet5e)
          : undefined;
      if (sheetEdit) {
        const prior = pendingSheets.get(id);
        // A typed draft omits the legacy sheet.role. Its absence never
        // implies the default NPC role on an existing PC.
        const role = patch.role;
        pendingSheets.set(id, {
          base: prior ? prior.base : current.sheet,
          next: patch.sheet as Sheet5e,
          role:
            isCharacterRole(role) && role !== characterRoleOf(current)
              ? role
              : prior?.role,
        });
      } else if (current.type === "character" && !retrySheet)
        pendingPages.set(id, { ...pendingPages.get(id), ...patch });
      const next: Element = {
        ...current,
        ...patch,
        ...(sheetEdit
          ? { sheet: previewSheetPatch(current.sheet, sheetEdit) }
          : {}),
      };
      // Optimistic update so typing never waits on disk. While a conflict is
      // open the edit stays in memory only, so "keep mine" still has it.
      set((st) => ({
        selected: st.selected && st.selected.id === id ? next : st.selected,
        loaded: st.loaded[id] ? { ...st.loaded, [id]: next } : st.loaded,
      }));
      if (get().conflicts[id]) return;
      await writeShown(id, false, !!sheetEdit || retrySheet);
    },

    async advanceEncounter(encounter, action) {
      const { id } = encounter;
      const campaign = get().campaign;
      const stillOpen = () =>
        campaign &&
        get().campaign?.id === campaign.id &&
        get().campaign?.path === campaign.path;
      if (!campaign || !(await flushCampaignSaves()))
        throw new Error("Resolve pending saves before changing the turn.");

      let problem: Error | undefined;
      const changed = new Error(
        "The encounter changed. Check the latest turn before trying again.",
      );
      await queueWrite(id, async () => {
        try {
          if (!stillOpen()) throw changed;
          const pane = shown(id);
          const current = await storage.readElement(id);
          // An unrelated file change can refresh every element summary.
          const latest = get().elements.find((e) => e.id === id);
          if (
            !stillOpen() ||
            !latest ||
            (latest !== encounter && !sameTurn(latest, current)) ||
            !current.version ||
            !sameTurn(encounter, current) ||
            (pane && pane.version !== current.version) ||
            shown(id) !== pane ||
            get().conflicts[id] ||
            failedWrites.has(id) ||
            editing.has(id)
          )
            throw changed;
          const patch = sceneTurn(current, action);
          if (!patch)
            throw new Error(
              "This turn is unavailable. Check the order in Encounters.",
            );
          set((s) => ({ saveStates: { ...s.saveStates, [id]: "saving" } }));
          const saved = await storage.saveElement({
            id,
            name: current.name,
            tags: current.tags,
            body: current.body,
            extra: { ...editorFields(current), ...patch },
            baseVersion: current.version,
          });
          if (
            !stillOpen() ||
            saved.id !== id ||
            saved.type !== "encounter" ||
            saved.status !== patch.status ||
            saved.round !== patch.round ||
            saved.turn !== patch.turn ||
            !saved.version
          )
            throw new Error("Could not verify the saved turn.");
          // Back can remount the encounter while the host is repainting a
          // screen. Keep any edits made there and pause their queued save.
          if (pane) for (const flush of editorFlushes) flush();
          if (shown(id) !== pane || editing.has(id)) {
            set((s) => ({ conflicts: { ...s.conflicts, [id]: true } }));
            throw new Error(
              "Turn saved. Resolve the concurrent edit in Encounters.",
            );
          }
          applySaved(saved, Object.keys(patch));
          if (pane)
            set((s) => ({
              revisions: { ...s.revisions, [id]: (s.revisions[id] ?? 0) + 1 },
            }));
        } catch (error) {
          // Keep the autosave queue usable after a failed shortcut.
          const message = errorMessage(error);
          problem =
            error === changed || isConflictError(message)
              ? changed
              : new Error(message);
        }
      });
      if (problem === changed && stillOpen())
        await get().applyDiskChanges({
          elementIds: [id],
          listChanged: false,
          campaignChanged: false,
        });
      if (problem) throw problem;
    },

    async saveBeatIds(session) {
      const { id } = session;
      const campaignId = get().campaign?.id;
      if (!campaignId || !(await flushCampaignSaves()))
        throw new Error("Resolve pending saves before linking session beats.");
      await queueWrite(id, async () => {
        const current = await storage.readElement(id);
        if (
          get().campaign?.id !== campaignId ||
          current.id !== id ||
          current.type !== "session" ||
          !current.version ||
          (shown(id) && shown(id)?.version !== current.version) ||
          current.updatedAt !== session.updatedAt ||
          get().conflicts[id] ||
          failedWrites.has(id) ||
          editing.has(id)
        ) {
          throw new Error(
            "The session changed. Reopen the latest copy before linking a beat.",
          );
        }
        set((s) => ({ saveStates: { ...s.saveStates, [id]: "saving" } }));
        const saved = await sceneCommand<Element>({
          action: "saveBeatIds",
          campaignId,
          id,
          baseVersion: current.version,
        });
        if (
          get().campaign?.id !== campaignId ||
          saved.id !== id ||
          !saved.version
        )
          throw new Error("Could not verify the saved session.");
        applySaved(saved, ["beats"]);
      });
    },

    async saveFog(id, request) {
      const campaignId = get().campaign?.id;
      if (!campaignId || !(await flushCampaignSaves()))
        throw new Error("Resolve unsaved changes before updating fog.");
      let result: { element: Element; updated: number } | undefined;
      let message = "The map changed. Reopen the latest version.";
      await queueWrite(id, async () => {
        const current = shown(id);
        if (
          get().campaign?.id !== campaignId ||
          current?.type !== "map" ||
          !current.version ||
          get().conflicts[id] ||
          failedWrites.has(id) ||
          ("baseVersion" in request &&
            request.baseVersion &&
            request.baseVersion !== current.version)
        )
          return;
        set((s) => ({ saveStates: { ...s.saveStates, [id]: "saving" } }));
        try {
          const saved = await sceneCommand<{
            element: Element;
            updated: number;
          }>({
            action: "fog",
            campaignId,
            id,
            ...request,
            baseVersion: current.version,
          });
          if (
            get().campaign?.id !== campaignId ||
            saved.element.id !== id ||
            !saved.element.version
          )
            return;
          applySaved(saved.element, [
            "fog",
            "shared",
            "audience",
            "image",
            "width",
            "height",
          ]);
          result = saved;
        } catch (error) {
          message = errorMessage(error);
        }
      });
      if (!result) throw new Error(message);
      return result;
    },

    async saveSelected(patch) {
      const id = get().selectedId;
      if (id) await get().saveElement(id, patch);
    },

    async deleteElement(id) {
      set({ error: null });
      try {
        // Trash contains the file on disk. Keep failed and conflicted drafts
        // open until the GM can save them or explicitly resolve a conflict.
        if (shown(id)) await flushOpenEditors();
        if (
          failedWrites.has(id) ||
          get().conflicts[id] ||
          get().saveStates[id] === "failed"
        ) {
          set({
            error:
              "Save this element or resolve its conflict before deleting it.",
          });
          return false;
        }
        await storage.deleteElement(id);
        failedWrites.delete(id);
        await get().refreshElements();
        await get().refreshTrash();
        set((s) => {
          const loaded = { ...s.loaded };
          delete loaded[id];
          const saveStates = { ...s.saveStates };
          const conflicts = { ...s.conflicts };
          delete saveStates[id];
          delete conflicts[id];
          return {
            saveStates,
            conflicts,
            selectedId: s.selectedId === id ? null : s.selectedId,
            selected: s.selectedId === id ? null : s.selected,
            paneIds: s.paneIds.filter((p) => p !== id),
            loaded,
          };
        });
        persistLayout();
        return true;
      } catch (err) {
        set({ error: errorMessage(err) });
        return false;
      }
    },

    async refreshTrash() {
      try {
        const trash = await storage.listTrash();
        set({ trash });
      } catch (err) {
        set({ error: errorMessage(err) });
      }
    },

    async restoreElement(id) {
      set({ error: null });
      try {
        const element = await storage.restoreElement(id);
        await get().refreshElements();
        await get().refreshTrash();
        if (!(await flushOpenEditors())) return;
        set({ selectedId: element.id, selected: element });
        persistLayout();
      } catch (err) {
        set({ error: errorMessage(err) });
      }
    },

    async purgeElement(id) {
      set({ error: null });
      try {
        await storage.purgeElement(id);
        await get().refreshTrash();
      } catch (err) {
        set({ error: errorMessage(err) });
      }
    },

    async changeElementKind(id, kind) {
      set({ error: null });
      // Queued behind any save in flight for this element, so the move
      // starts from the version that save wrote and the next save starts
      // from the version the move wrote.
      await queueWrite(id, async () => {
        try {
          if (get().conflicts[id] || failedWrites.has(id)) return;
          const current = shown(id);
          if (!current) return;
          if (!current.version)
            throw new Error("Reload the page before changing its kind.");
          const changed = await storage.changeElementKind(
            id,
            kind,
            current.version,
          );
          const patch = {
            type: changed.type,
            ...("fog" in changed
              ? { fog: changed.fog, shared: changed.shared }
              : {}),
            path: changed.path,
            updatedAt: changed.updatedAt,
            version: changed.version,
          };
          set((s) => ({
            selected:
              s.selected && s.selected.id === id
                ? { ...s.selected, ...patch }
                : s.selected,
            loaded: s.loaded[id]
              ? { ...s.loaded, [id]: { ...s.loaded[id]!, ...patch } }
              : s.loaded,
          }));
          await get().refreshElements();
        } catch (err) {
          const error = errorMessage(err);
          if (isConflictError(error)) {
            set((s) => ({ conflicts: { ...s.conflicts, [id]: true } }));
          } else set({ error });
        }
      });
    },

    async reloadElement(id, background = false) {
      const before = shown(id);
      // A reconnect snapshot and a subsequent delta can both start reads
      // against the same old page. Only the newest request may update it.
      const request = Symbol();
      if (background) backgroundReads.set(id, request);
      try {
        const element = await storage.readElement(id);
        if (background) {
          if (backgroundReads.get(id) !== request) return;
          if (element.version && before?.version === element.version) return;
          // A slow read can race a keystroke, a save or another refresh.
          // Flush local panel drafts against their original version before
          // remounting the editor, so a real conflict can be resolved.
          if (before !== shown(id) || busyWith(id)) return;
          for (const flush of editorFlushes) flush();
          if (
            before !== shown(id) ||
            busyWith(id) ||
            get().conflicts[id] ||
            get().saveStates[id]
          )
            return;
        }
        set((s) => {
          const shownInMain = s.selectedId === id;
          const shownInPane = s.paneIds.includes(id);
          if (!shownInMain && !shownInPane) return {};
          return {
            selected: shownInMain ? element : s.selected,
            loaded: shownInPane ? { ...s.loaded, [id]: element } : s.loaded,
            revisions: { ...s.revisions, [id]: (s.revisions[id] ?? 0) + 1 },
          };
        });
      } catch (err) {
        if (!background || backgroundReads.get(id) === request)
          set({ error: errorMessage(err) });
      } finally {
        if (backgroundReads.get(id) === request) backgroundReads.delete(id);
      }
    },

    setEditing(id, on) {
      if (on) editing.add(id);
      else editing.delete(id);
    },

    async applyDiskChanges(changes) {
      if (!get().campaign) return;
      if (changes.campaignChanged) await get().reloadCampaignMeta();
      if (changes.listChanged || changes.elementIds.length > 0) {
        // Names, tags and links in the list may have changed too.
        await get().refreshElements();
      }
      // A deletion or a restore elsewhere moves a file in or out of .trash/.
      if (changes.listChanged) await get().refreshTrash();
      const { selectedId, paneIds } = get();
      // A new socket or an expired change log sends DiskChanges::everything()
      // with no per-page IDs. Revalidate the main page and every side pane.
      const full = changes.listChanged && changes.campaignChanged;
      const ids = full ? [selectedId, ...paneIds] : changes.elementIds;
      for (const id of ids) {
        if (!id) continue;
        if (id !== selectedId && !paneIds.includes(id)) continue;
        // Our own save, echoed back by the host we work from: already shown.
        const version = changes.versions?.[id];
        if (!full && version !== undefined && shown(id)?.version === version)
          continue;
        // Untouched here: show the new version. Being edited here: the next
        // save meets the version check and raises the conflict instead.
        if (!busyWith(id) && !get().conflicts[id] && !get().saveStates[id])
          await get().reloadElement(id, true);
      }
    },

    async resolveConflict(id, keep) {
      if (shown(id)?.type === "character") {
        try {
          // Keep autosaves paused until every editor has handed over its
          // latest changes, including typing during the fresh read.
          const latest = await storage.readElement(id);
          if (!get().conflicts[id]) return;
          if (
            latest.id !== id ||
            latest.type !== "character" ||
            !latest.version
          )
            throw new Error(
              "Reload the character before resolving this conflict.",
            );
          for (const flush of editorFlushes) flush();
          const pending = pendingSheets.get(id);
          let page = latest;
          if (keep === "mine") {
            page = { ...latest, ...pendingPages.get(id) };
            if (pending) {
              page.sheet = rebaseSheet(
                pending.base,
                pending.next,
                latest.sheet,
              );
              if (pending.role && !pendingPages.get(id)?.role)
                page.role = pending.role;
              pendingSheets.set(id, {
                ...pending,
                base: latest.sheet,
                next: readSheet5e(page.sheet)!,
              });
            }
          } else {
            pendingSheets.delete(id);
            pendingPages.delete(id);
            failedWrites.delete(id);
          }
          // Remount both the Markdown editor and the sheet from the same
          // rebased page. Later edits must start with its data and version.
          set((s) => {
            const conflicts = { ...s.conflicts };
            const saveStates = { ...s.saveStates };
            delete conflicts[id];
            delete saveStates[id];
            return {
              conflicts,
              saveStates,
              selected: s.selectedId === id ? page : s.selected,
              loaded: s.loaded[id] ? { ...s.loaded, [id]: page } : s.loaded,
              revisions: { ...s.revisions, [id]: (s.revisions[id] ?? 0) + 1 },
            };
          });
          if (keep === "mine")
            await writeShown(id, false, !pendingPages.has(id));
          await get().refreshElements();
        } catch (err) {
          set({ error: errorMessage(err) });
        }
        return;
      }
      set((s) => {
        const conflicts = { ...s.conflicts };
        delete conflicts[id];
        return { conflicts };
      });
      if (keep === "theirs") {
        pendingSheets.delete(id);
        pendingPages.delete(id);
        await get().reloadElement(id);
        failedWrites.delete(id);
      } else {
        await writeShown(id, true);
        await get().refreshElements();
      }
    },

    retainSetting(campaignId, draft) {
      if (get().campaign?.id !== campaignId) return;
      set((s) => ({ unsavedSettings: [...s.unsavedSettings, draft] }));
    },

    async resolveSetting(draft, action) {
      if (!get().unsavedSettings.includes(draft)) return;
      if (action === "retry" && !(await draft.retry())) return;
      set((s) => ({
        unsavedSettings: s.unsavedSettings.filter((item) => item !== draft),
      }));
    },

    updateCampaignSettings(patch, base = get().campaign) {
      const current = get().campaign;
      if (!base || current?.id !== base.id) return Promise.resolve(false);
      const extra: Record<string, unknown> = {};
      const expected: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(patch)) {
        if (RESERVED_CAMPAIGN_KEYS.has(k)) continue;
        extra[k] = v ?? null;
        expected[k] = base[k] ?? null;
      }
      // An immediate second edit must be based on the first edit. Never
      // replace newer local changes with an earlier write's response.
      const optimistic = { ...current, ...extra };
      // Overlapping edits share the last successful snapshot for rollback,
      // even if the host goes offline and cannot answer a metadata reload.
      const batch = settingsBatches.get(current) ?? { saved: current };
      settingsBatches.set(optimistic, batch);
      set({ campaign: optimistic });
      const save = async () => {
        if (get().campaign?.id !== base.id) return false;
        try {
          const campaign = await storage.updateCampaign({
            campaignId: base.id,
            extra,
            expected,
          });
          batch.saved = campaign;
          if (get().campaign === optimistic) set({ campaign });
          else if (get().campaign?.id === base.id && settingsWrites === result)
            await get().reloadCampaignMeta();
          return true;
        } catch (err) {
          if (get().campaign?.id === base.id) {
            if (get().campaign === optimistic) set({ campaign: batch.saved });
            set({ error: errorMessage(err) });
            if (settingsWrites === result) await get().reloadCampaignMeta();
          }
          return false;
        }
      };
      const result: Promise<boolean> = settingsWrites.then(save);
      settingsWrites = result;
      pendingSettings.add(result);
      void result.finally(() => pendingSettings.delete(result));
      return result;
    },

    clearError() {
      set({ error: null });
    },

    setError(message) {
      set({ error: message });
    },
  };
});
