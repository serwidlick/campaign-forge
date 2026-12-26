/**
 * The theory board on the phone page: the list, with every action but
 * moving cards around, which needs the laid-out board of the app. The host
 * serves this file at `/theories/page.js`; `src-tauri/web/player.html` loads
 * it when the GM has the board on for players.
 *
 * Whatever a player wrote goes on screen through `textContent` alone.
 */
import {
  AWAY_NOTE,
  BOARD_NOTE,
  MAX_LABEL,
  MAX_TEXT,
  PIN_WARNING,
  TheoryBoard,
} from "./board.js";

const count = (text) => Array.from(text.trim()).length;

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text, onClick, label) {
  const node = make("button", "", text);
  node.type = "button";
  if (label) node.setAttribute("aria-label", label);
  node.addEventListener("click", onClick);
  return node;
}

/** What a player typed, which may be in any script. */
function written(tag, className, text) {
  const node = make(tag, className, text);
  node.dir = "auto";
  return node;
}

/**
 * The cards with what they are of. A pin whose page this browser does not
 * have is left out with its threads: a page can come a moment after the
 * board, or leave before it.
 */
export function listCards(board, pages, kindOf) {
  const byId = new Map(pages.map((page) => [page.id, page]));
  const cards = board.cards.flatMap((card) => {
    if (card.element === undefined)
      return [{ ...card, name: card.text ?? "", what: "Written card" }];
    const page = byId.get(card.element);
    return page ? [{ ...card, name: page.name, what: kindOf(page) }] : [];
  });
  const shown = new Map(cards.map((card) => [card.id, card]));
  return cards.map((card) => ({
    ...card,
    threads: board.threads.flatMap((thread) => {
      const end =
        thread.from === card.id
          ? thread.to
          : thread.to === card.id
            ? thread.from
            : null;
      const other = shown.get(end);
      return other ? [{ ...thread, other }] : [];
    }),
  }));
}

export class TheoryPage {
  #board;
  #pages;
  #kindOf;
  #open;
  #onChange;
  #parts;
  /** Drawn cards by key, each with what it was drawn from. */
  #drawn = new Map();
  #cards = [];
  #dialog = null;
  #pin = null;

  /**
   * `send` as for TheoryBoard. `pages()` lists the pages shared with this
   * player, `kindOf(page)` names a page's kind, `open(id)` shows one, and
   * `onChange(on)` hears whether the board is on for this player.
   */
  constructor({ host, send, pages, kindOf, open, onChange }) {
    this.#pages = pages;
    this.#kindOf = kindOf;
    this.#open = open;
    this.#onChange = onChange;
    this.#board = new TheoryBoard({ send });
    this.#parts = this.#build(host);
    this.#board.onChange(() => this.render());
  }

  receive(frame) {
    this.#board.receive(frame);
    // Pages were shared, renamed or withdrawn.
    if (frame.delta) this.render();
  }

  connected(on) {
    this.#board.connected(on);
  }

  dispose() {
    this.#close();
    this.#board.dispose();
    this.#parts.host.replaceChildren();
    this.#drawn.clear();
    this.#pin = null;
  }

  /** Pins a page from the reader; hidden while there is nothing to pin to. */
  pinButton(id) {
    const node = button("Pin to theories", () => {
      // Not `disabled`, which would drop the focus of whoever pressed it.
      if (node.getAttribute("aria-disabled") !== "true") this.#board.pin(id);
    });
    node.className = "theory-pin";
    node.title = PIN_WARNING;
    this.#pin = { id, node };
    this.#drawPin();
    return node;
  }

