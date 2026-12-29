/**
 * Building campaign elements out of a PDF.
 *
 * The Rust side turns the file into plain text per page. This module cuts
 * that text into chunks the model can hold, asks it for the elements each
 * chunk describes as JSON, merges what comes back across chunks and against
 * the campaign, and finally writes the ones the GM ticked as Markdown files
 * linked by id. Nothing touches disk until `writeProposals`.
 *
 * A scanned book has no text to cut. Its pages go to the model as pictures
 * instead: the Rust side slices the PDF into runs of a few pages and each run
 * is sent as a document the model reads visually. It can also write out what
 * each page says, which is kept beside the PDF so the assistant can read the
 * book later without paying for it again.
 *
 * Uses the assistant's key, model and effort; an import is just a batch of
 * model calls with the same client the chat uses.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { bookFields, characterEvidence } from "./book-fields";
import type { Row } from "./character-draft";
import { matchWords } from "./match-key";

import { createClient, describeError } from "@/features/agent/agent";
import {
  addGmText,
  gmTextRefusal,
  playersCanOpen,
} from "@/features/bible/gm-text";
import {
  PRICING,
  type Effort,
  type TurnUsage,
} from "@/features/agent/agent-settings";
import { rulesOf } from "@/features/templates/rulesets";
import { templateFor } from "@/features/templates/templates";
import { storage } from "@/lib/tauri";
import {
  ELEMENT_KINDS,
  elementHref,
  extraOf,
  type CampaignMeta,
  type Element,
  type ElementSummary,
  type PdfText,
} from "@/lib/types";

// ---- Options -----------------------------------------------------------------

/** Kinds a book usually describes. Play kinds (arcs, sessions, journals) and
 *  maps/documents are the GM's own and are never proposed. */
export const IMPORTABLE_KINDS = [
  "character",
  "faction",
  "creature",
  "location",
  "item",
  "quest",
  "event",
  "lore",
] as const;

export type ImportableKind = (typeof IMPORTABLE_KINDS)[number];

export interface ImportOptions {
  kinds: ImportableKind[];
  /** Keep the PDF itself as a Document element and cite it from each body. */
  attachDocument: boolean;
  /** 1-based inclusive page range; undefined means the whole file. */
  from?: number;
  to?: number;
  /** A line from the GM about what the book is and what to look for. */
  guidance: string;
  /** Send the pages as pictures rather than their text. Undefined means
   *  decide from the file: pictures when it looks scanned. */
  readPages?: boolean;
  /** When reading pictures, also have the model write out each page's text
   *  and keep it beside the Document. */
  keepText: boolean;
}

export const DEFAULT_OPTIONS: ImportOptions = {
  kinds: [...IMPORTABLE_KINDS],
  attachDocument: true,
  guidance: "",
  keepText: true,
};

/** Hardly any text came out: pictures of pages rather than text. */
export function isScanned(text: PdfText): boolean {
  const emptyShare = text.pages.length
    ? text.emptyPages / text.pages.length
    : 0;
  return text.chars < 200 || emptyShare > 0.8;
}

/** Whether a run over `source` reads pictures: the GM's choice, else what
 *  the file looks like. Only a PDF has pages to picture. */
export function readsPictures(
  options: ImportOptions,
  source: { kind: "pdf" | "text"; text: PdfText },
): boolean {
  if (source.kind !== "pdf") return false;
  return options.readPages ?? isScanned(source.text);
}

// ---- Chunking -----------------------------------------------------------------

/** ~12k tokens of text per call: big enough that a chapter stays together,
 *  small enough that the answer fits in one reply. */
export const CHUNK_CHARS = 48_000;

/** Pages per call when reading pictures. A scanned page is a couple of
 *  thousand tokens to look at and up to a thousand to transcribe, so a dozen
 *  keeps the reply well inside one message. */
export const PAGES_PER_CALL = 12;

interface ChunkBase {
  index: number;
  firstPage: number;
  lastPage: number;
}

