import type { FrameStyle, SceneItem } from "./model";
import { useContext } from "react";
import { SceneChecks } from "./scene-checks";
import { InspectorSection } from "./InspectorSection";
import { field, choice } from "./scene-style";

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
  const checks = useContext(SceneChecks);
  const resolved = checks.layouts.find(
    (layout) => layout.itemId === item.id,
  )?.align;
  const automatic = item.kind === "text" || item.kind === "handout";
  const style: FrameStyle = item.style ?? {
    ...base,
    align: item.kind === "initiative" ? "left" : (resolved ?? "center"),
  };
  const text = ["text", "handout", "initiative"].includes(item.kind);
  const control = (key: keyof FrameStyle, label: string) => (
    <label className="flex items-center justify-between gap-2">
      {label}
      <select
        className={field + " max-w-28 capitalize"}
        aria-label={label}
        value={
          key === "align" && !item.style && automatic ? "auto" : style[key]
        }
        disabled={key !== "align" && automatic && !item.style && !resolved}
        onChange={(e) => change({ style: { ...style, [key]: e.target.value } })}
      >
        {key === "align" && !item.style && automatic && (
          <option value="auto" disabled>
            {resolved
              ? "Auto · " + (resolved === "center" ? "Centre" : "Left")
              : "Auto"}
          </option>
        )}
        {options[key].map((v) => (
          <option key={v} value={v}>
            {v}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <InspectorSection
      label="Frame style"
      value={
        style.border === "none"
          ? "No border"
          : style.border === "gold"
            ? "Gold"
            : "White"
      }
    >
      {control("border", "Border")}
      {text && (
        <>
          {control("align", "Text alignment")}
          {control("placement", "Text placement")}
        </>
      )}
      <button
        type="button"
        onClick={() => change({ style: null })}
        disabled={!item.style}
        className="text-ember-300 disabled:text-ink-500"
      >
        Reset style
      </button>
      {automatic && !item.style && !resolved && (
        <p className="text-ink-400">
          {item.hidden
            ? "Choose a text alignment to style this hidden frame."
            : "Check text fit or choose an alignment before styling this frame."}
        </p>
      )}
      <p className="text-ink-400">Save as a template to reuse this style.</p>
    </InspectorSection>
  );
}

export function LayerBackground({
  transparent: value,
  onChange,
}: {
  transparent: boolean;
  onChange: (transparent: boolean) => void;
}) {
  return (
    <InspectorSection
      label="Background"
      value={value ? "Transparent" : "Solid"}
    >
      <div className="flex gap-1.5">
        {[false, true].map((transparent) => {
          const label = transparent ? "Transparent" : "Solid";
          return (
            <button
              key={label}
              type="button"
              className={choice + " flex-1"}
              aria-pressed={value === transparent}
              onClick={() => {
                if (value !== transparent) onChange(transparent);
              }}
            >
              <span
                aria-hidden
                className={
                  "size-3 shrink-0 rounded-xs ring-1 ring-ink-500 " +
                  (transparent
                    ? "bg-[repeating-conic-gradient(#a1a1aa_0_25%,#52525b_0_50%)] bg-size-[6px_6px]"
                    : "bg-[#101218]")
                }
              />
              {label}
            </button>
          );
        })}
      </div>
    </InspectorSection>
  );
}

export function ImageFit({
  value,
  onChange,
}: {
  value: SceneItem["fit"];
  onChange: (fit: SceneItem["fit"]) => void;
}) {
  return (
    <InspectorSection
      label="Image fit"
      value={value === "contain" ? "Fit" : "Fill · crop"}
    >
      <div className="flex gap-1.5">
        <button
          type="button"
          className={choice + " flex-1"}
          aria-pressed={value === "contain"}
          onClick={() => onChange("contain")}
        >
          Fit
        </button>
        <button
          type="button"
          className={choice + " flex-1"}
          aria-pressed={value === "cover"}
          onClick={() => onChange("cover")}
        >
          Fill · crop
        </button>
      </div>
    </InspectorSection>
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
