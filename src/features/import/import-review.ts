import type {
  ElementSummary,
  VaultAction,
  VaultChoices,
  VaultNote,
  VaultReview,
} from "@/lib/types";

/** What a note can become. Mirrors KINDS in storage/import/vault.rs. */
export const VAULT_KINDS = [
  "note",
  "character",
  "faction",
  "creature",
  "location",
  "item",
  "quest",
  "event",
  "lore",
  "journal",
  "session",
  "arc",
];

/** The GM's choices. Anything absent follows the suggestion. */
export interface Decisions {
  kinds: Record<string, string>;
  actions: Record<string, VaultAction>;
  /** By `linkKey`. Null leaves the link as written. */
  links: Record<string, string | null>;
  /** The kind of every note with nothing to suggest one. */
  fallback: string;
  portrait: boolean;
}

export const NO_DECISIONS: Decisions = {
  kinds: {},
  actions: {},
  links: {},
  fallback: "note",
  portrait: false,
};

export type ReviewFilter = "all" | "choice" | "warnings" | "present";

const pageKey = (type: string, name: string) =>
  type + "\n" + name.trim().normalize("NFC").toLowerCase();

/** Pages already here, to notice a note that would duplicate one. */
export function pagesByName(elements: ElementSummary[]): Set<string> {
  return new Set(elements.map((e) => pageKey(e.type, e.name)));
}

export const linkKey = (note: string, target: string) => note + "\n" + target;

export function kindOf(note: VaultNote, decisions: Decisions): string {
  return (
    decisions.kinds[note.key] ??
    (note.reason === null ? decisions.fallback : note.kind)
  );
}

export function alreadyHere(
  note: VaultNote,
  decisions: Decisions,
  pages: Set<string>,
): boolean {
  return (
    note.state === "new" &&
    pages.has(pageKey(kindOf(note, decisions), note.name))
  );
}

/** What can be done with a note, the first being the usual choice. */
export function actionsFor(
  note: VaultNote,
  decisions: Decisions,
  pages: Set<string>,
): VaultAction[] {
  switch (note.state) {
    case "new":
      return alreadyHere(note, decisions, pages)
        ? ["skip", "separate"]
        : ["import", "skip"];
    case "renamed":
      return ["relink", "separate", "skip"];
    case "changed":
      return ["update", "skip", "separate"];
    case "edited":
      return ["skip", "replace", "separate"];
    default:
      return ["skip", "separate"];
  }
}

export function actionLabel(action: VaultAction, note: VaultNote): string {
  switch (action) {
    case "import":
      return "Import";
    case "separate":
      return note.state === "renamed"
        ? "Different note: new page"
        : "Create a separate page";
    case "skip":
      return note.pageId ? "Keep the page as it is" : "Skip";
    case "update":
      return "Update the page";
    case "replace":
      return "Replace my edits";
    case "relink":
      return "Same note: keep its page";
  }
}

/** Null while the GM still has to say whether a renamed note is the same. */
export function actionOf(
  note: VaultNote,
  decisions: Decisions,
  pages: Set<string>,
): VaultAction | null {
  const possible = actionsFor(note, decisions, pages);
  const chosen = decisions.actions[note.key];
  if (chosen && possible.includes(chosen)) return chosen;
  if (note.state === "renamed") return null;
  // New vault text must not reach players without the GM choosing it.
  if (note.state === "changed" && note.shared && note.pageChanges)
    return "skip";
  return possible[0]!;
}

/** Undefined while an ambiguous link still needs a choice. */
export function linkChoice(
  note: VaultNote,
  link: VaultNote["ambiguous"][number],
  decisions: Decisions,
): string | null | undefined {
  const chosen = decisions.links[linkKey(note.key, link.target)];
  return chosen === undefined ? (link.chosen ?? undefined) : chosen;
}

