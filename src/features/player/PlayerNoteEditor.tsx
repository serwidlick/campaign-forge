import { Eye, EyeOff, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/Button";
import type { Element, NoteInput } from "@/lib/types";

import { afterPlayerSaves, createPlayerSave } from "./player-saves";

const AUTOSAVE_MS = 600;

const FIELD =
  "w-full rounded-md border border-ink-700 bg-ink-900 px-3 py-2 text-ink-100 outline-none placeholder:text-ink-600 focus:border-ember-500";

type Status = "saved" | "unsaved" | "saving" | "failed";

interface Draft {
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

function draftOf(element: Element): Draft {
  return {
    name: element.name,
    body: textOf(element.body),
    shared: element.shared === true,
  };
}

/**
 * A note of the player's own, edited at the table: title, Markdown body and
 * whether the rest of the table gets it. Every change saves on its own a
 * moment later, straight into the GM's file; the GM's copy comes back
 * through the usual refresh. If a save fails the draft is kept and offered
 * again. If GM and player edit the same note at once, the last save wins.
 */
export function PlayerNoteEditor({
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
  const [draft, setDraft] = useState<Draft>(() => draftOf(element));
  const [status, setStatus] = useState<Status>("saved");
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const [save] = useState(() => createPlayerSave(AUTOSAVE_MS));
  const version = useRef(element.version);
  useEffect(() => save.register(), [save]);

  // An edit of the GM's is adopted only while nothing is typed here, so a
  // draft is never lost. The copy that comes back after our own save has the
  // version that the save answered with. It brings nothing new, and the host
  // tidies what it stores, so adopting it would move the text and the caret.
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

  function update(patch: Partial<Draft>) {
    const next = { ...draft, ...patch };
    setDraft(next);
    setStatus("unsaved");
    if (patch.name !== undefined) onNameChange?.(patch.name);
    save.queue(() => flush(next));
  }

  async function flush(d: Draft) {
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

  async function handleDelete() {
    setConfirming(false);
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

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <span className="text-ember-300">
          Your note. It is saved in the GM's campaign folder.
        </span>
        <span className="flex-1" />
        <span className={status === "failed" ? "text-red-300" : "text-ink-500"}>
          {status === "saved"
            ? "Saved"
            : status === "saving"
              ? "Saving…"
              : status === "failed"
                ? "Not saved"
                : "Unsaved"}
        </span>
        {status === "failed" && (
          <>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                version.current = element.version;
                save.retry();
              }}
            >
              Retry
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                save.discard();
                version.current = element.version;
                setKnown(element.version);
                setDraft(draftOf(element));
                onNameChange?.(element.name);
                setStatus("saved");
                setError(null);
              }}
            >
              Discard draft and use host copy
            </Button>
          </>
        )}
      </div>

      <input
        disabled={deleting}
        value={draft.name}
        onChange={(e) => update({ name: e.target.value })}
        placeholder="Title"
        aria-label="Title"
        className={`${FIELD} font-serif text-lg font-semibold`}
      />
      <textarea
        disabled={deleting}
        value={draft.body}
        onChange={(e) => update({ body: e.target.value })}
        placeholder="Write here. Markdown works: # headings, - lists, **bold**."
        aria-label="Note"
        rows={Math.max(8, Math.min(30, draft.body.split("\n").length + 2))}
        className={`${FIELD} resize-y text-[15px] leading-relaxed`}
      />

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={deleting}
          onClick={() => update({ shared: !draft.shared })}
          aria-pressed={draft.shared}
          className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors ${
            draft.shared
              ? "border-ember-500/60 bg-ember-500/15 text-ember-200"
              : "border-ink-700 text-ink-300 hover:border-ink-500"
          }`}
        >
          {draft.shared ? <Eye size={13} /> : <EyeOff size={13} />}
          {draft.shared ? "Player sharing on" : "Player sharing off"}
        </button>
        <span className="flex-1" />
        {confirming ? (
          <span className="flex items-center gap-1 rounded-md border border-red-500/40 bg-red-500/10 py-0.5 pl-2 pr-0.5 text-[11px] text-red-200">
            Delete this note?
            <Button
              variant="danger"
              size="sm"
              autoFocus
              onClick={() => void handleDelete()}
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                e.preventDefault();
                setConfirming(false);
              }}
            >
              Delete
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setConfirming(false)}
            >
              Keep
            </Button>
          </span>
        ) : (
          <Button
            variant="danger"
            size="sm"
            disabled={deleting}
            onClick={() => setConfirming(true)}
          >
            <Trash2 size={13} /> Delete
          </Button>
        )}
      </div>

      <p className="text-xs text-ink-400">
        Sharing lets other players open this note on their devices. The GM can
        show it as a handout on TV even when sharing is off.
      </p>

      {error && <p className="text-xs text-red-300">{error}</p>}
    </div>
  );
}
