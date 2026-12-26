import { Button } from "@/components/Button";
import { formatIsoDate } from "@/features/journal/journal-model";
import { useCaptureStore, useWaitingCaptures } from "@/stores/capture-store";

/** Lines not sorted yet, on the prep page. */
export function WaitingCaptures() {
  const list = useCaptureStore((s) => s.list);
  const error = useCaptureStore((s) => s.listError);
  const refresh = useCaptureStore((s) => s.refresh);
  const lines = useWaitingCaptures();
  return (
    <>
      {error && (
        <div role="alert" className="flex flex-wrap gap-2 text-sm text-red-300">
          <span className="min-w-0 break-words">
            Couldn’t read the captured lines. {error}
          </span>
          <Button size="sm" variant="ghost" onClick={() => void refresh()}>
            Try again
          </Button>
        </div>
      )}
      {lines.length > 0 ? (
        <ul className="space-y-1.5">
          {lines.map((line) => (
            <li
              key={`${line.date}/${line.id}`}
              className="flex items-baseline gap-3 text-sm"
            >
              <span className="shrink-0 text-xs text-ink-500">
                {formatIsoDate(line.date)} {line.time.slice(0, 5)}
              </span>
              <span className="min-w-0 break-words text-ink-100">
                {line.text}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        !error && (
          <p className="text-sm text-ink-500">
            {list
              ? "No captured line is waiting to be sorted. Press Ctrl+J during play to write one down."
              : "Loading…"}
          </p>
        )
      )}
    </>
  );
}
