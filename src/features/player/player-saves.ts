import { createDraftSave, type DraftFlush } from "@/lib/draft-save";

const editors = new Set<DraftFlush>();
const discards = new Set<() => void>();

/** Player notes and owned sheets write directly to the host. */
export function createPlayerSave(delay: number) {
  const save = createDraftSave(delay, editors);
  return {
    ...save,
    register(onUnsaved?: () => void) {
      const stop = save.register(onUnsaved);
      discards.add(save.discard);
      return () => {
        discards.delete(save.discard);
        stop();
      };
    },
  };
}

/** Drops what is still unsaved, unsent. For when this device has become
 *  somebody else at the table: the edits are not theirs. */
export function discardPlayerEditors() {
  for (const discard of discards) discard();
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
