import { Copy, Dices } from "lucide-react";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef } from "react";

import { Button } from "@/components/Button";
import type { Element } from "@/lib/types";

import { RollResult } from "./RollResult";
import { chainText, plainResult } from "./roll-table";
import { parseRandomTable, type RandomTable } from "./table-model";
import { TableViewContext, markedRow } from "./table-view";
import { useTableRoll } from "./use-table-roll";

const EXAMPLE = `| d6  | Rumour                         |
| --- | ------------------------------ |
| 1-3 | The boats come back half empty |
| 4-6 | Someone is paying for silence  |`;

/**
 * Rolls the first table in the body. `body` is the text as it stands in the
 * editor, saved or not, so what is rolled is what the GM sees. Results live
 * here only: a roll never writes a file or touches the draft.
 */
export function RandomTablePanel({
  element,
  body,
}: {
  element: Element;
  body: string;
}) {
  const table = useMemo(() => parseRandomTable(body), [body]);
  const { history, rolling, notice, roll, copy } = useTableRoll();
  const latest = history[0];
  const { grid, rolled, setRolled } = useContext(TableViewContext);

  useLayoutEffect(() => {
    if (!latest) return;
    setRolled({ row: latest.roll.row, body: latest.body });
    return () => setRolled(null);
  }, [latest, setRolled]);

  return (
    <section
      aria-label="Roll this table"
      className="space-y-3 rounded-lg border border-ink-800 bg-ink-900/60 p-4"
    >
      <div className="flex flex-wrap items-center gap-3">
        <Button
          disabled={!table.ready}
          aria-busy={rolling}
          onClick={() =>
            void roll(() => ({
              id: element.id,
              type: element.type,
              name: element.name,
              body,
            }))
          }
        >
          <Dices size={15} /> {latest ? "Roll again" : "Roll"}
        </Button>
        {latest && (
          <Button variant="ghost" onClick={() => void copy(latest.roll)}>
            <Copy size={14} /> Copy
          </Button>
        )}
        {table.ready && (
          <span className="text-xs text-ink-400">{methodText(table)}</span>
        )}
        <span role="status" className="text-xs text-ink-400">
          {notice}
        </span>
      </div>

      <div aria-live="polite" aria-atomic="true">
        {latest && <RollResult key={latest.key} roll={latest.roll} chain />}
      </div>

      {table.problems.length > 0 && (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
          <p className="font-semibold">Check this table</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {table.problems.map((problem, i) => (
              <li key={i}>{problem}</li>
            ))}
          </ul>
        </div>
      )}
      {!table.ready && <FormatHelp />}

      {/* The grid shows the same rows, so one of the two is enough. */}
      {!grid && table.rows.length > 0 && (
        <Rows
          table={table}
          chosen={markedRow(rolled, body)}
          roll={latest?.key}
        />
      )}

      {history.length > 1 && (
        <div>
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">
            Earlier rolls
          </h3>
          <ol className="mt-1 space-y-0.5 text-xs text-ink-400">
            {history.slice(1).map((entry) => (
              <li key={entry.key}>
                <span className="text-ink-500">{chainText(entry.roll)}:</span>{" "}
                {plainResult(entry.roll)}
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}

function methodText({ method }: RandomTable): string {
  if (method.kind === "dice") return `Rolls ${method.dice.text}`;
  return method.kind === "weight"
    ? "Rows come up by weight"
    : "Every row is equally likely";
}

/** The table as the app reads it, numbered to match the problems. */
function Rows({
  table,
  chosen,
  roll,
}: {
  table: RandomTable;
  chosen: number | null;
  roll?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLTableRowElement>(null);
  // Scroll the box alone, so rolling never moves the page.
  useEffect(() => {
    if (!box.current || !row.current) return;
    const { offsetTop, offsetHeight } = row.current;
    const { scrollTop, clientHeight } = box.current;
    if (
      offsetTop < scrollTop ||
      offsetTop + offsetHeight > scrollTop + clientHeight
    )
      box.current.scrollTop = offsetTop - clientHeight / 2;
  }, [chosen, roll]);
  return (
    <div
      ref={box}
      role="region"
      aria-label="Table rows"
      tabIndex={0}
      className="relative max-h-64 overflow-auto rounded-md border border-ink-800 focus-visible:outline-2 focus-visible:outline-ember-500"
    >
      <table className="w-full text-left text-xs text-ink-200">
        <thead className="text-ink-500">
          <tr>
            <th scope="col" className="px-2 py-1 font-medium">
              Row
            </th>
            {table.headers.map((header, i) => (
              <th key={i} scope="col" className="px-2 py-1 font-medium">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((r) => (
            <tr
              key={r.number}
              ref={r.number === chosen ? row : undefined}
              aria-current={r.number === chosen ? "true" : undefined}
              className={`border-t border-ink-800 align-top ${
                r.number === chosen
                  ? "bg-ember-500/20 text-ink-100"
                  : r.usable
                    ? ""
                    : "text-ink-500"
              }`}
            >
              <td className="px-2 py-1 text-ink-500">{r.number}</td>
              {r.cells.map((cell, i) => (
                <td key={i} className="px-2 py-1">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FormatHelp() {
  return (
    <div className="space-y-2 text-xs text-ink-400">
      <p>
        The first column says how to roll. Head it with dice such as{" "}
        <code>d6</code> or <code>2d6+1</code> and give each row a number or
        range, or head it <strong>Weight</strong> and give each row a whole
        number. With any other heading, every row is equally likely.
      </p>
      <pre className="overflow-x-auto rounded-md bg-ink-800 p-3 font-mono text-ink-200">
        {EXAMPLE}
      </pre>
    </div>
  );
}
