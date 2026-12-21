/**
 * The message section of a person's card: the conversation with them,
 * who is typing, the line under your newest message ("Sending…", "Sent",
 * "Seen") and the message box. It reads its state from the page
 * (`el.setSectionState("message", …)`, which chat.js keeps up to date) and
 * says what the person did through events: `send`, `typing`, `seen`,
 * `retry`, `discard` and `mute`. It does no networking itself.
 *
 * The same section serves the general conversation's card (an entry with
 * `general: true`): there every message from someone else carries their
 * name, and whoever is writing is named too. Mute and Unmute are header
 * actions on every conversation that exists.
 */

import { defineCardAction, defineCardSection } from "./card-sections.js";
import { withTimeBreaks } from "./conversation.js";
import { icon } from "./icons.js";
import { formatClock } from "./time.js";

/** Typing is refreshed this often while the person keeps typing. */
const TYPING_REFRESH_MS = 2_500;
/** How close to the bottom counts as "reading the newest". */
const AT_BOTTOM_PX = 24;
/** Seen reports closer together than this are dropped by the host, so a
 *  later one waits, and one not taken is tried again after it. */
const SEEN_SPACING_MS = 1_100;

const STATUS_WORDS = {
  sending: "Sending…",
  sent: "Sent",
  seen: "Seen",
  failed: "Not sent",
  unsure: "May not have been sent",
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function isGm(role) {
  return role === "host" || role === "gm";
}

/** What the Chat plugin leaves you able to do, as the host tells this
 *  device: "all" (anyone), "side" (the GMs among themselves, or the
 *  players) or "off". A host from before the plugin says nothing: all. */
function chatAccess(rules) {
  return rules?.chat === "off" || rules?.chat === "side" ? rules.chat : "all";
}

/** Whether you may write to `them` under `rules`. Where chat is on for
 *  you, everyone who has it may write in the general conversation. The
 *  host checks all of this itself; this only keeps the message box
 *  honest. */
export function mayMessage(me, them, rules) {
  const chat = chatAccess(rules);
  if (chat === "off") return false;
  if (them?.general) return true;
  if (chat === "side" && isGm(me?.role) !== isGm(them?.role)) return false;
  return (
    isGm(me?.role) || isGm(them?.role) || rules?.playersMayMessage !== false
  );
}

/** "Bo is typing", "Ava and Bo are typing", "Ava, Bo and 2 others are
 *  typing"; "" for nobody. */
export function typingWords(names) {
  const shown = names.filter(Boolean);
  if (shown.length === 0) return "";
  if (shown.length === 1) return shown[0] + " is typing";
  if (shown.length === 2) return shown[0] + " and " + shown[1] + " are typing";
  const others = shown.length - 2;
  return (
    shown[0] +
    ", " +
    shown[1] +
    " and " +
    others +
    (others === 1 ? " other is typing" : " others are typing")
  );
}

/** Why `rules` keep you from writing to `them`, in words for you, or null
 *  when they do not: the same answer as `mayMessage`, with its reason.
 *  The games use it too, since an invitation is a message. */
export function messagingRefused(me, them, rules) {
  const chat = chatAccess(rules);
  if (chat === "off") {
    // Whoever hosts the table can change it; a GM seated on their own
    // device knows who can; a player can only know.
    if (me?.role === "host") {
      return "Chat is off for you. You can choose who has it under Plugins.";
    }
    return isGm(me?.role)
      ? "Chat is off for you. Whoever runs the table chooses who has it, under Plugins."
      : "Chat is switched off at this table.";
  }
  if (them?.general) return null;
  if (chat === "side" && isGm(me?.role) !== isGm(them?.role)) {
    // Chat is on for your side, which is why you were told "side".
    return isGm(me?.role)
      ? "Chat is on for GMs only."
      : "Chat is on for players only.";
  }
  if (!mayMessage(me, them, rules)) {
    return "The GM has turned off messages between players.";
  }
  return null;
}

/** Why the message box is off, or null when it is on. */
export function composerBlocked(state, me, them) {
  if (!state) return "Messages are not available here.";
  if (!state.online) return "Offline. Messages wait until the table is back.";
  if (!state.synced) return "Connecting…";
  const refused = messagingRefused(me, them, state.rules);
  if (refused) return refused;
  if (them.general) return null;
  if (them.state === "disconnected") {
    return them.name + " is disconnected right now.";
  }
  return null;
}

function atBottom(node) {
  return node.scrollHeight - node.scrollTop - node.clientHeight < AT_BOTTOM_PX;
}

defineCardSection("message", {
  order: 100,
  when: (entry) => !entry.self,
  mount(root, entry, api) {
    const everyone = Boolean(entry.general);
    const thread = el("div", "thread");
    thread.setAttribute("role", "log");
    thread.setAttribute(
      "aria-label",
      everyone
        ? "Messages with everyone at the table"
        : "Messages with " + entry.name,
    );
    thread.tabIndex = 0;
    const note = el("p", "thread-note", "Earlier messages are no longer kept.");
    note.hidden = true;
    const muted = el(
      "p",
      "thread-muted",
      "Muted: messages here arrive quietly, with no buzz or badge.",
    );
    muted.hidden = true;
    const empty = el(
      "p",
      "thread-empty",
      everyone
        ? "Say something to everyone at the table."
        : "Say hello to " + entry.name + ".",
    );
    const list = el("div", "thread-list");
    thread.append(note, muted, empty, list);

    const typing = el("div", "typing");
    typing.hidden = true;
    const dots = el("span", "dots");
    dots.setAttribute("aria-hidden", "true");
    dots.append(el("span"), el("span"), el("span"));
    const typingText = el("span", "typing-words");
    typing.append(dots, typingText);

    const status = el("p", "msg-status");
    status.hidden = true;
    status.setAttribute("aria-live", "off");

    const form = el("form", "composer");
    const box = el("textarea", "composer-box");
    box.rows = 1;
    box.maxLength = 500;
    const prompt = everyone ? "Message the table" : "Message " + entry.name;
    box.placeholder = prompt;
    box.setAttribute("aria-label", prompt);
    box.setAttribute("enterkeyhint", "send");
    box.dataset.autofocus = "";
    const send = el("button", "composer-send");
    send.type = "submit";
    send.setAttribute("aria-label", "Send");
    send.dataset.tip = "Send";
    send.appendChild(icon("send"));
    form.append(box, send);
    const reason = el("p", "composer-reason");
    reason.hidden = true;
    root.append(thread, typing, status, form, reason);

    const h = {
      api,
      entry,
      thread,
      list,
      note,
      muted,
      empty,
      typing,
      typingText,
      status,
      box,
      send,
      reason,
      nodes: new Map(),
      nameOf: (key) => key,
      ready: false,
      typingOn: false,
      typingSent: 0,
      seenSent: 0,
      typingWords: "",
      atEnd: true,
      statusFor: null,
      statusWord: null,
      view: null,
      blocked: null,
    };

    const stopTyping = () => {
      if (!h.typingOn) return;
      h.typingOn = false;
      api.emit("typing", { to: h.entry.key, on: false });
    };
    h.stopTyping = stopTyping;

    const submit = () => {
      const text = box.value.trim();
      if (!text || h.blocked) return;
      stopTyping();
      api.emit("send", { to: h.entry.key, text });
      box.value = "";
      fit(box);
    };
    form.addEventListener(
      "submit",
      (event) => {
        event.preventDefault();
        submit();
      },
      { signal: api.signal },
    );
    box.addEventListener(
      "keydown",
      (event) => {
        // Keys typed here are the message's, not the bubbles' docking keys;
        // Escape still reaches the card, which closes.
        if (event.key !== "Escape") event.stopPropagation();
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          submit();
        }
      },
      { signal: api.signal },
    );
    box.addEventListener(
      "input",
      () => {
        fit(box);
        if (!box.value.trim()) return stopTyping();
        const now = Date.now();
        if (!h.typingOn || now - h.typingSent > TYPING_REFRESH_MS) {
          h.typingOn = true;
          h.typingSent = now;
          api.emit("typing", { to: h.entry.key, on: true });
        }
      },
      { signal: api.signal },
    );
    box.addEventListener("blur", stopTyping, { signal: api.signal });
    const checkSeen = () => scheduleSeen(h);
    // Whether they are reading the newest, so the conversation can stay
    // there when the card changes height (it shrinks first on a short
    // screen, and a sheet resizes with a phone's keyboard).
    thread.addEventListener(
      "scroll",
      () => {
        h.atEnd = atBottom(thread);
      },
      { signal: api.signal, passive: true },
    );
    for (const scroller of [thread, api.body]) {
      scroller.addEventListener("scroll", checkSeen, {
        signal: api.signal,
        passive: true,
      });
    }
    document.addEventListener("visibilitychange", checkSeen, {
      signal: api.signal,
    });
    h.seenResize = new ResizeObserver(() => {
      if (h.atEnd) thread.scrollTop = thread.scrollHeight;
      checkSeen();
    });
    h.seenResize.observe(thread);
    h.seenResize.observe(api.body);
    return h;
  },
  update(h, entry, ctx) {
    h.entry = entry;
    const state = ctx.state("message");
    const view = state?.view?.(entry.key) ?? null;
    h.view = view;
    h.offset = ctx.offset ?? 0;
    if (typeof state?.nameOf === "function") h.nameOf = state.nameOf;
    h.blocked = composerBlocked(state, ctx.me, entry);
    h.box.disabled = Boolean(h.blocked);
    h.send.disabled = Boolean(h.blocked);
    h.reason.hidden = !h.blocked;
    h.reason.textContent = h.blocked ?? "";
    if (h.blocked) h.stopTyping();
    // The host drops seen reports where the two may not message: none sent.
    h.canReport = mayMessage(ctx.me, entry, state?.rules);
    if (!view) return;
    h.muted.hidden = !view.muted;
    // A new snapshot (a reconnect, a new identity) is history: render it as
    // a first look, with nothing announced or animated.
    if (view.generation !== h.generation) {
      h.generation = view.generation;
      h.ready = false;
      h.ids = null;
    }
    // Decided before anything moves: were they reading the newest?
    const stick = !h.ready || atBottom(h.thread);
    const sentNow = renderThread(h, view, entry);
    renderTyping(h, view, entry);
    renderStatus(h, view);
    // Scrolled once everything is laid out (the status line included), so
    // the newest message and its "Sent" or "Seen" are fully in view. Your
    // own message always brings you down; theirs does if you were there.
    if (stick || sentNow) scrollToEnd(h, h.ready);
    h.ready = true;
    scheduleSeen(h);
  },
  unmount(h) {
    if (h.seenFrame != null) cancelAnimationFrame(h.seenFrame);
    h.seenResize.disconnect();
    clearTimeout(h.seenTimer);
    h.stopTyping?.();
  },
});

