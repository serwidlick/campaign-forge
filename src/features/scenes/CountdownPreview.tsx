import {
  countdownStyle,
  countdownText,
} from "../../../src-tauri/web/screen-display.js";
import type { SceneItem } from "./model";

export function CountdownPreview({ item }: { item: SceneItem }) {
  return (
    <span
      className="pointer-events-none absolute inset-0"
      style={{ containerType: "size" }}
    >
      <span
        className="absolute inset-0"
        style={{
          ...countdownStyle(item.style ?? undefined),
          fontSize: "min(25cqw,72cqh)",
        }}
      >
        {countdownText((item.durationSeconds ?? 60) * 1000)}
      </span>
    </span>
  );
}
