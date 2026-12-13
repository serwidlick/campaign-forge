import { createDraftSave, type DraftFlush } from "@/lib/draft-save";

const editors = new Set<DraftFlush>();

/** Player notes and owned sheets write directly to the host. */
export function createPlayerSave(delay: number) {
  return createDraftSave(delay, editors);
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
