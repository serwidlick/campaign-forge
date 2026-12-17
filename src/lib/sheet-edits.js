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