/** A run of pages' text, each page labelled so the model can cite it. */
export interface TextChunk extends ChunkBase {
  kind: "text";
  text: string;
}

/** A run of pages of the PDF at `path`, sent as pictures. */
export interface PagesChunk extends ChunkBase {
  kind: "pages";
  path: string;
}

export type Chunk = TextChunk | PagesChunk;

/** Cuts pages `first`..`last` (1-based, inclusive) of the PDF at `path`
 *  into runs of `PAGES_PER_CALL`. */
export function chunkPageRange(
  path: string,
  first: number,
  last: number,
): PagesChunk[] {
  const chunks: PagesChunk[] = [];
  for (let from = first; from <= last; from += PAGES_PER_CALL) {
    chunks.push({
      index: chunks.length,
      kind: "pages",
      path,
      firstPage: from,
      lastPage: Math.min(from + PAGES_PER_CALL - 1, last),
    });
  }
  return chunks;
}

/** Two halves of a pages chunk that was too large to send, or null when it
 *  is a single page and cannot shrink. */
export function splitChunk(chunk: PagesChunk): [PagesChunk, PagesChunk] | null {
  if (chunk.lastPage <= chunk.firstPage) return null;
  const mid = Math.floor((chunk.firstPage + chunk.lastPage) / 2);
  return [
    { ...chunk, lastPage: mid },
    { ...chunk, firstPage: mid + 1 },
  ];
}

/** Cuts the pages into chunks of whole pages, labelling each page so the
 *  model can cite where it found something. A page longer than a chunk is
 *  split on its own. */
export function chunkPages(pdf: PdfText): TextChunk[] {
  const chunks: TextChunk[] = [];
  let buf: string[] = [];
  let bufChars = 0;
  /** First and last page with text in the buffer. */
  let first = pdf.firstPage;
  let last = pdf.firstPage;
  let page = pdf.firstPage;

  const push = (text: string) => {
    if (buf.length === 0) first = page;
    last = page;
    buf.push(`[Page ${page}]\n${text}`);
    bufChars += text.length;
  };
  const flush = () => {
    if (buf.length === 0) return;
    chunks.push({
      index: chunks.length,
      kind: "text",
      firstPage: first,
      lastPage: last,
      text: buf.join("\n\n"),
    });
    buf = [];
    bufChars = 0;
  };

  for (const raw of pdf.pages) {
    const text = raw.trim();
    if (text) {
      if (text.length > CHUNK_CHARS) {
        flush();
        for (let i = 0; i < text.length; i += CHUNK_CHARS) {
          push(text.slice(i, i + CHUNK_CHARS));
          flush();
        }
      } else {
        if (bufChars + text.length > CHUNK_CHARS) flush();
        push(text);
      }
    }
    page += 1;
  }
  flush();
  return chunks;
}

// ---- Cost ---------------------------------------------------------------------

/** Rough tokens for a run of English prose. */
export function estimateTokens(chars: number): number {
  return Math.ceil(chars / 3.6);
}

/** Order-of-magnitude cost of one pass over `chars` of text. Output is
 *  assumed to be a quarter of the input, which extraction tends to be. */
export function estimateImportCostUsd(
  chars: number,
  chunkCount: number,
  model: string,
): number | null {
  const p = PRICING[model];
  if (!p) return null;
  const input = estimateTokens(chars) + chunkCount * PROMPT_OVERHEAD_TOKENS;
  const output = estimateTokens(chars) / 4;
  return (input * p.input + output * p.output) / 1_000_000;
}

/** What a page costs to look at: the picture plus whatever text layer it
 *  has, per Anthropic's guidance of 1,500–3,000 tokens a page. */
const PAGE_INPUT_TOKENS = 2_500;
/** Elements drawn from a page, as output. */
const PAGE_OUTPUT_TOKENS = 250;
/** Writing a page's text out as well. */
const PAGE_TRANSCRIPT_TOKENS = 800;

