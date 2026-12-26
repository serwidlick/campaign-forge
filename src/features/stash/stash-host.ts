import { useTableStore } from "@/stores/table-store";

/** Whether this window's GM can have the stash: an older host has none. */
export function useStashHost() {
  return useTableStore(
    (s) => !s.session?.gm || s.session.info.partyStashV1 === true,
  );
}
