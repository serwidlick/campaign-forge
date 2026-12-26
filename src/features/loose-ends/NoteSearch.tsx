import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/Button";
import { PageLink, type Open } from "@/components/PageSection";
import { errorMessage, storage } from "@/lib/tauri";
import type { ElementSummary, SearchHit } from "@/lib/types";

import { unlinkedMentions } from "./loose-ends-model";

/** As many as the search box in the element list asks for. */
const LIMIT = 100;

/** Looks for a page's name typed as plain text in other pages' notes. */
export function NoteSearch({
  page,
  elements,
  onOpen,
}: {
  page: ElementSummary;
  elements: ElementSummary[];
  onOpen: Open;
}) {
  const name = page.name.trim();
  const [search, setSearch] = useState<{
    name: string;
    hits?: SearchHit[];
    error?: string;
  } | null>(null);
  const latest = useRef(0);
  useEffect(
    () => () => {
      latest.current++;
    },
    [],
  );
  if (!name) return null;

  async function run() {
    const request = ++latest.current;
    const finish = (result: { hits: SearchHit[] } | { error: string }) => {
      if (request === latest.current) setSearch({ name, ...result });
    };
    setSearch({ name });
    try {
      finish({ hits: await storage.searchElements(name, LIMIT) });
    } catch (e) {
      finish({ error: errorMessage(e) });
    }
  }

  // A page renamed since was searched for under its old name.
  const shown = search?.name === name ? search : null;
  const found = shown?.hits && unlinkedMentions(shown.hits, page, elements);
  return (
    <div className="mt-1 text-xs text-ink-500">
      <Button
        size="sm"
        variant="ghost"
        className="-ml-2.5"
        aria-label={`Search notes for ${name}`}
        onClick={() => void run()}
      >
        Search notes for this name
      </Button>
      <div role="status">
        {shown && !shown.hits && !shown.error && "Searching…"}
        {shown?.error && `The search failed. ${shown.error}`}
        {found?.length === 0 &&
          `No other page has “${name}” in its text without a link. Beats are not searched.`}
      </div>
      {!!found?.length && (
        <>
          <ul className="mt-1 space-y-1.5 border-l border-ink-800 pl-3">
            {found.map((hit) => (
              <li key={hit.page.id}>
                <PageLink page={hit.page} onOpen={onOpen} />
                <p className="line-clamp-2">{hit.snippet}</p>
              </li>
            ))}
          </ul>
          <p className="mt-1.5">
            To count one of these, open it and type @ to link the name.
          </p>
        </>
      )}
      {shown?.hits?.length === LIMIT && (
        <p>Only the first {LIMIT} matching pages were checked.</p>
      )}
    </div>
  );
}
