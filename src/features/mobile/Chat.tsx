import { ArrowLeft, Bell, BellOff, Send } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";

import {
  GENERAL,
  withTimeBreaks,
  type ChatItem,
  type ChatView,
} from "@/lib/presence/conversation.js";
import {
  composerBlocked,
  mayMessage,
  typingWords,
} from "@/lib/presence/messages.js";
import { formatClock } from "@/lib/presence/time.js";
import {
  useRosterOffset,
  useRosterYou,
  useTableRoster,
} from "@/stores/table-store";

import { usePhoneApp } from "./phone";
import type { PhonePresence } from "./phone-presence";
import { ICON_BUTTON } from "./styles";
import { PauseIcon } from "./ui";
import { useCaretInView } from "./use-caret-in-view";
import { useMinute } from "./use-minute";

const STATUS = {
  sending: "Sending…",
  sent: "Sent",
  seen: "Seen",
  failed: "Not sent",
  unsure: "May not have been sent",
};
/** Said even where there is hardly room for the message. */
const WRONG = new Set([STATUS.failed, STATUS.unsure]);
const TYPING_REFRESH_MS = 2_500;
/** The host drops seen reports closer together than this. */
const SEEN_SPACING_MS = 1_100;
/** How close to the end counts as reading the newest. */
const AT_END_PX = 24;

/** One conversation, full screen: everyone, or one person. */
export function Chat({
  person: key,
  active,
}: {
  person: string;
  /** On top, so what arrives here is seen. */
  active: boolean;
}) {
  const { presence, port, back } = usePhoneApp();
  const { chat } = presence;
  const roster = useTableRoster();
  const you = useRosterYou();
  const everyone = key === GENERAL;
  const me = roster.find((entry) => entry.key === you) ?? null;
  const them = roster.find((entry) => entry.key === key);
  const view = chat?.view(key) ?? null;
  const name = everyone ? "Everyone" : (them?.name ?? chat?.nameOf(key) ?? "");
  const entry = everyone ? { role: "guest" as const, general: true } : them;
  const blocked = entry
    ? composerBlocked(chat, me, entry)
    : `${name} has left the table.`;
  const muted = view?.muted ?? false;
  const sub = everyone
    ? `${roster.length} at the table`
    : !them || them.state === "disconnected"
      ? "Not at the table right now"
      : them.state === "away"
        ? "Away"
        : "At the table";

  useEffect(() => {
    if (!active) return;
    port.look(key);
    return () => port.look(null);
  }, [port, key, active]);

  return (
    <>
      <header className="flex shrink-0 items-center gap-1 pt-[var(--phone-top)] pr-3 pb-2.5 pl-2">
        <button
          type="button"
          aria-label="Back"
          onClick={back}
          className={ICON_BUTTON}
        >
          <ArrowLeft size={24} />
        </button>
        <div className="phone-spare min-w-0 flex-1">
          <h1 className="m-0 truncate text-lg leading-tight font-bold">
            {name}
          </h1>
          <p className="text-sm text-ink-300">{sub}</p>
        </div>
        {view?.cid && chat?.online && (
          <button
            type="button"
            aria-pressed={muted}
            aria-label="Mute this chat"
            onClick={() => port.emit("mute", { cid: view.cid, on: !muted })}
            className={`phone-spare ${ICON_BUTTON} ${muted ? "text-ember-300" : "text-ink-300"}`}
          >
            {muted ? <BellOff size={22} /> : <Bell size={22} />}
          </button>
        )}
        <PauseIcon />
      </header>
      {view && chat ? (
        <Thread
          view={view}
          port={port}
          nameOf={chat.nameOf}
          readable={!!entry && mayMessage(me, entry, chat.rules)}
          empty={
            everyone
              ? "Say something to everyone at the table."
              : `Say hello to ${name}.`
          }
          person={key}
          active={active}
        />
      ) : (
        <main className="flex-1" />
      )}
      <Composer
        port={port}
        to={key}
        prompt={everyone ? "Message everyone" : `Message ${name}`}
        blocked={blocked}
      />
    </>
  );
}