export function needsChoice(
  note: VaultNote,
  decisions: Decisions,
  pages: Set<string>,
): boolean {
  const action = actionOf(note, decisions, pages);
  if (action === null) return true;
  return (
    action !== "skip" &&
    note.ambiguous.some((l) => linkChoice(note, l, decisions) === undefined)
  );
}

export function filterNotes(
  notes: VaultNote[],
  filter: ReviewFilter,
  decisions: Decisions,
  pages: Set<string>,
): VaultNote[] {
  switch (filter) {
    case "all":
      return notes;
    case "choice":
      return notes.filter((n) => needsChoice(n, decisions, pages));
    case "warnings":
      return notes.filter((n) => n.warnings.length + n.missing.length > 0);
    case "present":
      return notes.filter(
        (n) => n.state !== "new" || alreadyHere(n, decisions, pages),
      );
  }
}

/** Sets one link's choice, or that of every link written the same way. */
export function chooseLink(
  notes: VaultNote[],
  decisions: Decisions,
  note: string,
  target: string,
  key: string | null,
  everywhere: boolean,
): Decisions {
  const links = { ...decisions.links, [linkKey(note, target)]: key };
  if (everywhere)
    for (const other of notes)
      for (const link of other.ambiguous)
        if (
          link.target === target &&
          (key === null || link.matches.includes(key))
        )
          links[linkKey(other.key, target)] = key;
  return { ...decisions, links };
}

export function chooseKind(
  decisions: Decisions,
  notes: VaultNote[],
  kind: string,
): Decisions {
  const kinds = { ...decisions.kinds };
  for (const note of notes) kinds[note.key] = kind;
  return { ...decisions, kinds };
}

export function toChoices(
  review: VaultReview,
  decisions: Decisions,
  pages: Set<string>,
): VaultChoices {
  const notes: VaultChoices["notes"] = [];
  const links: VaultChoices["links"] = [];
  for (const note of review.notes) {
    const action = actionOf(note, decisions, pages);
    if (action && action !== "skip")
      notes.push({ key: note.key, kind: kindOf(note, decisions), action });
    for (const link of note.ambiguous) {
      const key = decisions.links[linkKey(note.key, link.target)];
      if (key !== undefined)
        links.push({ note: note.key, target: link.target, key });
    }
  }
  return { notes, links, firstPictureIsPortrait: decisions.portrait };
}

export interface ReviewSummary {
  /** Notes, and the PDFs they show, which become Documents. */
  created: number;
  updated: number;
  /** Pictures. */
  files: number;
  waiting: number;
}

export function summarise(
  review: VaultReview,
  decisions: Decisions,
  pages: Set<string>,
): ReviewSummary {
  const files = new Set<string>();
  const out = { created: 0, updated: 0, files: 0, waiting: 0 };
  for (const note of review.notes) {
    if (needsChoice(note, decisions, pages)) out.waiting++;
    const action = actionOf(note, decisions, pages);
    if (action === null || action === "skip") continue;
    if (action === "import" || action === "separate") out.created++;
    else out.updated++;
    note.files.forEach((file) => files.add(file));
  }
  for (const file of files) {
    if (/\.pdf$/i.test(file)) out.created++;
    else out.files++;
  }
  return out;
}

export const count = (n: number, one: string, many = one + "s") =>
  n.toLocaleString("en") + " " + (n === 1 ? one : many);

/** For example "Import 418 pages and 63 files". */
export function importLabel({
  created,
  updated,
  files,
}: ReviewSummary): string {
  if (!created && !updated) return "Nothing to import";
  const copied = files ? count(files, "file") : "";
  const parts = [
    created && "import " + count(created, "page"),
    updated && "update " + count(updated, "page"),
    // "Import 418 pages and 63 files" needs no second verb.
    copied && (updated ? "copy " + copied : copied),
  ].filter((part): part is string => Boolean(part));
  const text =
    parts.length === 3
      ? `${parts[0]}, ${parts[1]} and ${parts[2]}`
      : parts.join(" and ");
  return text[0]!.toUpperCase() + text.slice(1);
}
