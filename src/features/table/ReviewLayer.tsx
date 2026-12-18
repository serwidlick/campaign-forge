import { useEffect, useState } from "react";
import type { SceneItem } from "@/features/scenes/model";
import { PlayerDisplay } from "./PlayerDisplay";
import { countdownPreview } from "@/features/scenes/presentation/countdown-preview";
import { visibleVideos } from "@/features/scenes/model";
import { SceneDialog } from "@/features/scenes/SceneDialog";
import { choice, field } from "@/features/scenes/scene-style";
import { readWorldDate } from "@/features/timeline/calendar-model";
import { useCampaignStore } from "@/stores/campaign-store";
import { errorMessage } from "@/lib/tauri";
import type { SceneChange } from "./scene-change";
import { screenNames } from "./now-playing-screens";
import type { RunningScene } from "./use-running-scene";

type Change = Exclude<SceneChange, { kind: "dice" | "progress" }>;
type Review = Awaited<ReturnType<RunningScene["map"]["review"]>>;

// Freeze the proposed change with its source item and proof. The host checks
// it a second time when Apply is pressed, including any changed source files.
export function ReviewLayer({
  initial,
  discardsRoll,
  items,
  run,
  label,
  close,
}: {
  initial: Change;
  discardsRoll: boolean;
  items: SceneItem[];
  run: RunningScene;
  label: (i: SceneItem) => string;
  close: () => void;
}) {
  const [change, setChange] = useState(initial);
  const [review, setReview] = useState<Review>();
  const [loaded, setLoaded] = useState<Review>();
  const [armed, setArmed] = useState<Review>();
  useEffect(() => {
    if (!loaded) return;
    const timeout = window.setTimeout(() => setArmed(loaded), 450);
    return () => window.clearTimeout(timeout);
  }, [loaded]);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState("");
  const events = useCampaignStore((s) => s.elements).filter(
    (e) => e.type === "event" && !("fog" in e) && readWorldDate(e.when),
  );
  const item = items.find((i) => i.id === change.id)!;
  const current = run.map.confirmed;
  const valid =
    current &&
    JSON.stringify(current.items) === JSON.stringify(items) &&
    run.editable;
  const title =
    change.kind === "date"
      ? "Calendar display"
      : change.kind === "caption"
        ? "Edit caption"
        : change.kind === "replace"
          ? "Replace layer"
          : change.kind === "hide"
            ? "Hide layer"
            : "Reveal layer";
  const hidden = items.filter((i) => i.hidden && !i.locked);
  const pauseClock = items.some(
    (i) => i.id === item.id && !i.hidden && i.kind === "countdown",
  );
  async function preview() {
    setLoading(true);
    setProblem("");
    try {
      setReview(await run.map.review(change));
    } catch (err) {
      setProblem(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }
  const pending = !!run.map.queued;
  const latest = review?.grant.confirmed;
  const expired = !!review && latest !== current;
  return (
    <SceneDialog title={title} close={close} width="w-[min(94vw,40rem)]">
      <div>
        <p className="font-medium text-ink-100 break-words">{label(item)}</p>
        <p className="text-xs text-ink-300">
          {screenNames(run.targets)} · Private preview
        </p>
      </div>
      {!review && change.kind === "caption" && (
        <label className="block space-y-1">
          <span>Caption</span>
          <textarea
            aria-label="Caption"
            className={field}
            rows={5}
            data-scene-focus
            disabled={loading}
            value={change.text}
            onChange={(e) => setChange({ ...change, text: e.target.value })}
          />
        </label>
      )}
      {!review && change.kind === "replace" && (
        <label className="block space-y-1">
          Replace with
          <select
            className={field}
            data-scene-focus
            disabled={loading}
            value={change.replacement}
            onChange={(e) =>
              setChange({ ...change, replacement: e.target.value })
            }
          >
            {hidden.map((i) => (
              <option value={i.id} key={i.id}>
                {label(i)}
              </option>
            ))}
          </select>
          <span className="block text-xs text-ink-300">
            The prepared layer appears in its own frame.
          </span>
        </label>
      )}
      {!review && change.kind === "date" && (
        <label className="block space-y-1">
          Calendar display
          <select
            className={field}
            data-scene-focus
            disabled={loading}
            value={change.sourceId ?? ""}
            onChange={(e) =>
              setChange({ ...change, sourceId: e.target.value || null })
            }
          >
            <option value="">Current world date</option>
            {events.map((e) => (
              <option value={e.id} key={e.id}>
                Days to {e.name}
              </option>
            ))}
          </select>
          <span className="block text-xs text-ink-300">
            The TV will show the chosen event's name and day count, even if its
            page is private.
          </span>
        </label>
      )}
      {review && (
        <>
          <div
            className="relative mx-auto overflow-hidden rounded-md bg-black"
            style={{
              aspectRatio: review.next.canvas.join("/"),
              maxHeight: "45dvh",
              maxWidth: "calc(45dvh * " + review.next.canvas.join("/") + ")",
            }}
          >
            <PlayerDisplay
              dimensions={[
                review.next.canvas[0] * 100,
                review.next.canvas[1] * 100,
              ]}
              title="Proposed picture"
              output={{
                state: "present",
                revision: 0,
                frame: "proposed",
                still: "data:image/png;base64," + review.preview.data,
                countdowns: countdownPreview(review.next.items),
              }}
              onStatus={(state) => {
                if (state === "ready") setLoaded(review);
                if (state === "unavailable")
                  setProblem(
                    "Could not load this preview. Go back and try again.",
                  );
              }}
            />
          </div>
          {visibleVideos(review.next).length > 0 && (
            <p className="text-xs text-ink-300">
              Video continues behind the reviewed layers on the TV.
            </p>
          )}
          {countdownPreview(review.next.items) && (
            <p className="text-xs text-ink-300">
              This preview shows clock positions at full duration. Clocks
              already on screen keep their time.
            </p>
          )}
        </>
      )}
      {discardsRoll && (
        <p className="text-amber-200">
          Hiding these dice discards their private roll.
        </p>
      )}
      {pauseClock && (
        <p className="text-amber-200">
          Hiding this clock resets it to its full duration.
        </p>
      )}
      <p className="text-xs text-ink-300">
        Applying this change ends temporary timers and marks. Effects anchored
        to a hidden layer may stop.
      </p>
      {(!valid || expired || problem || run.map.problem) && (
        <p role="alert" className="text-amber-200">
          {problem ||
            run.map.problem ||
            "The picture changed. Cancel and check the screens."}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className={choice} onClick={close}>
          {pending ? "Close" : "Cancel"}
        </button>
        {review ? (
          <div className="flex gap-2">
            <button
              type="button"
              className={choice}
              disabled={pending}
              onClick={() => setReview(undefined)}
            >
              Back
            </button>
            <button
              type="button"
              className={choice + " bg-ember-500/15 text-ember-300"}
              disabled={
                !valid || expired || pending || armed !== review || !!problem
              }
              onClick={() => run.map.submit(change, review, close)}
            >
              Apply
            </button>
          </div>
        ) : (
          <button
            type="button"
            className={choice + " border border-ink-700"}
            disabled={!valid || loading || run.map.unsettled}
            onClick={() => void preview()}
          >
            {loading ? "Checking…" : "Preview change"}
          </button>
        )}
      </div>
    </SceneDialog>
  );
}
export type LayerChange = Change;
