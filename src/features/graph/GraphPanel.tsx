import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  type Simulation,
} from "d3-force";
import { ArrowRight, Focus, Minus, Plus, Search, X } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { WHEEL } from "@/features/bible/wheel";
import { displayName } from "@/features/sessions/session-model";
import { nearest, type Direction } from "@/lib/tv-navigation";
import { kindById } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";

import {
  EDGE_STYLE,
  buildGraph,
  connectionsOf,
  describeEdge,
  edgeLabel,
  type GraphEdge,
  type GraphNode,
} from "./graph-model";

/** Above this many pages the layout settles before it is drawn in full, and
 *  fewer names are written out at once. */
const CROWDED = 400;
/** Time per frame spent settling a crowded layout. */
const SETTLE_MS = 12;
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 4;

const ARROWS: Record<string, Direction> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

const clampZoom = (k: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k));

function radiusOf(node: GraphNode): number {
  return 6 + Math.min(10, node.degree * 1.5);
}

/**
 * A force-directed graph of every element and how they connect. Drag nodes to
 * untangle, scroll or pinch to zoom, drag the background to pan, hover to see
 * a node's neighbourhood, click to open. With the keyboard or a finger, one
 * page at a time is in focus and a card lists its connections.
 */
export function GraphPanel() {
  const elements = useCampaignStore((s) => s.elements);
  const selectedId = useCampaignStore((s) => s.selectedId);
  const navigate = useCampaignStore((s) => s.navigate);

  const [showOrphans, setShowOrphans] = useState(true);
  const [relationsOnly, setRelationsOnly] = useState(false);
  const [spokes, setSpokes] = useState<Set<string>>(
    () => new Set(WHEEL.map((n) => n.id)),
  );
  const [query, setQuery] = useState("");
  const [hover, setHover] = useState<string | null>(null);
  // The page the arrow keys or a tap chose.
  const [cursor, setCursor] = useState<string | null>(null);
  const [layout, setLayout] = useState<{
    nodes: GraphNode[];
    edges: GraphEdge[];
  }>({
    nodes: [],
    edges: [],
  });
  const [transform, setTransform] = useState({ x: 0, y: 0, k: 1 });

  const containerRef = useRef<HTMLDivElement>(null);
  const simRef = useRef<Simulation<GraphNode, GraphEdge> | null>(null);
  const nodesRef = useRef<GraphNode[]>([]);
  const edgesRef = useRef<GraphEdge[]>([]);
  const dragRef = useRef<{
    node: GraphNode | null;
    panStart: { x: number; y: number; tx: number; ty: number } | null;
  }>({ node: null, panStart: null });
  // Fingers on the graph, for pinching.
  const touches = useRef(new Map<number, { x: number; y: number }>());
  // Where the drag began: a finger is never quite still.
  const pressed = useRef({ x: 0, y: 0 });

  // Filtered graph.
  const graph = useMemo(() => {
    const visibleKinds = new Set(
      WHEEL.filter((n) => spokes.has(n.id)).flatMap((n) => n.kinds),
    );
    const full = buildGraph(
      elements.filter(
        (e) =>
          visibleKinds.has(e.type) ||
          !WHEEL.some((n) => n.kinds.includes(e.type)),
      ),
      relationsOnly,
    );
    const nodes = showOrphans
      ? full.nodes
      : full.nodes.filter((n) => n.degree > 0);
    return { nodes, edges: full.edges };
  }, [elements, spokes, showOrphans, relationsOnly]);

  // (Re)start the simulation when the graph changes. Positions of nodes that
  // survive the change are carried over so the layout does not jump.
  useEffect(() => {
    const el = containerRef.current;
    const width = el?.clientWidth ?? 800;
    const height = el?.clientHeight ?? 600;
    const previous = new Map(nodesRef.current.map((n) => [n.id, n]));
    const nodes = graph.nodes.map((n) => {
      const old = previous.get(n.id);
      return old ? { ...n, x: old.x, y: old.y, vx: 0, vy: 0 } : n;
    });
    const edges = graph.edges.map((e) => ({ ...e }));
    nodesRef.current = nodes;
    edgesRef.current = edges;

    simRef.current?.stop();
    const sim = forceSimulation<GraphNode, GraphEdge>(nodes)
      .force(
        "link",
        forceLink<GraphNode, GraphEdge>(edges)
          .id((d) => d.id)
          // Room for the words on the line.
          .distance((e) => (e.kind === "relation" ? 120 : 70))
          .strength(0.6),
      )
      .force("charge", forceManyBody<GraphNode>().strength(-220))
      .force("center", forceCenter(width / 2, height / 2))
      .force(
        "collide",
        forceCollide<GraphNode>().radius((d) => radiusOf(d) + 14),
      )
      .alphaDecay(0.03)
      .on("tick", () => setLayout({ nodes: [...nodes], edges }));
    simRef.current = sim;
    let frame = 0;
    if (nodes.length > CROWDED) {
      // Drawing every step of a large campaign takes longer than the step.
      sim.stop();
      const settle = () => {
        const end = performance.now() + SETTLE_MS;
        while (sim.alpha() > sim.alphaMin() && performance.now() < end)
          sim.tick();
        setLayout({ nodes: [...nodes], edges });
        if (sim.alpha() > sim.alphaMin()) frame = requestAnimationFrame(settle);
      };
      frame = requestAnimationFrame(settle);
    }
    return () => {
      cancelAnimationFrame(frame);
      sim.stop();
    };
  }, [graph]);

  // ---- Interaction --------------------------------------------------------
  const toGraphPoint = useCallback(
    (clientX: number, clientY: number) => {
      const rect = containerRef.current?.getBoundingClientRect();
      const x = clientX - (rect?.left ?? 0);
      const y = clientY - (rect?.top ?? 0);
      return {
        x: (x - transform.x) / transform.k,
        y: (y - transform.y) / transform.k,
      };
    },
    [transform],
  );

  function onWheel(e: React.WheelEvent) {
    e.preventDefault();
    zoomAt(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX, e.clientY);
  }

  /** Zooms around a point on the screen, or the middle of the graph. */
  function zoomAt(factor: number, clientX?: number, clientY?: number) {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const px = clientX === undefined ? rect.width / 2 : clientX - rect.left;
    const py = clientY === undefined ? rect.height / 2 : clientY - rect.top;
    setTransform((t) => {
      const k = clampZoom(t.k * factor);
      const x = px - ((px - t.x) * k) / t.k;
      const y = py - ((py - t.y) * k) / t.k;
      return { x, y, k };
    });
  }

  /** Before anything else sees them, so a second finger on a page pinches. */
  function onTouch(e: React.PointerEvent) {
    if (e.pointerType !== "touch") return;
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.current.size < 2) return;
    e.stopPropagation();
    endDrag();
  }

  function endDrag() {
    const d = dragRef.current;
    if (d.node) simRef.current?.alphaTarget(0);
    d.node = null;
    d.panStart = null;
    dragMoved.current = false;
  }

  /** Whether the move belonged to a pinch. */
  function pinch(e: React.PointerEvent): boolean {
    const fingers = touches.current;
    const before = fingers.get(e.pointerId);
    if (!before) return false;
    const now = { x: e.clientX, y: e.clientY };
    fingers.set(e.pointerId, now);
    if (fingers.size !== 2) return fingers.size > 2;
    const other = [...fingers].find(([id]) => id !== e.pointerId)![1];
    const span = (p: { x: number; y: number }) =>
      Math.max(1, Math.hypot(p.x - other.x, p.y - other.y));
    zoomAt(span(now) / span(before), other.x, other.y);
    return true;
  }

  function onBackgroundPointerDown(e: React.PointerEvent) {
    if (e.button !== 0) return;
    dragRef.current.panStart = {
      x: e.clientX,
      y: e.clientY,
      tx: transform.x,
      ty: transform.y,
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }

  function onNodePointerDown(e: React.PointerEvent, node: GraphNode) {
    if (e.button !== 0) return;
    e.stopPropagation();
    dragRef.current.node = node;
    pressed.current = { x: e.clientX, y: e.clientY };
    node.fx = node.x;
    node.fy = node.y;
    simRef.current?.alphaTarget(0.3).restart();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  }

  function onPointerMove(e: React.PointerEvent) {
    if (pinch(e)) return;
    const d = dragRef.current;
    if (d.node) {
      const p = toGraphPoint(e.clientX, e.clientY);
      d.node.fx = p.x;
      d.node.fy = p.y;
    } else if (d.panStart) {
      setTransform((t) => ({
        ...t,
        x: d.panStart!.tx + (e.clientX - d.panStart!.x),
        y: d.panStart!.ty + (e.clientY - d.panStart!.y),
      }));
    }
  }

  // Distinguish click from drag on nodes.
  const dragMoved = useRef(false);

  function onPointerUp(e: React.PointerEvent, node?: GraphNode) {
    touches.current.delete(e.pointerId);
    const d = dragRef.current;
    if (d.node) {
      // The node stays pinned where it was dropped; a plain click opens it.
      simRef.current?.alphaTarget(0);
      const clicked = node && d.node.id === node.id && !dragMoved.current;
      d.node = null;
      // A finger has no hover, so the first tap shows the connections.
      if (clicked && node) {
        if (e.pointerType === "touch") setCursor(node.id);
        else void navigate(node.id, { pane: e.ctrlKey || e.metaKey });
      }
    }
    d.panStart = null;
    dragMoved.current = false;
  }
  function onNodePointerMove(e: React.PointerEvent) {
    const { x, y } = pressed.current;
    const slack = e.pointerType === "touch" ? 6 : 0;
    if (
      dragRef.current.node &&
      Math.hypot(e.clientX - x, e.clientY - y) > slack
    )
      dragMoved.current = true;
  }

  /** Puts a page in focus and brings it into view. */
  function moveTo(node: GraphNode) {
    setCursor(node.id);
    const el = containerRef.current;
    if (!el) return;
    setTransform((t) => {
      const x = (node.x ?? 0) * t.k + t.x;
      const y = (node.y ?? 0) * t.k + t.y;
      const pad = 48;
      const inside =
        x > pad &&
        y > pad &&
        x < el.clientWidth - pad &&
        y < el.clientHeight - pad;
      return inside
        ? t
        : {
            ...t,
            x: el.clientWidth / 2 - (node.x ?? 0) * t.k,
            y: el.clientHeight / 2 - (node.y ?? 0) * t.k,
          };
    });
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.target !== e.currentTarget || e.altKey) return;
    const all = nodesRef.current;
    const at = all.find((n) => n.id === cursor);
    const direction = ARROWS[e.key];
    if (direction) {
      const box = (n: GraphNode) => {
        const [x, y] = [n.x ?? 0, n.y ?? 0];
        return { left: x, right: x, top: y, bottom: y };
      };
      const others = all.filter((n) => n !== at);
      const next = at
        ? others[nearest(box(at), others.map(box), direction)]
        : (all.find((n) => n.id === selectedId) ??
          all.reduce<GraphNode | undefined>(
            (best, n) => (best && best.degree >= n.degree ? best : n),
            undefined,
          ));
      if (next) moveTo(next);
    } else if (e.key === "Enter" && at)
      void navigate(at.id, { pane: e.ctrlKey || e.metaKey });
    else if (e.key === "Escape" && at) setCursor(null);
    else if (e.ctrlKey || e.metaKey) return;
    else if (e.key === "+" || e.key === "=") zoomAt(1.25);
    else if (e.key === "-") zoomAt(1 / 1.25);
    else if (e.key === "0") fitToView();
    else return;
    e.preventDefault();
  }

  function fitToView() {
    const nodes = nodesRef.current;
    const el = containerRef.current;
    if (!el || nodes.length === 0) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x ?? 0);
      minY = Math.min(minY, n.y ?? 0);
      maxX = Math.max(maxX, n.x ?? 0);
      maxY = Math.max(maxY, n.y ?? 0);
    }
    const pad = 60;
    const w = maxX - minX + pad * 2;
    const h = maxY - minY + pad * 2;
    const k = clampZoom(Math.min(el.clientWidth / w, el.clientHeight / h));
    setTransform({
      k,
      x: el.clientWidth / 2 - ((minX + maxX) / 2) * k,
      y: el.clientHeight / 2 - ((minY + maxY) / 2) * k,
    });
  }

  // ---- Derived for render ---------------------------------------------------
  const { nodes, edges } = layout;
  const q = query.trim().toLowerCase();
  const matches = q
    ? new Set(
        nodes
          .filter((n) => n.element.name.toLowerCase().includes(q))
          .map((n) => n.id),
      )
    : null;
  const chosen = nodes.find((n) => n.id === cursor);
  const focus = hover ?? chosen?.id ?? selectedId;
  const nameOf = useMemo(() => {
    const names = new Map(graph.nodes.map((n) => [n.id, n.element.name]));
    return (id: string) => names.get(id) ?? "";
  }, [graph]);
  const crowded = nodes.length > CROWDED;
  const neighbours = new Set<string>();
  if (focus) {
    for (const e of edges) {
      if (e.a === focus) neighbours.add(e.b);
      if (e.b === focus) neighbours.add(e.a);
    }
  }
  const dim = (id: string) =>
    (focus && id !== focus && !neighbours.has(id)) ||
    // What the arrow keys or a tap chose stays readable among the matches.
    (matches && !matches.has(id) && !(chosen && focus === chosen.id));

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-ink-800 px-3 py-2 text-xs">
        {WHEEL.map((n) => {
          const on = spokes.has(n.id);
          return (
            <button
              key={n.id}
              type="button"
              onClick={() =>
                setSpokes((s) => {
                  const next = new Set(s);
                  if (next.has(n.id)) next.delete(n.id);
                  else next.add(n.id);
                  return next;
                })
              }
              aria-pressed={on}
              className={`flex items-center gap-1.5 rounded-md px-2 py-1 transition-colors ${
                on ? "bg-ink-800 text-ink-100" : "text-ink-500 hover:bg-ink-850"
              }`}
            >
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{ background: n.color, opacity: on ? 1 : 0.35 }}
              />
              {n.label}
            </button>
          );
        })}
        <label className="ml-2 flex items-center gap-1.5 text-ink-400">
          <input
            type="checkbox"
            checked={showOrphans}
            onChange={(e) => setShowOrphans(e.target.checked)}
            className="accent-ember-500"
          />
          Unconnected
        </label>
        <label className="flex items-center gap-1.5 text-ink-400">
          <input
            type="checkbox"
            checked={relationsOnly}
            onChange={(e) => setRelationsOnly(e.target.checked)}
            className="accent-ember-500"
          />
          Relations only
        </label>
        <span className="flex-1" />
        <div className="flex items-center gap-2 rounded-md bg-ink-900 px-2 py-1">
          <Search size={13} className="text-ink-500" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || !matches) return;
              // Enter goes to the first match, then to the next.
              const found = nodes.filter((n) => matches.has(n.id));
              const next =
                found[found.findIndex((n) => n.id === cursor) + 1] ?? found[0];
              if (next) moveTo(next);
            }}
            aria-label="Highlight pages"
            placeholder="Highlight…"
            className="w-32 bg-transparent text-xs text-ink-100 outline-none placeholder:text-ink-600"
          />
        </div>
        <button
          type="button"
          onClick={() => zoomAt(1 / 1.25)}
          title="Zoom out"
          aria-label="Zoom out"
          className="rounded-md p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-200"
        >
          <Minus size={14} />
        </button>
        <button
          type="button"
          onClick={() => zoomAt(1.25)}
          title="Zoom in"
          aria-label="Zoom in"
          className="rounded-md p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-200"
        >
          <Plus size={14} />
        </button>
        <button
          type="button"
          onClick={fitToView}
          title="Fit to view"
          aria-label="Fit to view"
          className="rounded-md p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-200"
        >
          <Focus size={14} />
        </button>
        <span className="text-ink-600">
          {nodes.length} nodes · {edges.length} links
        </span>
      </div>

      <div
        ref={containerRef}
        role="application"
        aria-label="Graph of pages. Arrow keys move between pages, Enter opens one."
        tabIndex={0}
        className="relative min-h-0 flex-1 cursor-grab touch-none overflow-hidden bg-ink-950 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ember-500 active:cursor-grabbing"
        onKeyDown={onKeyDown}
        onWheel={onWheel}
        onPointerDownCapture={onTouch}
        onPointerCancel={(e) => {
          touches.current.delete(e.pointerId);
          endDrag();
        }}
        onPointerDown={onBackgroundPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => onPointerUp(e)}
        onPointerLeave={(e) => onPointerUp(e)}
      >
        {nodes.length === 0 ? (
          <div className="flex h-full items-center justify-center text-sm text-ink-600">
            {relationsOnly
              ? "Nothing to show. Add a relation to a page and it appears here."
              : "Nothing to show. Link elements with @ and they appear here."}
          </div>
        ) : (
          <svg className="h-full w-full">
            <g
              transform={`translate(${transform.x} ${transform.y}) scale(${transform.k})`}
            >
              {edges.map((e) => {
                const s = e.source as GraphNode;
                const t = e.target as GraphNode;
                if (typeof s !== "object" || typeof t !== "object") return null;
                return (
                  <EdgeLine
                    key={`${e.a} ${e.b}`}
                    edge={e}
                    x1={s.x ?? 0}
                    y1={s.y ?? 0}
                    x2={t.x ?? 0}
                    y2={t.y ?? 0}
                    zoom={transform.k}
                    faded={Boolean(dim(s.id) && dim(t.id))}
                    lit={focus !== null && (s.id === focus || t.id === focus)}
                    nameOf={nameOf}
                  />
                );
              })}
              {nodes.map((n) => {
                const r = radiusOf(n);
                const faded = dim(n.id);
                const isFocus = n.id === focus;
                const showLabel =
                  transform.k > (crowded ? 1.4 : 0.7) ||
                  isFocus ||
                  neighbours.has(n.id) ||
                  matches?.has(n.id) ||
                  n.degree >= (crowded ? 10 : 3);
                return (
                  <g
                    key={n.id}
                    transform={`translate(${n.x ?? 0} ${n.y ?? 0})`}
                    opacity={faded ? 0.25 : 1}
                    className="cursor-pointer"
                    onPointerDown={(e) => onNodePointerDown(e, n)}
                    onPointerMove={onNodePointerMove}
                    onPointerUp={(e) => onPointerUp(e, n)}
                    onPointerEnter={(e) =>
                      e.pointerType === "mouse" && setHover(n.id)
                    }
                    onPointerLeave={() => setHover(null)}
                  >
                    <PageDot
                      node={n}
                      radius={r}
                      zoom={transform.k}
                      focused={isFocus}
                      labelled={Boolean(showLabel)}
                    />
                  </g>
                );
              })}
              {focus &&
                edges.map((e) => {
                  if (e.a !== focus && e.b !== focus) return null;
                  const words = edgeLabel(e, focus);
                  const s = e.source as GraphNode;
                  const t = e.target as GraphNode;
                  if (!words || typeof s !== "object" || typeof t !== "object")
                    return null;
                  // Nearer the other page, clear of the name in focus.
                  const [from, to] = s.id === focus ? [s, t] : [t, s];
                  const at = (a = 0, b = 0) => a + (b - a) * 0.58;
                  return (
                    <text
                      key={`${e.a} ${e.b}`}
                      x={at(from.x, to.x)}
                      y={at(from.y, to.y) - 3 / transform.k}
                      textAnchor="middle"
                      fontSize={10.5 / transform.k}
                      fill="var(--color-ember-200)"
                      stroke="var(--color-ink-950)"
                      strokeWidth={3 / transform.k}
                      paintOrder="stroke"
                      style={{ pointerEvents: "none" }}
                    >
                      {words}
                    </text>
                  );
                })}
            </g>
          </svg>
        )}
        {chosen ? (
          <PageCard
            node={chosen}
            connections={connectionsOf(edges, chosen.id)}
            nameOf={nameOf}
            onOpen={(pane) => void navigate(chosen.id, { pane })}
            onGo={(id) => {
              const next = nodesRef.current.find((n) => n.id === id);
              if (next) moveTo(next);
              containerRef.current?.focus();
            }}
            onClose={() => {
              setCursor(null);
              containerRef.current?.focus();
            }}
          />
        ) : (
          <div className="pointer-events-none absolute bottom-2 left-3 hidden text-[11px] text-ink-600 sm:block">
            Drag nodes · drag background to pan · scroll to zoom · click to open
            · Ctrl+click opens beside · arrow keys move between pages
          </div>
        )}
      </div>
    </div>
  );
}

