import type { VisualCue } from "../../src/lib/types";
import type catalogue from "../visual-presets.json";

type Families = typeof catalogue.families;
type Weather = Families["weather"];
type WeatherEffect = {
  [Kind in keyof Weather]: {
    kind: Kind;
    strength?: number;
  } & (Weather[Kind] extends { flash: boolean }
    ? { flash?: boolean }
    : { flash?: never });
}[keyof Weather];

/** Only the active public projection is sent to a display. */
export type PublicVisualEffect = Pick<VisualCue, "color" | "durationMs"> &
  (
    | {
        kind: keyof Families["card"];
        data: string;
        placement: "left" | "middle" | "right";
      }
    | {
        kind: keyof Families["focus"];
        center: [number, number];
        radius: number;
      }
    | WeatherEffect
    | {
        kind: keyof Families["title"];
        text: string;
        placement: "top" | "middle" | "bottom";
      }
    | { kind: keyof Families["edge"]; icon: "bell" | "alert" | "star" }
  );

/** The caller owns the fitted, positioned canvas and the preview lifetime. */
export function renderVisualCue(
  container: HTMLElement,
  cue: VisualCue | PublicVisualEffect,
  reducedMotion?: boolean,
): (() => void) & { setStrength?(strength: number): void };
