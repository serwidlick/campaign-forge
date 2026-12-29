import { Lock, Plus, Users } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { noteAuthorLabel, ownsNote } from "@/features/player/player-model";
import { flushPlayerEditors } from "@/features/player/player-saves";
import { snippet } from "@/features/player/player-views";
import { errorMessage } from "@/lib/tauri";
import type { ElementSummary } from "@/lib/types";

import { firstField } from "./first-field";
import { usePhoneApp } from "./phone";
import { Sheet } from "./Sheet";
import { FIELD, PRIMARY, SECTION } from "./styles";
import { TabHeader } from "./ui";

/** How many cards get the first words of their note. */
const PREVIEWS = 30;

/** Your notes, and those others let you read. */
export function Notes() {
  const { source, me, gm } = usePhoneApp();
  const [writing, setWriting] = useState(false);
  const [mine, others] = useMemo(() => {
    const notes = source.elements
      .filter((e) => e.type === "note")
      .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
    const own = (e: ElementSummary) => ownsNote(e, me.playerName, me.playerId);
    return [notes.filter(own), notes.filter((e) => !own(e))];
  }, [source.elements, me]);
  const first = useFirstWords([...mine, ...others].slice(0, PREVIEWS));

  return (
    <>
      <TabHeader title="My notes" />
      <main className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 pt-1 pb-[100px]">
        {mine.length === 0 && (
          <p className="px-8 py-12 text-center text-ink-300">
            No notes yet. What you write stays between you and {gm.name} until
            you share it.
          </p>
        )}
        {mine.map((note) => (
          <NoteCard key={note.id} note={note} text={first(note)}>
            {note.shared === true ? (
              <>
                <Users size={15} aria-hidden /> Everyone can read this
              </>
            ) : (
              <>
                <Lock size={15} aria-hidden /> Only you and {gm.name}
              </>
            )}
          </NoteCard>
        ))}
        {others.length > 0 && (
          <h2 className={`${SECTION} px-2 pt-4 pb-1`}>From the others</h2>
        )}
        {others.map((note) => (
          <NoteCard key={note.id} note={note} text={first(note)}>
            {noteAuthorLabel(note, source.players ?? []) ?? "The GM"}
          </NoteCard>
        ))}
      </main>
      {source.createNote && (
        <button
          type="button"
          onClick={() => setWriting(true)}
          className="phone-spare absolute right-4 bottom-[calc(var(--phone-nav)+20px)] flex h-[60px] items-center gap-2.5 rounded-[20px] bg-ember-500 pr-6 pl-5 font-bold text-ink-950 shadow-[0_8px_24px_rgba(0,0,0,0.4)]"
        >
          <Plus size={24} aria-hidden /> New note
        </button>
      )}
      {writing && <NewNote onClose={() => setWriting(false)} />}
    </>
  );
}

function NoteCard({
  note,
  text,
  children,
}: {
  note: ElementSummary;
  text: string | undefined;
  children: React.ReactNode;
}) {
  const { open } = usePhoneApp();
  return (
    <button
      type="button"
      onClick={() => open(note.id)}
      className="flex shrink-0 flex-col gap-1 rounded-[22px] bg-ink-900 px-[18px] py-4 text-left"
    >
      <span className="font-serif text-lg leading-snug font-semibold [overflow-wrap:anywhere]">
        {note.name}
      </span>
      {text && (
        <span className="line-clamp-2 text-[15px] text-ink-200">{text}</span>
      )}
      <span className="mt-1 flex items-center gap-1.5 text-[13px] text-ink-300">
        {children}
      </span>
    </button>
  );
}

/** The start of each note, read once for each version of it. */
function useFirstWords(notes: ElementSummary[]) {
  const { source } = usePhoneApp();
  const [texts, setTexts] = useState<Record<string, string>>({});
  const keyOf = (note: ElementSummary) => `${note.id}/${note.updatedAt ?? ""}`;
  const missing = notes
    .filter((note) => texts[keyOf(note)] === undefined)
    .map((note) => `${note.id}\n${keyOf(note)}`)
    .join("\n\n");
  useEffect(() => {
    if (!missing) return;
    let cancelled = false;
    void Promise.all(
      missing.split("\n\n").map(async (line) => {
        const [id = "", key = ""] = line.split("\n");
        const page = await source.readElement(id).catch(() => null);
        return [key, page ? snippet(page.body, 140) : ""] as const;
      }),
    ).then((read) => {
      if (!cancelled)
        setTexts((all) => ({ ...all, ...Object.fromEntries(read) }));
    });
    return () => {
      cancelled = true;
    };
  }, [missing, source]);
  return (note: ElementSummary) => texts[keyOf(note)];
}

/** The title first: it names the file the GM gets. */
function NewNote({ onClose }: { onClose: () => void }) {
  const { source, push } = usePhoneApp();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create(close: (then?: () => void) => void) {
    const title = name.trim();
    if (!title || busy || !source.createNote) return;
    setBusy(true);
    setError(null);
    try {
      if (!(await flushPlayerEditors())) return;
      const made = await source.createNote({ name: title, body: "" });
      close(() => push({ at: "page", id: made.id, made }));
    } catch (err) {
      setError(`Could not create: ${errorMessage(err)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title="New note" onClose={onClose}>
      {(close) => (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void create(close);
          }}
        >
          <label className="block pt-1 text-[15px] text-ink-200">
            What is it about?
            <input
              ref={firstField}
              value={name}
              onChange={(event) => setName(event.target.value)}
              className={`${FIELD} mt-1.5 h-[60px] text-lg`}
            />
          </label>
          {error && (
            <p role="alert" className="mt-3 text-[15px]">
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={busy || !name.trim()}
            className={`${PRIMARY} mt-5 w-full`}
          >
            Start writing
          </button>
        </form>
      )}
    </Sheet>
  );
}
