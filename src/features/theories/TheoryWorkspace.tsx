import { List, PenLine, Pin, Waypoints } from "lucide-react";
import { useState, type RefObject } from "react";

import { Button } from "@/components/Button";
import type { TheoryBoard } from "@/lib/theories/board.js";
import { isTv } from "@/lib/platform";
import type { ElementSummary } from "@/lib/types";
import { useNarrow } from "@/lib/use-media-query";

import {
  ConnectDialog,
  LabelDialog,
  PinDialog,
  TextDialog,
} from "./TheoryDialog";
import { TheoryCanvas, type CanvasHandle } from "./TheoryCanvas";
import { TheoryList, type Assets, type CardActions } from "./TheoryList";
import { connectable, type ShownBoard } from "./theory-model";

type Dialog =
  | { kind: "write" }
  | { kind: "pin" }
  | { kind: "edit" | "connect"; card: string }
  | { kind: "label"; thread: string };

type Layout = "list" | "board";
/** The way this device last looked at a board. */
const LAYOUT_KEY = "cf.theories.view";

function storedLayout(): Layout | null {
  try {
    const word = localStorage.getItem(LAYOUT_KEY);
    return word === "list" || word === "board" ? word : null;
  } catch {
    return null;
  }
}

/**
 * The theory board, as a list or laid out. With `edits` everything on it can be changed;
 * without, it can only be read.
 */
export function TheoryWorkspace({
  board,
  pages,
  assets,
  edits,
  empty,
  canvas,
  onOpen,
}: {
  board: ShownBoard;
  /** What can be pinned. */
  pages: readonly ElementSummary[];
  assets: Assets;
  edits: TheoryBoard | null;
  /** Said when there are no cards. */
  empty: string;
  /** The board while it is laid out, so Back can close what is open on it. */
  canvas: RefObject<CanvasHandle | null>;
  onOpen: (pageId: string) => void;
}) {
  const narrow = useNarrow();
  const [picked, setPicked] = useState(storedLayout);
  // A small screen and a remote have an easier time with a list.
  const layout = picked ?? (narrow || isTv ? "list" : "board");
  const [dialog, setDialog] = useState<Dialog | null>(null);
  function pick(next: Layout) {
    setPicked(next);
    try {
      localStorage.setItem(LAYOUT_KEY, next);
    } catch {
      // Private browsing: it lasts as long as the screen does.
    }
  }
  const close = () => setDialog(null);
  // By key, which stays when the host names a new card. A card or thread
  // someone else removes takes its dialog with it.
  const card =
    dialog && "card" in dialog
      ? board.cards.find((c) => c.key === dialog.card)
      : undefined;
  const thread =
    dialog?.kind === "label"
      ? board.threads.find((t) => t.key === dialog.thread)
      : undefined;
  const actions: CardActions | null = edits && {
    onEdit: (c) => setDialog({ kind: "edit", card: c.key }),
    onConnect: (c) => setDialog({ kind: "connect", card: c.key }),
    onRemove: (c) => void edits.remove(c.id),
    onLabel: (t) => setDialog({ kind: "label", thread: t.key }),
    onCut: (t) => void edits.remove(t.id),
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-1 border-b border-ink-800 px-3 py-1.5">
        {edits && (
          <>
            <Button size="sm" onClick={() => setDialog({ kind: "write" })}>
              <PenLine size={13} /> Write a card
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setDialog({ kind: "pin" })}
            >
              <Pin size={13} /> Pin a page
            </Button>
          </>
        )}
        {/* A remote goes to what is nearest, so nothing is far apart on a TV. */}
        {!isTv && <span className="flex-1" />}
        <div role="group" aria-label="Show the cards as" className="flex">
          {(
            [
              ["list", "List", List],
              ["board", "Board", Waypoints],
            ] as const
          ).map(([id, label, Icon]) => (
            <Button
              key={id}
              size="sm"
              variant="ghost"
              aria-pressed={layout === id}
              className="aria-pressed:bg-ink-800 aria-pressed:text-ember-300"
              onClick={() => pick(id)}
            >
              <Icon size={13} /> {label}
            </Button>
          ))}
        </div>
      </div>
      {layout === "board" ? (
        <TheoryCanvas
          ref={canvas}
          board={board}
          empty={empty}
          assets={assets}
          edits={edits}
          actions={actions}
          onOpen={onOpen}
        />
      ) : board.cards.length === 0 ? (
        <p className="m-auto max-w-sm px-6 py-10 text-center text-sm text-ink-400">
          {empty}
        </p>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <TheoryList
            board={board}
            assets={assets}
            actions={actions}
            onOpen={onOpen}
          />
        </div>
      )}

      {dialog?.kind === "write" && (
        <TextDialog
          title="Write a card"
          action="Add card"
          away={!edits}
          onSave={(text) => {
            const key = edits?.write(text, canvas.current?.centre());
            close();
            if (key) canvas.current?.show(key);
          }}
          onClose={close}
        />
      )}
      {edits && dialog?.kind === "pin" && (
        <PinDialog
          pages={pages}
          board={board}
          onPin={(id) => {
            const key = edits.pin(id, canvas.current?.centre());
            close();
            if (key) canvas.current?.show(key);
          }}
          onClose={close}
        />
      )}
      {dialog?.kind === "edit" && card && (
        <TextDialog
          title="Edit card"
          text={card.text}
          action="Save card"
          away={!edits}
          onSave={(text) => {
            if (text.trim() !== card.text) edits?.edit(card.id, text);
            close();
          }}
          onClose={close}
        />
      )}
      {edits && dialog?.kind === "connect" && card && (
        <ConnectDialog
          from={card}
          cards={connectable(board, card)}
          onConnect={(to, label) => {
            edits.connect(card.id, to, label);
            close();
          }}
          onClose={close}
        />
      )}
      {thread && (
        <LabelDialog
          title={`Between “${thread.start.name}” and “${thread.end.name}”`}
          label={thread.label}
          away={!edits}
          onSave={(label) => {
            if (label.trim() !== thread.label) edits?.label(thread.id, label);
            close();
          }}
          onClose={close}
        />
      )}
    </div>
  );
}
