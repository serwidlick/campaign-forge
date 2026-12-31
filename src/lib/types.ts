/**
 * Shared types mirroring the Rust storage models in
 * `src-tauri/src/storage/model.rs`. Keep the two in sync.
 */

import type { FrameStyle, Scene } from "@/features/scenes/model";
import type { VisualKind } from "@/features/scenes/visual-presets";
import type { SharedStash } from "./stash-types";
import type { TheoryFrame } from "./theories/board.js";

export interface CampaignMeta {
  id: string;
  name: string;
  system?: string | null;
  createdAt: string;
  updatedAt: string;
  /** Absolute path of the campaign folder. */
  path: string;
  /** Campaign-level settings, flattened by the Rust side (`calendar`, ...). */
  [key: string]: unknown;
}

/** Keys owned by the campaign record itself; never part of its settings. */
export const RESERVED_CAMPAIGN_KEYS = new Set([
  "id",
  "name",
  "system",
  "createdAt",
  "updatedAt",
  "path",
]);

export interface ElementMeta {
  id: string;
  /** Element kind; also the folder under `elements/`. */
  type: string;
  name: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  /** Path relative to the campaign root, forward slashes. Missing on pages
   *  a player receives. */
  path: string;
  /**
   * Kind-specific frontmatter fields, flattened onto the object by the Rust
   * side (a session's `beats`, `arc`, `number`...). Read them through the
   * feature's own parser, never directly.
   */
  [key: string]: unknown;
}

/** What the element list carries: metadata plus the ids this element links to. */
export interface ElementSummary extends ElementMeta {
  /** Ids of elements this one links to (`cf://element/<id>` in the body). */
  links: string[];
}

export interface Element extends ElementSummary {
  /** Markdown body (everything after the frontmatter). */
  body: string;
  /** Fingerprint of the file as last read or written. Pass it back as a
   *  save's `baseVersion` so an edit made elsewhere is never overwritten. */
  version?: string;
}

/** A file the campaign left out because it could not be read. GM only. */
export interface SkippedFile {
  /** Relative to the campaign folder. */
  path: string;
  reason: string;
}

/** A deleted element as "Recently deleted" lists it: `.trash/<kind>/<slug>.md`. */
export interface TrashedElement extends ElementSummary {
  /** When it was deleted, RFC 3339. */
  deletedAt: string;
  /** The path it had under `elements/`, where restoring puts it back. */
  deletedFrom: string;
}

/** A saved assistant conversation, as listed: `conversations/<id>.json`. */
export interface ConversationSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * A saved conversation file. Rust owns only the envelope; everything else is
 * stored and returned untouched (see `features/agent/conversation-file.ts`).
 */
export interface StoredConversation extends ConversationSummary {
  [key: string]: unknown;
}

/** The URL scheme used for links between elements. */
export const ELEMENT_LINK_PREFIX = "cf://element/";

export function elementHref(id: string): string {
  return `${ELEMENT_LINK_PREFIX}${id}`;
}

/** Returns the element id if `href` is an element link, else null. */
export function elementIdFromHref(
  href: string | null | undefined,
): string | null {
  if (!href?.startsWith(ELEMENT_LINK_PREFIX)) return null;
  const id = href.slice(ELEMENT_LINK_PREFIX.length);
  return /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) ? id : null;
}

export interface SaveElementInput {
  id: string;
  name: string;
  tags: string[];
  body: string;
  /** Replaces the kind-specific fields wholesale when present. */
  extra?: Record<string, unknown>;
  /** The element's `version` when the edit began. If the file has changed
   *  since, the save fails with a `conflict:` error. Omit to overwrite. */
  baseVersion?: string;
}

// ---- Batch imports. Mirrors storage/import. ----

export interface ImportProgress {
  phase: "scanning" | "comparing" | "copying" | "writing" | "saving";
  done: number;
  /** Zero while the size of the job is still unknown. */
  total: number;
}

export interface VaultScan {
  token: string;
  name: string;
  notes: number;
  /** Earlier imports of a folder with this name. */
  earlier: { id: string; importedAt: string; pages: number }[];
}

export type VaultState =
  "new" | "renamed" | "unchanged" | "changed" | "edited" | "deleted";

export type VaultAction =
  "import" | "separate" | "skip" | "update" | "replace" | "relink";

export interface VaultNote {
  /** Path within the vault. */
  key: string;
  folder: string;
  name: string;
  kind: string;
  /** Why that kind was suggested; null for the fallback. */
  reason: string | null;
  tags: string[];
  warnings: string[];
  missing: string[];
  ambiguous: {
    target: string;
    matches: string[];
    nearest: string | null;
    chosen: string | null;
  }[];
  /** Pictures and PDFs an import of this note would copy. */
  files: string[];
  state: VaultState;
  pageId: string | null;
  renamedFrom: string | null;
  shared: boolean;
  pageChanges: boolean;
}

export interface VaultReview {
  name: string;
  notes: VaultNote[];
  skipped: { key: string; reason: string }[];
  missing: string[];
}

export interface VaultChoices {
  notes: { key: string; kind: string; action: VaultAction }[];
  links: { note: string; target: string; key: string | null }[];
  firstPictureIsPortrait: boolean;
}

export interface VaultPreview {
  original: string;
  converted: string;
  cut: boolean;
}

export interface ImportReport {
  id: string;
  name: string;
  importedAt: string;
  created: string[];
  updated: string[];
  skipped: { key: string; reason: string }[];
  unconverted: { key: string; text: string; reason: string }[];
  /** Entries beyond what the record keeps. */
  unlisted: number;
  missing: string[];
}

export interface ImportHistory {
  imports: {
    id: string;
    name: string;
    importedAt: string;
    updatedAt: string | null;
    pages: number;
  }[];
  /** Imports that stopped partway and could not be finished safely. */
  interrupted: { folder: string; files: string[] }[];
}

// ---- Adventure packs. Mirrors storage/pack_export.rs and import/pack.rs. ----

export interface PackSelection {
  /** The pages the pack starts from. */
  roots: string[];
  /** Offered pages the GM ticked. */
  include: string[];
  /** Suggested pages the GM unticked. */
  exclude: string[];
  keepProgress: boolean;
}

