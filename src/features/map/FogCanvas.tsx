import { Minus, Plus, Scan } from "lucide-react";
import {
  memo,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { Button } from "@/components/Button";
import {
  bounded,
  clamp,
  outline,
  type Operation,
  type Tool,
} from "./fog-drawing";
import type { FogEdit, Pixel, Region } from "./fog-model";

interface Props {
  edit: FogEdit;
  regions: Region[];
  tool: Tool;
  operation: Operation;
  radius: number;
  adjust: (radius: number) => void;
  stroke: Pixel[];
  sketch: (points: Pixel[]) => void;
  finish: (points: Pixel[]) => void;
  disabled: boolean;
}

type Gesture = { id: number; start: Pixel; pan: Pixel | null; points: Pixel[] };
const Artwork = memo(function Artwork({ edit }: { edit: FogEdit }) {
  return (
    <image
      href={`data:${edit.mime};base64,${edit.data}`}
      width={edit.width}
      height={edit.height}
    />
  );
});

export function FogCanvas({
  edit,
  regions,
  tool,
  operation,
  radius,
  adjust,
  stroke,
  sketch,
  finish,
  disabled,
}: Props) {
  const mask = useId();
  const { width, height } = edit;
  const centre: Pixel = [width / 2, height / 2];
  const [zoom, setZoom] = useState(1);
  const [middle, setMiddle] = useState<Pixel>(centre);
  const [cursor, setCursor] = useState<Pixel>(centre);
  const gesture = useRef<Gesture | null>(null);
  const paths = useMemo(() => regions.map(outline), [regions]);
  const side = Math.min(width, height) / zoom;
  const tone = operation === "reveal" ? "#f8b260" : "#74bdf6";
  const view = [
    middle[0] - width / zoom / 2,
    middle[1] - height / zoom / 2,
    width / zoom,
    height / zoom,
  ];
  function pan([x, y]: Pixel, z = zoom): Pixel {
    return [
      clamp(x, width / 2 / z, width - width / 2 / z),
      clamp(y, height / 2 / z, height - height / 2 / z),
    ];
  }
  function scale(factor: number) {
    const next = clamp(zoom * factor, 1, 16);
    setZoom(next);
    setMiddle(pan(middle, next));
  }
  function local(event: PointerEvent<SVGSVGElement>): Pixel {
    const matrix = event.currentTarget.getScreenCTM();
    if (!matrix) return centre;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(
      matrix.inverse(),
    );
    return [point.x, point.y];
  }
  function begin(event: PointerEvent<SVGSVGElement>) {
    if (disabled || gesture.current || event.button !== 0) return;
    const [x, y] = local(event);
    if (tool !== "pan" && (x < 0 || y < 0 || x > width || y > height)) return;
    const point = bounded([x, y], width, height);
    event.currentTarget.focus({ preventScroll: true });
    setCursor(point);
    if (tool === "polygon") {
      if (stroke.length < 1024) sketch([...stroke, point]);
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = {
      id: event.pointerId,
      start: [event.clientX, event.clientY],
      pan: tool === "pan" ? middle : null,
      points: [point],
    };
    if (tool === "brush") sketch([point]);
  }
  function move(event: PointerEvent<SVGSVGElement>) {
    if (disabled) return;
    const point = bounded(local(event), width, height);
    const drag = gesture.current;
    if (drag?.id === event.pointerId) {
      if (drag.pan) {
        const pixels = event.currentTarget.getScreenCTM()?.a || 1;
        setMiddle(
          pan([
            drag.pan[0] + (drag.start[0] - event.clientX) / pixels,
            drag.pan[1] + (drag.start[1] - event.clientY) / pixels,
          ]),
        );
        return;
      }
      const last = drag.points.at(-1)!;
      if (
        Math.hypot(last[0] - point[0], last[1] - point[1]) >=
          Math.max(0.25, radius / 4) &&
        drag.points.length < 1023
      ) {
        drag.points.push(point);
        sketch([...drag.points]);
      }
    }
    setCursor(point);
  }
  function end(event: PointerEvent<SVGSVGElement>) {
    const drag = gesture.current;
    if (drag?.id !== event.pointerId) return;
    gesture.current = null;
    if (!drag.pan && !disabled) {
      const point = bounded(local(event), width, height);
      finish([...drag.points, point]);
    }
  }
  function cancel() {
    if (!gesture.current) return;
    gesture.current = null;
    sketch([]);
  }
  function keys(event: KeyboardEvent) {
    if (disabled) return;
    const step = event.shiftKey ? 1 : Math.max(1, side / 40);
    const [x, y] = cursor;
    let point: Pixel | undefined;
    switch (event.key) {
      case "ArrowUp":
        point = [x, y - step];
        break;
      case "ArrowDown":
        point = [x, y + step];
        break;
      case "ArrowLeft":
        point = [x - step, y];
        break;
      case "ArrowRight":
        point = [x + step, y];
        break;
      case "]":
        adjust(radius * 1.25);
        break;
      case "[":
        adjust(radius / 1.25);
        break;
      case "+":
      case "=":
        scale(1.5);
        break;
      case "-":
        scale(1 / 1.5);
        break;
      case "Backspace":
        sketch(stroke.slice(0, -1));
        break;
      case "Escape":
        if (!stroke.length && !gesture.current) return;
        cancel();
        sketch([]);
        break;
      case "Enter":
        if (tool === "polygon") {
          if (stroke.length >= 3) finish(stroke);
        } else if (tool === "brush") finish([cursor]);
        break;
      case " ":
        if (tool === "polygon") sketch([...stroke, cursor]);
        else if (tool === "brush") finish([cursor]);
        break;
      default:
        return;
    }
    if (point) {
      const next = bounded(point, width, height);
      setCursor(next);
      setMiddle(pan(next));
    }
    event.stopPropagation();
    event.preventDefault();
  }
  return (
    <div className="relative h-full overflow-hidden rounded-lg bg-black/50">
      <svg
        aria-label="Draw fog on the map"
        aria-describedby="fog-instructions"
        tabIndex={0}
        onPointerDown={begin}
        onPointerMove={move}
        onPointerUp={end}
        onLostPointerCapture={cancel}
        onPointerCancel={cancel}
        onKeyDown={keys}
        viewBox={view.join(" ")}
        onWheel={(e) => {
          if (!gesture.current) scale(e.deltaY < 0 ? 1.15 : 1 / 1.15);
        }}
        className={`h-full w-full touch-none select-none outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ember-400 ${tool === "pan" ? "cursor-grab active:cursor-grabbing" : "cursor-crosshair"}`}
      >
        <defs>
          <mask
            id={mask}
            maskUnits="userSpaceOnUse"
            x={0}
            y={0}
            width={width}
            height={height}
          >
            <rect width={width} height={height} fill="white" />
            {paths.map((d, i) => (
              <path key={i} d={d} fillRule="evenodd" fill="black" />
            ))}
          </mask>
        </defs>
        <Artwork edit={edit} />
        <rect
          width={width}
          height={height}
          fill="#0c1018"
          opacity={0.74}
          mask={`url(#${mask})`}
        />
        {paths.map((d, i) => (
          <path
            key={i}
            d={d}
            fill="none"
            stroke="#efbc7d"
            vectorEffect="non-scaling-stroke"
            strokeWidth={1.25}
          />
        ))}
        {stroke.length > 0 && tool === "brush" && (
          <polyline
            points={stroke.join(" ")}
            fill="none"
            stroke={tone}
            strokeOpacity=".45"
            strokeWidth={radius * 2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
        {tool === "polygon" && stroke.length > 0 && (
          <>
            <polyline
              points={[...stroke, cursor].join(" ")}
              fill={tone}
              fillOpacity=".22"
              stroke={tone}
              vectorEffect="non-scaling-stroke"
              strokeWidth={2}
            />
            {stroke.map(([x, y], i) => (
              <circle key={i} cx={x} cy={y} r={side / 135} fill={tone} />
            ))}
          </>
        )}
        {tool !== "pan" && (
          <circle
            cx={cursor[0]}
            cy={cursor[1]}
            r={tool === "brush" ? radius : side / 110}
            fill={tone}
            fillOpacity=".22"
            stroke={tone}
            vectorEffect="non-scaling-stroke"
            strokeWidth={2}
          />
        )}
      </svg>
      <div className="absolute right-2 bottom-2 flex items-center rounded-lg border border-ink-700 bg-ink-950/90 p-1">
        <Button
          variant="ghost"
          size="sm"
          aria-label="Zoom out"
          disabled={zoom <= 1}
          onClick={() => scale(1 / 1.5)}
        >
          <Minus size={16} />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label="Fit map"
          onClick={() => {
            setZoom(1);
            setMiddle(centre);
          }}
        >
          <Scan size={15} />
          {Math.round(zoom * 100)}%
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label="Zoom in"
          disabled={zoom >= 16}
          onClick={() => scale(1.5)}
        >
          <Plus size={16} />
        </Button>
      </div>
    </div>
  );
}
