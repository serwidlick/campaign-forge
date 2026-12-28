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

/** The player's own text, without the line breaks that the note's file has
 *  around it (`join` in storage/frontmatter.rs). */
function textOf(body: string): string {
  return body.replace(/^(?:\r?\n)+/, "").replace(/\n$/, "");
}

/** The way back. The file takes the last line break for its own, so one that
 *  the player typed there needs another after it. */
function bodyOf(text: string): string {
  return text.endsWith("\n") ? text + "\n" : text;
}

function draftOf(element: Element): NoteDraft {
  return {
    name: element.name,
    body: textOf(element.body),
    shared: element.shared === true,
  };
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
}: {
  element: Element;
  onSave: (input: NoteInput) => Promise<Element>;
  onDelete: () => Promise<void>;
  /** The note is gone: leave its page. */
  onDeleted: () => void;
  /** The title as typed, so the header can follow before the save lands. */
  onNameChange?: (name: string) => void;
}) {
  const [draft, setDraft] = useState<NoteDraft>(() => draftOf(element));
  const [status, setStatus] = useState<NoteStatus>("saved");
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [save] = useState(() => createPlayerSave(AUTOSAVE_MS));
  const version = useRef(element.version);
  useEffect(() => save.register(), [save]);

  // An edit of the GM's is adopted only while nothing is typed here, so a
  // draft is never lost. The copy that comes back after our own save has the
  // version that the save answered with. The host tidies what it stores, so
  // adopting that copy would move the text and the caret.
  const [seen, setSeen] = useState(element);
  const [known, setKnown] = useState(element.version);
  if (seen !== element) {
    setSeen(element);
    if (status === "saved" && element.version !== known) {
      setKnown(element.version);
      setDraft(draftOf(element));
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
        body: bodyOf(d.body),
        shared: d.shared,
        baseVersion: version.current,
      });
      version.current = saved.version;
      setKnown(saved.version);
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
    setKnown(element.version);
    setDraft(draftOf(element));
    onNameChange?.(element.name);
    setStatus("saved");
    setError(null);
  }

  return { draft, status, error, deleting, update, remove, retry, discard };
}
