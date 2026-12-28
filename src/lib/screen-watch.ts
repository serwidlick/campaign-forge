import type { ScreenSummary } from "./types";

/** A TV slot can be reused. Keep its occupant in every watch and asset read. */
export interface WatchedScreen {
  epoch: string;
  target: number;
  pairingRevision: number;
}

export interface WatchRequest extends WatchedScreen {
  version?: number;
  playbackId?: string;
  /** This display moves tokens itself when only they change. */
  pieces?: boolean;
}

export type WatchAsset = WatchedScreen & { revision: number } & DisplayAsset;

export type DisplayAsset =
  /** `from` names the still picture on show, to get only what changed. */
  | { frame: string; pieces?: boolean; from?: string }
  | { segment: { playbackId: string; trackId: string; index: number } }
  | { visualSeq: number }
  | { poster: true };

interface VideoProgram {
  id: string;
  tracks: { id: string; times?: number[] }[];
}

/** Forward the display payload unchanged. Only the transport fields are
 * needed here, including the segment index shared by all frames of a video. */
export interface WatchReply extends WatchedScreen {
  version: number;
  sourceRevision: number;
  waitMs: number;
  nowMs: number;
  dimensions?: [number, number] | null;
  sceneId?: string | null;
  presentationId?: string | null;
  confirmed: boolean;
  lastPaint?: ScreenSummary["lastPaint"];
  pending: boolean;
  pendingId?: string | null;
  background: boolean;
  failed: boolean;
  expired: boolean;
  refreshing: boolean;
  interrupted: boolean;
  output: {
    state: string;
    revision: number;
    frame?: string;
    /** Set by the GM watch independently of the TV's effect support. */
    cameraOnly?: boolean;
    keepVisuals?: boolean;
    visual?: { seq: number; layers: { seq: number }[] };
    playback?: { current?: VideoProgram | null } | null;
    [field: string]: unknown;
  };
}

/** Receivers can omit immutable indexes after first delivery. Retain them
 * for exactly the active program, even if the display missed its first render. */
function restoreIndex(reply: WatchReply, previous?: WatchReply) {
  const program = reply.output.playback?.current;
  const last = previous?.output.playback?.current;
  if (program && last && program.id === last.id) {
    for (const track of program.tracks) {
      track.times ??= last.tracks.find((t) => t.id === track.id)?.times;
    }
  }
}

export type WatchTransport = (
  request: WatchRequest,
  signal: AbortSignal,
) => Promise<WatchReply>;

/** One reader per mounted display. Only the GM's watch is timed out here.
 * The receiver owns its own lease, paint acknowledgements and readiness. */
export function observeScreen(
  screen: WatchedScreen,
  read: WatchTransport,
  publish: (reply?: WatchReply) => void,
  visibility: Pick<
    Document,
    "hidden" | "addEventListener" | "removeEventListener"
  > = document,
) {
  let pending: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: WatchReply | undefined;
  let clock: { offset: number; cost: number; at: number } | undefined;
  let closed = false;
  const now = () => performance.now() + (clock?.offset ?? 0);
  function stop() {
    clearTimeout(timer);
    pending?.abort();
    pending = undefined;
    last = undefined;
    clock = undefined;
  }
  function retry() {
    stop();
    publish();
    if (!closed && !visibility.hidden) timer = setTimeout(poll, 750);
  }
  async function poll() {
    if (closed || visibility.hidden) return;
    const attempt = new AbortController();
    pending = attempt;
    const sent = performance.now();
    // Native calls can finish after disposal. Reject the old generation even
    // if aborting the transport itself isn't supported.
    timer = setTimeout(retry, 6000);
    try {
      const reply = await read(
        {
          ...screen,
          version: last?.version,
          playbackId: last?.output.playback?.current?.id,
          pieces: true,
        },
        attempt.signal,
      );
      if (pending !== attempt) return;
      const received = performance.now();
      clearTimeout(timer);
      if (
        reply.epoch !== screen.epoch ||
        reply.target !== screen.target ||
        reply.pairingRevision !== screen.pairingRevision ||
        !Number.isFinite(reply.version) ||
        !Number.isFinite(reply.nowMs) ||
        (last && (reply.version < last.version || reply.nowMs < last.nowMs)) ||
        received - sent >= 6000
      )
        return retry();

      const cost = Math.max(0, received - sent - (reply.waitMs ?? 0));
      if (!clock || cost <= clock.cost || received - clock.at > 15_000)
        clock = {
          cost,
          at: received,
          offset: reply.nowMs + cost / 2 - received,
        };
      // A source check can revoke a card or replace a movie with its poster
      // without a TV state change. Never retain a previously approved asset
      // across such a reply. Ordinary idle polls only refine the clock.
      if (
        !last ||
        reply.version !== last.version ||
        reply.output.visual?.seq !== last.output.visual?.seq ||
        reply.output.visual?.layers.length !==
          last.output.visual?.layers.length ||
        reply.output.visual?.layers.some(
          (layer, i) => layer.seq !== last?.output.visual?.layers[i]?.seq,
        ) ||
        reply.output.poster !== last.output.poster ||
        reply.output.playback?.current?.id !==
          last.output.playback?.current?.id ||
        reply.interrupted !== last.interrupted ||
        reply.failed !== last.failed ||
        reply.expired !== last.expired
      ) {
        restoreIndex(reply, last);
        last = reply;
        publish(reply);
      }
      if (pending !== attempt) return;
      // A long poll usually waits in Rust. Allow a paint between hot updates.
      timer = setTimeout(poll, Math.max(0, 16 - (received - sent)));
    } catch {
      if (pending === attempt) retry();
    }
  }
  function resume() {
    stop();
    publish();
    if (!visibility.hidden) void poll();
  }
  visibility.addEventListener("visibilitychange", resume);
  if (!visibility.hidden) void poll();
  return {
    now,
    dispose() {
      closed = true;
      visibility.removeEventListener("visibilitychange", resume);
      stop();
    },
  };
}