/** One line. Kept as it was drawn unless something about it changed, so a
 *  step through a large campaign redraws only the lines it lights. */
const EdgeLine = memo(function EdgeLine({
  edge,
  x1,
  y1,
  x2,
  y2,
  zoom,
  faded,
  lit,
  nameOf,
}: {
  edge: GraphEdge;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  zoom: number;
  faded: boolean;
  lit: boolean;
  nameOf: (id: string) => string;
}) {
  const style = EDGE_STYLE[edge.kind];
  const color = lit
    ? "var(--color-ember-400)"
    : edge.kind === "relation"
      ? "var(--color-ink-400)"
      : "var(--color-ink-600)";
  const target = edge.target as GraphNode;
  const forward = edge.arrow === target.id;
  return (
    <g>
      <line
        x1={x1}
        y1={y1}
        x2={x2}
        y2={y2}
        stroke={color}
        strokeOpacity={faded ? 0.15 : lit ? 0.9 : 0.6}
        strokeWidth={(lit ? Math.max(1.8, style.width) : style.width) / zoom}
        strokeDasharray={style.dash}
      >
        <title>{describeEdge(edge, nameOf).join("\n")}</title>
      </line>
      {edge.arrow && (
        <path
          d={
            forward
              ? arrowHead(x1, y1, x2, y2, radiusOf(target), zoom)
              : arrowHead(
                  x2,
                  y2,
                  x1,
                  y1,
                  radiusOf(edge.source as GraphNode),
                  zoom,
                )
          }
          fill={color}
          fillOpacity={faded ? 0.15 : 0.9}
        />
      )}
    </g>
  );
});