/** Grows the message box with its text, up to a few lines. */
function fit(box) {
  box.style.height = "";
  box.style.height = Math.min(box.scrollHeight, 120) + "px";
}

/** Checks after the card has been laid out and placed. */
function scheduleSeen(h) {
  if (h.seenFrame != null) return;
  h.seenFrame = requestAnimationFrame(() => {
    h.seenFrame = null;
    markSeen(h);
  });
}

/** The message text has to be visible in both scroll containers. */
export function messageVisible(text, thread, body) {
  const rect = text.getBoundingClientRect();
  const threadRect = thread.getBoundingClientRect();
  const bodyRect = body.getBoundingClientRect();
  return (
    Math.max(rect.top, threadRect.top, bodyRect.top) <
    Math.min(rect.bottom, threadRect.bottom, bodyRect.bottom)
  );
}

/** Tells the table you have read the newest message, when you can see it. */
function markSeen(h) {
  clearTimeout(h.seenTimer);
  const v = h.view;
  if (!v?.cid || !v.lastSeq || h.canReport === false) return;
  // Done once the host says so; until then it is sent again.
  if (v.lastSeq <= v.seenByMe) return;
  if (document.visibilityState === "hidden" || h.api.body.inert) return;
  if (!atBottom(h.thread)) return;
  const newest = v.items.find((item) => item.seq === v.lastSeq);
  const text = h.nodes.get(newest?.id)?.querySelector(".msg-text");
  if (!text || !messageVisible(text, h.thread, h.api.body)) return;
  const since = Date.now() - (h.seenAt ?? 0);
  if (since < SEEN_SPACING_MS) {
    // Too soon after the last report (the host would drop it): send this
    // one when it may go, and again later if it was not taken.
    h.seenTimer = setTimeout(() => scheduleSeen(h), SEEN_SPACING_MS - since);
    return;
  }
  h.seenAt = Date.now();
  h.api.emit("seen", { cid: v.cid, seq: v.lastSeq });
  h.seenTimer = setTimeout(() => scheduleSeen(h), SEEN_SPACING_MS * 2);
}