export interface PackDetails {
  title: string;
  author: string;
  terms: string;
  description: string;
  contentNotes: string[];
}

export interface PackRow {
  id: string;
  kind: string;
  name: string;
  group: "needed" | "linked" | "left";
  why: string;
  included: boolean;
  playerCharacter: boolean;
}

export interface PastPack {
  packId: string;
  release: number;
  savedAt: string;
  details: PackDetails;
  selection: PackSelection;
}

export interface PackPage {
  id: string;
  kind: string;
  name: string;
  playerCharacter: boolean;
  /** Only a newer version of the app can import it. */
  unsupported: boolean;
  path: string;
  notes: string[];
}

export interface PackView extends PackDetails {
  token: string;
  packId: string;
  release: number;
  rules: string;
  createdAt: string;
  root: string | null;
  bytes: number;
  pages: PackPage[];
  files: {
    path: string;
    /** What the GM calls a picture for screens. */
    name: string | null;
    bytes: number;
    size: [number, number] | null;
  }[];
}

export interface PackExportReview extends PackView {
  /** By path in the pack: what was changed or left out. */
  changes: Record<string, string[]>;
  /** Files that mention somebody who plays in this campaign. */
  names: string[];
  fileName: string;
}

export type PackPageState =
  "new" | "unchanged" | "changed" | "edited" | "deleted";

export interface PackImportReview extends PackView {
  earlier: {
    release: number;
    importedAt: string;
    state: "same" | "update" | "older";
  } | null;
  /** By the page's ID in the pack. Empty unless this is an update. */
  states: Record<string, PackPageState>;
  gone: string[];
}

export interface PackChoices {
  skip: string[];
  replace: string[];
  copy: boolean;
}

export interface PackReport extends ImportReport {
  /** The page to offer to open. */
  root: string | null;
  /** How many scenes were written. */
  scenes: number;
}

export interface ImportedProperties {
  source: string;
  key: string;
  properties: string;
}

/** Payload of the `campaign-files-changed` event: edits made outside this
 *  window (a sync client, another program, a player at the table). */
export interface DiskChanges {
  scenesChanged?: boolean;
  effectsChanged?: boolean;
  /** Captured lines changed. Only GM windows are told. */
  capturesChanged?: boolean;
  /** The party stash, or a copy beside it. */
  stashChanged?: boolean;
  /** Only scene layouts or library records changed within the scene folders. */
  sceneFilesOnly?: boolean;
  /** Layout or library record changes with no picture or clip changes. */
  sceneLayoutsOnly?: boolean;
  elementIds: string[];
  listChanged: boolean;
  campaignChanged: boolean;
  /** The file version each changed element now has. A window already
   *  showing that version made the change itself and need not reload. */
  versions?: Record<string, string>;
}

/** A line jotted down mid-session, from `captures/<date>.md`. */
export interface Capture {
  id: string;
  /** The day of its file; with `id`, what names the line. */
  date: string;
  /** Clock time with the capturing device's offset. */
  time: string;
  text: string;
  settled: boolean;
  outcome:
    { type: "sorted"; id: string; name: string } | { type: "discarded" } | null;
  /** More than one when a sync client left a conflict copy. */
  copies: number;
  otherTexts: string[];
}

export interface CaptureList {
  lines: Capture[];
  /** Lines in the files that are not captures; they are kept. */
  unrecognised: number;
  unreadable: string[];
}

/** A line, with the text the GM was looking at when they chose. */
export type CaptureRef = Pick<Capture, "date" | "id" | "text">;

export type CaptureOutcome =
  { type: "sorted"; id: string } | { type: "discarded" } | { type: "waiting" };

/** Who, besides the GM, reads a page in full. */
export interface CaptureReaders {
  everyone: boolean;
  players: string[];
}

export interface PreparedSort {
  /** Null until the GM agrees to `readers`. */
  body: string | null;
  baseVersion: string;
  added: number;
  readers: CaptureReaders | null;
}

/** One decision in a world review; see `src-tauri/src/storage/clocks.rs`. */
export interface ClockDecision {
  campaignId: string;
  clock: string;
  /** The stored clock and calendar the GM was looking at. */
  expected: unknown;
  calendar: unknown;
  value: number;
  through?: unknown;
  completed?: unknown;
  event?: { event: string; name: string; when?: unknown; body: string };
}

export interface ClockOutcome {
  campaign: CampaignMeta;
  event: Element | null;
  /** Already saved by an earlier try; nothing was applied again. */
  repeated: boolean;
  /** The tick is saved, but its event is not, and why. */
  pending: string | null;
}

/** Whether an error from a save is a version conflict. */
export function isConflictError(message: string): boolean {
  return message.startsWith("conflict:");
}

/** How the host says that a campaign setting is no longer what the edit was
 *  based on. Joined GMs may be on another version, so the words stay. */
const SETTING_CHANGED = "changed elsewhere";
export function isSettingChanged(message: string): boolean {
  return message.includes(SETTING_CHANGED);
}

export interface ImportedDocument {
  /** Campaign-relative path under assets/docs. */
  path: string;
  bytes: number;
  /** Source file name without extension. */
  name: string;
}

/** Text extracted from a PDF, page by page (`src-tauri/src/pdf.rs`). */
export interface PdfText {
  /** Pages in the whole document. */
  pageCount: number;
  /** 1-based number of the first entry in `pages`. */
  firstPage: number;
  /** One string per page in the requested range; unreadable pages are "". */
  pages: string[];
  /** Pages in the range with no text at all (scans, art). */
  emptyPages: number;
  chars: number;
  /** The text was cut at the extraction ceiling. */
  truncated: boolean;
}

/** A page range of a PDF as a smaller PDF (`slice_document_pages`). */
export interface PdfSlice {
  /** Base64 of the PDF, or null when the range is too large to send. */
  data: string | null;
  bytes: number;
}

export interface ImportedImage {
  /** Path relative to the campaign root. */
  path: string;
  width: number;
  height: number;
}

export interface SearchHit {
  id: string;
  type: string;
  name: string;
  snippet: string;
  matchedIn: "name" | "tag" | "body";
}