/** Order-of-magnitude cost of reading `pages` pages as pictures. */
export function estimateScanCostUsd(
  pages: number,
  chunkCount: number,
  model: string,
  keepText: boolean,
): number | null {
  const p = PRICING[model];
  if (!p) return null;
  const input = pages * PAGE_INPUT_TOKENS + chunkCount * PROMPT_OVERHEAD_TOKENS;
  const output =
    pages * (PAGE_OUTPUT_TOKENS + (keepText ? PAGE_TRANSCRIPT_TOKENS : 0));
  return (input * p.input + output * p.output) / 1_000_000;
}

const PROMPT_OVERHEAD_TOKENS = 1_200;

// ---- The model call -------------------------------------------------------------

const ProposalSchema = z.object({
  kind: z.enum(IMPORTABLE_KINDS),
  name: z.string().min(1).max(200),
  summary: z.string().max(400).optional().default(""),
  tags: z.array(z.string().min(1).max(60)).max(8).optional().default([]),
  body: z.string().max(20_000).optional().default(""),
  pages: z.array(z.number().int().min(1)).max(40).optional().default([]),
  fields: z.record(z.string(), z.unknown()).optional(),
});

const ReplySchema = z.object({
  elements: z.array(ProposalSchema).max(200),
  /** Page number → the page's text, when the pages were read as pictures
   *  and the GM asked to keep their text. */
  text: z.record(z.string(), z.string()).optional(),
});

export type RawProposal = z.infer<typeof ProposalSchema> & {
  characterRows?: Row[];
};

/** Text the model read off pages, by page number. */
export type PageText = Record<number, string>;

export interface Reply {
  elements: RawProposal[];
  text: PageText;
}

const STATBLOCK_HINT =
  'For a creature in a D&D 5e book, also return fields.statblock as { size, type, alignment, ac, acNote, hp, hpFormula, speed, abilities: { str, dex, con, int, wis, cha } (scores), saves, skills, vulnerabilities, resistances, immunities, conditionImmunities, senses, languages (strings), cr (such as "1/4" or "5"), traits/actions/bonusActions/reactions/legendary: [{ name, text }] }. Leave out anything the text does not give.';

/** The instructions every chunk is read under; stable so the API caches it.
 *  `pictures` is whether the pages come as a PDF to look at rather than as
 *  labelled text. */
