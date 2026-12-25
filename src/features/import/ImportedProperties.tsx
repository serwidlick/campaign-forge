import { useEffect, useState } from "react";

import { Button } from "@/components/Button";
import { canManageMedia, vaultImport } from "@/lib/tauri";
import type { ImportedProperties as Properties } from "@/lib/types";

/**
 * The properties a page's note had in its vault, read from the import
 * record. They are never part of the page, so players cannot receive them
 * unless the GM copies them into it.
 */
export function ImportedProperties({
  id,
  canCopy,
  onCopy,
}: {
  id: string;
  canCopy: boolean;
  onCopy: (yaml: string) => void;
}) {
  const [found, setFound] = useState<Properties | null>(null);
  useEffect(() => {
    if (!canManageMedia()) return;
    let current = true;
    vaultImport
      .properties(id)
      .then((next) => current && setFound(next))
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [id]);
  if (!found) return null;
  return (
    <details className="mx-auto mt-10 max-w-3xl rounded-lg border border-ink-800 px-4 py-2 text-xs text-ink-400">
      <summary className="cursor-pointer font-medium text-ink-300">
        Imported properties
      </summary>
      <p className="mt-2">
        From {found.key} in {found.source}. Only you can see these. They are
        kept in the import record, not on this page.
      </p>
      <pre className="my-2 max-h-72 overflow-auto rounded bg-ink-900 p-3 font-mono whitespace-pre-wrap text-ink-200">
        {found.properties.trimEnd()}
      </pre>
      <div className="flex flex-wrap items-center gap-3 pb-1">
        <Button
          size="sm"
          variant="ghost"
          disabled={!canCopy}
          onClick={() => onCopy(found.properties)}
        >
          Copy to notes
        </Button>
        <span>
          {canCopy
            ? "Adds them to the top of the page. Players see them if you share the page without a Players know section."
            : "This page is shared without a Players know section, so players would see a copy. Add the section first."}
        </span>
      </div>
    </details>
  );
}