/** A shared page with the searched words in its text, as the player reads it. */
export interface TextMatch {
  id: string;
  type: string;
  name: string;
  excerpt: string;
}

/** Keys owned by the element record itself; never part of `extra`. */
export const RESERVED_ELEMENT_KEYS = new Set([
  "id",
  "type",
  "name",
  "tags",
  "createdAt",
  "updatedAt",
  "playerUpdatedAt",
  "path",
  "links",
  "body",
  "version",
]);

/** Keep a malformed null audience. Dropping it would publish a shared
 * page to everyone on the next unrelated edit. */
export function extraOf(e: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(e)) {
    if (
      !RESERVED_ELEMENT_KEYS.has(k) &&
      v !== undefined &&
      (v !== null || k === "audience")
    ) {
      out[k] = v;
    }
  }
  return out;
}

/**
 * The built-in element kinds, grouped into families the way a GM thinks about
 * them. The `id` is what goes on disk, so changing one is a migration.
 */
export interface ElementKind {
  id: string;
  label: string;
  plural: string;
  family: ElementFamily;
  /** Made by the app itself, never from a New list or by the assistant. */
  builtIn?: boolean;
}

export type ElementFamily = "play" | "people" | "places" | "things" | "story";

export const ELEMENT_FAMILIES: { id: ElementFamily; label: string }[] = [
  { id: "play", label: "Play" },
  { id: "people", label: "People" },
  { id: "places", label: "Places" },
  { id: "things", label: "Things" },
  { id: "story", label: "Story" },
];

/** A page whose first table can be rolled. The id is in campaign files. */
export const RANDOM_TABLE_KIND = "random-table";

export const ELEMENT_KINDS: ElementKind[] = [
  { id: "arc", label: "Arc", plural: "Arcs", family: "play" },
  { id: "session", label: "Session", plural: "Sessions", family: "play" },
  { id: "journal", label: "Journal entry", plural: "Journal", family: "play" },
  {
    id: "encounter",
    label: "Encounter",
    plural: "Encounters",
    family: "play",
  },
  { id: "note", label: "Note", plural: "Notes", family: "play" },
  {
    id: RANDOM_TABLE_KIND,
    label: "Random table",
    plural: "Random tables",
    family: "play",
  },
  {
    id: "theory",
    label: "Theory board",
    plural: "Theories",
    family: "play",
    builtIn: true,
  },
  {
    id: "character",
    label: "Character",
    plural: "Characters",
    family: "people",
  },
  { id: "faction", label: "Faction", plural: "Factions", family: "people" },
  { id: "creature", label: "Creature", plural: "Creatures", family: "people" },
  { id: "location", label: "Location", plural: "Locations", family: "places" },
  { id: "map", label: "Map", plural: "Maps", family: "places" },
  { id: "item", label: "Item", plural: "Items", family: "things" },
  { id: "document", label: "Document", plural: "Documents", family: "things" },
  { id: "quest", label: "Quest", plural: "Quests", family: "story" },
  { id: "event", label: "Event", plural: "Events", family: "story" },
  { id: "lore", label: "Lore", plural: "Lore", family: "story" },
  { id: "secret", label: "Secret", plural: "Secrets", family: "story" },
];

/** The kinds a GM, or the assistant, can make a page of. */
export const CREATABLE_KINDS: ElementKind[] = ELEMENT_KINDS.filter(
  (k) => !k.builtIn,
);

export function kindById(id: string): ElementKind {
  return (
    ELEMENT_KINDS.find((k) => k.id === id) ?? {
      id,
      label: id,
      plural: id,
      family: "story",
    }
  );
}

// ---- Characters: player characters and NPCs ---------------------------------

/**
 * Whether a character belongs to a player or to the GM. Stored as `role` in
 * the character's frontmatter; the kind stays `character`, so ids, links and
 * files are untouched by the split.
 */
export type CharacterRole = "pc" | "npc";

export interface CharacterRoleInfo {
  id: CharacterRole;
  label: string;
  plural: string;
}

export const CHARACTER_ROLES: CharacterRoleInfo[] = [
  { id: "pc", label: "Player character", plural: "Player characters" },
  { id: "npc", label: "NPC", plural: "NPCs" },
];

export const DEFAULT_CHARACTER_ROLE: CharacterRole = "npc";

export function isCharacterRole(v: unknown): v is CharacterRole {
  return v === "pc" || v === "npc";
}

export function roleById(id: CharacterRole): CharacterRoleInfo {
  return CHARACTER_ROLES.find((r) => r.id === id) ?? CHARACTER_ROLES[1]!;
}

/**
 * A character's role. Files written before the field existed may carry it
 * inside the 5e sheet (`sheet.role`); anything else is an NPC, so a GM's
 * existing cast lands where they expect it.
 */
export function characterRoleOf(e: Record<string, unknown>): CharacterRole {
  if (isCharacterRole(e.role)) return e.role;
  const sheet = e.sheet;
  if (sheet && typeof sheet === "object") {
    const legacy = (sheet as Record<string, unknown>).role;
    if (isCharacterRole(legacy)) return legacy;
  }
  return DEFAULT_CHARACTER_ROLE;
}

/**
 * What the element list is narrowed to: one kind, and for characters one
 * role. `null` is everything.
 */
export interface ListFilter {
  kind: string;
  role?: CharacterRole;
}

export function matchesFilter(
  e: Record<string, unknown> & { type: string },
  filter: ListFilter | null,
): boolean {
  if (!filter) return true;
  if (e.type !== filter.kind) return false;
  return filter.role === undefined || characterRoleOf(e) === filter.role;
}

/** Singular and plural names for what a filter shows. */
export function filterNames(filter: ListFilter): {
  label: string;
  plural: string;
} {
  if (filter.role !== undefined) return roleById(filter.role);
  const kind = kindById(filter.kind);
  return { label: kind.label, plural: kind.plural };
}

/** The sidebar rows for a kind: characters are split by role. */
export function filtersForKind(kind: string): ListFilter[] {
  if (kind === "character") {
    return CHARACTER_ROLES.map((r) => ({ kind, role: r.id }));
  }
  return [{ kind }];
}

