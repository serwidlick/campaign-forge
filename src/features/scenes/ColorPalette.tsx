import { Check } from "lucide-react";
import { defaultToolColor } from "@/features/table/live-pointer";
import { Button } from "@/components/Button";
import { field } from "./scene-style";

const colors = {
  Amber: defaultToolColor,
  Red: "#ff6467",
  Pink: "#ff80bd",
  Violet: "#c084fc",
  Blue: "#60a5fa",
  Cyan: "#22d3ee",
  Green: "#4ade80",
  Yellow: "#fde047",
  White: "#ffffff",
  Charcoal: "#24262c",
};

export function ColorPalette({
  color,
  choose,
  label,
}: {
  color: string;
  choose: (source: HTMLElement, value: string) => void;
  label: string;
}) {
  return (
    <form
      key={color}
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        const hex = String(new FormData(event.currentTarget).get("hex"));
        choose(event.currentTarget, "#" + hex.replace(/^#/, ""));
      }}
    >
      <div className="grid grid-cols-5 gap-x-1 gap-y-2">
        {Object.entries(colors).map(([name, value]) => (
          <button
            key={name}
            type="button"
            aria-label={name}
            title={name}
            aria-pressed={color.toLowerCase() === value}
            className="mx-auto flex size-8 items-center justify-center rounded-full border border-white/30 aria-pressed:ring-2 aria-pressed:ring-ink-100 aria-pressed:ring-offset-2 aria-pressed:ring-offset-ink-900"
            style={{ backgroundColor: value }}
            onClick={(event) => choose(event.currentTarget, value)}
          >
            {color.toLowerCase() === value && (
              <Check
                size={16}
                strokeWidth={3}
                color={name === "Charcoal" ? "white" : "#111"}
              />
            )}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-1 text-xs text-ink-300">
        Hex
        <input
          className={field + " font-mono"}
          aria-label={label}
          name="hex"
          type="text"
          defaultValue={color.slice(1)}
          required
          pattern="#?[a-fA-F0-9]{6}"
          maxLength={7}
          title="Use six hex digits, such as FF8040"
        />
        <Button size="sm" type="submit">
          Apply
        </Button>
      </div>
    </form>
  );
}
