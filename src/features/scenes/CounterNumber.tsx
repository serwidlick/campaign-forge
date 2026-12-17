import { useState } from "react";
import { flushSync } from "react-dom";
import { field } from "./scene-style";

// Publishing each digit could reset a running clock or temporarily clamp
// progress to 1 while the GM is typing a target of 12.
export function CounterNumber({
  label,
  value,
  maximum,
  commit,
  className,
}: {
  label: string;
  value: number;
  maximum: number;
  commit: (n: number) => void;
  className: string;
}) {
  const [draft, setDraft] = useState<string>();
  const next = Number(draft ?? value);
  const invalid = !Number.isInteger(next) || next < 1 || next > maximum;
  return (
    <input
      type="number"
      aria-label={label}
      className={field + " aria-invalid:border-amber-300! " + className}
      min={1}
      max={maximum}
      step={1}
      value={draft ?? value}
      aria-invalid={invalid}
      title={"Enter a whole number from 1 to " + maximum}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onKeyDownCapture={(event) => {
        if (
          (event.ctrlKey || event.metaKey) &&
          event.key.toLowerCase() === "s"
        ) {
          if (invalid) {
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.reportValidity();
          } else {
            // The bubbling workspace shortcut must see the confirmed scene.
            const input = event.currentTarget;
            flushSync(() => input.blur());
          }
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && draft !== undefined) {
          event.preventDefault();
          event.stopPropagation();
          setDraft(undefined);
        } else if (event.key === "Enter") {
          if (invalid) event.currentTarget.reportValidity();
          else event.currentTarget.blur();
        }
      }}
      onBlur={() => {
        if (!invalid && next !== value) commit(next);
        setDraft(undefined);
      }}
    />
  );
}