/** The label shown under an element's name in lists. */
export function elementLabel(
  e: Record<string, unknown> & { type: string },
): string {
  if (e.type === "character") return roleById(characterRoleOf(e)).label;
  return kindById(e.type).label;
}

// ---- Playing at a table over the local network -----------------------------

export interface TablePlayer {
  name: string;
  joinedAt: string;
  lastSeen: string;
  /** Opaque connection ID used by the GM for pairing. */
  token: string;
  /** Present when the app joined; a browser has no device key. */
  device: Omit<PlayerDevice, "addedAt"> | null;
  /** Set once the device is paired with a player. */
  playerId: string | null;
  /** The paired player is a GM: this connection runs the GM view. */
  gm: boolean;
  /** At least one live socket is open for this seat right now. */
  online: boolean;
  /** Its app has the pause button and shows pauses. Absent from hosts older
   *  than the safety tools. */
  safetyV1?: boolean;
}

/** Someone at the table, as everyone there sees them. Mirrors `RosterEntry`
 *  in `src-tauri/src/table/share/roster.rs`. */
export interface RosterEntry {
  /** Stable while they are at the table: `host`, `player:<id>` or `guest:<opaque>`. */
  key: string;
  name: string;
  role: "host" | "gm" | "player" | "guest";
  /** `active`: here and using their device. `away`: idle for five minutes.
   *  `disconnected`: their connection dropped moments ago. A newer host may
   *  send others; the bubbles show those as plain words. */
  state: "active" | "away" | "disconnected" | (string & {});
  /** While away: when they went idle (Unix ms, host clock). */
  awaySince?: number;
  /** Something they are doing, from the activity registry. */
  activity?: string;
}

export interface PlayerDevice {
  fingerprint: string;
  publicKey: string;
  label: string;
  addedAt: string;
  /** The phone app, which only has the player view and never gets GM rights. */
  playerApp?: boolean;
}

/** A player of the campaign, stored in campaign.json under `players`. */
export interface PlayerRecord {
  id: string;
  name: string;
  devices: PlayerDevice[];
  lastSeen: string | null;
  /** A second GM: their devices get the whole campaign, editable, at the
   *  table (the GM's own laptop while the desktop holds the files). */
  gm: boolean;
}

export interface DeviceIdentity {
  fingerprint: string;
  label: string;
}

export type SceneLayerIssue = { itemId: string; code: string; message: string };

export type SceneCheckReport = {
  issues: SceneLayerIssue[];
  layouts: {
    itemId: string;
    align?: FrameStyle["align"];
    cellPx?: number;
    /** Placed combatants without Show on screen, drawn as plain discs. */
    blankTokens?: number;
    displayText?: string;
    wholeBody?: boolean;
  }[];
};

export type PagedScreenSource =
  | { id: string; message?: never; scene?: never }
  | { message: string; id?: never; scene?: never };

export type ScreenSource =
  | PagedScreenSource
  | {
      scene: Scene;
      routing?: PlaybackRouting;
      supersedePlaybackId?: string;
      id?: never;
      message?: never;
    };

export interface PlaybackRouting {
  audioTarget: number;
  tracks: Record<string, number[]>;
  poster: boolean;
}

export interface PlaybackControl {
  op:
    | "play"
    | "pause"
    | "restart"
    | "seek"
    | "retry"
    | "stop"
    | "resumeAudio"
    | "takeover"
    | "cancel"
    | "calibrate"
    | "level"
    | "pan"
    | "mute"
    | "solo"
    | "trigger"
    | "duck"
    | "group"
    | "groupSeek"
    | "groupPause"
    | "stopCue"
    | "fadeIn"
    | "fadeOut";
  id?: string;
  seq?: number;
  sequences?: Record<number, number>;
  trackId?: string;
  value?: number;
  muted?: boolean;
  delayMs?: number;
}

export interface PlaybackGroup {
  id: string;
  name: string;
  mode: "playlist" | "together" | "cues";
  level: number;
  paused: boolean;
  positionMs: number;
  playlistDurationMs?: number;
  repeat?: boolean;
  duckMusic?: boolean;
}

export interface Playback {
  id: string;
  seq: number;
  sceneId: string;
  revision?: string | null;
  name: string;
  status: string;
  paused: boolean;
  stopped: boolean;
  hasAudio: boolean;
  interrupted: boolean;
  positionMs: number;
  seekMaxMs: number;
  master: number;
  duck: boolean;
  controller: string | null;
  audioGroups?: PlaybackGroup[];
  tracks: {
    id: string;
    groupId?: string;
    cueActive?: boolean;
    clipId: string;
    cutId: string;
    kind: string;
    name: string;
    /** Original layer number for a video with a duplicate name. */
    videoNumber?: number;
    /** A visible video can have no audio channel on this particular screen. */
    hasAudio: boolean;
    playlistStartMs?: number;
    level: number;
    pan: number;
    muted: boolean;
    solo: boolean;
    manual: boolean;
    /** Effective setting for both automatic and manual ducking. */
    lowerDuringCues: boolean;
    durationMs: number;
    fadeInMs: number;
    fadeOutMs: number;
  }[];
}

export type TableMark =
  | { kind: "ping" }
  | { kind: "ink"; path: [number, number][] }
  | { kind: "timer"; seconds: number };

export type ParticleSettings = {
  renderer: "particles";
  shape: "flake" | "glow" | "leaf";
  motion: "fall" | "rise" | "drift";
  density: number;
  size: number;
  speed: number;
  drift: number;
};
export type EffectDrawing = (
  | ParticleSettings
  | { renderer: "mist" | "vignette" | "artwork"; opacity: number }
) & { color?: string };
export type EffectLayer = EffectDrawing & { id: string; hidden?: boolean };
export type EffectRecipe = { version: 1 | 2 | 3; layers: EffectLayer[] };

export interface VisualCueGroup {
  id: string;
  name: string;
  mode: "individual" | "together";
}