const PageDot = memo(function PageDot({
  node,
  radius,
  zoom,
  focused,
  labelled,
}: {
  node: GraphNode;
  radius: number;
  zoom: number;
  focused: boolean;
  labelled: boolean;
}) {
  const { name, type } = node.element;
  return (
    <>
      <circle
        r={radius}
        fill={node.color}
        fillOpacity={focused ? 1 : 0.85}
        stroke={focused ? "var(--color-ink-100)" : "var(--color-ink-950)"}
        strokeWidth={(focused ? 2.5 : 1.5) / zoom}
      />
      {labelled && (
        <text
          y={radius + 11 / zoom}
          textAnchor="middle"
          fontSize={11 / zoom}
          fill="var(--color-ink-200)"
          stroke="var(--color-ink-950)"
          strokeWidth={3 / zoom}
          paintOrder="stroke"
          style={{ pointerEvents: "none" }}
        >
          {displayName(node.element)}
        </text>
      )}
      <title>
        {`${name} · ${kindById(type).label} · ${node.degree} link${node.degree === 1 ? "" : "s"}`}
      </title>
    </>
  );
});

/** A small triangle at the edge of the page the line points at. */
function arrowHead(
  fromX: number,
  fromY: number,
  x: number,
  y: number,
  radius: number,
  zoom: number,
): string {
  const dx = x - fromX;
  const dy = y - fromY;
  const length = Math.hypot(dx, dy) || 1;
  const [ux, uy] = [dx / length, dy / length];
  const tip = radius + 2 / zoom;
  const back = tip + 9 / zoom;
  const half = 4 / zoom;
  const point = (along: number, aside: number) =>
    `${x - ux * along - uy * aside} ${y - uy * along + ux * aside}`;
  return `M${point(tip, 0)}L${point(back, half)}L${point(back, -half)}Z`;
}

