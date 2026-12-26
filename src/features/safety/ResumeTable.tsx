import { Button } from "@/components/Button";
import { safetyWords } from "@/lib/table-safety.js";
import { useTableStore } from "@/stores/table-store";

import { useResume } from "./use-resume";

/**
 * The pause and its Resume, for a window that stays open in front of the
 * app. The folded notice (`PauseNotice`) lies behind it, out of reach.
 */
export function ResumeTable() {
  const pause = useTableStore((s) => s.hostSafety?.pause ?? null);
  return pause ? <Paused key={pause.id} id={pause.id} /> : null;
}

function Paused({ id }: { id: string }) {
  const { error, resume } = useResume(id);
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 text-xs">
      <strong className="text-ember-300">{safetyWords.PAUSED_TITLE}</strong>
      {error && <span className="text-red-300">{error}</span>}
      <Button size="sm" onClick={resume}>
        Resume table
      </Button>
    </div>
  );
}