/** Private scene definition. Only the host builds the smaller public effect. */
export interface VisualCue {
  id: string;
  groupId?: string;
  name: string;
  kind: VisualKind;
  recipe?: EffectRecipe;
  /** Weather intensity, 1–100. An omitted value uses the catalogue default. */
  strength?: number;
  /** Thunder only. Reduced motion always suppresses the flash. */
  flash?: boolean;
  color: string;
  durationMs: number;
  text?: string;
  placement?: "top" | "middle" | "bottom" | "left" | "right";
  sourceId?: string;
  layerId?: string;
  featureId?: string;
  center?: [number, number];
  radius?: number;
  icon?: "bell" | "alert" | "star";
  trackId?: string | null;
  cueEvent?: "show" | "turn" | null;
}

export type VisualCommand = {
  epoch: string;
  requestId: string;
  presentationId: string;
  acceptByMs: number;
  visualTargets: {
    target: number;
    revision: number;
    pairingRevision: number;
    seq: number;
    plays?: number[];
  }[];
} & (
  | ({
      action: "triggerVisual";
      visualOnly?: boolean;
      holdWeather?: boolean;
    } & ({ cueId: string } | { groupId: string }))
  | { action: "clearVisual"; cueId?: string }
  | { action: "clearVisual"; weather: true }
  | { action: "clearVisual"; groupId: string }
);

/** Target 0 addresses the approved set. All other targets name one display. */
export type CountdownAction = "start" | "pause" | "reset";

export type ScreenRequest = { target: number } & (
  | {
      action: "countdown";
      epoch: string;
      presentationId: string;
      countdown: {
        id: string;
        op: CountdownAction;
        acceptByMs: number;
        targets: { target: number; revision: number; seq: number }[];
      };
    }
  | VisualCommand
  | {
      action: "playback";
      presentationId?: string;
      epoch: string;
      revision: number;
      playback: PlaybackControl;
    }
  | { action: "stopAudio"; epoch: string }
  | { action: "status" }
  | { action: "cancelShow"; epoch: string; revision: number; proof?: string }
  | { action: "retryPaint"; epoch: string; revision: number }
  | ({ epoch: string; revision: number } & (
      | {
          action: "open" | "cancel" | "allow" | "deny" | "blank" | "testSound";
        }
      | { action: "disconnect"; proof?: string }
      | ({ action: "preview" } & ScreenSource)
      | ({ action: "show"; proof: string; fade?: boolean } & ScreenSource)
      | { action: "page"; page: number }
      | { action: "editLive"; sceneControls?: boolean }
      | { action: "beginTool"; tool: TableMark["kind"] | "pointer" }
      | { action: "readLive" }
      | {
          action: "pointer";
          sample:
            | { op: "send"; id: string; seq: number }
            | { op: "renew" | "release" };
          point: [number, number] | null;
          proof: string;
          mark?: TableMark;
          color?: string;
        }
      | {
          action: "updateLive" | "previewLive";
          sceneControls?: boolean;
          reviewProof?: string;
          sceneStep?: SceneStep;
          sceneChecks?: boolean;
          scene: Scene;
          proof: string;
          moving?: boolean;
          /** A timer can address just one TV while the map moves on all. */
          timer?: { target: number; proof: string };
        }
    ))
);

export type SceneStep = {
  id: string;
  kind: "start" | "previous" | "next" | "day";
};

export interface ScreenSummary {
  encounterIds?: string[];
  turnRosters?: Record<
    string,
    {
      names: string[];
      current: number | null;
      running?: boolean;
      canStart?: boolean;
      canNext?: boolean;
      canPrevious?: boolean;
    }
  >;
  canAdvanceDay?: boolean;
  retryPaint?: boolean;
  dateLabels?: Record<string, string>;
  countdownSeq?: number;
  countdowns?: {
    id: string;
    number: number;
    durationMs: number;
    remainingMs: number;
    untilMs: number | null;
  }[];
  /** One committed Show, including the TVs without their own soundtrack. */
  presentationId?: string;
  visualBusy?: boolean;
  visualSeq: number;
  keepVisuals?: boolean;
  visualFailures?: {
    id: string;
    requestId: string;
    seq: number;
    sound?: boolean;
  }[];
  visualReceipts?: {
    id: string;
    seq: number;
    requestId: string;
    state: "painted" | "missed" | "cleared";
  }[];
  /** Present even when empty on displays supporting independent cue playback. */
  activeVisuals?: {
    id: string;
    seq: number;
    /** Present only when this occurrence was started by Play all. */
    groupId?: string;
    requestId: string;
    painted: boolean;
    remainingMs?: number;
  }[];
  visualCueGroups?: VisualCueGroup[];
  visualCues?: (VisualCue & {
    speaker?: boolean;
    unavailableSound?: string;
    unavailableVisual?: string;
  })[];
  visualResult?: {
    requestId: string;
    state: "pending" | "painted" | "missed" | "cleared";
  };
  mediaShow?: string;
  playback?: Playback;
  pendingPlayback?: {
    id: string;
    sceneId?: string;
    name: string;
    status: string;
  };
  playbackError?: string;
  mediaCapabilities?: {
    audio: boolean;
    video: boolean;
    avcMain31?: boolean;
    avcHigh40?: boolean;
    reducedMotion: boolean;
  };
  calibration?: { volume: number; muted: boolean; delayMs: number };
  /** A receiver can confirm Blank while its window is in the background. */
  background?: boolean;
  /** Per receiver. Audio receipts are independent of picture confirmation. */
  soundTest?:
    | "unsupported"
    | "ready"
    | "buffering"
    | "playing"
    | "blocked"
    | "timedOut"
    | "failed"
    | "finished"
    | "interrupted";
  motionFrame?: boolean;
  tableMarks?: boolean;
  fades?: boolean;
  pairingRevision?: number;
  lastPaint?: {
    revision: number;
    sceneId: string | null;
    title: string | null;
    variant: string | null;
  } | null;
  liveEligibility?: "ready" | "wholeBody" | "poster" | null;
  dimensions?: [number, number] | null;
  sceneId?: string | null;
  variant?: string | null;
  lastConfirmed?: string | null;
  failed?: boolean;
  target: number;
  revision: number;
  phase: "idle" | "pairing" | "pending" | "connected" | "closing";
  display:
    | "offline"
    | "blank"
    | "background"
    | "sending"
    | "showing"
    | "clearing"
    | "expired"
    | "mixed";
  title: string | null;
  page: number;
  pages: number;
}

