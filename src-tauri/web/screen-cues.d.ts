import type { VisualCue } from "../../src/lib/types";

/** The caller owns the fitted, positioned canvas and the preview lifetime. */
export function renderVisualCue(
  container: HTMLElement,
  cue: VisualCue,
  reducedMotion?: boolean,
): () => void;
