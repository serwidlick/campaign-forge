import type { VisualCue } from "../../src/lib/types";

/** Only the active public projection is sent to a display. */
export type PublicVisualEffect = Pick<VisualCue, "color" | "durationMs"> &
  (
    | {
        kind: "image" | "portrait";
        data: string;
        placement: "left" | "middle" | "right";
      }
    | { kind: "focus"; center: [number, number]; radius: number }
    | { kind: "rain" | "mist"; strength?: number }
    | { kind: "thunder"; strength?: number; flash?: boolean }
    | { kind: "title"; text: string; placement: "top" | "middle" | "bottom" }
    | { kind: "edge"; icon: "bell" | "alert" | "star" }
  );

/** The caller owns the fitted, positioned canvas and the preview lifetime. */
export function renderVisualCue(
  container: HTMLElement,
  cue: VisualCue | PublicVisualEffect,
  reducedMotion?: boolean,
): (() => void) & { setStrength?(strength: number): void };
