import { createContext, useMemo, useState } from "react";

/** The row that came up, and the exact text its number belongs to. */
export interface RolledRow {
  /** Counted from 1. Null when no row came up or it is no longer there. */
  row: number | null;
  body: string;
}

interface TableView {
  /** Whether the rows can be edited in the grid below the Roll panel. */
  grid: boolean;
  setGrid: (shown: boolean) => void;
  rolled: RolledRow | null;
  setRolled: (rolled: RolledRow | null) => void;
}

/** What the Roll panel and the body editor of one open page share. */
export const TableViewContext = createContext<TableView>({
  grid: false,
  setGrid: () => {},
  rolled: null,
  setRolled: () => {},
});

export function useTableViewState(): TableView {
  const [grid, setGrid] = useState(false);
  const [rolled, setRolled] = useState<RolledRow | null>(null);
  return useMemo(() => ({ grid, setGrid, rolled, setRolled }), [grid, rolled]);
}

/** The row to mark in this text, or null once the text has moved on. */
export function markedRow(rolled: RolledRow | null, body: string) {
  return rolled?.body === body ? rolled.row : null;
}
