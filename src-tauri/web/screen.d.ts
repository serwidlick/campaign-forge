export type ScreenTransport = (
  action: "pair" | "poll" | "frame",
  body: Record<string, unknown>,
  signal: AbortSignal,
  token?: string,
) => Promise<Response>;

export type ScreenView = "join" | "status" | "idle" | "display" | "picture";

/** Attach once to a fresh display document. Stop before removing it. */
export function startScreen(
  window: Window,
  send?: ScreenTransport,
  onView?: (view: ScreenView) => void,
): () => void;
