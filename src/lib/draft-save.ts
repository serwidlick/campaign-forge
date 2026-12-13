type Draft = { save: () => Promise<boolean>; valid?: () => boolean };
export type DraftFlush = () => boolean | Promise<boolean>;

/** Serialize autosaves per editor. Keep the latest draft on failure and
 * wait for any edits made while an earlier write was in flight. */
export function createDraftSave(delay: number, editors: Set<DraftFlush>) {
  let queued: Draft | null = null;
  let writing: Promise<boolean> | null = null;
  let failed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function write(): Promise<boolean> {
    while (queued) {
      clearTimeout(timer);
      const draft = queued;
      queued = null;
      if (!(await draft.save())) {
        queued ??= draft;
        failed = true;
        break;
      }
      if (!valid()) break;
    }
    writing = null;
    return !failed && !queued;
  }

  // A calendar can become valid again when another GM changes an event.
  // Re-evaluate paused drafts on each flush, without retrying failed IO.
  function valid() {
    return queued?.valid?.() ?? true;
  }

  function flush() {
    clearTimeout(timer);
    if (writing) return writing;
    if (failed || !valid()) return false;
    if (!queued) return true;
    writing = write();
    return writing;
  }

  return {
    busy: () => !!(queued || writing),
    queued: () => queued !== null,
    flush,
    queue(save: () => Promise<boolean>, valid?: () => boolean) {
      queued = { save, valid };
      failed = false;
      clearTimeout(timer);
      timer = setTimeout(flush, delay);
    },
    retry() {
      failed = false;
      return flush();
    },
    discard() {
      clearTimeout(timer);
      queued = null;
      failed = false;
    },
    register(onUnsaved?: () => void) {
      const registered = () => flush();
      editors.add(registered);
      return () => {
        // An unmounted panel may still have a save in flight when the
        // user leaves the campaign or closes the desktop window.
        function finish(saved: boolean) {
          editors.delete(registered);
          if (!saved) onUnsaved?.();
        }
        const result = flush();
        if (typeof result === "boolean") finish(result);
        else void result.then(finish, () => finish(false));
      };
    },
  };
}
