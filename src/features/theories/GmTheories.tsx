import { Lightbulb, Trash2 } from "lucide-react";
import { useMemo, useRef, useState } from "react";

import { Button } from "@/components/Button";
import { playersOf } from "@/features/table/players-model";
import { audienceIn, onForPlayers } from "@/features/plugins/plugin-model";
import { storage } from "@/lib/tauri";
import type { ElementSummary } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";

import type { CanvasHandle } from "./TheoryCanvas";
import { TheoryWorkspace } from "./TheoryWorkspace";
import {
  THEORIES,
  hiddenNote,
  lockedNote,
  partyBoard,
  readBoard,
  showBoard,
} from "./theory-model";

const load = (path: string) => storage.readAsset(path);

/**
 * The players' board as the GM sees it: all of it, to read. It comes from
 * the page itself, so it is there with no table open.
 */
export function GmTheories({
  pageId,
  onOpen,
}: {
  /** The page to show; without one, the board the party uses. */
  pageId?: string;
  onOpen: (pageId: string) => void;
}) {
  const canvas = useRef<CanvasHandle>(null);
  const campaign = useCampaignStore((s) => s.campaign);
  const elements = useCampaignStore((s) => s.elements);
  const page =
    pageId === undefined
      ? partyBoard(elements)
      : (elements.find((e) => e.id === pageId) ?? null);
  const players = useMemo(() => playersOf(campaign), [campaign]);
  const rows = useMemo(
    () => (page ? readBoard(page, players) : null),
    [page, players],
  );
  const board = useMemo(() => {
    const shown = showBoard(
      rows ?? { cards: [], threads: [] },
      elements,
      "A deleted page",
    );
    const marked = new Map(
      shown.cards.map((card) => [
        card.id,
        card.element === undefined
          ? card
          : { ...card, hidden: hiddenNote(card.page, players) },
      ]),
    );
    return {
      cards: [...marked.values()],
      threads: shown.threads.map((thread) => ({
        ...thread,
        start: marked.get(thread.start.id)!,
        end: marked.get(thread.end.id)!,
      })),
    };
  }, [rows, elements, players]);
  const forPlayers = onForPlayers(audienceIn(campaign, THEORIES));
  const locked = page && lockedNote(page);

  return (
    <section
      aria-label="Theories"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
    >
      <header className="flex items-start gap-3 border-b border-ink-800 px-6 py-4">
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">
            Theories
          </div>
          <h2 className="mt-0.5 flex items-center gap-2 font-serif text-2xl font-semibold text-ink-100">
            <Lightbulb size={20} className="shrink-0 text-ember-400" />
            <span className="min-w-0 truncate">
              {page?.name ?? "What is going on?"}
            </span>
          </h2>
          <p className="mt-1 text-xs text-ink-400">
            This is the players’ board. You can read it, not change it. A dashed
            card is one that some players can’t see.
          </p>
          {!forPlayers && (
            <p className="mt-1 text-xs text-ink-400">
              Players can’t open it now: Theories is switched off for them in
              Plugins.
            </p>
          )}
          {locked && <p className="mt-1 text-xs text-amber-200">{locked}</p>}
        </div>
        {page && <DeleteBoard key={page.id} page={page} />}
      </header>
      {rows ? (
        <TheoryWorkspace
          board={board}
          pages={[]}
          assets={{ scope: "local", load }}
          edits={null}
          canvas={canvas}
          empty="The players have not put anything on the board yet."
          onOpen={onOpen}
        />
      ) : (
        <p className="m-auto max-w-sm px-6 py-10 text-center text-sm text-ink-400">
          {page
            ? "There is no board on this page that this version can read. The file is kept as it is."
            : "Nobody has started a board yet. Any player at the table can."}
        </p>
      )}
    </section>
  );
}

/** Asks once, in place: it is the players' work. */
function DeleteBoard({ page }: { page: ElementSummary }) {
  const remove = useCampaignStore((s) => s.deleteElement);
  const [asking, setAsking] = useState(false);
  if (!asking)
    return (
      <Button size="sm" variant="ghost" onClick={() => setAsking(true)}>
        <Trash2 size={13} /> Delete…
      </Button>
    );
  return (
    <div role="group" aria-label="Delete this board" className="text-right">
      <p className="max-w-60 text-xs text-ink-300">
        Move the players’ board to Recently deleted? You can restore it for 30
        days.
      </p>
      <Button
        size="sm"
        variant="danger"
        autoFocus
        onClick={() => void remove(page.id)}
      >
        Move to Recently deleted
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>
        Keep it
      </Button>
    </div>
  );
}
