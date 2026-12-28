import { useEffect, useRef, useState } from "react";

import type { Element, NoteInput } from "@/lib/types";

import { afterPlayerSaves, createPlayerSave } from "./player-saves";

const AUTOSAVE_MS = 600;

export type NoteStatus = "saved" | "unsaved" | "saving" | "failed";

interface NoteDraft {
  name: string;
  body: string;
  shared: boolean;
}

function draftOf(element: Element, trim: boolean): NoteDraft {
  return {
    name: element.name,
    body: trim ? ownText(element.body) : element.body,
    shared: element.shared === true,
  };
}

/** Without the blank line a file starts with and the newline it ends with:
 *  the host adds those (storage/frontmatter.rs), the player didn't. */
function ownText(body: string): string {
  return body.replace(/^(\r?\n)+|\r?\n$/g, "");
}

/** Whether the host's copy says what was typed here. */
function sameNote(a: NoteDraft, b: NoteDraft): boolean {
  return (
    a.name === b.name &&
    a.shared === b.shared &&
    ownText(a.body) === ownText(b.body)
  );
}

/**
 * A note being written and how it is saved: a moment after each change,
 * straight into the GM's file. A draft whose save failed is kept until it is
 * retried or given up. The desktop editor and the phone's share it.
 */
export function useNoteDraft({
  element,
  onSave,
  onDelete,
  onDeleted,
  onNameChange,
  trim = false,
}: {
  element: Element;
  onSave: (input: NoteInput) => Promise<Element>;
  onDelete: () => Promise<void>;
  /** The note is gone: leave its page. */
  onDeleted: () => void;
  /** The title as typed, so the header can follow before the save lands. */
  onNameChange?: (name: string) => void;
  /**
   * Leave out the line breaks the host's file adds, and keep the draft when
   * only they differ. Otherwise the copy that comes back after each save puts
   * a new line after the words, and the next ones land on it.
   */
  trim?: boolean;
}) {
  const [draft, setDraft] = useState<NoteDraft>(() => draftOf(element, trim));
  const [status, setStatus] = useState<NoteStatus>("saved");
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [save] = useState(() => createPlayerSave(AUTOSAVE_MS));
  const version = useRef(element.version);
  useEffect(() => save.register(), [save]);

  // The GM's copy arriving (after our own save, or an edit of theirs) is
  // adopted only while nothing is typed here, so a draft is never lost.
  const [seen, setSeen] = useState(element);
  if (seen !== element) {
    setSeen(element);
    if (status === "saved") {
      const theirs = draftOf(element, trim);
      if (!trim || !sameNote(theirs, draft)) setDraft(theirs);
    }
  }
  useEffect(() => {
    if (!save.busy()) version.current = element.version;
  }, [element, save]);

  function update(patch: Partial<NoteDraft>) {
    const next = { ...draft, ...patch };
    setDraft(next);
    setStatus("unsaved");
    if (patch.name !== undefined) onNameChange?.(patch.name);
    save.queue(() => flush(next));
  }

  async function flush(d: NoteDraft) {
    setStatus("saving");
    setError(null);
    try {
      const saved = await onSave({
        name: d.name,
        body: d.body,
        shared: d.shared,
        baseVersion: version.current,
      });
      version.current = saved.version;
      if (!save.queued()) setStatus("saved");
      return true;
    } catch (err) {
      setStatus("failed");
      const text = err instanceof Error ? err.message : String(err);
      setError(
        text.startsWith("conflict:")
          ? "The note changed on the GM's side. Retry to save your version over it."
          : `Could not save: ${text}`,
      );
      return false;
    }
  }

  async function remove() {
    setDeleting(true);
    try {
      if (await afterPlayerSaves(onDelete)) onDeleted();
      else setDeleting(false);
    } catch (err) {
      setDeleting(false);
      setError(
        `Could not delete: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** Tries again, over whatever the host has now. */
  function retry() {
    version.current = element.version;
    save.retry();
  }

  /** Gives the draft up for the host's copy. */
  function discard() {
    save.discard();
    version.current = element.version;
    setDraft(draftOf(element, trim));
    onNameChange?.(element.name);
    setStatus("saved");
    setError(null);
  }

  return { draft, status, error, deleting, update, remove, retry, discard };
}
