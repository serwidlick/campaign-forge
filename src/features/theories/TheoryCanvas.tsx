import { Maximize, Tag, Trash2, ZoomIn, ZoomOut } from "lucide-react";
import {
  memo,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type Ref,
} from "react";

import { Button } from "@/components/Button";
import { Portrait } from "@/features/images/Portrait";
import { portraitOf } from "@/features/images/portrait-model";
import { MAX_POSITION, type TheoryBoard } from "@/lib/theories/board.js";
import { isTv } from "@/lib/platform";

import { CardButtons, type Assets, type CardActions } from "./TheoryList";
import {
  addedBy,
  type ShownBoard,
  type ShownCard,
  type ShownThread,
} from "./theory-model";
import {
  MAX_ZOOM,
  ZOOM_STEP,
  pinch,
  reveal,
  toBoard,
  usePanZoom,
  type Point,
} from "./pan-zoom";

/** Further than a shaky tap goes. */
const DRAG_FROM = 4;
/** One press of an arrow key on a selected card, and with Shift. */
const NUDGE = 20;
const FAR_NUDGE = 100;
/** Arrow keys are sent once they rest. */
const NUDGE_REST_MS = 500;

const ARROWS: Record<string, readonly [number, number] | undefined> = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
};

export interface CanvasHandle {
  /** Closes what is open on the board. False when nothing was. */
  back(): boolean;
  /** The middle of what is on screen, where a new card belongs. */
  centre(): Point | undefined;
  /** Selects a card or thread, brings it into view and focuses it. */
  show(key: string): void;
}

type Gesture =
  | { kind: "pan"; pointer: number; start: Point; last: Point; on: boolean }
  | { kind: "move"; pointer: number; start: Point; card: string; on: boolean }
  | { kind: "connect"; pointer: number; card: string; on: boolean };

/** Where a card is while it is on its way somewhere else. */
interface Moved extends Point {
  key: string;
}

const onBoard = (n: number) =>
  Math.min(MAX_POSITION, Math.max(0, Math.round(n)));

/**
 * The board itself: cards where the party put them, joined by threads. A
 * pointer drags them. From a keyboard or a remote, Enter selects a card,
 * arrows then move it, Enter again goes to its actions and Escape or Back
 * lets go. Nothing here animates.
 */
