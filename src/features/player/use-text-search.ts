import { useCallback, useEffect, useMemo, useRef } from "react";
import { useSyncExternalStore } from "react";

import { TextSearch, type TextSearchState } from "@/lib/text-search.js";

import type { PlayerSource } from "./player-model";

const NONE: TextSearchState = { matches: [], status: "idle" };

/** The pages whose text has the words, as the host answers while the player
 *  types. Always idle at a host that cannot search. */
export function useTextSearch(
  source: PlayerSource,
  query: string,
): TextSearchState {
  const latest = useRef(source);
  useEffect(() => {
    latest.current = source;
  }, [source]);
  const { elements, playerId, playerName } = source;
  const can = source.search !== undefined;
  // Someone else's matches are never carried over, not even for a moment.
  const person = `${playerId ?? ""}/${playerName ?? ""}`;
  const search = useMemo(
    () =>
      can
        ? { person, box: new TextSearch((q) => ask(latest.current, q)) }
        : null,
    [can, person],
  )?.box;
  useEffect(() => () => search?.stop(), [search]);
  useEffect(() => search?.list(elements), [search, elements]);
  useEffect(() => search?.type(query), [search, query]);
  const subscribe = useCallback(
    (onChange: () => void) => search?.onChange(onChange) ?? (() => {}),
    [search],
  );
  const state = () => search?.state ?? NONE;
  return useSyncExternalStore(subscribe, state, state);
}

async function ask(source: PlayerSource, query: string) {
  return (await source.search?.(query)) ?? [];
}
