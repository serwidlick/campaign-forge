export type ScreenAction =
  "preflight" | "pair" | "poll" | "frame" | "question" | "segment" | "media";

export type ScreenTransport = (
  action: ScreenAction,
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