export function systemPromptFor(
  campaign: CampaignMeta,
  options: ImportOptions,
  pictures = false,
): string {
  const dnd5e = rulesOf(campaign) === "dnd5e";
  const transcribe = pictures && options.keepText;
  const kinds = ELEMENT_KINDS.filter((k) =>
    (options.kinds as string[]).includes(k.id),
  )
    .map((k) => `${k.id} (${k.label.toLowerCase()})`)
    .join(", ");
  return [
    "You read tabletop RPG books (adventure modules, setting guides, bestiaries, rulebooks) for a game master and pull out the things a campaign manager should know about, as structured data.",
    "",
    `## The campaign`,
    `Name: ${campaign.name}${campaign.system ? ` · System: ${campaign.system}` : ""}`,
    options.guidance.trim()
      ? `The GM says about this book: ${options.guidance.trim()}`
      : null,
    "",
    "## Your answer",
    "Reply with one JSON object and nothing else, no prose, no code fence:",
    transcribe
      ? '{ "elements": [ { "kind": "...", "name": "...", "summary": "...", "tags": ["..."], "body": "...", "pages": [12, 13] } ], "text": { "12": "...", "13": "..." } }'
      : '{ "elements": [ { "kind": "...", "name": "...", "summary": "...", "tags": ["..."], "body": "...", "pages": [12, 13] } ] }',
    "",
    pictures
      ? "The pages come as a PDF of scanned pages to read visually. The message with it says which page of the book its first page is; number the rest from there."
      : null,
    transcribe
      ? "- text is every page's full text as it reads, keyed by book page number: reading order, columns joined into one flow, headings and paragraphs kept as plain lines, tables as simple rows. Leave out running headers, footers and page numbers. Leave out a page that is only art."
      : null,
    `- kind is one of: ${kinds}. Skip anything that fits none of them.`,
    "- name is the proper name as the book writes it (not a description). One element per named thing; a place inside a place is its own location.",
    "- summary is one sentence, GM-facing, for a review list.",
    "- tags: up to five short lower-case words (a region, a role, a theme). Optional.",
    "- body is Markdown for the GM's notes: two to six short paragraphs or bullet lists that paraphrase what the book says about the thing: who or what it is, what it wants or does, how it connects to other things named in the text, and any hooks or secrets. Use ## headings only when the text clearly has sections. Paraphrase, do not copy passages; stat tables and rules text belong in the book, not here. Mention other elements by their exact names in plain text so they can be linked afterwards.",
    pictures
      ? "- pages: the book page numbers where the thing is described."
      : "- pages: the page numbers (from the [Page N] labels) where the thing is described.",
    "- Never invent facts. If the text says little, say little. Leave out things that are only mentioned in passing with nothing said about them.",
    "- Skip tables of contents, indexes, legal text, credits and generic rules.",
    "- If this part of the text introduces the book's premise as a whole (an adventure's background, a region's overview), include one lore element named after the book or region that sums it up.",
    dnd5e ? `- ${STATBLOCK_HINT}` : null,
    "- Only return fields for the statblock case above; otherwise omit fields.",
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
}

/** Pulls the outermost JSON object out of a reply, tolerating fences and chatter. */
export function parseReply(text: string): Reply {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) {
    throw new Error("the reply contained no JSON object");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error("the reply was not valid JSON");
  }
  const result = ReplySchema.safeParse(parsed);
  if (!result.success) {
    const first = result.error.issues[0];
    throw new Error(
      `the reply did not match the expected shape (${first?.path.join(".") ?? "?"}: ${first?.message ?? "?"})`,
    );
  }
  const pageText: PageText = {};
  for (const [page, body] of Object.entries(result.data.text ?? {})) {
    const n = Number.parseInt(page, 10);
    if (Number.isInteger(n) && n >= 1 && body.trim()) pageText[n] = body.trim();
  }
  return {
    elements: result.data.elements.map((p) => ({
      ...p,
      fields: bookFields(p.kind, p.fields),
      characterRows:
        p.kind === "character" && p.fields?.sheet
          ? characterEvidence(p.fields.sheet, p.pages[0] ?? 0)
          : undefined,
    })),
    text: pageText,
  };
}

const MAX_TOKENS = 16_000;
/** Room for a dozen pages' transcripts on top of the elements. */
const MAX_TOKENS_PICTURES = 32_000;

export interface ChunkCallOptions {
  client: Anthropic;
  model: string;
  effort: Effort;
  system: string;
  signal?: AbortSignal;
}

/** A pages chunk too large for one request even as its own PDF; the caller
 *  splits it and tries again. */
export class ChunkTooLargeError extends Error {
  constructor(public readonly chunk: PagesChunk) {
    super(
      `pages ${chunk.firstPage}–${chunk.lastPage} are too large to send in one call`,
    );
    this.name = "ChunkTooLargeError";
  }
}

/** The user turn for a chunk: labelled text, or the page range as a PDF. */
async function chunkContent(
  chunk: Chunk,
): Promise<Anthropic.Beta.BetaContentBlockParam[]> {
  const range = `Pages ${chunk.firstPage}–${chunk.lastPage} of the book`;
  if (chunk.kind === "text") {
    return [
      {
        type: "text",
        text: `${range} follow. Return the elements they describe as JSON.\n\n${chunk.text}`,
      },
    ];
  }
  const slice = await storage.sliceDocumentPages(
    chunk.path,
    chunk.firstPage,
    chunk.lastPage,
  );
  if (slice.data === null) throw new ChunkTooLargeError(chunk);
  return [
    {
      type: "document",
      source: {
        type: "base64",
        media_type: "application/pdf",
        data: slice.data,
      },
    },
    {
      type: "text",
      text: `${range} are attached as a PDF; its first page is page ${chunk.firstPage} of the book. Return the elements they describe as JSON.`,
    },
  ];
}

