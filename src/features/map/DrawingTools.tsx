import {
  BrickWall,
  Circle,
  Eraser,
  EyeOff,
  Pencil,
  Pentagon,
  Radio,
  Square,
  Trash2,
  Undo2,
} from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/Button";

import {
  blankMap,
  DRAWING_COLORS,
  gridColorOn,
  isClosed,
  PAPER_COLORS,
} from "./drawing-model";
import { SegmentButton, ToolButton } from "./MapToolButtons";
import type { MapGrid } from "./map-model";
import type {
  DrawTool,
  DrawWeight,
  useDrawingTools,
} from "./use-drawing-tools";

const TOOLS: { id: DrawTool; label: string; icon: React.ReactNode }[] = [
  {
    id: "wall",
    label: "Wall: click each corner",
    icon: <BrickWall size={14} />,
  },
  { id: "stroke", label: "Freehand: drag to draw", icon: <Pencil size={14} /> },
  { id: "rect", label: "Rectangle: drag a room", icon: <Square size={14} /> },
  {
    id: "ellipse",
    label: "Ellipse: drag a round shape",
    icon: <Circle size={14} />,
  },
  {
    id: "area",
    label: "Area: click around terrain",
    icon: <Pentagon size={14} />,
  },
  { id: "erase", label: "Erase: click a drawing", icon: <Eraser size={14} /> },
];
const WEIGHTS: { id: DrawWeight; label: string }[] = [
  { id: 0, label: "Thin" },
  { id: 1, label: "Medium" },
  { id: 2, label: "Thick" },
];

function hintFor(tool: DrawTool | null, corners: number) {
  switch (tool) {
    case "wall":
      return corners
        ? "Click the next corner · Double-click or Enter to finish · Backspace steps back"
        : "Click where the wall starts";
    case "area":
      return corners
        ? "Click the next corner · Double-click or Enter to close the area"
        : "Click the first corner of the area";
    case "stroke":
      return "Hold and drag to draw";
    case "rect":
    case "ellipse":
      return "Hold and drag from one corner to the opposite one";
    case "erase":
      return "Click a drawing to remove it";
    default:
      return "Pick a tool to draw on the map";
  }
}

/**
 * The drawing tools under the map toolbar: what to draw, how it looks and
 * who sees it.
 */
export function DrawingBar({
  tools,
  count,
  hasGrid,
  audience,
  reach,
  canUndo,
  onUndo,
  onClear,
}: {
  tools: ReturnType<typeof useDrawingTools>;
  /** Drawings saved on the map. */
  count: number;
  hasGrid: boolean;
  audience: DrawingAudience;
  /** How many of the drawings meant for players the table sends them. */
  reach: { sent: number; meant: number };
  /** Something was drawn, erased or cleared since the map was opened. */
  canUndo: boolean;
  /** Takes back the last of those. */
  onUndo: () => void;
  onClear: () => void;
}) {
  const { tool, pick, style, setStyle, corners } = tools;
  const fills = tool === null || tool === "erase" || isClosed(tool);
  const check = "flex items-center gap-1.5 text-ink-300";

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-ink-800 px-2 py-1.5 text-xs">
      <div className="flex items-center gap-1">
        {TOOLS.map((t) => (
          <ToolButton
            key={t.id}
            active={tool === t.id}
            onClick={() => pick(tool === t.id ? null : t.id)}
            label={t.label}
          >
            {t.icon}
          </ToolButton>
        ))}
      </div>

      <div className="flex items-center gap-1" aria-label="Colour">
        {DRAWING_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => setStyle({ ...style, color: c })}
            aria-label={`Draw in colour ${c}`}
            aria-pressed={c === style.color}
            className={`h-5 w-5 rounded-full border-2 ${
              c === style.color ? "border-ember-400" : "border-ink-600"
            }`}
            style={{ background: c }}
          />
        ))}
      </div>

      <div className="flex overflow-hidden rounded-md border border-ink-700">
        {WEIGHTS.map((w) => (
          <SegmentButton
            key={w.id}
            active={style.weight === w.id}
            onClick={() => setStyle({ ...style, weight: w.id })}
          >
            {w.label}
          </SegmentButton>
        ))}
      </div>

      <label
        className={`${check} ${fills ? "" : "opacity-40"}`}
        title="Colour in rectangles, ellipses and areas"
      >
        <input
          type="checkbox"
          checked={style.fill}
          disabled={!fills}
          onChange={(e) => setStyle({ ...style, fill: e.target.checked })}
        />
        Fill
      </label>
      <label
        className={`${check} ${hasGrid ? "" : "opacity-40"}`}
        title={
          hasGrid
            ? "Corners land on the grid: its corners, edges and square centres"
            : "Set a grid to snap to it"
        }
      >
        <input
          type="checkbox"
          checked={style.snap && hasGrid}
          disabled={!hasGrid}
          onChange={(e) => setStyle({ ...style, snap: e.target.checked })}
        />
        Snap to grid
      </label>
      <label
        className={check}
        title="What you draw next is for your eyes only: players and screens never get it"
      >
        <input
          type="checkbox"
          checked={style.hidden}
          onChange={(e) => setStyle({ ...style, hidden: e.target.checked })}
        />
        GM only
      </label>

      <WhoSees hidden={style.hidden} audience={audience} />
      <span className="text-[11px] text-ink-500">{hintFor(tool, corners)}</span>
      <span className="flex-1" />

      {corners >= 2 && (
        <Button size="sm" onClick={tools.finish}>
          Finish
        </Button>
      )}
      {corners > 0 && (
        <Button size="sm" variant="ghost" onClick={tools.undoCorner}>
          Undo corner
        </Button>
      )}
      <Button
        size="sm"
        variant="ghost"
        onClick={onUndo}
        disabled={!canUndo}
        title="Take back the last thing you drew, erased or cleared since opening this map"
      >
        <Undo2 size={14} /> Undo
      </Button>
      <Button
        size="sm"
        variant="ghost"
        onClick={onClear}
        disabled={count === 0}
        title="Remove every drawing from this map"
      >
        <Trash2 size={14} /> Clear
      </Button>
      {reach.sent < reach.meant && (
        <p role="alert" className="w-full text-amber-300">
          Players are sent only the first {reach.sent} of the {reach.meant}{" "}
          drawings meant for them: this map has more than the table carries.
          Erase some, or redraw many small strokes as fewer shapes, so they see
          the rest.
        </p>
      )}
    </div>
  );
}

