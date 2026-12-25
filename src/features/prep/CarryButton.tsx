import { ArrowRight } from "lucide-react";
import { useEffect, useRef } from "react";

import { Button } from "@/components/Button";

/** Carries one beat over, or says that the next session has it. */
export function CarryButton({
  title,
  to,
  carried,
  busy,
  disabled,
  onCarry,
}: {
  title: string;
  /** The next session as the page names it, such as "#13". */
  to: string;
  carried: boolean;
  busy: boolean;
  disabled: boolean;
  onCarry: () => void;
}) {
  const pressed = useRef(false);
  const done = useRef<HTMLSpanElement>(null);
  // The button that had the keyboard's place is gone once the beat is there.
  useEffect(() => {
    if (!carried || !pressed.current) return;
    pressed.current = false;
    if (document.activeElement === document.body) done.current?.focus();
  }, [carried]);

  if (carried)
    return (
      <span
        ref={done}
        tabIndex={-1}
        className="shrink-0 py-1 text-xs text-ink-400"
      >
        Already in {to}
      </span>
    );
  return (
    <Button
      size="sm"
      variant="ghost"
      className="shrink-0"
      disabled={disabled}
      // Not `disabled` while saving: that would drop the keyboard's place.
      aria-disabled={busy || undefined}
      aria-label={`Carry over to ${to}: ${title || "Untitled beat"}`}
      onClick={() => {
        if (busy) return;
        pressed.current = true;
        onCarry();
      }}
    >
      <ArrowRight size={13} /> {busy ? "Carrying over…" : `Carry over to ${to}`}
    </Button>
  );
}
