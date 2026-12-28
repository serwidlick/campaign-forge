// Shared by the embedded phone page and the React clients. Diff the editor's
// two typed snapshots, never a normalised draft against the original YAML.
const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a))
    return (
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => same(v, b[i]))
    );
  return (
    record(a) &&
    record(b) &&
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every((k) => Object.hasOwn(b, k) && same(a[k], b[k]))
  );
}

export function sheetPatch(base, next) {
  const changes = [];
  function visit(path, before, after) {
    if (same(before, after)) return;
    if (after === undefined) {
      changes.push({ path, remove: true });
    } else if (
      record(after) &&
      (record(before) || !path.length || before === undefined) &&
      (record(before) || Object.keys(after).length)
    ) {
      const keys = new Set([
        ...Object.keys(before ?? {}),
        ...Object.keys(after),
      ]);
      for (const k of keys) {
        if (["__proto__", "prototype", "constructor"].includes(k))
          throw new Error("Invalid sheet field");
        visit([...path, k], before?.[k], after[k]);
      }
    } else if (path.length) {
      // Array edits are explicit replacements. The host retains unknown
      // fields of surviving rows by ID, including rows with legacy indexes.
      changes.push({ path, value: after });
    }
  }
  visit([], base, next);
  // Linking an unchanged, pre-ID spell or item adopts that row in the same
  // revision as its reference. Otherwise the generated ID is never stored.
  const links = changes
    .filter((c) => ["attacks", "actions"].includes(c.path[0]))
    .flatMap((c) => (Array.isArray(c.value) ? c.value : []));
  for (const [path, rows, key] of [
    [["inventory"], next.inventory, "itemId"],
    [["spellcasting", "spells"], next.spellcasting?.spells, "spellId"],
  ]) {
    if (
      Array.isArray(rows) &&
      rows.some(
        (row) =>
          row?._fromIndex !== undefined &&
          links.some((link) => link?.[key] === row.id),
      ) &&
      !changes.some((c) => c.path.join(".") === path.join("."))
    )
      changes.push({ path, value: rows });
  }
  return { version: 1, changes };
}

const LISTS = [
  ["inventory"],
  ["attacks"],
  ["actions"],
  ["features"],
  ["resources"],
  ["spellcasting", "spells"],
];
const at = (sheet, path) => path.reduce((value, key) => value?.[key], sheet);
const copy = (value) => JSON.parse(JSON.stringify(value));

function put(sheet, path, value) {
  let target = sheet;
  for (const key of path.slice(0, -1)) {
    if (!record(target[key])) target[key] = {};
    target = target[key];
  }
  const key = path[path.length - 1];
  if (value === undefined) delete target[key];
  else target[key] = value;
}

// A row's cells, without what only says which row it is.
function cells({ id: _id, _fromIndex, ...rest }) {
  return rest;
}

// Rows from older files get a new temporary ID on every read. Give the host's
// ones the IDs the draft knows them by, but only while the rows without an ID
// are exactly the same ones in the same order.
function alignRows(base, host) {
  const known = new Set(host.map((row) => row?.id));
  const before = base.filter(
    (row) => row?._fromIndex !== undefined && !known.has(row.id),
  );
  const after = host.filter((row) => row?._fromIndex !== undefined);
  if (
    before.length === after.length &&
    before.every((row, i) => same(cells(row), cells(after[i])))
  )
    after.forEach((row, i) => (row.id = before[i].id));
}

const rowsById = (rows) => new Map(rows.map((row) => [row.id, row]));

/** Null when some row has no ID to go by. */
function mergeRows(base, draft, host) {
  if (
    [base, draft, host].some(
      (rows) => rowsById(rows).size !== rows.length || rows.some((r) => !r?.id),
    )
  )
    return null;
  const [was, mine, theirs] = [base, draft, host].map(rowsById);
  const kept = new Map();
  for (const [id, row] of theirs) {
    const before = was.get(id);
    const edited = mine.get(id);
    if (!before) {
      // Added by the host, unless the draft came up with the same row.
      if (edited && !same(cells(edited), cells(row))) return null;
      kept.set(id, row);
    } else if (!edited) {
      if (!same(cells(before), cells(row))) return null;
    } else {
      const next = { ...row };
      for (const key of new Set([
        ...Object.keys(cells(before)),
        ...Object.keys(cells(edited)),
      ])) {
        if (same(edited[key], before[key]) || same(edited[key], row[key]))
          continue;
        if (!same(row[key], before[key])) return null;
        if (edited[key] === undefined) delete next[key];
        else next[key] = edited[key];
      }
      kept.set(id, next);
    }
  }
  const order = [];
  for (const [id, row] of mine) {
    if (kept.has(id)) {
      order.push(kept.get(id));
      kept.delete(id);
    } else if (!was.has(id)) order.push(row);
    // The host removed a row this draft changed.
    else if (!same(cells(row), cells(was.get(id)))) return null;
  }
  return [...order, ...kept.values()];
}

/**
 * Puts the edits between `base` and `draft` on top of a newer host copy.
 *
 * Something the party stash put on a sheet must not cost its player an unsaved
 * edit, nor be overwritten by one. Edits to anything the host left alone are
 * kept, rows are matched by ID, and whatever both sides changed takes the
 * host's value and is named in `conflicts`. All three are snapshots as the
 * editor reads them; the inputs are left as they are.
 */
export function rebaseDraft(base, draft, host) {
  const latest = copy(host);
  for (const path of LISTS) {
    const [before, after] = [at(base, path), at(latest, path)];
    if (Array.isArray(before) && Array.isArray(after)) alignRows(before, after);
  }
  const sheet = copy(latest);
  const conflicts = [];
  for (const change of sheetPatch(base, draft).changes) {
    const { path } = change;
    const mine = "value" in change ? change.value : undefined;
    const before = at(base, path);
    const theirs = at(latest, path);
    if (
      LISTS.some((list) => list.join() === path.join()) &&
      [before ?? [], mine, theirs ?? []].every(Array.isArray)
    ) {
      const rows = mergeRows(before ?? [], mine, theirs ?? []);
      if (rows) put(sheet, path, copy(rows));
      else conflicts.push(path);
    } else if (same(theirs, before) || same(theirs, mine)) {
      put(sheet, path, mine === undefined ? undefined : copy(mine));
    } else conflicts.push(path);
  }
  // An attack may point at an item that the host has taken off the sheet.
  const carried = new Set((sheet.inventory ?? []).map((row) => row?.id));
  for (const list of ["attacks", "actions"]) {
    for (const row of sheet[list] ?? []) {
      if (!row?.itemId || carried.has(row.itemId)) continue;
      if ((draft.inventory ?? []).some((item) => item?.id === row.itemId)) {
        row.itemId = "";
        conflicts.push([list]);
      }
    }
  }
  return { base: latest, sheet, conflicts };
}
