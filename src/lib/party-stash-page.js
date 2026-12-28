// The party stash on the phone page. Everything the host sends is set as
// text, never as HTML.
import {
  Claims,
  amountText,
  chosenAmount,
  coinsText,
  hasLeft,
  leftText,
  openClaims,
  outcomeText,
} from "./party-stash.js";

const UNSAVED =
  "Your sheet has changes that aren’t saved yet. Open it and sort them out first.";

/**
 * Draws the stash into `root` and keeps what the player is choosing while
 * live updates come in. `page` is what this module needs of the phone page:
 *
 * - `characters()`: the player's own, as `{id, name}`
 * - `playerId()`: set once this phone is paired
 * - `saved(id)`: resolves to whether a sheet has no unsaved edits left
 * - `send(path, body)`: posts to the table and resolves to its answer
 * - `open(id)`: shows a page
 */
export function mountStash(root, page) {
  const claims = new Claims();
  const chosen = new Map();
  const said = new Map();
  let stash = null;
  let busy = null;
  let character = null;

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function button(text, key, run) {
    const node = make("button", "mini", text);
    node.type = "button";
    node.setAttribute("data-key", key);
    node.disabled = busy !== null;
    node.onclick = run;
    return node;
  }

  /** Runs one request for an entry. Its answer is shown on that entry. */
  async function run(entry, action) {
    if (busy) return;
    busy = entry.id;
    said.delete(entry.id);
    paint();
    try {
      // How it went shows on the entry, with the next live update.
      await action();
    } catch (error) {
      said.set(
        entry.id,
        error.message === "Failed to fetch"
          ? "Lost the GM. Try again; it won’t count twice."
          : error.message,
      );
    }
    busy = null;
    paint();
  }

  function take(entry, target) {
    const amount = chosenAmount(entry, chosen.get(entry.id) ?? entry.qty);
    if (!amount) {
      said.set(entry.id, "Choose how much first.");
      paint();
      return;
    }
    void run(entry, async () => {
      if (target && !(await page.saved(target))) throw new Error(UNSAVED);
      await claims.make(
        entry.id,
        target ? { character: target, ...amount } : amount,
        (claim) => page.send("/api/stash/claims", claim),
      );
      chosen.delete(entry.id);
    });
  }

  function giveBack(entry, claim) {
    void run(entry, async () => {
      for (const { id } of page.characters())
        if (!(await page.saved(id))) throw new Error(UNSAVED);
      await page.send("/api/stash/claims/" + claim.id + "/return");
    });
  }

  function amounts(entry) {
    const box = make("div", "stash-amounts");
    const field = (label, most, value, set) => {
      const wrap = make("label", null, label);
      const input = make("input");
      input.type = "number";
      input.inputMode = "numeric";
      input.min = "0";
      input.max = String(most);
      input.value = String(value);
      input.setAttribute("aria-label", label + " of " + entry.name);
      input.setAttribute("data-key", entry.id + "." + label);
      input.disabled = busy !== null;
      input.oninput = () => set(input.value);
      wrap.appendChild(input);
      box.appendChild(wrap);
    };
    if (entry.coins) {
      for (const [unit, most] of Object.entries(entry.coins)) {
        if (!most) continue;
        field(unit, most, chosen.get(entry.id)?.[unit] ?? 0, (value) =>
          chosen.set(entry.id, { ...chosen.get(entry.id), [unit]: value }),
        );
      }
    } else if (entry.qty > 1) {
      field("Take", entry.qty, chosen.get(entry.id) ?? entry.qty, (value) =>
        chosen.set(entry.id, value),
      );
    }
    return box;
  }

  function paintEntry(entry, target, may) {
    const row = make("li", "stash-entry");
    const head = make("div", "stash-head");
    head.appendChild(make("strong", null, entry.name));
    head.appendChild(make("span", "stash-left", leftText(entry)));
    row.appendChild(head);
    if (entry.weight) row.appendChild(make("div", "row-note", entry.weight));
    if (entry.notes) row.appendChild(make("p", "stash-notes", entry.notes));
    if (entry.claimedBy?.length)
      row.appendChild(
        make(
          "div",
          "row-note",
          (stash.held ? "Held by " : "Claimed by ") +
            entry.claimedBy.join(", "),
        ),
      );
    const actions = make("div", "stash-actions");
    if (may && hasLeft(entry)) {
      const fields = amounts(entry);
      if (fields.childNodes.length) actions.appendChild(fields);
      actions.appendChild(
        button(
          busy === entry.id
            ? "Claiming…"
            : stash.approval
              ? "Ask for it"
              : "Take it",
          entry.id + ".take",
          () => take(entry, target),
        ),
      );
    }
    if (entry.item)
      actions.appendChild(
        button("Open page", entry.id + ".open", () => page.open(entry.item)),
      );
    if (actions.childNodes.length) row.appendChild(actions);
    for (const claim of openClaims(entry)) {
      const line = make("div", "stash-mine");
      line.appendChild(
        make(
          "span",
          null,
          outcomeText(claim.state) +
            ": " +
            (claim.coins ? coinsText(claim.coins) : amountText(claim)),
        ),
      );
      if (claim.state === "done" || claim.state === "asked")
        line.appendChild(
          button(
            claim.state === "asked" ? "Never mind" : "Put back",
            claim.id + ".return",
            () => giveBack(entry, claim),
          ),
        );
      row.appendChild(line);
    }
    const note = said.get(entry.id);
    if (note) {
      const line = make("div", "error", note);
      line.setAttribute("role", "alert");
      row.appendChild(line);
    }
    return row;
  }

  function paint() {
    const active = document.activeElement;
    const key =
      active && root.contains(active) ? active.getAttribute("data-key") : null;
    const parts = [];
    const mine = stash && !stash.held ? page.characters() : [];
    if (!mine.some((c) => c.id === character)) character = mine[0]?.id ?? null;
    const may = !!stash && (stash.held ? !!page.playerId() : !!character);
    if (stash && !may)
      parts.push(
        make(
          "p",
          "row-note",
          stash.held
            ? "Ask the GM to pair this phone with you to take things."
            : "Ask the GM to assign you a character to take things.",
        ),
      );
    else if (stash?.approval)
      parts.push(make("p", "row-note", "The GM decides who gets what."));
    if (mine.length > 1) {
      const label = make("label", "stash-for", "For ");
      const select = make("select");
      select.setAttribute("data-key", "character");
      select.disabled = busy !== null;
      for (const { id, name } of mine) {
        const option = make("option", null, name);
        option.value = id;
        option.selected = id === character;
        select.appendChild(option);
      }
      select.onchange = () => (character = select.value);
      label.appendChild(select);
      parts.push(label);
    }
    const list = make("ul", "stash-list");
    for (const entry of stash?.entries ?? [])
      list.appendChild(paintEntry(entry, character, may));
    if (!stash?.entries.length)
      list.appendChild(make("li", "row-note", "Nothing here yet."));
    parts.push(list);
    root.replaceChildren(...parts);
    if (key) {
      for (const node of root.querySelectorAll("[data-key]"))
        if (node.getAttribute("data-key") === key) node.focus();
    }
  }

  /** The Item page a row of a character's sheet came from, if it is known. */
  function itemOf(sheet, row) {
    return (
      stash?.links?.find((l) => l.character === sheet && l.row === row)?.item ??
      null
    );
  }

  return {
    itemOf,
    isOpen: () => stash !== null,
    /** The stash as the host now sends it, or null when it is closed. */
    update(next) {
      stash = next?.open ? next : null;
      const own = (stash?.entries ?? []).flatMap((entry) => entry.mine ?? []);
      // Answered after all, so a lost answer is no error any more.
      for (const entry of claims.note(own).keys()) said.delete(entry);
      const known = new Set(stash?.entries.map((entry) => entry.id));
      for (const map of [chosen, said])
        for (const id of map.keys()) if (!known.has(id)) map.delete(id);
      paint();
    },
    paint,
  };
}