export interface ScreenStatus extends ScreenSummary {
  supersedePlayback?: boolean;
  sceneControls?: boolean;
  sceneSteps?: boolean;
  sceneChecks?: boolean;
  editRejected?: SceneLayerIssue;
  nowMs?: number;
  groupRevision?: number;
  epoch: string;
  phrase: string | null;
  screens: ScreenSummary[];
  expiredTargets: number[];
  /** Only the controller asking for a preview gets its private copy. */
  preview?: {
    reviewRequired?: boolean;
    title: string;
    text: string;
    wholeBody: boolean;
    proof: string;
    data?: string;
    current?: Record<number, string>;
  };
  live?: Scene;
  /** GM-only permission for the next edit of this particular display revision. */
  liveProof?: string;
  toolProof?: string;
  cancelledRevision?: number;
}

export interface HostStatus {
  port: number;
  code: string;
  /** `ip:port` pairs players can type if discovery fails. */
  addresses: string[];
  /** Whether the host has any address on a network right now. Absent, like
   *  the next one, from hosts that read their addresses only once. */
  onNetwork?: boolean;
  /** Set for ten minutes after the address players were told first is gone:
   *  how many people were connected then, and how many have connected since. */
  addressChange?: { people: number; connected: number } | null;
  /** mDNS name browsers can open instead of an IP, when announced. */
  hostName: string | null;
  players: TablePlayer[];
  announceError: string | null;
  /** Element currently shown, if any. */
  spotlight: string | null;
  /** Who it is shown to (a roster key), or null for everyone. Absent from
   *  hosts older than per-person spotlights. */
  spotlightTo?: string | null;
  /** Who is at the table, as everyone there sees it. */
  roster: RosterEntry[];
  /** Whether players may message each other (the host panel's switch). */
  messageRules?: MessageRules;
  /** Whether the table is listed on the network (the host panel's switch).
   *  Absent from hosts older than the switch, which always list it. */
  broadcast?: boolean;
  /** The minigames switches, what is on offer and every open room. Absent
   *  from hosts older than minigames. */
  gameRules?: GameRules;
  gameCatalogue?: GameInfo[];
  gameRooms?: GameRoom[];
  /** The pause and Ask the table. Absent from hosts older than them. */
  safety?: HostSafety;
  /** The open roll requests. Absent from hosts older than them. */
  rolls?: RollRequest[];
  /** Whether the table could be resumed after a crash. Absent from hosts
   *  older than resuming. */
  resumable?: boolean;
  /** False when players would have to join again by hand after that, because
   *  this computer has nowhere safe to keep the key they know it by. */
  playersReturn?: boolean;
  /** Resumed on another port than before, so browsers need the new address. */
  portChanged?: boolean;
  /** Whether the hosting computer is kept from sleeping. */
  awake?: { state: "on" | "off" | "unavailable"; onBattery: boolean };
}

/** A table that went down while hosting (`src-tauri/src/table/recovery.rs`). */
export interface GoneTable {
  startedAt: string;
  /** When it was last known to be running. */
  lastSeen: string;
  /** False when players' devices will not recognise it once resumed. */
  playersReturn?: boolean;
}

export interface FoundTable {
  endpoints: string[];
  id: string;
  name: string;
  system: string | null;
  addresses: string[];
  /** An unlisted table whose GM is connecting a screen. For TVs' lists only. */
  screensOnly?: boolean;
}

export interface TableInfo {
  mapFogV1?: boolean;
  /** Missing on a host that does not know secrets: it could reveal one. */
  secretsV1?: boolean;
  /** The host keeps private relations from players. Missing on older ones. */
  relationsV1?: boolean;
  /** The host keeps a quest's status from its players. */
  questStatusV1?: boolean;
  /** The host keeps a party stash that a GM's device can edit. */
  partyStashV1?: boolean;
  /** The host can search the text of the shared pages. */
  searchV1?: boolean;
  liveProtocol?: string | null;
  playbackRevision?: number | null;
  name: string;
  system: string | null;
  calendar: unknown;
  version: number;
  /** The campaign's paired players by id, for naming a sheet's owner. */
  players: PlayerName[];
  /** Broadcast: a new device may sit down without the code. */
  open?: boolean;
  /** New each time hosting starts. Missing on older hosts. */
  run?: string | null;
  /** The same for as long as this host serves this campaign. */
  table?: string | null;
}

export interface PlayerName {
  id: string;
  name: string;
}

/** An authorized update from the table WebSocket. */
export interface TableChange {
  playerId?: string | null;
  /** The recipient's exact name, sent on the first frame and on identity changes. */
  playerName?: string;
  delta?: {
    reset: boolean;
    upserts: ElementSummary[];
    removed: string[];
    /** The version of each upserted page, as opening it gives. */
    versions?: Record<string, string>;
    /** How the versions were made; only those of one scheme compare. */
    scheme?: number;
  };
  /** The party stash as this player may see it, whenever that changed. */
  stash?: SharedStash;

