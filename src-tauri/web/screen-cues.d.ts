import type { VisualCue, EffectDrawing } from "../../src/lib/types";
import type catalogue from "../visual-presets.json";

type Families = typeof catalogue.families;
type Weather = Families["weather"];
type WeatherEffect = {
  [Kind in Exclude<keyof Weather, "atmosphere">]: {
    kind: Kind;
    strength?: number;
  } & (Weather[Kind] extends { flash: boolean }
    ? { flash?: boolean }
    : { flash?: never });
}[Exclude<keyof Weather, "atmosphere">];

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
        kind: "atmosphere";
        recipe: { version: number; layers: EffectDrawing[] };
        strength?: number;
        data?: string;
      }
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

/** Local rehearsal on a single fitted surface using the editor clock. */
export function createVisualTrial(
  container: HTMLElement,
  failed: (seq: number) => void,
): {
  update(visual: {
    seq: number;
    layers: {
      seq: number;
      cue: VisualCue | PublicVisualEffect;
      startMs: number;
      endMs: number;
    }[];
  }): void;
  clear(): void;
};
