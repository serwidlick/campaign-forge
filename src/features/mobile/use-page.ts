import { useEffect, useState } from "react";

import { useReadMarks } from "@/features/player/use-read-marks";
import type { Element, ElementSummary } from "@/lib/types";

import { usePhoneApp } from "./phone";

export interface PageState {
  /** The page with its body; undefined while it loads, null when it is not
   *  (or no longer) shared. */
  page: Element | null | undefined;
  /** The host did not answer: nothing is known about the page. */
  failed: boolean;
  retry: () => void;
}

/**
 * Whether a map read from `then` may show what is hidden by now: the map
 * itself was changed (its fog too), or a page was taken back that may have
 * been marked on it. Other maps have pictures of their own, so a change to one
 * of those leaves this one, and the player's zoom, alone. Every new list from
 * the host brings new copies, so a reconnect always reads the map again.
 */
function outdated(
  then: Map<string, ElementSummary>,
  now: Map<string, ElementSummary>,
  id: string,
): boolean {
  if (then === now) return false;
  if (then.get(id) !== now.get(id)) return true;
  for (const page of then.keys()) if (!now.has(page)) return true;
  return false;
}

/**
 * One shared page, read again whenever the table changes: what the GM takes
 * back must go. While the host can't be reached a page that is still listed
 * stays as it was, with whatever is being typed on it. A page counts as
 * opened once its body is on screen (`active`). `made` is a page this device
 * has just written, until the host's list has caught up with it.
 */
export function usePage(
  id: string | null,
  active = true,
  made?: Element,
): PageState {
  const { source, byId } = usePhoneApp();
  const [tries, setTries] = useState(0);
  const [loaded, setLoaded] = useState<{
    id: string;
    page: Element | null;
    /** The host's list when it was read. */
    list: Map<string, ElementSummary>;
  } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    if (!id || !active) return;
    let cancelled = false;
    source
      .readElement(id)
      .then((page) => {
        if (cancelled) return;
        setLoaded({ id, page, list: byId });
        setFailed(null);
      })
      .catch(() => {
        if (!cancelled) setFailed(id);
      });
    return () => {
      cancelled = true;
    };
  }, [id, active, source, byId, tries]);

  const listed: ElementSummary | undefined = id ? byId.get(id) : undefined;
  // Once listed, a page that leaves the list is gone, ours or not.
  const [seen, setSeen] = useState(!!listed);
  if (listed && !seen) setSeen(true);
  const mine = loaded?.id === id ? loaded : null;
  const stale =
    mine?.page?.type === "map" &&
    (mine.page.image !== listed?.image || outdated(mine.list, byId, mine.id));
  const known = mine && !stale ? mine.page : undefined;
  const page = listed
    ? known === undefined
      ? made
      : known
    : !seen && made
      ? made
      : null;

  const marks = source.readMarks;
  const { read, updated } = useReadMarks(marks);
  const shown = active ? page?.id : undefined;
  const version = page?.version;
  useEffect(() => {
    if (shown && read) marks?.open([shown], version);
  }, [shown, version, read, updated, marks]);

  return {
    page,
    failed: failed === id && page === undefined,
    retry: () => {
      setFailed(null);
      setTries((n) => n + 1);
    },
  };
}
