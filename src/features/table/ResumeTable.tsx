import { useEffect, useState } from "react";

import { Button } from "@/components/Button";
import { useCampaignStore } from "@/stores/campaign-store";
import { useTableStore } from "@/stores/table-store";

/** "20:41" today, with the day in front otherwise. */
function closedAt(at: string, now = new Date(), locale?: string) {
  const then = new Date(at);
  const today = then.toDateString() === now.toDateString();
  return then.toLocaleString(locale, {
    ...(today ? {} : { weekday: "short", day: "numeric", month: "short" }),
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Offers the table this campaign was hosting when the app or the computer
 * went down. Nothing is hosted until the GM says so.
 */
export function ResumeTable({ onResumed }: { onResumed: () => void }) {
  const campaign = useCampaignStore((s) => s.campaign?.id);
  const gone = useTableStore((s) => s.gone);
  const hosting = useTableStore((s) => s.hosting !== null);
  const away = useTableStore((s) => s.session !== null);
  const starting = useTableStore((s) => s.hostBusy);
  const findGoneTable = useTableStore((s) => s.findGoneTable);
  const resumeHosting = useTableStore((s) => s.resumeHosting);
  const forgetGoneTable = useTableStore((s) => s.forgetGoneTable);
  const error = useTableStore((s) => s.error);
  const [tried, setTried] = useState(false);

  useEffect(() => {
    void findGoneTable();
  }, [campaign, findGoneTable]);

  if (!gone || hosting || away) return null;
  return (
    <section
      aria-label="Resume your table"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-ember-500/40 bg-ember-500/10 px-4 py-3 text-sm text-ink-200"
    >
      <div className="min-w-64 flex-1 space-y-1">
        <p className="font-medium text-ember-200">
          Your table closed unexpectedly at {closedAt(gone.lastSeen)}
        </p>
        <p className="text-xs text-ink-300">
          {gone.playersReturn === false
            ? "Resuming keeps the join code."
            : "Resuming keeps the join code, and seated players come back by themselves."}{" "}
          Table chat, minigames, roll requests, unsent messages, what you were
          showing and any pause do not come back.
        </p>
        {gone.playersReturn === false && (
          <p className="text-xs text-ink-200">
            Players have to join again by hand, because their devices won’t
            recognise this table: Campaign Forge can’t find the key it had, or
            can’t use this computer’s credential store. Guests need the join
            code.
          </p>
        )}
        <p className="text-xs text-ink-200">
          If the game was paused, check with the table before going on.
        </p>
        {tried && error && (
          <p role="alert" className="text-xs text-red-300">
            {error}
          </p>
        )}
      </div>
      <div className="flex gap-2">
        <Button
          variant="primary"
          size="sm"
          disabled={starting}
          onClick={() => {
            setTried(true);
            void resumeHosting().then((up) => up && onResumed());
          }}
        >
          Resume table
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={starting}
          onClick={() => {
            setTried(true);
            void forgetGoneTable();
          }}
        >
          Don’t resume
        </Button>
      </div>
    </section>
  );
}
