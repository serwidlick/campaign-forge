import { CounterNumber } from "./CounterNumber";
import { countdownText } from "../../../src-tauri/web/screen-display.js";
import { InspectorSection } from "./InspectorSection";
import type { SceneItem } from "./model";
import { choice } from "./scene-style";

export function CountdownControls({
  item,
  change,
  endBurst,
}: {
  item: SceneItem;
  change: (patch: Partial<SceneItem>, merge?: boolean | string) => void;

  endBurst?: () => void;
}) {
  const seconds = item.durationSeconds ?? 60;

  return (
    <InspectorSection
      label="Countdown"
      value={countdownText(seconds * 1000)}
      initiallyOpen
    >
      <div className="flex flex-wrap gap-1">
        {[30, 60, 180, 300].map((durationSeconds) => (
          <button
            type="button"
            key={durationSeconds}
            className={choice}
            aria-pressed={durationSeconds === seconds}
            onClick={() => {
              endBurst?.();
              change({ durationSeconds });
            }}
          >
            {durationSeconds === 30 ? "30 sec" : durationSeconds / 60 + " min"}
          </button>
        ))}
      </div>
      <label className="flex items-center gap-2 text-xs text-ink-300">
        <span>Seconds</span>
        <CounterNumber
          label="Countdown seconds"
          value={seconds}
          maximum={3600}
          className="flex-1"
          commit={(durationSeconds) => {
            change({ durationSeconds });
            endBurst?.();
          }}
        />
        <span className="tabular-nums">{countdownText(seconds * 1000)}</span>
      </label>

      <p className="text-xs text-ink-400">
        Appears above scene art. Start, pause or reset in Now playing. Changing
        the duration or hiding this layer resets its clock.
      </p>
    </InspectorSection>
  );
}
