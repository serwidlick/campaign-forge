import {
  ArrowDown,
  ArrowUp,
  Plus,
  Rows3,
  Text,
  Trash2,
  Undo2,
} from "lucide-react";
import {
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";

import { Button } from "@/components/Button";
import { PageLinkPicker } from "@/features/bible/PageLinkPicker";

import {
  addRow,
  cellShows,
  fillProblem,
  fillRanges,
  moveRow,
  readRows,
  removeRow,
  setCell,
  type SourceRow,
} from "./row-edit";
import { TableViewContext, markedRow } from "./table-view";

interface Step {
  /** Typing in one cell is a single step to undo. */
  what: string;
  before: string;
  after: string;
  /** Where each earlier row went, or null if it was changed or removed. */
  places: Places;
}

type Places = (number | null)[];

const REFUSED =
  "That change would disturb the rest of the page. Use Edit as text instead.";

/**
 * The body editor of a random table: its rows as a grid, or the whole page as
 * text. It holds no copy of the body. Both edit the draft they are given, so
 * the editor's autosave and conflict handling cover either.
 */
export function RandomTableBody({
  body,
  onChange,
  children,
}: {
  body: string;
  onChange: (body: string) => void;
  /** The Markdown text area. */
  children: ReactNode;
}) {
  const source = useMemo(() => readRows(body), [body]);
  // Decided once, so finishing a table by hand never swaps the text area
  // out from under the caret.
  const [byRow, setByRow] = useState(source !== null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [notice, setNotice] = useState("");
  const [inCell, setInCell] = useState(false);
  const cell = useRef<HTMLTextAreaElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const last = steps.at(-1);
  const undoable = last?.after === body;

  const { setGrid, rolled, setRolled } = useContext(TableViewContext);
  const shown = byRow && source !== null;
  useLayoutEffect(() => {
    setGrid(shown);
    return () => setGrid(false);
  }, [shown, setGrid]);
  const marked = markedRow(rolled, body);

  /** Keeps the mark on the row that came up, or drops it with that row. */
  function follow(next: string, place: (row: number) => number | null) {
    if (!rolled || marked === null) return;
    const to = place(marked - 1);
    setRolled({ ...rolled, row: to === null ? null : to + 1, body: next });
  }

  function apply(what: string, next: string | null, places: Places, said = "") {
    if (next === null) {
      setNotice(REFUSED);
      return false;
    }
    setNotice(said);
    if (next === body) return true;
    follow(next, (row) => places[row] ?? null);
    setSteps((before) => {
      const top = before.at(-1);
      const step = { what, before: body, after: next, places };
      if (top?.after !== body) return [step];
      return what.startsWith("cell") && top.what === what
        ? [...before.slice(0, -1), { ...top, after: next }]
        : [...before, step];
    });
    onChange(next);
    return true;
  }

  /** Changes the rows, then keeps the keyboard where the GM would look. */
  function restructure(
    what: string,
    next: string | null,
    places: Places,
    said: string,
    ...focus: string[]
  ) {
    let done = false;
    flushSync(() => {
      done = apply(what, next, places, said);
      if (done) setInCell(false);
    });
    if (!done) return;
    for (const selector of focus) {
      const target = grid.current?.querySelector<HTMLElement>(selector);
      if (!target) continue;
      target.focus();
      return;
    }
  }

  const toggle = (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        variant="ghost"
        aria-pressed={byRow && source !== null}
        disabled={!source}
        className={byRow && source ? "bg-ink-800!" : ""}
        onClick={() => {
          setInCell(false);
          setNotice("");
          setByRow(true);
        }}
      >
        <Rows3 size={13} /> Edit rows
      </Button>
      <Button
        size="sm"
        variant="ghost"
        aria-pressed={!byRow || source === null}
        className={byRow && source ? "" : "bg-ink-800!"}
        onClick={() => setByRow(false)}
      >
        <Text size={13} /> Edit as text
      </Button>
      <span className="text-xs text-ink-500">
        {!source
          ? "Rows can be edited here once the page has a table the app can follow line by line."
          : byRow
            ? "Only the table is shown. The rest of the page is under Edit as text."
            : ""}
      </span>
    </div>
  );

  if (!byRow || !source)
    return (
      <div className="space-y-3">
        {toggle}
        {children}
      </div>
    );

  const { headers, method, rows } = source;
  const tooMany =
    method.kind === "dice" ? fillProblem(rows.length, method.dice) : null;
  const inPlace = rows.map((_, i) => i);
  /** A changed row is no longer the one that was rolled. */
  const except = (row: number): Places =>
    inPlace.map((i) => (i === row ? null : i));
  const swapped = (a: number, b: number): Places =>
    inPlace.map((i) => (i === a ? b : i === b ? a : i));
  const label = (column: number) => headers[column] || `Column ${column + 1}`;

  return (
    <div className="space-y-3" ref={grid}>
      {toggle}
      <PageLinkPicker field={cell} cell={inCell} />
      <div className="overflow-x-auto rounded-md border border-ink-800">
        <table className="w-full text-left text-sm text-ink-200">
          <thead className="text-xs text-ink-500">
            <tr>
              <th scope="col" className="px-2 py-1 font-medium">
                Row
              </th>
              {headers.map((header, i) => (
                <th key={i} scope="col" className="px-2 py-1 font-medium">
                  {header}
                </th>
              ))}
              <th scope="col" className="px-2 py-1 font-medium">
                <span className="sr-only">Move or remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr
                key={r}
                aria-current={r + 1 === marked ? "true" : undefined}
                className={`border-t border-ink-800 align-top ${r + 1 === marked ? "bg-ember-500/20" : ""}`}
              >
                <th
                  scope="row"
                  className="w-8 px-2 py-2 text-xs font-normal text-ink-500"
                >
                  {r + 1}
                </th>
                {row.tooLong ? (
                  <td colSpan={headers.length} className="px-2 py-1.5">
                    <LongRow row={row} columns={headers.length} />
                  </td>
                ) : (
                  headers.map((_, c) => (
                    <td
                      key={c}
                      className={`px-1 py-1 ${c === 0 && method.kind !== "equal" ? "w-24" : ""}`}
                    >
                      <CellField
                        label={`${label(c)}, row ${r + 1}`}
                        value={row.cells[c] ?? ""}
                        onFocus={(field) => {
                          cell.current = field;
                          setInCell(true);
                        }}
                        onChange={(text) =>
                          apply(
                            `cell ${r} ${c}`,
                            setCell(body, r, c, text),
                            except(r),
                          )
                        }
                      />
                    </td>
                  ))
                )}
                <td className="whitespace-nowrap px-1 py-1.5 text-right">
                  <RowButton
                    label={`Move row ${r + 1} up`}
                    name={`up-${r}`}
                    disabled={r === 0}
                    onClick={() =>
                      restructure(
                        "move",
                        moveRow(body, r, r - 1),
                        swapped(r, r - 1),
                        `Row ${r + 1} is now row ${r}.`,
                        `[name=up-${r - 1}]:enabled`,
                        `[name=down-${r - 1}]`,
                      )
                    }
                  >
                    <ArrowUp size={13} />
                  </RowButton>
                  <RowButton
                    label={`Move row ${r + 1} down`}
                    name={`down-${r}`}
                    disabled={r === rows.length - 1}
                    onClick={() =>
                      restructure(
                        "move",
                        moveRow(body, r, r + 1),
                        swapped(r, r + 1),
                        `Row ${r + 1} is now row ${r + 2}.`,
                        `[name=down-${r + 1}]:enabled`,
                        `[name=up-${r + 1}]`,
                      )
                    }
                  >
                    <ArrowDown size={13} />
                  </RowButton>
                  <RowButton
                    label={`Remove row ${r + 1}`}
                    name={`remove-${r}`}
                    onClick={() =>
                      restructure(
                        "remove",
                        removeRow(body, r),
                        inPlace.map((i) =>
                          i === r ? null : i > r ? i - 1 : i,
                        ),
                        `Row ${r + 1} removed.`,
                        `[name=remove-${r}]`,
                        `[name=remove-${r - 1}]`,
                        "[name=add-row]",
                      )
                    }
                  >
                    <Trash2 size={13} />
                  </RowButton>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="ghost"
          name="add-row"
          onClick={() =>
            restructure(
              "add",
              addRow(body),
              inPlace,
              `Row ${rows.length + 1} added.`,
              `tbody tr:nth-child(${rows.length + 1}) textarea`,
            )
          }
        >
          <Plus size={13} /> Add row
        </Button>
        {method.kind === "dice" && (
          <Button
            size="sm"
            variant="ghost"
            disabled={rows.length === 0 || tooMany !== null}
            title={`Give every row an equal share of ${method.dice.min} to ${method.dice.max}`}
            onClick={() => {
              const next = fillRanges(body);
              const after = next === null ? null : readRows(next);
              restructure(
                "fill",
                next,
                rows.map((row, i) =>
                  after?.rows[i]?.line === row.line ? i : null,
                ),
                "Ranges filled.",
              );
            }}
          >
            Fill ranges evenly
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={!undoable}
          onClick={() => {
            if (!last) return;
            setSteps(steps.slice(0, -1));
            setInCell(false);
            setNotice("Undone.");
            follow(last.before, (row) => {
              const from = last.places.indexOf(row);
              return from < 0 ? null : from;
            });
            onChange(last.before);
          }}
        >
          <Undo2 size={13} /> Undo
        </Button>
        {tooMany && <span className="text-xs text-ink-400">{tooMany}</span>}
        <span role="status" className="text-xs text-ink-400">
          {notice}
        </span>
      </div>
    </div>
  );
}

function RowButton({
  label,
  ...rest
}: { label: string } & React.ComponentPropsWithoutRef<"button">) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="rounded p-1 text-ink-500 hover:bg-ink-800 hover:text-ink-200 disabled:opacity-30"
      {...rest}
    />
  );
}

function LongRow({ row, columns }: { row: SourceRow; columns: number }) {
  return (
    <>
      <code className="break-words text-xs text-ink-300">{row.line}</code>
      <span className="block text-xs text-amber-100">
        {row.cells.length} cells instead of {columns}. Use Edit as text to
        choose what to keep.
      </span>
    </>
  );
}

/**
 * One cell as Markdown. A cell cannot store the space at the end of what is
 * being typed, so the field keeps showing the typed text while it still
 * stands for what is on the page.
 */
function CellField({
  label,
  value,
  onFocus,
  onChange,
}: {
  label: string;
  value: string;
  onFocus: (field: HTMLTextAreaElement) => void;
  onChange: (text: string) => boolean;
}) {
  const [typed, setTyped] = useState(value);
  return (
    <textarea
      rows={1}
      aria-label={label}
      value={cellShows(typed) === value ? typed : value}
      onFocus={(e) => onFocus(e.currentTarget)}
      onKeyDown={(e) => {
        // A cell is one line. Pasted line breaks become spaces.
        if (e.key === "Enter" && !e.nativeEvent.isComposing) e.preventDefault();
      }}
      onChange={(e) => {
        const text = e.target.value.replace(/[\r\n]+/g, " ");
        if (onChange(text)) setTyped(text);
      }}
      className="block w-full min-w-16 resize-none rounded border border-transparent bg-transparent px-1.5 py-1 text-sm text-ink-100 [field-sizing:content] hover:border-ink-700 focus:border-ember-500 focus:bg-ink-900 focus:outline-none"
    />
  );
}
