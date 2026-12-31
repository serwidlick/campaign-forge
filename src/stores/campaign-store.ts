import { create } from "zustand";
import { editSheet, previewSheetPatch } from "@/features/templates/sheet-save";
import { readSheet5e, type Sheet5e } from "@/features/templates/dnd5e-model";
import {
  sameTurn,
  sceneTurn,
  type TurnAction,
} from "@/features/encounters/scene-turn";
import type { FogWrite } from "@/features/map/fog-model";
import {
  beatKey,
  findBeat,
  hasBeatId,
  isCarried,
  storedBeats,
  withCopy,
} from "@/features/sessions/carry-beat";
import {
  questStatusLabel,
  sameStatus,
  type QuestStatus,
} from "@/features/quests/quest-model";
import {
  newBeatId,
  readSession,
  type Beat,
} from "@/features/sessions/session-model";
import { newestEntry } from "@/features/journal/journal-model";
import { readSolo } from "@/features/solo/solo-setting";

import { rulesOf, type RulesId } from "@/features/templates/rulesets";
import { templateFor } from "@/features/templates/templates";
import { releaseCampaignAssets } from "@/lib/asset-cache";
import { createDraftSave, type DraftFlush } from "@/lib/draft-save";
import { forgetCampaign, rememberCampaign } from "@/lib/recent";
import { mergeRelations } from "@/features/bible/relation-model";
import { captures, errorMessage, storage, sceneCommand } from "@/lib/tauri";
import {
  RESERVED_CAMPAIGN_KEYS,
  RESERVED_ELEMENT_KEYS,
  characterRoleOf,
  isCharacterRole,
  extraOf,
  isConflictError,
  type CampaignMeta,
  type CaptureReaders,
  type CaptureRef,
  type DiskChanges,
  type Element,
  type ElementSummary,
  type SkippedFile,
  type TrashedElement,
  type SecretOp,
} from "@/lib/types";

/** Any subset of an element's fields, including kind-specific ones. */
export type ElementPatch = Partial<Element>;

/** Side columns beyond the main editor. */
const MAX_PANES = 3;

interface Layout {
  selectedId: string | null;
  paneIds: string[];
}

/** A page to write in one go, without opening it. */
export interface KeepPage {
  kind: string;
  name: string;
  body: string;
  extra?: Record<string, unknown>;
}

/** What a failed `keepElement` already did, so a retry finishes that page
 *  instead of writing a second one. */
export interface KeepAttempt {
  /** Every page there was before the first try. */
  known: string[];
  /** The name the page was created with. */
  name: string;
  created?: Element;
  /** The last text sent, which may have arrived although the reply did not. */
  sent?: { name: string; body: string };
  /** Somebody else changed the page, so it is no longer ours to fill in. */
  changed?: boolean;
}

export type KeepResult =
  { element: Element } | { error: string; attempt?: KeepAttempt };

type NavigationResult = "main" | "pane" | "cancelled" | "failed";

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
  /** Successful explicit opens, including a page just created and one already
   *  selected behind another view. */
  mainVisit: number;
  /** A view that pages are read against holds the main column: opening beside
   *  always uses a side column, even when no page is selected behind it. */
  mainHeld: boolean;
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
  failedNavigation: { id: string; pane: boolean; message: string } | null;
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
  /** Files the campaign could not read and left out, for the GM's notice. */
  skippedFiles: SkippedFile[];
  /** The list the GM closed the notice on. A different list shows it again. */
  skippedDismissed: string;
  dismissSkippedFiles: () => void;
  /** A different panel was explicitly chosen while a page was opening. */
  cancelNavigation: () => void;
  /** Hold the main column for the caller's view; returns the release. */
  holdMain: () => () => void;
  /** Show an element in the main column. */
  select: (id: string | null) => Promise<NavigationResult>;
  /** Open in a side column (`pane: true`) or the main column. */
  navigate: (
    id: string,
    opts?: { pane?: boolean },
  ) => Promise<NavigationResult>;
  openInPane: (id: string) => Promise<NavigationResult>;
  closePane: (id: string) => Promise<void>;
  /** Swap a side column with the main column. */
  promotePane: (id: string) => Promise<void>;

  createElement: (
    kind: string,
    name: string,
    extra?: Record<string, unknown>,
    /** False to stay on the current page instead of opening the new one. */
    open?: boolean,
  ) => Promise<Element | null>;
  /** Add captured lines to a page's private "Captured" section. Resolves to
   *  the players who would read them when the GM must agree first, and to
   *  null once they are on the page. */
  addCaptured: (
    id: string,
    lines: CaptureRef[],
    confirmed?: CaptureReaders,
  ) => Promise<CaptureReaders | null>;
  /** Write a complete page and leave the selection, panes and drafts alone.
   *  After a failure, pass the returned attempt back to finish the page. */
  keepElement: (page: KeepPage, attempt?: KeepAttempt) => Promise<KeepResult>;
  /** Change the text of any page, open or not, on top of whatever has been
   *  typed there. Rejects with the reason when it could not be saved. */
  changeBody: (id: string, change: (body: string) => string) => Promise<void>;
  /** Save a patch to any open element (main or side column). */
  saveElement: (id: string, patch: ElementPatch) => Promise<void>;
  /** Protected-map writes share the exact autosave queue, without an optimistic publication. */
  saveFog: (
    id: string,
    request: FogWrite,
  ) => Promise<{ element: Element; updated: number }>;
  /** One change to a secret's private record, open or not. Throws when it
   *  was refused, or when it is not known whether it was saved. */
  editSecret: (id: string, op: SecretOp) => Promise<void>;
  /** Add a player who has no device yet. The caller's id makes it repeatable. */
  addPlayer: (id: string, name: string) => Promise<void>;
  /** Assign absent IDs only after an explicit request in the playlist editor. */
  saveBeatIds: (session: ElementSummary) => Promise<void>;
  /** Copy an unfinished beat of `from`, as the GM saw it, to the end of a
   *  planned session. Neither page has to be open. Resolves "already" when the
   *  copy is there, so repeating a call never adds a second one; rejects with
   *  the reason when nothing could be confirmed. */
  carryBeat: (
    from: ElementSummary,
    beat: Beat,
    to: string,
  ) => Promise<"added" | "already">;
  /** Set or clear (null) a quest's status, open or not. `quest` is the page
   *  as the GM saw it: a status someone else has set since is not replaced.
   *  Rejects with the reason when the new one could not be confirmed. */
  setQuestStatus: (
    quest: ElementSummary,
    status: QuestStatus | null,
  ) => Promise<void>;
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
  /**
   * Run a write to a page's file that does not come from its editor: the
   * assistant's, or an import's. What the GM typed is saved first, the write
   * takes its turn in the page's queue, and an open copy then shows the
   * result. Text typed meanwhile is kept, and its save raises the conflict.
   * Read the page inside `write`, never before.
   */
  writeOutsideEditor: <T>(id: string, write: () => Promise<T>) => Promise<T>;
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