/** One chunk → the model → proposals. Throws on API or parse failure. */
export async function extractFromChunk(
  chunk: Chunk,
  opts: ChunkCallOptions,
): Promise<{ proposals: RawProposal[]; text: PageText; usage: TurnUsage }> {
  const supportsFallback = !opts.model.includes("haiku");
  const content = await chunkContent(chunk);
  const stream = opts.client.beta.messages.stream(
    {
      model: opts.model,
      max_tokens: chunk.kind === "pages" ? MAX_TOKENS_PICTURES : MAX_TOKENS,
      output_config: { effort: opts.effort },
      system: [
        {
          type: "text",
          text: opts.system,
          cache_control: { type: "ephemeral" },
        },
      ],
      messages: [{ role: "user", content }],
      ...(supportsFallback
        ? {
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default" as const,
          }
        : {}),
    },
    { signal: opts.signal },
  );
  const message = await stream.finalMessage();
  const usage: TurnUsage = {
    input: message.usage.input_tokens ?? 0,
    output: message.usage.output_tokens ?? 0,
    cacheRead: message.usage.cache_read_input_tokens ?? 0,
    cacheWrite: message.usage.cache_creation_input_tokens ?? 0,
    calls: 1,
  };
  if (message.stop_reason === "refusal") {
    throw new Error("the model declined this part of the text");
  }
  if (message.stop_reason === "max_tokens") {
    throw new Error("the reply for this part was too long to finish");
  }
  const text = message.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
  const reply = parseReply(text);
  return { proposals: reply.elements, text: reply.text, usage };
}

// ---- Merging -------------------------------------------------------------------

export interface Proposal {
  /** kind + normalised name; stable across chunks. */
  key: string;
  kind: ImportableKind;
  name: string;
  summary: string;
  tags: string[];
  body: string;
  pages: number[];
  fields?: Record<string, unknown>;
  characterRows?: Row[];
  ambiguous?: boolean;
  /** An element of this kind and name already exists: writing appends. */
  existingId: string | null;
  /** Players can open the page it appends to. The section is kept out of
   *  the part they read, and the GM is told before ticking. */
  sharedTarget?: boolean;
  selected: boolean;
}

export function normaliseName(name: string): string {
  const key = matchWords(name.replace(/^(the|a|an)\s+/i, "")).join(" ");
  // A name of symbols alone matches only itself.
  return key || name.trim();
}

export function proposalKey(kind: string, name: string): string {
  return `${kind}:${normaliseName(name)}`;
}

/** Folds a chunk's proposals into the running list: same kind and name
 *  merge (bodies appended, tags and pages unioned); new ones are appended. */