function messageNode(item, h) {
  const node = el("div", "msg " + (item.mine ? "mine" : "theirs"));
  // In the general conversation, who said it (renderThread hides the name
  // when the same person goes on).
  if (h.entry.general && !item.mine) {
    node.appendChild(el("span", "msg-from", h.nameOf(item.from)));
  }
  const text = el("p", "msg-text", item.text);
  node.appendChild(text);
  node.dataset.id = item.id;
  // Someone asking you to their game: a Join button takes you there (the
  // page answers `table-presence:game-join`). Your own invitations just
  // read as sent.
  if (item.invite && !item.mine) {
    node.classList.add("invite");
    const join = el("button", "msg-join", "Join the game");
    join.type = "button";
    join.addEventListener("click", () =>
      h.api.emit("game-join", {
        room: item.invite.room,
        game: item.invite.game,
        from: h.entry.key,
      }),
    );
    node.appendChild(join);
  }
  paintMessage(node, item, h);
  return node;
}

function paintMessage(node, item, h) {
  node.classList.toggle("pending", item.pending === "sending");
  node.classList.toggle("failed", item.pending === "failed");
  const old = node.querySelector(".msg-actions");
  if (item.pending === "failed") {
    if (old) return;
    const actions = el("span", "msg-actions");
    const retry = el("button", "msg-retry");
    retry.type = "button";
    retry.append(icon("rotate"), document.createTextNode("Retry"));
    retry.addEventListener("click", () =>
      h.api.emit("retry", { clientId: item.clientId }),
    );
    const discard = el("button", "msg-discard", "Remove");
    discard.type = "button";
    discard.addEventListener("click", () =>
      h.api.emit("discard", { clientId: item.clientId }),
    );
    actions.append(retry, discard);
    node.appendChild(actions);
  } else if (old) {
    old.remove();
  }
}