/** The page in focus, in words: what a tap or the arrow keys found. */
function PageCard({
  node,
  connections,
  nameOf,
  onOpen,
  onGo,
  onClose,
}: {
  node: GraphNode;
  connections: { other: string; words: string }[];
  nameOf: (id: string) => string;
  onOpen: (pane: boolean) => void;
  onGo: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <section
      aria-label="Page in focus"
      className="absolute inset-x-2 bottom-2 cursor-auto touch-auto rounded-md border border-ink-700 bg-ink-900/95 p-3 text-xs shadow-xl shadow-black/40 sm:right-auto sm:w-80"
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1" aria-live="polite">
          <div className="truncate text-sm text-ink-100">
            {node.element.name}
          </div>
          <div className="text-ink-500">
            {kindById(node.element.type).label} · {connections.length}{" "}
            {connections.length === 1 ? "connection" : "connections"}
          </div>
        </div>
        <button
          type="button"
          onClick={(e) => onOpen(e.ctrlKey || e.metaKey)}
          title="Click to open here · Ctrl+click to open beside"
          className="flex items-center gap-1 rounded-md bg-ink-800 px-2 py-1 text-ink-100 hover:bg-ink-700"
        >
          Open <ArrowRight size={12} />
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="rounded-md p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-200"
        >
          <X size={12} />
        </button>
      </div>
      {connections.length > 0 && (
        <ul className="mt-2 max-h-32 space-y-0.5 overflow-y-auto">
          {connections.map(({ other, words }) => (
            <li key={other} className="flex flex-wrap items-center gap-x-2">
              <span className="text-ink-400">{words}</span>
              <button
                type="button"
                onClick={() => onGo(other)}
                className="rounded px-1 py-0.5 text-ink-200 underline decoration-ink-600 hover:text-ink-100"
              >
                {nameOf(other)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