export function mergeProposals(
  current: Proposal[],
  incoming: RawProposal[],
  existing: ElementSummary[],
): Proposal[] {
  const byKey = new Map(current.map((p) => [p.key, p]));
  const order = current.map((p) => p.key);
  for (const raw of incoming) {
    const name = raw.name.trim();
    if (!name) continue;
    const key = proposalKey(raw.kind, name);
    const prev = byKey.get(key);
    const safe = bookFields(raw.kind, raw.fields);
    const characterRows =
      raw.kind === "character"
        ? (raw.characterRows ??
          (raw.fields?.sheet
            ? characterEvidence(raw.fields.sheet, raw.pages[0] ?? 0)
            : undefined))
        : undefined;
    const tags = raw.tags.map((t) => t.trim().toLowerCase()).filter(Boolean);
    const pages = raw.pages.slice().sort((a, b) => a - b);
    if (prev) {
      byKey.set(key, {
        ...prev,
        summary: prev.summary || raw.summary,
        tags: unique([...prev.tags, ...tags]),
        body: joinBodies(prev.body, raw.body),
        pages: unique([...prev.pages, ...pages]).sort((a, b) => a - b),
        fields: bookFields(prev.kind, prev.fields) ?? safe,
        characterRows:
          prev.characterRows || characterRows
            ? [...(prev.characterRows ?? []), ...(characterRows ?? [])]
            : undefined,
      });
      continue;
    }
    const matches = existing.filter(
      (e) =>
        e.type === raw.kind && normaliseName(e.name) === normaliseName(name),
    );
    byKey.set(key, {
      key,
      kind: raw.kind,
      name,
      summary: raw.summary.trim(),
      tags: unique(tags),
      body: raw.body.trim(),
      pages,
      fields: safe,
      characterRows,
      ambiguous: matches.length > 1,
      existingId: matches.length === 1 ? matches[0]!.id : null,
      sharedTarget: matches.length === 1 && playersCanOpen(matches[0]!),
      // Things already in the campaign are opt-in: the GM wrote those.
      selected: matches.length === 0,
    });
    order.push(key);
  }
  return order.map((k) => byKey.get(k)!);
}

function joinBodies(a: string, b: string): string {
  const left = a.trim();
  const right = b.trim();
  if (!left) return right;
  if (!right || left.includes(right)) return left;
  return `${left}\n\n${right}`;
}

function unique<T>(items: T[]): T[] {
  return Array.from(new Set(items));
}

export const KIND_ORDER: string[] = ELEMENT_KINDS.map((k) => k.id);

export function sortProposals(list: Proposal[]): Proposal[] {
  return [...list].sort(
    (a, b) =>
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
      a.name.localeCompare(b.name),
  );
}

// ---- Writing --------------------------------------------------------------------

export interface WriteResult {
  created: { id: string; name: string; kind: string }[];
  updated: { id: string; name: string; kind: string }[];
  documentId: string | null;
}

export interface WriteOptions {
  campaign: CampaignMeta;
  proposals: Proposal[];
  /** What the citations call the source: the file name without extension. */
  sourceName: string;
  /** Path of a PDF to keep as a Document element, or null to cite by name. */
  attach: string | null;
  /** Text the model read off the pages, kept beside the attached PDF so the
   *  assistant can read it later. Needs `attach`. */
  pageText?: { pages: PageText; pageCount: number };
  onProgress?: (done: number, total: number) => void;
  /** Runs each write to a page that already exists. The app passes the
   *  campaign store's `writeOutsideEditor`, so that an open editor saves
   *  first and shows the result. */
  withPage?: <T>(id: string, write: () => Promise<T>) => Promise<T>;
}

/** Writes `pageText` beside the PDF at `path` (campaign-relative) as one
 *  entry per page from the first page with text to the last. */
async function keepPageText(
  path: string,
  pageText: { pages: PageText; pageCount: number },
): Promise<void> {
  const numbers = Object.keys(pageText.pages)
    .map(Number)
    .filter((n) => n >= 1 && n <= pageText.pageCount);
  if (numbers.length === 0) return;
  const first = Math.min(...numbers);
  const last = Math.max(...numbers);
  const pages: string[] = [];
  for (let n = first; n <= last; n++) pages.push(pageText.pages[n] ?? "");
  await storage.saveDocumentText(path, first, pages, pageText.pageCount);
}

/**
 * Writes the selected proposals. New elements start from the ruleset's
 * template (so a 5e character has its sheet) with the proposal's body in
 * place of the skeleton; existing ones get a dated section appended. Once
 * every file exists, plain-text mentions of other imported elements become
 * id links, and each body cites the source pages.
 */
function version(element: { version?: string }) {
  if (!element.version)
    throw new Error(
      "Refresh before writing. The file has no reviewed version.",
    );
  return element.version;
}
/** The section a book adds to a page that is already in the campaign. It is
 *  the GM's reading, so it stays out of the part players read. */