function Thread({
  view,
  port,
  nameOf,
  readable,
  empty,
  person,
  active,
}: {
  view: ChatView;
  port: PhonePresence;
  nameOf: (key: string) => string;
  readable: boolean;
  empty: string;
  person: string;
  active: boolean;
}) {
  const offset = useRosterOffset();
  // "4:32 PM" becomes "Yesterday 4:32 PM" overnight.
  const now = useMinute();
  const thread = useRef<HTMLElement>(null);
  const atEnd = useRef(true);
  const items = withTimeBreaks(view.items, { offset });
  const typing = typingWords(view.typers.map((key) => nameOf(key)));
  const newest = view.items.at(-1);

  // Your own message always brings you down; theirs does if you were there.
  const newestId = newest?.id;
  const newestMine = newest?.mine === true;
  useLayoutEffect(() => {
    const node = thread.current;
    if (node && (atEnd.current || newestMine))
      node.scrollTop = node.scrollHeight;
  }, [newestId, newestMine, typing, view.status]);

  const { cid, lastSeq, seenByMe } = view;
  const sent = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Tells the table the newest message was read, once it can be seen, and
  // again until the host has taken it.
  const see = useCallback(() => {
    clearTimeout(timer.current);
    if (!active || !cid || !readable || lastSeq <= seenByMe) return;
    const report = () => {
      if (document.visibilityState === "hidden" || !atEnd.current) return;
      const wait = sent.current + SEEN_SPACING_MS - Date.now();
      if (wait <= 0) {
        sent.current = Date.now();
        port.emit("seen", { cid, seq: lastSeq });
      }
      timer.current = setTimeout(report, wait > 0 ? wait : SEEN_SPACING_MS * 2);
    };
    report();
  }, [active, cid, lastSeq, seenByMe, readable, port]);
  useEffect(() => {
    see();
    document.addEventListener("visibilitychange", see);
    return () => {
      clearTimeout(timer.current);
      document.removeEventListener("visibilitychange", see);
    };
  }, [see]);
  useEffect(() => {
    const node = thread.current;
    if (!node) return;
    // The keyboard makes the thread shorter: stay with the newest.
    const watcher = new ResizeObserver(() => {
      if (atEnd.current) node.scrollTop = node.scrollHeight;
    });
    watcher.observe(node);
    return () => watcher.disconnect();
  }, []);

  return (
    <main
      ref={thread}
      onScroll={(event) => {
        const node = event.currentTarget;
        atEnd.current =
          node.scrollHeight - node.scrollTop - node.clientHeight < AT_END_PX;
        if (atEnd.current) see();
      }}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-4 pt-2 pb-3.5"
    >
      {/* Pushes a short conversation down to the thumb. */}
      <span className="flex-1" />
      {view.trimmed && (
        <p className="py-2 text-center text-[13px] text-ink-300">
          Earlier messages are no longer kept.
        </p>
      )}
      {view.muted && (
        <p className="py-2 text-center text-[13px] text-ink-300">
          Muted: messages here arrive quietly, with no buzz or badge.
        </p>
      )}
      {view.items.length === 0 && (
        <p className="py-6 text-center text-ink-300">{empty}</p>
      )}
      <div role="log" aria-label="Messages" className="flex flex-col gap-1">
        {items.map((item, i) => {
          if ("kind" in item)
            return (
              <p
                key={item.id}
                className="mt-3 mb-1 text-center text-[13px] text-ink-300"
              >
                {formatClock(item.at, now)}
              </p>
            );
          const above = items[i - 1];
          const first = !above || "kind" in above || above.from !== item.from;
          return (
            <Message
              key={item.id}
              item={item}
              first={first}
              from={
                person === GENERAL && first && !item.mine
                  ? nameOf(item.from)
                  : null
              }
              status={
                item.id === view.statusFor && view.status
                  ? STATUS[view.status]
                  : null
              }
              port={port}
            />
          );
        })}
      </div>
      <p
        role="status"
        className="phone-spare min-h-5 pt-1.5 pl-3.5 text-[13px] text-ink-300"
      >
        {typing && `${typing}…`}
      </p>
    </main>
  );
}

