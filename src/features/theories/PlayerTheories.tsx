import { Lightbulb, Pin, Undo2, X } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";

import { Button } from "@/components/Button";
import type { PlayerSource } from "@/features/player/player-model";
import { useRemoteBack } from "@/features/table/use-remote-back";
import { AWAY_NOTE, BOARD_NOTE, PIN_WARNING } from "@/lib/theories/board.js";

import type { CanvasHandle } from "./TheoryCanvas";
import { TheoryWorkspace } from "./TheoryWorkspace";
import { showBoard } from "./theory-model";
import { useTheories } from "./use-theories";

const NO_CARDS = { cards: [], threads: [] };

/** The Theories area of the player view: the party's one shared board. */
export function PlayerTheories({
  source,
  onOpen,
  onBack,
  active = true,
}: {
  source: PlayerSource;
  onOpen: (pageId: string) => void;
  /** Back, when nothing on the board is left to close. */
  onBack: () => void;
  /** False while a page lies over the board: Back is that page's then. */
  active?: boolean;
}) {
  const { theories, elements } = source;
  const now = useTheories(theories);
  const canvas = useRef<CanvasHandle>(null);
  useRemoteBack(() => {
    if (!canvas.current?.back()) onBack();
  }, active);
  const rows = now?.board ?? null;
  const board = useMemo(
    () => showBoard(rows ?? NO_CARDS, elements),
    [rows, elements],
  );
  if (!theories || !now) return null;
  return (
    <section
      aria-label="Theories"
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-ink-950"
    >
      <header className="border-b border-ink-800 bg-ink-900 px-4 py-2">
        <h2 className="flex items-center gap-2 font-serif text-lg font-semibold text-ink-100">
          <Lightbulb size={16} className="text-ember-400" /> What is going on?
        </h2>
        <p className="text-xs text-ink-400">{BOARD_NOTE}</p>
      </header>
      {!now.connected && (
        <p
          role="status"
          className="bg-ink-800 px-4 py-1.5 text-xs text-ink-200"
        >
          {AWAY_NOTE}
        </p>
      )}
      {rows?.readOnly && (
        <p className="bg-ink-800 px-4 py-1.5 text-xs text-ink-200">
          This board can only be read for now. Ask the GM to open it.
        </p>
      )}
      {now.error && (
        <div
          role="alert"
          className="flex items-center gap-2 bg-red-500/10 px-4 py-1.5 text-sm text-red-200"
        >
          <span className="flex-1">{now.error}</span>
          <Button
            size="sm"
            variant="ghost"
            aria-label="Dismiss"
            onClick={() => theories.clearError()}
          >
            <X size={13} />
          </Button>
        </div>
      )}
      {now.undo && (
        <UndoBar
          key={now.undo.id}
          card={now.undo.card}
          disabled={!now.canEdit}
          onUndo={() => theories.undo()}
        />
      )}
      {rows ? (
        <TheoryWorkspace
          board={board}
          pages={elements}
          assets={{ scope: "player", load: source.readAsset }}
          edits={now.canEdit ? theories : null}
          canvas={canvas}
          empty="Nothing here yet. Write what you suspect, or pin something you know."
          onOpen={onOpen}
        />
      ) : (
        <div className="m-auto flex max-w-sm flex-col items-center gap-3 px-6 py-10 text-center text-sm text-ink-400">
          <Lightbulb size={28} className="text-ink-700" />
          <p>
            Pin what you know, write what you suspect and connect the two. One
            board for the whole party.
          </p>
          <Button
            disabled={!now.connected || now.busy}
            onClick={() => theories.start()}
          >
            Start a board
          </Button>
        </div>
      )}
    </section>
  );
}

function UndoBar({
  card,
  disabled,
  onUndo,
}: {
  card: boolean;
  disabled: boolean;
  onUndo: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // The button that removed it is gone, and focus with it.
    if (document.activeElement === document.body)
      button.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div
      role="status"
      className="flex items-center gap-2 border-b border-ink-800 bg-ink-900 px-4 py-1 text-xs text-ink-300"
    >
      <span className="flex-1">
        {card ? "Card removed, with its threads." : "Thread removed."}
      </span>
      <Button
        ref={button}
        size="sm"
        variant="ghost"
        disabled={disabled}
        onClick={onUndo}
      >
        <Undo2 size={13} /> Undo
      </Button>
    </div>
  );
}

/** In the reader: puts the open page on the board. */
export function PinToTheories({
  source,
  pageId,
}: {
  source: PlayerSource;
  pageId: string;
}) {
  const now = useTheories(source.theories);
  if (!source.theories || !now?.board) return null;
  const pinned = now.board.cards.some((card) => card.element === pageId);
  if (!pinned && !now.canEdit) return null;
  return (
    <Button
      size="sm"
      variant="ghost"
      // Not `disabled`: that would drop the focus of whoever just pressed it.
      aria-disabled={pinned}
      title={PIN_WARNING}
      onClick={() => {
        if (!pinned) source.theories?.pin(pageId);
      }}
    >
      <Pin size={13} /> {pinned ? "On the theory board" : "Pin to theories"}
    </Button>
  );
}
