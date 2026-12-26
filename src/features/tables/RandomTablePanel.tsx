import { Copy, Dices } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown, {
  defaultUrlTransform,
  type Components,
} from "react-markdown";
import remarkGfm from "remark-gfm";

import { Button } from "@/components/Button";
import { openExternal } from "@/lib/platform";
import { storage } from "@/lib/tauri";
import {
  RANDOM_TABLE_KIND,
  elementIdFromHref,
  type Element,
} from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";

import {
  chainText,
  copyText,
  diceText,
  gapText,
  plainResult,
  rollTable,
  type TablePage,
  type TableRoll,
} from "./roll-table";
import { parseRandomTable, type RandomTable } from "./table-model";

const KEPT = 10;

const EXAMPLE = `| d6  | Rumour                         |
| --- | ------------------------------ |
| 1-3 | The boats come back half empty |
| 4-6 | Someone is paying for silence  |`;

interface Entry {
  key: number;
  roll: TableRoll;
  /** The text that was rolled, to know whether the row is still the same. */
  body: string;
}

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
  const [history, setHistory] = useState<Entry[]>([]);
  const [rolling, setRolling] = useState(false);
  const [copied, setCopied] = useState("");
  const press = useRef(0);
  const latest = history[0];

  // A reply that arrives after the page closed belongs to nobody.
  useEffect(
    () => () => {
      press.current++;
    },
    [],
  );

  async function roll() {
    const mine = ++press.current;
    const campaign = useCampaignStore.getState().campaign?.path;
    const current = () =>
      mine === press.current &&
      useCampaignStore.getState().campaign?.path === campaign;
    setRolling(true);
    setCopied("");
    try {
      const result = await rollTable(
        { id: element.id, type: element.type, name: element.name, body },
        // Stop reading once nobody waits for the rest of the chain.
        (id) =>
          current()
            ? readPage(id)
            : Promise.reject(new Error("This roll was replaced.")),
      );
      if (current())
        setHistory((before) =>
          [
            { key: (before[0]?.key ?? 0) + 1, roll: result, body },
            ...before,
          ].slice(0, KEPT),
        );
    } finally {
      if (mine === press.current) setRolling(false);
    }
  }

  async function copy(result: TableRoll) {
    try {
      await navigator.clipboard.writeText(copyText(result));
      setCopied("Copied");
    } catch {
      setCopied("Could not copy. Select the result and copy it by hand.");
    }
  }

  return (
    <section
      aria-label="Roll this table"
      className="space-y-3 rounded-lg border border-ink-800 bg-ink-900/60 p-4"
    >
      <div className="flex flex-wrap items-center gap-3">
        <Button
          disabled={!table.ready}
          aria-busy={rolling}
          onClick={() => void roll()}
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
          {copied}
        </span>
      </div>

      <div aria-live="polite" aria-atomic="true">
        {latest && <Result key={latest.key} roll={latest.roll} chain />}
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

      {table.rows.length > 0 && (
        <Rows
          table={table}
          chosen={latest?.body === body ? latest.roll.row : null}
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

/** Links to pages of a known other kind need no read: they are just links. */
async function readPage(id: string): Promise<TablePage> {
  const known = useCampaignStore.getState().elements.find((e) => e.id === id);
  if (known && known.type !== RANDOM_TABLE_KIND)
    return { id, type: known.type, name: known.name, body: "" };
  return storage.readElement(id);
}

function methodText({ method }: RandomTable): string {
  if (method.kind === "dice") return `Rolls ${method.dice.text}`;
  return method.kind === "weight"
    ? "Rows come up by weight"
    : "Every row is equally likely";
}

function Result({ roll, chain }: { roll: TableRoll; chain?: boolean }) {
  const rolledOn = roll.next.some((n) => "roll" in n);
  return (
    <div className="space-y-1.5">
      {chain && rolledOn && (
        <p className="text-xs text-ink-400">{chainText(roll)}</p>
      )}
      <div className="flex items-baseline gap-3">
        <span className="shrink-0 font-serif text-3xl font-semibold text-ember-200">
          {roll.came}
        </span>
        <div className="min-w-0 space-y-1 text-[15px] text-ink-100">
          <p className="text-xs text-ink-500">
            {roll.name}
            {roll.row !== null &&
              roll.came !== `row ${roll.row}` &&
              ` · row ${roll.row}`}
          </p>
          {roll.row === null && <p>{gapText(roll)}</p>}
          {roll.cells.map((cell, i) => (
            <div key={i} className="chat-md break-words">
              {roll.cells.length > 1 && cell.header && (
                <span className="text-xs text-ink-500">{cell.header}: </span>
              )}
              <InlineMarkdown>{cell.markdown}</InlineMarkdown>
            </div>
          ))}
          {roll.dice.length > 0 && (
            <p className="text-xs text-ink-500">
              {roll.dice.map(diceText).join(" · ")}
            </p>
          )}
        </div>
      </div>
      {roll.next.length > 0 && (
        <ul className="ml-2 space-y-2 border-l border-ink-700 pl-4">
          {roll.next.map((n, i) => (
            <li key={i}>
              {"roll" in n ? (
                <Result roll={n.roll} />
              ) : (
                <p className="text-xs text-amber-100">
                  {n.label}: {n.stopped}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const Unwrapped = ({ children }: { children?: React.ReactNode }) => (
  <>{children}</>
);

const INLINE: Components = {
  table: Unwrapped,
  thead: () => null,
  tbody: Unwrapped,
  tr: Unwrapped,
  td: Unwrapped,
  a: PageLink,
  // A picture could be fetched from anywhere. Its description is enough.
  img: ({ alt }) => <span>{alt || "picture"}</span>,
};

/**
 * Renders one cell. It stays inside a table while it is parsed, so a result
 * such as `1. A knock` is not mistaken for a list or a heading.
 */
function InlineMarkdown({ children }: { children: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      skipHtml
      // The default drops links between pages along with unsafe schemes.
      urlTransform={(url) =>
        elementIdFromHref(url) ? url : defaultUrlTransform(url)
      }
      components={INLINE}
    >
      {`| |\n| --- |\n| ${children.replace(/\|/g, "\\|")} |`}
    </ReactMarkdown>
  );
}

function PageLink({
  href,
  children,
}: {
  href?: string;
  children?: React.ReactNode;
}) {
  const navigate = useCampaignStore((s) => s.navigate);
  const id = elementIdFromHref(href);
  if (id)
    return (
      <button
        type="button"
        onClick={(e) => void navigate(id, { pane: e.ctrlKey || e.metaKey })}
        title="Click to open here · Ctrl+click to open beside"
        className="element-chip"
      >
        {children}
      </button>
    );
  return (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault();
        if (href) openExternal(href);
      }}
    >
      {children}
    </a>
  );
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
