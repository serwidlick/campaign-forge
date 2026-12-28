import { useEffect, useRef, useState } from "react";

import { errorMessage, storage } from "@/lib/tauri";
import { RANDOM_TABLE_KIND } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";

import {
  copyText,
  rollTable,
  type TablePage,
  type TableRoll,
} from "./roll-table";

const KEPT = 10;

export interface RollEntry {
  key: number;
  roll: TableRoll;
  /** The text that was rolled, to know whether the row is still the same. */
  body: string;
}

/** Links to pages of a known other kind need no read: they are just links. */
async function readPage(id: string): Promise<TablePage> {
  const known = useCampaignStore.getState().elements.find((e) => e.id === id);
  if (known && known.type !== RANDOM_TABLE_KIND)
    return { id, type: known.type, name: known.name, body: "" };
  return storage.readElement(id);
}

/**
 * Rolls and the last ten results, kept in memory while the caller is mounted.
 * A reply is dropped once a newer roll has started, the campaign has changed
 * or the page has closed.
 */
export function useTableRoll() {
  const [history, setHistory] = useState<RollEntry[]>([]);
  const [rolling, setRolling] = useState(false);
  /** The outcome of the last copy or roll that needs words. */
  const [notice, setNotice] = useState("");
  const press = useRef(0);

  // A reply that arrives after the page closed belongs to nobody.
  useEffect(
    () => () => {
      press.current++;
    },
    [],
  );

  async function roll(load: () => TablePage | Promise<TablePage>) {
    const mine = ++press.current;
    const campaign = useCampaignStore.getState().campaign?.path;
    const current = () =>
      mine === press.current &&
      useCampaignStore.getState().campaign?.path === campaign;
    setRolling(true);
    setNotice("");
    try {
      const page = await load();
      if (!current()) return;
      const result = await rollTable(page, (id) =>
        // Stop reading once nobody waits for the rest of the chain.
        current()
          ? readPage(id)
          : Promise.reject(new Error("This roll was replaced.")),
      );
      if (current())
        setHistory((before) =>
          [
            { key: (before[0]?.key ?? 0) + 1, roll: result, body: page.body },
            ...before,
          ].slice(0, KEPT),
        );
    } catch (error) {
      if (current()) setNotice(errorMessage(error));
    } finally {
      if (mine === press.current) setRolling(false);
    }
  }

  async function copy(result: TableRoll) {
    try {
      await navigator.clipboard.writeText(copyText(result));
      setNotice("Copied");
    } catch {
      setNotice("Could not copy. Select the result and copy it by hand.");
    }
  }

  return { history, rolling, notice, setNotice, roll, copy };
}