function Message({
  item,
  first,
  from,
  status,
  port,
}: {
  item: ChatItem;
  /** The first of a run from one person. */
  first: boolean;
  from: string | null;
  status: string | null;
  port: PhonePresence;
}) {
  const { say } = usePhoneApp();
  const { mine, invite, clientId } = item;
  return (
    <div
      className={`flex flex-col ${mine ? "items-end" : "items-start"} ${first ? "mt-2" : ""}`}
    >
      {from && (
        <span className="mb-[3px] ml-3.5 text-[13px] text-ink-300">{from}</span>
      )}
      <div
        className={`max-w-[284px] rounded-[22px] px-4 py-2.5 leading-[1.4] [overflow-wrap:anywhere] whitespace-pre-wrap ${
          mine ? "bg-ember-500 text-ink-950" : "bg-ink-800"
        } ${item.pending === "sending" ? "opacity-70" : ""}`}
      >
        {item.text}
        {invite && !mine && (
          <button
            type="button"
            onClick={() =>
              port.emit("game-join", {
                room: invite.room,
                game: invite.game,
                reply: (text: string) => say(text),
              })
            }
            className="mt-2 mb-1 block min-h-11 w-full rounded-[22px] bg-ember-500 px-4 font-bold text-ink-950"
          >
            Join the game
          </button>
        )}
      </div>
      {item.pending === "failed" && (
        <span className="flex gap-4 pr-2 text-sm font-medium">
          <button
            type="button"
            onClick={() => port.emit("retry", { clientId })}
            className="min-h-11 text-ember-300"
          >
            Retry
          </button>
          <button
            type="button"
            onClick={() => port.emit("discard", { clientId })}
            className="min-h-11 text-ink-300"
          >
            Remove
          </button>
        </span>
      )}
      {status && (
        <span
          className={`mt-0.5 mr-3 text-[13px] text-ink-300 ${WRONG.has(status) ? "" : "phone-spare"}`}
        >
          {status}
        </span>
      )}
    </div>
  );
}

function Composer({
  port,
  to,
  prompt,
  blocked,
}: {
  port: PhonePresence;
  to: string;
  prompt: string;
  blocked: string | null;
}) {
  const [text, setText] = useState("");
  const typing = useRef(0);
  const box = useRef<HTMLTextAreaElement>(null);
  useCaretInView(box);

  const stop = useCallback(() => {
    if (!typing.current) return;
    typing.current = 0;
    port.emit("typing", { to, on: false });
  }, [port, to]);
  useEffect(() => stop, [stop]);
  useEffect(() => {
    if (blocked) stop();
  }, [blocked, stop]);

  function submit(event?: FormEvent) {
    event?.preventDefault();
    const words = text.trim();
    if (!words || blocked) return;
    stop();
    port.emit("send", { to, text: words });
    setText("");
    // The keyboard stays for the next one.
    box.current?.focus();
  }

  return (
    <form
      onSubmit={submit}
      className="phone-composer shrink-0 bg-ink-900 px-3 pt-2 pb-[calc(var(--phone-bottom)+4px)]"
    >
      {blocked && (
        <p role="status" className="px-3 pb-2 text-sm text-ink-300">
          {blocked}
        </p>
      )}
      <div className="flex items-end gap-2">
        <textarea
          ref={box}
          rows={1}
          maxLength={500}
          enterKeyHint="send"
          disabled={!!blocked}
          aria-label={prompt}
          placeholder={prompt}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            if (!event.target.value.trim()) return stop();
            const now = Date.now();
            if (now - typing.current > TYPING_REFRESH_MS) {
              typing.current = now;
              port.emit("typing", { to, on: true });
            }
          }}
          onBlur={stop}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            )
              submit(event);
          }}
          className="field-sizing-content max-h-[120px] min-h-[52px] min-w-0 flex-1 resize-none rounded-[26px] bg-ink-800 px-5 py-[13px] leading-[26px] placeholder:text-ink-300 disabled:opacity-60"
        />
        <button
          type="submit"
          aria-label="Send"
          disabled={!!blocked || !text.trim()}
          // Taking the focus would put the keyboard away.
          onPointerDown={(event) => event.preventDefault()}
          className="grid h-[52px] w-[52px] shrink-0 place-items-center rounded-full bg-ember-500 text-ink-950 disabled:bg-ink-700 disabled:text-ink-300"
        >
          <Send size={22} />
        </button>
      </div>
    </form>
  );
}
