import type { FrameStyle, SceneItem } from "./model";
import { field } from "./scene-style";

const base: FrameStyle = {
  border: "none",
  align: "center",
  placement: "middle",
};
const options = {
  border: ["none", "gold", "white"],
  align: ["left", "center", "right"],
  placement: ["top", "middle", "bottom"],
} as const;

export function FrameAppearance({
  item,
  change,
}: {
  item: SceneItem;
  change: (next: Partial<SceneItem>) => void;
}) {
  const style = item.style ?? base;
  const text = ["text", "handout", "initiative"].includes(item.kind);
  const control = (key: keyof FrameStyle, label: string) => (
    <label className="flex items-center justify-between gap-2">
      {label}
      <select
        className={field + " max-w-28 capitalize"}
        aria-label={label}
        value={style[key]}
        onChange={(e) => change({ style: { ...style, [key]: e.target.value } })}
      >
        {options[key].map((v) => (
          <option key={v} value={v}>
            {v}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <details className="space-y-2 rounded-md border border-ink-700 p-2">
      <summary className="cursor-pointer">Frame style</summary>
      {control("border", "Border")}
      {text && (
        <>
          {control("align", "Text alignment")}
          {control("placement", "Text placement")}
        </>
      )}
      {item.style && (
        <button
          type="button"
          onClick={() => change({ style: null })}
          className="text-ember-300"
        >
          Reset style
        </button>
      )}
      <p className="text-ink-400">Save as a template to reuse this style.</p>
    </details>
  );
}

export function FrameBorder({
  style,
  width,
  height,
}: {
  style: SceneItem["style"];
  width: number;
  height: number;
}) {
  if (!style || style.border === "none") return null;
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute inset-0 size-full"
      viewBox={"0 0 " + width + " " + height}
      preserveAspectRatio="none"
    >
      <rect
        width={width}
        height={height}
        strokeWidth={10}
        stroke={style.border === "gold" ? "#e8b75d" : "#f9f9f9"}
        fill="none"
      />
    </svg>
  );
}
