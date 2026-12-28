import { Eye, EyeOff, Trash2 } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/Button";
import type { Element, NoteInput } from "@/lib/types";

import { useNoteDraft } from "./use-note-draft";

const FIELD =
  "w-full rounded-md border border-ink-700 bg-ink-900 px-3 py-2 text-ink-100 outline-none placeholder:text-ink-600 focus:border-ember-500";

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
  const { draft, status, error, deleting, update, remove, retry, discard } =
    useNoteDraft({ element, onSave, onDelete, onDeleted, onNameChange });
  const [confirming, setConfirming] = useState(false);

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
            <Button size="sm" variant="ghost" onClick={retry}>
              Retry
            </Button>
            <Button size="sm" variant="ghost" onClick={discard}>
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
              onClick={() => {
                setConfirming(false);
                void remove();
              }}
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