  #build(host) {
    const part = (tag, className, text) => {
      const node = make(tag, className, text);
      host.append(node);
      return node;
    };
    part("p", "theory-note", BOARD_NOTE);
    const away = part("p", "theory-note strong", AWAY_NOTE);
    away.setAttribute("role", "status");
    const locked = part(
      "p",
      "theory-note strong",
      "This board can only be read for now. Ask the GM to open it.",
    );
    const error = part("div", "theory-bar error");
    error.setAttribute("role", "alert");
    const message = make("span");
    error.append(
      message,
      button("Dismiss", () => this.#board.clearError()),
    );
    const undo = part("div", "theory-bar");
    undo.setAttribute("role", "status");
    const undone = make("span");
    const undoButton = button("Undo", () => this.#board.undo());
    undo.append(undone, undoButton);
    const tools = part("div", "theory-tools");
    tools.append(
      button("Write a card", () => this.#write()),
      button("Pin a page", () => this.#pickPage()),
    );
    const start = button("Start a board", () => this.#board.start());
    start.className = "theory-start";
    const empty = part("p", "theory-empty");
    host.append(start);
    const list = part("ul", "theory-list");
    list.setAttribute("aria-label", "Cards");
    return {
      ...{ host, away, locked, error, message, undo, undone, undoButton },
      ...{ tools, start, empty, list },
    };
  }

  render() {
    const now = this.#board.snapshot;
    const p = this.#parts;
    this.#onChange(now.on);
    if (!now.on) this.#close();
    const { board } = now;
    this.#cards = board ? listCards(board, this.#pages(), this.#kindOf) : [];
    p.away.hidden = !now.on || now.connected;
    p.locked.hidden = !board?.readOnly;
    p.error.hidden = !now.error;
    p.message.textContent = now.error ?? "";
    p.tools.hidden = !now.canEdit;
    p.start.hidden = !now.on || !!board;
    p.start.disabled = !now.connected || now.busy;
    p.empty.hidden = this.#cards.length > 0;
    p.empty.textContent = board
      ? "Nothing here yet. Write what you suspect, or pin something you know."
      : "Pin what you know, write what you suspect and connect the two. One board for the whole party.";
    this.#drawList(now.canEdit);
    const undoShown = !p.undo.hidden;
    p.undo.hidden = !now.undo;
    p.undone.textContent = now.undo?.card
      ? "Card removed, with its threads."
      : "Thread removed.";
    p.undoButton.disabled = !now.canEdit;
    // The button that removed it is gone, and focus with it.
    if (now.undo && !undoShown && document.activeElement === document.body)
      p.undoButton.focus({ preventScroll: true });
    this.#drawPin();
  }

  #drawPin() {
    if (!this.#pin) return;
    const { id, node } = this.#pin;
    const { board, canEdit } = this.#board.snapshot;
    const pinned = !!board?.cards.some((card) => card.element === id);
    node.hidden = !board || (!pinned && !canEdit);
    node.setAttribute("aria-disabled", String(pinned));
    node.textContent = pinned ? "On the theory board" : "Pin to theories";
  }

  /** Draws only the cards that changed, so nothing goes from under a tap. */
  #drawList(canEdit) {
    const { list } = this.#parts;
    const drawn = new Map();
    let place = list.firstChild;
    for (const card of this.#cards) {
      const from = JSON.stringify([card, canEdit]);
      const old = this.#drawn.get(card.key);
      const node =
        old?.from === from ? old.node : this.#drawCard(card, canEdit);
      if (old && old.node !== node) {
        const focus = old.node.contains(document.activeElement)
          ? document.activeElement.getAttribute("aria-label")
          : null;
        if (place === old.node) place = node;
        old.node.replaceWith(node);
        if (focus)
          [...node.querySelectorAll("button")]
            .find((b) => b.getAttribute("aria-label") === focus)
            ?.focus({ preventScroll: true });
      }
      drawn.set(card.key, { from, node });
      if (place === node) place = node.nextSibling;
      else list.insertBefore(node, place);
    }
    for (const [key, { node }] of this.#drawn)
      if (!drawn.has(key)) node.remove();
    this.#drawn = drawn;
  }

  #drawCard(card, canEdit) {
    const node = make("li", "theory-card");
    node.append(
      written("p", "theory-text", card.name),
      make(
        "p",
        "theory-by",
        `${card.what} · ${card.by ? "Added by " + card.by : "Saving…"}`,
      ),
    );
    if (card.threads.length) {
      const threads = make("ul", "theory-threads");
      threads.setAttribute("aria-label", "Connected to");
      for (const thread of card.threads) {
        const row = make("li");
        const text = make("span");
        if (thread.label)
          text.append(written("b", "", thread.label), make("span", "", ": "));
        text.append(written("span", "", thread.other.name));
        row.append(text);
        if (canEdit)
          row.append(
            button(
              "Label",
              () => this.#label(thread.key),
              `Label the thread to ${thread.other.name}`,
            ),
            button(
              "Remove",
              () => this.#remove("threads", thread.key),
              `Remove the thread to ${thread.other.name}`,
            ),
          );
        threads.append(row);
      }
      node.append(threads);
    }
    const actions = make("div", "theory-actions");
    if (card.element !== undefined)
      actions.append(
        button("Open", () => this.#open(card.element), `Open ${card.name}`),
      );
    if (canEdit) {
      if (card.element === undefined)
        actions.append(
          button("Edit", () => this.#edit(card.key), `Edit ${card.name}`),
        );
      actions.append(
        button(
          "Connect to…",
          () => this.#connect(card.key),
          `Connect ${card.name} to another card`,
        ),
        button(
          "Remove",
          () => this.#remove("cards", card.key),
          `Remove ${card.name}`,
        ),
      );
    }
    if (actions.childElementCount) node.append(actions);
    return node;
  }

  /** The row as it is now: its ID changes when the host names it. */
  #row(list, key) {
    return this.#board.snapshot.board?.[list].find((row) => row.key === key);
  }

  #remove(list, key) {
    const row = this.#row(list, key);
    if (row) this.#board.remove(row.id);
  }

  // ---- Dialogs --------------------------------------------------------------

  #close() {
    this.#dialog?.close();
  }

  /** `fill(form, done)` adds the fields; `done(false)` says why it stays. */
  #ask(title, fill) {
    this.#close();
    const dialog = make("dialog", "theory-dialog");
    const form = make("form");
    const heading = make("h2", "", title);
    dialog.setAttribute("aria-label", title);
    const problem = make("p", "theory-note strong", "");
    problem.setAttribute("role", "alert");
    problem.hidden = true;
    // What was typed stays for when the connection is back.
    const done = (made) => {
      if (made) return dialog.close();
      problem.textContent = this.#board.snapshot.connected
        ? "Somebody else changed the board. Close this and look again."
        : AWAY_NOTE;
      problem.hidden = false;
    };
    form.append(heading);
    fill(form, done);
    form.append(problem);
    dialog.append(form);
    dialog.addEventListener("close", () => {
      dialog.remove();
      if (this.#dialog === dialog) this.#dialog = null;
    });
    this.#dialog = dialog;
    this.#parts.host.append(dialog);
    dialog.showModal();
    dialog.querySelector("textarea, input")?.focus();
  }

  /** A field that counts down, and the button that goes with it. */
  #field(form, { value = "", max, label, save, rows, needed, onSave }) {
    const field = make(rows ? "textarea" : "input");
    if (rows) field.rows = rows;
    field.value = value;
    field.setAttribute("aria-label", label);
    field.placeholder = label;
    const left = make("span", "theory-left");
    const buttons = make("div", "theory-actions");
    const cancel = button("Cancel", () => this.#close());
    const ok = save ? make("button", "primary", save) : null;
    const check = () => {
      const used = count(field.value);
      const spare = max - used;
      left.textContent = spare < 0 ? `${-spare} too many` : `${spare} left`;
      left.classList.toggle("over", spare < 0);
      if (ok) ok.disabled = spare < 0 || (needed && used === 0);
      return spare >= 0 && (!needed || used > 0);
    };
    field.addEventListener("input", check);
    check();
    form.append(field, left);
    if (save) {
      buttons.append(cancel, ok);
      form.append(buttons);
    } else {
      form.append(cancel);
    }
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (save && check()) onSave(field.value);
    });
    return { field, check };
  }

