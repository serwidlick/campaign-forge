import { useEffect, useState } from "react";
import { X } from "lucide-react";
import type { ScreenSummary } from "@/lib/types";
import type { PlaybackSession } from "./use-playback";
import { toolButton } from "./NowPlayingParts";

// A switch is cancelled by program ID. One addressed seat identifies the
// pending program, but the command always cancels the entire group.
export function PendingSwitches({ playback }: { playback: PlaybackSession }) {
  const [cancelled, report] = useState<{
    audience: string;
    screens: Pick<ScreenSummary, "target" | "pairingRevision">[];
  }>();
  const switches = new Map<string, ScreenSummary[]>();
  for (const screen of playback.screens) {
    const pending = screen.pendingPlayback;
    if (pending)
      switches.set(pending.id, [...(switches.get(pending.id) ?? []), screen]);
  }
  useEffect(() => {
    if (!cancelled) return;
    const timer = window.setTimeout(() => report(undefined), 4000);
    return () => window.clearTimeout(timer);
  }, [cancelled]);
  if (!switches.size && !cancelled) return null;
  const screens = cancelled?.screens.map((before) =>
    playback.screens.find(
      (tv) =>
        tv.target === before.target &&
        tv.pairingRevision === before.pairingRevision,
    ),
  );
  const title = screens?.[0]?.title;
  const confirmed =
    title &&
    !playback.blocked &&
    screens?.every(
      (s) =>
        s?.display === "showing" &&
        !s.failed &&
        !s.pendingPlayback &&
        s.title === title,
    );
  return (
    <div className="flex max-h-[24dvh] shrink-0 flex-col gap-1 overflow-auto text-xs">
      {cancelled && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 text-ink-200"
        >
          <div className="min-w-0 break-words">
            <p>Switch cancelled · {cancelled.audience}</p>
            {confirmed && <p className="text-ink-300">On screen · {title}</p>}
          </div>
          <button
            type="button"
            className="grid size-7 shrink-0 place-items-center"
            aria-label="Dismiss switch status"
            onClick={() => report(undefined)}
          >
            <X size={14} />
          </button>
        </div>
      )}
      {[...switches].map(([id, group]) => {
        const first = group[0]!;
        const names = new Intl.ListFormat("en-GB").format(
          group.map((s) => String(s.target)),
        );
        const audience = (group.length > 1 ? "Screens " : "Screen ") + names;
        const scene = first.pendingPlayback!.name;
        return (
          <div
            key={id}
            className="flex flex-col gap-1 rounded-md border border-amber-400/30 bg-ink-950 p-2"
          >
            <div role="status">
              <p className="break-words font-medium text-amber-200">
                Loading · {scene}
              </p>
              <p className="text-ink-200">
                {group
                  .map(
                    (s) => "TV " + s.target + " " + s.pendingPlayback!.status,
                  )
                  .join(" · ")}
              </p>
            </div>
            <button
              type="button"
              className={
                toolButton +
                " h-auto! min-h-7 justify-center whitespace-normal!"
              }
              disabled={playback.blocked || playback.sending}
              onClick={async () => {
                report(undefined);
                if (await playback.send({ op: "cancel", id }, [first]))
                  report({
                    audience,
                    screens: group.map(({ target, pairingRevision }) => ({
                      target,
                      pairingRevision,
                    })),
                  });
              }}
            >
              Cancel switch on {audience}
            </button>
          </div>
        );
      })}
    </div>
  );
}
