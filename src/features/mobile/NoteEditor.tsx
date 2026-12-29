import { ArrowLeft, Check, Trash2, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useNoteDraft } from "@/features/player/use-note-draft";
import type { Element, NoteInput } from "@/lib/types";

import { usePhoneApp } from "./phone";
import { Sheet } from "./Sheet";
import { ICON_BUTTON, PRIMARY, QUIET } from "./styles";
import { PauseIcon, SwitchRow } from "./ui";
import { useCaretInView } from "./use-caret-in-view";

/** A note of your own: the whole screen is paper. */
export function NoteEditor({
  element,
  fresh,
  onSave,
  onDelete,
}: {
  element: Element;
  /** Made a moment ago: ready to write in. */
  fresh: boolean;
  onSave: (input: NoteInput) => Promise<Element>;
  onDelete: () => Promise<void>;
}) {
  const { back, gm, settled } = usePhoneApp();
  const [confirming, setConfirming] = useState(false);
  const { draft, status, error, deleting, update, remove, retry, discard } =
    useNoteDraft({ element, onSave, onDelete, onDeleted: back });
  const words = useRef<HTMLTextAreaElement>(null);
  useCaretInView(words);

  useEffect(() => {
    if (status === "failed") return settled;
  }, [status, settled]);
  return (
    <>
      <header className="flex shrink-0 items-center pt-[var(--phone-top)] pr-2 pb-1 pl-2">
        <button
          type="button"
          aria-label="Back to my notes"
          onClick={back}
          className={ICON_BUTTON}
        >
          <ArrowLeft size={24} />
        </button>
        <span
          role="status"
          className="flex min-w-0 flex-1 items-center gap-1.5 text-sm text-ink-300"
        >
          {status === "saved" && <Check size={17} aria-hidden />}
          {status === "failed" && <TriangleAlert size={17} aria-hidden />}
          {status === "saved"
            ? "Saved"
            : status === "failed"
              ? "Not saved"
              : "Saving…"}
        </span>
        <button
          type="button"
          aria-label="Delete this note"
          disabled={deleting}
          onClick={() => setConfirming(true)}
          className={ICON_BUTTON}
        >
          <Trash2 size={22} />
        </button>
        <PauseIcon />
      </header>
      {error && (
        <div
          role="alert"
          className="mx-4 mb-2 rounded-[20px] bg-red-500/15 px-[18px] py-3 text-[15px]"
        >
          {error}
          {status === "failed" && (
            <div className="mt-1 flex flex-wrap gap-x-5">
              <button
                type="button"
                onClick={retry}
                className="min-h-11 font-bold"
              >
                Retry
              </button>
              <button type="button" onClick={discard} className="min-h-11">
                Discard draft and use host copy
              </button>
            </div>
          )}
        </div>
      )}
      {/* It scrolls above the keyboard of a phone held sideways, where the
          title and a line of text don't fit together. */}
      <main className="flex min-h-10 flex-1 flex-col overflow-y-auto px-6 pt-2">
        <input
          aria-label="Title"
          value={draft.name}
          placeholder="Title"
          onChange={(event) => update({ name: event.target.value })}
          className="min-h-11 w-full shrink-0 bg-transparent font-serif text-[30px] leading-tight font-semibold placeholder:text-ink-400"
        />
        <textarea
          ref={words}
          autoFocus={fresh}
          aria-label="Note"
          value={draft.body}
          placeholder="Write what you want to remember"
          onChange={(event) => update({ body: event.target.value })}
          className="mt-3 min-h-11 w-full flex-1 resize-none bg-transparent pb-4 font-serif text-[17px] leading-[1.65] text-ink-200 placeholder:text-ink-400"
        />
      </main>
      <SwitchRow
        label="Let other players read this"
        hint={
          draft.shared
            ? "Everyone at the table can read it"
            : `Only you and ${gm.name} can read it`
        }
        on={draft.shared}
        onChange={(shared) => update({ shared })}
        className="phone-while-reading shrink-0 bg-ink-900 px-6 pt-2.5 pb-[calc(var(--phone-bottom)+6px)]"
      />
      {confirming && (
        <Sheet title="Delete this note?" onClose={() => setConfirming(false)}>
          {(close) => (
            <>
              <p className="mb-5 leading-[1.55] text-ink-200">
                It goes from the campaign too. Only {gm.name} can bring it back.
              </p>
              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => close(() => void remove())}
                  className={PRIMARY}
                >
                  Delete
                </button>
                <button type="button" onClick={() => close()} className={QUIET}>
                  Keep it
                </button>
              </div>
            </>
          )}
        </Sheet>
      )}
    </>
  );
}
