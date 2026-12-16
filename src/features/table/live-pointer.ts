import type { ScreenRequest, ScreenStatus } from "@/lib/types";

type Sample = Extract<ScreenRequest, { action: "pointer" }>;
export type ToolLink = Omit<
  Sample,
  "action" | "point" | "mark" | "color" | "sample"
>;
export interface ToolFeedback {
  seq: number;
  sampleId: string;
  point: Sample["point"];
  color?: string;
  mark?: Sample["mark"];
  remainingMs?: number;
  pings?: {
    seq: number;
    sampleId: string;
    point: [number, number];
    color?: string;
    remainingMs: number;
  }[];
}
// Keep local feedback and queued clicks on the host's display limits.
export const maxPings = 12;
export const markLifetime = 2000;
export const defaultToolColor = "#ffb347";

// Cursor moves and drawing paths supersede one another. Each ping is a
// discrete click, so retain a short, bounded queue while the host responds.
export function createLivePointer(
  send: (sample: Sample) => Promise<ScreenStatus>,
  feedback?: (value: ToolFeedback) => void,
) {
  let link: ToolLink | null = null;
  let owned = false;
  let seq = 0;
  let pings: NonNullable<ToolFeedback["pings"]> = [];
  let lastAt = 0;
  let enabled = false;
  let clearing = false;
  let point: Sample["point"] = null;
  let mark: Sample["mark"];
  let color: string | undefined;
  const pending: { sample: Sample; expires: number }[] = [];
  const inFlight = new Set<Sample>();
  let next = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  // A timeout cannot cancel a move the host may still apply after Hide.
  // Only bypass a stalled send once the host will reject its revision.
  // Bound the backlog to one obsolete send and the current one.
  function canSend(current: ToolLink) {
    if (inFlight.size >= 2) return false;
    for (const sent of inFlight) {
      if (sent.epoch !== current.epoch) continue;
      if (owned && sent.proof !== current.proof) continue;
      if (
        (sent.target ?? 1) !== (current.target ?? 1) ||
        sent.revision >= current.revision
      )
        return false;
    }
    return true;
  }

  async function pump() {
    clearTimeout(timer);
    const now = performance.now();
    while (pending.length && pending[0]!.expires <= now) pending.shift();
    const sample = pending[0]?.sample;
    if (!sample) {
      // Keep a stationary pointer alive. Both ends expire it on connection loss.
      if (point && !mark && link && canSend(link))
        timer = setTimeout(() => move(point), 600);
      return;
    }
    if (!canSend(sample)) return;
    const delay = next - now;
    if (sample.point && delay > 0) {
      timer = setTimeout(pump, Math.ceil(delay));
      return;
    }
    pending.shift();
    inFlight.add(sample);
    next = now + 1000 / 30;
    try {
      await send(sample);
      if (!sample.point && !pending.length && sample.proof === link?.proof)
        clearing = false;
    } catch {
      // A live paint may have advanced the proof. The next sample or bind
      // uses the new one. A pointer can never change the scene's receipt.
    } finally {
      inFlight.delete(sample);
      void pump();
    }
  }

  function queue() {
    if (!link) return;
    const ping = mark?.kind === "ping";
    const now = performance.now();
    const sampleId = crypto
      .getRandomValues(new Uint8Array(16))
      .reduce((s, n) => s + n.toString(16).padStart(2, "0"), "");
    const sample = { op: "send" as const, seq: ++seq, id: sampleId };
    if (ping && point) {
      const elapsed = now - lastAt;
      pings = [
        ...pings
          .map((p) => ({ ...p, remainingMs: p.remainingMs - elapsed }))
          .filter((p) => p.remainingMs > 0),
        { seq, sampleId, point, color, remainingMs: markLifetime },
      ].slice(-maxPings);
    } else pings = [];
    lastAt = now;
    feedback?.({
      seq,
      sampleId,
      point,
      color,
      mark,
      remainingMs: markLifetime,
      ...(ping && { pings }),
    });
    if (!ping || pending[0]?.sample.mark?.kind !== "ping") pending.length = 0;
    if (pending.length >= maxPings) pending.shift();
    pending.push({
      sample: {
        ...link,
        action: "pointer",
        ...(owned && { sample }),
        point,
        ...(mark && { mark }),
        ...(point && mark?.kind !== "timer" && color && { color }),
      },
      expires: ping ? performance.now() + markLifetime : Infinity,
    });
    void pump();
  }

  function move(value: Sample["point"], indication?: Sample["mark"]) {
    if (!enabled || (!point && !value)) return;
    mark = value ? indication : undefined;
    point = value;
    clearing = !point;
    queue();
  }

  function bind(
    current: ToolLink | null,
    show = true,
    selectedColor?: string,
    managed = false,
  ) {
    const changed = current?.proof !== link?.proof;
    if (!current || !show || (changed && mark)) move(null);
    link = current;
    owned = managed;
    enabled = !!link && show;
    const recolor = color !== selectedColor && point && !mark;
    color = selectedColor;
    // A hide sent between a frame's publication and its receipt can fail
    // with a stale proof. Replay it once the new frame is confirmed.
    if (!link) clearing = false;
    else if (recolor || (changed && (point || clearing))) queue();
  }

  // Owned grants have an explicit conditional release that can bypass a
  // stalled send. Never drain queued gestures into the next activation.
  function cancel() {
    clearTimeout(timer);
    pending.length = 0;
    pings = [];
    link = null;
    point = null;
    mark = undefined;
    enabled = clearing = false;
  }

  return { bind, move, cancel };
}
