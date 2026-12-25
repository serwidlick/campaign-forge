import { Cable, ExternalLink, Pencil, Tag, Trash2 } from "lucide-react";

import { Button } from "@/components/Button";
import { Portrait } from "@/features/images/Portrait";
import { portraitOf, type AssetLoader } from "@/features/images/portrait-model";

import {
  addedBy,
  threadsOf,
  type ShownBoard,
  type ShownCard,
  type ShownThread,
} from "./theory-model";

/** What can be done to a card or a thread; the dialogs are the owner's. */
export interface CardActions {
  onEdit: (card: ShownCard) => void;
  onConnect: (card: ShownCard) => void;
  onRemove: (card: ShownCard) => void;
  onLabel: (thread: ShownThread) => void;
  onCut: (thread: ShownThread) => void;
}

export interface Assets {
  scope: string;
  load: AssetLoader;
}

/**
 * The board as text: every card with its threads under it, and the same
 * actions as on the board. The way in for a narrow phone, a screen reader
 * or a TV remote.
 */
export function TheoryList({
  board,
  assets,
  actions,
  onOpen,
}: {
  board: ShownBoard;
  assets: Assets;
  /** Null when the board can only be read. */
  actions: CardActions | null;
  onOpen: (pageId: string) => void;
}) {
  return (
    <ul aria-label="Cards" className="mx-auto w-full max-w-3xl space-y-3 p-4">
      {board.cards.map((card) => {
        const threads = threadsOf(board, card);
        return (
          <li
            key={card.key}
            aria-label={card.name}
            className={`rounded-xl border bg-ink-900 p-3 ${
              card.hidden
                ? "border-dashed border-amber-500/70"
                : "border-ink-800"
            }`}
          >
            <div className="flex items-start gap-3">
              {card.element !== undefined && (
                <Portrait
                  path={card.page ? portraitOf(card.page) : null}
                  name={card.name}
                  kind={card.page?.type ?? ""}
                  size={36}
                  scope={assets.scope}
                  load={assets.load}
                />
              )}
              <div className="min-w-0 flex-1">
                <p
                  dir="auto"
                  className="whitespace-pre-wrap break-words text-sm text-ink-100"
                >
                  {card.text ?? card.name}
                </p>
                <p className="mt-0.5 text-xs text-ink-500">
                  {card.what} · {addedBy(card)}
                </p>
                {card.hidden && (
                  <p className="mt-1 text-xs text-amber-200">
                    {card.hidden.note}
                  </p>
                )}
              </div>
            </div>
            {threads.length > 0 && (
              <ul aria-label="Connected to" className="mt-2 space-y-1">
                {threads.map(({ thread, other }) => (
                  <li
                    key={thread.key}
                    className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md bg-ink-850 px-2 py-1 text-xs text-ink-300"
                  >
                    <Cable
                      aria-hidden
                      size={12}
                      className="shrink-0 text-ember-400"
                    />
                    <span className="min-w-0 break-words">
                      {thread.label && (
                        <>
                          <span dir="auto" className="text-ink-100">
                            {thread.label}
                          </span>
                          {": "}
                        </>
                      )}
                      <span dir="auto">{other.name}</span>
                    </span>
                    {actions && (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Label the thread to ${other.name}`}
                          onClick={() => actions.onLabel(thread)}
                        >
                          <Tag size={12} /> Label
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Remove the thread to ${other.name}`}
                          onClick={() => actions.onCut(thread)}
                        >
                          <Trash2 size={12} /> Remove
                        </Button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <CardButtons card={card} actions={actions} onOpen={onOpen} />
          </li>
        );
      })}
    </ul>
  );
}

/** Open, Edit, Connect to… and Remove, as far as they apply to a card. */
export function CardButtons({
  card,
  actions,
  onOpen,
}: {
  card: ShownCard;
  actions: CardActions | null;
  onOpen: (pageId: string) => void;
}) {
  const { page } = card;
  if (!page && !actions) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-1">
      {page && (
        <Button
          size="sm"
          variant="ghost"
          aria-label={`Open ${card.name}`}
          onClick={() => onOpen(page.id)}
        >
          <ExternalLink size={12} /> Open
        </Button>
      )}
      {actions && (
        <>
          {card.text !== undefined && (
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Edit ${card.name}`}
              onClick={() => actions.onEdit(card)}
            >
              <Pencil size={12} /> Edit
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Connect ${card.name} to another card`}
            onClick={() => actions.onConnect(card)}
          >
            <Cable size={12} /> Connect to…
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Remove ${card.name}`}
            onClick={() => actions.onRemove(card)}
          >
            <Trash2 size={12} /> Remove
          </Button>
        </>
      )}
    </div>
  );
}