/** Brings the newest message into view, smoothly once the card is up. */
function scrollToEnd(h, smooth) {
  h.atEnd = true;
  const top = h.thread.scrollHeight;
  if (smooth && !reducedMotion() && typeof h.thread.scrollTo === "function") {
    h.thread.scrollTo({ top, behavior: "smooth" });
  } else {
    h.thread.scrollTop = top;
  }
}

function reducedMotion() {
  try {
    return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/** Puts the conversation's messages in place; returns whether one of your
 *  own just appeared. */
function renderThread(h, view, entry) {
  // Messages, with a time above the first and after every pause.
  const items = withTimeBreaks(view.items, { offset: h.offset ?? 0 });
  // Most frames (typing, Seen, unread) leave the conversation as it is:
  // then each message is only repainted, with nothing measured or moved.
  const ids = items.map((i) => i.id).join("\n");
  if (h.ready && ids === h.ids) {
    const now = Date.now();
    for (const item of items) {
      const node = h.nodes.get(item.id);
      if (!node) continue;
      if (item.kind === "time") node.textContent = formatClock(item.at, now);
      else paintMessage(node, item, h);
    }
    // The status line stays where it is; renderStatus only rewords it.
    h.statusRect = null;
    return false;
  }
  h.ids = ids;
  // The status line lives among the messages; it steps out while they are
  // put in order, and renderStatus puts it back (gliding from here).
  h.statusRect =
    h.status.isConnected && !h.status.hidden
      ? h.status.getBoundingClientRect()
      : null;
  h.status.remove();
  const before = new Map();
  for (const node of h.nodes.values()) {
    before.set(node, node.getBoundingClientRect());
  }
  const wanted = new Set(items.map((i) => i.id));
  // A pending send that turned into its message lifts into place from
  // where it was, rather than popping in.
  const liftFrom = new Map();
  for (const [id, node] of h.nodes) {
    if (wanted.has(id)) continue;
    if (id.startsWith("pending:")) {
      liftFrom.set(
        node.querySelector(".msg-text").textContent,
        before.get(node),
      );
    }
    node.remove();
    h.nodes.delete(id);
  }
  const fresh = [];
  const now = Date.now();
  // Who wrote the message before, so a run of messages from one person in
  // the general conversation is named once (and again after a pause).
  let previous = null;
  items.forEach((item, index) => {
    let node = h.nodes.get(item.id);
    if (item.kind === "time") {
      if (!node) {
        node = el("p", "thread-time");
        h.nodes.set(item.id, node);
      }
      // Kept current: "4:32 PM" becomes "Yesterday 4:32 PM" overnight.
      node.textContent = formatClock(item.at, now);
      previous = null;
    } else {
      if (!node) {
        node = messageNode(item, h);
        h.nodes.set(item.id, node);
        fresh.push([node, item]);
      } else {
        paintMessage(node, item, h);
      }
      const from = node.querySelector(".msg-from");
      if (from) from.hidden = previous === item.from;
      previous = item.from;
    }
    if (h.list.children[index] !== node) {
      h.list.insertBefore(node, h.list.children[index] ?? null);
    }
  });
  h.empty.hidden = view.items.length > 0;
  h.note.hidden = !view.trimmed;
  const sentNow = fresh.some(([, item]) => item.mine);
  if (!h.ready) return false;
  h.api.motion.slideMessages(
    [...before.keys()].filter((n) => n.isConnected),
    before,
  );
  for (const [node, item] of fresh) {
    const from = item.mine ? liftFrom.get(item.text) : null;
    if (from) {
      h.api.motion.slideMessages([node], new Map([[node, from]]));
    } else {
      h.api.motion.emergeMessage(node);
    }
    if (!item.mine) {
      const who = entry.general ? h.nameOf(item.from) : entry.name;
      h.api.announce(who + ": " + item.text);
    } else if (item.pending === "failed") h.api.announce("Message not sent.");
  }
  return sentNow;
}

function renderTyping(h, view, entry) {
  const names = entry.general
    ? (view.typers ?? []).map((key) => h.nameOf(key))
    : view.typing
      ? [entry.name]
      : [];
  const words = typingWords(names);
  if (words === h.typingWords) return;
  const was = Boolean(h.typingWords);
  h.typingWords = words;
  h.typing.hidden = !words;
  h.typingText.textContent = words;
  if (words) {
    if (!was) h.api.motion.emergeMessage(h.typing);
    h.api.announce(words);
  }
}

/* ---- Mute and Unmute, in the card's header ------------------------------ */

/** The conversation's view, when there is one to mute: it exists (the
 *  general one always does; a person's once something was said), and the
 *  table can be reached to tell it. */
function mutable(entry, ctx) {
  if (entry.self) return null;
  const state = ctx.state("message");
  if (!state?.online || !state.synced) return null;
  const view = state.view?.(entry.key);
  return view?.cid ? view : null;
}

function setMuted(entry, api, on) {
  const cid = api.state("message")?.view?.(entry.key)?.cid;
  if (!cid) return;
  api.emit("mute", { cid, on });
  api.note(
    on
      ? "Muted. Messages here arrive quietly, with no buzz or badge."
      : "Unmuted.",
  );
}

defineCardAction("mute", {
  label: (entry) =>
    entry.general ? "Mute the table chat" : "Mute messages from " + entry.name,
  icon: "bell-off",
  when: (entry, ctx) => mutable(entry, ctx)?.muted === false,
  run: (entry, api) => setMuted(entry, api, true),
});

defineCardAction("unmute", {
  label: (entry) =>
    entry.general
      ? "Unmute the table chat"
      : "Unmute messages from " + entry.name,
  icon: "bell",
  when: (entry, ctx) => mutable(entry, ctx)?.muted === true,
  run: (entry, api) => setMuted(entry, api, false),
});

function renderStatus(h, view) {
  const word = view.status ? STATUS_WORDS[view.status] : null;
  const anchor = view.statusFor ? h.nodes.get(view.statusFor) : null;
  if (!word || !anchor) {
    h.status.hidden = true;
    h.statusFor = null;
    h.statusWord = null;
    return;
  }
  const before =
    h.statusFor && h.statusFor !== view.statusFor ? h.statusRect : null;
  anchor.after(h.status);
  const changed = word !== h.statusWord || view.statusFor !== h.statusFor;
  h.status.hidden = false;
  h.status.textContent = word;
  h.status.classList.toggle("seen", view.status === "seen");
  h.status.classList.toggle(
    "failed",
    view.status === "failed" || view.status === "unsure",
  );
  if (changed && h.ready) h.api.motion.statusChanged(h.status, before);
  h.statusFor = view.statusFor;
  h.statusWord = word;
}
