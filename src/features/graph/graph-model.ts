/**
 * What the graph draws: one node per page and one line per connected pair.
 * Pure, so the rules can be tested without a layout.
 */
import type { SimulationLinkDatum, SimulationNodeDatum } from "d3-force";

import { readRelations, sentence } from "@/features/bible/relation-model";
import { spokeForKind } from "@/features/bible/wheel";
import { readMap } from "@/features/map/map-model";
import type { ElementSummary } from "@/lib/types";

/** How two elements are connected. */
export type EdgeKind = "relation" | "link" | "arc" | "pin" | "territory";

export interface GraphNode extends SimulationNodeDatum {
  id: string;
  element: ElementSummary;
  degree: number;
  color: string;
}

export interface Connection {
  kind: EdgeKind;
  /** The page that holds it. */
  from: string;
  to: string;
  /** A relation's two wordings. */
  label?: string;
  inverse?: string | null;
}

export interface GraphEdge extends SimulationLinkDatum<GraphNode> {
  /** The two pages, whatever the simulation makes of `source` and `target`. */
  a: string;
  b: string;
  /** What the line looks like: a relation before anything else. */
  kind: EdgeKind;
  /** Everything between the two pages. */
  connections: Connection[];
  /** The page an arrow points at, when every relation runs that way. */
  arrow: string | null;
}

export const EDGE_STYLE: Record<
  EdgeKind,
  { dash?: string; width: number; label: string }
> = {
  relation: { width: 2.4, label: "relation" },
  link: { width: 1, label: "@ link" },
  arc: { dash: "6 4", width: 1, label: "session in arc" },
  pin: { dash: "2 4", width: 1, label: "pinned on map" },
  territory: { dash: "1 3", width: 1, label: "territory on map" },
};

const sameBothWays = (c: Connection) =>
  c.inverse?.toLowerCase() === c.label?.toLowerCase();

function arrowOf(connections: Connection[]): string | null {
  const relations = connections.filter((c) => c.kind === "relation");
  const to = relations[0]?.to;
  return to !== undefined &&
    relations.every((c) => c.to === to && !sameBothWays(c))
    ? to
    : null;
}

export function buildGraph(
  elements: readonly ElementSummary[],
  relationsOnly = false,
): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const ids = new Set(elements.map((e) => e.id));
  const pairs = new Map<string, Connection[]>();
  const add = (connection: Connection) => {
    const { from, to } = connection;
    if (from === to || !ids.has(from) || !ids.has(to)) return;
    const key = from < to ? `${from}|${to}` : `${to}|${from}`;
    const pair = pairs.get(key);
    if (pair) pair.push(connection);
    else pairs.set(key, [connection]);
  };

  for (const e of elements) {
    for (const { element, label, inverse } of readRelations(e).rows)
      add({ kind: "relation", from: e.id, to: element, label, inverse });
    if (relationsOnly) continue;
    for (const target of e.links) add({ kind: "link", from: e.id, to: target });
    if (e.type === "session" && typeof e.arc === "string")
      add({ kind: "arc", from: e.id, to: e.arc });
    if (e.type === "map") {
      const m = readMap(e);
      for (const pin of m.pins)
        if (pin.element) add({ kind: "pin", from: e.id, to: pin.element });
      for (const t of m.territories)
        if (t.element) add({ kind: "territory", from: e.id, to: t.element });
    }
  }

  const degree = new Map<string, number>();
  const edges = [...pairs.values()].map((connections): GraphEdge => {
    const { from: a, to: b, kind } = connections[0]!;
    for (const id of [a, b]) degree.set(id, (degree.get(id) ?? 0) + 1);
    const related = connections.some((c) => c.kind === "relation");
    return {
      source: a,
      target: b,
      a,
      b,
      kind: related ? "relation" : kind,
      connections,
      arrow: arrowOf(connections),
    };
  });
  const nodes = elements.map((e) => ({
    id: e.id,
    element: e,
    degree: degree.get(e.id) ?? 0,
    color: spokeForKind(e.type).color,
  }));
  return { nodes, edges };
}

/** Every connection of a line, one per entry, for its tooltip. */
export function describeEdge(
  edge: GraphEdge,
  nameOf: (id: string) => string,
): string[] {
  const lines = edge.connections.map((c) =>
    c.kind === "relation"
      ? sentence(nameOf(c.from), c.label!, nameOf(c.to))
      : EDGE_STYLE[c.kind].label,
  );
  return [...new Set(lines)];
}

/** The words beside a line, read from the page in focus. */
export function edgeLabel(edge: GraphEdge, focus: string): string {
  const words = new Set<string>();
  for (const c of edge.connections) {
    if (c.kind !== "relation") continue;
    // Without an inverse, the arrow says which way the words run.
    words.add(c.from === focus ? c.label! : (c.inverse ?? c.label!));
  }
  const [first, second, ...more] = words;
  if (!first) return "";
  if (!second) return first;
  return `${first} / ${second}${more.length ? ` +${more.length}` : ""}`;
}

/** The connections of one page, relations first, for the card under the
 *  graph and for screen readers. */
export function connectionsOf(
  edges: readonly GraphEdge[],
  id: string,
): { other: string; words: string }[] {
  return edges
    .filter((edge) => edge.a === id || edge.b === id)
    .sort(
      (x, y) => Number(y.kind === "relation") - Number(x.kind === "relation"),
    )
    .map((edge) => ({
      other: edge.a === id ? edge.b : edge.a,
      words: edgeLabel(edge, id) || EDGE_STYLE[edge.kind].label,
    }));
}
