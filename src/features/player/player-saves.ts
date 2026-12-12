type Save = () => Promise<boolean>;
type Flush = () => boolean | Promise<boolean>;
const editors = new Set<Flush>();

/** Player notes and owned sheets write directly to the host, outside the GM
 * store. Wait for an existing write and any edits made while it was pending.
 * A failed draft must stay in its editor until the player chooses Retry. */
export function createPlayerSave(delay: number) {
  let queued: Save | null = null;
  let writing: Promise<boolean> | null = null;
  let failed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function write(): Promise<boolean> {
    while (queued) {
      clearTimeout(timer);
      const save = queued;
      queued = null;
      if (!(await save())) {
        queued ??= save;
        failed = true;
        break;
      }
    }
    writing = null;
    return !failed;
  }

  function flush() {
    if (writing) return writing;
    if (failed) return false;
    if (!queued) return true;
    writing = write();
    return writing;
  }

  return {
    busy: () => !!(queued || writing),
    queued: () => queued !== null,
    queue(save: Save) {
      queued = save;
      failed = false;
      clearTimeout(timer);
      timer = setTimeout(flush, delay);
    },
    retry() {
      failed = false;
      void flush();
    },
    discard() {
      clearTimeout(timer);
      queued = null;
      failed = false;
    },
    register() {
      const registered = () => flush();
      editors.add(registered);
      return () => {
        // Changing pages starts a save on unmount. A subsequent Leave
        // still needs to wait for it before disconnecting the client.
        const result = flush();
        if (typeof result === "boolean") editors.delete(registered);
        else void result.finally(() => editors.delete(registered));
      };
    },
  };
}

export async function flushPlayerEditors(): Promise<boolean> {
  for (;;) {
    const pending = Array.from(editors, (flush) => flush());
    if (pending.every((result) => result === true)) return true;
    if (!(await Promise.all(pending)).every(Boolean)) return false;
  }
}

/** Stay on the page on failure, so its Retry and Discard controls survive. */
export async function afterPlayerSaves(action: () => void | Promise<void>) {
  if (!(await flushPlayerEditors())) return false;
  await action();
  return true;
}