  #write() {
    this.#ask("Write a card", (form, done) =>
      this.#field(form, {
        max: MAX_TEXT,
        label: "What you think is going on",
        save: "Add card",
        rows: 5,
        needed: true,
        onSave: (text) => done(this.#board.write(text)),
      }),
    );
  }

  #edit(key) {
    this.#ask("Edit card", (form, done) =>
      this.#field(form, {
        value: this.#row("cards", key)?.text,
        max: MAX_TEXT,
        label: "What you think is going on",
        save: "Save card",
        rows: 5,
        needed: true,
        onSave: (text) => {
          const card = this.#row("cards", key);
          done(card && this.#board.edit(card.id, text));
        },
      }),
    );
  }

  #label(key) {
    this.#ask("Label the thread", (form, done) =>
      this.#field(form, {
        value: this.#row("threads", key)?.label,
        max: MAX_LABEL,
        label: "What the thread says, if anything",
        save: "Save label",
        onSave: (label) => {
          const thread = this.#row("threads", key);
          done(thread && this.#board.label(thread.id, label));
        },
      }),
    );
  }

  #choices(rows, none, pick) {
    const list = make("ul", "theory-choices");
    for (const { name, what, value } of rows) {
      const row = make("li");
      const choice = button("", () => pick(value));
      choice.append(written("span", "", name), make("small", "", what));
      row.append(choice);
      list.append(row);
    }
    if (rows.length === 0) list.append(make("li", "theory-empty", none));
    return list;
  }

  #pickPage() {
    this.#ask("Pin a page", (form, done) => {
      form.append(make("p", "theory-note", PIN_WARNING));
      const search = make("input");
      search.type = "search";
      search.placeholder = "Search the pages shared with you";
      search.setAttribute("aria-label", search.placeholder);
      let list = null;
      const draw = () => {
        const words = search.value.trim().toLowerCase();
        const pinned = new Set(this.#cards.map((card) => card.element));
        const rows = this.#pages()
          .filter(
            (page) =>
              !pinned.has(page.id) &&
              (!words ||
                page.name.toLowerCase().includes(words) ||
                this.#kindOf(page).toLowerCase().includes(words)),
          )
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((page) => ({
            name: page.name,
            what: this.#kindOf(page),
            value: page.id,
          }));
        const next = this.#choices(
          rows,
          words
            ? "No page matches."
            : "Every page shared with you is on the board.",
          (id) => done(this.#board.pin(id)),
        );
        if (list) list.replaceWith(next);
        else form.append(next);
        list = next;
      };
      search.addEventListener("input", draw);
      form.addEventListener("submit", (event) => event.preventDefault());
      form.append(search);
      draw();
      form.append(button("Cancel", () => this.#close()));
    });
  }

  #connect(key) {
    const card = this.#cards.find((c) => c.key === key);
    if (!card) return;
    this.#ask("Connect to…", (form, done) => {
      const taken = new Set(card.threads.map(({ other }) => other.key));
      const rows = this.#cards
        .filter((c) => c.key !== key && !taken.has(c.key))
        .map((c) => ({ name: c.name, what: c.what, value: c.key }));
      if (rows.length === 0) {
        form.append(
          make("p", "", "There is no other card to connect it to yet."),
          button("Close", () => this.#close()),
        );
        return;
      }
      const { field, check } = this.#field(form, {
        max: MAX_LABEL,
        label: "What the thread says, if anything",
      });
      form.insertBefore(
        this.#choices(rows, "", (to) => {
          const from = this.#row("cards", key);
          const end = this.#row("cards", to);
          if (check())
            done(
              from && end && this.#board.connect(from.id, end.id, field.value),
            );
        }),
        form.lastChild,
      );
    });
  }
}