/**
 * Who is given a drawing the moment it is finished: `shared`, players who
 * can open the map; `board`, players in a shared encounter fought on it;
 * `screen`, only a screen showing such an encounter's battle map; null, no
 * one yet.
 */
export type DrawingAudience = "shared" | "board" | "screen" | null;

const LIVE: Record<Exclude<DrawingAudience, null>, [string, string]> = {
  shared: [
    "Live to players",
    "This map is shared: players see each shape as soon as you finish it. Tick GM only to keep what you draw next to yourself.",
  ],
  board: [
    "Live on the battle board",
    "A shared encounter is fought on this map: its players see each shape as soon as you finish it. Tick GM only to keep what you draw next to yourself.",
  ],
  screen: [
    "Shows on a screen",
    "An encounter is fought on this map: a screen showing its battle map gets each shape as soon as you finish it. Tick GM only to keep what you draw next to yourself.",
  ],
};

/** Says, before the GM draws, who will see the next shape. */
function WhoSees({
  hidden,
  audience,
}: {
  hidden: boolean;
  audience: DrawingAudience;
}) {
  const pill =
    "flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium";
  if (hidden)
    return (
      <span
        role="status"
        className={`${pill} border-ink-600 text-ink-300`}
        title="What you draw now stays with you. This choice is remembered for this map until you untick GM only."
      >
        <EyeOff size={12} /> Drawing for your eyes only
      </span>
    );
  if (!audience)
    return (
      <span
        role="status"
        className="text-[11px] text-ink-500"
        title="Drawings are part of the map's picture: players see them once the map, or an encounter fought on it, is shared."
      >
        Not shown to players yet
      </span>
    );
  const [label, detail] = LIVE[audience];
  return (
    <span
      role="status"
      className={`${pill} border-amber-400/60 bg-amber-400/10 text-amber-200`}
      title={detail}
    >
      <Radio size={12} /> {label}
    </span>
  );
}

export interface BlankMapChoice {
  width: number;
  height: number;
  paper: string;
  grid: MapGrid;
}

/**
 * Size and paper for a map drawn from scratch: so many squares each way. The
 * map gets a plain picture of that size and a grid to match.
 */
export function BlankMapForm({
  busy,
  onCreate,
  onCancel,
}: {
  busy: boolean;
  onCreate: (choice: BlankMapChoice) => void;
  onCancel: () => void;
}) {
  // Text, so a field can be empty while it is being retyped.
  const [text, setText] = useState({ columns: "30", rows: "20", cell: "70" });
  const [paper, setPaper] = useState(PAPER_COLORS[0]!.color);
  const cell = Number(text.cell);
  const size = blankMap(Number(text.columns), Number(text.rows), cell);
  const field =
    "mt-1 block w-20 rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm outline-none focus:border-ember-500";
  const number = (key: keyof typeof text, label: string, focus = false) => (
    <label className="text-[11px] text-ink-400">
      {label}
      <input
        autoFocus={focus}
        type="number"
        min={1}
        step={1}
        value={text[key]}
        onChange={(e) => setText({ ...text, [key]: e.target.value })}
        className={field}
      />
    </label>
  );

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if ("error" in size || busy) return;
        onCreate({
          ...size,
          paper,
          grid: {
            size: cell,
            offsetX: 0,
            offsetY: 0,
            color: gridColorOn(paper),
          },
        });
      }}
      className="flex flex-wrap items-end gap-3 border-b border-ink-800 px-3 py-2"
    >
      {number("columns", "Squares across", true)}
      {number("rows", "Squares down")}
      {number("cell", "Square size (px)")}
      <div className="text-[11px] text-ink-400">
        Paper
        <div className="mt-1.5 flex gap-1 pb-1">
          {PAPER_COLORS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPaper(p.color)}
              title={p.label}
              aria-label={`${p.label} paper`}
              aria-pressed={p.color === paper}
              className={`h-5 w-5 rounded-full border-2 ${
                p.color === paper ? "border-ember-400" : "border-ink-600"
              }`}
              style={{ background: p.color }}
            />
          ))}
        </div>
      </div>
      <span className="pb-1.5 text-[11px] text-ink-500">
        {"error" in size ? (
          <span className="text-red-300">{size.error}</span>
        ) : (
          `${size.width} × ${size.height} px, saved in this campaign's maps folder`
        )}
      </span>
      <span className="flex-1" />
      <Button size="sm" type="submit" disabled={"error" in size || busy}>
        {busy ? "Creating…" : "Create blank map"}
      </Button>
      <Button size="sm" variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
    </form>
  );
}
