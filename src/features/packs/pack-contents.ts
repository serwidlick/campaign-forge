import {
  kindById,
  type PackChoices,
  type PackImportReview,
  type PackPage,
  type PackPageState,
  type PackRow,
  type PackSelection,
} from "@/lib/types";

export const NO_SELECTION: PackSelection = {
  roots: [],
  include: [],
  exclude: [],
  keepProgress: false,
};

export const NO_CHOICES: PackChoices = { skip: [], replace: [], copy: false };

const without = (ids: string[], id: string) => ids.filter((x) => x !== id);
const withId = (ids: string[], id: string) => [...without(ids, id), id];

/** Ticks or unticks one page. What it brings along follows by itself. */
export function toggleRow(
  selection: PackSelection,
  row: PackRow,
): PackSelection {
  if (row.group === "left") return selection;
  if (row.included)
    return {
      ...selection,
      include: without(selection.include, row.id),
      exclude: withId(selection.exclude, row.id),
    };
  return {
    ...selection,
    exclude: without(selection.exclude, row.id),
    // A suggested page only needs its untick taken back.
    include:
      row.group === "needed" && !row.playerCharacter
        ? selection.include
        : withId(selection.include, row.id),
  };
}

/** Starts from one more page. A player character still needs its own tick. */
export function addRoot(selection: PackSelection, id: string): PackSelection {
  return {
    ...selection,
    roots: withId(selection.roots, id),
    exclude: without(selection.exclude, id),
  };
}

const GROUPS = ["needed", "linked", "left"] as const;

export const GROUP_TITLES: Record<PackRow["group"], [string, string]> = {
  needed: ["Needed", "The adventure uses these. Untick any you want to keep."],
  linked: ["Linked", "Connected to it. Tick the ones to add."],
  left: ["Left out", "These never go into a pack."],
};

export function groupRows(rows: PackRow[]) {
  return GROUPS.map((group) => ({
    group,
    rows: rows.filter((row) => row.group === group),
  })).filter(({ rows }) => rows.length > 0);
}

/** Things a pack can hold that are not pages. */
const EXTRAS: Record<string, { label: string; plural: string }> = {
  scene: { label: "Scene", plural: "Scenes" },
  picture: { label: "Screen picture", plural: "Screen pictures" },
  recording: { label: "Recording", plural: "Recordings" },
};

export function kindLabel(kind: string, playerCharacter = false): string {
  if (EXTRAS[kind]) return EXTRAS[kind].label;
  return playerCharacter ? "Player character" : kindById(kind).label;
}

export type PageAction = "add" | "update" | "replace" | "keep" | "skip";

const stateOf = (
  review: PackImportReview,
  choices: PackChoices,
  id: string,
): PackPageState | "unsupported" =>
  review.pages.some((p) => p.id === id && p.unsupported)
    ? "unsupported"
    : choices.copy
      ? "new"
      : (review.states[id] ?? "new");

/** What an import would do with one page. */
export function pageAction(
  review: PackImportReview,
  choices: PackChoices,
  id: string,
): PageAction {
  const skipped = choices.skip.includes(id);
  switch (stateOf(review, choices, id)) {
    case "new":
      return skipped ? "skip" : "add";
    case "deleted":
    case "unsupported":
      return "skip";
    case "changed":
      return skipped ? "keep" : "update";
    case "edited":
      return choices.replace.includes(id) ? "replace" : "keep";
    default:
      return "keep";
  }
}

/** The box beside a page, or null when there is nothing to choose. */
export function togglePage(
  review: PackImportReview,
  choices: PackChoices,
  id: string,
): PackChoices | null {
  const flip = (ids: string[]) =>
    ids.includes(id) ? without(ids, id) : withId(ids, id);
  const state = stateOf(review, choices, id);
  if (state === "new" || state === "changed")
    return { ...choices, skip: flip(choices.skip) };
  if (state === "edited") return { ...choices, replace: flip(choices.replace) };
  return null;
}

export const ACTION_LABELS: Record<PageAction, string> = {
  add: "New",
  update: "Update",
  replace: "Replace your changes",
  keep: "Keep your page",
  skip: "Leave out",
};

export function stateNote(
  review: PackImportReview,
  choices: PackChoices,
  id: string,
): string | null {
  if (choices.copy) return null;
  switch (review.states[id]) {
    case "unchanged":
      return "Same as before.";
    case "changed":
      return "Changed in this release.";
    case "edited":
      return "Changed in this release, and you changed or shared it here. Replacing it discards your version and makes it private.";
    case "deleted":
      return "You deleted this page. It stays deleted.";
    default:
      return null;
  }
}

/** Whether the pack can be imported beside what is already here. */
export function mustCopy(review: PackImportReview): boolean {
  return review.earlier !== null && review.earlier.state !== "update";
}

export function importSummary(
  review: PackImportReview,
  choices: PackChoices,
): { label: string; ready: boolean } {
  const count = (scenes: boolean, ...wanted: PageAction[]) =>
    review.pages.filter(
      (p) =>
        (p.kind === "scene") === scenes &&
        wanted.includes(pageAction(review, choices, p.id)),
    ).length;
  const some = (...wanted: PageAction[]) =>
    [
      [count(false, ...wanted), "page"] as const,
      [count(true, ...wanted), "scene"] as const,
    ]
      .filter(([n]) => n > 0)
      .map(
        ([n, what]) => `${n.toLocaleString("en")} ${what}${n === 1 ? "" : "s"}`,
      )
      .join(" and ");
  const added = some("add");
  const updated = some("update", "replace");
  if (added && updated)
    return { label: `Import ${added}, update ${updated}`, ready: true };
  if (updated) return { label: `Update ${updated}`, ready: true };
  if (added) return { label: `Import ${added}`, ready: true };
  return review.earlier?.state === "update" && !choices.copy
    ? { label: "Finish the update", ready: true }
    : { label: "Nothing to import", ready: false };
}

/** For example "8 pages: 1 arc, 2 sessions". */
export function describePages(pages: PackPage[]): string {
  const counts = new Map<string, number>();
  for (const page of pages)
    counts.set(page.kind, (counts.get(page.kind) ?? 0) + 1);
  const parts = [...counts].map(([kind, n]) => {
    const names = EXTRAS[kind] ?? kindById(kind);
    return `${n} ${(n === 1 ? names.label : names.plural).toLowerCase()}`;
  });
  return parts.join(", ");
}

/** One note per line, as typed in the form. */
export const notesFromText = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
