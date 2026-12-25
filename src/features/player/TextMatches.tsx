import { Highlight } from "@/components/Highlight";
import { Portrait } from "@/features/images/Portrait";
import { portraitOf } from "@/features/images/portrait-model";
import { displayName } from "@/features/sessions/session-model";
import type { TextSearchState } from "@/lib/text-search.js";
import type { ElementSummary } from "@/lib/types";

import type { PlayerSource } from "./player-model";
import { kindForPlayers } from "./player-views";

/** A listed page and the words around the match in its text. */
export interface TextHit {
  element: ElementSummary;
  excerpt: string;
}

/** The end of the list while searching: pages with the words in their text,
 *  below those whose name or tags match. */
export function TextMatches({
  hits,
  status,
  query,
  selectedId,
  load,
  onOpen,
}: {
  hits: TextHit[];
  status: TextSearchState["status"];
  query: string;
  selectedId: string | null;
  load: PlayerSource["readAsset"];
  onOpen: (id: string) => void;
}) {
  const said =
    status === "searching"
      ? "Searching the text…"
      : status === "failed"
        ? "Could not search the text of the pages."
        : hits.length === 0
          ? "Nothing more in the text."
          : "In the text";
  return (
    <li>
      <p
        role="status"
        className="mt-2 border-t border-ink-800 px-4 pb-1 pt-2 text-[11px] text-ink-500"
      >
        {said}
        {status === "done" && hits.length > 0 && (
          <span className="sr-only">
            {`: ${hits.length} ${hits.length === 1 ? "page" : "pages"}`}
          </span>
        )}
      </p>
      {hits.length > 0 && (
        <ul aria-label="Matches in the text">
          {hits.map(({ element: e, excerpt }) => (
            <li key={e.id}>
              <button
                type="button"
                onClick={() => onOpen(e.id)}
                className={`flex w-full items-start gap-3 px-4 py-2 text-left transition-colors ${
                  e.id === selectedId ? "bg-ink-700/60" : "hover:bg-ink-800"
                }`}
              >
                <Portrait
                  path={portraitOf(e)}
                  name={e.name}
                  kind={e.type}
                  size={30}
                  scope="player"
                  load={load}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-1.5">
                    <span className="truncate text-sm text-ink-100">
                      {displayName(e)}
                    </span>
                    <span className="shrink-0 text-[11px] text-ink-500">
                      {kindForPlayers(e.type).label}
                    </span>
                  </span>
                  <span className="line-clamp-3 text-xs leading-snug break-words text-ink-400">
                    <Highlight text={excerpt} query={query} />
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