  version: number;
  /** The GM stopped hosting; leave the table. */
  closed: boolean;
  /** Element the GM is showing everyone, if any. */
  spotlight: string | null;
  /** Grows on every spotlight change. */
  spotlightSeq: number;
  /** Whether this device counts as a GM right now; the host can grant or
   *  revoke that while we are connected. */
  gm: boolean;
  /** For a GM's device: what changed on the host since our version. */
  changes: DiskChanges | null;
  /** Who is at the table; absent when it has not changed. */
  roster?: RosterEntry[];
  /** The host's clock (Unix ms) when a frame with the roster was sent. */
  serverTime?: number;
  /** Sent with the roster: which entry is the device receiving the frame. */
  you?: string;
  /** Sent with `you`: the seat's identity epoch, for message commands. */
  epoch?: number;
  /** This person's conversations: the whole set, or what changed. */
  chats?: Chats;
  /** Answers to this socket's sends. */
  acks?: ChatAck[];
  /** Who is typing to this person now. */
  typing?: string[];
  /** Who else is writing in the general conversation (`with: "general"`,
   *  everyone at the table). Absent from hosts older than it. */
  generalTyping?: string[];
  /** Whether players may message each other. */
  messageRules?: MessageRules;
  /** The hosting window's message frames: the hub revision they show. */
  revision?: number;
  /** The minigames: the GM's switches and every open room, whenever any
   *  of it changed. Players only. */
  games?: GamesFrame;
  /** Answers to this socket's game commands. */
  gameAcks?: GameAck[];
  /** The plugins switched on for this player: on the first frame and
   *  whenever the GM changes the set. Players only. */
  plugins?: SharedPlugin[];
  /** The theory board as this player may see it: on the first frame and
   *  whenever that view changes. */
  theories?: TheoryFrame;
  /** The pause, its button and the agreed list: on the first frame and on
   *  every change. Hosts older than the safety tools never send it. */
  safety?: SafetyFrame;
  /** Ask the table's round; `review` only on a GM's device. */
  safetyRound?: { open: string | null; review?: SafetyEntry[] };
  /** Answers to this socket's `safetyAnswer` commands. */
  safetyAcks?: { submission: string; error?: string }[];
  /** This viewer's part of the roll requests: on the first frame and when
   *  it changes. Hosts older than them never send it. */
  rolls?: RollsFrame;
  /** Answers to this socket's `rollAnswer` commands. */
  rollAcks?: { submission: string; error?: string }[];
}

// ---- Roll requests -----------------------------------------------------------
// Mirrors src-tauri/src/table/share/rolls.rs and table/server/rolls.rs.

/** Who sees the results, besides the GM. */
export type RollSees = "player" | "everyone" | "hidden";
export type RollMode = "normal" | "advantage" | "disadvantage";

export interface RollResult {
  total: number;
  /** Typed in from real dice, rather than rolled by the host. */
  typed: boolean;
  rolls?: number[];
  /** The die that counted, with advantage or disadvantage. */
  kept?: number;
  modifier: number;
  mode: RollMode;
}

/** A request as a GM's window has it. */
export interface RollRequest {
  id: string;
  /** The encounter this is the initiative for. */
  encounter: string | null;
  label: string;
  dice: string;
  sees: RollSees;
  /** The number the GM hopes to see reached. Players never get it. */
  needed: number | null;
  targets: RollTarget[];
}

export interface RollTarget {
  id: string;
  /** The combatant asked for, and the initiative it had then. */
  row: string | null;
  had: number | null;
  person: string;
  personName: string;
  character: string | null;
  name: string;
  modifier: number;
  /** Their app can answer. */
  ready: boolean;
  /** The character changed hands, or the device became someone else. */
  gone: boolean;
  used: boolean;
  result: RollResult | null;
}

/** A request, as whoever was asked receives it. */
export interface MyRoll {
  request: string;
  target: string;
  initiative: boolean;
  label: string;
  name: string | null;
  dice: string;
  modifier: number;
  sees: RollSees;
  answered: boolean;
  /** How many answers the host has taken for it. */
  answers?: number;
  fixed: boolean;
  result?: RollResult;
}

export interface SharedRoll {
  id: string;
  label: string;
  name: string;
  total: number;
  typed: boolean;
}

export interface RollsFrame {
  mine: MyRoll[];
  shared: SharedRoll[];
  /** Everything, on a GM's device only. */
  gm?: RollRequest[];
}

/** Someone the GM can ask. */
export interface RollCandidate {
  character: string | null;
  name: string;
  person: string;
  personName: string;
  ready: boolean;
}

export type RollAction =
  | {
      do: "ask";
      encounter?: string;
      label?: string;
      dice?: string;
      sees?: RollSees;
      needed?: number | null;
      who: {
        character?: string | null;
        person?: string;
        row?: string;
        had?: number | null;
      }[];
    }
  | { do: "again"; request: string; target: string }
  | { do: "use"; request: string; rolls: { target: string; total: number }[] }
  | { do: "close"; request: string };

// ---- Safety ------------------------------------------------------------------
// Mirrors src-tauri/src/storage/safety.rs, table/share/safety.rs and
// table/server/safety.rs. None of it ever names who asked for a pause.

export interface SafetyFrame {
  pauseEnabled: boolean;
  pause: { id: string } | null;
  /** People who could press the button right now. */
  canPause: number;
  /** Whether this device is given the agreed list. */
  listed: boolean;
  lines: string[];
  veils: string[];
}

export interface SafetyEntry {
  id: string;
  text: string;
}

export type SafetyList = "lines" | "veils";

/** The GM's settings, as the Safety panel edits them. */
export interface SafetySettings {
  pause: boolean;
  lines: SafetyEntry[];
  veils: SafetyEntry[];
  /** Entries in `campaign.json` that cannot be read. */
  unreadable: number;
  /** The setting is not an object: edits are refused until it is repaired. */
  broken: boolean;
}

export type SafetyEdit =
  | { do: "pause"; on: boolean }
  | { do: "add"; list: SafetyList; text: string }
  | { do: "edit"; id: string; text: string }
  | { do: "move"; id: string; to: SafetyList }
  | { do: "remove"; id: string };

/** What a GM's window knows of the pause and of Ask the table. */
export interface HostSafety {
  pause: { id: string } | null;
  canPause: number;
  /** The open round's id. */
  round: string | null;
  review: SafetyEntry[];
}

export type SafetyRoundAction =
  | { do: "open" }
  | { do: "close"; id: string }
  | {
      do: "accept";
      campaignId: string;
      id: string;
      list: SafetyList;
      text: string;
    }
  | { do: "discard"; id: string };

// ---- Plugins ---------------------------------------------------------------
// Mirrors src-tauri/src/storage/plugins.rs and src-tauri/src/table/share/plugins.rs.

/** Who a plugin is switched on for. */
export type PluginAudience = "off" | "everyone" | "gm" | "players";

/** A built-in plugin and its audience in the open campaign. */
export interface PluginSetting {
  id: string;
  name: string;
  description: string;
  audience: PluginAudience;
}

