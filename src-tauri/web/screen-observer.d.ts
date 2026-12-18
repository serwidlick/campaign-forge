import type { WatchReply, DisplayAsset } from "../../src/lib/screen-watch";

export type DisplayOutput = WatchReply["output"];
export type DisplayReader = (
  request: DisplayAsset,
  signal: AbortSignal,
  revision: number,
) => Promise<ArrayBuffer>;
export type DisplayStatus = "loading" | "ready" | "unavailable" | "blank";
export type DisplayBounds = Pick<
  DOMRectReadOnly,
  "width" | "height" | "left" | "top"
>;
export type DisplayOptions = {
  read?: DisplayReader;
  /** Present only during a GM camera edit of this exact Show. */
  localCamera?: () =>
    { revision: number; updating: boolean; projected: boolean } | undefined;
  onPages?: (count: number) => void;
  /** Only a local rehearsal supplies its own images and handles failures. */
  onVisualFailure?: (seq: number) => void;
  localVideo?: (id: string) => { src: string; label: string };
  now?: () => number | undefined;
  status: (
    state: DisplayStatus,
    bounds?: DisplayBounds,
    output?: DisplayOutput,
  ) => void;
};
export function observeDisplay(
  window: Window,
  options: DisplayOptions,
): {
  update(
    output?: DisplayOutput,
    feedback?: unknown,
    monitor?: { presentation?: string | null; revision: number },
  ): void;
  resize(): void;
  dispose(): void;
};