export function TheoryCanvas({
  ref,
  board,
  empty,
  assets,
  edits,
  actions,
  onOpen,
}: {
  ref: Ref<CanvasHandle>;
  board: ShownBoard;
  /** Said when there are no cards. */
  empty: string;
  assets: Assets;
  edits: TheoryBoard | null;
  actions: CardActions | null;
  onOpen: (pageId: string) => void;
}) {
  const hint = useId();
  const { frame, view, change, size, fit, zoom } = usePanZoom(
    board.cards,
    isTv ? MAX_ZOOM : 1,
  );
  const toolbar = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [moved, setMoved] = useState<Moved | null>(null);
  /** The loose end of a thread being dragged from a card. */
  const [loose, setLoose] = useState<(Point & { card: string }) | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const fingers = useRef(new Map<number, Point>());
  /** A drag ends in a click, which is not one. */
  const dragged = useRef(false);
  const resting = useRef<{ timer: number; send: () => void } | null>(null);
  const focusNext = useRef<string | null>(null);

  const card = board.cards.find((c) => c.key === selected);
  const thread = board.threads.find((t) => t.key === selected);

  const element = (key: string) =>
    frame.current?.querySelector<HTMLElement>(
      `[data-row="${CSS.escape(key)}"]`,
    ) ?? null;

  /** Sends a move by arrow keys now instead of when they rest. */
  function settle() {
    const waiting = resting.current;
    if (!waiting) return;
    window.clearTimeout(waiting.timer);
    resting.current = null;
    waiting.send();
  }
  useEffect(
    () => () => {
      if (!resting.current) return;
      window.clearTimeout(resting.current.timer);
      resting.current.send();
    },
    [],
  );

  const editable = edits !== null;
  useEffect(() => {
    if (editable) return;
    // The connection dropped, or the board closed for changes: what was
    // being dragged goes back to where the table has it.
    if (resting.current) window.clearTimeout(resting.current.timer);
    resting.current = null;
    gesture.current = null;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a drag cannot outlive the right to make it
    setMoved(null);
    setLoose(null);
  }, [editable]);

  function choose(key: string | null) {
    settle();
    setSelected(key);
  }
  function leave() {
    if (!card && !thread) return false;
    const back = selected;
    choose(null);
    if (back) element(back)?.focus({ preventScroll: true });
    return true;
  }
  function look(at: Point) {
    change((v) => reveal(v, at, size()));
  }

  useImperativeHandle(ref, () => ({
    back: leave,
    centre: () => {
      const { width, height } = size();
      if (!view || width === 0) return undefined;
      const at = toBoard(view, { x: width / 2, y: height / 2 });
      return { x: onBoard(at.x), y: onBoard(at.y) };
    },
    show: (key) => {
      focusNext.current = key;
      choose(key);
    },
  }));
  // A keyboard can leave the board no height at all. A card added then lies
  // across its edge, so look again once the board has its room back.
  const shown = useRef<string | null>(null);
  const lookAtShown = useEffectEvent(() => {
    const at = board.cards.find((c) => c.key === shown.current);
    if (at) look(at);
  });
  useEffect(() => {
    let height = 0;
    const resized = new ResizeObserver(() => {
      const now = size().height;
      if (now > height) lookAtShown();
      height = now;
    });
    resized.observe(frame.current!);
    return () => resized.disconnect();
  }, [frame, size]);
  useEffect(() => {
    // Once it is on the board, and any dialog has given focus back.
    const key = focusNext.current;
    const node = key && element(key);
    if (!node) return;
    focusNext.current = null;
    node.focus({ preventScroll: true });
    shown.current = key;
    lookAtShown();
  });

  // ---- Pointers -------------------------------------------------------------

  function at(event: PointerEvent): Point {
    const box = frame.current!.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }

  function onPointerDown(event: PointerEvent) {
    if (event.button !== 0) return;
    const start = at(event);
    // From here on the player decides what is in view.
    shown.current = null;
    if (fingers.current.size === 0) dragged.current = false;
    fingers.current.set(event.pointerId, start);
    if (fingers.current.size > 1) {
      // A second finger: the two of them hold the board, not a card.
      gesture.current = null;
      dragged.current = true;
      setMoved(null);
      setLoose(null);
      return;
    }
    settle();
    const target = event.target as Element;
    const key = target.closest<HTMLElement>("[data-card]")?.dataset.card;
    const pointer = event.pointerId;
    if (edits && key && target.closest("[data-connect]"))
      gesture.current = { kind: "connect", pointer, card: key, on: false };
    else if (edits && key)
      gesture.current = { kind: "move", pointer, start, card: key, on: false };
    else
      gesture.current = { kind: "pan", pointer, start, last: start, on: false };
  }

  function onPointerMove(event: PointerEvent) {
    const last = fingers.current.get(event.pointerId);
    if (!last) return;
    const now = at(event);
    if (fingers.current.size === 2) {
      const [a, b] = [...fingers.current.keys()];
      const from = [
        fingers.current.get(a!)!,
        fingers.current.get(b!)!,
      ] as const;
      fingers.current.set(event.pointerId, now);
      const to = [fingers.current.get(a!)!, fingers.current.get(b!)!] as const;
      change((v) => pinch(v, from, to));
      return;
    }
    fingers.current.set(event.pointerId, now);
    const doing = gesture.current;
    if (!doing || doing.pointer !== event.pointerId || !view) return;
    if (!doing.on) {
      const start = "start" in doing ? doing.start : last;
      if (
        doing.kind !== "connect" &&
        Math.hypot(now.x - start.x, now.y - start.y) < DRAG_FROM
      )
        return;
      doing.on = true;
      dragged.current = true;
      // Not sooner: a captured press would click the board, not the card.
      frame.current?.setPointerCapture(event.pointerId);
    }
    if (doing.kind === "pan") {
      const { last: from } = doing;
      doing.last = now;
      change((v) => ({
        ...v,
        x: v.x + now.x - from.x,
        y: v.y + now.y - from.y,
      }));
    } else if (doing.kind === "move") {
      const held = board.cards.find((c) => c.key === doing.card);
      if (held)
        setMoved({
          key: held.key,
          x: onBoard(held.x + (now.x - doing.start.x) / view.zoom),
          y: onBoard(held.y + (now.y - doing.start.y) / view.zoom),
        });
    } else setLoose({ card: doing.card, ...toBoard(view, now) });
  }

  function onPointerUp(event: PointerEvent) {
    fingers.current.delete(event.pointerId);
    const doing = gesture.current;
    if (!doing || doing.pointer !== event.pointerId) return;
    gesture.current = null;
    setMoved(null);
    setLoose(null);
    if (!doing.on || !edits || event.type !== "pointerup") return;
    const held =
      doing.kind === "pan"
        ? undefined
        : board.cards.find((c) => c.key === doing.card);
    if (!held) return;
    if (doing.kind === "move") {
      if (moved?.key === held.key) edits.move(held.id, moved.x, moved.y);
      return;
    }
    const over = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>("[data-card]")?.dataset.card;
    const other = board.cards.find((c) => c.key === over);
    if (!other || other === held) return;
    const there = board.threads.find(
      (t) =>
        (t.start === held && t.end === other) ||
        (t.start === other && t.end === held),
    );
    const made = there?.key ?? edits.connect(held.id, other.id);
    // Selected, with Label right there.
    if (made) choose(made);
  }

  // ---- Keys -----------------------------------------------------------------

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape" && leave()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const by = ARROWS[event.key];
    const row = (event.target as Element).closest<HTMLElement>("[data-row]");
    if (!by || !card || !edits || row?.dataset.row !== card.key) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const from = moved?.key === card.key ? moved : card;
    const step = event.shiftKey ? FAR_NUDGE : NUDGE;
    const to = {
      x: onBoard(from.x + by[0] * step),
      y: onBoard(from.y + by[1] * step),
    };
    setMoved({ key: card.key, ...to });
    look(to);
    if (resting.current) window.clearTimeout(resting.current.timer);
    const { id } = card;
    const send = () => {
      resting.current = null;
      setMoved(null);
      edits.move(id, to.x, to.y);
    };
    resting.current = { send, timer: window.setTimeout(send, NUDGE_REST_MS) };
  }

  /** A press on a card or thread: selects it, then goes to its actions. */
  const press = (key: string, pointer: boolean) => {
    if (pointer && dragged.current) return;
    if (key !== selected) choose(key);
    else toolbar.current?.querySelector("button")?.focus();
  };
  const latestPress = useRef(press);
  useEffect(() => {
    latestPress.current = press;
  });
  const rows = useMemo(
    () => ({
      press: (key: string, pointer: boolean) =>
        latestPress.current(key, pointer),
      focused: (at: Point) => change((v) => reveal(v, at, size())),
    }),
    [change, size],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      <p id={hint} className="sr-only">
        {edits
          ? "Press Enter to select. Arrow keys then move the card, and Enter goes to its actions."
          : "Press Enter to select, and Enter again for its actions."}
      </p>
      <div
        ref={frame}
        role="group"
        aria-label="Board"
        className="relative min-h-0 flex-1 cursor-grab touch-none select-none overflow-clip bg-ink-950"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        // A press that began here and ended outside, before it was a drag.
        onPointerLeave={(event) => {
          if (!frame.current?.hasPointerCapture(event.pointerId))
            onPointerUp(event);
        }}
        onClick={(event) => {
          if (
            !dragged.current &&
            !(event.target as Element).closest("[data-row]")
          )
            choose(null);
        }}
      >
        {board.cards.length === 0 && (
          <p className="absolute inset-0 m-auto h-fit max-w-sm px-6 text-center text-sm text-ink-400">
            {empty}
          </p>
        )}
        {view && (
          <div
            className="absolute left-0 top-0 origin-top-left"
            style={{
              transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`,
            }}
          >
            <Rows
              board={board}
              moved={editable ? moved : null}
              loose={editable ? loose : null}
              selected={selected}
              connect={editable && !isTv}
              assets={assets}
              hint={hint}
              press={rows.press}
              focused={rows.focused}
            />
          </div>
        )}
      </div>
      <div
        ref={toolbar}
        className="flex min-h-11 flex-wrap items-center gap-1 border-t border-ink-800 bg-ink-900 px-3 py-1"
      >
        {card ? (
          <div
            role="toolbar"
            aria-label={`Actions for ${card.name}`}
            className="flex flex-1 flex-wrap items-center gap-1 [&>div]:mt-0"
          >
            <CardButtons card={card} actions={actions} onOpen={onOpen} />
            <Button size="sm" variant="ghost" onClick={leave}>
              Done
            </Button>
            <span role="status" className="text-xs text-ink-400">
              {card.hidden?.note ?? addedBy(card)}
              {edits && ". Arrows move it."}
            </span>
          </div>
        ) : thread ? (
          <div
            role="toolbar"
            aria-label={`Actions for the thread between ${thread.start.name} and ${thread.end.name}`}
            className="flex flex-1 flex-wrap items-center gap-1"
          >
            {actions && (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => actions.onLabel(thread)}
                >
                  <Tag size={12} /> Label
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => actions.onCut(thread)}
                >
                  <Trash2 size={12} /> Remove
                </Button>
              </>
            )}
            <Button size="sm" variant="ghost" onClick={leave}>
              Done
            </Button>
            <span role="status" className="text-xs text-ink-400">
              {addedBy(thread)}
            </span>
          </div>
        ) : (
          <span className="flex-1 text-xs text-ink-500">
            {edits
              ? "Select a card to move, connect or remove it."
              : "Select a card to open its page."}
          </span>
        )}
        <Button
          size="sm"
          variant="ghost"
          aria-label="Zoom out"
          onClick={() => zoom(1 / ZOOM_STEP)}
        >
          <ZoomOut size={14} />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label="Zoom in"
          onClick={() => zoom(ZOOM_STEP)}
        >
          <ZoomIn size={14} />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label="Show every card"
          onClick={fit}
        >
          <Maximize size={14} />
        </Button>
      </div>
    </div>
  );
}

/** Apart from the view, so that panning draws none of it again. */
const Rows = memo(function Rows({
  board,
  moved,
  loose,
  selected,
  connect,
  assets,
  hint,
  press,
  focused,
}: {
  board: ShownBoard;
  moved: Moved | null;
  loose: (Point & { card: string }) | null;
  selected: string | null;
  connect: boolean;
  assets: Assets;
  hint: string;
  press: (key: string, pointer: boolean) => void;
  focused: (at: Point) => void;
}) {
  const place = (card: ShownCard): Point =>
    moved?.key === card.key ? moved : card;
  const from = loose && board.cards.find((c) => c.key === loose.card);
  return (
    <>
      <svg
        aria-hidden
        width={1}
        height={1}
        className="pointer-events-none absolute left-0 top-0 overflow-visible"
      >
        {board.threads.map((thread) => {
          const a = place(thread.start);
          const b = place(thread.end);
          return (
            <line
              key={thread.key}
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              className={
                thread.key === selected
                  ? "stroke-ember-300"
                  : "stroke-ember-500/70"
              }
              strokeWidth={thread.key === selected ? 3 : 2}
            />
          );
        })}
        {loose && from && (
          <line
            x1={place(from).x}
            y1={place(from).y}
            x2={loose.x}
            y2={loose.y}
            className="stroke-ember-300"
            strokeWidth={2}
            strokeDasharray="6 4"
          />
        )}
      </svg>
      {board.cards.map((card) => {
        const at = place(card);
        return (
          <CardTile
            key={card.key}
            card={card}
            x={at.x}
            y={at.y}
            selected={card.key === selected}
            connect={connect}
            assets={assets}
            hint={hint}
            press={press}
            focused={focused}
          />
        );
      })}
      {board.threads.map((thread) => (
        <ThreadLabel
          key={thread.key}
          thread={thread}
          at={middle(place(thread.start), place(thread.end))}
          selected={thread.key === selected}
          press={press}
          focused={focused}
        />
      ))}
    </>
  );
});

function middle(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** Focus by key or remote brings a row into view; a pointer is there. */
function byKey(event: { currentTarget: Element }): boolean {
  return event.currentTarget.matches(":focus-visible");
}

// Sizes are in pixels of the board, which the view then scales: on a TV the
// app's type grows, and cards would outgrow the room between them.
const CardTile = memo(function CardTile({
  card,
  x,
  y,
  selected,
  connect,
  assets,
  hint,
  press,
  focused,
}: {
  card: ShownCard;
  x: number;
  y: number;
  selected: boolean;
  connect: boolean;
  assets: Assets;
  hint: string;
  press: (key: string, pointer: boolean) => void;
  focused: (at: Point) => void;
}) {
  return (
    <div
      data-card={card.key}
      className={`absolute w-[200px] -translate-x-1/2 -translate-y-1/2 ${selected ? "z-20" : "z-10"}`}
      style={{ left: x, top: y }}
    >
      <button
        type="button"
        data-row={card.key}
        aria-pressed={selected}
        aria-label={`${card.what}: ${card.text ?? card.name}`}
        aria-describedby={hint}
        onClick={(event) => press(card.key, event.detail > 0)}
        onFocus={(event) => byKey(event) && focused({ x, y })}
        className={`flex w-full items-start gap-[8px] rounded-[8px] border bg-ink-900 p-[8px] text-left shadow-md ${
          card.hidden ? "border-dashed border-amber-500/70" : "border-ink-700"
        } ${selected ? "ring-2 ring-ember-400" : ""}`}
      >
        {card.element !== undefined && (
          <Portrait
            path={card.page ? portraitOf(card.page) : null}
            name={card.name}
            kind={card.page?.type ?? ""}
            size={32}
            scope={assets.scope}
            load={assets.load}
          />
        )}
        <span className="min-w-0 flex-1">
          <span
            dir="auto"
            className={`whitespace-pre-wrap break-words text-[13px] leading-[17px] text-ink-100 ${
              selected ? "block" : "line-clamp-5"
            }`}
          >
            {card.text ?? card.name}
          </span>
          <span className="block truncate text-[11px] leading-[15px] text-ink-500">
            {card.element === undefined ? addedBy(card) : card.what}
          </span>
        </span>
      </button>
      {connect && (
        // For a pointer. A keyboard and a remote have Connect to….
        <span
          data-connect
          aria-hidden
          title="Drag to another card to connect them"
          className="absolute -right-[10px] top-1/2 h-[20px] w-[20px] -translate-y-1/2 cursor-crosshair rounded-full border-2 border-ink-900 bg-ember-500"
        />
      )}
    </div>
  );
});

function ThreadLabel({
  thread,
  at,
  selected,
  press,
  focused,
}: {
  thread: ShownThread;
  at: Point;
  selected: boolean;
  press: (key: string, pointer: boolean) => void;
  focused: (at: Point) => void;
}) {
  return (
    <button
      type="button"
      data-row={thread.key}
      aria-pressed={selected}
      aria-label={`Thread between ${thread.start.name} and ${thread.end.name}${thread.label ? `: ${thread.label}` : ""}`}
      onClick={(event) => press(thread.key, event.detail > 0)}
      onFocus={(event) => byKey(event) && focused(at)}
      className={`absolute z-10 min-h-[20px] min-w-[20px] max-w-[140px] -translate-x-1/2 -translate-y-1/2 rounded-full border bg-ink-850 text-[11px] leading-[14px] text-ink-200 ${
        selected
          ? "border-ember-300 ring-2 ring-ember-400"
          : "border-ember-500/70"
      } ${thread.label ? "px-[8px] py-[2px]" : ""}`}
      style={{ left: at.x, top: at.y }}
    >
      <span dir="auto" className="line-clamp-2 break-words">
        {thread.label}
      </span>
    </button>
  );
}