function appended(
  existing: Element,
  p: Proposal,
  sourceLabel: string,
  cite: string,
): string {
  const placed = addGmText(
    existing,
    `## From ${sourceLabel}\n\n${p.body || p.summary}\n\n${cite}`,
  );
  if ("refused" in placed)
    throw new Error(
      `${gmTextRefusal(existing.name, placed.refused)} The book's text would reach players at once. Add a Players know heading to the page, or untick it.`,
    );
  return placed.body;
}

export async function writeProposals(opts: WriteOptions): Promise<WriteResult> {
  const { campaign } = opts;
  const chosen = opts.proposals.filter((p) => p.selected);
  const withPage = opts.withPage ?? ((_id, write) => write());
  // Nothing is written when one of the pages cannot take its section.
  for (const p of chosen) {
    if (!p.existingId) continue;
    appended(await storage.readElement(p.existingId), p, opts.sourceName, "");
  }
  const total = chosen.length + (opts.attach ? 1 : 0);
  let done = 0;
  const tick = () => opts.onProgress?.(++done, total);

  let documentId: string | null = null;
  let sourceLabel = opts.sourceName;
  if (opts.attach) {
    const imported = await storage.importDocument(opts.attach);
    const kept =
      opts.pageText && Object.keys(opts.pageText.pages).length > 0
        ? opts.pageText
        : null;
    if (kept) await keepPageText(imported.path, kept);
    const doc = await storage.createElement("document", imported.name, {
      file: imported.path,
      fileName: imported.name,
      fileBytes: imported.bytes,
    });
    await storage.saveElement({
      id: doc.id,
      baseVersion: version(doc),
      name: doc.name,
      tags: ["imported"],
      body: `# ${doc.name}\n\nImported on ${today()}. The elements built from this book cite it by page.${
        kept
          ? " The pages were read as pictures and the text the model read off them is kept beside the file, so the assistant can read it too."
          : ""
      }\n`,
      extra: extraOf(doc),
    });
    documentId = doc.id;
    sourceLabel = doc.name;
    tick();
  }

  const rules = rulesOf(campaign);
  const written: {
    id: string;
    name: string;
    kind: string;
    body: string;
    tags: string[];
    isNew: boolean;
    version: string;
  }[] = [];

  for (const p of chosen) {
    const cite = citation(p, sourceLabel, documentId);
    const approved =
      rules === "dnd5e" ? bookFields(p.kind, p.fields) : undefined;
    if (p.existingId) {
      const target = p.existingId;
      // Read inside the page's turn, after its editor has saved.
      const { saved, body } = await withPage(target, async () => {
        const existing = await storage.readElement(target);
        if (
          existing.type !== p.kind ||
          existing.id !== target ||
          normaliseName(existing.name) !== normaliseName(p.name)
        )
          throw new Error(
            "The append target changed. Refresh and choose it again.",
          );
        const body = appended(existing, p, sourceLabel, cite);
        const extra = { ...extraOf(existing) };
        if (approved) {
          for (const [k, v] of Object.entries(approved)) {
            if (!(k in extra) && v !== null && v !== undefined) extra[k] = v;
          }
        }
        const saved = await storage.saveElement({
          id: existing.id,
          baseVersion: version(existing),
          name: existing.name,
          tags: unique([...existing.tags, ...p.tags]),
          body,
          extra,
        });
        return { saved, body };
      });
      written.push({
        id: saved.id,
        name: saved.name,
        kind: saved.type,
        body,
        tags: saved.tags,
        isNew: false,
        version: version(saved),
      });
    } else {
      const template = templateFor(rules, p.kind);
      const extra: Record<string, unknown> = { ...template.extra };
      for (const [k, v] of Object.entries(approved ?? {})) {
        if (v !== null && v !== undefined) extra[k] = v;
      }
      const created = await storage.createElement(p.kind, p.name, extra);
      const body = `${p.body || p.summary || `# ${p.name}`}\n\n${cite}\n\n## Players know\n\n`;
      const saved = await storage.saveElement({
        id: created.id,
        baseVersion: version(created),
        name: created.name,
        tags: unique(["imported", ...p.tags]),
        body,
        extra: extraOf(created),
      });
      written.push({
        id: saved.id,
        name: saved.name,
        kind: saved.type,
        body,
        tags: saved.tags,
        isNew: true,
        version: version(saved),
      });
    }
    tick();
  }

  // Second pass: turn plain mentions into id links now every id exists.
  const targets = written.map((w) => ({ id: w.id, name: w.name }));
  for (const w of written) {
    const linked = linkMentions(w.body, targets, w.id);
    if (linked !== w.body) {
      await withPage(w.id, async () => {
        const latest = await storage.readElement(w.id);
        if (version(latest) !== w.version)
          throw new Error(
            w.name +
              " changed before links could be added. Its edits have been kept.",
          );
        await storage.saveElement({
          id: w.id,
          name: w.name,
          tags: w.tags,
          body: linked,
          extra: extraOf(latest),
          baseVersion: w.version,
        });
      });
    }
  }

  return {
    created: written
      .filter((w) => w.isNew)
      .map(({ id, name, kind }) => ({ id, name, kind })),
    updated: written
      .filter((w) => !w.isNew)
      .map(({ id, name, kind }) => ({ id, name, kind })),
    documentId,
  };
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function citation(
  p: Proposal,
  sourceLabel: string,
  documentId: string | null,
): string {
  const where = documentId
    ? `[${sourceLabel}](${elementHref(documentId)})`
    : sourceLabel;
  const pages = formatPages(p.pages);
  return `_Source: ${where}${pages ? `, ${pages}` : ""}_`;
}

export function formatPages(pages: number[]): string {
  if (pages.length === 0) return "";
  const sorted = unique(pages).sort((a, b) => a - b);
  const runs: string[] = [];
  let start = sorted[0]!;
  let prev = start;
  for (const n of sorted.slice(1)) {
    if (n === prev + 1) {
      prev = n;
      continue;
    }
    runs.push(start === prev ? `${start}` : `${start}–${prev}`);
    start = n;
    prev = n;
  }
  runs.push(start === prev ? `${start}` : `${start}–${prev}`);
  return `${runs.length === 1 && start === prev ? "p." : "pp."} ${runs.join(", ")}`;
}

/**
 * Links the first plain-text mention of each other element's name. Names
 * shorter than four characters are skipped (too many false hits), longer
 * names are tried first so "Castle Ravenloft" wins over "Ravenloft", and
 * text already inside a Markdown link or heading is left alone.
 */
export function linkMentions(
  body: string,
  targets: { id: string; name: string }[],
  selfId: string,
): string {
  const candidates = targets
    .filter((t) => t.id !== selfId && t.name.trim().length >= 4)
    .sort((a, b) => b.name.length - a.name.length);
  let out = body;
  for (const t of candidates) {
    if (out.includes(elementHref(t.id))) continue;
    // Global so a skipped match (a heading, say) does not end the search;
    // `linked` stops it after the first eligible one.
    const re = new RegExp(
      `(^|[^\\w\\[\\]/#-])(${escapeRegExp(t.name)})(?![\\w\\]\\(])`,
      "gmu",
    );
    const source = out;
    let linked = false;
    out = source.replace(
      re,
      (whole, lead: string, hit: string, offset: number) => {
        if (linked) return whole;
        // Skip headings and anything inside [...] or (...) of an existing link.
        const lineStart = source.lastIndexOf("\n", offset) + 1;
        const line = source.slice(lineStart, offset + whole.length);
        if (/^\s*#/.test(line)) return whole;
        const before = source.slice(lineStart, offset + lead.length);
        if (/\[[^\]]*$/.test(before) || /\]\([^)]*$/.test(before)) return whole;
        linked = true;
        return `${lead}[${hit}](${elementHref(t.id)})`;
      },
    );
  }
  return out;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export { describeError, createClient };
