/**
 * Typed wrappers around the Rust commands in `src-tauri/src/commands.rs`.
 * This is the only module in the frontend that calls `invoke`.
 *
 * Every command here can also run on another machine: when this app sits at
 * a table as a GM (`setRemoteGm`), the campaign's commands are sent to the
 * hosting machine over the table (`table_gm_call`) and run against its
 * files, so the whole GM screen works unchanged from a second device. The
 * few commands that only make sense locally, such as opening a campaign
 * folder or reading a file from this disk, stay local.
 *
 * The frontend also runs in a plain browser, as the `/gm` page a hosting
 * machine serves. There is no Rust side then: the table commands go through
 * `web-table.ts` over `fetch`, and the campaign's commands go the same way
 * once the GM has made that browser a GM.
 */
import type { SheetPatch } from "./sheet-edits.js";
import type { Rejoined } from "./table-return.js";
import type { TheoryAnswer, TheoryEdit } from "./theories/board.js";
import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";

import type { ScreenAction } from "../../src-tauri/web/screen.js";
import { playbackRevision } from "../../src-tauri/web/playback-revision.js";
import type { WatchRequest, WatchReply, WatchAsset } from "./screen-watch";
import type { Cut, Scene } from "@/features/scenes/model";
import { inTauri, isMobile, type PickedFile } from "./platform";
import type {
  CampaignMeta,
  Capture,
  CaptureList,
  CaptureOutcome,
  CaptureReaders,
  CaptureRef,
  PreparedSort,
  PluginAudience,
  PluginSetting,
  ChatAck,
  ClockDecision,
  ClockOutcome,
  ConversationSummary,
  DeviceIdentity,
  DiskChanges,
  Element,
  ElementSummary,
  FoundTable,
  GameRules,
  GoneTable,
  HostSafety,
  HostStatus,
  MessageRules,
  PlayerRecord,
  ImportedDocument,
  ImportedImage,
  ImportedProperties,
  ImportHistory,
  ImportProgress,
  ImportReport,
  Learners,
  NoteInput,
  PdfSlice,
  PdfText,
  RosterEntry,
  RollAction,
  RollCandidate,
  RollRequest,
  SafetyEdit,
  SafetyRoundAction,
  SafetySettings,
  SaveElementInput,
  SceneCheckReport,
  ScreenRequest,
  ScreenStatus,
  SearchHit,
  SecretOp,
  SecretPreview,
  StoredConversation,
  TableChange,
  TableCommand,
  TableInfo,
  TableSession,
  TextMatch,
  SkippedFile,
  TrashedElement,
  PackChoices,
  PackDetails,
  PackExportReview,
  PackImportReview,
  PackReport,
  PackRow,
  PackSelection,
  PastPack,
  VaultChoices,
  VaultPreview,
  VaultReview,
  VaultScan,
} from "./types";
import type {
  ClaimState,
  SharedStash,
  StashChange,
  StashClaimInput,
  StashGift,
  StashSettlement,
  StashView,
} from "./stash-types";
import { deviceLabel, web } from "./web-table";

// ---- Where commands run ------------------------------------------------------

let remoteGm = false;

/**
 * Routes the campaign's commands to the hosting machine (true) or to this
 * one (false). Set by the table store when a GM's device joins a table.
 */
export function setRemoteGm(on: boolean): void {
  remoteGm = on;
}

/** Whether the campaign's commands go to another machine right now. */
export function isRemoteGm(): boolean {
  return remoteGm;
}

/** Commands about this machine, never sent over the table. */
const LOCAL_ONLY = new Set([
  "create_campaign",
  "open_campaign",
  "probe_campaigns",
  "extract_document_text",
  "character_pdf_bytes",
]);

/**
 * Where a browser keeps the API key when there is no credential store: this
 * tab only, gone when it closes. The page is served over plain HTTP at a
 * name every table shares (`forge.local`), so anything kept for the site
 * would be handed to whichever machine answers that name next; the key is
 * the one thing on the page worth keeping out of that.
 */
const WEB_API_KEY = "cf.apiKey";

/** The key as earlier builds kept it, for the site: moved on first read. */
function readWebApiKey(): string | null {
  const old = localStorage.getItem(WEB_API_KEY);
  if (old !== null) {
    localStorage.removeItem(WEB_API_KEY);
    sessionStorage.setItem(WEB_API_KEY, old);
  }
  return sessionStorage.getItem(WEB_API_KEY);
}

/**
 * A Rust command, or what a browser can do in its place: the table over
 * `fetch`, and a few things that are simply not there (hosting, this
 * machine's folders).
 */
function ipc<T>(
  command: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  if (inTauri) return invoke<T>(command, args);
  return webCommand(command, args) as Promise<T>;
}