// Nor one with an unsaved form. The form's save then meets the version check.
const formDrafts = new Map<symbol, string>();
export function holdPageForm(id: string) {
  const form = Symbol();
  formDrafts.set(form, id);
  return () => {
    formDrafts.delete(form);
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

/** Hand typed text to the store in one step. Some fields only do so on blur,
 *  which a button press does not cause on every platform. */
function handOverTyping() {
  if (typeof document !== "undefined") {
    const field = document.activeElement;
    if (
      field instanceof HTMLInputElement ||
      field instanceof HTMLTextAreaElement
    )
      field.blur();
  }
  for (const flush of editorFlushes) flush();
}

/** What an editor did with a block: `unclear` means it could not tell which
 *  part of the page players can read. */
export type InsertOutcome = "inserted" | "unclear" | "failed";
type BlockInsert = (markdown: string) => InsertOutcome;

const blockInserts = new Map<string, BlockInsert>();

/** An open editor offers to put a block into its own draft. */
export function registerBlockInsert(id: string, insert: BlockInsert) {
  blockInserts.set(id, insert);
  return () => {
    if (blockInserts.get(id) === insert) blockInserts.delete(id);
  };
}

/** Add a block to the page in the main column, through its editor. */
export function insertBlock(
  id: string,
  markdown: string,
): InsertOutcome | "closed" | "conflict" | "loading" {
  const { selectedId, conflicts } = useCampaignStore.getState();
  if (selectedId !== id) return "closed";
  if (conflicts[id]) return "conflict";
  return blockInserts.get(id)?.(markdown) ?? "loading";
}

/** Waits for the page's queued writes. False when its latest edit did not
 *  reach the disk: the write failed or another version is in the way. */
export async function savedToDisk(id: string): Promise<boolean> {
  for (let write; (write = saveChains.get(id));) await write;
  return !failedWrites.has(id) && !useCampaignStore.getState().conflicts[id];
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

/** The writer adds a blank line after frontmatter and a final newline. */
function sameText(
  saved: Pick<Element, "name" | "body">,
  sent: { name: string; body: string } | undefined,
): boolean {
  const content = (body: string) => body.replace(/^[\r\n]+|[\r\n]+$/g, "");
  return (
    !!sent &&
    saved.name === sent.name.trim() &&
    content(saved.body) === content(sent.body)
  );
}

/** Whether a panel holds changes to the page that the store has not seen. */
function drafting(id: string): boolean {
  return (
    editing.has(id) ||
    fogDrafts.has(id) ||
    [...formDrafts.values()].includes(id)
  );
}

function busyWith(id: string): boolean {
  return drafting(id) || saveChains.has(id);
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

/** Whether nothing but the status differs between two reads of a page. */
function sameApartFromStatus(a: Element, b: Element): boolean {
  const text = (page: Element) => {
    const fields: Record<string, unknown> = editorFields(page);
    delete fields.status;
    const sorted = Object.keys(fields)
      .sort()
      .map((key) => [key, fields[key]]);
    // Writing a page can change the line end of its text.
    return JSON.stringify([page.name, page.tags, page.body.trimEnd(), sorted]);
  };
  return text(a) === text(b);
}

function bothChanged(path: string[]) {
  return new Error(
    "Both copies changed " +
      path.join(".") +
      ". Check your draft and reload the saved sheet before editing " +
      (path[0] === "currency" ? "it." : "these rows."),
  );
}

// A sheet list patch replaces membership but includes only the changed cells
// of each existing row. Replay cell edits on the host's latest order by ID.
// Never interpret an absent row as an insertion, or replay stale indexes.
function rebaseSheet(base: unknown, next: Sheet5e, latest: unknown) {
  const patch = editSheet(base, next);
  for (const change of patch.changes) {
    // Coins the party stash paid out since would be lost, not overwritten.
    if (change.path[0] === "currency" && change.path[1] && "value" in change) {
      const coin = (sheet: unknown) =>
        (sheet as { currency?: Record<string, unknown> } | null)?.currency?.[
          change.path[1]!
        ] ?? 0;
      if (coin(latest) !== coin(base) && coin(latest) !== change.value)
        throw bothChanged(change.path);
    }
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
    const conflict = bothChanged(change.path);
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
    // An amount is a count like the coins: never replay one over another.
    const amount = (row: object | undefined) =>
      (row as { qty?: unknown } | undefined)?.qty ?? 1;
    for (const row of change.path[0] === "inventory" ? after : []) {
      const edited = edits.get(row.id);
      const was = before.find(({ id }) => id === row.id);
      if (
        edited &&
        Object.hasOwn(edited, "qty") &&
        amount(row) !== amount(was) &&
        amount(row) !== amount(edited)
      )
        throw conflict;
    }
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
  let session = 0;
  type PageRead = "reading" | "changed" | "deleted";
  let pageReads = new Map<string, PageRead>();
  const layoutReads = new Map<string, PageRead>();
  let mainChoice = 0;
  let layoutChanges = 0;
  const persistLayout = () => {
    layoutChanges++;
    const { campaign, selectedId, paneIds } = get();
    writeLayout(campaign, { selectedId, paneIds });
  };
  const persistSelection = () => {
    mainChoice++;
    persistLayout();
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
  // Ids of beats sent to another session without an answer. The copy may have
  // arrived, and may have been renamed since.
  const sentBeats = new Map<string, string>();
  // The status this window last sent for a quest. Its answer may be lost, or
  // not on the page yet when the GM picks the next one.
  const sentStatus = new Map<string, QuestStatus | null>();
  // Only fields actually edited here may override a refreshed character.
  const pendingPages = new Map<string, ElementPatch>();
  // Relation edits not yet on disk, with the list they started from. "Keep
  // mine" replays them on the latest list, so neither GM's rows are lost.
  const pendingRelations = new Map<string, { base: unknown; next: unknown }>();
  const mergedRelations = (id: string, latest: Element) => {
    const edit = pendingRelations.get(id);
    if (!edit) return latest.relations;
    const next = mergeRelations(edit.base, edit.next, latest.relations);
    pendingRelations.set(id, { base: latest.relations, next });
    return next;
  };
  /** Only "keep mine" may replace a version this editor never showed. */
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
        if (force) {
          // This copy replaces the file, except for relations: each belongs
          // to two pages, and the other version may have added one. A change
          // after this read is a new conflict.
          const latest = await storage.readElement(id);
          const relations = mergedRelations(id, latest);
          const rebase = (page: Element): Element => ({
            ...page,
            relations,
            version: latest.version,
          });
          set((s) => ({
            selected: s.selected?.id === id ? rebase(s.selected) : s.selected,
            loaded: s.loaded[id]
              ? { ...s.loaded, [id]: rebase(s.loaded[id]) }
              : s.loaded,
          }));
        }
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
          baseVersion: page.version,
        });
        const queued = pendingPages.get(id);
        if (queued && sent) {
          for (const key of Object.keys(sent))
            if (queued[key] === sent[key]) delete queued[key];
          if (!Object.keys(queued).length) pendingPages.delete(id);
        }
        const related = pendingRelations.get(id);
        if (related?.next === page.relations) pendingRelations.delete(id);
        else if (related) related.base = page.relations;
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

  // Claim the request before waiting for drafts. An earlier read (or its
  // error) must never replace a later choice, even when both target one ID.
  const beginNavigation = (id?: string | null) => {
    const request = new Map<string, PageRead>();
    if (id) request.set(id, "reading");
    pageReads = request;
    const activeSession = session;
    const { campaign, failedNavigation, error } = get();
    if (failedNavigation)
      set({
        failedNavigation: null,
        error: error === failedNavigation.message ? null : error,
      });
    return () =>
      request === pageReads &&
      (!id || request.get(id) !== "deleted") &&
      activeSession === session &&
      campaign?.id === get().campaign?.id &&
      campaign?.path === get().campaign?.path;
  };

  const readPage = async (id: string) => {
    const page = await storage.readElement(id);
    if (page.id !== id)
      throw new Error("The requested page changed. Try again.");
    return page;
  };

  const failedRead = (id: string, pane: boolean, err: unknown) => {
    const message = errorMessage(err);
    set({ error: message, failedNavigation: { id, pane, message } });
  };

  /** Read before replacing any editor. A slow read can span another edit,
   * so drain again while all the original pages are still mounted. */
  const openPage = async (
    id: string | null,
    beside: boolean,
  ): Promise<NavigationResult> => {
    const current = beginNavigation(id);
    const held = get().mainHeld;
    if (!(await flushOpenEditors()) || !current()) return "cancelled";
    if (!id) {
      set({ selectedId: null, selected: null });
      persistSelection();
      return "main";
    }
    const { selectedId, paneIds, loaded } = get();
    if (beside && selectedId === id && !held) {
      set((s) => ({ mainVisit: s.mainVisit + 1 }));
      return "main";
    }
    if (beside && paneIds.includes(id) && loaded[id]) return "pane";
    const before = shown(id);
    let page: Element;
    // A watcher event for an unopened target has no mounted editor to
    // refresh. Repeat the read if it changed before we could display it.
    for (;;) {
      pageReads.set(id, "reading");
      try {
        page = await readPage(id);
      } catch (err) {
        if (!current()) return "cancelled";
        if (pageReads.get(id) === "changed") continue;
        failedRead(id, beside && (held || !!get().selectedId), err);
        return "failed";
      }
      if (!current() || !(await flushOpenEditors()) || !current())
        return "cancelled";
      if (pageReads.get(id) !== "changed") break;
    }
    const pane = beside && (held || !!get().selectedId);
    const latest = shown(id);
    if (latest && latest !== before) page = latest;
    const currentPanes = get().paneIds;
    const others = currentPanes.filter((p) => p !== id);
    const next = pane ? [...others, id].slice(-MAX_PANES) : others;
    const pages = { ...get().loaded };
    for (const old of currentPanes) if (!next.includes(old)) delete pages[old];
    if (pane) pages[id] = page;
    set({
      ...(pane
        ? // The page waiting behind a held view moves; it never shows twice.
          get().selectedId === id
          ? { selectedId: null, selected: null }
          : {}
        : { selectedId: id, selected: page, mainVisit: get().mainVisit + 1 }),
      paneIds: next,
      loaded: pages,
    });
    if (pane) persistLayout();
    else persistSelection();
    return pane ? "pane" : "main";
  };

  /** Restore only readable columns. A manual choice during startup wins. */
  const restoreLayout = async (campaign: CampaignMeta) => {
    const current = beginNavigation();
    const opening = session;
    const initialChoice = mainChoice;
    const initialLayout = layoutChanges;
    const layout = readLayout(campaign);
    // Read now: the workspace clears `landing` as soon as it appears.
    const onJournal = readSolo(campaign).enabled && !get().landing;
    await Promise.all([get().refreshElements(), get().refreshTrash()]);
    if (opening !== session) return;
    const ids = new Set(get().elements.map((e) => e.id));
    const main = onJournal
      ? (newestEntry(get().elements)?.id ?? null)
      : layout.selectedId;
    const sides = [...new Set(layout.paneIds)]
      .filter((id) => id !== main && ids.has(id))
      .slice(0, MAX_PANES);
    const targets = main && ids.has(main) ? [main, ...sides] : sides;
    const results = new Map<string, PromiseSettledResult<Element>>();
    let pending = targets;
    while (pending.length) {
      for (const id of pending) layoutReads.set(id, "reading");
      const batch = await Promise.allSettled(pending.map(readPage));
      if (opening !== session) return;
      batch.forEach((result, index) => results.set(pending[index]!, result));
      pending = targets.filter((id) => layoutReads.get(id) === "changed");
    }
    const loaded: Record<string, Element> = {};
    let selected: Element | null = null;
    for (const [id, result] of results) {
      if (layoutReads.get(id) === "deleted") continue;
      if (result.status === "rejected") {
        if (current()) failedRead(id, id !== main, result.reason);
      } else if (id === main) selected = result.value;
      else loaded[id] = result.value;
    }
    layoutReads.clear();
    const active = get();
    // A new choice supersedes the old main page. So does opening that page
    // in a side column, beside a view that holds the main one.
    if (initialChoice !== mainChoice) selected = active.selected;
    else if (selected && active.paneIds.includes(selected.id)) selected = null;
    // Unrelated saved columns can still finish loading. Keep the user's newer
    // panes first in priority, including any edits made while restoration was
    // pending.
    const restored = sides.filter(
      (id) =>
        Object.hasOwn(loaded, id) &&
        id !== selected?.id &&
        !active.paneIds.includes(id),
    );
    const paneIds = [...restored, ...active.paneIds].slice(-MAX_PANES);
    const pages: Record<string, Element> = {};
    for (const id of paneIds) pages[id] = active.loaded[id] ?? loaded[id]!;
    set({
      selected,
      selectedId: selected?.id ?? null,
      paneIds,
      loaded: pages,
    });
    // An untouched layout stays as saved, unreadable columns included.
    if (initialLayout !== layoutChanges) persistLayout();
  };

  // A local workspace and a remote GM session both resolve assets through
  // storage.readAsset. Never carry a URL or a pending edit across that boundary.
  const switchCampaign = (campaign: CampaignMeta | null) => {
    releaseCampaignAssets();
    failedWrites.clear();
    pendingSheets.clear();
    pendingPages.clear();
    pendingRelations.clear();
    sentBeats.clear();
    sentStatus.clear();
    backgroundReads.clear();
    layoutReads.clear();
    const { error, failedNavigation } = get();
    set({
      campaign,
      error: error === failedNavigation?.message ? null : error,
      failedNavigation: null,
      backupNotice: null,
      elements: [],
      skippedFiles: [],
      skippedDismissed: "",
      trash: [],
      selectedId: null,
      selected: null,
      paneIds: [],
      loaded: {},
      revisions: {},
      conflicts: {},
      saveStates: {},
      unsavedSettings: [],
    });
  };

  return {
    campaign: null,
    elements: [],
    skippedFiles: [],
    skippedDismissed: "",
    trash: [],
    selectedId: null,
    selected: null,
    mainVisit: 0,
    mainHeld: false,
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
    failedNavigation: null,
    landing: null,

    async restore() {
      if (get().busy) return;
      const opening = ++session;
      try {
        const campaign = await storage.getCampaign();
        if (!campaign || opening !== session) return;
        switchCampaign(campaign);
        await restoreLayout(campaign);
      } catch (err) {
        if (opening === session) set({ error: errorMessage(err) });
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
      if (get().busy) return false;
      const opening = ++session;
      set({ busy: true, error: null });
      try {
        const campaign = await storage.openCampaign(path);
        if (replacing && replacing !== campaign.path) {
          await forgetCampaign(replacing);
        }
        await rememberCampaign({ path: campaign.path, name: campaign.name });
        if (opening !== session) return false;
        switchCampaign(campaign);
        await restoreLayout(campaign);
        return opening === session;
      } catch (err) {
        if (opening === session) set({ error: errorMessage(err) });
        return false;
      } finally {
        if (opening === session) set({ busy: false });
      }
    },

    setLanding(landing) {
      set({ landing });
    },

    async createCampaign(path, name, system, rules) {
      if (get().busy) return;
      const opening = ++session;
      set({ busy: true, error: null });
      try {
        const campaign = await storage.createCampaign(path, name, system);
        await rememberCampaign({ path: campaign.path, name: campaign.name });
        if (opening !== session) return;
        switchCampaign(campaign);
        if (rules) await get().updateCampaignSettings({ rules });
      } catch (err) {
        if (opening === session) set({ error: errorMessage(err) });
      } finally {
        if (opening === session) set({ busy: false });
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
      session++;
      switchCampaign(null);
      set({ busy: false });
    },

    async refreshElements() {
      const activeSession = session;
      try {
        const elements = await storage.listElements();
        if (activeSession === session) set({ elements });
      } catch (err) {
        if (activeSession === session) set({ error: errorMessage(err) });
        return;
      }
      // The notice is an extra. An older host that cannot list these files
      // must not turn a good refresh into an error.
      try {
        const skippedFiles = await storage.listSkippedFiles();
        if (activeSession === session) set({ skippedFiles });
      } catch {
        if (activeSession === session) set({ skippedFiles: [] });
      }
    },

    dismissSkippedFiles() {
      set({ skippedDismissed: JSON.stringify(get().skippedFiles) });
    },

    cancelNavigation() {
      beginNavigation();
    },
    holdMain() {
      set({ mainHeld: true });
      return () => set({ mainHeld: false });
    },
    select: (id) => openPage(id, false),
    navigate: (id, opts) => openPage(id, opts?.pane ?? false),
    openInPane: (id) => openPage(id, true),

    async closePane(id) {
      const activeSession = session;
      if (!(await flushOpenEditors()) || activeSession !== session) return;
      if (!get().paneIds.includes(id)) return;
      if (pageReads.has(id)) pageReads.set(id, "deleted");
      if (layoutReads.has(id)) layoutReads.set(id, "deleted");
      set((s) => {
        const loaded = { ...s.loaded };
        delete loaded[id];
        return { paneIds: s.paneIds.filter((p) => p !== id), loaded };
      });
      persistLayout();
    },

    async promotePane(id) {
      const current = beginNavigation();
      if (!(await flushOpenEditors()) || !current()) return;
      const { selectedId, paneIds, loaded, selected } = get();
      if (!paneIds.includes(id)) return;
      const promoted = loaded[id];
      if (!promoted) return;
      // Swap: the old main element takes the column the promoted one had.
      const nextPanes = paneIds
        .map((p) => (p === id ? selectedId : p))
        .filter((p): p is string => Boolean(p));
      const nextLoaded = { ...loaded };
      delete nextLoaded[id];
      if (selectedId && selected) nextLoaded[selectedId] = selected;
      set({
        selectedId: id,
        selected: promoted,
        mainVisit: get().mainVisit + 1,
        paneIds: nextPanes,
        loaded: nextLoaded,
      });
      persistSelection();
    },

    async createElement(kind, name, extra, open = true) {
      const current = beginNavigation();
      if (!(await flushOpenEditors()) || !current()) return null;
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
        if (open && current() && (await flushOpenEditors()) && current()) {
          set((s) => ({
            selectedId: element.id,
            selected: element,
            mainVisit: s.mainVisit + 1,
          }));
          persistSelection();
        }
        return element;
      } catch (err) {
        set({ error: errorMessage(err) });
        return null;
      }
    },

    async keepElement(page, earlier) {
      const activeSession = session;
      const closed = { error: "The campaign was closed." };
      if (!get().campaign) return closed;
      const { kind, name, body, extra } = page;
      const attempt: KeepAttempt = earlier
        ? { ...earlier }
        : { known: get().elements.map((e) => e.id), name };
      const fail = (err: unknown) =>
        activeSession === session
          ? { error: errorMessage(err), attempt }
          : closed;

      if (!attempt.created) {
        try {
          // The page may exist although the reply to creating it was lost.
          if (earlier) {
            const news = (await storage.listElements()).filter(
              (e) =>
                e.type === kind &&
                e.name === attempt.name &&
                !attempt.known.includes(e.id),
            );
            for (const { id } of news) {
              const found = await storage.readElement(id);
              if (/^(?:# .*)?$/.test(found.body.trim())) {
                attempt.created = found;
                break;
              }
            }
          }
          if (activeSession !== session) return closed;
          if (!attempt.created) {
            attempt.name = name;
            attempt.created = await storage.createElement(kind, name, extra);
          }
        } catch (err) {
          return fail(err);
        }
      }

      const { id } = attempt.created;
      let saved: Element | undefined;
      let problem: unknown;
      await queueWrite(id, async () => {
        // A second pass is only for our own earlier text, saved unnoticed.
        for (let pass = 0; pass < 2 && !saved; pass++) {
          if (activeSession !== session) return;
          const base = attempt.created!;
          const before = attempt.sent;
          attempt.sent = { name, body };
          try {
            saved = await storage.saveElement({
              id,
              name,
              tags: base.tags,
              body,
              extra: extraOf(base),
              baseVersion: base.version,
            });
            return;
          } catch (err) {
            problem = err;
          }
          try {
            if (!isConflictError(errorMessage(problem))) {
              const list = await storage.listElements();
              if (list.some((e) => e.id === id)) return;
              problem =
                "The page was deleted. Keep it again to make a new one.";
              delete attempt.created;
              delete attempt.sent;
              attempt.known = list.map((e) => e.id);
              return;
            }
            const latest = await storage.readElement(id);
            if (sameText(latest, attempt.sent)) saved = latest;
            else if (sameText(latest, before)) attempt.created = latest;
            else {
              attempt.changed = true;
              problem = "This page was changed somewhere else.";
              return;
            }
          } catch {
            // Still out of reach. Keep what an earlier try sent as well.
            attempt.sent = before ?? attempt.sent;
            return;
          }
        }
      });
      if (activeSession !== session) return closed;
      if (!saved) return fail(problem);
      // Also refreshes the page if it was opened while half written.
      await get().applyDiskChanges({
        elementIds: [id],
        listChanged: false,
        campaignChanged: false,
      });
      return { element: saved };
    },

    async changeBody(id, change) {
      const activeSession = session;
      // Hand over typed text, change it and remount the editor in one step,
      // so no keystroke can fall between them.
      for (const flush of editorFlushes) flush();
      const open = shown(id);
      if (open) {
        if (get().conflicts[id])
          throw new Error("Choose a version of that page first.");
        const body = change(open.body);
        if (body === open.body) return;
        const saving = get().saveElement(id, { body });
        set((s) => ({
          revisions: { ...s.revisions, [id]: (s.revisions[id] ?? 0) + 1 },
        }));
        await saving;
        if (
          activeSession === session &&
          (get().conflicts[id] || failedWrites.has(id))
        )
          throw new Error(
            "The change is on the open page but is not saved yet. Finish saving it there.",
          );
        return;
      }
      let problem: unknown;
      await queueWrite(id, async () => {
        try {
          const current = await storage.readElement(id);
          if (activeSession !== session) return;
          if (current.id !== id || !current.version)
            throw new Error("Open the page and change it there.");
          const body = change(current.body);
          if (body === current.body) return;
          await storage.saveElement({
            id,
            name: current.name,
            tags: current.tags,
            body,
            extra: editorFields(current),
            baseVersion: current.version,
          });
        } catch (err) {
          problem = err;
        }
      });
      if (activeSession !== session) return;
      // If it was opened meanwhile, it must not keep showing the old text.
      await get().applyDiskChanges({
        elementIds: [id],
        listChanged: false,
        campaignChanged: false,
      });
      if (problem) {
        const message = errorMessage(problem);
        throw new Error(
          isConflictError(message)
            ? "That page was just changed somewhere else. Try again."
            : message,
        );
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
      if ("relations" in patch)
        pendingRelations.set(id, {
          base: pendingRelations.has(id)
            ? pendingRelations.get(id)!.base
            : current.relations,
          next: patch.relations,
        });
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

    async addCaptured(id, lines, confirmed) {
      const { campaign } = get();
      const stillOpen = () =>
        get().campaign?.id === campaign?.id &&
        get().campaign?.path === campaign?.path;
      const changed = new Error(
        "The page changed while the line was being added. Try again.",
      );
      let readers: CaptureReaders | null = null;
      let problem: Error | undefined;
      // Typed text goes first, through the same queue.
      for (const flush of editorFlushes) flush();
      await queueWrite(id, async () => {
        try {
          if (!campaign || !stillOpen()) throw changed;
          if (get().conflicts[id] || failedWrites.has(id) || editing.has(id))
            throw new Error(
              "This page has edits that are not saved yet. Save or resolve them, then try again.",
            );
          const pane = shown(id);
          const ready = await captures.prepareSort(
            campaign.id,
            id,
            lines,
            confirmed,
          );
          if (typeof ready.body !== "string") {
            readers = ready.readers;
            if (!readers) throw changed;
            return;
          }
          if (!ready.added) return;
          const current = await storage.readElement(id);
          if (
            !stillOpen() ||
            current.version !== ready.baseVersion ||
            (pane && pane.version !== current.version) ||
            shown(id) !== pane ||
            editing.has(id)
          )
            throw changed;
          // Without `extra`, the host leaves every other field as it is.
          const saved = await storage.saveElement({
            id,
            name: current.name,
            tags: current.tags,
            body: ready.body,
            baseVersion: ready.baseVersion,
          });
          if (!stillOpen()) return;
          if (saved.id !== id || !saved.version) throw changed;
          for (const flush of editorFlushes) flush();
          if (shown(id) !== pane || editing.has(id)) {
            // Keep both: what was typed here, and what is now on disk.
            set((s) => ({ conflicts: { ...s.conflicts, [id]: true } }));
            throw new Error(
              "The page was being edited at the same time. Resolve that on the page, then add the line again.",
            );
          }
          applySaved(saved, ["body"]);
          if (pane)
            set((s) => ({
              revisions: { ...s.revisions, [id]: (s.revisions[id] ?? 0) + 1 },
            }));
        } catch (error) {
          // Keep the page's save queue usable.
          const message = errorMessage(error);
          problem = isConflictError(message)
            ? changed
            : new Error(message.replace(/^invalid input: /, ""));
        }
      });
      if (problem) throw problem;
      return readers;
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

    async carryBeat(from, beat, to) {
      const activeSession = session;
      const closed = "The campaign was closed.";
      handOverTyping();
      await flushOpenEditors();
      if (activeSession !== session) throw new Error(closed);

      const key = JSON.stringify([to, beatKey(from, beat)]);
      let result: "added" | "already" | undefined;
      let version: string | undefined;
      let problem = "";
      // What the page shows is out of date, rather than out of reach.
      let stale = true;
      await queueWrite(to, async () => {
        const read = async (id: string, which: string) => {
          if (get().conflicts[id] || failedWrites.has(id))
            throw new Error(
              `The ${which} session has changes that are not saved. Open it and finish saving them first.`,
            );
          let page: Element;
          try {
            page = await readPage(id);
          } catch (err) {
            if (errorMessage(err).includes("element not found"))
              throw new Error(`The ${which} session was deleted.`, {
                cause: err,
              });
            stale = false;
            throw err;
          }
          if (page.type !== "session" || !page.version)
            throw new Error(`The ${which} session is no longer a session.`);
          return page;
        };
        try {
          for (let attempt = 0; !result; attempt++) {
            const next = await read(to, "next");
            const last = await read(from.id, "last");
            if (activeSession !== session) return;
            const beats = storedBeats(next);
            const sent = sentBeats.get(key);
            const latest = findBeat(from, beat, last);
            if (
              (sent && hasBeatId(beats, sent)) ||
              isCarried(latest ?? beat, storedBeats(last), beats)
            ) {
              sentBeats.delete(key);
              result = "already";
              return;
            }
            if (!latest)
              throw new Error("It is no longer in the last session.");
            if (latest.done === true)
              throw new Error("It has been ticked off since.");
            if (readSession(next).status !== "planned")
              throw new Error("The next session is already played.");

            const id = sent ?? newBeatId();
            sentBeats.set(key, id);
            set((s) => ({ saveStates: { ...s.saveStates, [to]: "saving" } }));
            let saved: Element;
            try {
              saved = await storage.saveElement({
                id: to,
                name: next.name,
                tags: next.tags,
                body: next.body,
                extra: {
                  ...editorFields(next),
                  beats: withCopy(beats, latest, id),
                },
                baseVersion: next.version,
              });
            } catch (err) {
              // Look again. Another edit got in first, or the copy was
              // written although the answer was lost.
              if (attempt < 3 && isConflictError(errorMessage(err))) continue;
              if (activeSession !== session) return;
              const now = await read(to, "next").catch((reason: Error) => {
                // Out of reach as well: say why the save failed.
                throw stale ? reason : err;
              });
              if (!hasBeatId(storedBeats(now), id)) {
                stale = false;
                throw err;
              }
              sentBeats.delete(key);
              result = "added";
              return;
            }
            sentBeats.delete(key);
            result = "added";
            if (activeSession !== session) return;
            version = saved.version;

            // Text typed into the open page meanwhile is queued behind this
            // write, so the copy has to join it there. A page read before
            // some other change keeps its version: it is refreshed below, or
            // its own save raises the conflict.
            if (shown(to)) handOverTyping();
            const page = shown(to);
            const current = page?.version === next.version;
            const merge = (page: Element): Element => ({
              ...page,
              updatedAt: saved.updatedAt,
              version: saved.version,
              beats: withCopy(storedBeats(page), latest, id),
            });
            const summary: ElementSummary = { ...saved };
            delete summary.body;
            delete summary.version;
            set((s) => ({
              elements: s.elements.map((e) => (e.id === to ? summary : e)),
              ...(current
                ? {
                    selected:
                      s.selected?.id === to ? merge(s.selected) : s.selected,
                    loaded: s.loaded[to]
                      ? { ...s.loaded, [to]: merge(s.loaded[to]) }
                      : s.loaded,
                    revisions: {
                      ...s.revisions,
                      [to]: (s.revisions[to] ?? 0) + 1,
                    },
                  }
                : {}),
            }));
          }
        } catch (err) {
          // Keep the autosave queue usable.
          const message = errorMessage(err);
          problem = isConflictError(message)
            ? "The next session keeps being changed somewhere else."
            : message;
        }
      });
      if (activeSession !== session) throw new Error(closed);
      if (result || stale)
        await get().applyDiskChanges({
          elementIds: [to, from.id],
          listChanged: false,
          campaignChanged: false,
          versions: version ? { [to]: version } : undefined,
        });
      if (!result) throw new Error(problem);
      return result;
    },

    async setQuestStatus(quest, status) {
      const { id } = quest;
      const activeSession = session;
      const closed = "The campaign was closed.";
      await flushOpenEditors();
      if (activeSession !== session) throw new Error(closed);

      let done = false;
      let saved: Element | undefined;
      let problem = "";
      // What the page shows is out of date, rather than out of reach.
      let stale = true;
      await queueWrite(id, async () => {
        const read = async () => {
          try {
            return await readPage(id);
          } catch (err) {
            if (errorMessage(err).includes("element not found"))
              throw new Error("The quest was deleted.", { cause: err });
            stale = false;
            throw err;
          }
        };
        try {
          for (let attempt = 0; !done; attempt++) {
            if (get().conflicts[id] || failedWrites.has(id))
              throw new Error(
                "It has changes that are not saved. Open it and finish saving them first.",
              );
            const page = await read();
            if (activeSession !== session) return;
            if (page.type !== "quest" || !page.version)
              throw new Error("It is no longer a quest.");
            if (sameStatus(page.status, status)) {
              done = true;
              return;
            }
            const ours =
              sentStatus.has(id) && sameStatus(page.status, sentStatus.get(id));
            if (!ours && !sameStatus(page.status, quest.status))
              throw new Error(
                `It was changed to ${questStatusLabel(page)} somewhere else. Choose again if you still want to change it.`,
              );

            sentStatus.set(id, status);
            set((s) => ({ saveStates: { ...s.saveStates, [id]: "saving" } }));
            const extra: Record<string, unknown> = editorFields(page);
            if (status) extra.status = status;
            else delete extra.status;
            try {
              saved = await storage.saveElement({
                id,
                name: page.name,
                tags: page.tags,
                body: page.body,
                extra,
                baseVersion: page.version,
              });
            } catch (err) {
              // Look again. Another edit got in first, or the status was
              // written although the answer was lost.
              if (attempt < 3 && isConflictError(errorMessage(err))) continue;
              if (activeSession !== session) return;
              const now = await read().catch((reason: Error) => {
                // Out of reach as well: say why the save failed.
                throw stale ? reason : err;
              });
              if (!sameStatus(now.status, status)) {
                stale = false;
                throw err;
              }
              // Nobody else has changed it, so this is the lost answer.
              if (sameApartFromStatus(page, now)) saved = now;
            }
            done = true;
            if (!saved || activeSession !== session) return;

            // Editors hold no status, so an open page takes it in place and
            // keeps its typing. One read before some other change keeps its
            // version too: it is refreshed below, or its own save raises the
            // conflict, where "Keep mine" must still have the new status.
            const { updatedAt, version, links } = saved;
            const merge = (open: Element): Element => {
              const next: Element = {
                ...open,
                ...(open.version === page.version
                  ? { updatedAt, version, links }
                  : {}),
              };
              if (status) next.status = status;
              else delete next.status;
              return next;
            };
            const summary: ElementSummary = { ...saved };
            delete summary.body;
            delete summary.version;
            set((s) => ({
              elements: s.elements.map((e) => (e.id === id ? summary : e)),
              selected: s.selected?.id === id ? merge(s.selected) : s.selected,
              loaded: s.loaded[id]
                ? { ...s.loaded, [id]: merge(s.loaded[id]) }
                : s.loaded,
            }));
          }
        } catch (err) {
          // Keep the autosave queue usable.
          const message = errorMessage(err);
          problem = isConflictError(message)
            ? "The quest keeps being changed somewhere else."
            : message;
        }
      });
      if (activeSession !== session) throw new Error(closed);
      if (done || stale)
        await get().applyDiskChanges({
          elementIds: [id],
          listChanged: false,
          campaignChanged: false,
          versions: saved?.version ? { [id]: saved.version } : undefined,
        });
      if (!done) throw new Error(problem);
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

    async editSecret(id, op) {
      const campaignId = get().campaign?.id;
      if (!campaignId || !(await flushCampaignSaves()))
        throw new Error("Resolve unsaved changes before updating the secret.");
      const stillOpen = () => get().campaign?.id === campaignId;
      let problem: Error | undefined;
      let stale = false;
      await queueWrite(id, async () => {
        const failed = "The secret changed. Reopen the latest version.";
        if (!stillOpen() || get().conflicts[id] || failedWrites.has(id)) {
          problem = new Error(failed);
          return;
        }
        try {
          const saved = await storage.editSecret({ campaignId, id, op });
          if (!stillOpen()) return;
          if (saved.id !== id || !saved.version) throw new Error(failed);
          // The host edits the file as it is now. If that holds text this
          // window has not seen, keep our version so a later save cannot
          // quietly replace it, and load the page again.
          const page = shown(id);
          // The writer puts a blank line before the text and one after it.
          const content = (body: string) =>
            body.replace(/\r\n/g, "\n").replace(/^\n+|\n+$/g, "");
          stale =
            !!page &&
            (content(page.body) !== content(saved.body) ||
              page.name !== saved.name ||
              page.tags.join("\n") !== saved.tags.join("\n"));
          if (!stale) applySaved(saved, ["secret", "shared"]);
        } catch (error) {
          problem = new Error(errorMessage(error));
        }
      });
      if (!stillOpen()) return;
      // After an error too: the change may be saved and only the answer lost.
      if (problem || stale)
        await get().applyDiskChanges({
          elementIds: [id],
          listChanged: false,
          campaignChanged: false,
        });
      if (problem) throw problem;
    },

    async addPlayer(id, name) {
      if (!(await flushCampaignSaves()))
        throw new Error("Resolve unsaved changes before adding a player.");
      await storage.addPlayer(id, name);
      await get().reloadCampaignMeta();
    },

    async saveSelected(patch) {
      const id = get().selectedId;
      if (id) await get().saveElement(id, patch);
    },

    async deleteElement(id) {
      const activeSession = session;
      set({ error: null });
      try {
        // Trash contains the file on disk. Keep failed and conflicted drafts
        // open until the GM can save them or explicitly resolve a conflict.
        if (shown(id)) await flushOpenEditors();
        if (activeSession !== session) return false;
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
        if (activeSession !== session) return false;
        if (pageReads.has(id)) pageReads.set(id, "deleted");
        if (layoutReads.has(id)) layoutReads.set(id, "deleted");
        failedWrites.delete(id);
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
        await Promise.all([get().refreshElements(), get().refreshTrash()]);
        return true;
      } catch (err) {
        if (activeSession === session) set({ error: errorMessage(err) });
        return false;
      }
    },

    async refreshTrash() {
      const activeSession = session;
      try {
        const trash = await storage.listTrash();
        if (activeSession === session) set({ trash });
      } catch (err) {
        if (activeSession === session) set({ error: errorMessage(err) });
      }
    },

    async restoreElement(id) {
      const current = beginNavigation();
      set({ error: null });
      try {
        const element = await storage.restoreElement(id);
        await get().refreshElements();
        await get().refreshTrash();
        if (!current() || !(await flushOpenEditors()) || !current()) return;
        set({ selectedId: element.id, selected: element });
        persistSelection();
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
            // Turning a page into a secret, or back, takes it off the table.
            ...("secret" in changed || "secret" in current
              ? { secret: changed.secret, shared: changed.shared }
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

    async writeOutsideEditor<T>(id: string, write: () => Promise<T>) {
      const activeSession = session;
      await flushOpenEditors();
      let outcome: { value: T } | { error: unknown } | undefined;
      await queueWrite(id, async () => {
        // Keep the autosave queue usable: nothing may be thrown in here.
        try {
          if (get().conflicts[id] || failedWrites.has(id))
            throw new Error(
              "This page has changes that are not saved. Open it and finish saving them first.",
            );
          const before = shown(id);
          try {
            outcome = { value: await write() };
          } catch (error) {
            outcome = { error };
          }
          // Show the result, unless the GM went on typing: that text stays,
          // and its save meets the version check.
          const untouched = () => {
            for (const flush of editorFlushes) flush();
            return (
              activeSession === session && shown(id) === before && !drafting(id)
            );
          };
          if (!before || !untouched()) return;
          const latest = await storage.readElement(id);
          if (latest.version && latest.version === before.version) return;
          if (!untouched()) return;
          set((s) => ({
            selected: s.selected?.id === id ? latest : s.selected,
            loaded: s.loaded[id] ? { ...s.loaded, [id]: latest } : s.loaded,
            revisions: { ...s.revisions, [id]: (s.revisions[id] ?? 0) + 1 },
          }));
        } catch (error) {
          outcome ??= { error };
        }
      });
      if (!outcome) throw new Error("The page could not be written.");
      if ("error" in outcome) throw outcome.error;
      return outcome.value;
    },

    setEditing(id, on) {
      if (on) editing.add(id);
      else editing.delete(id);
    },

    async applyDiskChanges(changes) {
      if (!get().campaign) return;
      const activeSession = session;
      const full = changes.listChanged && changes.campaignChanged;
      for (const reads of [pageReads, layoutReads]) {
        for (const [id, status] of reads) {
          if (status === "reading" && (full || changes.elementIds.includes(id)))
            reads.set(id, "changed");
        }
      }
      if (changes.campaignChanged) await get().reloadCampaignMeta();
      if (session !== activeSession) return;
      if (changes.listChanged || changes.elementIds.length > 0) {
        // Names, tags and links in the list may have changed too.
        await get().refreshElements();
      }
      // A deletion or a restore elsewhere moves a file in or out of .trash/.
      if (session !== activeSession) return;
      if (changes.listChanged) await get().refreshTrash();
      if (session !== activeSession) return;
      const { selectedId, paneIds } = get();
      // A new socket or an expired change log sends DiskChanges::everything()
      // with no per-page IDs. Revalidate the main page and every side pane.
      const ids = full ? [selectedId, ...paneIds] : changes.elementIds;
      for (const id of ids) {
        if (session !== activeSession) return;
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
            if (pendingRelations.has(id)) {
              page.relations = mergedRelations(id, latest);
              pendingPages.set(id, {
                ...pendingPages.get(id),
                relations: page.relations,
              });
            }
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
            pendingRelations.delete(id);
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
        pendingRelations.delete(id);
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
      set({ error: null, failedNavigation: null });
    },

    setError(message) {
      set({ error: message });
    },
  };
});
