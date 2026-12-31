import { RotateCcw, X } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/Button";
import { errorMessage, rolls } from "@/lib/tauri";
import type { RollAction, RollRequest } from "@/lib/types";
import { useTableStore } from "@/stores/table-store";

import { isWaiting, targetNote } from "./roll-model";

const SEES = {
  player: "each player sees their own",
  everyone: "everyone sees the results",
  hidden: "hidden from the players",
};

/** Every open request with what came back, newest first. */
export function RollRequests() {
  const requests = useTableStore((s) => s.hostRolls) ?? [];
  const [error, setError] = useState<string | null>(null);

  function act(action: RollAction) {
    setError(null);
    rolls.act(action).catch((err) => setError(errorMessage(err)));
  }

  return (
    <>
      {error && (
        <p role="alert" className="mb-2 text-xs text-red-300">
          {error}
        </p>
      )}
      <ul className="space-y-2" aria-label="Open roll requests">
        {[...requests].reverse().map((request) => (
          <RequestCard key={request.id} request={request} act={act} />
        ))}
      </ul>
    </>
  );
}

function RequestCard({
  request,
  act,
}: {
  request: RollRequest;
  act: (action: RollAction) => void;
}) {
  const { needed } = request;
  const waiting = request.targets.filter(isWaiting).length;
  return (
    <li className="rounded-md border border-ink-800 bg-ink-900 px-3 py-2 text-sm">
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 break-words">
          <strong className="font-semibold text-ink-100">
            {request.label}
          </strong>{" "}
          <span className="text-xs text-ink-400">
            {request.dice}, {SEES[request.sees]}
            {needed !== null && `, needs ${needed}`}
            {waiting > 0 && `, waiting for ${waiting}`}
          </span>
        </p>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => act({ do: "close", request: request.id })}
          aria-label={`Close the request for ${request.label}`}
        >
          <X size={13} /> Close
        </Button>
      </div>
      <ul className="mt-1 divide-y divide-ink-800">
        {request.targets.map((target) => (
          <li
            key={target.id}
            className="flex flex-wrap items-center gap-x-2 py-1"
          >
            <span className="min-w-0 break-words text-ink-200">
              {target.name}
            </span>
            {target.result && (
              <strong className="font-mono text-base text-ink-100">
                {target.result.total}
              </strong>
            )}
            {target.result && needed !== null && (
              <span
                className={`text-xs ${target.result.total >= needed ? "text-emerald-300" : "text-red-300"}`}
              >
                {target.result.total >= needed ? "reached" : "missed"}
              </span>
            )}
            <span className="text-xs text-ink-400">{targetNote(target)}</span>
            <span className="flex-1" />
            {(target.result || target.gone) && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  act({ do: "again", request: request.id, target: target.id })
                }
                aria-label={`Ask ${target.name} again`}
              >
                <RotateCcw size={13} /> Ask again
              </Button>
            )}
          </li>
        ))}
      </ul>
    </li>
  );
}