/** A plugin as a seated player hears of it. */
export interface SharedPlugin {
  id: string;
  name: string;
}

// ---- Minigames at the table ------------------------------------------------
// Mirrors src-tauri/src/table/server/games.rs.

/** The GM's switches: minigames on or off, and which games are offered. */
export interface GameRules {
  enabled: boolean;
  games: string[];
}

/** A game on offer. */
export interface GameInfo {
  id: string;
  name: string;
  blurb: string;
  /** Players it takes: `min..=max`. One and one is a solo game. */
  min: number;
  max: number;
}

export type GameOutcome =
  | { kind: "win"; seat: number }
  | { kind: "draw" }
  | { kind: "lost" }
  | { kind: "abandoned"; by: string };

/** A room as every device sees it. */
export interface GameRoom {
  id: string;
  game: string;
  /** Who opened it (a roster key). */
  creator: string;
  /** Roster keys in seat order. */
  seats: string[];
  phase: "waiting" | "playing" | "over";
  /** Whose move, by seat, while playing. */
  turn?: number;
  outcome?: GameOutcome;
  /** Seats the game waits for while nobody has the turn (not yet ready
   *  in Battleships). */
  awaits?: number[];
  /** Seats out of a game still under way (no dice left in Liar's Dice). */
  out?: number[];
  /** The board, once started; its shape is the game's own. */
  state?: unknown;
  /** Sockets looking at this room right now. */
  watching: number;
  /** Grows on every change. */
  seq: number;
  /** Unix ms, host clock. */
  updatedAt: number;
}

export interface GamesFrame {
  rules: GameRules;
  catalogue: GameInfo[];
  rooms: GameRoom[];
}

export interface GameAck {
  clientId: string;
  room?: string;
  error?: string;
}

/** One message. Mirrors `ChatMessage` in src-tauri/src/table/server/messages.rs. */
export interface ChatMessage {
  id: string;
  /** Counts within the conversation only. */
  seq: number;
  from: string;
  text: string;
  /** Unix ms, host clock. */
  at: number;
  /** Only on the sender's own copies. */
  clientId?: string;
  /** An invitation to a game room, shown with a Join button. */
  invite?: { room: string; game: string };
}

export interface ChatConversation {
  cid: string;
  with: string;
  messages: ChatMessage[];
  seenByMe: number;
  seenByThem: number;
  /** Messages from them not yet seen, counted by the host. */
  unread: number;
  /** This person has muted it, on all their devices. */
  muted?: boolean;
  ended?: boolean;
  trimmed?: boolean;
}

export interface Chats {
  snapshot?: boolean;
  conversations: ChatConversation[];
}

export interface ChatAck {
  clientId: string;
  id?: string;
  cid?: string;
  seq?: number;
  error?: string;
  retryAfter?: number;
}

export interface MessageRules {
  playersMayMessage: boolean;
  /**
   * What the Chat plugin leaves this person able to do, on frames from
   * the table: chat with anyone, with their own side only (the GMs, or
   * the players), or not at all. Absent means "all".
   */
  chat?: "all" | "side" | "off";
}

/** A message or game command a device sends on its live socket. */
export type TableCommand =
  | {
      t: "send";
      epoch: number;
      to: string;
      cid?: string;
      clientId: string;
      text: string;
    }
  | { t: "typing"; epoch: number; to: string; on: boolean }
  | { t: "seen"; epoch: number; cid: string; seq: number }
  | { t: "mute"; epoch: number; cid: string; on: boolean }
  | { t: "invite"; epoch: number; clientId: string; to: string; room: string }
  | { t: "gameCreate"; epoch: number; clientId: string; game: string }
  | { t: "gameJoin"; epoch: number; clientId: string; room: string }
  | { t: "gameStart"; epoch: number; clientId: string; room: string }
  | { t: "gameLeave"; epoch: number; clientId: string; room: string }
  | { t: "gameClose"; epoch: number; clientId: string; room: string }
  | {
      t: "gameMove";
      epoch: number;
      clientId: string;
      room: string;
      move: unknown;
    }
  | { t: "gameWatch"; epoch: number; room: string | null }
  | { t: "safetyPause"; epoch: number }
  | { t: "safetyResume"; epoch: number; id: string }
  | {
      t: "safetyAnswer";
      epoch: number;
      round: string;
      submission: string;
      entries: string[];
    }
  | {
      t: "rollAnswer";
      epoch: number;
      request: string;
      target: string;
      submission: string;
      reply:
        | { how: "typed"; total: number; after: number }
        | { how: "roll"; modifier: number; mode: RollMode };
    };

/**
 * What a player sends to write or change a note of their own at the table.
 * Mirrors `NoteInput` in `src-tauri/src/table/share.rs`.
 */
export interface NoteInput {
  name: string;
  body: string;
  /** Share with everyone at the table, or take it back; absent keeps it. */
  shared?: boolean;
  /** The `version` the edit started from; absent overwrites. */
  baseVersion?: string;
}

export interface TableSession {
  address: string;
  playerName: string;
  /** Set when the GM has paired this device with a player. */
  playerId: string | null;
  /** True when no code was needed because the device was known. */
  recognized: boolean;
  /** This device belongs to a GM: the GM screen, fed from the table. */
  gm: boolean;
  info: TableInfo;
}

// ---- Secrets (src-tauri/src/storage/secrets.rs) ------------------------------

/** Who learned a secret: everyone at the table, or players by id. */
export type Learners = "party" | string[];

export type SecretOp =
  | { type: "setTitle"; title: string }
  | {
      type: "putSource";
      row: string;
      element?: string;
      note?: string;
      closed?: boolean;
    }
  | { type: "removeSource"; row: string }
  | {
      type: "learn";
      row: string;
      by: Learners;
      session?: string;
      via?: string;
      /** From the preview the GM was shown. Without it nothing is sent. */
      approve?: string;
    }
  | { type: "send"; rows: string[]; approve: string }
  | { type: "unlearn"; row: string };

export interface SecretPreview {
  title: string | null;
  /** Missing when there is nothing to send, or not to everyone named. */
  approve: string | null;
  copies: { to: string[]; body: string }[];
}
