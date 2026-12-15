// The host replaces lists on refresh. Key the index by the immutable list,
// so even a reused ID resolves to the current object and approval state.
export function createIdLookup<T extends { id: string }>() {
  const indexes = new WeakMap<readonly T[], Map<string, T>>();
  return (list: readonly T[] | undefined, id?: string | null) => {
    if (!list || !id) return;
    let index = indexes.get(list);
    if (!index) {
      index = new Map();
      for (const item of list) {
        // Preserve the first match, just as Array.find did.
        if (!index.has(item.id)) index.set(item.id, item);
      }
      indexes.set(list, index);
    }
    return index.get(id);
  };
}
