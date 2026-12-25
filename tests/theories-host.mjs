import { applyEdit } from "../src/lib/theories/board.js";

// A stand-in for the host's side of the board (src-tauri/src/storage/theories.rs
// has the real one, with its own tests): it names rows, knows a repeated
// request and counts what it sends to one seat.
export function fakeHost() {
  let rev = 0;
  let rows = { cards: [], threads: [] };
  let id = null;
  const names = new Map();
  const removed = new Map();
  const host = {
    /** Every request that arrived, repeats included. */
    asked: [],
    get rows() {
      return rows;
    },
    readOnly: false,
    frame: () => ({
      view: "seat",
      rev,
      ...(id && { id, readOnly: host.readOnly }),
      ...structuredClone(rows),
    }),
    /** An edit by someone else. */
    change(next) {
      id ??= "board";
      rows = next(structuredClone(rows));
      rev += 1;
    },
    drop() {
      id = null;
      rows = { cards: [], threads: [] };
      rev += 1;
    },
    answer(board, edit) {
      host.asked.push(edit);
      const ok = (rowId) => ({
        status: 200,
        body: { ...(rowId && { id: rowId }), board: host.frame() },
      });
      const no = (status, error) => ({ status, body: { error } });
      if (!edit) {
        id ??= "board";
        rev += 1;
        return ok();
      }
      if (board !== id) return no(404, "gone");
      const all = [...rows.cards, ...rows.threads];
      if (edit.op.startsWith("add")) {
        const known = names.get(edit.id);
        if (known) return ok(known);
        if (edit.text === "too much") return no(409, "The board is full.");
        const name = "host-" + (names.size + 1);
        names.set(edit.id, name);
        rows = applyEdit(rows, { ...edit, id: name });
        for (const row of [...rows.cards, ...rows.threads]) row.by ||= "Tam";
        rev += 1;
        return ok(name);
      }
      if (edit.op === "restore") {
        rows = removed.get(edit.id);
        rev += 1;
        return ok(edit.id);
      }
      if (!all.some((row) => row.id === edit.id)) return no(404, "gone");
      if (edit.op.startsWith("remove")) removed.set(edit.id, rows);
      rows = applyEdit(rows, edit);
      rev += 1;
      return ok(edit.id);
    },
  };
  return host;
}