async function webCommand(
  command: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  switch (command) {
    case "table_join":
      return web.join(args.name as string);
    case "table_host_info":
      return web.hostInfo();
    case "table_rejoin":
      return web.rejoin();
    case "table_leave":
      web.leave();
      return;
    case "table_session":
      return web.session();
    case "table_fetch_element":
      return web.fetchElement(args.id as string);
    case "table_search":
      return web.search(args.query as string);
    case "table_fetch_asset":
      return web.fetchAsset(args.path as string);
    case "table_patch_sheet":
      return web.updateSheet(
        args.id as string,
        args.patch,
        args.baseVersion as string,
      );
    case "table_move_token":
      return web.moveToken(
        args.encounter as string,
        args.combatant as string,
        args.cell as [number, number],
      );
    case "table_claim_stash":
      return web.claimStash(args.claim as StashClaimInput);
    case "table_return_stash":
      return web.returnStash(args.claim as string);
    case "table_create_note":
      return web.createNote(args.input as NoteInput);
    case "table_update_note":
      return web.updateNote(args.id as string, args.input as NoteInput);
    case "table_delete_note":
      return web.deleteNote(args.id as string);
    case "table_next_event":
      return web.nextEvent(args.subscribe === true);
    case "table_report_presence":
      return web.reportPresence(args.away === true);
    case "table_live_send":
      return web.liveSend(args.command as TableCommand);
    case "table_gm_call":
      return web.gmCall(args.command as string, args.args);
    case "table_gm_asset":
      return web.gmAsset(args.path as string);
    case "read_shared_asset":
      return web.gmPreviewAsset(
        args.path as string,
        args.playerId as string | null,
      );
    case "table_host_status":
      // Not a GM yet: this browser hosts nothing. (As a GM the call is
      // routed to the hosting machine before it gets here.)
      return null;
    case "table_discover":
      return [];
    case "table_discover_stop":
      return;
    case "device_identity":
      return {
        fingerprint: "",
        label: deviceLabel(),
      } satisfies DeviceIdentity;
    case "get_api_key":
      return readWebApiKey();
    case "set_api_key":
      localStorage.removeItem(WEB_API_KEY);
      sessionStorage.setItem(WEB_API_KEY, String(args.key).trim());
      return;
    case "clear_api_key":
      localStorage.removeItem(WEB_API_KEY);
      sessionStorage.removeItem(WEB_API_KEY);
      return;
    default:
      throw `${command.replaceAll("_", " ")} is only available in the Campaign Forge app`;
  }
}

/** Runs a campaign command here, or on the hosting machine as a GM. */
function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (remoteGm && !LOCAL_ONLY.has(command)) {
    return ipc<T>("table_gm_call", { command, args: args ?? {} });
  }
  return ipc<T>(command, args);
}

const sceneCapabilities = { playbackRevision };

export function sceneCommand<T>(input: Record<string, unknown>): Promise<T> {
  return call<T>("scene_command", {
    input: { ...input, ...sceneCapabilities },
  });
}

/** The element ids saved scenes use, and how many scene files are damaged. */
export interface ScenePages {
  pages: string[];
  unreadable: number;
}

/** Read-only GM projection. The host still rechecks any publication. */
export function checkSceneLayers(campaignId: string, scene: Scene) {
  return sceneCommand<SceneCheckReport>({
    action: "checkScene",
    campaignId,
    scene,
  });
}

// Only the computer holding the campaign can import paths or audition
// original clips. Never forward these commands through the GM dispatcher.
export function canManageMedia() {
  return inTauri && !isMobile && !remoteGm;
}

function requireMediaHost() {
  if (!canManageMedia()) {
    throw new Error("Open Media on the computer that holds the campaign.");
  }
}

export async function pickSceneMedia(): Promise<string[]> {
  requireMediaHost();
  return (
    (await open({
      multiple: true,
      directory: false,
      title: "Import media",
      filters: [
        {
          name: "Pictures, audio and video",
          extensions: ["png", "jpg", "jpeg", "mp3", "wav", "mp4"],
        },
      ],
    })) ?? []
  );
}

export function sceneImportSize(campaignId: string, paths: string[]) {
  requireMediaHost();
  return ipc<number>("scene_import_size", { campaignId, paths });
}

export interface YouTubeImportRequest {
  url: string;
  mode: "video" | "silent" | "audio";
  quality: 360 | 720 | 1080;
  authorised: true;
  confirmedDownloadBytes?: number;
}

// Mirrors storage/scenes/clips/youtube.rs. A zero byte total means the
// server didn't supply a content length for every stream.
export type YouTubeProgress =
  | { stage: "connecting" }
  | { stage: "downloading"; bytes: number; total: number }
  | { stage: "converting"; processedMs: number; durationMs: number | null }
  | { stage: "saving"; percent: number };

