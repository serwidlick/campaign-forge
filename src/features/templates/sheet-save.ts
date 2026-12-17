import { sheetPatch, type SheetPatch } from "@/lib/sheet-edits.js";
import { readSheet5e, EMPTY_SHEET, type Sheet5e } from "./dnd5e-model";

// readSheet5e assigns temporary ids for rows from older files. Match them
// only within the same revision. Never infer a match from a name.
export function editSheet(raw: unknown, next: Sheet5e): SheetPatch {
  const base = readSheet5e(raw) ?? structuredClone(EMPTY_SHEET);
  const align = (left: { id: string }[], right: { id: string }[]) => {
    for (const item of right) {
      const index = (item as { _fromIndex?: number })._fromIndex;
      if (index === undefined) continue;
      const existing = left.find((row) => row.id === item.id);
      if (existing) {
        Object.assign(existing, { _fromIndex: index });
        continue;
      }
      const prev = left.find(
        (row) => "_fromIndex" in row && row._fromIndex === index,
      );
      if (prev && "_fromIndex" in prev && prev._fromIndex === index)
        prev.id = item.id;
    }
  };
  for (const key of [
    "attacks",
    "features",
    "actions",
    "resources",
    "inventory",
  ] as const)
    align(base[key], next[key]);
  align(base.spellcasting.spells, next.spellcasting.spells);
  return editorPatch(base, next);
}

// Array order and membership are intentional. Omit unchanged cells on
// surviving rows so reader defaults never replace untouched YAML.
export function editorPatch(base: Sheet5e, next: Sheet5e): SheetPatch {
  const patch = sheetPatch(base, next);
  const groups = {
    attacks: base.attacks,
    inventory: base.inventory,
    actions: base.actions,
    features: base.features,
    resources: base.resources,
    spells: base.spellcasting.spells,
  };
  for (const change of patch.changes) {
    const key = change.path.at(-1)!;
    if (
      !("value" in change) ||
      !Array.isArray(change.value) ||
      !Object.hasOwn(groups, key)
    )
      continue;
    const old = new Map<string, Raw>();
    for (const r of groups[key as keyof typeof groups])
      old.set(r.id, object(r));
    change.value = change.value.map((row: Raw) => {
      const previous = old.get(String(row.id));
      if (!previous) return row;
      return Object.fromEntries(
        Object.entries(row).filter(
          ([k, v]) => k === "id" || k === "_fromIndex" || v !== previous[k],
        ),
      );
    });
  }
  return patch;
}

type Raw = Record<string, unknown>;
function object(raw: unknown): Raw {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Raw)
    : {};
}

// The GM editor shares optimistic state with body and metadata editors.
// Keep their copy complete even before the queued write returns.
export function previewSheetPatch(raw: unknown, patch: SheetPatch) {
  const sheet = structuredClone(object(raw));
  for (const change of patch.changes) {
    const path = [...change.path];
    const key = path.pop()!;
    let at = sheet;
    for (const part of path) {
      const child = object(at[part]);
      at[part] = child;
      at = child;
    }
    if ("remove" in change) delete at[key];
    else if (Array.isArray(change.value)) {
      const old = Array.isArray(at[key]) ? (at[key] as Raw[]) : [];
      const matched = new Set<number>();
      const incomingNames = new Set(change.value.map((row) => row?.name));
      at[key] = change.value.map((row, i) => {
        if (typeof row !== "object" || !row) return row;
        const { _fromIndex, ...fields } = row;
        const named =
          key === "classes"
            ? old.findIndex((x, j) => x?.name === row.name && !matched.has(j))
            : -1;
        const position = named >= 0 ? named : i;
        const source = row.id
          ? (old.find((x) => x?.id === row.id) ?? old[_fromIndex])
          : key === "classes" &&
              !matched.has(position) &&
              (named >= 0 || !incomingNames.has(old[position]?.name))
            ? old[position]
            : undefined;
        if (source) matched.add(position);
        return { ...object(source), ...fields };
      });
    } else at[key] = change.value;
  }
  return sheet;
}
