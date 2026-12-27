import { useMemo } from "react";

import { playerRelations } from "@/features/bible/relation-model";
import { displayName } from "@/features/sessions/session-model";
import type { ElementSummary } from "@/lib/types";

/** How a shared page is related to the others this player can open. The
 *  words are plain text; the pages are buttons a TV remote can reach. */
export function PlayerRelations({
  id,
  elements,
  onOpen,
}: {
  id: string;
  elements: ElementSummary[];
  onOpen: (id: string) => void;
}) {
  const relations = useMemo(
    () => playerRelations(elements, id),
    [elements, id],
  );
  if (relations.length === 0) return null;
  return (
    <section aria-label="Relations">
      <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-500">
        Relations
      </div>
      <ul className="space-y-1 text-sm text-ink-300">
        {relations.map(({ text, otherFirst, page }, index) => {
          const link = (
            <button
              type="button"
              onClick={() => onOpen(page.id)}
              className="element-chip"
            >
              {displayName(page)}
            </button>
          );
          return (
            <li key={index} className="break-words">
              {otherFirst ? (
                <>
                  {link} {text} this page
                </>
              ) : (
                <>
                  {text} {link}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
