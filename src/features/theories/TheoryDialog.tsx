import { X } from "lucide-react";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { Button } from "@/components/Button";
import {
  AWAY_NOTE,
  MAX_LABEL,
  MAX_TEXT,
  PIN_WARNING,
} from "@/lib/theories/board.js";
import { kindForPlayers } from "@/features/player/player-views";
import { displayName } from "@/features/sessions/session-model";
import type { ElementSummary } from "@/lib/types";

import { pinnable, type ShownBoard, type ShownCard } from "./theory-model";

const FIELD =
  "w-full rounded-md border border-ink-700 bg-ink-950 px-3 py-2 text-sm text-ink-100 outline-none placeholder:text-ink-600 focus:border-ember-500";
const ROW =
  "flex w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-sm text-ink-100 hover:bg-ink-800 focus-visible:bg-ink-800";
/** Scrolls under its field. Above the keyboard of a phone held sideways
 *  nothing would be left of it, so there the whole dialog scrolls. */
const LIST =
  "min-h-0 flex-1 overflow-y-auto [@media(max-height:20rem)]:flex-none";

/** A native modal: it keeps focus inside, closes on Escape and gives focus
 *  back to what opened it. */
export function TheoryDialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    node.querySelector<HTMLElement>("[data-first]")?.focus();
    return () => node.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby={heading}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="m-auto max-h-[90dvh] w-[min(92vw,28rem)] flex-col gap-3 overflow-y-auto rounded-xl border border-ink-700 bg-ink-900 p-4 text-ink-200 shadow-xl backdrop:bg-black/60 open:flex"
    >
      <header className="flex items-center justify-between gap-2">
        <h2 id={heading} className="text-base font-semibold text-ink-100">
          {title}
        </h2>
        <Button size="sm" variant="ghost" aria-label="Close" onClick={onClose}>
          <X size={14} />
        </Button>
      </header>
      {children}
    </dialog>
  );
}

function Left({ text, max }: { text: string; max: number }) {
  const left = max - Array.from(text.trim()).length;
  return (
    <span
      className={`text-xs ${left < 0 ? "text-red-300" : "text-ink-500"}`}
      aria-live={left < 20 ? "polite" : "off"}
    >
      {left < 0 ? `${-left} too many` : `${left} left`}
    </span>
  );
}

/** Writing a card, or changing one. */
export function TextDialog({
  title,
  text: initial = "",
  action,
  away,
  onSave,
  onClose,
}: {
  title: string;
  text?: string;
  action: string;
  /** The table is out of reach: what was typed stays, to save later. */
  away: boolean;
  onSave: (text: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(initial);
  const ok = text.trim() !== "" && Array.from(text.trim()).length <= MAX_TEXT;
  return (
    <TheoryDialog title={title} onClose={onClose}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (ok && !away) onSave(text);
        }}
      >
        <textarea
          data-first
          rows={5}
          value={text}
          aria-label="What you think is going on"
          placeholder="The mayor never leaves the house by day."
          onChange={(event) => setText(event.target.value)}
          className={`${FIELD} resize-none`}
        />
        {away && (
          <p role="status" className="text-xs text-ink-200">
            {AWAY_NOTE}
          </p>
        )}
        <div className="flex items-center justify-between">
          <Left text={text} max={MAX_TEXT} />
          <Button type="submit" size="sm" disabled={!ok || away}>
            {action}
          </Button>
        </div>
      </form>
    </TheoryDialog>
  );
}

/** What a thread says. Empty is fine. */
export function LabelDialog({
  title,
  label: initial,
  away,
  onSave,
  onClose,
}: {
  title: string;
  label: string;
  /** The table is out of reach: what was typed stays, to save later. */
  away: boolean;
  onSave: (label: string) => void;
  onClose: () => void;
}) {
  const [label, setLabel] = useState(initial);
  const ok = Array.from(label.trim()).length <= MAX_LABEL;
  return (
    <TheoryDialog title={title} onClose={onClose}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (ok && !away) onSave(label);
        }}
      >
        <input
          data-first
          value={label}
          aria-label="Label"
          placeholder="works for"
          onChange={(event) => setLabel(event.target.value)}
          className={FIELD}
        />
        {away && (
          <p role="status" className="text-xs text-ink-200">
            {AWAY_NOTE}
          </p>
        )}
        <div className="flex items-center justify-between">
          <Left text={label} max={MAX_LABEL} />
          <Button type="submit" size="sm" disabled={!ok || away}>
            Save label
          </Button>
        </div>
      </form>
    </TheoryDialog>
  );
}

/** Picking a page to pin, from those shared with this player. */
export function PinDialog({
  pages,
  board,
  onPin,
  onClose,
}: {
  pages: readonly ElementSummary[];
  board: ShownBoard;
  onPin: (id: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const found = pinnable(pages, board, query);
  const names = showNames(found);
  return (
    <TheoryDialog title="Pin a page" onClose={onClose}>
      <p className="text-xs text-ink-400">{PIN_WARNING}</p>
      <input
        data-first
        type="search"
        value={query}
        aria-label="Search the pages shared with you"
        placeholder="Search the pages shared with you"
        onChange={(event) => setQuery(event.target.value)}
        className={FIELD}
      />
      <ul className={LIST}>
        {names.map(({ id, name, what }) => (
          <li key={id}>
            <button type="button" className={ROW} onClick={() => onPin(id)}>
              <span className="min-w-0 truncate">{name}</span>
              <span className="shrink-0 text-xs text-ink-500">{what}</span>
            </button>
          </li>
        ))}
        {found.length === 0 && (
          <li className="px-3 py-4 text-center text-sm text-ink-500">
            {query.trim()
              ? "No page matches."
              : "Every page shared with you is on the board."}
          </li>
        )}
      </ul>
    </TheoryDialog>
  );
}

/** Pages as rows: their name and kind. */
function showNames(pages: readonly ElementSummary[]) {
  return pages.map((page) => ({
    id: page.id,
    name: displayName(page),
    what: kindForPlayers(page.type).label,
  }));
}

/** Picking the card at the other end of a new thread. */
export function ConnectDialog({
  from,
  cards,
  onConnect,
  onClose,
}: {
  from: ShownCard;
  cards: readonly ShownCard[];
  onConnect: (to: string, label: string) => void;
  onClose: () => void;
}) {
  const [label, setLabel] = useState("");
  const ok = Array.from(label.trim()).length <= MAX_LABEL;
  return (
    <TheoryDialog title={`Connect “${from.name}” to…`} onClose={onClose}>
      {cards.length === 0 ? (
        <p className="text-sm text-ink-400">
          There is no other card to connect it to yet.
        </p>
      ) : (
        <>
          <label className="flex flex-col gap-1 text-xs text-ink-400">
            <span className="flex justify-between">
              What the thread says, if anything
              <Left text={label} max={MAX_LABEL} />
            </span>
            <input
              data-first
              value={label}
              placeholder="works for"
              onChange={(event) => setLabel(event.target.value)}
              className={FIELD}
            />
          </label>
          <ul aria-label="Connect it to" className={LIST}>
            {cards.map((card) => (
              <li key={card.key}>
                <button
                  type="button"
                  disabled={!ok}
                  className={ROW}
                  onClick={() => onConnect(card.id, label)}
                >
                  <span className="min-w-0 truncate">{card.name}</span>
                  <span className="shrink-0 text-xs text-ink-500">
                    {card.what}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </TheoryDialog>
  );
}