async function mediaTask<T, Update = number>(
  command: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  onProgress: (update: Update) => void,
  cancelCommand = "cancel_scene_import",
) {
  requireMediaHost();
  signal.throwIfAborted();
  const job = crypto.randomUUID();
  const progress = new Channel<Update>();
  const cancel = () => {
    void ipc(cancelCommand, { job }).catch(() => undefined);
  };
  // Cancel can reach the host before the async import registers its job.
  // Progress confirms registration, so retry once if cancellation raced it.
  let retried = false;
  progress.onmessage = (update) => {
    if (!signal.aborted) onProgress(update);
    else if (!retried) {
      retried = true;
      cancel();
    }
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    return await ipc<T>(command, { ...args, job, progress });
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

function importTask<T>(
  command: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  onProgress: (progress: ImportProgress) => void,
) {
  return mediaTask<T, ImportProgress>(
    command,
    args,
    signal,
    onProgress,
    "cancel_import",
  );
}

/**
 * Imports from an Obsidian vault or a folder of Markdown. They run only on
 * the computer that holds the campaign. The host opens the folder picker
 * itself, so no path on this disk ever passes through the window.
 */
export const vaultImport = {
  /** Null when the GM closes the folder picker. */
  pick(signal: AbortSignal, onProgress: (progress: ImportProgress) => void) {
    return importTask<VaultScan | null>("pick_vault", {}, signal, onProgress);
  },
  /** `earlier` is the import to continue, or null to treat it as new. */
  review(
    token: string,
    earlier: string | null,
    signal: AbortSignal,
    onProgress: (progress: ImportProgress) => void,
  ) {
    return importTask<VaultReview>(
      "review_vault",
      { token, earlier },
      signal,
      onProgress,
    );
  },
  preview(token: string, key: string, choices: VaultChoices) {
    return ipc<VaultPreview>("preview_vault_note", { token, key, choices });
  },
  run(
    token: string,
    choices: VaultChoices,
    signal: AbortSignal,
    onProgress: (progress: ImportProgress) => void,
  ) {
    return importTask<ImportReport>(
      "import_vault",
      { token, choices },
      signal,
      onProgress,
    );
  },
  discard(token: string) {
    return ipc<void>("discard_vault", { token });
  },
  history() {
    return ipc<ImportHistory>("import_history");
  },
  report(id: string) {
    return ipc<ImportReport>("import_report", { id });
  },
  properties(id: string) {
    return ipc<ImportedProperties | null>("imported_properties", { id });
  },
};

/**
 * Adventure packs, on the computer that holds the campaign. The host opens
 * both file dialogs, so the window only ever holds a pack's token.
 */
export const adventurePack = {
  contents(selection: PackSelection) {
    return ipc<PackRow[]>("pack_contents", { selection });
  },
  past() {
    return ipc<PastPack[]>("past_packs");
  },
  /** Builds the pack to read. `packId` makes the next release of it. */
  review(
    selection: PackSelection,
    details: PackDetails,
    packId: string | null,
    signal: AbortSignal,
    onProgress: (progress: ImportProgress) => void,
  ) {
    return importTask<PackExportReview>(
      "review_pack",
      { selection, details, packId },
      signal,
      onProgress,
    );
  },
  /** The new file's name, or null when the GM closes the dialog. */
  save(
    token: string,
    fileName: string,
    rights: boolean,
    signal: AbortSignal,
    onProgress: (progress: ImportProgress) => void,
  ) {
    return importTask<string | null>(
      "save_pack",
      { token, fileName, rights },
      signal,
      onProgress,
    );
  },
  /** Null when the GM closes the file picker. */
  pick(signal: AbortSignal, onProgress: (progress: ImportProgress) => void) {
    return importTask<PackImportReview | null>(
      "pick_pack",
      {},
      signal,
      onProgress,
    );
  },
  /** One file of the open pack, byte for byte. */
  file(token: string, path: string) {
    return ipc<ArrayBuffer>("pack_file", { token, path });
  },
  /** One page as this campaign would get it. */
  preview(token: string, id: string, choices: PackChoices) {
    return ipc<string>("preview_pack_page", { token, id, choices });
  },
  run(
    token: string,
    choices: PackChoices,
    signal: AbortSignal,
    onProgress: (progress: ImportProgress) => void,
  ) {
    return importTask<PackReport>(
      "import_pack",
      { token, choices },
      signal,
      onProgress,
    );
  },
  discard(token: string) {
    return ipc<void>("discard_pack", { token });
  },
};

export function importSceneMedia(
  campaignId: string,
  source: string | YouTubeImportRequest,
  signal: AbortSignal,
  onProgress: (update: number | YouTubeProgress) => void,
  relinkId?: string,
) {
  const local = typeof source === "string";
  return mediaTask<
    { id: string; duplicate: boolean } | { confirmDownload: number },
    number | YouTubeProgress
  >(
    local ? "import_scene_media" : "import_youtube_media",
    {
      campaignId,
      ...(local ? { path: source, relinkId } : { request: source }),
    },
    signal,
    onProgress,
  );
}

export function removeSceneClip(
  campaignId: string,
  id: string,
  revision: string,
) {
  requireMediaHost();
  return ipc<void>("remove_scene_clip", { campaignId, id, revision });
}

export function sceneClipUrl(campaignId: string, id: string, revision: string) {
  requireMediaHost();
  return convertFileSrc([campaignId, id, revision].join("."), "sceneclip");
}

export interface ClipPreparationRequest {
  id: string;
  revision: string;
  startMs: number;
  endMs: number;
  audioTrack: number | null;
  allowRemux?: boolean;
}

export function prepareSceneClip(
  campaignId: string,
  request: ClipPreparationRequest,
  signal: AbortSignal,
  onProgress: (percent: number) => void,
) {
  return mediaTask<Cut>(
    "prepare_scene_clip",
    { campaignId, request },
    signal,
    onProgress,
  );
}

export function approveSceneCut(
  campaignId: string,
  id: string,
  cutId: string,
  revision: string,
  approved: boolean,
) {
  requireMediaHost();
  return ipc<void>("approve_scene_cut", {
    campaignId,
    id,
    cutId,
    revision,
    approved,
  });
}

export function removeSceneCut(
  campaignId: string,
  id: string,
  cutId: string,
  revision: string,
) {
  requireMediaHost();
  return ipc<void>("remove_scene_cut", { campaignId, id, cutId, revision });
}

export function sceneCutUrl(
  campaignId: string,
  id: string,
  cutId: string,
  revision: string,
  stream: "audio" | "video",
) {
  requireMediaHost();
  return convertFileSrc(
    [campaignId, id, cutId, revision, stream].join("."),
    "sceneclip",
  );
}

/**
 * Imports a file the user picked. Locally the Rust side reads the path; at
 * a table as a GM, this machine reads it and sends the bytes to the host;
 * in a browser the File's bytes go straight to the host.
 */
function importFile<T>(
  command: string,
  kind: "map" | "image" | "document",
  id: string | null,
  source: PickedFile,
): Promise<T> {
  if (typeof source !== "string") {
    if (!inTauri) return web.upload<T>(kind, id, source);
    return Promise.reject(
      new Error("a File can only be imported from a browser"),
    );
  }
  if (remoteGm) {
    return ipc<T>("table_gm_import", { kind, id, source });
  }
  const args =
    kind === "map"
      ? { mapId: id, source }
      : kind === "image"
        ? { elementId: id, source }
        : { source };
  return ipc<T>(command, args);
}

/** Handlers for changes to the open campaign's files, wherever they live. */
const changeHandlers = new Set<(changes: DiskChanges) => void>();

/**
 * Called by the table store with what changed on the hosting machine, so a
 * GM's device reloads exactly what the host's own window would.
 */
export function notifyFilesChanged(changes: DiskChanges): void {
  for (const handler of changeHandlers) handler(changes);
}

export const storage = {
  createCampaign(path: string, name: string, system?: string) {
    return call<CampaignMeta>("create_campaign", {
      path,
      name,
      system: system ?? null,
    });
  },

  openCampaign(path: string) {
    return call<CampaignMeta>("open_campaign", { path });
  },

  /** The native save dialog and the archive both belong to this computer. */
  async backupCampaign() {
    if (!inTauri || isMobile || remoteGm)
      throw new Error("Back up on the computer that holds the campaign.");
    return ipc<string | null>("backup_campaign");
  },

  /** For each path, whether a campaign folder still exists there. */
  probeCampaigns(paths: string[]) {
    return call<boolean[]>("probe_campaigns", { paths });
  },

  getCampaign() {
    return call<CampaignMeta | null>("get_campaign");
  },

  /** Change name, system and/or settings. `system: null` clears it. */
  updateCampaign(patch: {
    campaignId: string;
    name?: string;
    system?: string | null;
    extra: Record<string, unknown>;
    expected: Record<string, unknown>;
  }) {
    // Older hosts treat update_campaign as a wholesale replacement. Never
    // send a sparse patch to that command, even when joining over the LAN.
    return call<CampaignMeta>("patch_campaign", {
      input: { ...patch, clearSystem: patch.system === null },
    });
  },

  /** Saves one decision about a clock, with the event it approves. Safe to
   *  send again with the same event id. */
  resolveClock(input: ClockDecision) {
    return call<ClockOutcome>("resolve_clock", { input });
  },

  /** Writes the event an interrupted approval still owes. */
  finishRecording(campaignId: string, event: string) {
    return call<ClockOutcome>("finish_recording", { campaignId, event });
  },

  /** Whether the machine holding the campaign can review the world. A host
   *  older than this refuses the question. */
  worldReviewVersion() {
    return remoteGm ? call<number>("world_review_version") : Promise.resolve(1);
  },

  characterPdfBytes(source: string) {
    return call<ArrayBuffer>("character_pdf_bytes", { source });
  },
  commitCharacter(input: {
    campaignId: string;
    campaignPath: string;
    id: string;
    patch: SheetPatch;
    role?: "pc" | "npc";
    name?: string;
    body?: string;
    baseVersion?: string;
  }) {
    return call<Element>("commit_character", { input });
  },

  listElements() {
    return call<ElementSummary[]>("list_elements");
  },

  /** Files left out of the last listing because they could not be read. */
  listSkippedFiles() {
    return call<SkippedFile[]>("list_skipped_files");
  },

  readElement(id: string) {
    return call<Element>("read_element", { id });
  },

  createElement(kind: string, name: string, extra?: Record<string, unknown>) {
    return call<Element>("create_element", {
      kind,
      name,
      extra: extra ?? null,
    });
  },

  saveElement(input: SaveElementInput) {
    return call<Element>("save_element", { input });
  },

  /** One change to a secret's private record. Repeating it is harmless. */
  editSecret(input: { campaignId: string; id: string; op: SecretOp }) {
    return call<Element>("edit_secret", { input });
  },

  /** What sending a secret would show each of these people. */
  previewSecret(id: string, by: Learners) {
    return call<SecretPreview>("preview_secret", { id, by });
  },

  /** A player without a device. The caller's id makes a retry harmless. */
  addPlayer(id: string, name: string) {
    return call<PlayerRecord>("add_player", { id, name });
  },

  /** Calls `handler` whenever the open campaign's files change outside this
   *  window (sync client, another program, a player at the table), or, as a
   *  GM at someone's table, whenever the hosting machine's files change. */
  onFilesChanged(handler: (changes: DiskChanges) => void): Promise<UnlistenFn> {
    changeHandlers.add(handler);
    if (!inTauri) {
      return Promise.resolve(() => changeHandlers.delete(handler));
    }
    // The local watcher speaks for this machine's folder, which is not the
    // campaign on screen while this device works from a table.
    const local = listen<DiskChanges>("campaign-files-changed", (event) => {
      if (!remoteGm) handler(event.payload);
    });
    return local.then((stop) => () => {
      changeHandlers.delete(handler);
      stop();
    });
  },

  /** Rewrites an element's `type` and moves its file to that kind's folder. */
  changeElementKind(id: string, kind: string, baseVersion: string) {
    // Hosts predating the version check must not silently ignore the token.
    return call<Element>("change_element_kind_checked", {
      id,
      kind,
      baseVersion,
    });
  },

  /** Moves an element to the campaign's `.trash/` folder. */
  deleteElement(id: string) {
    return call<void>("delete_element", { id });
  },

  /** Deleted elements that can still be restored, most recent first. */
  listTrash() {
    return call<TrashedElement[]>("list_trash");
  },

  /** Puts a deleted element back with its id, frontmatter and body. */
  restoreElement(id: string) {
    return call<Element>("restore_element", { id });
  },

  /** Removes a deleted element for good. */
  purgeElement(id: string) {
    return call<void>("purge_element", { id });
  },

  /** Copies an image into the campaign's assets folder for a map element. */
  importMapImage(mapId: string, source: PickedFile) {
    return importFile<ImportedImage>("import_map_image", "map", mapId, source);
  },

  /** Copies a picture into assets/images/ for any element. */
  importElementImage(elementId: string, source: PickedFile) {
    return importFile<ImportedImage>(
      "import_element_image",
      "image",
      elementId,
      source,
    );
  },

  importElementImageBytes(elementId: string, dataBase64: string) {
    return call<ImportedImage>("import_element_image_bytes", {
      elementId,
      dataBase64,
    });
  },

  /** Copies a PDF into assets/docs/. */
  importDocument(source: PickedFile) {
    return importFile<ImportedDocument>(
      "import_document",
      "document",
      null,
      source,
    );
  },

  /** Text of a PDF or .txt/.md file anywhere on disk, by page (a text file
   *  is cut into pseudo-pages); nothing is copied. */
  extractDocumentText(source: string, from?: number, to?: number) {
    return call<PdfText>("extract_document_text", {
      source,
      from: from ?? null,
      to: to ?? null,
    });
  },

  /** Pages `from`..`to` of a PDF anywhere on disk as a PDF of their own,
   *  base64, for sending scanned pages to the model as pictures. */
  sliceDocumentPages(source: string, from: number, to: number) {
    return call<PdfSlice>("slice_document_pages", { source, from, to });
  },

  /** Text of a PDF under assets/docs/, by page. Pages without text fall
   *  back to what an import kept beside the file. */
  readDocumentText(path: string, from?: number, to?: number) {
    return call<PdfText>("read_document_text", {
      path,
      from: from ?? null,
      to: to ?? null,
    });
  },

  /** Keeps text read off a PDF's pages beside it (`<name>.txt`, one entry
   *  per page), merged into what earlier imports left. Returns its path. */
  saveDocumentText(
    path: string,
    firstPage: number,
    pages: string[],
    pageCount: number,
  ) {
    return call<string>("save_document_text", {
      path,
      firstPage,
      pages,
      pageCount,
    });
  },

  /** Imports image bytes (base64) for a map element. */
  importMapImageBytes(mapId: string, dataBase64: string) {
    return call<ImportedImage>("import_map_image_bytes", {
      mapId,
      dataBase64,
    });
  },

  /** Downloads an http(s) image and imports it for a map element. */
  importMapImageFromUrl(mapId: string, url: string) {
    return call<ImportedImage>("import_map_image_from_url", { mapId, url });
  },

  /** Case-insensitive text search over names, tags and bodies. */
  searchElements(query: string, limit = 20) {
    return call<SearchHit[]>("search_elements", { query, limit });
  },

  /** Which pages saved scenes use. A host older than this refuses it. */
  listScenePages(campaignId: string) {
    return sceneCommand<ScenePages>({ action: "pageReferences", campaignId });
  },

  /** Raw bytes of an asset by campaign-relative path. */
  readAsset(path: string) {
    return remoteGm
      ? ipc<ArrayBuffer>("table_gm_asset", { path })
      : ipc<ArrayBuffer>("read_asset", { path });
  },

  /**
   * A small copy of a picture, for the tiles in lists: a list of several
   * hundred elements must not read every full-size original to draw each
   * one 30 pixels wide. A GM working from another machine still gets the
   * original, over the table.
   */
  readThumbnail(path: string) {
    return remoteGm
      ? ipc<ArrayBuffer>("table_gm_asset", { path })
      : ipc<ArrayBuffer>("read_thumbnail", { path });
  },

  readSharedAsset(path: string, playerId?: string) {
    return ipc<ArrayBuffer>("read_shared_asset", {
      path,
      playerId: playerId ?? null,
      remote: remoteGm,
    });
  },

  /** Shared elements exactly as players receive them; `playerId` previews
   *  one paired player's view, otherwise anyone's. */
  listSharedElements(playerId?: string) {
    return call<ElementSummary[]>("list_shared_elements", {
      playerId: playerId ?? null,
    });
  },

  /** What that preview's search would find in the text of its pages. */
  searchSharedElements(query: string, playerId?: string) {
    return call<TextMatch[]>("search_shared_elements", {
      query,
      playerId: playerId ?? null,
    });
  },

  readSharedElement(id: string, playerId?: string) {
    return call<Element | null>("read_shared_element", {
      id,
      playerId: playerId ?? null,
    });
  },
};

/** This device's identity for tables (`src-tauri/src/identity.rs`). */
export function deviceIdentity() {
  return ipc<DeviceIdentity>("device_identity");
}

/**
 * Hosting a table and joining one (`src-tauri/src/table`). The hosting
 * controls that read or steer the table (status, spotlight, pairing) also
 * follow a GM to a second device; starting and stopping the table do not.
 */
/** The campaign's plugins: which exist and who each is switched on for. */
export const plugins = {
  list() {
    return call<PluginSetting[]>("list_plugins");
  },
  /** Saves one plugin's audience in `campaign.json`; answers the new list.
   *  Refused if `campaignId` is no longer the open campaign. */
  setAudience(campaignId: string, id: string, audience: PluginAudience) {
    return call<PluginSetting[]>("set_plugin_audience", {
      campaignId,
      id,
      audience,
    });
  },
};

/** The GM's side of the party stash, `stash/party.md`. */
export const stash = {
  read() {
    return call<StashView>("read_stash");
  },
  edit(campaignId: string, change: StashChange) {
    return call<StashView>("edit_stash", { input: { campaignId, change } });
  },
  give(input: StashGift) {
    return call<StashView>("give_stash", { input });
  },
  settle(campaignId: string, claim: string, action: StashSettlement) {
    return call<StashView>("settle_stash", {
      input: { campaignId, claim, action },
    });
  },
  /** What a player would see of it, or anyone; null while it is closed. */
  shared(playerId: string | null) {
    return call<SharedStash | null>("shared_stash", { playerId });
  },
};

export const table = {
  /** Starts hosting; `broadcast` lists the table on the network from the
   *  start (on unless said otherwise), and `keepAwake` keeps this computer
   *  from sleeping meanwhile. */
  startHosting(broadcast = true, keepAwake = true) {
    return ipc<HostStatus>("table_start_hosting", { broadcast, keepAwake });
  },
  /** The open campaign's table, if it went down while hosting. */
  goneTable() {
    return ipc<GoneTable | null>("table_gone");
  },
  /** Hosts that table again, with the same code and guests. */
  resumeHosting(keepAwake = true) {
    return ipc<HostStatus>("table_resume_hosting", { keepAwake });
  },
  /** The GM would rather not: it is not offered again. */
  forgetGoneTable() {
    return ipc<void>("table_forget_gone");
  },
  stopHosting() {
    return ipc<void>("table_stop_hosting");
  },
  hostStatus() {
    return call<HostStatus | null>("table_host_status");
  },
  screen(input: ScreenRequest) {
    // Every screen response can include the GM's current visual buttons.
    return call<ScreenStatus>("table_screen", {
      input: { ...input, ...sceneCapabilities },
    });
  },
  watchScreen(input: WatchRequest, signal: AbortSignal) {
    signal.throwIfAborted();
    const request = {
      input: { ...input, playbackRevision },
    };
    return inTauri
      ? call<WatchReply>("table_watch_screen", request)
      : web.gmCall<WatchReply>("table_watch_screen", request, signal);
  },
  async watchAsset(input: WatchAsset, signal: AbortSignal) {
    signal.throwIfAborted();
    const bytes = inTauri
      ? await invoke<ArrayBuffer | number[]>("table_watch_asset", {
          input: { ...input, playbackRevision },
          remote: remoteGm,
        })
      : await web.gmScreenAsset(input, signal);
    signal.throwIfAborted();
    return Array.isArray(bytes) ? Uint8Array.from(bytes).buffer : bytes;
  },
  /** The installed display talks only to the host's screen endpoints. */
  screenRequest(
    address: string,
    endpoints: string[] | undefined,
    action: ScreenAction,
    body: Record<string, unknown>,
    token?: string,
  ) {
    return ipc<ArrayBuffer | number[]>("table_screen_request", {
      address,
      endpoints,
      action,
      body,
      token,
    });
  },
  /** Starts browsing if needed and returns the tables seen so far. */
  discover() {
    return ipc<FoundTable[]>("table_discover");
  },
  discoverStop() {
    return ipc<void>("table_discover_stop");
  },
  /** Joins; the code is only needed the first time from a device. */
  join(address: string, name: string, code?: string, endpoints?: string[]) {
    return ipc<TableSession>("table_join", {
      endpoints,
      address,
      name,
      code: code ?? null,
    });
  },
  /** What the joined table's address says about itself now. */
  hostInfo() {
    return ipc<TableInfo>("table_host_info");
  },
  /** Asks a restarted host for this seat back, once it has proved it is the
   *  same one. `paired`: this device was paired with a player until now.
   *  Throws only when it cannot be reached. */
  rejoin(paired: boolean) {
    return ipc<Rejoined<TableSession>>("table_rejoin", { paired });
  },
  /** GM: pair a connected device with an existing player (id) or a new one (name). */
  bindDevice(token: string, playerId: string | null, name: string | null) {
    return call<HostStatus>("table_bind_device", { token, playerId, name });
  },
  players() {
    return call<PlayerRecord[]>("table_players");
  },
  leave() {
    return ipc<void>("table_leave");
  },
  session() {
    return ipc<TableSession | null>("table_session");
  },
  fetchElement(id: string) {
    return ipc<Element | null>("table_fetch_element", { id });
  },
  /** Player: the shared pages with these words in their text. Only when the
   *  host's info has `searchV1`. */
  search(query: string) {
    return ipc<TextMatch[]>("table_search", { query });
  },
  fetchAsset(path: string) {
    return ipc<ArrayBuffer>("table_fetch_asset", { path });
  },
  /** Player: save the sheet of the character the GM assigned to you. */
  updateSheet(id: string, sheet: unknown, baseVersion: string) {
    return ipc<Element>("table_patch_sheet", { id, patch: sheet, baseVersion });
  },
  /** Player: move your own character's token on an encounter's battle map. */
  moveToken(encounter: string, combatant: string, cell: [number, number]) {
    return ipc<void>("table_move_token", { encounter, combatant, cell });
  },
  /** Player: take something from the party stash. Repeating a claim with the
   *  same ID answers what became of the first one. */
  claimStash(claim: StashClaimInput) {
    return ipc<{ state: ClaimState }>("table_claim_stash", { claim });
  },
  /** Player: put back something you took, or withdraw a request. */
  returnStash(claim: string) {
    return ipc<{ state: ClaimState }>("table_return_stash", { claim });
  },
  /** Player: write a note into the GM's campaign folder, as yours. */
  createNote(input: NoteInput) {
    return ipc<Element>("table_create_note", { input });
  },
  /** Player: change or share a note you wrote. */
  updateNote(id: string, input: NoteInput) {
    return ipc<Element>("table_update_note", { id, input });
  },
  /** Player: delete a note you wrote. */
  deleteNote(id: string) {
    return ipc<void>("table_delete_note", { id });
  },
  /** Player: start the theory board (no arguments), or make one edit to
   *  it. Resolves to the host's answer whatever its status. */
  theories(board: string | null, edit: TheoryEdit | null) {
    return ipc<TheoryAnswer>("table_theories", { board, edit });
  },
  /** Read the next WebSocket event. A fresh subscription starts with a snapshot. */
  nextEvent(subscribe: boolean) {
    return ipc<TableChange>("table_next_event", { subscribe });
  },
  /** Tells the table this window's user went idle, or came back: the
   *  hosting GM's own status, or this seat's at a joined table. */
  reportPresence(away: boolean) {
    return ipc<void>("table_report_presence", { away });
  },
  /** Joined: sends one message command on the live socket. Resolves false
   *  when there is no socket open to take it. */
  liveSend(command: TableCommand): Promise<boolean> {
    return ipc<boolean | null>("table_live_send", { command }).then(
      (sent) => sent !== false,
      () => false,
    );
  },
  /** Hosting: send a message as the GM. Resolves with the table's answer. */
  sendMessage(to: string, text: string, clientId: string, cid?: string) {
    return ipc<ChatAck>("table_send_message", {
      to,
      text,
      clientId,
      cid: cid ?? null,
    });
  },
  /** Hosting: the GM is (or stopped) typing to someone. */
  setTyping(to: string, on: boolean) {
    return ipc<void>("table_set_typing", { to, on });
  },
  /** Hosting: the GM has read a conversation up to `seq`. */
  markSeen(cid: string, seq: number) {
    return ipc<void>("table_mark_seen", { cid, seq });
  },
  /** Hosting: the GM mutes (or unmutes) one of their conversations. */
  muteChat(cid: string, on: boolean) {
    return ipc<void>("table_mute_chat", { cid, on });
  },
  /** Hosting: list the table on the network, or take it off the lists.
   *  Never sent over the table, so a GM's device cannot do it. */
  setBroadcast(on: boolean) {
    return ipc<HostStatus>("table_set_broadcast", { on });
  },
  /** The hosting machine only: whether it may go to sleep by itself. */
  setKeepAwake(on: boolean) {
    return ipc<HostStatus>("table_set_keep_awake", { on });
  },
  /** Hosting: whether players may message each other. */
  setMessageRules(playersMayMessage: boolean) {
    return ipc<MessageRules>("table_message_rules", { playersMayMessage });
  },
  /** Hosting: switch the minigames on or off and choose which are
   *  offered. Saved with the campaign for the next table. */
  setGameRules(enabled: boolean, games: string[]) {
    return ipc<GameRules>("table_game_rules", { enabled, games });
  },
  /** Hosting: close a game room, whatever its state. */
  closeGameRoom(room: string) {
    return ipc<HostStatus>("table_game_close", { room });
  },
  /** Hosting: the GM's conversations as they are now. */
  chats() {
    return ipc<TableChange>("table_chats");
  },
  /** Hosting: what changes in the GM's conversations, as it happens. */
  onChats(handler: (frame: TableChange) => void): Promise<UnlistenFn> {
    if (!inTauri) return Promise.resolve(() => {});
    return listen<TableChange>("table://chats", (event) => {
      if (!remoteGm) handler(event.payload);
    });
  },
  /** Show an element on every player's screen, or only to `to` (a roster
   *  key); null clears it. */
  spotlight(id: string | null, to: string | null = null) {
    return call<HostStatus>("table_spotlight", { id, to });
  },
  /** Hosting window only: take a person (roster key) away from the table.
   *  Never sent over the table, so a GM's device cannot do it. */
  removePerson(key: string) {
    return ipc<HostStatus>("table_remove_person", { key });
  },
  /** Hosting GM: who is at the table, whenever it changes. A GM's second
   *  device gets the same roster over the table instead. */
  onRoster(handler: (roster: RosterEntry[]) => void): Promise<UnlistenFn> {
    if (!inTauri) return Promise.resolve(() => {});
    return listen<RosterEntry[]>("table://roster", (event) => {
      if (!remoteGm) handler(event.payload);
    });
  },
};

/** The table's safety tools, for a GM. The pause itself goes through the
 *  hosting window's own commands, or a joined GM's live socket. */
export const safety = {
  settings() {
    return call<SafetySettings>("table_safety");
  },
  edit(campaignId: string, edit: SafetyEdit) {
    return call<SafetySettings>("edit_table_safety", { campaignId, edit });
  },
  round(action: SafetyRoundAction) {
    return call<void>("table_safety_round", { action });
  },
  /** Hosting window only: raise and end the pause. */
  pause() {
    return ipc<void>("table_safety_pause");
  },
  resume(id: string) {
    return ipc<void>("table_safety_resume", { id });
  },
  /** Hosting window: the pause or a round changed. */
  onChange(handler: (safety: HostSafety) => void): Promise<UnlistenFn> {
    if (!inTauri) return Promise.resolve(() => {});
    return listen<HostSafety>("table://safety", (event) => {
      if (!remoteGm) handler(event.payload);
    });
  },
};

/** Roll requests, for a GM: the hosting window or a joined one. */
export const rolls = {
  /** Everyone at the table who can be asked. */
  people() {
    return call<RollCandidate[]>("table_roll_people");
  },
  act(action: RollAction) {
    return call<void>("table_roll", { action });
  },
  /** Hosting window: a request or a result changed. */
  onChange(handler: (requests: RollRequest[]) => void): Promise<UnlistenFn> {
    if (!inTauri) return Promise.resolve(() => {});
    return listen<RollRequest[]>("table://rolls", (event) => {
      if (!remoteGm) handler(event.payload);
    });
  },
};

/** Saved assistant conversations in the open campaign's `conversations/`. */
export const conversations = {
  /** Most recently updated first. */
  list() {
    return call<ConversationSummary[]>("list_conversations");
  },
  read(id: string) {
    return call<StoredConversation>("read_conversation", { id });
  },
  /** Stamps `updatedAt` (and `createdAt` on first save) and returns the summary. */
  save(conversation: StoredConversation) {
    return call<ConversationSummary>("save_conversation", { conversation });
  },
  delete(id: string) {
    return call<void>("delete_conversation", { id });
  },
};

/** How long a captured line waits for an answer before it counts as unsent. */
const CAPTURE_TIMEOUT_MS = 10_000;

/** Lines the GM captured mid-session, in the campaign's `captures/`. Every
 *  call names the campaign, and the host refuses it for any other. */
export const captures = {
  list(campaignId: string) {
    return call<CaptureList>("list_captures", { campaignId });
  },
  /** Safe to repeat: the same line sent twice is saved once. */
  async append(
    campaignId: string,
    line: { id: string; time: string; text: string },
  ): Promise<Capture> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("There was no answer in ten seconds.")),
        CAPTURE_TIMEOUT_MS,
      );
    });
    try {
      return await Promise.race([
        call<Capture>("append_capture", { campaignId, line }),
        late,
      ]);
    } finally {
      clearTimeout(timer);
    }
  },
  edit(campaignId: string, line: CaptureRef, text: string) {
    return call<CaptureList>("edit_capture", { campaignId, line, text });
  },
  settle(campaignId: string, lines: CaptureRef[], outcome: CaptureOutcome) {
    return call<CaptureList>("settle_capture", { campaignId, lines, outcome });
  },
  /** Works out a page's text with the lines added. Writes nothing. */
  prepareSort(
    campaignId: string,
    target: string,
    lines: CaptureRef[],
    confirmed?: CaptureReaders,
  ) {
    return call<PreparedSort>("prepare_capture_sort", {
      campaignId,
      target,
      lines,
      confirmed: confirmed ?? null,
    });
  },
};

/** Rust commands reject with a plain string; normalise anything else too. */
export function errorMessage(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * The user's Anthropic API key: in the OS credential store from the app,
 * in the browser's own storage from the `/gm` page.
 */
export const secrets = {
  getApiKey() {
    return ipc<string | null>("get_api_key");
  },
  setApiKey(key: string) {
    return ipc<void>("set_api_key", { key });
  },
  clearApiKey() {
    return ipc<void>("clear_api_key");
  },
};
