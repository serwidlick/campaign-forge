import { useEffect, type RefObject } from "react";

import stylesheet from "@/lib/table-rolls.css?url";
import { mountTableRolls } from "@/lib/table-rolls.js";
import { useTableStore } from "@/stores/table-store";

/** Keeps the card for what the GM asks to have rolled in `bar`, which needs
 *  room of its own along the bottom of the player's screen. */
export function useTableRolls(bar: RefObject<HTMLElement | null>) {
  const rolls = useTableStore((s) => s.rolls);
  useEffect(() => {
    const parent = bar.current;
    if (!parent || !rolls) return;
    const node = mountTableRolls({ parent, stylesheet });
    rolls.attach(node);
    return () => {
      rolls.detach();
      node.remove();
    };
  }, [rolls, bar]);
}
