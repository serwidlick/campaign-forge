import { CalendarArrowUp, ListChecks } from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "@/components/Button";
import { pendingCount } from "@/features/factions/clock-model";
import { useWorldReview } from "@/features/factions/use-world-review";

import { MoveDateDialog } from "./MoveDateDialog";

/** Under today's date on the timeline: move it, and review what that did. */
export function WorldDateBar({
  reviewing,
  onReview,
  onMoveDate,
}: {
  reviewing: boolean;
  onReview: (open: boolean) => void;
  /** Calendar settings holds a draft of the same date, so it closes first. */
  onMoveDate: () => void;
}) {
  const report = useWorldReview();
  const [moving, setMoving] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  if (!report) return null;
  const waiting = pendingCount(report);
  // Also the way to clocks ticked by hand, with nothing due.
  const other =
    report.byHand.length + report.missing.length + report.unreadable > 0;
  return (
    <div className="flex flex-wrap items-center gap-1 border-b border-ink-800 px-3 py-1.5">
      <Button
        ref={button}
        size="sm"
        variant="ghost"
        onClick={() => {
          onMoveDate();
          setMoving(true);
        }}
      >
        <CalendarArrowUp size={14} /> Move date
      </Button>
      {(waiting > 0 || other || reviewing) && (
        <Button
          size="sm"
          variant={waiting > 0 && !reviewing ? "primary" : "ghost"}
          aria-pressed={reviewing}
          onClick={() => onReview(!reviewing)}
        >
          <ListChecks size={14} />
          {waiting === 0
            ? "World review"
            : waiting === 1
              ? "Review 1 change"
              : `Review ${waiting} changes`}
        </Button>
      )}
      {moving && (
        <MoveDateDialog
          onClose={() => {
            setMoving(false);
            button.current?.focus();
          }}
          onMoved={(due) => {
            setMoving(false);
            if (due) onReview(true);
            else button.current?.focus();
          }}
        />
      )}
    </div>
  );
}
